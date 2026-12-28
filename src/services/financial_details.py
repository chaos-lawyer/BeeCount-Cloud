"""Shared transaction extension carried by Cloud, Web, Android and MCP."""

from decimal import Decimal, InvalidOperation
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator
from sqlalchemy import func

from .financial_amounts import expense_paid, transfer_amounts


DebtKind = Literal["borrow", "lend", "repay", "collect"]


class FinancialDetails(BaseModel):
    model_config = ConfigDict(extra="forbid")

    reimbursable: bool = False
    discount_minor: int = Field(default=0, ge=0, le=9_007_199_254_740_991, strict=True)
    fee_minor: int = Field(default=0, ge=0, le=9_007_199_254_740_991, strict=True)
    fee_mode: Literal["added", "deducted"] = "added"
    settlement_kind: Literal["refund", "reimbursement_receipt"] | None = None
    original_transaction_id: str | None = Field(default=None, min_length=1, max_length=255)
    reimbursement_batch_id: str | None = Field(default=None, min_length=1, max_length=128)
    reimbursement_closed: bool = False
    debt_kind: DebtKind | None = None
    debt_origin_id: str | None = Field(default=None, min_length=1, max_length=255)

    @model_validator(mode="after")
    def validate_link(self) -> "FinancialDetails":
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
        return self


def financial_details_for(kind: str, value: object, amount: object = None) -> dict | None:
    if value is None:
        return None
    detail = FinancialDetails.model_validate(value)
    if detail.debt_kind and kind != "transfer":
        raise ValueError("debt principal requires a transfer")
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
    if not (detail.reimbursable or detail.discount_minor or detail.fee_minor or detail.debt_kind):
        return None
    if amount is not None:
        posted = posted_minor(amount, positive=detail.debt_kind is not None)
        if kind == "transfer" and detail.discount_minor > posted + detail.fee_minor:
            raise ValueError("discount cannot exceed the transfer debit before discount")
    return detail.model_dump(exclude_none=True)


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
