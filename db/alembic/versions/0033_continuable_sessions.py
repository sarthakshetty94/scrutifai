"""continuable sessions: run columns and snapshots

Revision ID: 0033
Revises: 0032
"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import JSONB, UUID

revision = "0033"
down_revision = "0032"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("runs", sa.Column("continues_run_id", UUID(as_uuid=True), sa.ForeignKey("runs.id", ondelete="SET NULL"), nullable=True))
    op.add_column("runs", sa.Column("continue_text", sa.Text(), server_default="", nullable=False))
    op.add_column("runs", sa.Column("credit_hold_until", sa.DateTime(timezone=True), nullable=True))
    op.create_index("ix_runs_continues_run_id", "runs", ["continues_run_id"])
    op.create_table(
        "snapshots",
        sa.Column("id", UUID(as_uuid=True), primary_key=True),
        sa.Column("run_id", UUID(as_uuid=True), sa.ForeignKey("runs.id"), nullable=False, unique=True),
        sa.Column("user_id", UUID(as_uuid=True), sa.ForeignKey("users.id"), nullable=False),
        sa.Column("status", sa.String(), server_default="pending", nullable=False),
        sa.Column("key", sa.String(), nullable=False),
        sa.Column("size_bytes", sa.BigInteger(), nullable=True),
        sa.Column("sha256", sa.String(), nullable=True),
        sa.Column("manifest", JSONB(), server_default="{}", nullable=False),
        sa.Column("error", sa.Text(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("ready_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.create_index("ix_snapshots_user_id", "snapshots", ["user_id"])


def downgrade() -> None:
    op.drop_index("ix_snapshots_user_id", table_name="snapshots")
    op.drop_table("snapshots")
    op.drop_index("ix_runs_continues_run_id", table_name="runs")
    op.drop_column("runs", "credit_hold_until")
    op.drop_column("runs", "continue_text")
    op.drop_column("runs", "continues_run_id")
