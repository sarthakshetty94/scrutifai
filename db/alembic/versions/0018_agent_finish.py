"""agent finish: when the agent called its finish tool, and when the finish checker last looked

Revision ID: 0018
Revises: 0017
"""
from alembic import op
import sqlalchemy as sa

revision = "0018"
down_revision = "0017"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("runs", sa.Column("agent_finished_at", sa.DateTime(timezone=True), nullable=True))
    op.add_column("runs", sa.Column("finish_checked_at", sa.DateTime(timezone=True), nullable=True))


def downgrade() -> None:
    op.drop_column("runs", "finish_checked_at")
    op.drop_column("runs", "agent_finished_at")
