"""template profession, the job the gallery shelves a template under

Revision ID: 0028
Revises: 0027
"""
from alembic import op
import sqlalchemy as sa

revision = "0028"
down_revision = "0027"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("templates", sa.Column("profession", sa.String(), nullable=True))
    op.create_index("ix_templates_profession", "templates", ["profession"])


def downgrade() -> None:
    op.drop_index("ix_templates_profession", table_name="templates")
    op.drop_column("templates", "profession")
