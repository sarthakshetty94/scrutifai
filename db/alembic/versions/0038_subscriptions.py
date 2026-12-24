"""subscriptions: plans, payments, usage entries and the columns they need

Revision ID: 0038
Revises: 0037
"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import UUID

revision = "0038"
down_revision = "0037"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "subscriptions",
        sa.Column("id", UUID(as_uuid=True), primary_key=True),
        sa.Column("user_id", UUID(as_uuid=True), sa.ForeignKey("users.id"), nullable=False),
        sa.Column("plan", sa.String(), nullable=False),
        sa.Column("status", sa.String(), nullable=False),
        sa.Column("provider", sa.String(), nullable=False),
        sa.Column("provider_ref", sa.String(), nullable=True, unique=True),
        sa.Column("source", sa.String(), nullable=False),
        sa.Column("current_period_start", sa.DateTime(timezone=True), nullable=False),
        sa.Column("current_period_end", sa.DateTime(timezone=True), nullable=False),
        sa.Column("cancel_at_period_end", sa.Boolean(), server_default="false", nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
    )
    op.create_index("ix_subscriptions_user_id", "subscriptions", ["user_id"])
    op.create_index(
        "uq_subscriptions_one_open",
        "subscriptions",
        ["user_id"],
        unique=True,
        postgresql_where=sa.text("status NOT IN ('ended', 'pending')"),
    )
    op.create_table(
        "subscription_payments",
        sa.Column("id", UUID(as_uuid=True), primary_key=True),
        sa.Column("subscription_id", UUID(as_uuid=True), sa.ForeignKey("subscriptions.id"), nullable=False),
        sa.Column("provider_ref", sa.String(), nullable=False, unique=True),
        sa.Column("kind", sa.String(), nullable=False),
        sa.Column("amount_pence", sa.Integer(), nullable=False),
        sa.Column("status", sa.String(), nullable=False),
        sa.Column("card_country", sa.String(), nullable=True),
        sa.Column("ts", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
    )
    op.create_table(
        "usage_entries",
        sa.Column("id", UUID(as_uuid=True), primary_key=True),
        sa.Column("user_id", UUID(as_uuid=True), sa.ForeignKey("users.id"), nullable=False),
        sa.Column("run_id", UUID(as_uuid=True), sa.ForeignKey("runs.id"), nullable=True),
        sa.Column("kind", sa.String(), nullable=False),
        sa.Column("cost_usd", sa.Numeric(12, 6), nullable=False),
        sa.Column("counted_usd", sa.Numeric(12, 6), nullable=False),
        sa.Column("ref", sa.String(), nullable=False, unique=True),
        sa.Column("ts", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
    )
    op.create_index("ix_usage_entries_user_id", "usage_entries", ["user_id"])
    op.create_index("ix_usage_entries_run_id", "usage_entries", ["run_id"])
    op.create_index("ix_usage_entries_ts", "usage_entries", ["ts"])
    op.create_index("ix_usage_entries_user_ts", "usage_entries", ["user_id", "ts"])

    op.add_column(
        "users", sa.Column("week_anchor", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=True)
    )
    op.execute("UPDATE users SET week_anchor = created_at")
    op.alter_column("users", "week_anchor", nullable=False)

    op.add_column("coupons", sa.Column("plan", sa.String(), nullable=True))
    op.add_column("coupons", sa.Column("days", sa.Integer(), nullable=True))

    op.add_column("runs", sa.Column("plan", sa.String(), nullable=True))
    op.add_column("runs", sa.Column("reuse_normal_usd", sa.Numeric(12, 6), nullable=True))
    op.add_column("runs", sa.Column("reuse_real_usd", sa.Numeric(12, 6), nullable=True))
    op.add_column("runs", sa.Column("reuse_edit_usd", sa.Numeric(12, 6), nullable=True))
    op.add_column("runs", sa.Column("usage_returned_at", sa.DateTime(timezone=True), nullable=True))

    # Storage add-on plans end with the move to monthly plans (M6).
    op.execute("UPDATE storage_plans SET status = 'ended'")


def downgrade() -> None:
    op.drop_column("runs", "usage_returned_at")
    op.drop_column("runs", "reuse_edit_usd")
    op.drop_column("runs", "reuse_real_usd")
    op.drop_column("runs", "reuse_normal_usd")
    op.drop_column("runs", "plan")
    op.drop_column("coupons", "days")
    op.drop_column("coupons", "plan")
    op.drop_column("users", "week_anchor")
    op.drop_table("usage_entries")
    op.drop_table("subscription_payments")
    op.drop_index("uq_subscriptions_one_open", table_name="subscriptions")
    op.drop_table("subscriptions")
