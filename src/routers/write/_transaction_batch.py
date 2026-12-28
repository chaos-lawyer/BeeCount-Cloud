"""Recheck the membership and idempotency record inside the batch writer lock."""
from __future__ import annotations

from fastapi import HTTPException, Request
from sqlalchemy import select
from sqlalchemy.orm import Session

from ...concurrency import lock_ledger_for_materialize
from ...models import Ledger, LedgerMember, User
from ...schemas import WriteCommitMeta
from ._shared import _TRANSACTION_WRITE_ROLES, _load_ledger_for_write, _prepare_write


def prepare_batch_write(
    db: Session, user: User, ledger_id: str, request: Request, payload: dict,
    device_id: str, idempotency_key: str | None,
) -> tuple[Ledger, WriteCommitMeta | None]:
    # Do not take a global writer lock for an inaccessible ledger.
    candidate, _ = _load_ledger_for_write(
        db, user_id=user.id, ledger_external_id=ledger_id, roles=_TRANSACTION_WRITE_ROLES,
    )
    lock_ledger_for_materialize(db, candidate.id)
    # Membership changes can race with a queued edit. PostgreSQL needs the
    # membership row lock as well. SQLite already holds BEGIN IMMEDIATE.
    role = db.scalar(select(LedgerMember.role).where(
        LedgerMember.user_id == user.id,
        LedgerMember.ledger_id == candidate.id,
    ).with_for_update())
    if role not in _TRANSACTION_WRITE_ROLES:
        raise HTTPException(404, "Ledger not found")
    ledger, replay = _prepare_write(
        db=db, current_user=user, ledger_external_id=ledger_id,
        required_roles=_TRANSACTION_WRITE_ROLES, idempotency_key=idempotency_key,
        device_id=device_id, method=request.method, path=request.url.path, payload=payload,
    )
    if ledger.id != candidate.id:
        raise HTTPException(404, "Ledger not found")
    return ledger, replay
