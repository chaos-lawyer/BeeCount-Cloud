"""Shared transaction extension carried by Cloud, Web, Android and MCP."""

from decimal import Decimal, InvalidOperation
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator
from sqlalchemy import func

from .financial_amounts import expense_paid, transfer_amounts


DebtKind = Literal["borrow", "lend", "repay", "collect"]


class ExpenseSplit(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    category_id: str = Field(min_length=1, max_length=255)
    category_name: str = Field(min_length=1, max_length=255)
    amount_minor: int = Field(strict=True, gt=0, le=9_007_199_254_740_991)


class ExpenseShare(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    name: str = Field(min_length=1, max_length=80)
    amount_minor: int = Field(strict=True, gt=0, le=9_007_199_254_740_991)


class FinancialDetails(BaseModel):
    model_config = ConfigDict(extra="forbid")

    splits: list[ExpenseSplit] | None = Field(default=None, min_length=2, max_length=50)
    refund_category_id: str | None = Field(default=None, min_length=1, max_length=255)
    payer: str | None = Field(default=None, min_length=1, max_length=80)
    shares: list[ExpenseShare] | None = Field(default=None, min_length=1, max_length=50)
    reimbursable: bool = False
    discount_minor: int = Field(default=0, ge=0, le=9_007_199_254_740_991, strict=True)
    fee_minor: int = Field(default=0, ge=0, le=9_007_199_254_740_991, strict=True)
    fee_mode: Literal["added", "deducted"] = "added"
    settlement_kind: Literal["refund", "reimbursement_receipt"] | None = None
    original_transaction_id: str | None = Field(default=None, min_length=1, max_length=255)
    reimbursement_batch_id: str | None = Field(default=None, min_length=1, max_length=128)
    reimbursement_closed: bool = False
    # None leaves older transfers unclassified. False explicitly means an ordinary transfer.
    is_repayment: bool | None = Field(default=None, strict=True)
    debt_kind: DebtKind | None = None
    debt_origin_id: str | None = Field(default=None, min_length=1, max_length=255)

    @model_validator(mode="after")
    def validate_link(self) -> "FinancialDetails":
        categories = {part.category_id for part in self.splits or ()}
        if len(categories) != len(self.splits or ()):
            raise ValueError("duplicate split category")
        if self.refund_category_id and self.refund_category_id not in categories:
            raise ValueError("refund category must be part of the split")
        if self.payer and not self.payer.strip():
            raise ValueError("empty payer")
        if self.shares and len({part.name for part in self.shares}) != len(self.shares):
            raise ValueError("duplicate share name")
        if bool(self.settlement_kind) != bool(self.original_transaction_id):
            raise ValueError("settlement kind and original transaction are required together")
        if self.reimbursement_batch_id is not None and (
            self.settlement_kind != "reimbursement_receipt" or not self.reimbursement_batch_id.strip()
        ):
            raise ValueError("only reimbursements can have a batch ID")
        if self.reimbursement_closed and not self.reimbursable:
            raise ValueError("only reimbursable expenses can be closed")
        if self.debt_origin_id and self.debt_kind not in {"repay", "collect"}:
            raise ValueError("only debt repayments and collections can link an origin")
        if self.is_repayment is not None and self.debt_kind:
            raise ValueError("debt transactions cannot specify a card repayment flag")
        return self


def can_be_card_payment(details: dict | None) -> bool:
    """For transfers into a credit card, preserve the legacy default unless explicitly ruled out."""
    return not details or (not details.get("debt_kind") and details.get("is_repayment") is not False)


def financial_details_for(kind: str, value: object, amount: object = None) -> dict | None:
    if value is None:
        return None
    detail = FinancialDetails.model_validate(value)
    allocated = detail.splits or detail.shares or detail.payer
    if allocated:
        if kind != "expense":
            raise ValueError("only expenses may have allocations")
        for parts in (detail.splits, detail.shares):
            if parts and amount is not None and sum(p.amount_minor for p in parts) != posted_minor(amount):
                raise ValueError("allocation must equal the amount paid")
    if detail.debt_kind and kind != "transfer":
        raise ValueError("debt principal requires a transfer")
    if detail.is_repayment is not None and kind != "transfer":
        raise ValueError("repayment classification requires a transfer")
    if detail.settlement_kind and kind != "income":
        raise ValueError("settlement receipts must be income transactions")
    if detail.settlement_kind:
        if detail.discount_minor or detail.fee_minor or detail.reimbursable or detail.debt_kind:
            raise ValueError("settlement receipts record only cash actually received")
        if amount is not None:
            posted_minor(amount, positive=True)
        return detail.model_dump(exclude_none=True)
    if kind not in {"expense", "transfer"}:
        return None
    if kind == "expense":
        detail.fee_minor = 0
        detail.fee_mode = "added"
    else:
        detail.reimbursable = False
        detail.reimbursement_closed = False
    if not (allocated or detail.reimbursable or detail.discount_minor or detail.fee_minor
            or detail.debt_kind or detail.is_repayment is not None):
        return None
    if amount is not None:
        posted = posted_minor(amount, positive=detail.debt_kind is not None)
        if kind == "transfer" and detail.discount_minor > posted + detail.fee_minor:
            raise ValueError("discount cannot exceed the transfer debit before discount")
    return detail.model_dump(exclude_none=True)


def validate_split_categories(db, owner_id: str, details: dict | None) -> None:
    """Resolve all references from the ledger owner's expense dictionary."""
    from sqlalchemy import select
    from ..models import UserCategoryProjection as Category

    parts = (details or {}).get("splits")
    if not parts:
        return
    ids = {p["category_id"] for p in parts}
    valid = set(db.scalars(select(Category.sync_id).where(
        Category.user_id == owner_id, Category.kind == "expense", Category.sync_id.in_(ids),
    )))
    if valid != ids:
        raise ValueError("Split categories must belong to the ledger owner's expense categories")


def posted_minor(amount: object, *, positive: bool = False) -> int:
    try:
        posted = Decimal(str(amount)) * 100
    except InvalidOperation as error:
        raise ValueError("invalid posted amount") from error
    if (not posted.is_finite() or not (0 <= posted <= 9_007_199_254_740_991)
            or posted != posted.to_integral_value() or (positive and not posted)):
        raise ValueError("adjusted transactions require a valid amount in cents")
    return int(posted)


def transfer_debit(amount: float, details: dict | None) -> float:
    fields = details or {}
    return amount + (fields.get("fee_minor", 0) - fields.get("discount_minor", 0)) / 100


def preview_recording(
    kind: Literal["expense", "transfer"], entered_minor: int, details: FinancialDetails,
) -> dict:
    """Return actual account amounts and the main transaction amount in minor units."""
    if entered_minor <= 0:
        raise ValueError("entered amount must be positive")
    if kind == "expense":
        if details.fee_minor:
            raise ValueError("transfer fees require a transfer")
        debit = expense_paid(entered_minor, details.discount_minor)
        financial_details_for(kind, details, Decimal(debit) / 100)
        return {"amount_minor": debit, "debit_minor": debit, "credit_minor": 0}
    if details.reimbursable:
        raise ValueError("reimbursement applies to expenses")
    principal = entered_minor - (details.fee_minor if details.fee_mode == "deducted" else 0)
    flow = transfer_amounts(principal, details.fee_minor, details.discount_minor)
    return {"amount_minor": flow.credit, "debit_minor": flow.debit, "credit_minor": flow.credit}


def transfer_fee_column(details):
    return func.coalesce(details["fee_minor"].as_integer(), 0) / 100.0


def transfer_debit_column(amount, details):
    return amount + transfer_fee_column(details) - (
        func.coalesce(details["discount_minor"].as_integer(), 0) / 100.0
    )


def allocated_amounts(parts: list[dict], net: float, gross: float, priority: str | None = None) -> list[float]:
    """Allocate the single ledger amount by cumulative cents, preserving its exact sum.

    A selected category absorbs the refund first. Any remainder is proportional.
    The last entry receives the rounding residual, including historical FX precision.
    """
    weights = [part["amount_minor"] for part in parts]
    total = sum(weights)
    if priority and gross > 0:
        refund = min(total, max(0, round(total * (1 - net / gross))))
        for i, part in enumerate(parts):
            if part.get("category_id") == priority:
                weights[i] -= min(weights[i], refund)
                break
    remaining = sum(weights)
    if remaining <= 0:
        return [0.0] * len(parts)
    cumulative = 0
    prev = 0.0
    result = []
    for weight in weights:
        cumulative += weight
        current = net if cumulative == remaining else int(net * 100 * cumulative / remaining + 0.500000001) / 100
        current = max(prev, min(net, current))
        result.append(current - prev)
        prev = current
    return result
