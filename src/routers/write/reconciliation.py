"""Write a reviewed statement line in the caller's transaction."""

from typing import Any

from fastapi import HTTPException
from sqlalchemy.orm import Session

from ...models import Ledger, User, UserAccountProjection, UserCategoryProjection
from ...schemas import WriteTransactionCreateRequest, WriteTransactionUpdateRequest
from ...services.financial_details import posted_minor
from ...services.settlements import has_receipts
from ._shared import (
    _load_tx_item_for_write,
    _payload_with_actor,
    _stage_transaction_upsert,
    _utcnow,
)

# Denormalized names are derived from the owner's dictionary. In particular,
# review cannot replace tags, attachments, exclusions or settlement metadata.
_FIELDS = {
    "tx_type", "amount", "currency_code", "happened_at", "note",
    "account_id", "from_account_id", "to_account_id", "category_id",
}


def _review_fields(fields: dict, creating: bool) -> dict[str, Any]:
    allowed = _FIELDS | {"financial_details"} if creating else _FIELDS
    if not fields or fields.keys() - allowed or isinstance(fields.get("amount"), bool):
        raise HTTPException(422, "Invalid reconciliation fields")
    try:
        model = WriteTransactionCreateRequest if creating else WriteTransactionUpdateRequest
        data = model.model_validate({**fields, "base_change_id": 0})
        if "amount" in fields:
            posted_minor(data.amount, positive=True)
        if "happened_at" in fields and data.happened_at is None:
            raise ValueError
        if data.financial_details is not None:
            details = data.financial_details
            is_card_payment = data.tx_type == "transfer" and details.model_dump(exclude_unset=True) == {
                "is_repayment": True,
            }
            if details.settlement_kind != "refund" and not is_card_payment:
                raise ValueError
    except ValueError as exc:
        raise HTTPException(422, "Invalid reconciliation transaction") from exc
    return data.model_dump(mode="json", exclude_unset=True, exclude={"base_change_id"})


def _resolve_references(
    db: Session, ledger: Ledger, payload: dict, previous: dict,
) -> None:
    kind = payload.get("tx_type", previous.get("type", "expense"))
    currency = (ledger.currency or "CNY").upper()
    if (
        (payload.get("currency_code", currency) or "").upper() != currency
        or (previous.get("currencyCode") or currency).upper() != currency
    ):
        raise HTTPException(422, "Transaction and ledger currencies must match")
    accounts: tuple[tuple[str, str], ...]
    if kind == "transfer":
        accounts = (("from_account", "fromAccountId"), ("to_account", "toAccountId"))
        if payload.get("account_id"):
            raise HTTPException(422, "Transfer requires two accounts")
    else:
        accounts = (("account", "accountId"),)
        if payload.get("from_account_id") or payload.get("to_account_id"):
            raise HTTPException(422, "Only transfers have sending and receiving accounts")

    seen = set()
    for key, existing_key in accounts:
        account_id = payload.get(f"{key}_id", previous.get(existing_key))
        if not account_id or account_id in seen:
            raise HTTPException(422, "Select an account and use different accounts for a transfer")
        seen.add(account_id)
        account = db.get(UserAccountProjection, (ledger.user_id, account_id), populate_existing=True)
        if account is None or (account.currency or currency).upper() != currency:
            raise HTTPException(422, "Invalid account or currency")
        if f"{key}_id" in payload:
            payload[f"{key}_name"] = account.name

    if "category_id" in payload:
        category_id = payload["category_id"]
        if category_id is None:
            payload.update(category_name=None, category_kind=None)
        else:
            category = db.get(UserCategoryProjection, (ledger.user_id, category_id), populate_existing=True)
            if category is None or category.kind != kind:
                raise HTTPException(422, "Invalid transaction category")
            payload.update(category_name=category.name, category_kind=category.kind)


def apply_transaction(
    db: Session,
    ledger: Ledger,
    user: User,
    device_id: str,
    tx_id: str | None,
    expected_revision: int | None,
    fields: dict,
) -> tuple[str, int]:
    """Caller verifies private ledger access, locks it and commits the review and write together."""
    if user.id != ledger.user_id or not user.is_enabled:
        raise HTTPException(403, "Reconciliation requires the ledger owner")
    if (tx_id is None) != (expected_revision is None):
        raise HTTPException(422, "A correction requires a transaction and its revision")

    payload = _payload_with_actor(_review_fields(fields, tx_id is None), user)
    previous = None
    if tx_id is not None:
        previous = _load_tx_item_for_write(db, ledger, tx_id, expected_revision, payload)
        # A note never changes the cash flow or breaks an existing settlement.
        # Ordinary expenses may carry a discount; their amount is already net.
        details = previous.get("financialDetails") or {}
        if fields.keys() - {"note"} and (
            previous["type"] not in ("expense", "income")
            or payload.get("tx_type", previous["type"]) != previous["type"]
            or details.get("reimbursable")
            or details.get("settlement_kind")
            or details.get("debt_kind")
            or has_receipts(db, ledger.id, tx_id)
        ):
            raise HTTPException(409, "Only the note can be changed for this transaction")

    _resolve_references(db, ledger, payload, previous or {})
    change = _stage_transaction_upsert(
        db, ledger=ledger, current_user=user, device_id=device_id,
        now=_utcnow(), mutate_payload=payload, previous=previous,
    )
    return change.entity_sync_id, change.change_id
