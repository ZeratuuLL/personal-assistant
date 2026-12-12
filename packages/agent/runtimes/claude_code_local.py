"""Ordinary Claude Code CLI delegation with the app's shared MCP task server.

Claude owns provider HTTP, authentication and the model loop. The app supplies
policy and tool configuration and preserves native session IDs and streamed text.
History preparation and process cleanup belong to the shared turn driver.
"""
import copy
import json
import threading
import time
from types import MappingProxyType

from .. import assistant_mode
from ..context import NativeHistoryUnavailable
from .base import (CatalogFailed, CatalogModel, Final, Launch, Native, NativeCLIInput,
                   NativeInputReceipt, NativeObservation, Text, TurnContext)

DENIED_TOOLS = ("mcp__claude_ai_*", "Bash", "Read", "Edit", "Write", "NotebookEdit")
DESCRIPTION_LIMIT = 20_000


# A turn may hold several whole messages, such as a note before a tool call and the
# answer after it. The driver joins text as given, so each message ends its own paragraph.
MESSAGE_END = "\n\n"
# ``error`` on the assistant event that carries Claude Code's notice of a failed request.
FAILURES = {"authentication_failed": "runtime_not_logged_in", "model_not_found": "model_or_effort_rejected"}
# Claude Code's stderr when the session to resume is missing from its own storage.
SESSION_LOST = "No conversation found with session ID:"


def _top_level(event):
    return (event.get("parent_tool_use_id") is None and event.get("agent_id") is None
            and event.get("isSynthetic", False) is False and event.get("isMeta", False) is False)


def _input_receipt(event):
    if event.get("isReplay") is not True or not _top_level(event) or "tool_use_result" in event:
        return None
    message = event.get("message")
    if not isinstance(message, dict) or message.get("role") != "user":
        return None
    content = message.get("content")
    if (isinstance(content, list) and len(content) == 1 and isinstance(content[0], dict)
            and set(content[0]) == {"type", "text"} and content[0]["type"] == "text"):
        content = content[0]["text"]
    if (type(content) is str and type(event.get("uuid")) is str and event["uuid"]
            and type(event.get("session_id")) is str and event["session_id"]):
        return NativeInputReceipt(event["uuid"], event["session_id"], content)
    return None


def _observation(event):
    if not _top_level(event) or event.get("isReplay", False) is not False:
        return None
    assistant = event["type"] == "assistant"
    kind = "assistant" if assistant else "tool_results"
    message = event.get("message")
    content = message.get("content") if isinstance(message, dict) else None
    if (type(event.get("uuid")) is not str or not event["uuid"]
            or type(event.get("session_id")) is not str or not event["session_id"]):
        # Older text-only stdout remains usable for display, never history proof.
        # Dropping an unidentifiable call/result/opaque block could hide an action
        # or required source state from the runner's completeness check.
        if assistant and isinstance(content, list) and all(
                isinstance(block, dict) and set(block) == {"type", "text"}
                and block["type"] == "text" and type(block["text"]) is str for block in content):
            return None
        raise NativeHistoryUnavailable()
    blocks = []
    if (not isinstance(content, list) or not content
            or message.get("role") not in (None, "assistant" if assistant else "user")):
        blocks.append({"type": "unsupported"})
    else:
        for block in content:
            value = {"type": "unsupported"}
            if isinstance(block, dict):
                tag = block.get("type")
                if assistant and tag in ("thinking", "redacted_thinking"):
                    value = {"type": tag}  # Never place private reasoning/signatures in public history.
                elif (assistant and tag == "text" and set(block) == {"type", "text"}
                      and type(block["text"]) is str):
                    value = copy.deepcopy(block)
                elif (assistant and tag == "tool_use"
                      and (set(block) == {"type", "id", "name", "input"}
                           or (set(block) == {"type", "id", "name", "input", "caller"}
                               and block["caller"] == {"type": "direct"}))
                      and type(block["id"]) is str and block["id"]
                      and type(block["name"]) is str and block["name"] and isinstance(block["input"], dict)):
                    # The documented direct caller denotes the same model-issued
                    # call. Other caller variants need their own provenance; do
                    # not treat server-issued calls as ordinary CLI tool calls.
                    value = {key: copy.deepcopy(block[key]) for key in ("type", "id", "name", "input")}
                elif (not assistant and tag == "tool_result"
                      and not set(block) - {"type", "tool_use_id", "content", "is_error"}
                      and type(block.get("tool_use_id")) is str and block["tool_use_id"]
                      and isinstance(block.get("content"), (str, list))
                      and type(block.get("is_error", False)) is bool):
                    value = copy.deepcopy(block)
                    value["is_error"] = block.get("is_error", False)
            blocks.append(value)
    return NativeObservation(event["session_id"], event["uuid"], kind, tuple(blocks))


class _CatalogAttempt:
    def __init__(self):
        self.done = threading.Event()
        self.succeeded = False
        self.owner = threading.get_ident()
        self.source = None


class ClaudeCodeLocal:
    name = "claude-code-local"
    executable = "claude"
    # Every documented value. A selection is checked against the chosen model's own list
    # (``catalog_probe``), because Claude Code would not refuse another value: it warns on
    # stderr, runs the turn at its default effort and reports success.
    efforts = ("low", "medium", "high", "xhigh", "max")

    def launch(self, model: str, effort: str, native: dict, context: TurnContext) -> Launch:
        if context.history or context.native_services is None:
            raise NativeHistoryUnavailable()
        self._expected_model(model, context.checkout)  # validate the selected native catalog entry
        limit_ms = assistant_mode.CALL_LIMIT_SECONDS * 1000
        registered = [f"mcp__{assistant_mode.SERVER_NAME}__{name}" for name in assistant_mode.bindings()]
        session = ["--resume", native["session_id"]] if native else []
        policy = assistant_mode.text_for_turn(getattr(context, "context_update", ""))
        supplied = context.native_input
        stdin = None
        input_flags = []
        if supplied is not None:
            if (not isinstance(supplied, NativeCLIInput) or type(supplied.message_id) is not str
                    or not supplied.message_id or type(supplied.text) is not str
                    or type(supplied.history_instruction) is not str):
                raise NativeHistoryUnavailable()
            if supplied.history_instruction:
                policy += ("\n" if policy.endswith("\n") else "\n\n") + supplied.history_instruction
            stdin = json.dumps({"type": "user", "uuid": supplied.message_id,
                                "message": {"role": "user", "content": supplied.text},
                                "parent_tool_use_id": None, "session_id": native.get("session_id", "")},
                               ensure_ascii=False) + "\n"
            input_flags = ["--input-format", "stream-json", "--replay-user-messages"]
        config = assistant_mode.write_config(
            context.private_dir / f"{context.conversation_id}-{context.turn}.mcp.json",
            {"mcpServers": {assistant_mode.SERVER_NAME: {
                "command": assistant_mode.server_command(context.checkout),
                "args": assistant_mode.server_arguments(),
                "env": {assistant_mode.SINK_ENV: context.sink_address, assistant_mode.TOKEN_ENV: context.sink_token,
                        **context.native_services.invocation_env},
                "timeout": limit_ms}}})
        argv = ["-p", *session, *input_flags, "--model", model, "--effort", effort,
                "--permission-mode", "dontAsk", "--permission-prompts", "none",
                "--setting-sources", "", "--system-prompt", policy,
                "--system-prompt-snapshot", "off",
                "--mcp-config", str(config), "--strict-mcp-config",
                "--tools", "", "--allowedTools", *registered,
                "--disallowedTools", *DENIED_TOOLS,
                "--output-format", "stream-json", "--verbose", "--include-partial-messages"]
        env = {"ENABLE_CLAUDEAI_MCP_SERVERS": "false", "MCP_TOOL_TIMEOUT": str(limit_ms),
               "CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT": str(limit_ms),
               "CLAUDE_CODE_MAX_MCP_DESCRIPTION_LENGTH": str(DESCRIPTION_LIMIT),
               "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC": "1"}
        return Launch(argv, env, (config,), stdin=stdin)

    def __init__(self):
        # Runtime objects are shared; each stdout reader owns its stream state.
        self._reader = threading.local()
        self._catalog_lock = threading.Lock()
        self._catalog_generation = 0
        self._catalog_attempt = None
        self._catalog_binding = None
        self._launch_refresh = None
        self._fallback_catalogs = None

    def catalog_refresh_begin(self):
        with self._catalog_lock:
            self._catalog_binding = None  # invalidate before any fallible preparation
            self._catalog_generation += 1  # fence older completions even if preparation raises
            if self._catalog_attempt is not None:
                self._catalog_attempt.done.set()
            attempt = _CatalogAttempt()
            self._catalog_attempt = attempt
            flight = self._launch_refresh
            if flight is not None and flight.owner == threading.get_ident():
                flight.source = attempt
            return self._catalog_generation

    def catalog_refresh_end(self, generation, models):
        from .. import model_catalog
        binding = None
        try:
            if models is not None:
                if not isinstance(models, tuple):
                    raise ValueError("catalog completion requires the validated tuple")
                # Recheck the whole raw tuple, never the cleaned display representation.
                model_catalog._clean(models)
                values = {}
                for model in models:
                    value = model_catalog._token(model.id, model_catalog.MAX_ID_CHARS)
                    expected = value if model.resolved_id is None else model_catalog._token(
                        model.resolved_id, model_catalog.MAX_ID_CHARS)
                    if value in values and values[value] != expected:
                        raise ValueError("conflicting catalog resolutions")
                    values[value] = expected
                binding = (time.monotonic(), MappingProxyType(values))
        except Exception:
            pass  # a failed completion cannot leave the previous binding usable
        with self._catalog_lock:
            if generation != self._catalog_generation:
                return
            attempt = self._catalog_attempt
            attempt.succeeded = binding is not None
            attempt.done.set()
            self._catalog_binding = binding  # final publication under the same lock

    def _fresh_model(self, model):
        from .. import model_catalog
        binding = self._catalog_binding
        if binding is None or time.monotonic() - binding[0] >= model_catalog.FRESH_SECONDS:
            return None
        try:
            return binding[1][model]
        except KeyError:
            raise NativeHistoryUnavailable() from None

    def _expected_model(self, model, checkout):
        from .. import model_catalog, procs
        # Joining an attempt never grants a second probe budget after it finishes.
        probe_ends_at = time.monotonic() + model_catalog.DEADLINE_SECONDS
        ends_at = probe_ends_at + procs.TERM_WAIT_SECONDS + 4 * model_catalog.REAP_SECONDS
        with self._catalog_lock:
            expected = self._fresh_model(model)
            if expected is not None:
                return expected
            attempt = self._catalog_attempt
            if attempt is not None and not attempt.done.is_set():
                wait = attempt
                leads = False
            elif self._launch_refresh is not None:
                wait = self._launch_refresh
                leads = False
            else:
                wait = self._launch_refresh = _CatalogAttempt()
                leads = True
        if not leads:
            if not wait.done.wait(max(0, ends_at - time.monotonic())):
                raise NativeHistoryUnavailable()
            with self._catalog_lock:
                expected = self._fresh_model(model)
                source = wait.source or wait
                if (not wait.succeeded or expected is None or
                        source is not self._catalog_attempt or not source.succeeded):
                    raise NativeHistoryUnavailable()
                return expected
        try:
            with self._catalog_lock:
                # An independent catalog driver may have begun after we claimed the launch flight.
                attempt = self._catalog_attempt
                pending = attempt if attempt is not None and not attempt.done.is_set() else None
                if self._fallback_catalogs is None:
                    self._fallback_catalogs = model_catalog.Catalogs(
                        lambda name: self if name == self.name else None, str(checkout))
                catalogs = self._fallback_catalogs
            if pending is not None:
                if not pending.done.wait(max(0, ends_at - time.monotonic())):
                    raise NativeHistoryUnavailable()
                source = pending
                ok = pending.succeeded
            else:
                answer = catalogs.get(self.name, refresh=True, _ends_at=probe_ends_at)
                source = wait.source
                ok = answer is not None and answer["status"] == "ok"
            with self._catalog_lock:
                expected = self._fresh_model(model)
                if (not ok or expected is None or source is None or
                        source is not self._catalog_attempt or not source.succeeded):
                    raise NativeHistoryUnavailable()
                wait.source = source
                wait.succeeded = True
                return expected
        finally:
            with self._catalog_lock:
                wait.done.set()
                self._launch_refresh = None

    def parse(self, line: str) -> list[Text | Native | NativeInputReceipt | NativeObservation | Final]:
        event = json.loads(line)
        kind = event.get("type")
        if kind == "system" and event.get("subtype") == "init":
            self._reader.message = None
            self._reader.text_blocks = set()
            self._reader.streamed = set()
            return [Native({"session_id": event["session_id"]})]
        if kind == "user":
            receipt = _input_receipt(event)
            if receipt is not None:
                return [receipt]
            observation = _observation(event)
            return [observation] if observation is not None else []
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
            elif item_type == "content_block_delta" and item.get("delta", {}).get("type") == "text_delta":
                return [Text(item["delta"]["text"])]
            elif item_type == "content_block_stop" and item["index"] in self._reader.text_blocks:
                self._reader.text_blocks.remove(item["index"])
                return [Text(MESSAGE_END)]
            return []
        if kind == "assistant":
            if not _top_level(event) or event.get("isReplay", False) is not False:
                return []
            message = event.get("message")
            message = message if isinstance(message, dict) else {}
            content = message.get("content")
            content = content if isinstance(content, list) else []
            streamed = getattr(self._reader, "streamed", set())
            said = [] if message.get("id") in streamed else [
                Text(block["text"] + MESSAGE_END) for block in content
                if isinstance(block, dict) and block.get("type") == "text" and type(block.get("text")) is str]
            streamed.discard(message.get("id"))
            failure = FAILURES.get(event.get("error"))
            observation = _observation(event)
            output = [*([observation] if observation is not None else []), *said]
            return [*output, Final(False, failure)] if failure else output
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
