"""teams: agent teams on the prototype (api/teams.py): teams, team messages and their receipts, pins, run team columns

Revision ID: 0047
Revises: 0046
"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import JSONB, UUID

revision = "0047"
down_revision = "0046"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "teams",
        sa.Column("id", UUID(as_uuid=True), primary_key=True),
        sa.Column("user_id", UUID(as_uuid=True), sa.ForeignKey("users.id"), nullable=False),
        sa.Column("name", sa.String(), nullable=False, server_default="Team"),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("stopped_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.create_index("ix_teams_user_id", "teams", ["user_id"])
    op.add_column("runs", sa.Column("team_id", UUID(as_uuid=True), sa.ForeignKey("teams.id"), nullable=True))
    op.add_column("runs", sa.Column("team_label", sa.String(), nullable=True))
    op.add_column("runs", sa.Column("team_role", sa.String(), nullable=True))
    op.create_index("ix_runs_team_id", "runs", ["team_id"])
    op.create_table(
        "team_messages",
        sa.Column("id", sa.BigInteger(), primary_key=True, autoincrement=True),
        sa.Column("team_id", UUID(as_uuid=True), sa.ForeignKey("teams.id"), nullable=False),
        sa.Column("sender", sa.String(), nullable=False),
        sa.Column("to_label", sa.String(), nullable=True),
        sa.Column("text", sa.Text(), nullable=False),
        sa.Column("files", JSONB(), nullable=False, server_default=sa.text("'[]'::jsonb")),
        sa.Column("mentions", JSONB(), nullable=False, server_default=sa.text("'[]'::jsonb")),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
    )
    op.create_index("ix_team_messages_team_id", "team_messages", ["team_id"])
    op.create_table(
        "team_receipts",
        sa.Column("id", sa.BigInteger(), primary_key=True, autoincrement=True),
        sa.Column("message_id", sa.BigInteger(), sa.ForeignKey("team_messages.id"), nullable=False),
        sa.Column("run_id", UUID(as_uuid=True), sa.ForeignKey("runs.id"), nullable=False),
        sa.Column("delivered_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.create_index("ix_team_receipts_message_id", "team_receipts", ["message_id"])
    op.create_index("ix_team_receipts_run_delivered", "team_receipts", ["run_id", "delivered_at"])
    op.create_table(
        "team_pins",
        sa.Column("id", sa.BigInteger(), primary_key=True, autoincrement=True),
        sa.Column("team_id", UUID(as_uuid=True), sa.ForeignKey("teams.id"), nullable=False),
        sa.Column("text", sa.Text(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("removed_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.create_index("ix_team_pins_team_id", "team_pins", ["team_id"])


def downgrade() -> None:
    op.drop_index("ix_team_pins_team_id", table_name="team_pins")
    op.drop_table("team_pins")
    op.drop_index("ix_team_receipts_run_delivered", table_name="team_receipts")
    op.drop_index("ix_team_receipts_message_id", table_name="team_receipts")
    op.drop_table("team_receipts")
    op.drop_index("ix_team_messages_team_id", table_name="team_messages")
    op.drop_table("team_messages")
    op.drop_index("ix_runs_team_id", table_name="runs")
    op.drop_column("runs", "team_role")
    op.drop_column("runs", "team_label")
    op.drop_column("runs", "team_id")
    op.drop_index("ix_teams_user_id", table_name="teams")
    op.drop_table("teams")
