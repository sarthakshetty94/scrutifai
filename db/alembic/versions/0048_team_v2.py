"""team v2: a team's task and connected models, worker proposals, a member run's model, task and agent state

The `system` sender of team messages needs no change: `team_messages.sender` is a plain string.

Revision ID: 0048
Revises: 0047
"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import JSONB, UUID

revision = "0048"
down_revision = "0047"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("teams", sa.Column("task", sa.Text(), nullable=True))
    op.add_column("teams", sa.Column("models", JSONB(), nullable=False, server_default=sa.text("'[]'::jsonb")))
    op.add_column("runs", sa.Column("team_model", sa.String(), nullable=True))
    op.add_column("runs", sa.Column("team_task", sa.Text(), nullable=True))
    op.add_column("runs", sa.Column("team_agent_state", sa.String(), nullable=True))
    op.add_column("runs", sa.Column("team_agent_detail", sa.Text(), nullable=True))
    op.create_table(
        "team_proposals",
        sa.Column("id", UUID(as_uuid=True), primary_key=True),
        sa.Column("team_id", UUID(as_uuid=True), sa.ForeignKey("teams.id"), nullable=False),
        sa.Column("status", sa.String(), nullable=False, server_default="pending"),
        sa.Column("note", sa.Text(), nullable=False, server_default=""),
        sa.Column("workers", JSONB(), nullable=False, server_default=sa.text("'[]'::jsonb")),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("decided_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.create_index("ix_team_proposals_team_id", "team_proposals", ["team_id"])


def downgrade() -> None:
    op.drop_index("ix_team_proposals_team_id", table_name="team_proposals")
    op.drop_table("team_proposals")
    op.drop_column("runs", "team_agent_detail")
    op.drop_column("runs", "team_agent_state")
    op.drop_column("runs", "team_task")
    op.drop_column("runs", "team_model")
    op.drop_column("teams", "models")
    op.drop_column("teams", "task")
