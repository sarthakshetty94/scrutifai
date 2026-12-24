"""simple journey: a run's title, estimated minutes and language, and when its emails went out

Revision ID: 0032
Revises: 0031
"""
from alembic import op
import sqlalchemy as sa

revision = "0032"
down_revision = "0031"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("runs", sa.Column("title", sa.String(), nullable=True))
    op.add_column("runs", sa.Column("estimated_minutes", sa.Integer(), nullable=True))
    op.add_column("runs", sa.Column("lang", sa.String(), nullable=True))
    op.add_column("runs", sa.Column("ended_emailed_at", sa.DateTime(timezone=True), nullable=True))
    op.add_column("runs", sa.Column("low_balance_emailed_at", sa.DateTime(timezone=True), nullable=True))


def downgrade() -> None:
    for col in ("low_balance_emailed_at", "ended_emailed_at", "lang", "estimated_minutes", "title"):
        op.drop_column("runs", col)
