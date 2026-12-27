"""Preserve itemized transaction adjustments in the read projection."""

import sqlalchemy as sa
from alembic import op

revision = "0030_tx_financial_details"
down_revision = "0029_account_exclude_from_total"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("read_tx_projection", sa.Column("financial_details", sa.JSON(), nullable=True))
    op.add_column("read_tx_projection", sa.Column("settlement_origin_id", sa.String(255), nullable=True))
    op.create_index("ix_read_tx_settlement_origin", "read_tx_projection", ["ledger_id", "settlement_origin_id"])


    op.create_table(
        "qianji_migration_records",
        sa.Column("ledger_id", sa.String(36), sa.ForeignKey("ledgers.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("source_key", sa.Text(), primary_key=True),
        sa.Column("source_kind", sa.String(32), nullable=False),
        sa.Column("disposition", sa.String(16), nullable=False),
        sa.Column("tx_id", sa.String(255), nullable=True),
        sa.Column("raw", sa.JSON(), nullable=False),
    )


def downgrade() -> None:
    op.drop_table("qianji_migration_records")
    op.drop_index("ix_read_tx_settlement_origin", table_name="read_tx_projection")
    op.drop_column("read_tx_projection", "settlement_origin_id")
    op.drop_column("read_tx_projection", "financial_details")
