"""Ledger-scoped Web replica. This cursor includes the owner's dictionary stream."""

from base64 import b64decode, urlsafe_b64encode

from fastapi import Depends, HTTPException, Query, Response
from pydantic import BaseModel, Field
from sqlalchemy import and_, func, select
from sqlalchemy.orm import Session

from ...database import get_db
from ...deps import get_current_user
from ...models import Ledger, LedgerMember, User
from ...models import ReadTxProjection as Tx
from ...models import SyncChange as Change
from ...schemas import WorkspaceTransactionOut
from ._shared import (
    _READ_SCOPE_DEP,
    _is_admin,
    _owner_map_for_ledgers,
    _require_ledger,
    _resolve_ledger_name,
    router,
)
from ._workspace_rows import workspace_transaction_items


class LocalLedgerVersion(BaseModel):
    ledger_id: str
    role: str
    cursor: int


class LocalVersionOut(BaseModel):
    ledgers: list[LocalLedgerVersion]
    user_cursor: int


def _dictionary_head(user_id):
    return (
        select(func.max(Change.change_id))
        .where(
            Change.user_id == user_id,
            Change.scope == "user",
        )
        .scalar_subquery()
    )


def _ledger_head(ledger_id):
    return (
        select(func.max(Change.change_id))
        .where(
            Change.ledger_id == ledger_id,
        )
        .scalar_subquery()
    )


@router.get("/local-version", response_model=LocalVersionOut)
def local_version(
    response: Response,
    _scopes: set[str] = Depends(_READ_SCOPE_DEP),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> LocalVersionOut:
    """Compare the complete result, including lost memberships and decreasing cursors."""
    response.headers["Cache-Control"] = "private, no-store"
    # Restrict the aggregate to snapshots via the (ledger, entity_type, ...)
    # index. ORDER BY change_id LIMIT 1 can scan a whole snapshot-free ledger.
    snapshot_id = (
        select(func.max(Change.change_id))
        .where(Change.ledger_id == Ledger.id, Change.entity_type == "ledger_snapshot")
        .group_by(Change.ledger_id)
        .correlate(Ledger)
        .scalar_subquery()
    )
    latest_snapshot = select(Change.action).where(Change.change_id == snapshot_id).scalar_subquery()
    # Single statement with index lookups, no event bodies or transaction counts.
    # Start from User so even a user with no ledgers has a dictionary cursor.
    rows = db.execute(
        select(
            _dictionary_head(current_user.id).label("personal"),
            Ledger.external_id,
            LedgerMember.role,
            _ledger_head(Ledger.id).label("source"),
            _dictionary_head(Ledger.user_id).label("owner"),
            latest_snapshot.label("snapshot_action"),
        )
        .select_from(User)
        .outerjoin(LedgerMember, LedgerMember.user_id == User.id)
        .outerjoin(Ledger, Ledger.id == LedgerMember.ledger_id)
        .where(User.id == current_user.id)
    ).all()
    ledgers = [
        LocalLedgerVersion(
            ledger_id=row.external_id,
            role=row.role,
            cursor=max(row.source or 0, row.owner or 0),
        )
        for row in rows
        if row.external_id is not None and row.snapshot_action != "delete"
    ]
    return LocalVersionOut(
        ledgers=sorted(ledgers, key=lambda item: item.ledger_id),
        user_cursor=(rows[0].personal or 0) if rows else 0,
    )


class LocalChangesOut(BaseModel):
    items: list[WorkspaceTransactionOut]
    deleted_ids: list[str]
    cursor: int
    source_change_id: int
    next_after: str | None
    reset: bool
    dictionaries_changed: bool


class _Page(BaseModel):
    """Keep both high-water marks fixed until the last page, even across writes."""

    ledger: str
    since: int
    cursor: int = Field(ge=0, le=2**63 - 1)
    source: int = Field(ge=0, le=2**63 - 1)
    full: bool
    key: str = Field(default="", max_length=255)

    def after(self, key: str) -> str:
        data = self.model_copy(update={"key": key}).model_dump_json()
        return urlsafe_b64encode(data.encode()).decode()

    @classmethod
    def resume(cls, token: str, ledger: Ledger, since: int) -> "_Page":
        try:
            data = b64decode(token, altchars=b"-_", validate=True)
            page = cls.model_validate_json(data, strict=True)
            if page.ledger == ledger.id and page.since == since and page.source <= page.cursor:
                return page
        except ValueError:
            pass
        raise HTTPException(status_code=400, detail="Invalid local changes page")


def _first_page(db: Session, ledger: Ledger, since: int) -> _Page:
    # One statement: a dictionary rename between separate MAX reads must never be
    # skipped by a higher transaction cursor. Both streams have composite indexes.
    source, owner = db.execute(
        select(_ledger_head(ledger.id), _dictionary_head(ledger.user_id))
    ).one()
    source, owner = source or 0, owner or 0
    cursor = max(source, owner)
    # Renames can rewrite denormalized projection columns without a transaction
    # event. Ledger snapshots, metadata changes and cursor rollback also rebuild.
    full = since == 0 or since > cursor or owner > since
    if not full and source > since:
        full = (
            db.scalar(
                select(Change.change_id)
                .where(
                    Change.ledger_id == ledger.id,
                    Change.change_id > since,
                    Change.change_id <= source,
                    Change.entity_type.in_(("ledger", "ledger_snapshot")),
                )
                .limit(1)
            )
            is not None
        )
    return _Page(ledger=ledger.id, since=since, source=source, cursor=cursor, full=full)


def _delta_rows(page: _Page):
    # Include same-device events and return current state once per ID. A receipt
    # affects its original, and all siblings can change their allocated excess.
    changed = (
        select(Change.entity_sync_id.label("id"))
        .where(
            Change.ledger_id == page.ledger,
            Change.entity_type == "transaction",
            Change.change_id > page.since,
            Change.change_id <= page.source,
        )
        .distinct()
        .cte()
    )
    parents = select(Tx.settlement_origin_id.label("id")).where(
        Tx.ledger_id == page.ledger,
        Tx.sync_id.in_(select(changed.c.id)),
        Tx.settlement_origin_id.is_not(None),
    )
    origins = select(changed.c.id).union(parents).cte()
    receipts = select(Tx.sync_id.label("id")).where(
        Tx.ledger_id == page.ledger, Tx.settlement_origin_id.in_(select(origins.c.id))
    )
    affected = select(origins.c.id).union(receipts).subquery()
    # A left join keeps tombstones in the same keyset as live rows.
    query = (
        select(affected.c.id, Tx)
        .outerjoin(Tx, and_(Tx.ledger_id == page.ledger, Tx.sync_id == affected.c.id))
        .order_by(affected.c.id)
    )
    # A dummy key predicate on the first page prevents SQLite from using the
    # settlement_origin_id index to look up the affected receipts.
    return query.where(affected.c.id > page.key) if page.key else query


@router.get("/ledgers/{ledger_external_id}/local-changes", response_model=LocalChangesOut)
def local_changes(
    ledger_external_id: str,
    response: Response,
    since: int = Query(default=0, ge=0, le=2**63 - 1),
    limit: int = Query(default=500, ge=1, le=1000),
    after: str | None = Query(default=None, max_length=4096),
    _scopes: set[str] = Depends(_READ_SCOPE_DEP),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> LocalChangesOut:
    """Stage all pages with the same since. Replace on reset and commit cursor only at the end.

    Use source_change_id for ledger writes. If a receipt was removed or relinked,
    the client must rebuild with since=0: compacted deletes omit the previous parent.
    """
    response.headers["Cache-Control"] = "private, no-store"
    ledger, _ = _require_ledger(
        db,
        user_id=current_user.id,
        ledger_external_id=ledger_external_id,
        is_admin=_is_admin(current_user),
    )
    page = (
        _Page.resume(after, ledger, since) if after is not None else _first_page(db, ledger, since)
    )
    reset = page.full and after is None
    result = LocalChangesOut(
        items=[],
        deleted_ids=[],
        cursor=page.cursor,
        source_change_id=page.source,
        next_after=None,
        reset=reset,
        dictionaries_changed=reset,
    )
    if not page.full and page.source <= since:
        return result

    if page.full:
        query = (
            select(Tx.sync_id, Tx)
            .where(
                Tx.ledger_id == ledger.id,
                Tx.sync_id > page.key,
            )
            .order_by(Tx.sync_id)
        )
    else:
        query = _delta_rows(page)
    records = db.execute(query.limit(limit + 1)).all()
    if len(records) > limit:
        records.pop()
        result.next_after = page.after(records[-1][0])
    result.deleted_ids = [key for key, row in records if row is None]
    rows = [row for _, row in records if row is not None]
    if rows:
        result.items = workspace_transaction_items(
            db,
            rows,
            [ledger],
            {ledger.id: (ledger.external_id, _resolve_ledger_name(db, ledger=ledger))},
            {ledger.id: page.source},
            _owner_map_for_ledgers(db, [ledger]),
        )
    return result
