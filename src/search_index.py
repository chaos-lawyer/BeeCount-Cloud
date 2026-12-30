"""Full-text & trigram search index helpers for ReadTxProjection.

Supports both database backends transparently:
- SQLite: maintains an optional FTS5 trigram virtual table ``read_tx_fts``.
  Queries with ``len(q) >= 3`` use ``MATCH`` for sub-millisecond substring lookup;
  shorter queries (<3 chars) fall back to ILIKE because trigram tokens need >= 3 chars.
- PostgreSQL: uses ``read_tx_projection.search_text`` indexed with ``gin_trgm_ops``
  (created in Alembic migration 0038) so a single ``ILIKE '%q%'`` hits the GIN index.
"""

from __future__ import annotations

import logging
from typing import Any

from sqlalchemy import or_, text, tuple_
from sqlalchemy.orm import Session

from .models import ReadTxProjection

logger = logging.getLogger(__name__)

# Cache FTS table existence per SQLAlchemy Engine id to avoid querying sqlite_master on every request.
_FTS_AVAILABLE_BY_BIND: dict[int, bool] = {}


def build_tx_search_text(
    *,
    note: str | None = None,
    category_name: str | None = None,
    account_name: str | None = None,
    from_account_name: str | None = None,
    to_account_name: str | None = None,
    tags_csv: str | None = None,
) -> str | None:
    parts = [
        p.strip()
        for p in (note, category_name, account_name, from_account_name, to_account_name, tags_csv)
        if p and p.strip()
    ]
    if not parts:
        return None
    return " ".join(parts)


def has_sqlite_fts(db: Session) -> bool:
    bind = db.get_bind()
    if bind.dialect.name != "sqlite":
        return False
    bind_id = id(bind)
    cached = _FTS_AVAILABLE_BY_BIND.get(bind_id)
    if cached is not None:
        return cached
    row = db.execute(
        text("SELECT 1 FROM sqlite_master WHERE type='table' AND name='read_tx_fts' LIMIT 1")
    ).first()
    available = row is not None
    _FTS_AVAILABLE_BY_BIND[bind_id] = available
    return available


def reset_fts_cache() -> None:
    _FTS_AVAILABLE_BY_BIND.clear()


def sync_tx_fts_row(db: Session, *, ledger_id: str, sync_id: str, search_text: str | None) -> None:
    if not has_sqlite_fts(db):
        return
    db.execute(
        text("DELETE FROM read_tx_fts WHERE ledger_id = :lid AND sync_id = :sid"),
        {"lid": ledger_id, "sid": sync_id},
    )
    if search_text:
        db.execute(
            text(
                "INSERT INTO read_tx_fts (ledger_id, sync_id, search_text) "
                "VALUES (:lid, :sid, :st)"
            ),
            {"lid": ledger_id, "sid": sync_id, "st": search_text},
        )


def delete_tx_fts_row(db: Session, *, ledger_id: str, sync_id: str) -> None:
    if not has_sqlite_fts(db):
        return
    db.execute(
        text("DELETE FROM read_tx_fts WHERE ledger_id = :lid AND sync_id = :sid"),
        {"lid": ledger_id, "sid": sync_id},
    )


def clear_ledger_fts(db: Session, ledger_id: str) -> None:
    if not has_sqlite_fts(db):
        return
    db.execute(text("DELETE FROM read_tx_fts WHERE ledger_id = :lid"), {"lid": ledger_id})


def _escape_fts5_phrase(q: str) -> str:
    return '"' + q.replace('"', '""') + '"'


def tx_text_search_clause(db: Session, q: str) -> Any:
    """Return a SQLAlchemy WHERE clause matching ``q`` against transaction text fields."""
    stripped = q.strip()
    pattern = f"%{q}%"
    fallback = or_(
        ReadTxProjection.note.ilike(pattern),
        ReadTxProjection.category_name.ilike(pattern),
        ReadTxProjection.account_name.ilike(pattern),
        ReadTxProjection.from_account_name.ilike(pattern),
        ReadTxProjection.to_account_name.ilike(pattern),
        ReadTxProjection.tags_csv.ilike(pattern),
    )

    dialect = db.get_bind().dialect.name
    if dialect == "sqlite" and len(stripped) >= 3 and has_sqlite_fts(db):
        fts_subq = text(
            "SELECT ledger_id, sync_id FROM read_tx_fts WHERE read_tx_fts MATCH :fts_q"
        ).bindparams(fts_q=_escape_fts5_phrase(stripped))
        return tuple_(ReadTxProjection.ledger_id, ReadTxProjection.sync_id).in_(fts_subq)

    if dialect == "postgresql":
        # When search_text is populated, single-column ILIKE hits the pg_trgm GIN index.
        return or_(
            ReadTxProjection.search_text.ilike(pattern),
            (ReadTxProjection.search_text.is_(None) & fallback),
        )

    return fallback
