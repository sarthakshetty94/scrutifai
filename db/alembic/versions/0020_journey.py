"""journey logins, steps, visits, salts, opt-out flag

Revision ID: 0020
Revises: 0019
"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import UUID

revision = "0020"
down_revision = "0019"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("users", sa.Column("journey_opt_out_at", sa.DateTime(timezone=True), nullable=True))
    op.create_table(
        "journey_logins",
        sa.Column("id", UUID(as_uuid=True), primary_key=True),
        sa.Column("user_id", UUID(as_uuid=True), sa.ForeignKey("users.id"), nullable=False),
        sa.Column("sid", sa.String(), nullable=True),
        sa.Column("number", sa.Integer(), nullable=False),
        sa.Column("started_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("last_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_journey_logins_user_id", "journey_logins", ["user_id"])
    op.create_index("ix_journey_logins_user_last", "journey_logins", ["user_id", "last_at"])
    op.create_table(
        "journey_steps",
        sa.Column("id", sa.BigInteger(), primary_key=True, autoincrement=True),
        sa.Column("login_id", UUID(as_uuid=True), sa.ForeignKey("journey_logins.id"), nullable=False),
        sa.Column("user_id", UUID(as_uuid=True), sa.ForeignKey("users.id"), nullable=False),
        sa.Column("ts", sa.DateTime(timezone=True), nullable=False),
        sa.Column("kind", sa.String(), nullable=False),
        sa.Column("page", sa.String(), nullable=False),
        sa.Column("name", sa.String(), nullable=True),
        sa.Column("object_id", sa.String(), nullable=True),
    )
    op.create_index("ix_journey_steps_login_id", "journey_steps", ["login_id"])
    op.create_index("ix_journey_steps_ts", "journey_steps", ["ts"])
    op.create_table(
        "journey_visits",
        sa.Column("day", sa.Date(), primary_key=True),
        sa.Column("hash", sa.String(), primary_key=True),
    )
    op.create_table(
        "journey_salts",
        sa.Column("day", sa.Date(), primary_key=True),
        sa.Column("salt", sa.String(), nullable=False),
    )


def downgrade() -> None:
    op.drop_table("journey_salts")
    op.drop_table("journey_visits")
    op.drop_index("ix_journey_steps_ts", table_name="journey_steps")
    op.drop_index("ix_journey_steps_login_id", table_name="journey_steps")
    op.drop_table("journey_steps")
    op.drop_index("ix_journey_logins_user_last", table_name="journey_logins")
    op.drop_index("ix_journey_logins_user_id", table_name="journey_logins")
    op.drop_table("journey_logins")
    op.drop_column("users", "journey_opt_out_at")
