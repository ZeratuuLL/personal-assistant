"""The tool server: the generated task tools, offered to a host over standard input and output.

Audience: a host that registers this project's tools (``bin/pa-tools``), and the repository
app, which starts its runtime with this server and shows the events it forwards.

The server lists exactly the bindings in ``generated/tools.json`` plus one documentation
binding, ``skill_text``, and nothing else. A call to a generated binding is one request to
the dispatcher for the binding's tool::

    host: tools/call  name="slack_write"  arguments={"operation": "send_message", ...}
    here: begin("slack", arguments, sink, call_id)  ->  the dispatcher's result, as JSON text

**Skill text.** ``skill_text`` is read-only. ``generated/skills.json`` contains the
maintained text of the ten skills and explicitly allowlisted documentation references.
``skill_text`` selects only that generated text using declared identifiers; it accepts no
filesystem path or URL and performs no request-time file traversal, arbitrary file read,
process execution or credential access. Unknown fields and identifiers are refused. Its
request is ``{"skill": IDENTIFIER}`` and its result is that entry's text as written. The
index is read once, when the server starts. A host whose runtime cannot open the skill
files itself reads them this way.

**What is refused here, before the dispatcher and before anything starts:**

- a name that is not a listed binding;
- an operation of the tool that the binding does not offer. A read binding never runs a
  write operation, so a host that allows only read bindings allows no write.

Both are the dispatcher's own ``unsupported_operation`` rejection. Everything else about a
request is decided by the dispatcher against the full definition.

**Results.** The text of a result is the dispatcher's result object as one JSON document
(``results.dumps``). A result whose status is not ``ok`` is marked as an error result.

**Events.** While a call runs, each executor event (format in ``events``) is forwarded two
ways, in order, from the thread that waits on the call:

- as a progress notification on the call's request, when the host asked for progress. The
  notification's ``progress`` is the event's sequence number and its ``message`` is the
  readiness sentence, the progress stage or the result status;
- as one line to the sink named in the environment, when one is named.

**The sink.** ``PA_EVENT_SINK`` is ``HOST:PORT`` of a listener on this machine (a loopback
address; anything else is ignored). The server connects once, on the first event, and
writes one line that identifies itself::

    {"sink": 1, "token": VALUE_OF_PA_EVENT_TOKEN or null}

then one line per event, exactly as ``events.dumps`` gives it. Nothing is read back. A
sink that cannot be reached or written is dropped for the rest of the process: a broken
display never changes what a task does.

**Call identifiers.** A host that sends its own identifier for the tool call (Claude Code
sends ``claudecode/toolUseId`` with the request) has it used on the events and in the
private trace; otherwise the dispatcher assigns one. The identifier is never part of a
result.

**When the caller goes away.** A cancelled request, a closed input and a termination signal
all stop the affected calls through ``Dispatched.cancel``, which follows the executor's
stop-and-settle contract: no new action starts, and what was already sent may settle.
"""
import json
import os
import signal
import socket
import sys
import threading
from pathlib import Path

import anyio
import anyio.from_thread
import anyio.to_thread
import mcp.types as types
from mcp.server.lowlevel import Server
from mcp.server.stdio import stdio_server

from . import dispatch as dispatch_module
from . import events, results

SERVER_NAME = "pa"
SINK_ENV = "PA_EVENT_SINK"
TOKEN_ENV = "PA_EVENT_TOKEN"
HOST_CALL_ID_KEYS = ("claudecode/toolUseId",)
TOOLS_FILE = Path(__file__).resolve().parent / "generated" / "tools.json"
SKILLS_FILE = Path(__file__).resolve().parent / "generated" / "skills.json"
# The documentation binding and its one field.
SKILL_TEXT = "skill_text"
SKILL_FIELD = "skill"
_LOOPBACK = ("127.0.0.1", "localhost", "::1")
_CONNECT_SECONDS = 2.0


def load_bindings(path: Path = TOOLS_FILE) -> list[dict]:
    """The generated bindings, as the generator wrote them."""
    return json.loads(Path(path).read_text(encoding="utf-8"))["tools"]


def load_skills(path: Path = SKILLS_FILE) -> list[dict]:
    """The generated skill text index, as the generator wrote it."""
    return json.loads(Path(path).read_text(encoding="utf-8"))["skills"]


def skill_text_tool(skills: dict) -> types.Tool:
    """The documentation binding: one declared identifier in, that entry's text out."""
    listed = "; ".join(f"`{identifier}` ({entry['kind']})" for identifier, entry in skills.items())
    return types.Tool(
        name=SKILL_TEXT,
        description=("Return the maintained instructions of one of this project's skills, or one of their "
                     "listed reference documents, as text. Read a skill's instructions before using its "
                     f"tools. Choose by identifier: {listed}. It takes no path and reads nothing else."),
        inputSchema={"type": "object", "additionalProperties": False, "required": [SKILL_FIELD],
                     "properties": {SKILL_FIELD: {"type": "string", "enum": list(skills),
                                                  "description": "The identifier of the skill or reference."}}},
        annotations=types.ToolAnnotations(readOnlyHint=True))


class Sink:
    """Writes events as lines to the listener named in the environment; silent when none is named."""

    def __init__(self, address: str | None, token: str | None = None):
        self._address = _loopback_address(address)
        self._token = token
        self._socket: socket.socket | None = None
        self._lock = threading.Lock()

    @classmethod
    def from_environment(cls, environ=os.environ) -> "Sink":
        return cls(environ.get(SINK_ENV), environ.get(TOKEN_ENV))

    def __call__(self, event: dict) -> None:
        with self._lock:
            if self._address is None:
                return
            try:
                if self._socket is None:
                    self._socket = socket.create_connection(self._address, timeout=_CONNECT_SECONDS)
                    self._socket.sendall(_line(json.dumps({"sink": 1, "token": self._token})))
                self._socket.sendall(_line(events.dumps(event)))
            except (OSError, ValueError):
                self._drop()

    def close(self) -> None:
        with self._lock:
            self._drop()

    def _drop(self) -> None:
        self._address = None
        if self._socket is not None:
            try:
                self._socket.close()
            except OSError:
                pass
            self._socket = None


def _line(text: str) -> bytes:
    return (text + "\n").encode("utf-8")


def _loopback_address(address) -> tuple[str, int] | None:
    host, _, port = (address or "").rpartition(":")
    host = host.strip("[]")
    if host not in _LOOPBACK or not port.isdigit() or not 0 < int(port) < 65536:
        return None
    return host, int(port)


class ToolServer:
    """The bindings, the calls in progress and the protocol server built from them.

    ``definitions`` and ``catalog`` are passed to the dispatcher and default to the
    repository's own; ``sink`` is given every event and defaults to the environment's.
    """

    def __init__(self, bindings: list[dict] | None = None, *, definitions: dict | None = None, catalog=None,
                 sink=None, skills: list[dict] | None = None):
        self.bindings = {binding["name"]: binding for binding in (load_bindings() if bindings is None else bindings)}
        if SKILL_TEXT in self.bindings:
            raise ValueError(f"a generated binding may not be named {SKILL_TEXT}")
        # Read here, once: a call selects from this text and opens no file.
        self.skills = {entry["id"]: entry for entry in (load_skills() if skills is None else skills)}
        self._definitions = definitions
        self._catalog = catalog
        self._sink = sink if sink is not None else Sink.from_environment()
        self._active: set = set()
        self._guard = threading.Lock()
        self.server = self._build()

    def cancel_all(self) -> None:
        """Stop every call in progress. Safe from any thread and from a signal handler's thread."""
        with self._guard:
            active = list(self._active)
        for call in active:
            call.cancel()

    def tools(self) -> list[types.Tool]:
        return [types.Tool(name=binding["name"], description=binding["description"],
                           inputSchema=binding["input_schema"],
                           annotations=types.ToolAnnotations(readOnlyHint=binding["effect"] == "read"))
                for binding in self.bindings.values()] + [skill_text_tool(self.skills)]

    def skill_text(self, arguments) -> dict | str:
        """The text of the entry a ``skill_text`` request names, or the rejection for the request."""
        if not isinstance(arguments, dict):
            return results.invalid_parameter(SKILL_FIELD)
        for name in arguments:
            if name != SKILL_FIELD:  # an unknown field; named only when its name is an ordinary identifier
                return results.invalid_parameter(name if isinstance(name, str) and name.isidentifier()
                                                 and len(name) <= 40 else None)
        identifier = arguments.get(SKILL_FIELD)
        entry = self.skills.get(identifier) if isinstance(identifier, str) else None
        return entry["text"] if entry is not None else results.invalid_parameter(SKILL_FIELD)

    def refusal(self, name, arguments) -> dict | None:
        """The rejection for a call this server does not forward, or None when it does."""
        binding = self.bindings.get(name) if isinstance(name, str) else None
        if binding is None:
            return results.unsupported_operation()
        definition = self._all_definitions().get(binding["tool"])
        if definition is None or not isinstance(arguments, dict):
            return results.unsupported_operation()
        operation = arguments.get(definition.selector)
        # An operation the tool does not have at all is the dispatcher's to reject, the same way.
        if not isinstance(operation, str) or operation not in binding["operations"]:
            return results.unsupported_operation()
        return None

    def _all_definitions(self) -> dict:
        return self._definitions if self._definitions is not None else dispatch_module._definitions()

    def _build(self) -> Server:
        server = Server(SERVER_NAME)

        @server.list_tools()
        async def list_tools() -> list[types.Tool]:
            return self.tools()

        # The dispatcher validates against the full definition and words its own rejections.
        @server.call_tool(validate_input=False)
        async def call_tool(name: str, arguments: dict) -> types.CallToolResult:
            if name == SKILL_TEXT:
                answer = self.skill_text(arguments)
                if isinstance(answer, dict):
                    return _result(answer)
                return types.CallToolResult(content=[types.TextContent(type="text", text=answer)], isError=False)
            refused = self.refusal(name, arguments)
            if refused is not None:
                return _result(refused)
            context = server.request_context
            forward = self._forwarder(context)
            binding = self.bindings[name]
            call = await anyio.to_thread.run_sync(
                lambda: dispatch_module.begin(binding["tool"], arguments, forward, _host_call_id(context.meta),
                                              definitions=self._definitions, catalog=self._catalog))
            with self._guard:
                self._active.add(call)
            try:
                return _result(await anyio.to_thread.run_sync(call.wait, abandon_on_cancel=True))
            except anyio.get_cancelled_exc_class():
                call.cancel()  # the caller went away: stop and settle
                raise
            finally:
                with self._guard:
                    self._active.discard(call)

        return server

    def _forwarder(self, context):
        """The sink of one call: the host's progress notifications, then the environment's sink."""
        token = context.meta.progressToken if context.meta is not None else None
        session, request_id = context.session, context.request_id

        def forward(event: dict) -> None:
            if token is not None:
                try:
                    anyio.from_thread.run(session.send_progress_notification, token, float(event["sequence"]),
                                          None, _progress_message(event), str(request_id))
                except Exception:  # the host stopped listening; the task goes on
                    pass
            try:
                self._sink(event)
            except Exception:
                pass

        return forward


def _progress_message(event: dict) -> str:
    if event["kind"] == "readiness":
        return event["message"]
    return event["stage"] if event["kind"] == "progress" else event["status"]


def _host_call_id(meta) -> str | None:
    extra = (meta.model_extra or {}) if meta is not None else {}
    for key in HOST_CALL_ID_KEYS:
        if events.is_call_id(extra.get(key)):
            return extra[key]
    return None


def _result(result: dict) -> types.CallToolResult:
    return types.CallToolResult(content=[types.TextContent(type="text", text=results.dumps(result))],
                                isError=result.get("status") != "ok")


async def serve(tool_server: ToolServer) -> None:
    server = tool_server.server
    try:
        async with stdio_server() as (read, write):
            await server.run(read, write, server.create_initialization_options())
    finally:
        tool_server.cancel_all()  # the input closed: the caller is gone


def main() -> int:
    tool_server = ToolServer()

    def stop(*_) -> None:
        tool_server.cancel_all()
        os._exit(0)  # the executor's helpers settle on their own; nothing here is left to flush

    for number in (signal.SIGTERM, signal.SIGINT):
        signal.signal(number, stop)
    anyio.run(serve, tool_server)
    return 0


if __name__ == "__main__":
    sys.exit(main())
