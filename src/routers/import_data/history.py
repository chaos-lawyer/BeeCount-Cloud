"""Per-user import receipts. Only unchanged rows created by this batch may be undone."""

from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session
from starlette.concurrency import run_in_threadpool

from ...database import get_db
from ...deps import get_current_user, require_scopes
from ...models import AuditLog, Ledger, ReadTxProjection, StatementLine, User, utcnow
from ...security import SCOPE_WEB_READ
from ...services.import_data.plan import _digest
from ...websocket_manager import broadcast_to_ledger
from .endpoints import _lock_import_ledger
from ..write._shared import (
    _TRANSACTION_WRITE_ROLES,
    _WRITE_SCOPE_DEP,
    _emit_entity_diffs,
    _load_ledger_for_write,
)


def _private(response: Response) -> None:
    response.headers["Cache-Control"] = "no-store"


router = APIRouter(
    prefix="/history/{ledger_id}",
    dependencies=[Depends(_private), Depends(require_scopes(SCOPE_WEB_READ))],
)
Db = Annotated[Session, Depends(get_db)]
Actor = Annotated[User, Depends(get_current_user)]


def _ledger(db: Db, user: Actor, ledger_id: str) -> Ledger:
    return _load_ledger_for_write(
        db, user_id=user.id, ledger_external_id=ledger_id, roles=_TRANSACTION_WRITE_ROLES,
    )[0]


def _batches(user: User, ledger: Ledger):
    return (
        AuditLog.user_id == user.id,
        AuditLog.ledger_id == ledger.id,
        AuditLog.action == "web_import_csv",
    )


@router.get("")
def history(ledger_id: str, db: Db, user: Actor, before: int | None = Query(None, gt=0)):
    ledger = _ledger(db, user, ledger_id)
    meta = AuditLog.metadata_json
    query = select(
        AuditLog.id, AuditLog.created_at,
        meta["createdTxCount"].as_integer(), meta["skippedCount"].as_integer(),
    ).where(*_batches(user, ledger)).order_by(AuditLog.id.desc()).limit(21)
    if before:
        query = query.where(AuditLog.id < before)
    records = db.execute(query).all()
    return {
        "items": [
            {"batch_id": key, "created_at": when, "created": created, "skipped": skipped}
            for key, when, created, skipped in records[:20]
        ],
        "more": len(records) > 20,
    }


def _batch(db: Session, user: User, ledger: Ledger, batch_id: int) -> AuditLog:
    batch = db.scalar(select(AuditLog).where(*_batches(user, ledger), AuditLog.id == batch_id))
    if not batch:
        raise HTTPException(404, "IMPORT_BATCH_NOT_FOUND")
    return batch


def _receipt(db: Session, user: User, ledger: Ledger, batch: AuditLog) -> dict:
    prior = db.scalar(select(AuditLog.metadata_json).where(
        AuditLog.user_id == user.id, AuditLog.ledger_id == ledger.id, AuditLog.action == "web_import_csv_undo",
        AuditLog.metadata_json["batchId"].as_integer() == batch.id,
    ))
    deleted = set(prior["deletedIds"]) if prior else set()
    meta = batch.metadata_json
    rows = meta.get("rows", [])
    versions = meta.get("createdVersions", {})
    ids = list({r["transaction_id"] for r in rows if r.get("transaction_id")})
    txs = {}
    linked = set()
    debt_origin = ReadTxProjection.financial_details["debt_origin_id"].as_string()
    for offset in range(0, len(ids), 500):
        group = ids[offset:offset+500]
        txs.update({r.sync_id: r for r in db.execute(select(
            ReadTxProjection.sync_id, ReadTxProjection.source_change_id, ReadTxProjection.created_by_user_id,
            ReadTxProjection.amount, ReadTxProjection.currency_code, ReadTxProjection.note,
            ReadTxProjection.account_name, ReadTxProjection.from_account_name, ReadTxProjection.to_account_name,
            ReadTxProjection.settlement_origin_id, ReadTxProjection.happened_at, debt_origin.label("debt_origin"),
        ).where(ReadTxProjection.ledger_id == ledger.id, ReadTxProjection.sync_id.in_(group)))})
        linked.update(db.scalars(select(ReadTxProjection.settlement_origin_id).where(
            ReadTxProjection.ledger_id == ledger.id, ReadTxProjection.settlement_origin_id.in_(group),
        )))
        linked.update(db.scalars(select(debt_origin).where(
            ReadTxProjection.ledger_id == ledger.id, debt_origin.in_(group),
        ).distinct()))
        linked.update(db.scalars(select(StatementLine.tx_id).where(
            StatementLine.ledger_id == ledger.id, StatementLine.tx_id.in_(group),
        )))

    result = []
    for row in rows:
        tid = row.get("transaction_id")
        tx = txs.get(tid)
        if row["action"] != "create":
            state = "skipped"
        elif tid in deleted:
            state = "undone"
        elif tx is None:
            state = "missing"
        elif tid in linked or tx.settlement_origin_id or tx.debt_origin:
            state = "linked"
        elif not versions.get(tid) or tx.created_by_user_id != user.id:
            state = "unverified"
        elif tx.source_change_id != versions[tid]:
            state = "edited"
        elif prior:
            state = "retained"
        else:
            state = "eligible"
        item = {**row, "undo_state": state}
        if tx:
            item.update({
                "amount": tx.amount, "currency": tx.currency_code or ledger.currency,
                "note": tx.note, "happened_at": tx.happened_at,
                "account": tx.account_name or " → ".join(
                    a for a in [tx.from_account_name, tx.to_account_name] if a
                ),
            })
        result.append(item)

    return {
        "batch_id": batch.id, "rows": result, "undone": prior is not None,
        "preview_id": _digest([batch.id, result]),
        "eligible": sum(r["undo_state"] == "eligible" for r in result),
    }


@router.get("/{batch_id}")
def detail(ledger_id: str, batch_id: int, db: Db, user: Actor):
    ledger = _ledger(db, user, ledger_id)
    return _receipt(db, user, ledger, _batch(db, user, ledger, batch_id))


class Undo(BaseModel):
    preview_id: str = Field(pattern="^[a-f0-9]{64}$")
    count: int = Field(gt=0)


@router.post("/{batch_id}/undo", dependencies=[Depends(_WRITE_SCOPE_DEP)])
async def undo(ledger_id: str, batch_id: int, payload: Undo, request: Request, db: Db, user: Actor):
    ledger = _ledger(db, user, ledger_id)
    ledger = await run_in_threadpool(_lock_import_ledger, db, user.id, ledger)
    batch = _batch(db, user, ledger, batch_id)
    plan = _receipt(db, user, ledger, batch)
    if plan["undone"]:
        return plan
    if plan["preview_id"] != payload.preview_id or plan["eligible"] != payload.count:
        raise HTTPException(409, "IMPORT_UNDO_CHANGED")

    ids = [r["transaction_id"] for r in plan["rows"] if r["undo_state"] == "eligible"]
    now = utcnow()
    emitted = _emit_entity_diffs(
        db, ledger=ledger, current_user=user, device_id="web-import-undo",
        prev={"items": [{"syncId": tid} for tid in ids]}, next_snapshot={"items": []}, now=now,
    )
    db.add(AuditLog(
        user_id=user.id, ledger_id=ledger.id, action="web_import_csv_undo",
        metadata_json={"batchId": batch.id, "deletedIds": ids, "newChangeId": max(emitted)},
    ))
    db.flush()
    result = _receipt(db, user, ledger, batch)
    db.commit()
    await broadcast_to_ledger(
        db=db, ws_manager=request.app.state.ws_manager, ledger_id=ledger.id,
        payload={"type": "sync_change", "ledgerId": ledger.external_id,
                 "serverTimestamp": now.isoformat(), "serverCursor": max(emitted)},
    )
    return result
