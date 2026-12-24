"""challenges: closed entries store job minutes in final_cost_usd, not dollars

Entries of challenges closed before the subscription change hold a dollar figure in final_cost_usd. The column now
holds the run's job minutes: billed_until - started_at - paused_seconds, in minutes to the hundredth (0 when never
billed), the same as core.wallet.reprice.run_minutes. rank_cost stays as stored.

Revision ID: 0041
Revises: 0040
"""
from alembic import op
import sqlalchemy as sa

revision = "0041"
down_revision = "0040"
branch_labels = None
depends_on = None

MINUTES_SQL = """
UPDATE challenge_entries e
SET final_cost_usd = ROUND(
    (GREATEST(
        COALESCE(EXTRACT(EPOCH FROM (r.billed_until - r.started_at)), 0) - COALESCE(r.paused_seconds, 0), 0
    ) / 60)::numeric, 2)
FROM challenges c, runs r
WHERE c.id = e.challenge_id AND c.status = 'closed' AND r.id = e.run_id AND e.final_cost_usd IS NOT NULL
"""


def upgrade() -> None:
    op.execute(sa.text(MINUTES_SQL))


def downgrade() -> None:
    # No-op: the old dollar figures are not kept, and minutes are the stored value from here on.
    pass
