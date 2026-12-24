"""billing

Revision ID: 0006
Revises: 0005
"""
from alembic import op
import sqlalchemy as sa

revision = "0006"
down_revision = "0005"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("model_calls", sa.Column("purpose", sa.String(), nullable=False, server_default="agent"))
    op.add_column("model_calls", sa.Column("generation_id", sa.String(), nullable=True))
    op.add_column("runs", sa.Column("billed_until", sa.DateTime(timezone=True), nullable=True))
    op.add_column("runs", sa.Column("compute_end_at", sa.DateTime(timezone=True), nullable=True))
    # Runs that already stopped computing are closed out and never billed.
    op.execute(
        "UPDATE runs SET compute_end_at = coalesce(ended_at, status_changed_at), "
        "billed_until = coalesce(ended_at, status_changed_at) "
        "WHERE started_at IS NOT NULL AND status NOT IN ('running', 'user_control')"
    )


def downgrade() -> None:
    op.drop_column("runs", "compute_end_at")
    op.drop_column("runs", "billed_until")
    op.drop_column("model_calls", "generation_id")
    op.drop_column("model_calls", "purpose")
