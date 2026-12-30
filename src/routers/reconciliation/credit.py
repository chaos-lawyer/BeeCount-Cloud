"""User-confirmed, versioned credit-card allocations. Never change transaction amounts."""
from calendar import monthrange
from datetime import date, timedelta, timezone
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import Field
from sqlalchemy import select

from ...concurrency import lock_sync_writer
from ...deps import require_scopes
from ...models import AuditLog, Ledger, ReadTxProjection, UserAccountProjection
from ...security import SCOPE_WEB_READ
from ...services.financial_details import can_be_card_payment, posted_minor
from ..read._shared import _is_ledger_deleted
from .endpoints import _WRITE, Db, Owner, _private
from .queries import Day
from .requests import Identifier, RequestBody

router = APIRouter(dependencies=[Depends(_private), Depends(require_scopes(SCOPE_WEB_READ))])
_ACTION = "credit_statement_allocation"


class Allocation(RequestBody):
    account_id: Identifier
    statement_date: Day
    rule: Literal["current_cycle", "next_cycle"]
    ledger_id: Identifier
    tx_id: Identifier
    revision: int = Field(ge=0)
    amount_minor: int | None = Field(strict=True, ge=0, le=9007199254740991)
    offset_minutes: int = Field(ge=-840, le=840)
    version: int = Field(ge=0)


def _entries(user_id: str):
    return select(AuditLog.id, AuditLog.metadata_json).where(
        AuditLog.user_id == user_id, AuditLog.action == _ACTION,
    ).order_by(AuditLog.id.desc())


@router.get("/credit-allocations")
def allocations(db: Db, user: Owner, since: Day) -> list[dict]:
    # One query for all cards on the accounts page. Keep only the latest
    # decision for each row, including explicit resets to automatic attribution.
    rows = db.execute(_entries(user.id).where(
        AuditLog.metadata_json["statement_date"].as_string() >= since,
    ))
    latest = {}
    for version, record in rows:
        key = tuple(record[k] for k in ("account_id", "statement_date", "rule", "ledger_id", "tx_id"))
        latest.setdefault(key, {**record, "version": version})
    return list(latest.values())


@router.put("/credit-allocations", dependencies=_WRITE)
def set_allocation(body: Allocation, db: Db, user: Owner) -> dict:
    lock_sync_writer(db)
    card = db.scalar(select(UserAccountProjection).filter_by(
        user_id=user.id, sync_id=body.account_id, account_type="credit_card",
    ))
    ledger = db.scalar(select(Ledger).filter_by(user_id=user.id, external_id=body.ledger_id))
    if not card or not ledger or _is_ledger_deleted(db, ledger_id=ledger.id):
        raise HTTPException(404, "INVALID_ACCOUNT")
    tx = db.scalar(select(ReadTxProjection).filter_by(ledger_id=ledger.id, sync_id=body.tx_id))
    if not tx or tx.source_change_id != body.revision:
        raise HTTPException(409, "TRANSACTION_CHANGED")
    eligible = (
        tx.tx_type == "transfer" and tx.to_account_sync_id == card.sync_id
        and tx.from_account_sync_id != card.sync_id
        and can_be_card_payment(tx.financial_details)
    ) or (tx.tx_type == "income" and tx.account_sync_id == card.sync_id)
    if not eligible or not card.billing_day or (card.billing_day_rule or "next_cycle") != body.rule:
        raise HTTPException(422, "INVALID_ACTION")

    # A payment can be allocated only to the period immediately preceding
    # its local posting day. Clamp month-end rules when February is shorter.
    start = date.fromisoformat(body.statement_date)
    if not 1900 <= start.year <= 9998 or start.day != min(card.billing_day, monthrange(start.year, start.month)[1]):
        raise HTTPException(422, "INVALID_DATE")
    month = start.replace(day=1) + timedelta(days=32)
    end = month.replace(day=min(card.billing_day, monthrange(month.year, month.month)[1]))
    shift = timedelta(days=1 if body.rule == "current_cycle" else 0)
    at = tx.happened_at
    local = (at if at.tzinfo else at.replace(tzinfo=timezone.utc)).astimezone(
        timezone(timedelta(minutes=body.offset_minutes))
    ).date()
    if not start + shift <= local < end + shift:
        raise HTTPException(422, "INVALID_DATE")
    try:
        maximum = posted_minor(tx.amount, positive=True)
    except ValueError as exc:
        raise HTTPException(422, "INVALID_AMOUNT") from exc
    if body.amount_minor is not None and body.amount_minor > maximum:
        raise HTTPException(422, "INVALID_AMOUNT")

    meta = AuditLog.metadata_json
    previous = db.scalar(_entries(user.id).where(
        meta["account_id"].as_string() == card.sync_id, meta["statement_date"].as_string() == body.statement_date,
        meta["ledger_id"].as_string() == body.ledger_id, meta["tx_id"].as_string() == body.tx_id,
        meta["rule"].as_string() == body.rule,
    ).limit(1))
    if (previous or 0) != body.version:
        raise HTTPException(409, "STALE_VERSION")
    data = body.model_dump(exclude={"version", "offset_minutes"})
    log = AuditLog(user_id=user.id, ledger_id=ledger.id, action=_ACTION, metadata_json=data)
    db.add(log)
    db.flush()
    result = {**data, "version": log.id}
    db.commit()
    return result
