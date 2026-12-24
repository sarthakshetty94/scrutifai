"""user block and live-computer limit: an admin's kill switch for abuse of free computers, and a per-user override of
the live-computer limit (api/routes/abuse_admin.py, core/abuse.py user_live_limit)

Revision ID: 0051
Revises: 0050
"""
from alembic import op
import sqlalchemy as sa

revision = "0051"
down_revision = "0050"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("users", sa.Column("blocked_at", sa.DateTime(timezone=True), nullable=True))
    op.add_column("users", sa.Column("blocked_reason", sa.Text(), nullable=True))
    op.add_column("users", sa.Column("live_computers_max", sa.Integer(), nullable=True))


def downgrade() -> None:
    op.drop_column("users", "live_computers_max")
    op.drop_column("users", "blocked_reason")
    op.drop_column("users", "blocked_at")
