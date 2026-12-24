"""rating

Revision ID: 0005
Revises: 0004
"""
from alembic import op
import sqlalchemy as sa

revision = "0005"
down_revision = "0004"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("runs", sa.Column("rating", sa.String(), nullable=True))
    op.add_column("runs", sa.Column("rating_comment", sa.Text(), nullable=True))
    op.add_column("runs", sa.Column("rated_at", sa.DateTime(timezone=True), nullable=True))


def downgrade() -> None:
    op.drop_column("runs", "rated_at")
    op.drop_column("runs", "rating_comment")
    op.drop_column("runs", "rating")
