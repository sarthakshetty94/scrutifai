"""first-run chats: the sales agent's questions, the user's answers and the run card

Revision ID: 0029
Revises: 0028
"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import JSONB, UUID

revision = "0029"
down_revision = "0028"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "discovery_chats",
        sa.Column("id", UUID(as_uuid=True), primary_key=True),
        sa.Column("user_id", UUID(as_uuid=True), sa.ForeignKey("users.id"), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("messages", JSONB(), server_default=sa.text("'[]'::jsonb"), nullable=False),
        sa.Column("card", JSONB(), nullable=True),
        sa.Column("card_opened_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("cost_usd", sa.Numeric(12, 6), server_default="0", nullable=False),
    )
    op.create_index("ix_discovery_chats_user_id", "discovery_chats", ["user_id"])


def downgrade() -> None:
    op.drop_index("ix_discovery_chats_user_id", table_name="discovery_chats")
    op.drop_table("discovery_chats")
