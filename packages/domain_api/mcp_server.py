"""Native stdio connector to the private invocation registry.

Standalone discovery lists every maintained task tool, the skill loader and ``location``.
App-delegated discovery exposes the same complete inventory.
Functional calls use the same registry as the API loop. App readiness uses the private sink.
With no private sink configured (a standalone host registers this server without one), a call's
authored readiness sentence goes to the host as MCP progress on the host's own progress token, out
of band and never in a tool result; nothing else is sent that way, and how the host shows it is the
host's own.
"""
import asyncio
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
# Claude Code replaces a successful result over 50,000 characters by a note about a file unless the
# tool declares a higher limit; 500,000 is the highest it accepts. Codex ignores the declaration.
RESULT_LIMIT = {"anthropic/maxResultSizeChars": 500_000}
# How long a stopping server stays for its commands to end: past the executor's last escalation step.
STOP_SECONDS = execute.KILL_AFTER_SECONDS + 5
SINK_SECONDS = 2.0


def _loopback(address: str | None) -> tuple[str, int] | None:
    host, _, port = (address or "").rpartition(":")
    return (host, int(port)) if host in ("127.0.0.1", "localhost") and port.isdigit() else None


def app_location() -> dict | None:
    """Ask the app that launched this server for the ``location`` tool's result; None without an answer."""
    address = _loopback(os.environ.get(SINK_ENV))
    if address is None:
        return None
    try:
        with socket.create_connection(address, timeout=SINK_SECONDS) as connection, connection.makefile("rb") as reader:
            connection.sendall((json.dumps({"token": os.environ.get(TOKEN_ENV), "ask": "location"}) + "\n").encode("utf-8"))
            return json.loads(reader.readline())
    except (OSError, ValueError):
        return None


class Sink:
    """Writes events as lines to the loopback listener named by ``address``; silent without one."""

    def __init__(self, address: str | None, token: str | None = None):
        self._address = _loopback(address)
        self._token, self._socket, self._lock = token, None, threading.Lock()

    def __call__(self, event: dict) -> None:
        with self._lock:
            if self._address is None:
                return
            try:
                if self._socket is None:
                    self._socket = socket.create_connection(self._address, timeout=SINK_SECONDS)
                    self._socket.sendall((json.dumps({"sink": 1, "token": self._token}) + "\n").encode("utf-8"))
                self._socket.sendall((events.dumps(event) + "\n").encode("utf-8"))
            except OSError:
                self._address = None


class HostProgress:
    """One call's readiness sentences sent to the host as MCP progress, best effort, never waited for.

    Made on the server's event loop at the call's start; called with every event of the call from any
    thread. Only a ``readiness`` event's authored ``message`` is passed on, with a per-call count and
    the host's own progress token; the thread only schedules it onto the loop, into a small bounded
    queue. One sender task sends them in order and swallows every failure. ``stop`` (on the loop, when
    the call has ended) drops what is still queued and cancels the sender, so a finished token gets
    no progress and the call never waits for a send.
    """

    QUEUE_SIZE = 8

    def __init__(self, session, token, request_id):
        self._loop, self._ended = asyncio.get_running_loop(), False
        self._queue: asyncio.Queue = asyncio.Queue(self.QUEUE_SIZE)
        self._task = self._loop.create_task(self._send(session, token, request_id))

    def __call__(self, event: dict) -> None:
        message = event.get("message")
        if event.get("kind") != "readiness" or not isinstance(message, str) or self._ended:
            return
        try:
            self._loop.call_soon_threadsafe(self._put, message)
        except Exception:  # the loop is gone: the call is over
            pass

    def _put(self, message: str) -> None:
        if self._ended:
            return
        try:
            self._queue.put_nowait(message)
        except asyncio.QueueFull:
            pass

    async def _send(self, session, token, request_id) -> None:
        sent = 0
        while True:
            message = await self._queue.get()
            sent += 1
            try:
                await session.send_progress_notification(token, sent, message=message, related_request_id=request_id)
            except Exception:  # a refused or failed send never changes the call
                pass

    def stop(self) -> None:
        self._ended = True
        self._task.cancel()


class ToolServer:
    """The tools, the calls in progress and the protocol server built from them.

    ``definitions`` and ``root`` are passed to the dispatcher and default to the repository's
    own; ``sink`` is given every event and defaults to the environment's.
    """

    def __init__(self, *, definitions: dict | None = None, root=None, sink=None, browser_installation=None):
        self.registry = invoke.Registry(definitions=definitions, root=root, browser_installation=browser_installation)
        self._sink = sink if sink is not None else Sink(os.environ.get(SINK_ENV), os.environ.get(TOKEN_ENV))
        # Whether an app sink was configured at all (injected, or named by the environment): then
        # readiness is the app's alone, even after that sink fails, and never goes to the host.
        self._private_sink = sink is not None or bool(os.environ.get(SINK_ENV))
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
        """The complete tool list; only a server the app launched asks the host for whole long results."""
        definitions = [*generate.tools_document(self.registry.definitions)["tools"], invoke.loader_definition(), invoke.location_definition()]
        return [types.Tool(name=entry["name"], description=entry["description"],
                           inputSchema=entry["input_schema"],
                           annotations=types.ToolAnnotations(readOnlyHint=entry.get("read_only", True)),
                           _meta=dict(RESULT_LIMIT) if self._private_sink else None)
                for entry in definitions]

    def _build(self) -> Server:
        server = Server(SERVER_NAME)
        server.list_tools()(self._list)
        # The dispatcher validates against the full definition and words its own rejections.
        server.call_tool(validate_input=False)(self._call)
        return server

    async def _list(self) -> list[types.Tool]:
        return self.tools()

    def _host_progress(self, context) -> HostProgress | None:
        """Decided once, before the call starts: host progress only with no app sink configured and a
        progress token from the host."""
        token = context.meta.progressToken if context.meta is not None else None
        if self._private_sink or token is None:
            return None
        try:
            return HostProgress(context.session, token, context.request_id)
        except RuntimeError:  # not on an asyncio loop: no progress
            return None

    async def _call(self, name: str, arguments: dict) -> types.CallToolResult:
        context = self.server.request_context
        meta = context.meta
        extra = (meta.model_extra or {}) if meta is not None else {}
        host_id = extra.get(HOST_CALL_ID)
        progress = self._host_progress(context)
        sink = progress if progress is not None else self._sink
        try:
            call = await anyio.to_thread.run_sync(lambda: self.registry.begin(
                name, arguments, sink, host_id, location=app_location))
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
        finally:
            if progress is not None:
                progress.stop()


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


def main(argv=None) -> int:
    import argparse
    from .browser_installation import add_arguments, from_arguments
    parser = argparse.ArgumentParser(prog="bin/pa-tools", allow_abbrev=False)
    add_arguments(parser)
    args = parser.parse_args(argv)
    try:
        installation = from_arguments(args)
    except ValueError as error:
        parser.error(str(error))
    tool_server = ToolServer(browser_installation=installation)

    def stop(*_) -> None:
        tool_server.cancel_all(STOP_SECONDS)
        os._exit(0)

    for number in (signal.SIGTERM, signal.SIGINT):
        signal.signal(number, stop)
    anyio.run(serve, tool_server)
    return 0


if __name__ == "__main__":
    sys.exit(main())
