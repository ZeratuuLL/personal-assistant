"""The installed Claude Code CLI, described for the shared turn driver.

Claude Code stays the agent: it finds and reads the repository's skills itself.
This module says how to start it in personal-assistant mode (``assistant_mode``),
what its output lines mean and how a failure is named.

Launch (the driver prepends the resolved ``claude`` and runs it in the skill
checkout; the prompt arrives on stdin)::

    -p --model M --effort E --permission-mode dontAsk --permission-prompts none
       --mcp-config TURN_FILE --strict-mcp-config
       --tools Skill,Read
       --allowedTools Skill Read(//CHECKOUT/skills/**) ... mcp__pa__weather ...
       --disallowedTools mcp__claude_ai_* Bash Edit Write NotebookEdit
       --append-system-prompt TEXT --output-format stream-json --verbose

A later turn adds ``--resume SESSION`` after ``-p`` and never starts a fresh
session. What each part does:

- ``TURN_FILE`` is written for this turn in the app's private folder, readable by
  this user only, and removed when the turn ends. It registers one server, this
  project's ``bin/pa-tools``, with the turn's event sink in its environment and
  the call limit as its ``timeout``. ``--strict-mcp-config`` makes it the only
  server: the person's own servers and the project's are not loaded.
- ``--tools`` leaves two built-in tools, the ones skills need: ``Skill`` and
  ``Read``. There is no shell and no tool that writes files.
- ``dontAsk`` denies whatever is not allowed, and the allow list is exact: the two
  built-in tools, ``Read`` only for the skill folder and the generated parameter
  reference, and each generated binding by name (``mcp__pa__NAME``), write
  bindings included. There is no wildcard.
- The account's own connectors are switched off in the environment
  (``ENABLE_CLAUDEAI_MCP_SERVERS=false``) and denied by name pattern as well. The
  shell and file-writing tools are denied by name too, should a later version
  offer them regardless of ``--tools``.
- ``TEXT`` is ``assistant-mode.md``, appended as given. Claude Code records a
  conversation's system prompt on its first request, so a conversation begun
  before this mode keeps its earlier prompt until it is compacted.

A turn Claude Code denies or fails is reported as it ended.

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

from pathlib import Path

from .. import assistant_mode
from .base import CatalogFailed, CatalogModel, Final, Launch, Native, Text, TurnContext

# The built-in tools left to the session: what loading a skill and its references needs.
BUILT_IN_TOOLS = ("Skill", "Read")
# The account's own connectors, and the tools this mode never offers.
DENIED_TOOLS = ("mcp__claude_ai_*", "Bash", "Edit", "Write", "NotebookEdit")
# Longer than any generated tool description, so each arrives whole.
DESCRIPTION_LIMIT = 20_000


def allowed_tools(checkout: Path) -> list[str]:
    """The exact allow list: skills, their reading, and each generated binding by name."""
    root = "/" + str(Path(checkout))  # ``//`` starts an absolute path in a permission rule
    return ["Skill", *(f"Read({root}/{pattern})" for pattern in assistant_mode.READABLE),
            *(f"mcp__{assistant_mode.SERVER_NAME}__{name}" for name in assistant_mode.bindings())]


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

    def launch(self, model: str, effort: str, native: dict, context: TurnContext) -> Launch:
        limit_ms = assistant_mode.CALL_LIMIT_SECONDS * 1000
        config = assistant_mode.write_config(
            context.private_dir / f"{context.conversation_id}-{context.turn}.mcp.json",
            {"mcpServers": {assistant_mode.SERVER_NAME: {
                "command": assistant_mode.server_command(context.checkout), "args": [],
                "env": {assistant_mode.SINK_ENV: context.sink_address, assistant_mode.TOKEN_ENV: context.sink_token},
                "timeout": limit_ms}}})
        session = ["--resume", native["session_id"]] if native else []
        argv = ["-p", *session, "--model", model, "--effort", effort,
                "--permission-mode", "dontAsk", "--permission-prompts", "none",
                "--mcp-config", str(config), "--strict-mcp-config",
                "--tools", ",".join(BUILT_IN_TOOLS),
                "--allowedTools", *allowed_tools(context.checkout),
                "--disallowedTools", *DENIED_TOOLS,
                "--append-system-prompt", assistant_mode.text(),
                "--output-format", "stream-json", "--verbose"]
        # The limit three ways: the server's own hard limit (in its configuration), the global one and the idle one.
        env = {"ENABLE_CLAUDEAI_MCP_SERVERS": "false", "MCP_TOOL_TIMEOUT": str(limit_ms),
               "CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT": str(limit_ms),
               # Tool descriptions are the tools' whole contract; they are not to be cut short.
               "CLAUDE_CODE_MAX_MCP_DESCRIPTION_LENGTH": str(DESCRIPTION_LIMIT)}
        return Launch(argv, env, (config,))

    def argv(self, model: str, effort: str, native: dict) -> list[str]:
        raise NotImplementedError("Claude Code is started through launch(), which needs the turn's context")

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
