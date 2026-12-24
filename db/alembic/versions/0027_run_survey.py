"""run rating survey answers, and problem reports in the feedback list

Revision ID: 0027
Revises: 0026
"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import JSONB

revision = "0027"
down_revision = "0026"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("runs", sa.Column("rating_survey", JSONB(), nullable=True))
    op.add_column("feedback", sa.Column("kind", sa.String(), server_default="feedback", nullable=False))


def downgrade() -> None:
    op.drop_column("feedback", "kind")
    op.drop_column("runs", "rating_survey")
