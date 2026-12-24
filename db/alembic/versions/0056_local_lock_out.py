"""local_install and local_ended_sessions: what an open install remembers to lock people out (api/local_auth.py)

`local_install` has one row (`id` 1) with a fingerprint of SCRUTIFAI_LOCAL_TOKEN: an HMAC with its own label, never the
secret. The server compares it at each start, and after a changed secret every API token ends.
`local_ended_sessions` has one row for each session the owner signed out of, until that session's cookie would have
ended by itself. A cookie that names an ended session is refused, also after a restart.
The hosted service uses neither table.

Revision ID: 0056_local_lock_out
Revises: 0055_local_requests
"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import UUID

revision = "0056_local_lock_out"
down_revision = "0055_local_requests"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "local_install",
        sa.Column("id", sa.Integer(), primary_key=True, autoincrement=False),
        sa.Column("secret_fingerprint", sa.String(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
    )
    op.create_table(
        "local_ended_sessions",
        sa.Column("id", UUID(as_uuid=True), primary_key=True),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
    )


def downgrade() -> None:
    op.drop_table("local_ended_sessions")
    op.drop_table("local_install")
