"""Add read_tx_tag relation table and FTS5/pg_trgm search index."""

import json
import sqlalchemy as sa
from alembic import op

revision = "0038_search_fts_and_tx_tags"
down_revision = "0037_web_read_perf_indexes"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("read_tx_projection", sa.Column("search_text", sa.Text(), nullable=True))

    op.create_table(
        "read_tx_tag",
        sa.Column("ledger_id", sa.String(36), sa.ForeignKey("ledgers.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("tx_sync_id", sa.String(255), primary_key=True),
        sa.Column("tag_sync_id", sa.String(255), primary_key=True),
    )
    op.create_index(
        "ix_read_tx_tag_ledger_tag",
        "read_tx_tag",
        ["ledger_id", "tag_sync_id", "tx_sync_id"],
        unique=False,
    )

    bind = op.get_bind()
    dialect = bind.dialect.name

    # 回填 search_text 与 read_tx_tag
    rows = bind.execute(
        sa.text(
            "SELECT ledger_id, sync_id, note, category_name, account_name, "
            "from_account_name, to_account_name, tags_csv, tag_sync_ids_json "
            "FROM read_tx_projection"
        )
    ).all()

    tag_inserts: list[dict[str, str]] = []
    for row in rows:
        ledger_id, sync_id, note, cat, acc, from_acc, to_acc, tags_csv, tag_ids_json = row
        parts = [p.strip() for p in (note, cat, acc, from_acc, to_acc, tags_csv) if p and str(p).strip()]
        search_text = " ".join(parts) if parts else None
        if search_text:
            bind.execute(
                sa.text(
                    "UPDATE read_tx_projection SET search_text = :st "
                    "WHERE ledger_id = :lid AND sync_id = :sid"
                ),
                {"st": search_text, "lid": ledger_id, "sid": sync_id},
            )
        if tag_ids_json:
            try:
                parsed = json.loads(tag_ids_json)
            except (TypeError, json.JSONDecodeError):
                parsed = None
            if isinstance(parsed, list):
                seen: set[str] = set()
                for raw_tid in parsed:
                    tid = str(raw_tid).strip()
                    if tid and tid not in seen:
                        seen.add(tid)
                        tag_inserts.append(
                            {"ledger_id": ledger_id, "tx_sync_id": sync_id, "tag_sync_id": tid}
                        )

    if tag_inserts:
        bind.execute(
            sa.text(
                "INSERT INTO read_tx_tag (ledger_id, tx_sync_id, tag_sync_id) "
                "VALUES (:ledger_id, :tx_sync_id, :tag_sync_id)"
            ),
            tag_inserts,
        )

    if dialect == "sqlite":
        try:
            bind.execute(
                sa.text(
                    "CREATE VIRTUAL TABLE IF NOT EXISTS read_tx_fts USING fts5("
                    "ledger_id UNINDEXED, sync_id UNINDEXED, search_text, tokenize='trigram')"
                )
            )
            bind.execute(
                sa.text(
                    "INSERT INTO read_tx_fts (ledger_id, sync_id, search_text) "
                    "SELECT ledger_id, sync_id, search_text FROM read_tx_projection "
                    "WHERE search_text IS NOT NULL AND search_text != ''"
                )
            )
        except Exception:
            # 老版本 SQLite 若未编译 trigram tokenizer 则静默跳过,运行时自动回退 ILIKE。
            pass
    elif dialect == "postgresql":
        try:
            bind.execute(sa.text("CREATE EXTENSION IF NOT EXISTS pg_trgm"))
            bind.execute(
                sa.text(
                    "CREATE INDEX IF NOT EXISTS ix_read_tx_search_text_trgm "
                    "ON read_tx_projection USING gin (search_text gin_trgm_ops)"
                )
            )
        except Exception:
            # 无扩展安装权限时静默降级,不影响主表迁移。
            pass


def downgrade() -> None:
    bind = op.get_bind()
    dialect = bind.dialect.name
    if dialect == "sqlite":
        bind.execute(sa.text("DROP TABLE IF EXISTS read_tx_fts"))
    elif dialect == "postgresql":
        bind.execute(sa.text("DROP INDEX IF EXISTS ix_read_tx_search_text_trgm"))
    op.drop_index("ix_read_tx_tag_ledger_tag", table_name="read_tx_tag")
    op.drop_table("read_tx_tag")
    op.drop_column("read_tx_projection", "search_text")
