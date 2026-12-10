"""Claude Code native loop with an authoritative, receipt-gated model bridge.

The native client keeps its own session and authentication. The app reconstructs
model history from acknowledged captures and releases registered calls only after
the complete response is durably captured. Partial reply text keeps the existing
paragraph separators while the private journal retains the provider text.
"""
import json
import os
import threading
import time
from types import MappingProxyType

from .. import assistant_mode
from ..context import NativeHistoryUnavailable
from .native_auth_proxy import NativeAuthProxy
from .native_confinement import command_prefix
from .base import CatalogFailed, CatalogModel, Final, Launch, Native, Text, TurnContext

DENIED_TOOLS = ("mcp__claude_ai_*", "Bash", "Read", "Edit", "Write", "NotebookEdit")
DESCRIPTION_LIMIT = 20_000


# A turn may hold several whole messages, such as a note before a tool call and the
# answer after it. The driver joins text as given, so each message ends its own paragraph.
MESSAGE_END = "\n\n"
# ``error`` on the assistant event that carries Claude Code's notice of a failed request.
FAILURES = {"authentication_failed": "runtime_not_logged_in", "model_not_found": "model_or_effort_rejected"}
# Claude Code's stderr when the session to resume is missing from its own storage.
SESSION_LOST = "No conversation found with session ID:"


class _CatalogAttempt:
    def __init__(self):
        self.done = threading.Event()
        self.succeeded = False
        self.owner = threading.get_ident()
        self.source = None


class ClaudeCodeLocal:
    name = "claude-code-local"
    executable = "claude"
    provider = "anthropic"
    history_wire_format = "anthropic-native-v1"
    # Every documented value. A selection is checked against the chosen model's own list
    # (``catalog_probe``), because Claude Code would not refuse another value: it warns on
    # stderr, runs the turn at its default effort and reports success.
    efforts = ("low", "medium", "high", "xhigh", "max")

    def launch(self, model: str, effort: str, native: dict, context: TurnContext) -> Launch:
        if context.native_services is None:
            raise NativeHistoryUnavailable()
        # Catalog metadata works in the app+agent-only layout. Domain tools
        # are required only when an actual assistant turn constructs its bridge.
        from .native_gateway import NativeGateway

        expected_model = self._expected_model(model, context.checkout)
        prefix = command_prefix()
        gateway = NativeGateway(context, expected_model=expected_model, upstream=os.environ.get("ANTHROPIC_BASE_URL", "https://api.anthropic.com"),
                                policy=assistant_mode.text_with_skills(), context_update=assistant_mode.context_update())
        proxy = None
        try:
            proxy = NativeAuthProxy(model_origin=gateway.endpoint.geturl())
            limit_ms = assistant_mode.CALL_LIMIT_SECONDS * 1000
            config = assistant_mode.write_config(
                context.private_dir / f"{context.conversation_id}-{context.turn}.mcp.json",
                {"mcpServers": {assistant_mode.SERVER_NAME: {
                    "command": assistant_mode.server_command(context.checkout),
                    "args": assistant_mode.server_arguments(),
                    "env": {assistant_mode.SINK_ENV: context.sink_address, assistant_mode.TOKEN_ENV: context.sink_token,
                            **context.native_services.invocation_env},
                    "timeout": limit_ms}}})
            registered = [gateway.names.wire(name) for name in sorted(gateway.names.names)]
            session = ["--resume", native["session_id"]] if native else []
            argv = ["-p", *session, "--model", model, "--effort", effort,
                    "--permission-mode", "dontAsk", "--permission-prompts", "none",
                    "--setting-sources", "", "--plugin-dir", str(gateway.plugin),
                    "--mcp-config", str(config), "--strict-mcp-config",
                    "--tools", ",".join(registered), "--allowedTools", *registered,
                    "--disallowedTools", *DENIED_TOOLS,
                    "--output-format", "stream-json", "--verbose", "--include-partial-messages"]
            env = {"ENABLE_CLAUDEAI_MCP_SERVERS": "false", "MCP_TOOL_TIMEOUT": str(limit_ms),
                   "CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT": str(limit_ms),
                   "CLAUDE_CODE_MAX_MCP_DESCRIPTION_LENGTH": str(DESCRIPTION_LIMIT),
                   "ANTHROPIC_BASE_URL": gateway.address,
                   "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC": "1",
                   **proxy.environment(gateway.address)}
            def close():
                try:
                    gateway.close()
                finally:
                    proxy.close()
            return Launch(argv, env, (config,), command_prefix=prefix, close=close)
        except BaseException:
            try:
                gateway.close()
            finally:
                if proxy is not None:
                    proxy.close()
            raise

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

    def parse(self, line: str) -> list[Text | Native | Final]:
        event = json.loads(line)
        kind = event.get("type")
        if kind == "system" and event.get("subtype") == "init":
            self._reader.message = None
            self._reader.text_blocks = set()
            self._reader.streamed = set()
            return [Native({"session_id": event["session_id"]})]
        if kind == "stream_event":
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
            message = event["message"]
            streamed = getattr(self._reader, "streamed", set())
            said = [] if message.get("id") in streamed else [
                Text(block["text"] + MESSAGE_END) for block in message["content"] if block["type"] == "text"]
            streamed.discard(message.get("id"))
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
