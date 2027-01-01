"""The installed Codex CLI, described for the shared turn driver.

This module says how to start Codex in personal-assistant mode (``assistant_mode``),
what its output lines mean and how a failure is named.

Launch (the driver prepends the resolved ``codex``; the prompt arrives on stdin)::

    exec --json --model M -c model_reasoning_effort="E" --ignore-user-config
         -c model_reasoning_summary="auto"
         -c mcp_servers.pa.command="CHECKOUT/bin/pa-tools" -c mcp_servers.pa.args=[]
         -c mcp_servers.pa.env_vars=["PA_EVENT_SINK","PA_EVENT_TOKEN"]   (and "PA_AGENT_HOME" when it is set)
         -c mcp_servers.pa.enabled_tools=[...] -c mcp_servers.pa.tool_timeout_sec=LIMIT
         -c mcp_servers.pa.startup_timeout_sec=60
         -c mcp_servers.pa.tool_input_schema_max_bytes=20000
         -c mcp_servers.pa.default_tools_approval_mode="approve"
         -c approval_policy="never" -c web_search="disabled" -c include_environment_context=false -s read-only
         -c features.code_mode.direct_only_tool_namespaces=["mcp__pa","mcp__pa__","pa"]
         -c developer_instructions=TEXT --ignore-rules
         --disable shell_tool --disable unified_exec --disable apps --disable plugins
         --disable code_mode_host --disable multi_agent --disable image_generation
         --disable goals --disable view_image --disable sleep_tool
         -C CHECKOUT -

A later turn inserts ``resume THREAD`` before the final ``-`` and never starts a
fresh session. Each picture of the message adds ``--image=FILE`` before that; the form
``-i FILE`` would take ``resume`` as another file and start a new thread. Pictures without
text end with an empty argument instead of ``-``, because Codex refuses an empty stdin.
Codex splits the value of ``--image`` on commas and goes on without a file it cannot read,
telling only the model, so ``launch`` raises for such a picture and the turn fails.
Everything is a per-invocation override: the person's Codex
configuration is neither changed nor loaded (``--ignore-user-config``), so this
project's is the only tool server, with an exact tool list. Codex's shell tools,
code host, apps, plugins and other native tools are switched off; with the code
host off, ``direct_only_tool_namespaces`` is what offers the project tools to the
model (three spellings are passed; which one Codex matches was not isolated).
``TEXT`` is ``assistant-mode.md`` and the skill catalog. The app MCP server exposes
every public task definition from startup; enabled_tools contains every callable
binding. Skills provide usage guidance, not execution permission. Codex strips every field
description from a tool schema over ``tool_input_schema_max_bytes`` (5,000 by default, seen
with codex-cli 0.175.0), so that limit is raised above all of ours. Observed with the older
codex-cli 0.153.4 on one model: a forecast called the skill loader and weather directly, and
a request to run a command was declined with nothing run or written. A turn Codex
denies or fails is reported as it ended.

Output is one JSON event per stdout line (shapes observed with codex-cli 0.153.4):

- ``thread.started`` carries the session id, saved as ``native["thread_id"]``;
- ``item.completed`` with an ``agent_message`` item is reply text, a whole message at a time;
- ``item.started`` and ``item.completed`` with an ``mcp_tool_call`` item of our server are a task call
  and its result (seen with codex-cli 0.175.0);
- ``turn.completed`` ends a successful turn and ``turn.failed`` a failed one.

Everything else is progress and decides nothing: commands and their exit codes,
``error`` lines such as transport reconnects, and the warnings Codex writes to
stderr on every run.
"""
import json
import os

from .. import assistant_mode
from .base import (CatalogFailed, CatalogModel, Final, Launch, Native, Text, Thinking, ToolCall, ToolResult, TurnContext,
                   printed_load, printed_result, usable)

# Codex's own tools that run commands, and the sources of other tools and skills.
DISABLED_FEATURES = ("shell_tool", "unified_exec", "apps", "plugins", "code_mode_host", "multi_agent",
                     "image_generation", "goals", "view_image", "sleep_tool")
SERVER_START_SECONDS = 60
SCHEMA_MAX_BYTES = 20_000  # the largest tool schema that keeps its field descriptions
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
        from ...domain_api.browser_installation import checked
        installation = checked(getattr(context, "browser_installation", None))
        policy = assistant_mode.text_for_turn(getattr(context, "context_update", ""))
        server = f"mcp_servers.{assistant_mode.SERVER_NAME}"
        settings = {
            f"{server}.command": assistant_mode.server_command(context.checkout),
            f"{server}.args": installation.startup_args() if installation else [],
            f"{server}.env_vars": [assistant_mode.SINK_ENV, assistant_mode.TOKEN_ENV, *assistant_mode.tool_storage()],
            f"{server}.enabled_tools": assistant_mode.bindings(),
            f"{server}.tool_timeout_sec": assistant_mode.CALL_LIMIT_SECONDS,
            f"{server}.startup_timeout_sec": SERVER_START_SECONDS,
            f"{server}.tool_input_schema_max_bytes": SCHEMA_MAX_BYTES,
            f"{server}.default_tools_approval_mode": "approve",
            "approval_policy": "never",
            "web_search": "disabled",
            # Codex would name this Mac's time zone as if it were the zone of the person's device.
            "include_environment_context": False,
            # Short headings of the model's thinking. Codex keeps the value a thread was started with.
            "model_reasoning_summary": "auto",
            # The project tools are offered to the model directly, not through the (switched-off) code host.
            "features.code_mode.direct_only_tool_namespaces": list(DIRECT_NAMESPACES),
        }
        overrides = [word for key, value in settings.items() for word in ("-c", f"{key}={json.dumps(value)}")]
        for picture in context.pictures:
            if "," in picture["path"] or not os.access(picture["path"], os.R_OK):
                raise ValueError("Codex cannot take this picture file")
        images = [f"--image={picture['path']}" for picture in context.pictures]
        session = ["resume", native["thread_id"]] if native else []
        prompt = "" if context.pictures and not context.text else "-"
        argv = ["exec", "--json", "--model", model, "-c", f'model_reasoning_effort="{effort}"',
                "--ignore-user-config", "--ignore-rules", *overrides, "-s", "read-only",
                # JSON text is also a TOML string, so the instructions pass through whole.
                "-c", f"developer_instructions={json.dumps(policy)}",
                *(word for feature in DISABLED_FEATURES for word in ("--disable", feature)),
                "-C", str(context.checkout), *images, *session, prompt]
        return Launch(argv)

    def parse(self, line: str) -> list[Text | Thinking | Native | Final | ToolCall | ToolResult]:
        event = json.loads(line)
        kind = event.get("type")
        if kind == "thread.started":
            return [Native({"thread_id": event["thread_id"]})]
        item = event.get("item") if isinstance(event.get("item"), dict) else {}
        if kind == "item.completed" and item.get("type") == "agent_message":
            return [Text(item["text"] + MESSAGE_END)]
        if kind == "item.completed" and item.get("type") == "reasoning":
            return [Thinking("\n\n"), Thinking(item["text"])] if isinstance(item.get("text"), str) else []
        if kind in ("item.started", "item.completed"):
            if (item.get("type") != "mcp_tool_call" or item.get("server") != assistant_mode.SERVER_NAME
                    or not usable(item.get("id")) or not usable(item.get("tool"))):
                return []
            if kind == "item.started":
                arguments = item.get("arguments")
                return [ToolCall(item["id"], item["tool"], arguments if isinstance(arguments, dict) else {})]
            content = item["result"].get("content") if isinstance(item.get("result"), dict) else None
            return [ToolResult(item["id"], *(printed_load(content, item.get("status") != "completed")
                                             if item["tool"] == assistant_mode.SKILL_TEXT else printed_result(content)))]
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
