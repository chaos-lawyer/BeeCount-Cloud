"""Store category picker preferences on the ledger, leaving categories user-scoped."""

import sqlalchemy as sa
from alembic import op

revision = "0039_ledger_category_prefs"
down_revision = "0036_statement_sources"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "ledgers",
        sa.Column("category_preferences", sa.JSON(), nullable=False, server_default='{"disabled":[],"order":[]}'),
    )


def downgrade() -> None:
    op.drop_column("ledgers", "category_preferences")
