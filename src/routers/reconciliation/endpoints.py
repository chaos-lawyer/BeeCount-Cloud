from __future__ import annotations

import hmac
from typing import Annotated, Literal

from fastapi import (
    APIRouter,
    BackgroundTasks,
    Depends,
    Form,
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
from ...services.reconciliation import closing, mailbox
from ...services.reconciliation.events import notify_owner
from ...services.reconciliation.intake import stage_statement
from ...services.reconciliation.matching import (
    Review,
    accounts,
    binding_key,
    personal_ledgers,
    search,
    statement_summary,
    valid_bindings,
)
from ...services.reconciliation.parser import MAX_STATEMENT_BYTES, ParseError
from ...services.reconciliation.plan import digest, make_plan
from ...services.reconciliation.uploads import parse_upload
from ..write.reconciliation import apply_transaction
from .queries import Clock, Day, ImportedAt, Limit, Offset, check_range
from .requests import (
    BindingRequest,
    ClosingRequest,
    CommitRequest,
    DraftRequest,
    SearchRequest,
    Selection,
)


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


def _mailbox(request: Request, user: User) -> mailbox.MailboxConfig | None:
    cfg = getattr(request.app.state, "statement_mailbox", None)
    return cfg if cfg and cfg.owner_id == user.id else None


@router.get("/mailbox")
def mailbox_status(request: Request, db: Db, user: Owner) -> dict:
    cfg = _mailbox(request, user)
    return mailbox.status(db, cfg) if cfg else {"enabled": False}


@router.post("/mailbox/check", dependencies=_WRITE)
def check_mailbox(request: Request, db: Db, user: Owner, background: BackgroundTasks) -> dict:
    cfg = _mailbox(request, user)
    if not cfg:
        return {"enabled": False}

    def on_added() -> None:
        background.add_task(
            notify_owner, getattr(request.app.state, "ws_manager", None), cfg.owner_id
        )

    if not mailbox.poll(db, cfg, manual=True, on_added=on_added):
        raise HTTPException(429, "MAILBOX_BUSY")
    return mailbox.status(db, cfg)


@router.get("/statements")
def statements(
    db: Db,
    user: Owner,
    period_from: Day | None = None,
    period_to: Day | None = None,
    imported_from: ImportedAt | None = None,
    imported_to: ImportedAt | None = None,
    offset: Offset = None,
    limit: Limit = None,
) -> list[dict]:
    check_range(period_from, period_to)
    check_range(imported_from, imported_to)
    period = BankStatement.summary["period_end"].as_string()
    query = select(BankStatement).where(BankStatement.user_id == user.id)
    if period_from is not None:
        query = query.where(period >= period_from)
    if period_to is not None:
        query = query.where(period <= period_to)
    if imported_from is not None:
        query = query.where(BankStatement.created_at >= imported_from)
    if imported_to is not None:
        query = query.where(BankStatement.created_at <= imported_to)
    query = (
        query.order_by(period.desc(), BankStatement.created_at.desc(), BankStatement.id.desc())
        .offset(offset)
        .limit(limit)
    )
    ledgers = personal_ledgers(db, user.id, "CNY")
    available = accounts(db, user.id, "CNY")
    return [statement_summary(s, ledgers, available) for s in db.scalars(query)]


@router.post("/uploads", dependencies=_WRITE)
def upload(
    file: UploadFile,
    db: Db,
    user: Owner,
    request: Request,
    background: BackgroundTasks,
    password: Annotated[str | None, Form()] = None,
) -> dict:
    raw = file.file.read(MAX_STATEMENT_BYTES + 1)
    if len(raw) > MAX_STATEMENT_BYTES:
        raise HTTPException(413, "STATEMENT_TOO_LARGE")
    try:
        meta = parse_upload(raw, file.filename or "", password)
    except ParseError as exc:
        code = str(exc)
        if code not in ("STATEMENT_PASSWORD_REQUIRED", "INVALID_STATEMENT_PASSWORD"):
            code = "INVALID_STATEMENT"
        raise HTTPException(422, code) from None
    owner = user.id
    result = stage_statement(db, owner, meta)
    db.commit()
    if not result["duplicate"]:
        background.add_task(notify_owner, getattr(request.app.state, "ws_manager", None), owner)
    return result


@router.get("/statements/{sid}")
def detail(
    sid: str,
    db: Db,
    user: Owner,
    date_from: Day | None = None,
    date_to: Day | None = None,
    time_from: Clock | None = None,
    time_to: Clock | None = None,
    date_field: Literal["transaction", "posted"] = "transaction",
    order: Literal["asc", "desc"] | None = None,
    offset: Offset = None,
    limit: Limit = None,
) -> dict:
    check_range(date_from, date_to)
    if time_from or time_to:
        if (
            date_field != "transaction"
            or (time_from and not date_from)
            or (time_to and not date_to)
        ):
            raise HTTPException(422, "INVALID_DATE_RANGE")
        if date_from == date_to:
            check_range(time_from, time_to)
    s = _get(db, user.id, sid)
    # Candidate competition and ledger-only entries depend on every line, even
    # when an overlapping charge falls on another page or outside the range.
    result = Review(db, s, _lines(db, s)).details()
    lines = result["lines"]

    def day(line: dict) -> str:
        return line["posted"] if date_field == "posted" else line["date"] or line["posted"]

    if date_from is not None or date_to is not None:
        lines = [
            line
            for line in lines
            if (date_from is None or day(line) >= date_from)
            and (date_to is None or day(line) <= date_to)
            # A date-only statement could have occurred anywhere on this day.
            and (
                not time_from
                or day(line) != date_from
                or (line.get("time") or "23:59:59") >= time_from
            )
            and (not time_to or day(line) != date_to or (line.get("time") or "00:00:00") <= time_to)
        ]
    if order is not None:
        lines.sort(
            key=lambda line: (
                day(line),
                (line.get("time") or "00:00:00") if date_field == "transaction" else "",
            ),
            reverse=order == "desc",
        )
    if any(value is not None for value in (date_from, date_to, offset, limit)):
        result["filtered_total"] = len(lines)
        start = offset or 0
        result["lines"] = lines[start : start + limit if limit is not None else None]
    return result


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
        or set(body.bindings) != {binding_key(x.facts) for x in lines if x.facts["included"]}
        or not valid_bindings(s.summary, body.bindings, accounts(db, user.id, currency))
    ):
        raise HTTPException(422, "INVALID_BINDINGS")
    if (s.ledger_id, s.bindings) != (ledger.id, body.bindings):
        s.summary = {k: v for k, v in s.summary.items() if k != "_work"}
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
            line.order_claim = line.facts.get("external_id") if tx_id else None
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
        completed = s.processed == s.summary["total"]
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(409, "ALREADY_LINKED") from exc
    manager = getattr(request.app.state, "ws_manager", None)
    if completed:
        background.add_task(notify_owner, manager, owner_id)
    if latest is not None:
        # Reconciliation only supports private ledgers. Do not broadcast statement metadata.
        background.add_task(
            notify_owner,
            manager,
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
def reopen(
    sid: str, body: Selection, db: Db, user: Owner, request: Request, background: BackgroundTasks
) -> dict:
    s = _get(db, user.id, sid, lock=True)
    _check_version(s, body.version)
    if s.summary.get("_work", {}).get("snapshot"):
        raise HTTPException(409, "CLOSED_PERIOD")
    lines = _lines(db, s)
    for line in _selected(lines, body.line_ids):
        if not line.result:
            raise HTTPException(409, "STALE_VERSION")
        note = line.result.get("draft_note")
        line.draft = {"draft_note": note} if note is not None else None
        line.order_claim = None
        line.result = line.card_id = line.tx_id = line.ledger_id = None
        s.processed -= 1
    db.add(
        AuditLog(
            user_id=user.id,
            action="reconciliation_reopen",
            metadata_json={"statement_id": s.id, "line_ids": body.line_ids},
        )
    )
    owner = user.id
    detail = _save_detail(db, s, lines)
    background.add_task(notify_owner, getattr(request.app.state, "ws_manager", None), owner)
    return detail

@router.put("/statements/{sid}/closing", dependencies=_WRITE)
def review_closing(sid: str, body: ClosingRequest, db: Db, user: Owner) -> dict:
    lock_sync_writer(db)
    s = _get(db, user.id, sid, lock=True)
    _check_version(s, body.version)
    if not s.ledger_id:
        raise HTTPException(422, "INVALID_BINDINGS")
    lock_ledger_for_materialize(db, s.ledger_id)
    db.scalar(select(Ledger.id).where(Ledger.id == s.ledger_id).with_for_update())
    lines = _lines(db, s)
    review = Review(db, s, lines)
    review.require_bound()
    current = closing.workspace(db, review, [review.line_info(line) for line in lines])
    work = closing.update(review, current, body)
    db.add(AuditLog(
        user_id=user.id, ledger_id=s.ledger_id, action="reconciliation_" + body.action,
        metadata_json={"statement_id": s.id, "version": s.version, "tx_id": body.tx_id, "state": body.state,
                       "snapshot": work.get("snapshot") or current["snapshot"]},
    ))
    return _save_detail(db, s, lines)
