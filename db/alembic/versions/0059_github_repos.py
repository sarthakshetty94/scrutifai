"""github_tokens and teams.repos: GitHub repositories plugged into a team's computers

`github_tokens` keeps one GitHub access token per user, encrypted with a key made from the install's own secret
(api/github.py): the column holds the encrypted text, never the token. `teams.repos` is the list of repositories the
team named when it started, ["owner/name", ...]: each computer of the team has them in /home/agent/repos/<name>.

Revision ID: 0059_github_repos
Revises: 0058_run_team_job
"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision = "0059_github_repos"
down_revision = "0058_run_team_job"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "github_tokens",
        sa.Column("user_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id"), primary_key=True),
        sa.Column("login", sa.String(), nullable=False),
        sa.Column("account_id", sa.BigInteger(), nullable=True),
        sa.Column("token_enc", sa.Text(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
    )
    op.add_column(
        "teams", sa.Column("repos", postgresql.JSONB(), server_default=sa.text("'[]'::jsonb"), nullable=False)
    )


def downgrade() -> None:
    op.drop_column("teams", "repos")
    op.drop_table("github_tokens")
