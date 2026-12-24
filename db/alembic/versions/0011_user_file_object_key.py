"""user file object key

Revision ID: 0011
Revises: 0010
"""
from alembic import op
import sqlalchemy as sa

revision = "0011"
down_revision = "0010"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("user_files", sa.Column("object_key", sa.String(), nullable=True))
    op.execute("UPDATE user_files SET object_key = 'users/' || user_id::text || '/files/' || path")
    op.alter_column("user_files", "object_key", nullable=False)


def downgrade() -> None:
    op.drop_column("user_files", "object_key")
