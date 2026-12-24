"""runs.cpu_flagged_at: when the host agent first flagged a computer at its CPU cap with a still screen

Shown to the admin only (the abuse log and the admin runs page). Not a run event, because run events reach the owner.

Revision ID: 0055
Revises: 0054
"""
from alembic import op
import sqlalchemy as sa

revision = "0055"
down_revision = "0054"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("runs", sa.Column("cpu_flagged_at", sa.DateTime(timezone=True), nullable=True))


def downgrade() -> None:
    op.drop_column("runs", "cpu_flagged_at")
