"""Offline tests of the ``run_cli`` package; shared paths and baseline rows."""
import json
from pathlib import Path

TESTS_DIR = Path(__file__).resolve().parent
FIXTURE_CATALOG = TESTS_DIR / "fixtures" / "catalog"
REPO_ROOT = TESTS_DIR.parents[2]
ROWS_FILE = TESTS_DIR.parent / "acceptance" / "data" / "rows.json"


def baseline_rows(group: str) -> dict:
    """The frozen baseline rows of one group (``U``, ``P``, ``X``, ``L``), by row ID."""
    groups = json.loads(ROWS_FILE.read_text(encoding="utf-8"))["groups"]
    return {row["id"]: row for row in groups[group]["rows"]}
