"""Merge the search indexes and ledger category preferences."""

revision = "0040_merge_search_category_prefs"
down_revision = ("0038_search_fts_and_tx_tags", "0039_ledger_category_prefs")
branch_labels = None
depends_on = None


def upgrade() -> None:
    pass


def downgrade() -> None:
    pass
