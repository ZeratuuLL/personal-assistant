"""Personal-assistant mode: what a runtime started by the repository app may use.

Only this project's tool server (``bin/pa-tools``), registered for the one turn; each
of its bindings allowed by exact name; no shell, no native file writing and none of
the account's own connectors. ``assistant-mode.md`` is appended as given.
``CALL_LIMIT_SECONDS`` is the one call and idle limit the app sets on a runtime,
strictly above every bound a tool definition declares.
"""
import json
import os
from pathlib import Path

SERVER_NAME = "pa"
CALL_LIMIT_SECONDS = 64_800
SKILL_TEXT = "skill_text"   # the tool server's documentation binding
SINK_ENV, TOKEN_ENV = "PA_EVENT_SINK", "PA_EVENT_TOKEN"
TEXT_FILE = Path(__file__).resolve().with_name("assistant-mode.md")


def _generate():
    from ..domain_api import generate  # at launch only: the server itself runs without that package
    return generate


def text() -> str:
    return TEXT_FILE.read_text(encoding="utf-8")


def bindings() -> list[str]:
    """Every binding the tool server lists: the tools' own, then ``skill_text``."""
    return [*(tool["name"] for tool in _generate().tools_document()["tools"]), SKILL_TEXT]


def text_with_skills() -> str:
    """The instructions and the skills by identifier, for a runtime that reads skills with ``skill_text``."""
    lines = [f"- `{entry['id']}`: {entry['description']}" for entry in _generate().skills_document()["skills"]]
    return (text().rstrip("\n") + "\n\n## Skills\n\n"
            f"Before using a tool for a task, read the matching skill's instructions with the `{SKILL_TEXT}` "
            "tool, giving the identifier below. Do not open skill files; they cannot be read here, and no "
            "other skill listing applies in this mode. In this mode `exec` is switched off. Call the project "
            "tools directly by name.\n\n" + "\n".join(lines) + "\n")


def server_command(checkout: Path) -> str:
    return str(Path(checkout) / "bin" / "pa-tools")


def write_config(path: Path, document: dict) -> Path:
    """Write one per-turn configuration file, readable by this user only."""
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    with os.fdopen(os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), "w", encoding="utf-8") as handle:
        json.dump(document, handle)
    return path
