"""guest access: guest users, guest runs, limited guest actions and the address block list

Revision ID: 0034
Revises: 0033
"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import UUID

revision = "0034"
down_revision = "0033"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("users", sa.Column("is_guest", sa.Boolean(), server_default="false", nullable=False))
    op.add_column("users", sa.Column("guest_token_hash", sa.String(), nullable=True))
    op.add_column("users", sa.Column("created_ip", sa.String(), nullable=True))
    op.add_column("users", sa.Column("last_seen_at", sa.DateTime(timezone=True), nullable=True))
    op.create_unique_constraint("uq_users_guest_token_hash", "users", ["guest_token_hash"])
    op.add_column("runs", sa.Column("guest", sa.Boolean(), server_default="false", nullable=False))
    op.add_column("runs", sa.Column("max_minutes", sa.Integer(), nullable=True))
    op.create_table(
        "guest_actions",
        sa.Column("id", sa.BigInteger(), primary_key=True, autoincrement=True),
        sa.Column("user_id", UUID(as_uuid=True), sa.ForeignKey("users.id"), nullable=False),
        sa.Column("kind", sa.String(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
    )
    op.create_index("ix_guest_actions_user_kind_created", "guest_actions", ["user_id", "kind", "created_at"])
    op.create_table(
        "blocked_ips",
        sa.Column("ip", sa.String(), primary_key=True),
        sa.Column("note", sa.String(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
    )


def downgrade() -> None:
    op.drop_table("blocked_ips")
    op.drop_table("guest_actions")
    op.drop_column("runs", "max_minutes")
    op.drop_column("runs", "guest")
    op.drop_constraint("uq_users_guest_token_hash", "users", type_="unique")
    for col in ("last_seen_at", "created_ip", "guest_token_hash", "is_guest"):
        op.drop_column("users", col)
