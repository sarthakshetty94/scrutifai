"""challenges, input files, entries and votes

Revision ID: 0015
Revises: 0014
"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision = "0015"
down_revision = "0014"
branch_labels = None
depends_on = None


def _uuid(name: str, **kw) -> sa.Column:
    return sa.Column(name, postgresql.UUID(as_uuid=True), **kw)


def _time(name: str, **kw) -> sa.Column:
    return sa.Column(name, sa.DateTime(timezone=True), **kw)


def upgrade() -> None:
    op.create_table(
        "challenges",
        _uuid("id", nullable=False),
        sa.Column("title", sa.String(), nullable=False),
        sa.Column("software", sa.String(), nullable=True),
        sa.Column("difficulty", sa.String(), nullable=True),
        sa.Column("goal_text", sa.Text(), server_default="", nullable=False),
        sa.Column("judging_text", sa.Text(), server_default="", nullable=False),
        sa.Column("sponsor", sa.String(), server_default="", nullable=False),
        sa.Column("status", sa.String(), server_default="draft", nullable=False),
        sa.Column("prizes", postgresql.JSONB(), server_default="[]", nullable=False),
        _time("deadline", nullable=True),
        _time("voting_ends_at", nullable=True),
        _time("opened_at", nullable=True),
        _time("closed_at", nullable=True),
        _time("created_at", server_default=sa.text("now()"), nullable=False),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_table(
        "challenge_files",
        _uuid("id", nullable=False),
        _uuid("challenge_id", nullable=False),
        sa.Column("path", sa.String(), nullable=False),
        sa.Column("object_key", sa.String(), nullable=False),
        sa.Column("size_bytes", sa.BigInteger(), nullable=False),
        sa.ForeignKeyConstraint(["challenge_id"], ["challenges.id"]),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("challenge_id", "path", name="uq_challenge_files_challenge_path"),
    )
    op.create_index("ix_challenge_files_challenge_id", "challenge_files", ["challenge_id"])
    op.add_column("runs", _uuid("challenge_id", nullable=True))
    op.create_foreign_key("fk_runs_challenge_id", "runs", "challenges", ["challenge_id"], ["id"])
    op.create_index("ix_runs_challenge_id", "runs", ["challenge_id"])
    op.create_table(
        "challenge_entries",
        _uuid("id", nullable=False),
        _uuid("challenge_id", nullable=False),
        _uuid("user_id", nullable=False),
        _uuid("run_id", nullable=False),
        _time("submitted_at", server_default=sa.text("now()"), nullable=False),
        sa.Column("poster_score", sa.Integer(), nullable=True),
        sa.Column("removed_reason", sa.String(), nullable=True),
        _time("removed_at", nullable=True),
        sa.Column("final_seconds", sa.Float(), nullable=True),
        sa.Column("final_cost_usd", sa.Numeric(12, 6), nullable=True),
        sa.Column("final_quality", sa.Numeric(5, 2), nullable=True),
        sa.Column("rank_time", sa.Integer(), nullable=True),
        sa.Column("rank_cost", sa.Integer(), nullable=True),
        sa.Column("rank_quality", sa.Integer(), nullable=True),
        sa.ForeignKeyConstraint(["challenge_id"], ["challenges.id"]),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"]),
        sa.ForeignKeyConstraint(["run_id"], ["runs.id"]),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("run_id"),
        sa.UniqueConstraint("challenge_id", "user_id", name="uq_challenge_entries_challenge_user"),
    )
    op.create_index("ix_challenge_entries_challenge_id", "challenge_entries", ["challenge_id"])
    op.create_table(
        "entry_votes",
        _uuid("entry_id", nullable=False),
        _uuid("user_id", nullable=False),
        sa.Column("stars", sa.Integer(), nullable=False),
        _time("updated_at", server_default=sa.text("now()"), nullable=False),
        sa.ForeignKeyConstraint(["entry_id"], ["challenge_entries.id"]),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"]),
        sa.PrimaryKeyConstraint("entry_id", "user_id"),
    )


def downgrade() -> None:
    op.drop_table("entry_votes")
    op.drop_index("ix_challenge_entries_challenge_id", table_name="challenge_entries")
    op.drop_table("challenge_entries")
    op.drop_index("ix_runs_challenge_id", table_name="runs")
    op.drop_constraint("fk_runs_challenge_id", "runs", type_="foreignkey")
    op.drop_column("runs", "challenge_id")
    op.drop_index("ix_challenge_files_challenge_id", table_name="challenge_files")
    op.drop_table("challenge_files")
    op.drop_table("challenges")
