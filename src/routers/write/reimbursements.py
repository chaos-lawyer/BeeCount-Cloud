"""One reimbursement action, with one independently reversible receipt per expense."""

from datetime import datetime
from uuid import uuid4

from fastapi import APIRouter, Depends, Header, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field, field_validator
from sqlalchemy.orm import Session
from starlette.concurrency import run_in_threadpool

from ...database import get_db
from ...deps import get_current_user
from ...models import Ledger, User, UserAccountProjection
from ...schemas import WriteBaseRequest, WriteCommitMeta
from ...services.financial_details import posted_minor
from ...services.reimbursement_batches import MAX_BATCH_SIZE, expense_balances, reimbursement_batch
from ...services.settlements import SettlementConflict
from ...snapshot_mutator import create_transaction, update_transaction
from ...time_utils import as_utc
from ._shared import (
    _WRITE_RESPONSES,
    _WRITE_SCOPE_DEP,
    _commit_write,
    _payload_with_actor,
    _projection_row_to_tx_dict,
)
from ._transaction_batch import prepare_batch_write

router = APIRouter()


class Allocation(BaseModel):
    model_config = ConfigDict(extra="forbid")
    original_transaction_id: str = Field(min_length=1, max_length=255)
    expected_revision: int = Field(ge=0)
    remaining_minor: int = Field(gt=0, strict=True)
    amount_minor: int = Field(gt=0, le=9_007_199_254_740_991, strict=True)

    @field_validator("amount_minor")
    @classmethod
    def exact_cents(cls, value: int) -> int:
        # The projection and App store the major-unit amount as a double.
        if posted_minor(value / 100) != value:
            raise ValueError("receipt amount cannot be represented exactly in cents")
        return value


class ReimbursementBatch(WriteBaseRequest):
    model_config = ConfigDict(extra="forbid")
    account_id: str = Field(min_length=1, max_length=255)
    account_name: str = Field(min_length=1, max_length=255)
    currency: str = Field(min_length=1, max_length=16)
    exchange_rate: float | None = Field(default=None, gt=0, allow_inf_nan=False)
    happened_at: datetime
    note: str | None = Field(default=None, max_length=255)
    allocations: list[Allocation] = Field(min_length=2, max_length=MAX_BATCH_SIZE)


class ReceiptEdit(Allocation):
    receipt_id: str = Field(min_length=1, max_length=255)
    # Further reimbursements or refunds may already cover the entire expense.
    remaining_minor: int = Field(ge=0, strict=True)


class ReimbursementBatchUpdate(WriteBaseRequest):
    model_config = ConfigDict(extra="forbid")
    reimbursement_batch_id: str | None = Field(min_length=1, max_length=128)
    account_id: str | None = Field(default=None, min_length=1, max_length=255)
    account_name: str | None = Field(default=None, min_length=1, max_length=255)
    currency: str = Field(min_length=1, max_length=16)
    happened_at: datetime | None = None
    note: str | None = Field(default=None, max_length=255)
    allocations: list[ReceiptEdit] = Field(min_length=2, max_length=MAX_BATCH_SIZE)


def _changed():
    return HTTPException(
        409,
        detail={"message": "Reimbursement selection changed", "error_code": "REVISION_CONFLICT"},
    )


def _receiving_account(
    db: Session, ledger: Ledger, user: User, account_id: str, account_name: str, currency: str
) -> UserAccountProjection:
    account = db.get(
        UserAccountProjection, (ledger.user_id, account_id), populate_existing=True
    )
    if (
        not account
        or account.hidden
        or account.name != account_name
        or (account.currency or ledger.currency or "CNY").upper() != currency
        or (ledger.user_id != user.id and account.exclude_from_total)
    ):
        raise _changed()
    return account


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
    account = _receiving_account(db, ledger, user, req.account_id, req.account_name, currency)
    expenses, remaining = expense_balances(db, ledger, ids)

    batch_id = str(uuid4())
    clean_note = (req.note or "").strip() or None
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
                **({"note": clean_note} if clean_note is not None else {}),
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
    ledger, replay = await run_in_threadpool(
        prepare_batch_write, db, current_user, ledger_id, request, payload, device_id, idempotency_key,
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


def _load_receipts(
    db: Session, ledger: Ledger, user: User, req: ReimbursementBatchUpdate
) -> dict:
    # Under the writer lock, compare against the complete batch, never just
    # the rows left on a filtered page. The original link is immutable.
    edits = {edit.receipt_id: edit for edit in req.allocations}
    if len(edits) != len(req.allocations):
        raise HTTPException(422, "duplicate reimbursement receipt")
    if (req.account_id is None) != (req.account_name is None):
        raise HTTPException(422, "account_id and account_name must be supplied together")
    currency = req.currency.upper()
    if req.account_id and req.account_name:
        _receiving_account(db, ledger, user, req.account_id, req.account_name, currency)
    try:
        rows, remaining = reimbursement_batch(db, ledger, req.allocations[0].receipt_id)
    except SettlementConflict as exc:
        raise _changed() from exc
    if len(rows) != len(edits):
        raise _changed()
    for row in rows:
        edit = edits.get(row.sync_id)
        if (
            not edit
            or row.financial_details.get("reimbursement_batch_id") != req.reimbursement_batch_id
            or (row.currency_code or ledger.currency or "CNY").upper() != currency
            or row.settlement_origin_id != edit.original_transaction_id
            or row.source_change_id != edit.expected_revision
            or remaining[row.sync_id] != edit.remaining_minor
        ):
            raise _changed()
    return {"items": [_projection_row_to_tx_dict(row) for row in rows]}


def _update_receipts(
    snapshot: dict, ledger: Ledger, user: User, req: ReimbursementBatchUpdate
) -> tuple[dict, str]:
    # The first confirmed edit gives a historical, inferred batch a durable ID.
    batch_id = req.reimbursement_batch_id or str(uuid4())
    edits = {edit.receipt_id: edit for edit in req.allocations}
    update_note = "note" in req.model_fields_set
    clean_note = (req.note or "").strip() or None if update_note else None
    items = []
    for item in snapshot["items"]:
        key = item["syncId"]
        changes = {}
        if req.account_id and (item.get("accountId"), item.get("accountName")) != (
            req.account_id, req.account_name
        ):
            changes.update(account_id=req.account_id, account_name=req.account_name)
        if req.happened_at is not None and as_utc(req.happened_at).isoformat() != item["happenedAt"]:
            changes["happened_at"] = req.happened_at
        if update_note and clean_note != ((item.get("note") or "").strip() or None):
            changes["note"] = clean_note
        if edits[key].amount_minor != posted_minor(item["amount"]):
            # update_transaction rescales each original nativeAmount at its own historic rate.
            changes["amount"] = edits[key].amount_minor / 100
        if req.reimbursement_batch_id is None:
            changes["financial_details"] = {**item["financialDetails"], "reimbursement_batch_id": batch_id}
        if changes:
            payload = _payload_with_actor(changes, user, ledger=ledger)
            item = update_transaction({"items": [item]}, key, payload)["items"][0]
        items.append(item)
    return {"items": items}, batch_id


@router.patch(
    "/ledgers/{ledger_id}/reimbursements",
    response_model=WriteCommitMeta,
    responses=_WRITE_RESPONSES,
)
async def edit_reimbursement_batch(
    ledger_id: str,
    req: ReimbursementBatchUpdate,
    request: Request,
    idempotency_key: str = Header(min_length=1, max_length=128, alias="Idempotency-Key"),
    device_id: str = Header(default="web-console", alias="X-Device-ID"),
    _scopes: set[str] = Depends(_WRITE_SCOPE_DEP),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    payload = req.model_dump(mode="json")
    ledger, replay = await run_in_threadpool(
        prepare_batch_write, db, current_user, ledger_id, request, payload, device_id, idempotency_key,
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
        audit_action="web_reimbursement_batch_update",
        prepare_snapshot=lambda now: (_load_receipts(db, ledger, current_user, req), []),
        mutate=lambda snapshot: _update_receipts(snapshot, ledger, current_user, req),
    )
