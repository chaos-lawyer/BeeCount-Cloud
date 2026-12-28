"""Join the released account icon and statement mailbox migration histories."""

revision = "0035_merge_accounts_statements"
down_revision = ("0033_account_brand_icon", "0034_statement_mailbox")
branch_labels = None
depends_on = None


def upgrade() -> None:
    pass


def downgrade() -> None:
    pass
