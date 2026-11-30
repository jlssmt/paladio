"""Link wallet tickets to logged expenses.

Revision ID: 81f6ecbd42a1
Revises: e0f1a2b3c4d5
"""

import sqlalchemy as sa
from alembic import op

revision = "81f6ecbd42a1"
down_revision = "e0f1a2b3c4d5"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("trip_tickets", sa.Column("expense_id", sa.String(), nullable=True))
    op.create_foreign_key(
        "fk_trip_tickets_expense_id",
        "trip_tickets",
        "trip_expenses",
        ["expense_id"],
        ["id"],
        ondelete="SET NULL",
    )
    op.create_index("ix_trip_tickets_expense_id", "trip_tickets", ["expense_id"])


def downgrade() -> None:
    op.drop_index("ix_trip_tickets_expense_id", table_name="trip_tickets")
    op.drop_constraint("fk_trip_tickets_expense_id", "trip_tickets", type_="foreignkey")
    op.drop_column("trip_tickets", "expense_id")
