"""job library: templates.kind, card, embeddings, match state, pause; runs.library_score, library_candidate_id,
fixes_run_id and follow_up

Revision ID: 0037
Revises: 0036
"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import ARRAY, UUID

revision = "0037"
down_revision = "0036"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("templates", sa.Column("kind", sa.String(), server_default="template", nullable=False))
    op.add_column("templates", sa.Column("card", sa.Text(), server_default="", nullable=False))
    op.add_column("templates", sa.Column("card_embedding", ARRAY(sa.Float()), nullable=True))
    op.add_column("templates", sa.Column("request_embedding", ARRAY(sa.Float()), nullable=True))
    op.add_column("templates", sa.Column("match_status", sa.String(), nullable=True))
    op.add_column("templates", sa.Column("match_reason", sa.Text(), nullable=True))
    op.add_column("templates", sa.Column("paused_at", sa.DateTime(timezone=True), nullable=True))
    op.add_column("templates", sa.Column("pause_reason", sa.Text(), nullable=True))
    op.create_index("ix_templates_kind_match_status", "templates", ["kind", "match_status"])
    op.add_column("runs", sa.Column("library_score", sa.Float(), nullable=True))
    op.add_column("runs", sa.Column("library_candidate_id", UUID(as_uuid=True), nullable=True))
    op.add_column("runs", sa.Column("fixes_run_id", UUID(as_uuid=True), nullable=True))
    op.create_foreign_key("fk_runs_fixes_run_id", "runs", "runs", ["fixes_run_id"], ["id"], ondelete="SET NULL")
    op.add_column("runs", sa.Column("follow_up", sa.Boolean(), server_default="false", nullable=False))


def downgrade() -> None:
    op.drop_column("runs", "follow_up")
    op.drop_constraint("fk_runs_fixes_run_id", "runs", type_="foreignkey")
    op.drop_column("runs", "fixes_run_id")
    op.drop_column("runs", "library_candidate_id")
    op.drop_column("runs", "library_score")
    op.drop_index("ix_templates_kind_match_status", table_name="templates")
    for col in ("pause_reason", "paused_at", "match_reason", "match_status", "request_embedding", "card_embedding", "card", "kind"):
        op.drop_column("templates", col)
