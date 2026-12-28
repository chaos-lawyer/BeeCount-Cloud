"""Add MCP OAuth 2.1 tables (clients, authorization codes, tokens)."""

import sqlalchemy as sa
from alembic import op

revision = "0032_mcp_oauth"
down_revision = "0031_merge_finance_and_reminders"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)

    if not inspector.has_table("oauth_clients"):
        op.create_table(
            "oauth_clients",
            sa.Column("client_id", sa.String(64), primary_key=True),
            sa.Column("client_secret_hash", sa.String(128), nullable=True),
            sa.Column("client_name", sa.String(255), nullable=False),
            sa.Column("redirect_uris_json", sa.Text(), nullable=False),
            sa.Column("grant_types_json", sa.Text(), nullable=False),
            sa.Column("response_types_json", sa.Text(), nullable=False),
            sa.Column("token_endpoint_auth_method", sa.String(32), nullable=False, server_default="none"),
            sa.Column("scope", sa.String(255), nullable=False, server_default="mcp:read mcp:write"),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        )

    if not inspector.has_table("oauth_auth_codes"):
        op.create_table(
            "oauth_auth_codes",
            sa.Column("code_hash", sa.String(64), primary_key=True),
            sa.Column(
                "client_id",
                sa.String(64),
                sa.ForeignKey("oauth_clients.client_id", ondelete="CASCADE"),
                nullable=False,
            ),
            sa.Column(
                "user_id",
                sa.String(36),
                sa.ForeignKey("users.id", ondelete="CASCADE"),
                nullable=False,
            ),
            sa.Column("redirect_uri", sa.Text(), nullable=False),
            sa.Column("scopes_json", sa.Text(), nullable=False),
            sa.Column("code_challenge", sa.String(128), nullable=False),
            sa.Column("code_challenge_method", sa.String(16), nullable=False, server_default="S256"),
            sa.Column("resource", sa.Text(), nullable=True),
            sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
            sa.Column("used_at", sa.DateTime(timezone=True), nullable=True),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        )
        op.create_index("ix_oauth_auth_codes_client_id", "oauth_auth_codes", ["client_id"])
        op.create_index("ix_oauth_auth_codes_user_id", "oauth_auth_codes", ["user_id"])

    if not inspector.has_table("oauth_tokens"):
        op.create_table(
            "oauth_tokens",
            sa.Column("id", sa.String(36), primary_key=True),
            sa.Column(
                "client_id",
                sa.String(64),
                sa.ForeignKey("oauth_clients.client_id", ondelete="CASCADE"),
                nullable=False,
            ),
            sa.Column(
                "user_id",
                sa.String(36),
                sa.ForeignKey("users.id", ondelete="CASCADE"),
                nullable=False,
            ),
            sa.Column("access_token_hash", sa.String(64), nullable=False),
            sa.Column("access_token_prefix", sa.String(24), nullable=False),
            sa.Column("refresh_token_hash", sa.String(64), nullable=True),
            sa.Column("scopes_json", sa.Text(), nullable=False),
            sa.Column("resource", sa.Text(), nullable=True),
            sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
            sa.Column("refresh_expires_at", sa.DateTime(timezone=True), nullable=True),
            sa.Column("revoked_at", sa.DateTime(timezone=True), nullable=True),
            sa.Column("last_used_at", sa.DateTime(timezone=True), nullable=True),
            sa.Column("last_used_ip", sa.String(64), nullable=True),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        )
        op.create_index("ix_oauth_tokens_client_id", "oauth_tokens", ["client_id"])
        op.create_index("ix_oauth_tokens_user_id", "oauth_tokens", ["user_id"])
        op.create_index("ix_oauth_tokens_access_token_hash", "oauth_tokens", ["access_token_hash"], unique=True)
        op.create_index("ix_oauth_tokens_refresh_token_hash", "oauth_tokens", ["refresh_token_hash"], unique=True)


def downgrade() -> None:
    op.drop_index("ix_oauth_tokens_refresh_token_hash", table_name="oauth_tokens")
    op.drop_index("ix_oauth_tokens_access_token_hash", table_name="oauth_tokens")
    op.drop_index("ix_oauth_tokens_user_id", table_name="oauth_tokens")
    op.drop_index("ix_oauth_tokens_client_id", table_name="oauth_tokens")
    op.drop_table("oauth_tokens")

    op.drop_index("ix_oauth_auth_codes_user_id", table_name="oauth_auth_codes")
    op.drop_index("ix_oauth_auth_codes_client_id", table_name="oauth_auth_codes")
    op.drop_table("oauth_auth_codes")

    op.drop_table("oauth_clients")
