"""template saves

Revision ID: 0023
Revises: 0022
"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import UUID

revision = "0023"
down_revision = "0022"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "template_saves",
        sa.Column("template_id", UUID(as_uuid=True), sa.ForeignKey("templates.id"), primary_key=True),
        sa.Column("user_id", UUID(as_uuid=True), sa.ForeignKey("users.id"), primary_key=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
    )
    op.create_index("ix_template_saves_user_id", "template_saves", ["user_id"])


def downgrade() -> None:
    op.drop_index("ix_template_saves_user_id", table_name="template_saves")
    op.drop_table("template_saves")
