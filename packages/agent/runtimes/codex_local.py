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
from .base import CatalogFailed, CatalogModel, Final, Native, Text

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
    # Every value the CLI takes; ``ultra`` is taken although the API's own list ends at ``max``.
    # Which of them a model accepts is that model's own list in the catalog (``catalog_probe``).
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

    def catalog_probe(self) -> "CodexCatalog":
        return CodexCatalog()


class CodexCatalog:
    """The models this login can use, asked of ``codex app-server``; no thread or turn is started.

    The exchange is one JSON message per line (shapes observed with codex-cli 0.153.4)::

        -> {"id": 0, "method": "initialize", "params": {"clientInfo": {...}}}
        <- {"id": 0, "result": {...}}
        -> {"method": "initialized"}
        -> {"id": 1, "method": "model/list", "params": {"includeHidden": false, "limit": 100}}
        <- {"id": 1, "result": {"data": [MODEL, ...], "nextCursor": CURSOR or null}}

    A page that names a ``nextCursor`` is followed by a request carrying it as
    ``cursor``, until a page names none; only then is there a result. ``MODEL``
    gives ``model`` (the value ``--model`` takes), ``displayName``, ``hidden``,
    ``supportedReasoningEfforts`` (each with a ``reasoningEffort``) and
    ``defaultReasoningEffort``. A model that lists no efforts field has unknown
    efforts. An ``error`` answer, a repeated cursor or a page of another shape
    fails the listing. Messages that answer nothing asked here (notifications, the
    server's own requests) are skipped. The catalog file Codex keeps on disk is
    never read: other Codex installations write it too.
    """
    PAGE_SIZE = 100
    MAX_PAGES = 20

    def __init__(self):
        self._waiting_for = 0           # id of the request whose answer is due
        self._cursors: set[str] = set()
        self._models: list[CatalogModel] = []
        self._complete = False

    def argv(self) -> list[str]:
        return ["app-server"]

    def open(self) -> list[str]:
        return [json.dumps({"id": 0, "method": "initialize",
                            "params": {"clientInfo": {"name": "personal-assistant-agent", "version": "1"}}})]

    def _page(self, cursor: str | None) -> str:
        self._waiting_for += 1
        params = {"includeHidden": False, "limit": self.PAGE_SIZE, **({"cursor": cursor} if cursor else {})}
        return json.dumps({"id": self._waiting_for, "method": "model/list", "params": params})

    def read(self, line: str) -> list[str]:
        message = json.loads(line)
        if "method" in message or message.get("id") != self._waiting_for or self._complete:
            return []
        if "error" in message:
            raise CatalogFailed(_catalog_refusal(json.dumps(message["error"])))
        result = message["result"]
        if self._waiting_for == 0:
            return [json.dumps({"method": "initialized"}), self._page(None)]
        for model in result["data"]:
            if model.get("hidden"):
                continue
            efforts = model.get("supportedReasoningEfforts")
            self._models.append(CatalogModel(
                id=model["model"], label=model.get("displayName"),
                efforts=None if efforts is None else tuple(level["reasoningEffort"] for level in efforts),
                default_effort=model.get("defaultReasoningEffort")))
        cursor = result.get("nextCursor")
        if cursor is None:
            self._complete = True
            return []
        if not isinstance(cursor, str) or cursor in self._cursors or len(self._cursors) >= self.MAX_PAGES:
            raise CatalogFailed()  # an incomplete listing is not a catalog
        self._cursors.add(cursor)
        return [self._page(cursor)]

    def result(self) -> list[CatalogModel] | None:
        return self._models if self._complete else None

    def failure(self, exit_code: int | None, stderr: str) -> str:
        return _catalog_refusal(stderr)


def _catalog_refusal(text: str) -> str:
    return "runtime_not_logged_in" if "401 Unauthorized" in text or "not logged in" in text.lower() else "catalog_failed"


RUNTIME = CodexLocal()
