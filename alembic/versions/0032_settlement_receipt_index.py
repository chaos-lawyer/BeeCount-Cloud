"""Index earlier settlement receipts by ledger, origin and posting order."""

from alembic import op

revision = "0032_settlement_receipt_index"
down_revision = "0031_merge_finance_and_reminders"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_index(
        "ix_read_tx_settlement_origin_time",
        "read_tx_projection",
        ["ledger_id", "settlement_origin_id", "happened_at", "sync_id"],
    )


def downgrade() -> None:
    op.drop_index("ix_read_tx_settlement_origin_time", table_name="read_tx_projection")
