"""Optional preview for /sync/pull. Only the ordinary event stream advances cursors."""
from __future__ import annotations

import json
from datetime import datetime

from sqlalchemy import select
from sqlalchemy.orm import Session, aliased

from ...models import (
    Ledger, ReadTxProjection, SyncChange,
    UserAccountProjection, UserCategoryProjection, UserTagProjection,
)
from ...services.financial_details import financial_details_for

_MAX_ROWS = 500
_Key = tuple[str, str]
_DICTIONARIES = {
    "account": UserAccountProjection,
    "category": UserCategoryProjection,
    "tag": UserTagProjection,
}


def _references(tx: ReadTxProjection, payload: dict) -> set[_Key] | None:
    """A patch needs earlier events. Leave it on the normal replay path."""
    if not isinstance(payload, dict) or payload.get("type") != tx.tx_type:
        return None
    if type(payload.get("amount")) not in (float, int) or payload["amount"] != tx.amount:
        return None
    if not isinstance(payload.get("happenedAt"), str):
        return None
    try:
        datetime.fromisoformat(payload["happenedAt"].replace("Z", "+00:00"))
        if financial_details_for(tx.tx_type, payload.get("financialDetails"), tx.amount) != tx.financial_details:
            return None
        tags = json.loads(tx.tag_sync_ids_json or "[]")
        attachments = json.loads(tx.attachments_json or "[]")
    except (TypeError, ValueError, OverflowError):
        return None
    if (payload.get("tagIds", []) != tags or payload.get("attachments", []) != attachments
            or not isinstance(tags, list) or not isinstance(attachments, list)
            or not all(isinstance(tag, str) and tag for tag in tags)
            or (tx.tags_csv and not tags)):
        return None
    if (payload.get("currencyCode") != tx.currency_code or payload.get("nativeAmount") != tx.native_amount
            or payload.get("excludeFromStats", False) is not tx.exclude_from_stats
            or payload.get("excludeFromBudget", False) is not tx.exclude_from_budget
            or (tx.note and not isinstance(payload.get("note"), str))):
        return None

    refs = {("tag", tag) for tag in tags}
    for kind, field, sync_id, name in (
        ("category", "categoryId", tx.category_sync_id, tx.category_name),
        ("account", "accountId", tx.account_sync_id, tx.account_name),
        ("account", "fromAccountId", tx.from_account_sync_id, tx.from_account_name),
        ("account", "toAccountId", tx.to_account_sync_id, tx.to_account_name),
    ):
        # Mobile may also populate accountId with the source of a transfer.
        if field == "accountId" and tx.tx_type == "transfer":
            if payload.get(field) and payload[field] != tx.from_account_sync_id:
                return None
            continue
        if (payload.get(field) or None) != sync_id:
            return None
        # Older imports label an uncategorized transfer "其它" without an ID.
        # Keep the original event and never resolve this label to a personal category.
        if name and not sync_id and not (kind == "category" and tx.tx_type == "transfer"):
            return None
        if sync_id:
            refs.add((kind, sync_id))
    for split in (tx.financial_details or {}).get("splits") or []:
        refs.add(("category", split["category_id"]))
    return refs


def _dependencies(
    db: Session, user_id: str, refs: set[_Key], excluded_device: str | None,
) -> dict[_Key, tuple[SyncChange, str | None]]:
    """One query per dictionary and at most one more for category parents."""
    found = {}

    def load(kind: str, ids: set[str]) -> None:
        if not ids:
            return
        model = _DICTIONARIES[kind]
        query = (
            select(model, SyncChange)
            .join(SyncChange, SyncChange.change_id == model.source_change_id)
            .where(
                model.user_id == user_id, model.sync_id.in_(ids),
                SyncChange.scope == "user", SyncChange.user_id == user_id,
                SyncChange.entity_type == kind, SyncChange.entity_sync_id == model.sync_id,
                SyncChange.action == "upsert",
            )
        )
        if excluded_device:
            query = query.where(SyncChange.updated_by_device_id.is_distinct_from(excluded_device))
        for current, change in db.execute(query):
            data = change.payload_json
            if not isinstance(data, dict) or not current.name or data.get("name") != current.name:
                continue
            parent = None
            if kind == "category" and current.level == 2:
                parent = current.parent_sync_id
                if not parent or data.get("parentSyncId") != parent:
                    continue
            found[(kind, current.sync_id)] = (change, parent)

    for kind in _DICTIONARIES:
        load(kind, {key for resource, key in refs if resource == kind})
    load("category", {parent for _, parent in found.values() if parent and ("category", parent) not in found})
    return found


def recent_rows(
    db: Session, user_id: str, ledgers: list[Ledger], excluded_device: str | None, cursor: int, limit: int,
) -> list[tuple[SyncChange, str | None]]:
    """Get the current event first; never fall back to an old version after filtering."""
    if not ledgers:
        return []
    books = {ledger.id: ledger for ledger in ledgers}
    # Bind the limit before looking up events. Joining the full projection to
    # a correlated latest-event query lets SQLite choose a quadratic join order
    # across multiple ledgers without ANALYZE statistics.
    rows = (
        select(ReadTxProjection)
        .where(ReadTxProjection.ledger_id.in_(books), ReadTxProjection.source_change_id > cursor)
        .order_by(ReadTxProjection.happened_at.desc(), ReadTxProjection.source_change_id.desc(),
                  ReadTxProjection.ledger_id, ReadTxProjection.sync_id)
        .limit(limit * 2).subquery()
    )
    tx = aliased(ReadTxProjection, rows)
    # Rename cascades append full events without bumping source_change_id.
    # Only query the entity index for these bounded candidate keys.
    latest = (
        select(SyncChange.change_id)
        .where(SyncChange.scope == "ledger", SyncChange.ledger_id == tx.ledger_id,
               SyncChange.entity_type == "transaction", SyncChange.entity_sync_id == tx.sync_id)
        .order_by(SyncChange.change_id.desc()).limit(1).correlate(rows).scalar_subquery()
    )
    current_rows = db.execute(select(tx, latest)).all()
    by_change = {cid: row for row, cid in current_rows if cid and cid >= row.source_change_id}
    if not by_change:
        return []
    query = select(SyncChange).where(SyncChange.change_id.in_(by_change), SyncChange.action == "upsert")
    if excluded_device:
        query = query.where(SyncChange.updated_by_device_id.is_distinct_from(excluded_device))
    events = sorted(db.scalars(query),
                    key=lambda change: (by_change[change.change_id].happened_at, change.change_id), reverse=True)
    candidates = []
    wanted: set[_Key] = set()
    for change in events:
        current = by_change[change.change_id]
        refs = _references(current, change.payload_json)
        if refs is None:
            continue
        book = books[current.ledger_id]
        if book.user_id != user_id:
            # Shared members use their scoped mirror, never the owner's private
            # dictionary or their own unrelated entries with coincident IDs.
            refs = set()
        if len(wanted | refs) > _MAX_ROWS:
            continue
        wanted.update(refs)
        candidates.append((change, book.external_id, refs))

    available = _dependencies(db, user_id, wanted, excluded_device)
    chosen: set[_Key] = set()
    transactions = []
    for change, external_id, refs in candidates:
        if not refs.issubset(available):
            continue
        parents = {("category", available[key][1]) for key in refs if available[key][1]}
        if any(key not in available or available[key][1] for key in parents):
            continue
        needed = {key for key in refs | parents if available[key][0].change_id > cursor}
        if len(chosen | needed) + len(transactions) + 1 > _MAX_ROWS:
            continue
        chosen.update(needed)
        transactions.append((change, external_id))
        if len(transactions) >= limit:
            break

    # Parents first, then children, with stable ordering within each level.
    ordered = sorted((available[key] for key in chosen), key=lambda pair: (bool(pair[1]), pair[0].change_id))
    return [(change, None) for change, _ in ordered] + transactions
