"""Ordinary Claude Code CLI delegation with the app's shared MCP task server.

Claude owns provider HTTP, authentication and the model loop. The app supplies
policy and the full public task-tool inventory from startup, and preserves native
session IDs and streamed text. A message with pictures is sent as one stream-json input line, because
plain text input cannot carry them; a message without pictures is sent as plain text.
History preparation and process cleanup belong to the shared turn driver.
"""
import base64
import json
import threading
from pathlib import Path

from .. import assistant_mode
from .base import (CatalogFailed, CatalogModel, Final, Launch, Native, Text, Thinking, ToolCall, ToolResult,
                   TurnContext, printed_load, printed_result, usable)

DENIED_TOOLS = ("mcp__claude_ai_*", "Bash", "Read", "Edit", "Write", "NotebookEdit")
DESCRIPTION_LIMIT = 20_000


# A turn may hold several whole messages, such as a note before a tool call and the
# answer after it. The driver joins text as given, so each message ends its own paragraph.
MESSAGE_END = "\n\n"
TOOL_PREFIX = f"mcp__{assistant_mode.SERVER_NAME}__"
# ``error`` on the assistant event that carries Claude Code's notice of a failed request.
FAILURES = {"authentication_failed": "runtime_not_logged_in", "model_not_found": "model_or_effort_rejected"}
# Claude Code's stderr when the session to resume is missing from its own storage.
SESSION_LOST = "No conversation found with session ID:"


def _top_level(event):
    return (event.get("parent_tool_use_id") is None and event.get("agent_id") is None
            and event.get("isSynthetic", False) is False and event.get("isMeta", False) is False)


class ClaudeCodeLocal:
    name = "claude-code-local"
    executable = "claude"
    # Every documented value. A selection is checked against the chosen model's own list
    # (``catalog_probe``), because Claude Code would not refuse another value: it warns on
    # stderr, runs the turn at its default effort and reports success.
    efforts = ("low", "medium", "high", "xhigh", "max")

    def launch(self, model: str, effort: str, native: dict, context: TurnContext) -> Launch:
        from ...domain_api.browser_installation import checked
        installation = checked(getattr(context, "browser_installation", None))
        limit_ms = assistant_mode.CALL_LIMIT_SECONDS * 1000
        registered = [f"mcp__{assistant_mode.SERVER_NAME}__{name}" for name in assistant_mode.bindings()]
        session = ["--resume", native["session_id"]] if native else []
        policy = assistant_mode.text_for_turn(getattr(context, "context_update", ""))
        config = assistant_mode.write_config(
            context.private_dir / f"{context.conversation_id}-{context.turn}.mcp.json",
            {"mcpServers": {assistant_mode.SERVER_NAME: {
                "command": assistant_mode.server_command(context.checkout),
                "args": installation.startup_args() if installation else [],
                "env": {assistant_mode.SINK_ENV: context.sink_address, assistant_mode.TOKEN_ENV: context.sink_token,
                        **assistant_mode.tool_storage()},
                "timeout": limit_ms}}})
        argv = ["-p", *session, "--model", model, "--effort", effort,
                "--permission-mode", "dontAsk", "--permission-prompts", "none",
                "--setting-sources", "", "--settings", json.dumps({"showThinkingSummaries": True}),
                "--system-prompt", policy,
                "--system-prompt-snapshot", "off",
                "--mcp-config", str(config), "--strict-mcp-config",
                "--tools", "", "--allowedTools", *registered,
                "--disallowedTools", *DENIED_TOOLS,
                "--output-format", "stream-json", "--verbose", "--include-partial-messages"]
        env = {"ENABLE_CLAUDEAI_MCP_SERVERS": "false", "MCP_TOOL_TIMEOUT": str(limit_ms),
               "CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT": str(limit_ms),
               "CLAUDE_CODE_MAX_MCP_DESCRIPTION_LENGTH": str(DESCRIPTION_LIMIT),
               "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC": "1"}
        if not context.pictures:
            return Launch(argv, env, (config,))
        content = [{"type": "image", "source": {
            "type": "base64", "media_type": picture["media_type"],
            "data": base64.b64encode(Path(picture["path"]).read_bytes()).decode("ascii")}}
            for picture in context.pictures]
        if context.text:
            content.append({"type": "text", "text": context.text})
        message = {"type": "user", "message": {"role": "user", "content": content}}
        return Launch([*argv, "--input-format", "stream-json"], env, (config,), json.dumps(message) + "\n")

    def __init__(self):
        # Runtime objects are shared; each stdout reader owns its stream state.
        self._reader = threading.local()

    def parse(self, line: str) -> list[Text | Thinking | Native | Final | ToolCall | ToolResult]:
        event = json.loads(line)
        kind = event.get("type")
        if kind == "system" and event.get("subtype") == "init":
            self._reader.message = None
            self._reader.text_blocks = set()
            self._reader.streamed = set()
            self._reader.loads = set()
            return [Native({"session_id": event["session_id"]})]
        if kind == "stream_event":
            if not _top_level(event):
                return []
            item = event.get("event", {})
            item_type = item.get("type")
            if item_type == "message_start":
                self._reader.message = item["message"]["id"]
                self._reader.text_blocks = set()
            elif item_type == "content_block_start" and item.get("content_block", {}).get("type") == "text":
                self._reader.text_blocks.add(item["index"])
                self._reader.streamed.add(self._reader.message)
                text = item["content_block"].get("text", "")
                return [Text(text)] if text else []
            elif item_type == "content_block_start" and item.get("content_block", {}).get("type") == "thinking":
                return [Thinking("\n\n")]
            elif item_type == "content_block_delta" and item.get("delta", {}).get("type") == "thinking_delta":
                piece = item["delta"].get("thinking")
                return [Thinking(piece)] if isinstance(piece, str) and piece else []
            elif item_type == "content_block_delta" and item.get("delta", {}).get("type") == "text_delta":
                return [Text(item["delta"]["text"])]
            elif item_type == "content_block_stop" and item.get("index") in self._reader.text_blocks:
                self._reader.text_blocks.remove(item["index"])
                return [Text(MESSAGE_END)]
            return []
        if kind in ("assistant", "user"):
            if not _top_level(event) or event.get("isReplay", False) is not False:
                return []
            message = event.get("message")
            message = message if isinstance(message, dict) else {}
            content = message.get("content")
            blocks = [block for block in content if isinstance(block, dict)] if isinstance(content, list) else []
            loads = self._reader.__dict__.setdefault("loads", set())   # the skill loads of this process
            if kind == "user":
                return [ToolResult(block["tool_use_id"], *(
                            printed_load(block.get("content"), bool(block.get("is_error")))
                            if block["tool_use_id"] in loads else printed_result(block.get("content"))))
                        for block in blocks if block.get("type") == "tool_result" and usable(block.get("tool_use_id"))]
            streamed = getattr(self._reader, "streamed", set())
            message_id = message.get("id") if isinstance(message.get("id"), str) else None
            items = []
            for block in blocks:
                text, name = block.get("text"), block.get("name")
                if block.get("type") == "text" and type(text) is str and message_id not in streamed:
                    items.append(Text(text + MESSAGE_END))
                elif (block.get("type") == "tool_use" and usable(block.get("id")) and usable(name)
                      and name.startswith(TOOL_PREFIX)):
                    if name == TOOL_PREFIX + assistant_mode.SKILL_TEXT:
                        loads.add(block["id"])
                    arguments = block.get("input")
                    items.append(ToolCall(block["id"], name.removeprefix(TOOL_PREFIX),
                                          arguments if isinstance(arguments, dict) else {}))
            streamed.discard(message_id)
            failure = FAILURES.get(event.get("error"))
            return [*items, Final(False, failure)] if failure else items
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
