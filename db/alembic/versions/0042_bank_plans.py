"""bank plans: an awaiting plan's confirm-by time, the plan a bank upgrade replaces, and transfers tied to plans

A bank plan is live while it waits for its transfer (status awaiting, ended at confirm_by if unpaid). A bank upgrade
keeps the plan it replaces in status replaced (restore_status holds its status before) until it is paid or ends, so
replaced joins ended and pending outside uq_subscriptions_one_open. anchor_day is the day of the month a bank plan's
months end on. A transfer keeps the plan it pays for.

Revision ID: 0042
Revises: 0041
"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import UUID

revision = "0042"
down_revision = "0041"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("subscriptions", sa.Column("confirm_by", sa.DateTime(timezone=True), nullable=True))
    op.add_column(
        "subscriptions", sa.Column("replaces_id", UUID(as_uuid=True), sa.ForeignKey("subscriptions.id"), nullable=True)
    )
    op.add_column("subscriptions", sa.Column("restore_status", sa.String(), nullable=True))
    op.add_column("subscriptions", sa.Column("anchor_day", sa.Integer(), nullable=True))
    op.add_column(
        "bank_transfers",
        sa.Column("subscription_id", UUID(as_uuid=True), sa.ForeignKey("subscriptions.id"), nullable=True),
    )
    op.add_column("bank_transfers", sa.Column("kind", sa.String(), nullable=True))
    op.add_column("bank_transfers", sa.Column("plan", sa.String(), nullable=True))
    op.drop_index("uq_subscriptions_one_open", table_name="subscriptions")
    op.create_index(
        "uq_subscriptions_one_open",
        "subscriptions",
        ["user_id"],
        unique=True,
        postgresql_where=sa.text("status NOT IN ('ended', 'pending', 'replaced')"),
    )


def downgrade() -> None:
    op.drop_index("uq_subscriptions_one_open", table_name="subscriptions")
    op.create_index(
        "uq_subscriptions_one_open",
        "subscriptions",
        ["user_id"],
        unique=True,
        postgresql_where=sa.text("status NOT IN ('ended', 'pending')"),
    )
    op.drop_column("bank_transfers", "plan")
    op.drop_column("bank_transfers", "kind")
    op.drop_column("bank_transfers", "subscription_id")
    op.drop_column("subscriptions", "anchor_day")
    op.drop_column("subscriptions", "restore_status")
    op.drop_column("subscriptions", "replaces_id")
    op.drop_column("subscriptions", "confirm_by")
