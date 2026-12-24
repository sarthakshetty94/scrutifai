"""subscriptions: provider_sync_error, why the provider's copy of a plan may differ from ours

Revision ID: 0040
Revises: 0039
"""
from alembic import op
import sqlalchemy as sa

revision = "0040"
down_revision = "0039"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("subscriptions", sa.Column("provider_sync_error", sa.Text(), nullable=True))


def downgrade() -> None:
    op.drop_column("subscriptions", "provider_sync_error")
