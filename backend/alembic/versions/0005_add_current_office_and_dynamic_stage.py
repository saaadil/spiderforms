"""add_current_office_and_dynamic_stage

Revision ID: 0005
Revises: 0004
Create Date: 2026-12-13 12:35:00.000000

"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "0005"
down_revision: Union[str, Sequence[str], None] = "0004"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """Upgrade schema."""
    op.alter_column(
        "workflow_nodes",
        "node_type",
        existing_type=sa.String(length=20),
        type_=sa.String(length=30),
        existing_nullable=False,
    )
    op.add_column(
        "applications",
        sa.Column("current_office_id", sa.Integer(), nullable=True),
    )
    op.create_index(
        op.f("ix_applications_current_office_id"),
        "applications",
        ["current_office_id"],
        unique=False,
    )
    op.create_foreign_key(
        "fk_applications_current_office_id_offices",
        "applications",
        "offices",
        ["current_office_id"],
        ["id"],
    )
    op.execute(
        """
        UPDATE applications
        SET current_office_id = workflow_nodes.office_id
        FROM workflow_nodes
        WHERE applications.current_node_id = workflow_nodes.id
          AND workflow_nodes.office_id IS NOT NULL
        """
    )


def downgrade() -> None:
    """Downgrade schema."""
    op.drop_constraint(
        "fk_applications_current_office_id_offices",
        "applications",
        type_="foreignkey",
    )
    op.drop_index(
        op.f("ix_applications_current_office_id"),
        table_name="applications",
    )
    op.drop_column("applications", "current_office_id")
    op.alter_column(
        "workflow_nodes",
        "node_type",
        existing_type=sa.String(length=30),
        type_=sa.String(length=20),
        existing_nullable=False,
    )
