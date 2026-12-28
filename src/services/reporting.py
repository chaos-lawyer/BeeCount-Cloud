"""Financial expressions shared by workspace and member summaries."""
from sqlalchemy import case, false, func

from ..models import ReadTxProjection as Tx
from .financial_details import transfer_fee_column
from .settlements import pending_reimbursement_column, settled_expense_column, settlement_excess_column


def reporting_columns():
    native = func.coalesce(Tx.native_amount, Tx.amount)
    fee = transfer_fee_column(Tx.financial_details)
    has_fee = (Tx.tx_type == "transfer") & (fee > 0)
    receipt = Tx.settlement_origin_id.is_not(None)
    excess = settlement_excess_column()
    reportable = (
        (((Tx.exclude_from_stats == false()) & ~receipt) | (receipt & (excess > 0)))
        & ~pending_reimbursement_column()
    )
    kind = case((has_fee, "expense"), else_=Tx.tx_type)
    amount = case(
        (has_fee, fee * func.coalesce(native / func.nullif(Tx.amount, 0), 1.0)),
        (receipt, excess),
        (Tx.tx_type == "expense", settled_expense_column()),
        else_=native,
    )
    return reportable, native, has_fee, kind, amount
