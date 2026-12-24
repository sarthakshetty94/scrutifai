"""map sessions: a box on the Map that runs start from, and runs.session_id

Every run that is not a challenge entry gets a session of its own, so the Map shows it.

Revision ID: 0026
Revises: 0025
"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import JSONB, UUID

revision = "0026"
down_revision = "0025"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "sessions",
        sa.Column("id", UUID(as_uuid=True), primary_key=True),
        sa.Column("user_id", UUID(as_uuid=True), sa.ForeignKey("users.id"), nullable=False),
        sa.Column("task_text", sa.Text(), server_default="", nullable=False),
        sa.Column("config", JSONB(), server_default="{}", nullable=False),
        sa.Column("files", JSONB(), server_default="[]", nullable=False),
        sa.Column("links", JSONB(), server_default="[]", nullable=False),
        sa.Column("template_id", UUID(as_uuid=True), sa.ForeignKey("templates.id"), nullable=True),
        sa.Column("run_id", UUID(as_uuid=True), nullable=True),
        sa.Column("launch_requested_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("launch_error", sa.Text(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
    )
    op.create_index("ix_sessions_user_id", "sessions", ["user_id"])
    op.add_column("runs", sa.Column("session_id", UUID(as_uuid=True), nullable=True))
    op.create_index("ix_runs_session_id", "runs", ["session_id"])
    op.create_foreign_key("fk_runs_session_id", "runs", "sessions", ["session_id"], ["id"], ondelete="SET NULL")
    op.create_foreign_key("fk_sessions_run_id", "sessions", "runs", ["run_id"], ["id"], ondelete="SET NULL")

    # One session per existing run, made from that run. The run's id doubles as the new session's for the join.
    op.execute(
        """
        INSERT INTO sessions (id, user_id, task_text, config, files, links, template_id, run_id, created_at, updated_at)
        SELECT gen_random_uuid(), r.user_id, r.task_text, r.config, r.input_files, '[]'::jsonb, r.template_id, r.id,
               r.created_at, r.created_at
        FROM runs r
        WHERE r.user_id IS NOT NULL AND r.challenge_id IS NULL
        """
    )
    op.execute("UPDATE runs SET session_id = s.id FROM sessions s WHERE s.run_id = runs.id")


def downgrade() -> None:
    op.drop_constraint("fk_sessions_run_id", "sessions", type_="foreignkey")
    op.drop_constraint("fk_runs_session_id", "runs", type_="foreignkey")
    op.drop_index("ix_runs_session_id", table_name="runs")
    op.drop_column("runs", "session_id")
    op.drop_index("ix_sessions_user_id", table_name="sessions")
    op.drop_table("sessions")
