"""template kits: kit columns on templates and the run_kits table

Revision ID: 0035
Revises: 0034
"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import UUID

revision = "0035"
down_revision = "0034"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("templates", sa.Column("kit_status", sa.String(), server_default="none", nullable=False))
    op.add_column("templates", sa.Column("kit_error", sa.Text(), nullable=True))
    op.create_table(
        "run_kits",
        sa.Column("run_id", UUID(as_uuid=True), sa.ForeignKey("runs.id"), primary_key=True),
        sa.Column("template_id", UUID(as_uuid=True), sa.ForeignKey("templates.id"), nullable=False),
        sa.Column("user_id", UUID(as_uuid=True), sa.ForeignKey("users.id"), nullable=False),
        sa.Column("status", sa.String(), nullable=False),
        sa.Column("edit", sa.Boolean(), nullable=False),
        sa.Column("plan", sa.Text(), nullable=False),
        sa.Column("key", sa.String(), nullable=False),
        sa.Column("error", sa.Text(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("ready_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.create_index("ix_run_kits_user_id", "run_kits", ["user_id"])


def downgrade() -> None:
    op.drop_index("ix_run_kits_user_id", table_name="run_kits")
    op.drop_table("run_kits")
    op.drop_column("templates", "kit_error")
    op.drop_column("templates", "kit_status")
