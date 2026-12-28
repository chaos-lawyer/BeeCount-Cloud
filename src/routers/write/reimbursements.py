"""One reimbursement action, with one independently reversible receipt per expense."""

from datetime import datetime
from uuid import uuid4

from fastapi import APIRouter, Depends, Header, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from ...database import get_db
from ...deps import get_current_user
from ...models import Ledger, ReadTxProjection, User, UserAccountProjection
from ...schemas import WriteBaseRequest, WriteCommitMeta
from ...services.financial_details import posted_minor
from ...snapshot_mutator import create_transaction
from ._shared import (
    _TRANSACTION_WRITE_ROLES,
    _WRITE_RESPONSES,
    _WRITE_SCOPE_DEP,
    _commit_write,
    _payload_with_actor,
    _prepare_write,
)

router = APIRouter()


class Allocation(BaseModel):
    model_config = ConfigDict(extra="forbid")
    original_transaction_id: str = Field(min_length=1, max_length=255)
    expected_revision: int = Field(ge=0)
    remaining_minor: int = Field(gt=0, strict=True)
    amount_minor: int = Field(gt=0, le=9_007_199_254_740_991, strict=True)


class ReimbursementBatch(WriteBaseRequest):
    model_config = ConfigDict(extra="forbid")
    account_id: str = Field(min_length=1, max_length=255)
    account_name: str = Field(min_length=1, max_length=255)
    currency: str = Field(min_length=1, max_length=16)
    exchange_rate: float | None = Field(default=None, gt=0, allow_inf_nan=False)
    happened_at: datetime
    allocations: list[Allocation] = Field(min_length=2, max_length=500)


def _changed():
    return HTTPException(
        409,
        detail={"message": "Reimbursement selection changed", "error_code": "REVISION_CONFLICT"},
    )


def _create_receipts(
    db: Session, ledger: Ledger, user: User, req: ReimbursementBatch
) -> tuple[dict, str]:
    # Called under _commit_write's writer lock. A new partial refund can change the
    # remaining amount without changing the original expense's own revision.
    ids = {allocation.original_transaction_id for allocation in req.allocations}
    if len(ids) != len(req.allocations):
        raise HTTPException(422, "duplicate expense in reimbursement")
    base = (ledger.currency or "CNY").upper()
    currency = req.currency.upper()
    if currency != base and req.exchange_rate is None:
        raise HTTPException(422, "missing exchange rate")
    account = db.get(
        UserAccountProjection, (ledger.user_id, req.account_id), populate_existing=True
    )
    if (
        not account
        or account.hidden
        or account.name != req.account_name
        or (account.currency or base).upper() != currency
        or (ledger.user_id != user.id and account.exclude_from_total)
    ):
        raise _changed()

    tx = ReadTxProjection
    expenses = {
        r.sync_id: r
        for r in db.scalars(
            select(tx)
            .where(tx.ledger_id == ledger.id, tx.tx_type == "expense", tx.sync_id.in_(ids))
            .execution_options(populate_existing=True)
        )
    }
    remaining = {key: posted_minor(row.amount) for key, row in expenses.items()}
    for original, amount in db.execute(
        select(tx.settlement_origin_id, tx.amount).where(
            tx.ledger_id == ledger.id, tx.settlement_origin_id.in_(ids)
        )
    ):
        if original in remaining:
            remaining[original] -= posted_minor(amount)

    batch_id = str(uuid4())
    items = []
    for allocation in req.allocations:
        key = allocation.original_transaction_id
        origin = expenses.get(key)
        if (
            not origin
            or (origin.currency_code or base).upper() != currency
            or origin.source_change_id != allocation.expected_revision
            or remaining[key] != allocation.remaining_minor
            or not (origin.financial_details or {}).get("reimbursable")
            or origin.financial_details.get("reimbursement_closed")
        ):
            raise _changed()
        amount = allocation.amount_minor / 100
        payload = _payload_with_actor(
            {
                "tx_type": "income",
                "amount": amount,
                "currency_code": currency,
                "native_amount": amount if currency == base else amount * req.exchange_rate,
                "account_id": account.sync_id,
                "account_name": account.name,
                "happened_at": req.happened_at,
                "exclude_from_stats": True,
                "exclude_from_budget": True,
                "financial_details": {
                    "settlement_kind": "reimbursement_receipt",
                    "original_transaction_id": key,
                    "reimbursement_batch_id": batch_id,
                },
            },
            user,
            ledger=ledger,
        )
        snapshot, _ = create_transaction({}, payload)
        items.append(snapshot["items"][0])
    return {"items": items}, batch_id


@router.post(
    "/ledgers/{ledger_id}/reimbursements",
    response_model=WriteCommitMeta,
    responses=_WRITE_RESPONSES,
)
async def reimburse(
    ledger_id: str,
    req: ReimbursementBatch,
    request: Request,
    idempotency_key: str = Header(min_length=1, max_length=128, alias="Idempotency-Key"),
    device_id: str = Header(default="web-console", alias="X-Device-ID"),
    _scopes: set[str] = Depends(_WRITE_SCOPE_DEP),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    payload = req.model_dump(mode="json")
    ledger, replay = _prepare_write(
        db=db,
        current_user=current_user,
        ledger_external_id=ledger_id,
        required_roles=_TRANSACTION_WRITE_ROLES,
        idempotency_key=idempotency_key,
        device_id=device_id,
        method=request.method,
        path=request.url.path,
        payload=payload,
    )
    if replay:
        return replay
    return await _commit_write(
        db=db,
        request=request,
        current_user=current_user,
        ledger=ledger,
        base_change_id=req.base_change_id,
        request_payload=payload,
        idempotency_key=idempotency_key,
        device_id=device_id,
        audit_action="web_reimbursement_batch",
        prepare_snapshot=lambda now: ({"items": []}, []),
        mutate=lambda snapshot: _create_receipts(db, ledger, current_user, req),
    )
