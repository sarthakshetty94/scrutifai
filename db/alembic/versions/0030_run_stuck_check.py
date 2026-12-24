"""stuck checker: when it last asked about a run, and its "stuck" answers in a row

Revision ID: 0030
Revises: 0029
"""
from alembic import op
import sqlalchemy as sa

revision = "0030"
down_revision = "0029"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("runs", sa.Column("stuck_checked_at", sa.DateTime(timezone=True), nullable=True))
    op.add_column("runs", sa.Column("stuck_strikes", sa.Integer(), server_default="0", nullable=False))


def downgrade() -> None:
    op.drop_column("runs", "stuck_strikes")
    op.drop_column("runs", "stuck_checked_at")
