"""template tags

Revision ID: 0021
Revises: 0020
"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import ARRAY

revision = "0021"
down_revision = "0020"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("templates", sa.Column("tags", ARRAY(sa.String()), server_default="{}", nullable=False))
    op.create_index("ix_templates_tags", "templates", ["tags"], postgresql_using="gin")


def downgrade() -> None:
    op.drop_index("ix_templates_tags", table_name="templates")
    op.drop_column("templates", "tags")
