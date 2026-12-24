"""account sources and events: where each new account came from (core/attribution.py)

account_sources: the first-touch link values (utm_source, utm_medium, utm_campaign, utm_content), the referrer and the
landing page, one row per account, written once. account_events: account_created, first_computer and first_paid_plan,
one row per account per event.

Accounts older than this get their rows here, so the admin table is complete and their next computer is not counted as
a first one: source "before tracking", account_created at the account's own time, first_computer at its first run,
first_paid_plan at its first paid plan payment. Guests are not accounts and get no rows.

Revision ID: 0054
Revises: 0053
"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import UUID

revision = "0054"
down_revision = "0053"
branch_labels = None
depends_on = None

# Rows for the accounts that are older than the tables. Run in this order, once.
BACKFILL = (
    "INSERT INTO account_sources (user_id, source) SELECT id, 'before tracking' FROM users WHERE NOT is_guest",
    "INSERT INTO account_events (user_id, event, created_at) "
    "SELECT id, 'account_created', created_at FROM users WHERE NOT is_guest",
    "INSERT INTO account_events (user_id, event, created_at) "
    "SELECT r.user_id, 'first_computer', min(r.created_at) FROM runs r JOIN users u ON u.id = r.user_id "
    "WHERE NOT u.is_guest GROUP BY r.user_id",
    "INSERT INTO account_events (user_id, event, route, created_at) "
    "SELECT DISTINCT ON (s.user_id) s.user_id, 'first_paid_plan', "
    "CASE WHEN s.source = 'bank' THEN 'bank' ELSE 'card' END, p.ts "
    "FROM subscription_payments p JOIN subscriptions s ON s.id = p.subscription_id JOIN users u ON u.id = s.user_id "
    "WHERE NOT u.is_guest AND p.status = 'paid' AND p.amount_pence > 0 ORDER BY s.user_id, p.ts",
)


def upgrade() -> None:
    op.create_table(
        "account_sources",
        sa.Column("user_id", UUID(as_uuid=True), sa.ForeignKey("users.id"), primary_key=True),
        sa.Column("source", sa.String(), nullable=False),
        sa.Column("utm_source", sa.String(), nullable=True),
        sa.Column("utm_medium", sa.String(), nullable=True),
        sa.Column("utm_campaign", sa.String(), nullable=True),
        sa.Column("utm_content", sa.String(), nullable=True),
        sa.Column("referrer", sa.String(), nullable=True),
        sa.Column("landing_page", sa.String(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
    )
    op.create_table(
        "account_events",
        sa.Column("user_id", UUID(as_uuid=True), sa.ForeignKey("users.id"), primary_key=True),
        sa.Column("event", sa.String(), primary_key=True),
        sa.Column("route", sa.String(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
    )
    op.create_index("ix_account_events_created_at", "account_events", ["created_at"])
    for statement in BACKFILL:
        op.execute(statement)


def downgrade() -> None:
    op.drop_index("ix_account_events_created_at", table_name="account_events")
    op.drop_table("account_events")
    op.drop_table("account_sources")
