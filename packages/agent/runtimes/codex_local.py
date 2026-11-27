"""The installed Codex CLI, described for the shared turn driver.

Codex stays the agent: it finds and runs the repository's skills itself. This
module only says how to start it, what its output lines mean and how a failure is
named.

Launch (the driver prepends the resolved ``codex``; the prompt arrives on stdin)::

    exec --json --model M -c model_reasoning_effort="E" --approve-for-me -C CHECKOUT -

A later turn inserts ``resume THREAD`` before the final ``-`` and never starts a
fresh session. ``--approve-for-me`` is Codex's own mode for unattended work:
commands run in its workspace-write sandbox, and a command that needs more goes
through Codex's automatic approval review. Nothing here adds network access, a
writable folder or another approval policy, and a turn Codex denies or fails is
reported as it ended.

Output is one JSON event per stdout line (shapes observed with codex-cli 0.153.4):

- ``thread.started`` carries the session id, saved as ``native["thread_id"]``;
- ``item.completed`` with an ``agent_message`` item is reply text, a whole message at a time;
- ``turn.completed`` ends a successful turn and ``turn.failed`` a failed one.

Everything else is progress and decides nothing: commands and their exit codes,
``error`` lines such as transport reconnects, and the warnings Codex writes to
stderr on every run.
"""
import json

from ..server import SKILL_CHECKOUT
from .base import Final, Native, Text

# A turn may hold several whole messages, such as a progress note before the answer.
# The driver joins text as given, so each message ends its own paragraph.
MESSAGE_END = "\n\n"
# Codex's stderr when the session to resume is missing from its own storage; stdout stays empty.
SESSION_LOST = "no rollout found for thread id"


def _api_error(message: str) -> dict:
    """The API error a failure message carries as JSON text, or {} for a plain message."""
    try:
        body = json.loads(message)
    except ValueError:
        return {}
    error = body.get("error") if isinstance(body, dict) else None
    return error if isinstance(error, dict) else {}


def _failure(message: str) -> str:
    """Error code for the message of a ``turn.failed`` event."""
    if "401 Unauthorized" in message:
        return "runtime_not_logged_in"
    error = _api_error(message)
    code, param = error.get("code"), error.get("param")
    if code == "unsupported_value" and param == "reasoning.effort":
        return "effort_unsupported"  # a documented value this model does not take
    # An effort outside the API's own list is refused as "Invalid value: ..." with no parameter named.
    if (code == "model_not_found" or param in ("model", "reasoning.effort")
            or "Invalid value:" in str(error.get("message"))):
        return "model_or_effort_rejected"
    return "runtime_failed"


class CodexLocal:
    name = "codex-local"
    executable = "codex"
    # Passed on unchanged. ``ultra`` is taken by the CLI although the API's own list ends at
    # ``max``; which values a model accepts is known only when Codex answers the first turn.
    efforts = ("none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra")

    def argv(self, model: str, effort: str, native: dict) -> list[str]:
        session = ["resume", native["thread_id"]] if native else []
        return ["exec", "--json", "--model", model, "-c", f'model_reasoning_effort="{effort}"',
                "--approve-for-me", "-C", str(SKILL_CHECKOUT), *session, "-"]

    def parse(self, line: str) -> list[Text | Native | Final]:
        event = json.loads(line)
        kind = event.get("type")
        if kind == "thread.started":
            return [Native({"thread_id": event["thread_id"]})]
        if kind == "item.completed" and event["item"]["type"] == "agent_message":
            return [Text(event["item"]["text"] + MESSAGE_END)]
        if kind == "turn.completed":
            return [Final(True)]
        if kind == "turn.failed":
            return [Final(False, _failure(event["error"]["message"]))]
        return []

    def exit_error(self, exit_code: int, stderr: str) -> str:
        return "session_unavailable" if SESSION_LOST in stderr else "runtime_failed"


RUNTIME = CodexLocal()
