"""Personal-assistant mode: what a runtime started by the repository app may use.

Only this project's tool server (``bin/pa-tools``), registered for the one turn; each
of its bindings allowed by exact name; no shell, no native file writing and none of
the account's own connectors. ``assistant-mode.md`` is appended as given.
``CALL_LIMIT_SECONDS`` is the one call and idle limit the app sets on a runtime,
strictly above every bound a tool definition declares.
"""
import datetime
import json
import os
from pathlib import Path
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

SERVER_NAME = "pa"
CALL_LIMIT_SECONDS = 64_800
SKILL_TEXT = "expand_skill_details"   # the tool server's documentation binding
LOCATION = "location"                 # the tool server's answer from the message itself
SINK_ENV, TOKEN_ENV = "PA_EVENT_SINK", "PA_EVENT_TOKEN"
HOME_SETTING = "PA_AGENT_HOME"        # the server's storage folder; ``packages/todo/store.py`` says which list it means
TEXT_FILE = Path(__file__).resolve().with_name("assistant-mode.md")


def _generate():
    from ..domain_api import generate  # at launch only: the server itself runs without that package
    return generate


def text() -> str:
    return TEXT_FILE.read_text(encoding="utf-8")


def bindings() -> list[str]:
    """All public bindings exposed by the native MCP server from startup."""
    return [SKILL_TEXT, LOCATION, *(tool["name"] for tool in _generate().tools_document()["tools"])]


def text_with_skills() -> str:
    """Policy and canonical skill catalog; consumers freeze this prefix for continuation."""
    lines = [f"- `{entry['id']}`: {entry['description']}" for entry in _generate().skills_document()["skills"]]
    return (text().rstrip("\n") + "\n\n## Skills\n\n"
            f"Use `{SKILL_TEXT}` with a canonical `name` below to read its full instructions.\n\n"
            + "\n".join(lines) + "\n")


# A native CLI gets only the newest turn's clock, so an earlier "in 3 minutes" would seem to be counted from now.
NEWEST_ONLY = ("This is when the newest message was sent. Earlier messages of this chat were sent earlier, "
               "each at its own time, and times worked out for them were right then.\n")


def text_for_turn(context_update: str = "") -> str:
    """Append the driver's captured clock without changing the authored prefix."""
    policy = text_with_skills()
    return policy + ("\n" + context_update + NEWEST_ONLY if context_update else "")


def _device_time(now: datetime.datetime, zone) -> str:
    """The local time where the message was sent; empty for a missing or unknown zone name."""
    try:
        local = now.astimezone(ZoneInfo(zone))
    except (ZoneInfoNotFoundError, ValueError, TypeError, OSError):
        return ""
    return f"Time on the device this message came from: {local:%A} {local.isoformat(timespec='seconds')}, time zone {zone}\n"


def context_update(*, now: datetime.datetime | None = None, timezone: str | None = None) -> str:
    """Capture one logical-turn clock update to append without replacing the saved prefix."""
    now = datetime.datetime.now(datetime.timezone.utc) if now is None else now
    if now.tzinfo is None or now.utcoffset() is None:
        raise ValueError("logical clock must include a timezone")
    timestamp = now.astimezone(datetime.timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")
    return f"Current date and time (UTC): {timestamp}\n" + _device_time(now, timezone)


def tool_storage() -> dict:
    """The storage setting this server was started with, which its tools need too; empty without one."""
    chosen = os.environ.get(HOME_SETTING)
    return {HOME_SETTING: chosen} if chosen else {}


def server_command(checkout: Path) -> str:
    return str(Path(checkout) / "bin" / "pa-tools")


def write_config(path: Path, document: dict) -> Path:
    """Write one per-turn configuration file, readable by this user only."""
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    with os.fdopen(os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), "w", encoding="utf-8") as handle:
        json.dump(document, handle)
    return path
