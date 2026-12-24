"""auth

Revision ID: 0004
Revises: 0003
"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision = "0004"
down_revision = "0003"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("users", sa.Column("auth_id", sa.String(), nullable=True))
    op.add_column("users", sa.Column("email_verified", sa.Boolean(), server_default="false", nullable=False))
    op.create_unique_constraint("uq_users_auth_id", "users", ["auth_id"])
    op.create_table(
        "signup_grants",
        sa.Column("email_norm", sa.String(), nullable=False),
        sa.Column("user_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"]),
        sa.PrimaryKeyConstraint("email_norm"),
    )


def downgrade() -> None:
    op.drop_table("signup_grants")
    op.drop_constraint("uq_users_auth_id", "users", type_="unique")
    op.drop_column("users", "email_verified")
    op.drop_column("users", "auth_id")
