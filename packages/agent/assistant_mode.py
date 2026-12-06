"""Personal-assistant mode: what a runtime started by the repository app may use.

Audience: the runtime descriptions, which turn these facts into their own launch options.

In this mode a runtime gets this project's task tools and nothing that runs commands or
writes files:

- **Tool server.** Only this project's server (``bin/pa-tools``), registered for the one
  turn. Its bindings are the generated list in ``packages/domain_api/generated/tools.json``
  and the documentation binding ``skill_text``.
- **Allowed.** Each binding by its exact name, write bindings included, and the reading the
  skills need: the skill folder and the generated parameter reference. No wildcard.
- **Not offered.** A shell, native file writing, and the account's own connectors.
- **Instructions.** The text in ``assistant-mode.md`` beside this module, appended as given.
  A runtime that cannot open the skill files itself also gets the list of skills
  (``text_with_skills``) and reads one with ``skill_text``.
- **Call limit.** ``CALL_LIMIT_SECONDS`` is the one number behind every call and idle limit
  the app sets on a runtime. It is a backstop above the largest bound a tool definition
  declares; each task stops at its own deadlines. ``packages/domain_api``'s
  ``check_call_limit`` confirms the number strictly exceeds every declared bound.

Nothing here starts a process; ``write_config`` writes one private file for the turn.
"""
import json
import os
from pathlib import Path

SERVER_NAME = "pa"
# One number for every call and idle limit the app sets on a runtime, in seconds.
CALL_LIMIT_SECONDS = 64_800
# The tool server's documentation binding, served beside the generated ones.
SKILL_TEXT = "skill_text"
TOOLS_FILE = Path(__file__).resolve().parents[1] / "domain_api" / "generated" / "tools.json"
SKILLS_FILE = TOOLS_FILE.with_name("skills.json")
TEXT_FILE = Path(__file__).resolve().with_name("assistant-mode.md")
# What the skills read: their own folder (also reached through ``.claude/skills``) and the reference.
READABLE = ("skills/**", ".claude/skills/**", "packages/domain_api/generated/parameters.md")
SINK_ENV, TOKEN_ENV = "PA_EVENT_SINK", "PA_EVENT_TOKEN"


def text() -> str:
    """The instructions main supplies for this mode, exactly as written."""
    return TEXT_FILE.read_text(encoding="utf-8")


def bindings() -> list[str]:
    """Every binding the tool server lists: the generated ones in the generator's order, then ``skill_text``."""
    return [*(tool["name"] for tool in json.loads(TOOLS_FILE.read_text(encoding="utf-8"))["tools"]), SKILL_TEXT]


def text_with_skills() -> str:
    """The mode's instructions, then the skills by identifier, for a runtime that reads them with ``skill_text``."""
    skills = json.loads(SKILLS_FILE.read_text(encoding="utf-8"))["skills"]
    lines = [f"- `{entry['id']}`: {entry['description']}" for entry in skills]
    return (text().rstrip("\n") + "\n\n## Skills\n\n"
            f"Before using a tool for a task, read the matching skill's instructions with the `{SKILL_TEXT}` "
            "tool, giving the identifier below. Do not open skill files; they cannot be read here, and no "
            "other skill listing applies in this mode. In this mode `exec` is switched off. Call the project "
            "tools directly by name.\n\n" + "\n".join(lines) + "\n")


def server_command(checkout: Path) -> str:
    return str(Path(checkout) / "bin" / "pa-tools")


def write_config(path: Path, document: dict) -> Path:
    """Write one per-turn configuration file, readable by this user only, and return its path."""
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    os.chmod(path.parent, 0o700)
    descriptor = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(descriptor, "w", encoding="utf-8") as handle:
        json.dump(document, handle)
    os.chmod(path, 0o600)
    return path
