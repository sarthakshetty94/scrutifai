"""team tree: a team's layout, channels for messages and pins, the proposer of a proposal

docs/superpowers/specs/2026-12-19-team-gpu-and-layouts-design.md (Part 2). A team is a tree: a main Lead, sub-Leads
L1..L3 with their workers (L1·W1, ...), and the main Lead's own workers. Each sub-Lead's group talks in its own channel
(`#L1`): `channel` "L1" on its messages and pins, NULL for #team. Each Lead (main or sub) has its own pending proposal.

Revision ID: 0052
Revises: 0051
"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import JSONB

revision = "0052"
down_revision = "0051"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("teams", sa.Column("layout", JSONB(), nullable=True))
    op.add_column("team_messages", sa.Column("channel", sa.String(), nullable=True))
    op.add_column("team_pins", sa.Column("channel", sa.String(), nullable=True))
    op.add_column("team_proposals", sa.Column("proposer", sa.String(), nullable=False, server_default="Lead"))


def downgrade() -> None:
    op.drop_column("team_proposals", "proposer")
    op.drop_column("team_pins", "channel")
    op.drop_column("team_messages", "channel")
    op.drop_column("teams", "layout")
