"""users.plan: the agent-computer plan an admin set (core/plans.py). NULL is Free start.

Billing is not built (New Product/Agent Computer Business Model 2026-12-20.md), so this is the only way a user is on
Solo, Team or Fleet for now.

Revision ID: 0053
Revises: 0052
"""
from alembic import op
import sqlalchemy as sa

revision = "0053"
down_revision = "0052"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("users", sa.Column("plan", sa.String(), nullable=True))


def downgrade() -> None:
    op.drop_column("users", "plan")
