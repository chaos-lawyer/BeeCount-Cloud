"""Private bank statements, decisions and durable commit receipts."""

import sqlalchemy as sa
from alembic import op

revision = "0033_statement_reconciliation"
down_revision = "0032_mcp_oauth"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # An installation can have been restamped at an earlier finance revision.
    tables = set(sa.inspect(op.get_bind()).get_table_names())
    if "bank_statements" not in tables:
        op.create_table(
            "bank_statements",
            sa.Column("id", sa.String(36), primary_key=True),
            sa.Column(
                "user_id",
                sa.String(36),
                sa.ForeignKey("users.id", ondelete="CASCADE"),
                nullable=False,
            ),
            sa.Column("ledger_id", sa.String(36), sa.ForeignKey("ledgers.id", ondelete="SET NULL")),
            sa.Column("fingerprint", sa.String(64), nullable=False),
            sa.Column("cycle", sa.String(64), nullable=False),
            sa.Column("summary", sa.JSON(), nullable=False),
            sa.Column("bindings", sa.JSON(), nullable=False),
            sa.Column("version", sa.Integer(), nullable=False),
            sa.Column("processed", sa.Integer(), nullable=False),
            sa.Column("conflict", sa.Boolean(), nullable=False),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
            sa.UniqueConstraint("user_id", "fingerprint", name="uq_statement_content"),
        )
        op.create_index("ix_statement_cycle", "bank_statements", ["user_id", "cycle"])
        op.create_index("ix_statement_recent", "bank_statements", ["user_id", "created_at"])
    if "statement_lines" not in tables:
        op.create_table(
            "statement_lines",
            sa.Column("id", sa.String(36), primary_key=True),
            sa.Column(
                "statement_id",
                sa.String(36),
                sa.ForeignKey("bank_statements.id", ondelete="CASCADE"),
                nullable=False,
            ),
            sa.Column("position", sa.Integer(), nullable=False),
            sa.Column("facts", sa.JSON(), nullable=False),
            sa.Column("draft", sa.JSON()),
            sa.Column("result", sa.JSON()),
            sa.Column("ledger_id", sa.String(36), sa.ForeignKey("ledgers.id", ondelete="SET NULL")),
            sa.Column("tx_id", sa.String(255)),
            sa.Column("card_id", sa.String(255)),
            sa.UniqueConstraint("statement_id", "position", name="uq_statement_position"),
            sa.UniqueConstraint("ledger_id", "tx_id", name="uq_statement_transaction"),
        )
    if "statement_receipts" not in tables:
        op.create_table(
            "statement_receipts",
            sa.Column(
                "user_id",
                sa.String(36),
                sa.ForeignKey("users.id", ondelete="CASCADE"),
                primary_key=True,
            ),
            sa.Column("key", sa.String(128), primary_key=True),
            sa.Column(
                "statement_id",
                sa.String(36),
                sa.ForeignKey("bank_statements.id", ondelete="CASCADE"),
                nullable=False,
            ),
            sa.Column("request_hash", sa.String(64), nullable=False),
            sa.Column("response", sa.JSON(), nullable=False),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        )


def downgrade() -> None:
    for table in ("statement_receipts", "statement_lines", "bank_statements"):
        op.drop_table(table)
