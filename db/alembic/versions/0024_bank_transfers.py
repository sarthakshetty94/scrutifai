"""bank transfer top-ups

Revision ID: 0024
Revises: 0023
"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import UUID

revision = "0024"
down_revision = "0023"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "bank_transfers",
        sa.Column("id", UUID(as_uuid=True), primary_key=True),
        sa.Column("user_id", UUID(as_uuid=True), sa.ForeignKey("users.id"), nullable=False),
        sa.Column("reference", sa.String(), nullable=False, unique=True),
        sa.Column("amount_gbp", sa.Numeric(12, 2), nullable=False),
        sa.Column("amount_usd", sa.Numeric(12, 2), nullable=False),
        sa.Column("status", sa.String(), server_default="unpaid", nullable=False),
        sa.Column("received_gbp", sa.Numeric(12, 2), nullable=True),
        sa.Column("payer", sa.String(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("paid_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.create_index("ix_bank_transfers_user_id", "bank_transfers", ["user_id"])
    op.create_table(
        "bank_notifications",
        sa.Column("id", sa.BigInteger(), primary_key=True, autoincrement=True),
        sa.Column("text", sa.Text(), nullable=False),
        sa.Column("amount_gbp", sa.Numeric(12, 2), nullable=True),
        sa.Column("payer", sa.String(), nullable=True),
        sa.Column("reference", sa.String(), nullable=True),
        sa.Column("status", sa.String(), nullable=False),
        sa.Column("transfer_id", UUID(as_uuid=True), sa.ForeignKey("bank_transfers.id"), nullable=True),
        sa.Column("received_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
    )


def downgrade() -> None:
    op.drop_table("bank_notifications")
    op.drop_index("ix_bank_transfers_user_id", table_name="bank_transfers")
    op.drop_table("bank_transfers")
