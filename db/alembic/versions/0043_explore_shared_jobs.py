"""explore shared jobs: shared_at and shared_files on templates, run shared_files, chat shared_template_id, shared_votes

An author shares a library entry to Explore (templates.shared_at, with the input files shared alongside in
shared_files). A run started from an entry lists the inputs that are copies of those files (runs.shared_files). A
discovery chat remembers the entry it started from. shared_votes holds one up or down thumb per user per entry.

Revision ID: 0043
Revises: 0042
"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import JSONB, UUID

revision = "0043"
down_revision = "0042"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("templates", sa.Column("shared_at", sa.DateTime(timezone=True), nullable=True))
    op.add_column(
        "templates", sa.Column("shared_files", JSONB(), nullable=False, server_default=sa.text("'[]'::jsonb"))
    )
    op.create_index("ix_templates_shared_at", "templates", ["shared_at"])
    op.add_column("runs", sa.Column("shared_files", JSONB(), nullable=False, server_default=sa.text("'[]'::jsonb")))
    op.add_column(
        "discovery_chats",
        sa.Column("shared_template_id", UUID(as_uuid=True), sa.ForeignKey("templates.id", ondelete="SET NULL"), nullable=True),
    )
    op.create_table(
        "shared_votes",
        sa.Column("template_id", UUID(as_uuid=True), sa.ForeignKey("templates.id"), primary_key=True),
        sa.Column("user_id", UUID(as_uuid=True), sa.ForeignKey("users.id"), primary_key=True),
        sa.Column("up", sa.Boolean(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
    )


def downgrade() -> None:
    op.drop_table("shared_votes")
    op.drop_column("discovery_chats", "shared_template_id")
    op.drop_column("runs", "shared_files")
    op.drop_index("ix_templates_shared_at", table_name="templates")
    op.drop_column("templates", "shared_files")
    op.drop_column("templates", "shared_at")
