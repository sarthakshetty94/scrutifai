"""runs.team_job: a team member's job title, such as "QA tester"

The Lead gives it with each worker it proposes, and the owner can set or change it on the team page (api/teams.py
`clean_job`, `set_job`). Empty for a member with no job, and for every run that is not in a team. The member's label
(`team_label`) stays its address for messages, folders and channels.

Revision ID: 0058_run_team_job
Revises: 0057_join_cpu_flag_and_local
"""
from alembic import op
import sqlalchemy as sa

revision = "0058_run_team_job"
down_revision = "0057_join_cpu_flag_and_local"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("runs", sa.Column("team_job", sa.String(), nullable=True))


def downgrade() -> None:
    op.drop_column("runs", "team_job")
