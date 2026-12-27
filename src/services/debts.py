"""Debt principal uses the transfer's credited amount and a verified origin."""

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..models import Ledger, ReadTxProjection
from .financial_details import posted_minor
from .settlements import SettlementConflict


def _linked_debt_payments(ledger_id: str, origin_id: str):
    return select(ReadTxProjection).where(
        ReadTxProjection.ledger_id == ledger_id,
        ReadTxProjection.financial_details["debt_origin_id"].as_string() == origin_id,
    )


def has_debt_payments(db: Session, ledger_id: str, origin_id: str) -> bool:
    query = _linked_debt_payments(ledger_id, origin_id)
    return db.scalar(query.limit(1)) is not None


def validate_debt(db: Session, ledger_id: str, sync_id: str, existing, values: dict) -> None:
    details = values["financial_details"] or {}
    old = (existing.financial_details or {}) if existing else {}
    kind, origin_id = details.get("debt_kind"), details.get("debt_origin_id")
    if old.get("debt_origin_id") and (
        old["debt_origin_id"] != origin_id or old["debt_kind"] != kind
    ):
        raise SettlementConflict("reverse the debt payment before changing its link")
    if kind and (not values["from_account_sync_id"] or not values["to_account_sync_id"]
                 or values["from_account_sync_id"] == values["to_account_sync_id"]):
        raise SettlementConflict("debt principal requires distinct sending and receiving accounts")
    if not (origin_id or old.get("debt_kind") in {"borrow", "lend"}):
        return
    base = db.get(Ledger, ledger_id).currency or "CNY"
    currency = (values["currency_code"] or base).upper()
    if old.get("debt_kind") in {"borrow", "lend"}:
        payments = db.scalars(_linked_debt_payments(ledger_id, sync_id)).all()
        if payments and (
            kind != old["debt_kind"]
            or (existing.currency_code or base).upper() != currency
            or existing.from_account_sync_id != values["from_account_sync_id"]
            or existing.to_account_sync_id != values["to_account_sync_id"]
            or sum(posted_minor(row.amount) for row in payments) > posted_minor(values["amount"])
        ):
            raise SettlementConflict("the change would invalidate existing debt payments")
    if origin_id:
        origin = db.get(ReadTxProjection, (ledger_id, origin_id))
        expected = "borrow" if kind == "repay" else "lend"
        if (origin is None or origin_id == sync_id
                or (origin.financial_details or {}).get("debt_kind") != expected
                or (origin.currency_code or base).upper() != currency):
            raise SettlementConflict("debt payment requires a compatible principal in the same ledger")
        debt_side = (values["to_account_sync_id"], origin.from_account_sync_id) if kind == "repay" else (
            values["from_account_sync_id"], origin.to_account_sync_id
        )
        if not debt_side[0] or debt_side[0] != debt_side[1]:
            raise SettlementConflict("debt payment must use the original debt account")
        others = db.scalars(_linked_debt_payments(ledger_id, origin_id).where(
            ReadTxProjection.sync_id != sync_id,
        ))
        total = posted_minor(values["amount"]) + sum(posted_minor(row.amount) for row in others)
        if total > posted_minor(origin.amount):
            raise SettlementConflict("principal payment exceeds the outstanding debt")


def debt_summary(db: Session, origin: ReadTxProjection) -> dict:
    kind = (origin.financial_details or {}).get("debt_kind")
    if kind not in {"borrow", "lend"}:
        raise SettlementConflict("debt summary requires a borrowing or lending principal")
    payments = db.scalars(_linked_debt_payments(origin.ledger_id, origin.sync_id).order_by(
        ReadTxProjection.happened_at, ReadTxProjection.sync_id,
    )).all()
    amount = posted_minor(origin.amount)
    paid = sum(posted_minor(row.amount) for row in payments)
    return {
        "id": origin.sync_id, "kind": kind, "principal_minor": amount,
        "paid_minor": paid, "remaining_minor": amount - paid,
        "payments": [
            {"id": row.sync_id, "amount_minor": posted_minor(row.amount), "happened_at": row.happened_at}
            for row in payments
        ],
    }
