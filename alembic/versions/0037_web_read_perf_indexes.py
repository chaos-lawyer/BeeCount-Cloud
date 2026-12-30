"""Add composite indexes for web read and search performance."""

from alembic import op

revision = "0037_web_read_perf_indexes"
down_revision = "0036_statement_sources"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_index(
        "ix_read_tx_ledger_from_account",
        "read_tx_projection",
        ["ledger_id", "from_account_sync_id"],
        unique=False,
    )
    op.create_index(
        "ix_read_tx_ledger_to_account",
        "read_tx_projection",
        ["ledger_id", "to_account_sync_id"],
        unique=False,
    )
    op.create_index(
        "ix_read_tx_ledger_type_time",
        "read_tx_projection",
        ["ledger_id", "tx_type", "happened_at"],
        unique=False,
    )
    op.create_index(
        "ix_user_cat_parent",
        "user_category_projection",
        ["user_id", "parent_sync_id"],
        unique=False,
    )
    op.create_index(
        "idx_sync_changes_ledger_type_cursor",
        "sync_changes",
        ["ledger_id", "entity_type", "change_id"],
        unique=False,
    )


def downgrade() -> None:
    op.drop_index("idx_sync_changes_ledger_type_cursor", table_name="sync_changes")
    op.drop_index("ix_user_cat_parent", table_name="user_category_projection")
    op.drop_index("ix_read_tx_ledger_type_time", table_name="read_tx_projection")
    op.drop_index("ix_read_tx_ledger_to_account", table_name="read_tx_projection")
    op.drop_index("ix_read_tx_ledger_from_account", table_name="read_tx_projection")
