"""Native stdio connector to the private invocation registry.

Standalone discovery lists every maintained task binding and the skill loader.
App-delegated discovery exposes the same complete inventory.
Functional calls use the same registry as the API loop. App readiness uses the private sink;
no intermediate progress is sent to the host/model protocol.
"""
import json
import os
import signal
import socket
import sys
import threading
import time

import anyio
import anyio.to_thread
import mcp.types as types
from mcp.server.lowlevel import Server
from mcp.server.stdio import stdio_server

from . import events, execute, generate, invoke, results

SERVER_NAME = "pa"
SINK_ENV, TOKEN_ENV = "PA_EVENT_SINK", "PA_EVENT_TOKEN"
HOST_CALL_ID = "claudecode/toolUseId"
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
        self.registry = invoke.Registry(definitions=definitions, root=root)
        self._sink = sink if sink is not None else Sink(os.environ.get(SINK_ENV), os.environ.get(TOKEN_ENV))
        self._active: dict = {}     # each call in progress -> an event set when its command has ended
        self.server = self._build()

    def cancel_all(self, wait: float = 0.0) -> None:
        """Stop every call in progress and stay, at most ``wait`` seconds, until their commands have ended.

        Stopping a command interrupts it at once and terminates, then kills, its process group
        later from this process. A server that is itself stopping passes ``STOP_SECONDS`` so it
        is still here to do that.
        """
        active = list(self._active.items())
        for call, _ in active:
            call.cancel()
        deadline = time.monotonic() + wait
        for _, ended in active:
            ended.wait(max(0.0, deadline - time.monotonic()))

    def tools(self) -> list[types.Tool]:
        definitions = [*generate.tools_document(self.registry.definitions)["tools"], invoke.loader_definition()]
        return [types.Tool(name=entry["name"], description=entry["description"],
                           inputSchema=entry["input_schema"],
                           annotations=types.ToolAnnotations(readOnlyHint=entry.get("effect", "read") == "read"))
                for entry in definitions]

    def _build(self) -> Server:
        server = Server(SERVER_NAME)
        server.list_tools()(self._list)
        # The dispatcher validates against the full definition and words its own rejections.
        server.call_tool(validate_input=False)(self._call)
        return server

    async def _list(self) -> list[types.Tool]:
        return self.tools()

    async def _call(self, name: str, arguments: dict) -> types.CallToolResult:
        meta = self.server.request_context.meta
        extra = (meta.model_extra or {}) if meta is not None else {}
        host_id = extra.get(HOST_CALL_ID)
        call = await anyio.to_thread.run_sync(lambda: self.registry.begin(name, arguments, self._sink, host_id))
        ended = self._active[call] = threading.Event()

        def wait() -> dict:
            try:
                return call.wait()
            finally:
                self._active.pop(call, None)
                ended.set()

        try:
            result = await anyio.to_thread.run_sync(wait, abandon_on_cancel=True)
            return _result(result)
        except anyio.get_cancelled_exc_class():
            call.cancel()
            raise


def _result(result: dict | str) -> types.CallToolResult:
    if isinstance(result, str):
        return types.CallToolResult(content=[types.TextContent(type="text", text=result)], isError=False)
    return types.CallToolResult(content=[types.TextContent(type="text", text=results.dumps(result))],
                                isError=result.get("status") != "ok")


async def serve(tool_server: ToolServer) -> None:
    try:
        async with stdio_server() as (read, write):
            options = tool_server.server.create_initialization_options()
            await tool_server.server.run(read, write, options)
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
