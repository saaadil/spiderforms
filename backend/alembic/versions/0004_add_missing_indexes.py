"""add_missing_indexes

Revision ID: 0004
Revises: 0003
Create Date: 2026-12-12 06:16:00.000000

"""
from typing import Sequence, Union

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "0004"
down_revision: Union[str, Sequence[str], None] = "0003"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """Upgrade schema."""
    op.create_index(op.f("ix_users_role"), "users", ["role"], unique=False)
    op.create_index(
        op.f("ix_applications_submitted_at"),
        "applications",
        ["submitted_at"],
        unique=False,
    )
    op.create_index(
        op.f("ix_application_history_actor_user_id"),
        "application_history",
        ["actor_user_id"],
        unique=False,
    )


def downgrade() -> None:
    """Downgrade schema."""
    op.drop_index(
        op.f("ix_application_history_actor_user_id"),
        table_name="application_history",
    )
    op.drop_index(op.f("ix_applications_submitted_at"), table_name="applications")
    op.drop_index(op.f("ix_users_role"), table_name="users")
