"""Reconcile the independently released finance and annual reminder migrations."""

revision = "0031_merge_finance_and_reminders"
down_revision = ("0030_tx_financial_details", "0030_annual_reminders")
branch_labels = None
depends_on = None


def upgrade() -> None:
    pass


def downgrade() -> None:
    pass
