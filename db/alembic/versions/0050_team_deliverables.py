"""team deliverables: the files the Lead marks as the team's results with `deliver` (api/teams.py)

Revision ID: 0050
Revises: 0049
"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import JSONB

revision = "0050"
down_revision = "0049"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("teams", sa.Column("deliverables", JSONB(), nullable=False, server_default=sa.text("'[]'::jsonb")))


def downgrade() -> None:
    op.drop_column("teams", "deliverables")
