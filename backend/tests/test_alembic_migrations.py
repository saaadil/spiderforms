from pathlib import Path

from alembic.config import Config
from alembic.script import ScriptDirectory

import app.models  # noqa: F401
from app.database import Base


def test_alembic_single_head_and_metadata_tables(monkeypatch):
    """Verify Alembic resolves a single head revision and Base.metadata has all model tables."""
    backend_dir = Path(__file__).resolve().parent.parent
    monkeypatch.chdir(backend_dir)

    alembic_cfg = Config(str(backend_dir / "alembic.ini"))
    script = ScriptDirectory.from_config(alembic_cfg)

    heads = script.get_heads()
    assert len(heads) == 1
    assert script.get_current_head() == heads[0]

    expected_tables = {
        "offices",
        "users",
        "forms",
        "workflow_nodes",
        "workflow_edges",
        "applications",
        "documents",
        "application_history",
    }
    assert len(Base.metadata.tables) > 0
    assert set(Base.metadata.tables.keys()) == expected_tables
