"""subscriptions: an upgrade waiting for its payment (pending_plan) and a downgrade for the next renewal (next_plan)

Revision ID: 0039
Revises: 0038
"""
from alembic import op
import sqlalchemy as sa

revision = "0039"
down_revision = "0038"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("subscriptions", sa.Column("pending_plan", sa.String(), nullable=True))
    op.add_column("subscriptions", sa.Column("next_plan", sa.String(), nullable=True))


def downgrade() -> None:
    op.drop_column("subscriptions", "next_plan")
    op.drop_column("subscriptions", "pending_plan")
