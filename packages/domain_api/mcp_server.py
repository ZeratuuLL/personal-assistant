"""The tool server: the task tools, offered to a host over standard input and output.

It lists the bindings built from the definitions (``generate.tools_document``) plus
``skill_text``, and nothing else. A call to a binding is one request to the dispatcher for
the binding's tool; its result is the dispatcher's result as one JSON document, marked as an
error unless its status is ``ok``. Refused here, before anything starts, with the
dispatcher's own ``unsupported_operation``: a name that is not listed, and an operation the
binding does not offer, so a host that allows only read bindings allows no write.

``skill_text`` is read-only: ``{"skill": IDENTIFIER}`` returns the maintained text of one of
the declared skills (``generate.skill_text``). It takes no path or URL; an unknown
identifier or any other field is refused.

While a call runs, each executor event (``events``) is forwarded as a progress notification
on the call, when the host asked for progress, and as one line to the sink named in the
environment: ``PA_EVENT_SINK`` is ``HOST:PORT`` on this machine, and the first line written
there is ``{"sink": 1, "token": PA_EVENT_TOKEN}``. A sink that fails is dropped; a broken
display never changes what a task does. A host's own call identifier (Claude Code sends
``claudecode/toolUseId``) is used on the events and in the private trace.

A cancelled request, a closed input and a termination signal stop the affected calls
through ``Dispatched.cancel``.
"""
import json
import os
import signal
import socket
import sys
import threading
import time

import anyio
import anyio.from_thread
import anyio.to_thread
import mcp.types as types
from mcp.server.lowlevel import Server
from mcp.server.stdio import stdio_server

from . import dispatch as dispatch_module
from . import events, execute, generate, results

SERVER_NAME = "pa"
SINK_ENV, TOKEN_ENV = "PA_EVENT_SINK", "PA_EVENT_TOKEN"
HOST_CALL_ID = "claudecode/toolUseId"
SKILL_TEXT, SKILL_FIELD = "skill_text", "skill"
# How long a stopping server stays for its commands to end: past the executor's last escalation step.
STOP_SECONDS = execute.KILL_AFTER_SECONDS + 5


class Sink:
    """Writes events as lines to the loopback listener named by ``address``; silent without one."""

    def __init__(self, address: str | None, token: str | None = None):
        host, _, port = (address or "").rpartition(":")
        self._address = (host, int(port)) if host in ("127.0.0.1", "localhost") and port.isdigit() else None
        self._token, self._socket, self._lock = token, None, threading.Lock()

    def __call__(self, event: dict) -> None:
        with self._lock:
            if self._address is None:
                return
            try:
                if self._socket is None:
                    self._socket = socket.create_connection(self._address, timeout=2.0)
                    self._socket.sendall((json.dumps({"sink": 1, "token": self._token}) + "\n").encode("utf-8"))
                self._socket.sendall((events.dumps(event) + "\n").encode("utf-8"))
            except OSError:
                self._address = None


class ToolServer:
    """The bindings, the calls in progress and the protocol server built from them.

    ``definitions`` and ``root`` are passed to the dispatcher and default to the repository's
    own; ``sink`` is given every event and defaults to the environment's.
    """

    def __init__(self, *, definitions: dict | None = None, root=None, sink=None):
        self._definitions = definitions if definitions is not None else dispatch_module._definitions()
        self._root = root
        self.bindings = {binding["name"]: binding for binding in generate.tools_document(self._definitions)["tools"]}
        self._sink = sink if sink is not None else Sink(os.environ.get(SINK_ENV), os.environ.get(TOKEN_ENV))
        self._active: dict = {}     # each call in progress -> an event set when its command has ended
        self._stopping = False
        self.server = self._build()

    def cancel_all(self, wait: float = 0.0) -> None:
        """Stop every call in progress and stay, at most ``wait`` seconds, until their commands have ended.

        Stopping a command interrupts it at once and terminates, then kills, its process group
        later from this process. A server that is itself stopping passes ``STOP_SECONDS`` so it
        is still here to do that.
        """
        self._stopping = wait > 0
        active = list(self._active.items())
        for call, _ in active:
            call.cancel()
        deadline = time.monotonic() + wait
        for _, ended in active:
            ended.wait(max(0.0, deadline - time.monotonic()))

    def tools(self) -> list[types.Tool]:
        listed = [types.Tool(name=binding["name"], description=binding["description"],
                             inputSchema=binding["input_schema"],
                             annotations=types.ToolAnnotations(readOnlyHint=binding["effect"] == "read"))
                  for binding in self.bindings.values()]
        skills = types.Tool(
            name=SKILL_TEXT, annotations=types.ToolAnnotations(readOnlyHint=True),
            description="Return the maintained instructions of one of this project's skills as text. Read a "
                        "skill's instructions before using its tools. It takes no path and reads nothing else.",
            inputSchema={"type": "object", "additionalProperties": False, "required": [SKILL_FIELD],
                         "properties": {SKILL_FIELD: {"type": "string", "enum": list(generate.SKILLS)}}})
        return [*listed, skills]

    def skill_text(self, arguments) -> dict | str:
        """The text of the skill a request names, or the rejection for the request."""
        extra = [name for name in arguments if name != SKILL_FIELD] if isinstance(arguments, dict) else [None]
        if extra:
            return results.invalid_parameter(extra[0] if str(extra[0]).isidentifier() else None)
        try:
            return generate.skill_text(arguments.get(SKILL_FIELD))
        except generate.UnknownSkill:
            return results.invalid_parameter(SKILL_FIELD)

    def refusal(self, name, arguments) -> dict | None:
        """The rejection for a call this server does not forward, or None when it does."""
        binding = self.bindings.get(name) if isinstance(name, str) else None
        if binding is None or not isinstance(arguments, dict):
            return results.unsupported_operation()
        operation = arguments.get(self._definitions[binding["tool"]].selector)
        if not isinstance(operation, str) or operation not in binding["operations"]:
            return results.unsupported_operation()
        return None

    def _build(self) -> Server:
        server = Server(SERVER_NAME)
        server.list_tools()(self._list)
        # The dispatcher validates against the full definition and words its own rejections.
        server.call_tool(validate_input=False)(self._call)
        return server

    async def _list(self) -> list[types.Tool]:
        return self.tools()

    async def _call(self, name: str, arguments: dict) -> types.CallToolResult:
        if name == SKILL_TEXT:
            answer = self.skill_text(arguments)
            if isinstance(answer, str):
                return types.CallToolResult(content=[types.TextContent(type="text", text=answer)], isError=False)
            return _result(answer)
        refused = self.refusal(name, arguments)
        if refused is not None:
            return _result(refused)
        context = self.server.request_context
        meta = context.meta
        token = meta.progressToken if meta is not None else None
        host_id = (meta.model_extra or {}).get(HOST_CALL_ID) if meta is not None else None

        def forward(event: dict) -> None:  # called from the thread that waits on the call
            if token is not None and not self._stopping:  # a stopping server no longer runs its event loop
                message = event.get("message") or event.get("stage") or event.get("status")
                try:
                    anyio.from_thread.run(context.session.send_progress_notification, token,
                                          float(event["sequence"]), None, message, str(context.request_id))
                except Exception:  # the host stopped listening; the task goes on
                    pass
            self._sink(event)

        call = await anyio.to_thread.run_sync(lambda: dispatch_module.begin(
            self.bindings[name]["tool"], arguments, forward, host_id, definitions=self._definitions, root=self._root))
        ended = self._active[call] = threading.Event()

        def wait() -> dict:
            try:
                return call.wait()
            finally:
                self._active.pop(call, None)
                ended.set()

        try:
            return _result(await anyio.to_thread.run_sync(wait, abandon_on_cancel=True))
        except anyio.get_cancelled_exc_class():
            call.cancel()  # the caller went away
            raise


def _result(result: dict) -> types.CallToolResult:
    return types.CallToolResult(content=[types.TextContent(type="text", text=results.dumps(result))],
                                isError=result.get("status") != "ok")


async def serve(tool_server: ToolServer) -> None:
    try:
        async with stdio_server() as (read, write):
            await tool_server.server.run(read, write, tool_server.server.create_initialization_options())
    finally:
        tool_server.cancel_all(STOP_SECONDS)  # the input closed: the caller is gone


def main() -> int:
    tool_server = ToolServer()

    def stop(*_) -> None:
        tool_server.cancel_all(STOP_SECONDS)
        os._exit(0)

    for number in (signal.SIGTERM, signal.SIGINT):
        signal.signal(number, stop)
    anyio.run(serve, tool_server)
    return 0


if __name__ == "__main__":
    sys.exit(main())
