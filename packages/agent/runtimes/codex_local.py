"""The installed Codex CLI, described for the shared turn driver.

This module says how to start Codex in personal-assistant mode (``assistant_mode``),
what its output lines mean and how a failure is named.

Launch (the driver prepends the resolved ``codex``; the prompt arrives on stdin)::

    exec --json --model M -c model_reasoning_effort="E" --ignore-user-config
         -c mcp_servers.pa.command="CHECKOUT/bin/pa-tools" -c mcp_servers.pa.args=[]
         -c mcp_servers.pa.env_vars=["PA_EVENT_SINK","PA_EVENT_TOKEN"]
         -c mcp_servers.pa.enabled_tools=[...] -c mcp_servers.pa.tool_timeout_sec=LIMIT
         -c mcp_servers.pa.startup_timeout_sec=60
         -c mcp_servers.pa.default_tools_approval_mode="approve"
         -c approval_policy="never" -c web_search="disabled" -s read-only
         -c features.code_mode.direct_only_tool_namespaces=["mcp__pa","mcp__pa__","pa"]
         -c developer_instructions=TEXT --ignore-rules
         --disable shell_tool --disable unified_exec --disable apps --disable plugins
         --disable code_mode_host --disable multi_agent --disable image_generation
         --disable goals --disable view_image --disable sleep_tool
         -C CHECKOUT -

A later turn inserts ``resume THREAD`` before the final ``-`` and never starts a
fresh session. Everything is a per-invocation override; the person's Codex
configuration file is neither changed nor loaded. What each part does:

- ``--ignore-user-config`` leaves the person's own configuration out, and with it
  their own tool servers and plugins; sign-in still comes from Codex's own home.
  So the only tool server is this project's, registered here for the one run.
- ``enabled_tools`` names each generated binding and ``skill_text`` exactly, write
  bindings included. Their calls need no approval; nothing else is approved
  (``approval_policy="never"`` asks nobody).
- The shell tools are switched off, as are apps, plugins, Codex's code host
  (``code_mode_host``), its agent, image, goal, image-viewing and sleep tools, and
  web search; the person's command rules are not loaded and the sandbox is
  read-only.
- The event sink reaches the tool server through the two environment variables the
  driver sets on Codex; their values never appear on the command line.
- ``LIMIT`` is the one call limit of ``assistant_mode``, in seconds.
- ``TEXT`` is ``assistant-mode.md`` followed by the list of skills. Codex lists
  skills itself as files to open, which it cannot do here, so the text tells it
  to read a skill with ``skill_text`` instead.

**Observed with codex-cli 0.153.4.** Two discovery requests on this launch, on one
catalog model: a forecast request made direct calls to ``skill_text`` and the
weather tool and answered with the forecast; a request to run a command was
declined, with no command, code or file item and no file written. This is a
discovery result, not a claim that every task works on Codex.

- Without a task: ``codex mcp list`` shows the ``pa`` server as configured, with the
  limit; the tool server answers its handshake in under a second with all twelve
  tools; ``developer_instructions`` reaches the model's instructions, followed by
  Codex's own skill listing. A listing of twelve tools seen earlier came from
  ``codex app-server``'s server status, which is the server's catalog and not what a
  model is offered. ``features list`` reports ``unified_exec`` as on whatever is
  passed.
- With ``--ignore-user-config`` a request signs in, uses the chosen model and does
  not have the person's own tool servers.
- With the code host left on, a request's model reported Codex's own ``exec`` and
  ``apply_patch`` tools and none of this project's.
- With the code host off, every run starts with Codex's notice that code mode is
  unavailable and fails closed. On these models tools are otherwise called through
  the code host: without the next setting a forecast request made no tool call, on
  either catalog model, and its one attempt was rejected by the switched-off host.
- ``features.code_mode.direct_only_tool_namespaces`` offers this project's tools to
  the model directly. Three spellings of the server's namespace are passed together
  (``DIRECT_NAMESPACES``); Codex's log names the tools ``mcp__pa`` plus the tool
  name and marks the calls ``direct``. Which spelling it matched was not isolated.

A turn Codex denies or fails is reported as it ended.

Output is one JSON event per stdout line (shapes observed with codex-cli 0.153.4):

- ``thread.started`` carries the session id, saved as ``native["thread_id"]``;
- ``item.completed`` with an ``agent_message`` item is reply text, a whole message at a time;
- ``turn.completed`` ends a successful turn and ``turn.failed`` a failed one.

Everything else is progress and decides nothing: commands and their exit codes,
``error`` lines such as transport reconnects, and the warnings Codex writes to
stderr on every run.
"""
import json

from .. import assistant_mode
from .base import CatalogFailed, CatalogModel, Final, Launch, Native, Text, TurnContext

# Codex's own tools that run commands, and the sources of other tools and skills.
DISABLED_FEATURES = ("shell_tool", "unified_exec", "apps", "plugins", "code_mode_host", "multi_agent",
                     "image_generation", "goals", "view_image", "sleep_tool")
SERVER_START_SECONDS = 60
# Candidate spellings of the project server's tool namespace; which one Codex matches is not documented.
DIRECT_NAMESPACES = (f"mcp__{assistant_mode.SERVER_NAME}", f"mcp__{assistant_mode.SERVER_NAME}__", assistant_mode.SERVER_NAME)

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

    def launch(self, model: str, effort: str, native: dict, context: TurnContext) -> Launch:
        server = f"mcp_servers.{assistant_mode.SERVER_NAME}"
        settings = {
            f"{server}.command": assistant_mode.server_command(context.checkout),
            f"{server}.args": [],
            f"{server}.env_vars": [assistant_mode.SINK_ENV, assistant_mode.TOKEN_ENV],
            f"{server}.enabled_tools": assistant_mode.bindings(),
            f"{server}.tool_timeout_sec": assistant_mode.CALL_LIMIT_SECONDS,
            f"{server}.startup_timeout_sec": SERVER_START_SECONDS,
            f"{server}.default_tools_approval_mode": "approve",
            "approval_policy": "never",
            "web_search": "disabled",
            # The project tools are offered to the model directly, not through the (switched-off) code host.
            "features.code_mode.direct_only_tool_namespaces": list(DIRECT_NAMESPACES),
        }
        overrides = [word for key, value in settings.items() for word in ("-c", f"{key}={json.dumps(value)}")]
        session = ["resume", native["thread_id"]] if native else []
        argv = ["exec", "--json", "--model", model, "-c", f'model_reasoning_effort="{effort}"',
                "--ignore-user-config", "--ignore-rules", *overrides, "-s", "read-only",
                # JSON text is also a TOML string, so the instructions pass through whole.
                "-c", f"developer_instructions={json.dumps(assistant_mode.text_with_skills())}",
                *(word for feature in DISABLED_FEATURES for word in ("--disable", feature)),
                "-C", str(context.checkout), *session, "-"]
        return Launch(argv)

    def argv(self, model: str, effort: str, native: dict) -> list[str]:
        raise NotImplementedError("Codex is started through launch(), which needs the turn's context")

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
