"""Allow one confirmation per transaction and statement source, protect order IDs."""

import sqlalchemy as sa
from alembic import op

revision = "0036_statement_sources"
down_revision = "0035_merge_accounts_statements"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # All rows before this migration are credit-card statements. Keep their
    # existing one-bank-line-per-transaction constraint within that namespace.
    with op.batch_alter_table("statement_lines") as batch:
        batch.add_column(sa.Column("channel", sa.String(16), nullable=False, server_default="bank"))
        batch.add_column(sa.Column("order_claim", sa.String(64), nullable=True))
        batch.drop_constraint("uq_statement_transaction", type_="unique")
        batch.create_unique_constraint("uq_statement_channel_tx", ["ledger_id", "tx_id", "channel"])
        batch.create_unique_constraint("uq_statement_order_claim", ["order_claim"])


def downgrade() -> None:
    if op.get_bind().scalar(
        sa.text("SELECT 1 FROM statement_lines WHERE channel <> 'bank' LIMIT 1")
    ):
        raise RuntimeError(
            "Cannot downgrade while payment statements exist. Restore a compatible backup."
        )
    with op.batch_alter_table("statement_lines") as batch:
        batch.drop_constraint("uq_statement_channel_tx", type_="unique")
        batch.drop_constraint("uq_statement_order_claim", type_="unique")
        batch.create_unique_constraint("uq_statement_transaction", ["ledger_id", "tx_id"])
        batch.drop_column("order_claim")
        batch.drop_column("channel")
