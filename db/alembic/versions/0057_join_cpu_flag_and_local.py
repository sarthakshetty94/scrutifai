"""join the two lines after 0054: runs.cpu_flagged_at (0055) and the open install's tables (0055_local_requests, 0056_local_lock_out)

The hosted servers were at 0055 and open installs at 0056_local_lock_out when the two builds were merged. This
revision changes nothing itself. It gives the history one head again, so `alembic upgrade head` works from either
place: a database at 0055 gets the local tables, a database at 0056_local_lock_out gets runs.cpu_flagged_at.

Revision ID: 0057_join_cpu_flag_and_local
Revises: 0055, 0056_local_lock_out
"""

revision = "0057_join_cpu_flag_and_local"
down_revision = ("0055", "0056_local_lock_out")
branch_labels = None
depends_on = None


def upgrade() -> None:
    pass


def downgrade() -> None:
    pass
