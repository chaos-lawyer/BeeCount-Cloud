"""Progress and lease for optional read-only statement collection."""

import sqlalchemy as sa
from alembic import op

revision = "0034_statement_mailbox"
down_revision = "0033_statement_reconciliation"
branch_labels = None
depends_on = None


def upgrade() -> None:
    if sa.inspect(op.get_bind()).has_table("statement_mailboxes"):
        return
    op.create_table(
        "statement_mailboxes",
        sa.Column("source_id", sa.String(64), primary_key=True),
        sa.Column(
            "user_id", sa.String(36), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False
        ),
        sa.Column("validity", sa.BigInteger()),
        sa.Column("last_uid", sa.BigInteger(), nullable=False),
        sa.Column("lease_id", sa.String(36)),
        sa.Column("lease_until", sa.BigInteger(), nullable=False),
        sa.Column("checked_at", sa.BigInteger(), nullable=False),
        sa.Column("state", sa.String(16), nullable=False),
        sa.Column("added", sa.Integer(), nullable=False),
        sa.Column("skipped", sa.Integer(), nullable=False),
    )


def downgrade() -> None:
    op.drop_table("statement_mailboxes")
