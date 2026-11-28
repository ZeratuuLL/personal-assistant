"""The installed Claude Code CLI, described for the shared turn driver.

Claude Code stays the agent: it finds and runs the repository's skills itself and
decides every tool call under its own policy. This module only says how to start
it, what its output lines mean and how a failure is named.

Launch (the driver prepends the resolved ``claude`` and runs it in the skill
checkout; the prompt arrives on stdin)::

    -p --model M --effort E --permission-mode auto --permission-prompts none
       --disallowedTools 'mcp__*' --output-format stream-json --verbose

A later turn adds ``--resume SESSION`` after ``-p`` and never starts a fresh
session. ``auto`` is Claude Code's own permission mode in which its classifier
decides which actions run; with ``--permission-prompts none`` whatever would ask
is denied while the turn goes on. ``--disallowedTools 'mcp__*'`` takes the account
connector tools away; the generic MCP resource tools, named otherwise, stay.
Nothing here adds an allow rule, a skill or another policy, and a turn Claude Code
denies or fails is reported as it ended.

Output is one JSON event per stdout line (shapes observed with Claude Code 2.1.325):

- ``system``/``init`` carries the session id, saved as ``native["session_id"]``;
- the ``text`` blocks of an ``assistant`` event are reply text, a whole message at
  a time. Claude Code's notice of a failed request arrives the same way and is
  passed on as given; the event's ``error`` then names the failure (``FAILURES``);
- ``result`` completes a turn only as ``subtype: success`` with ``is_error: false``
  and ``terminal_reason: completed``.

``subtype: success`` alone means nothing: a failed request carries it too, and so
does the empty ``result`` that can come before the real one when the resumed
session had a stopped background task. A ``result`` that is not a completion
decides nothing here, so that turn fails by its named failure or else by how the
process ended (``exit_error``). ``result.result`` repeats the last message and is
never read. Everything else is progress and decides nothing: thinking, tool calls
and their results, denied tools, skill text and task notices.
"""
import json

from .base import CatalogFailed, CatalogModel, Final, Native, Text

# A turn may hold several whole messages, such as a note before a tool call and the
# answer after it. The driver joins text as given, so each message ends its own paragraph.
MESSAGE_END = "\n\n"
# ``error`` on the assistant event that carries Claude Code's notice of a failed request.
FAILURES = {"authentication_failed": "runtime_not_logged_in", "model_not_found": "model_or_effort_rejected"}
# Claude Code's stderr when the session to resume is missing from its own storage.
SESSION_LOST = "No conversation found with session ID:"


class ClaudeCodeLocal:
    name = "claude-code-local"
    executable = "claude"
    # Every documented value. A selection is checked against the chosen model's own list
    # (``catalog_probe``), because Claude Code would not refuse another value: it warns on
    # stderr, runs the turn at its default effort and reports success.
    efforts = ("low", "medium", "high", "xhigh", "max")

    def argv(self, model: str, effort: str, native: dict) -> list[str]:
        session = ["--resume", native["session_id"]] if native else []
        return ["-p", *session, "--model", model, "--effort", effort,
                "--permission-mode", "auto", "--permission-prompts", "none",
                "--disallowedTools", "mcp__*", "--output-format", "stream-json", "--verbose"]

    def parse(self, line: str) -> list[Text | Native | Final]:
        event = json.loads(line)
        kind = event.get("type")
        if kind == "system" and event.get("subtype") == "init":
            return [Native({"session_id": event["session_id"]})]
        if kind == "assistant":
            said = [Text(block["text"] + MESSAGE_END) for block in event["message"]["content"]
                    if block["type"] == "text"]
            failure = FAILURES.get(event.get("error"))
            return [*said, Final(False, failure)] if failure else said
        if kind == "result":
            completed = (event.get("subtype") == "success" and event.get("is_error") is False
                         and event.get("terminal_reason") == "completed")
            return [Final(True)] if completed else []
        return []

    def exit_error(self, exit_code: int, stderr: str) -> str:
        return "session_unavailable" if SESSION_LOST in stderr else "runtime_failed"

    def catalog_probe(self) -> "ClaudeCodeCatalog":
        return ClaudeCodeCatalog()


class ClaudeCodeCatalog:
    """The models Claude Code offers this login, read from its ``initialize`` control answer.

    Claude Code is started in print mode taking stream-json input, with no tools,
    in plan mode and without saving a session::

        -p --input-format stream-json --output-format stream-json --verbose
           --permission-mode plan --tools '' --no-session-persistence

    One control request is written and no user message, so no model is called::

        -> {"type": "control_request", "request_id": ID, "request": {"subtype": "initialize"}}
        <- {"type": "control_response",
            "response": {"subtype": "success", "request_id": ID, "response": {"models": [MODEL, ...]}}}

    (shapes observed with Claude Code 2.1.325). ``MODEL`` gives ``value`` (what
    ``--model`` takes), ``displayName``, ``resolvedModel``, ``supportsEffort`` and
    ``supportedEffortLevels``. The ``default`` entry is skipped: it is an alias
    whose meaning Claude Code may change, not a model to save. A model that says it
    supports no effort has none; one that says nothing about effort has unknown
    efforts. Claude Code names no default effort. Only ``models`` is read from the
    answer; the account details beside it are dropped. An answer of any other
    subtype fails the listing, and every other line is skipped.
    """
    REQUEST_ID = "catalog"

    def __init__(self):
        self._models: list[CatalogModel] | None = None

    def argv(self) -> list[str]:
        return ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose",
                "--permission-mode", "plan", "--tools", "", "--no-session-persistence"]

    def open(self) -> list[str]:
        return [json.dumps({"type": "control_request", "request_id": self.REQUEST_ID,
                            "request": {"subtype": "initialize"}})]

    def read(self, line: str) -> list[str]:
        event = json.loads(line)
        if event.get("type") != "control_response" or self._models is not None:
            return []
        answer = event["response"]
        if answer.get("request_id") != self.REQUEST_ID:
            return []
        if answer.get("subtype") != "success":
            raise CatalogFailed(_catalog_refusal(json.dumps(answer.get("error"))))
        models = []
        for model in answer["response"]["models"]:
            if model["value"] == "default":
                continue
            levels = model.get("supportedEffortLevels")
            if model.get("supportsEffort") is False:
                efforts = ()
            else:
                efforts = tuple(levels) if isinstance(levels, list) else None
            models.append(CatalogModel(id=model["value"], label=model.get("displayName"),
                                       resolved_id=model.get("resolvedModel"), efforts=efforts))
        self._models = models
        return []

    def result(self) -> list[CatalogModel] | None:
        return self._models

    def failure(self, exit_code: int | None, stderr: str) -> str:
        return _catalog_refusal(stderr)


def _catalog_refusal(text: str) -> str:
    lowered = text.lower()
    return "runtime_not_logged_in" if "authentication_failed" in lowered or "/login" in lowered else "catalog_failed"


RUNTIME = ClaudeCodeLocal()
