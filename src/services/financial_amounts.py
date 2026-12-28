"""Exact, currency-agnostic arithmetic in integer minor units."""

from dataclasses import dataclass


@dataclass(frozen=True)
class TransferAmounts:
    debit: int
    credit: int
    fee: int
    discount: int


@dataclass(frozen=True)
class Settlement:
    applied: int
    excess: int
    remaining: int


def expense_paid(gross: int, discount: int = 0) -> int:
    if not 0 <= discount <= gross:
        raise ValueError("discount must be between zero and the gross amount")
    return gross - discount


def transfer_amounts(principal: int, fee: int = 0, discount: int = 0) -> TransferAmounts:
    """Principal is what the destination receives, before funding-side adjustments."""
    if principal < 0 or fee < 0:
        raise ValueError("principal and fee must be nonnegative")
    return TransferAmounts(expense_paid(principal + fee, discount), principal, fee, discount)


def settle_amount(available: int, received: int) -> Settlement:
    """Allocate only the available balance; preserve the entire amount received."""
    if available < 0 or received < 0:
        raise ValueError("settlement amounts must be nonnegative")
    applied = min(available, received)
    return Settlement(applied, received - applied, available - applied)
