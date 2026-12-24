"""templates, usernames, and the run columns for them

Revision ID: 0012
Revises: 0011
"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision = "0012"
down_revision = "0011"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("users", sa.Column("username", sa.String(), nullable=True))
    op.execute("UPDATE users SET username = 'user-' || substr(md5(id::text), 1, 8)")
    op.alter_column("users", "username", nullable=False)
    op.create_index("uq_users_username_lower", "users", [sa.text("lower(username)")], unique=True)

    op.create_table(
        "templates",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("author_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("run_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("status", sa.String(), nullable=False),
        sa.Column("title", sa.String(), nullable=False),
        sa.Column("software", sa.String(), nullable=True),
        sa.Column("config", postgresql.JSONB(astext_type=sa.Text()), nullable=False),
        sa.Column("task_text", sa.Text(), nullable=False),
        sa.Column("summary", sa.Text(), nullable=False),
        sa.Column("summary_status", sa.String(), nullable=False),
        sa.Column("summary_attempts", sa.Integer(), nullable=False),
        sa.Column("safety_reason", sa.String(), nullable=False),
        sa.Column("safety_checks", sa.Integer(), nullable=False),
        sa.Column("friction", postgresql.JSONB(astext_type=sa.Text()), nullable=True),
        sa.Column("hidden_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("published_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.ForeignKeyConstraint(["author_id"], ["users.id"]),
        sa.ForeignKeyConstraint(["run_id"], ["runs.id"]),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("run_id"),
    )

    op.add_column("runs", sa.Column("template_id", postgresql.UUID(as_uuid=True), nullable=True))
    op.add_column("runs", sa.Column("royalty_settled_at", sa.DateTime(timezone=True), nullable=True))
    op.create_foreign_key("fk_runs_template_id", "runs", "templates", ["template_id"], ["id"])
    op.create_index("ix_runs_template_id", "runs", ["template_id"])


def downgrade() -> None:
    op.drop_index("ix_runs_template_id", table_name="runs")
    op.drop_constraint("fk_runs_template_id", "runs", type_="foreignkey")
    op.drop_column("runs", "royalty_settled_at")
    op.drop_column("runs", "template_id")
    op.drop_table("templates")
    op.drop_index("uq_users_username_lower", table_name="users")
    op.drop_column("users", "username")
