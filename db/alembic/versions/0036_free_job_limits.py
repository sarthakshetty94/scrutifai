"""free job limits: runs.free, runs.uses_free_job and runs.free_root_id

Revision ID: 0036
Revises: 0035
"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import UUID

revision = "0036"
down_revision = "0035"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("runs", sa.Column("free", sa.Boolean(), server_default="false", nullable=False))
    op.add_column("runs", sa.Column("uses_free_job", sa.Boolean(), server_default="false", nullable=False))
    op.add_column(
        "runs",
        sa.Column("free_root_id", UUID(as_uuid=True), sa.ForeignKey("runs.id", ondelete="SET NULL"), nullable=True),
    )
    op.create_index("ix_runs_free_root_id", "runs", ["free_root_id"])
    # Runs made before this kept billing free by their model: keep that. None of them used a free job, so everyone
    # starts with their full allowance.
    op.execute(
        """
        UPDATE runs SET free = true
        WHERE config->>'model' = 'deepseek-v4.1-flash'
          AND coalesce(config->>'orchestrator_model', '') IN ('', 'deepseek-v4.1-flash')
        """
    )


def downgrade() -> None:
    op.drop_index("ix_runs_free_root_id", table_name="runs")
    op.drop_column("runs", "free_root_id")
    op.drop_column("runs", "uses_free_job")
    op.drop_column("runs", "free")
