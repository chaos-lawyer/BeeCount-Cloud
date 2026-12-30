"""A ledger stays deleted until an explicit restore, even in older change logs."""

import json
from collections.abc import Collection
from datetime import datetime
from typing import NamedTuple

from sqlalchemy import and_, func, or_, select
from sqlalchemy.orm import Session

from .models import Ledger, SyncChange

# Reserved server-side marker used by /admin/backups/restore since its introduction.
# A normal device snapshot (including one with no device metadata) is not a restore.
RESTORE_ID = "ledger_snapshot_restore"


class LedgerHead(NamedTuple):
    change_id: int
    action: str
    updated_at: datetime


def _lifecycle_event():
    return and_(
        SyncChange.entity_type == "ledger_snapshot",
        or_(SyncChange.action == "delete", SyncChange.entity_sync_id == RESTORE_ID),
    )


def visible_ledger():
    """Correlate to Ledger, reading only the action of the latest lifecycle event."""
    action = (
        select(SyncChange.action)
        .where(SyncChange.ledger_id == Ledger.id, _lifecycle_event())
        .order_by(SyncChange.change_id.desc())
        .limit(1)
        .correlate(Ledger)
        .scalar_subquery()
    )
    return action.is_distinct_from("delete")


def lifecycle_heads(db: Session, ledger_ids: Collection[str]) -> dict[str, LedgerHead]:
    """Latest delete/restore by internal ledger ID. Never read snapshot bodies."""
    if not ledger_ids:
        return {}
    heads = (
        select(func.max(SyncChange.change_id))
        .where(SyncChange.ledger_id.in_(ledger_ids), _lifecycle_event())
        .group_by(SyncChange.ledger_id)
    )
    return {
        ledger_id: LedgerHead(change_id, action, updated_at)
        for ledger_id, change_id, action, updated_at in db.execute(
            select(SyncChange.ledger_id, SyncChange.change_id, SyncChange.action, SyncChange.updated_at)
            .where(SyncChange.change_id.in_(heads))
        )
    }


def deleted_ledger_changes(db: Session, ledger_ids: Collection[str]) -> dict[str, int]:
    return {
        key: head.change_id for key, head in lifecycle_heads(db, ledger_ids).items()
        if head.action == "delete"
    }


def deleted_change_id(db: Session, ledger_id: str) -> int | None:
    return deleted_ledger_changes(db, [ledger_id]).get(ledger_id)


def restore_snapshot(payload: dict, *, legacy_backup: bool = False) -> dict | None:
    """Validate the full snapshot before changing visibility or truncating a projection."""
    try:
        snapshot = json.loads(payload["content"])
    except (KeyError, TypeError, ValueError):
        return None
    if not isinstance(snapshot, dict) or "items" not in snapshot:
        return None
    for field in ("items", "budgets", "accounts", "categories", "tags"):
        rows = snapshot.get(field, [])
        if legacy_backup and field != "items" and rows is None:
            # Older backup exporters used null for optional collections.
            snapshot[field] = []
            continue
        if not isinstance(rows, list) or not all(isinstance(row, dict) for row in rows):
            return None
        if legacy_backup:
            # The historic projection accepts numeric IDs by converting them
            # to strings. Keep that behavior for backups, without weakening push.
            for row in rows:
                if type(row.get("syncId")) in (int, float):
                    row["syncId"] = str(row["syncId"])
        if field in ("items", "budgets"):
            # Projection upserts silently skip records missing a stable ID.
            ids = [row.get("syncId") for row in rows]
            if not all(isinstance(key, str) and key.strip() for key in ids) or len(set(ids)) != len(ids):
                return None
    return snapshot
