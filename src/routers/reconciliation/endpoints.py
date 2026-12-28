from __future__ import annotations

import hmac
from typing import Annotated

from fastapi import (
    APIRouter,
    BackgroundTasks,
    Depends,
    Header,
    HTTPException,
    Request,
    Response,
    UploadFile,
)
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from ...concurrency import lock_ledger_for_materialize, lock_sqlite_writer, lock_sync_writer
from ...database import get_db
from ...deps import get_current_user, require_scopes
from ...models import AuditLog, BankStatement, Ledger, StatementLine, StatementReceipt, User, utcnow
from ...security import SCOPE_WEB_READ, SCOPE_WEB_WRITE
from ...services.reconciliation.matching import (
    Review,
    accounts,
    personal_ledgers,
    search,
    statement_summary,
    valid_cards,
)
from ...services.reconciliation.parser import MAX_STATEMENT_BYTES, ParseError, parse_statement
from ...services.reconciliation.plan import digest, make_plan
from ..write.reconciliation import apply_transaction
from .requests import BindingRequest, CommitRequest, DraftRequest, SearchRequest, Selection


def _private(response: Response) -> None:
    response.headers["Cache-Control"] = "no-store"


router = APIRouter(dependencies=[Depends(_private), Depends(require_scopes(SCOPE_WEB_READ))])
_WRITE = [Depends(require_scopes(SCOPE_WEB_WRITE))]
Db = Annotated[Session, Depends(get_db)]
Owner = Annotated[User, Depends(get_current_user)]


def _get(db: Session, uid: str, sid: str, *, lock: bool = False) -> BankStatement:
    query = select(BankStatement).where(BankStatement.id == sid, BankStatement.user_id == uid)
    if lock:
        lock_sqlite_writer(db)
        query = query.with_for_update()
    statement = db.scalar(query)
    if statement is None:
        raise HTTPException(404, "STATEMENT_NOT_FOUND")
    return statement


def _check_version(s: BankStatement, version: int) -> None:
    if s.version != version:
        raise HTTPException(409, "STALE_VERSION")


def _lines(db: Session, s: BankStatement) -> list[StatementLine]:
    return list(
        db.scalars(
            select(StatementLine)
            .where(StatementLine.statement_id == s.id)
            .order_by(StatementLine.position)
        )
    )


def _selected(lines: list[StatementLine], ids: list[str]) -> list[StatementLine]:
    requested = set(ids)
    selected = [x for x in lines if x.id in requested and x.facts["included"]]
    if len(selected) != len(ids):
        raise HTTPException(422, "INVALID_ACTION")
    return selected


def _save_detail(db: Session, s: BankStatement, lines: list[StatementLine]) -> dict:
    s.version += 1
    db.flush()
    detail = Review(db, s, lines).details()
    db.commit()
    return detail


@router.get("/statements")
def statements(db: Db, user: Owner) -> list[dict]:
    ledgers = personal_ledgers(db, user.id, "CNY")
    available = accounts(db, user.id, "CNY")
    query = (
        select(BankStatement)
        .where(BankStatement.user_id == user.id)
        .order_by(BankStatement.created_at.desc())
    )
    return [statement_summary(s, ledgers, available) for s in db.scalars(query)]


@router.post("/uploads", dependencies=_WRITE)
def upload(file: UploadFile, db: Db, user: Owner) -> dict:
    if not (file.filename or "").lower().endswith(".eml"):
        raise HTTPException(422, "INVALID_STATEMENT")
    raw = file.file.read(MAX_STATEMENT_BYTES + 1)
    if len(raw) > MAX_STATEMENT_BYTES:
        raise HTTPException(413, "STATEMENT_TOO_LARGE")
    try:
        meta = parse_statement(raw)
    except ParseError as exc:
        raise HTTPException(422, "INVALID_STATEMENT") from exc
    facts = meta.pop("lines")
    tails = sorted({x["last4"] for x in facts if x["included"]})
    meta["total"] = sum(x["included"] for x in facts)
    cycle = digest([meta["bank_code"], meta["currency"], meta["period_start"], meta["period_end"]])
    # Multiset, not a set: two truly identical charges are still two rows.
    fingerprint = digest(
        [
            cycle,
            meta["opening_minor"],
            meta["closing_minor"],
            meta["verified"],
            sorted(
                digest({k: v for k, v in row.items() if k not in ("source_row", "note")})
                for row in facts
            ),
        ]
    )
    lock_sqlite_writer(db)
    # Serialize concurrent uploads for this owner, including first uploads of the same cycle.
    db.scalar(select(User.id).where(User.id == user.id).with_for_update())
    query = select(BankStatement).where(BankStatement.user_id == user.id)
    existing = db.scalar(query.where(BankStatement.fingerprint == fingerprint))
    ledgers = personal_ledgers(db, user.id, meta["currency"])
    available = accounts(db, user.id, meta["currency"])
    if existing:
        return dict(statement_summary(existing, ledgers, available), duplicate=True)

    # A replacement can add or remove a supplementary card. Disjoint cards
    # may legitimately have separate statements for the same billing period.
    overlapping_card = (
        select(StatementLine.id)
        .where(
            StatementLine.statement_id == BankStatement.id,
            StatementLine.facts["included"].as_boolean().is_(True),
            StatementLine.facts["last4"].as_string().in_(tails),
        )
        .exists()
    )
    conflicts = list(
        db.scalars(query.where(BankStatement.cycle == cycle, overlapping_card).with_for_update())
    )
    if meta["verified"]:
        for old in conflicts:
            if old.summary["verified"]:
                old.conflict = True
                old.version += 1
    s = BankStatement(
        user_id=user.id,
        fingerprint=fingerprint,
        cycle=cycle,
        summary=meta,
        conflict=meta["verified"] and any(x.summary["verified"] for x in conflicts),
    )
    # Reuse only explicitly confirmed, still valid mappings from the same bank.
    for previous in db.scalars(
        query.where(BankStatement.ledger_id.is_not(None)).order_by(BankStatement.created_at.desc())
    ):
        if previous.summary["bank_code"] == meta["bank_code"]:
            if (
                not previous.conflict
                and previous.ledger_id in ledgers
                and set(tails) == previous.bindings.keys()
                and valid_cards(previous.bindings, available)
            ):
                s.ledger_id, s.bindings = previous.ledger_id, previous.bindings
            break
    db.add(s)
    db.flush()
    db.add_all(
        StatementLine(statement_id=s.id, position=pos, facts=row) for pos, row in enumerate(facts)
    )
    result = dict(statement_summary(s, ledgers, available), duplicate=False)
    db.commit()
    return result


@router.get("/statements/{sid}")
def detail(sid: str, db: Db, user: Owner) -> dict:
    s = _get(db, user.id, sid)
    return Review(db, s, _lines(db, s)).details()


@router.put("/statements/{sid}/bindings", dependencies=_WRITE)
def bind(sid: str, body: BindingRequest, db: Db, user: Owner) -> dict:
    s = _get(db, user.id, sid, lock=True)
    _check_version(s, body.version)
    if s.processed or s.conflict:
        raise HTTPException(409, "STATEMENT_CONFLICT")
    lines = _lines(db, s)
    currency = s.summary["currency"]
    ledger = next(
        (
            lg
            for lg in personal_ledgers(db, user.id, currency).values()
            if lg.external_id == body.ledger_id
        ),
        None,
    )
    if (
        not ledger
        or set(body.bindings) != {x.facts["last4"] for x in lines if x.facts["included"]}
        or not valid_cards(body.bindings, accounts(db, user.id, currency))
    ):
        raise HTTPException(422, "INVALID_BINDINGS")
    if (s.ledger_id, s.bindings) != (ledger.id, body.bindings):
        for line in lines:
            note = (line.draft or {}).get("draft_note")
            line.draft = {"draft_note": note} if note is not None else None
    s.ledger_id, s.bindings = ledger.id, body.bindings
    return _save_detail(db, s, lines)


@router.put("/statements/{sid}/draft", dependencies=_WRITE)
def save_draft(sid: str, body: DraftRequest, db: Db, user: Owner) -> dict:
    s = _get(db, user.id, sid, lock=True)
    _check_version(s, body.version)
    if s.conflict:
        raise HTTPException(409, "STATEMENT_CONFLICT")
    for line in _selected(_lines(db, s), list(body.drafts)):
        if line.result:
            raise HTTPException(409, "STALE_VERSION")
        draft = body.drafts[line.id]
        line.draft = draft.model_dump(exclude_unset=True) if draft else None
    s.version += 1
    version = s.version
    db.commit()
    return {"version": version}


@router.post("/statements/{sid}/transactions/search")
def search_transactions(sid: str, body: SearchRequest, db: Db, user: Owner) -> list[dict]:
    s = _get(db, user.id, sid)
    ledger = personal_ledgers(db, user.id, s.summary["currency"]).get(s.ledger_id or "")
    if not ledger:
        raise HTTPException(422, "INVALID_BINDINGS")
    return search(db, ledger, body.q, body.original)


@router.post("/statements/{sid}/preview", dependencies=_WRITE)
def preview(sid: str, body: Selection, db: Db, user: Owner) -> dict:
    s = _get(db, user.id, sid)
    _check_version(s, body.version)
    _, output = make_plan(Review(db, s, _lines(db, s)), body.line_ids)
    return output


@router.post("/statements/{sid}/commit", dependencies=_WRITE)
def commit(
    sid: str,
    body: CommitRequest,
    db: Db,
    user: Owner,
    request: Request,
    background: BackgroundTasks,
    idempotency_key: Annotated[str, Header(alias="Idempotency-Key", min_length=1, max_length=128)],
    device_id: Annotated[str, Header(alias="X-Device-ID", max_length=36)] = "web-console",
) -> dict:
    # Same lock order as sync/push. Validate again after acquiring the ledger lock.
    lock_sync_writer(db)
    s = _get(db, user.id, sid, lock=True)
    request_hash = digest([sid, body.model_dump()])
    receipt = db.get(StatementReceipt, (user.id, idempotency_key))
    if receipt:
        if receipt.request_hash != request_hash:
            raise HTTPException(409, "IDEMPOTENCY_CONFLICT")
        return receipt.response
    _check_version(s, body.version)
    if not s.ledger_id:
        raise HTTPException(422, "INVALID_BINDINGS")
    lock_ledger_for_materialize(db, s.ledger_id)
    # Invite acceptance takes this row lock before adding a second member.
    # Recheck ownership and membership after any pending invite has committed.
    db.scalar(select(Ledger.id).where(Ledger.id == s.ledger_id).with_for_update())
    review = Review(db, s, _lines(db, s))
    ledger = review.require_bound()
    decisions, fresh = make_plan(review, body.line_ids)
    if not hmac.compare_digest(fresh["preview_id"], body.preview_id):
        raise HTTPException(409, "PREVIEW_CHANGED")
    latest = None
    audit = []
    try:
        for plan in decisions:
            line = plan.line
            tx_id = plan.before["id"] if plan.before else None
            revision = plan.before["revision"] if plan.before else None
            if plan.fields:
                tx_id, revision = apply_transaction(
                    db, ledger, user, device_id, tx_id, revision, plan.fields
                )
                latest = revision
            result = dict(
                line.draft or {}, tx_id=tx_id, revision=revision, reviewed_cursor=review.cursor
            )
            line.ledger_id, line.card_id, line.tx_id = ledger.id, plan.card, tx_id
            line.result, line.draft = result, None
            audit.append(
                {
                    "id": line.id,
                    "action": result["action"],
                    "tx_id": tx_id,
                    "fields": sorted(plan.fields),
                }
            )
        s.processed += len(decisions)
        s.version += 1
        response = {"version": s.version, "processed": s.processed, "change_id": latest}
        db.add(
            StatementReceipt(
                user_id=user.id,
                statement_id=s.id,
                key=idempotency_key,
                request_hash=request_hash,
                response=response,
            )
        )
        db.add(
            AuditLog(
                user_id=user.id,
                ledger_id=ledger.id,
                action="reconciliation_commit",
                metadata_json={"statement_id": s.id, "lines": audit},
            )
        )
        owner_id, external_id = user.id, ledger.external_id
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(409, "ALREADY_LINKED") from exc
    if latest is not None:
        # Reconciliation only supports private ledgers. Do not broadcast statement metadata.
        background.add_task(
            request.app.state.ws_manager.broadcast_to_user,
            owner_id,
            {
                "type": "sync_change",
                "ledgerId": external_id,
                "serverCursor": latest,
                "serverTimestamp": utcnow().isoformat(),
            },
        )
    return response


@router.post("/statements/{sid}/reopen", dependencies=_WRITE)
def reopen(sid: str, body: Selection, db: Db, user: Owner) -> dict:
    s = _get(db, user.id, sid, lock=True)
    _check_version(s, body.version)
    lines = _lines(db, s)
    for line in _selected(lines, body.line_ids):
        if not line.result:
            raise HTTPException(409, "STALE_VERSION")
        note = line.result.get("draft_note")
        line.draft = {"draft_note": note} if note is not None else None
        line.result = line.card_id = line.tx_id = line.ledger_id = None
        s.processed -= 1
    db.add(
        AuditLog(
            user_id=user.id,
            action="reconciliation_reopen",
            metadata_json={"statement_id": s.id, "line_ids": body.line_ids},
        )
    )
    return _save_detail(db, s, lines)
