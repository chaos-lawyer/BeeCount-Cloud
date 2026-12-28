"""Linked settlements use ordinary income rows for cash and a ledger-scoped link."""

from datetime import timezone
from typing import Literal

from sqlalchemy import case, func, select
from sqlalchemy.orm import aliased
from sqlalchemy.orm import Session

from ..models import Ledger, ReadTxProjection, UserAccountProjection
from .financial_amounts import settle_amount
from .financial_details import posted_minor


class SettlementConflict(ValueError):
    """A missing or incompatible original prevents changing a settlement."""


def has_receipts(db: Session, ledger_id: str, sync_id: str, *, reimbursement_only: bool = False) -> bool:
    query = select(ReadTxProjection.sync_id).where(
        ReadTxProjection.ledger_id == ledger_id,
        ReadTxProjection.settlement_origin_id == sync_id,
    )
    if reimbursement_only:
        query = query.where(
            ReadTxProjection.financial_details["settlement_kind"].as_string() == "reimbursement_receipt"
        )
    return db.scalar(query.limit(1)) is not None


def validate_receipt(db: Session, ledger_id: str, sync_id: str, values: dict) -> None:
    detail = values["financial_details"]
    origin_id = detail["original_transaction_id"]
    origin = db.get(ReadTxProjection, (ledger_id, origin_id))
    if origin is None or origin_id == sync_id or origin.tx_type != "expense":
        raise SettlementConflict("settlement requires an original expense in the same ledger")
    if detail["settlement_kind"] == "reimbursement_receipt" and not (
        (origin.financial_details or {}).get("reimbursable")
    ):
        raise SettlementConflict("original expense is not marked for reimbursement")
    try:
        posted_minor(origin.amount)
    except ValueError as error:
        raise SettlementConflict("original expense cannot be allocated to whole cents") from error
    ledger = db.get(Ledger, ledger_id)
    assert ledger is not None
    base_currency = (ledger.currency or "CNY").upper()
    if (origin.currency_code or base_currency).upper() != (
        values["currency_code"] or base_currency
    ).upper():
        raise SettlementConflict("receipt and original expense must use the same currency")
    if not values["account_sync_id"]:
        raise SettlementConflict("settlement requires a receiving account")
    account = db.get(UserAccountProjection, (ledger.user_id, values["account_sync_id"]))
    if account is None or (account.currency or base_currency).upper() != (
        values["currency_code"] or base_currency
    ).upper():
        raise SettlementConflict("receiving account must exist in the receipt currency")


def pending_reimbursement_column():
    detail = ReadTxProjection.financial_details
    return func.coalesce(detail["reimbursable"].as_boolean(), False).is_(True) & (
        func.coalesce(detail["reimbursement_closed"].as_boolean(), False).is_(False)
    )


ReimbursementView = Literal["pending", "closed", "receipts"]


def reimbursement_filter(view: ReimbursementView):
    transaction = ReadTxProjection
    details = transaction.financial_details
    if view == "receipts":
        return (transaction.tx_type == "income") & (
            details["settlement_kind"].as_string() == "reimbursement_receipt"
        )
    receipt = aliased(ReadTxProjection)
    applied = select(func.coalesce(func.sum(func.round(receipt.amount * 100)), 0)).where(
        receipt.ledger_id == transaction.ledger_id,
        receipt.settlement_origin_id == transaction.sync_id,
    ).correlate(transaction).scalar_subquery()
    manually_closed = func.coalesce(details["reimbursement_closed"].as_boolean(), False)
    closed = manually_closed.is_(True) | (applied >= func.round(transaction.amount * 100))
    return (
        (transaction.tx_type == "expense")
        & details["reimbursable"].as_boolean().is_(True)
        & (closed if view == "closed" else ~closed)
    )


def settled_expense_column():
    """Deduct the applied total from the original period, in ledger currency."""
    receipt = aliased(ReadTxProjection)
    received = select(func.coalesce(func.sum(receipt.amount), 0.0)).where(
        receipt.ledger_id == ReadTxProjection.ledger_id,
        receipt.settlement_origin_id == ReadTxProjection.sync_id,
    ).correlate(ReadTxProjection).scalar_subquery()
    remaining = ReadTxProjection.amount - received
    native = func.coalesce(ReadTxProjection.native_amount, ReadTxProjection.amount)
    return case(
        (received <= 0, native),
        (remaining <= 0, 0.0),
        else_=remaining * func.coalesce(native / func.nullif(ReadTxProjection.amount, 0), 1.0),
    )


def settlement_excess_column():
    """Credit only the excess left after earlier receipts applied to the same expense."""
    original = aliased(ReadTxProjection)
    earlier = aliased(ReadTxProjection)
    origin_amount = select(original.amount).where(
        original.ledger_id == ReadTxProjection.ledger_id,
        original.sync_id == ReadTxProjection.settlement_origin_id,
    ).correlate(ReadTxProjection).scalar_subquery()
    previous = select(func.coalesce(func.sum(earlier.amount), 0.0)).where(
        earlier.ledger_id == ReadTxProjection.ledger_id,
        earlier.settlement_origin_id == ReadTxProjection.settlement_origin_id,
        (earlier.happened_at < ReadTxProjection.happened_at) | (
            (earlier.happened_at == ReadTxProjection.happened_at)
            & (earlier.sync_id < ReadTxProjection.sync_id)
        ),
    ).correlate(ReadTxProjection).scalar_subquery()
    available = func.coalesce(origin_amount, 0.0) - previous
    excess = ReadTxProjection.amount - case((available > 0, available), else_=0.0)
    native = func.coalesce(ReadTxProjection.native_amount, ReadTxProjection.amount)
    return case(
        (excess > 0, excess * func.coalesce(native / func.nullif(ReadTxProjection.amount, 0), 1.0)),
        else_=0.0,
    )


def settlement_summary(db: Session, origin: ReadTxProjection) -> dict:
    if origin.tx_type != "expense":
        raise SettlementConflict("settlement summary requires an expense")
    try:
        amount = posted_minor(origin.amount)
    except ValueError as error:
        raise SettlementConflict("original expense cannot be allocated to whole cents") from error
    receipts = db.scalars(select(ReadTxProjection).where(
        ReadTxProjection.ledger_id == origin.ledger_id,
        ReadTxProjection.settlement_origin_id == origin.sync_id,
    ).order_by(ReadTxProjection.happened_at, ReadTxProjection.sync_id)).all()
    rows = []
    remaining = amount
    for receipt in receipts:
        received = posted_minor(receipt.amount, positive=True)
        applied = settle_amount(remaining, received)
        remaining = applied.remaining
        rows.append({
            "id": receipt.sync_id,
            "kind": (receipt.financial_details or {})["settlement_kind"],
            "happened_at": (receipt.happened_at if receipt.happened_at.tzinfo
                            else receipt.happened_at.replace(tzinfo=timezone.utc)),
            "account_id": receipt.account_sync_id,
            "received_minor": received,
            "applied_minor": applied.applied,
            "excess_minor": applied.excess,
        })
    details = origin.financial_details or {}
    return {
        "original_transaction_id": origin.sync_id,
        "original_amount_minor": amount,
        "received_minor": sum(item["received_minor"] for item in rows),
        "excess_minor": sum(item["excess_minor"] for item in rows),
        "remaining_minor": remaining,
        "reimbursable": bool(details.get("reimbursable")),
        "reimbursement_closed": bool(details.get("reimbursement_closed")),
        "receipts": rows,
    }
