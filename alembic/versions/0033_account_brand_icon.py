"""Persist an optional manually selected account brand icon."""

import sqlalchemy as sa
from alembic import op

revision = "0033_account_brand_icon"
down_revision = "0032_settlement_receipt_index"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("user_account_projection", sa.Column("brand_icon", sa.Text(), nullable=True))


def downgrade() -> None:
    op.drop_column("user_account_projection", "brand_icon")
