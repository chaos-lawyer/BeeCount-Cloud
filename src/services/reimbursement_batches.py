"""Ledger-scoped reimbursement batches shared by the editor and its write guard."""

from collections.abc import Sequence
from datetime import timedelta

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from ..models import Ledger
from ..models import ReadTxProjection as Tx
from .financial_details import posted_minor
from .settlements import SettlementConflict, reimbursement_filter

MAX_BATCH_SIZE = 500


def expense_balances(
    db: Session, ledger: Ledger, ids: set[str]
) -> tuple[dict[str, Tx], dict[str, int]]:
    """Keep signed balances until the receipt being edited has been added back."""
    expenses = {
        row.sync_id: row
        for row in db.scalars(
            select(Tx)
            .where(Tx.ledger_id == ledger.id, Tx.tx_type == "expense", Tx.sync_id.in_(ids))
            .execution_options(populate_existing=True)
        )
    }
    remaining = {key: posted_minor(row.amount) for key, row in expenses.items()}
    for original, amount in db.execute(
        select(Tx.settlement_origin_id, Tx.amount).where(
            Tx.ledger_id == ledger.id, Tx.settlement_origin_id.in_(ids)
        )
    ):
        if original in remaining:
            remaining[original] -= posted_minor(amount)
    return expenses, remaining


def reimbursement_batch(
    db: Session, ledger: Ledger, receipt_id: str
) -> tuple[Sequence[Tx], dict[str, int]]:
    """Resolve the entire group independently of any transaction list filters."""
    anchor = db.get(Tx, (ledger.id, receipt_id), populate_existing=True)
    if not anchor or (anchor.financial_details or {}).get("settlement_kind") != "reimbursement_receipt":
        return [], {}
    batch = anchor.financial_details.get("reimbursement_batch_id")
    base = (ledger.currency or "CNY").upper()
    currency = (anchor.currency_code or base).upper()
    batch_field = Tx.financial_details["reimbursement_batch_id"].as_string()
    query = select(Tx).where(
        Tx.ledger_id == ledger.id,
        Tx.settlement_origin_id.is_not(None),
        reimbursement_filter("receipts"),
    )
    if batch is not None:
        query = query.where(batch_field == batch)
    else:
        # Match read/_settlement_rows._members for older App imports. An
        # account and distinct originals are required for a safe inference.
        if not anchor.account_sync_id:
            raise SettlementConflict("missing receiving account")
        start = anchor.happened_at.replace(microsecond=0)
        query = query.where(
            batch_field.is_(None),
            Tx.account_sync_id == anchor.account_sync_id,
            func.upper(func.coalesce(Tx.currency_code, base)) == currency,
            Tx.happened_at >= start,
            Tx.happened_at < start + timedelta(seconds=1),
        )
    rows = db.scalars(
        query.order_by(Tx.happened_at.desc(), Tx.tx_index.desc(), Tx.sync_id.desc())
        .limit(MAX_BATCH_SIZE + 1)
        .execution_options(populate_existing=True)
    ).all()
    ids = {row.settlement_origin_id for row in rows if row.settlement_origin_id}
    if (
        len(rows) > MAX_BATCH_SIZE
        or len(ids) != len(rows)
        or not any(row.sync_id == receipt_id for row in rows)
        or any((row.currency_code or base).upper() != currency for row in rows)
    ):
        raise SettlementConflict("ambiguous reimbursement batch")
    expenses, balances = expense_balances(db, ledger, ids)
    remaining = {}
    for row in rows:
        key = row.settlement_origin_id
        original = expenses.get(key)
        if (
            not original
            or (original.currency_code or base).upper() != currency
            or not (original.financial_details or {}).get("reimbursable")
        ):
            raise SettlementConflict("reimbursement expense changed")
        remaining[row.sync_id] = max(0, balances[key] + posted_minor(row.amount))
    return rows, remaining
