"""local_requests: what the web app asks the user's own PC to do (contract C3, api/routes/local.py)

One row per request: install an agent tool, start a team's agents, sign in to ScrutifAI's servers. The host helper
(cli/src/helper.ts, the `scrutifai up` window) claims the oldest queued row, does it and reports the end. An API key
typed in the app is never in `payload`: it stays in the server's memory until the helper claims the request.
`heartbeat_at` is the helper's last sign of life for a running row: a running row without a fresh one fails.

Revision ID: 0055_local_requests
Revises: 0054
"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import JSONB, UUID

revision = "0055_local_requests"
down_revision = "0054"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "local_requests",
        sa.Column("id", UUID(as_uuid=True), primary_key=True),
        sa.Column("user_id", UUID(as_uuid=True), sa.ForeignKey("users.id"), nullable=False),
        sa.Column("kind", sa.String(), nullable=False),
        sa.Column("payload", JSONB(), server_default=sa.text("'{}'::jsonb"), nullable=False),
        sa.Column("status", sa.String(), server_default="queued", nullable=False),
        sa.Column("message", sa.Text(), server_default="", nullable=False),
        sa.Column("result", JSONB(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("claimed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("heartbeat_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("finished_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.create_index("ix_local_requests_user_id", "local_requests", ["user_id"])
    op.create_index("ix_local_requests_status_created_at", "local_requests", ["status", "created_at"])


def downgrade() -> None:
    op.drop_index("ix_local_requests_status_created_at", table_name="local_requests")
    op.drop_index("ix_local_requests_user_id", table_name="local_requests")
    op.drop_table("local_requests")
