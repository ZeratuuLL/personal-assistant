"""Native stdio connector to the private invocation registry.

Standalone discovery lists every maintained task binding and the skill loader.
App-only discovery follows successful skill loads acknowledged by the runner.
Functional calls use the same registry as the API loop. App readiness uses the private sink;
no intermediate progress is sent to the host/model protocol.
"""
import argparse
import json
import os
import signal
import socket
import sys
import threading
import time
import uuid

import anyio
import anyio.to_thread
import mcp.types as types
from mcp.server.lowlevel import NotificationOptions, Server
from mcp.server.stdio import stdio_server

from . import events, execute, generate, invocation_channel, invoke, results

SERVER_NAME = "pa"
SINK_ENV, TOKEN_ENV = "PA_EVENT_SINK", "PA_EVENT_TOKEN"
HOST_CALL_ID = "claudecode/toolUseId"
SKILL_TEXT = invoke.EXPAND_SKILL_DETAILS
APP_DISCOVERY_ARGUMENT = "--app-discovery"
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

    def __init__(self, *, definitions: dict | None = None, root=None, sink=None, channel=None,
                 require_invocation_channel: bool = False, app_discovery: bool = False):
        self._channel = channel if channel is not None else invocation_channel.Client.from_environment()
        if (require_invocation_channel or app_discovery) and self._channel is None:
            raise invocation_channel.ChannelError("channel_unavailable")
        self._app_discovery = app_discovery
        self._loaded_skills = self._channel.discovery() if app_discovery else ()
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
            try:
                call.cancel()
            except invocation_channel.ChannelError:
                pass  # the runner still owns settlement/recovery; no local replay
        deadline = time.monotonic() + wait
        for _, ended in active:
            ended.wait(max(0.0, deadline - time.monotonic()))

    def tools(self) -> list[types.Tool]:
        if self._app_discovery:
            definitions = invoke.visible_definitions(self._loaded_skills, definitions=self.registry.definitions)
        else:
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
        if self._app_discovery:
            try:
                await self._refresh_discovery()
            except invocation_channel.ChannelError:
                raise RuntimeError("Task definitions could not be confirmed.") from None
        return self.tools()

    async def _refresh_discovery(self):
        loaded = await anyio.to_thread.run_sync(self._channel.discovery)
        # Concurrent replies for the same immutable launch scope may arrive out
        # of order. Every name here was authoritative; visibility only grows.
        combined = tuple(name for name in generate.SKILLS if name in loaded or name in self._loaded_skills)
        changed = combined != self._loaded_skills
        self._loaded_skills = combined
        return changed

    async def _call(self, name: str, arguments: dict) -> types.CallToolResult:
        meta = self.server.request_context.meta
        extra = (meta.model_extra or {}) if meta is not None else {}
        host_id = extra.get(HOST_CALL_ID)
        if self._channel is not None:
            # The alternate key is reserved for a trusted native bridge. Never use
            # model arguments or a transport request counter as execution identity.
            bridge_id = extra.get(invocation_channel.HOST_CALL_ID)
            try:
                supplied = [extra[key] for key in (HOST_CALL_ID, invocation_channel.HOST_CALL_ID) if key in extra]
                if any(not isinstance(value, str) or not value.strip() for value in supplied):
                    raise invocation_channel.ChannelError("invalid_call_identity")
                if len(supplied) == 2 and host_id != bridge_id:
                    raise invocation_channel.ChannelError("conflicting_call_identity")
                # A missing vendor ID is ordinary MCP. Allocate once for this
                # request, independently of JSON-RPC counters or model arguments.
                # This ID proves local effect identity, never native delivery.
                identity = supplied[0] if supplied else "app-mcp-" + uuid.uuid4().hex
                origin = invocation_channel.NATIVE_IDENTITY if supplied else invocation_channel.APP_MCP_IDENTITY
                call = self._channel.begin(name, arguments, identity, identity_origin=origin)
            except invocation_channel.ChannelError:
                raise RuntimeError("The request could not be acknowledged; it was not started.") from None
        else:
            if name == SKILL_TEXT:
                return _result(invoke.expand_skill_details(arguments))
            refused = self.registry.refusal(name, arguments)
            if refused is not None:
                return _result(refused)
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
            if self._app_discovery and name == SKILL_TEXT and isinstance(result, str):
                try:
                    if await self._refresh_discovery():
                        await self.server.request_context.session.send_tool_list_changed()
                except (invocation_channel.ChannelError, anyio.BrokenResourceError, anyio.ClosedResourceError, OSError):
                    # The actual call already has an acknowledged terminal result.
                    # Notification failure must not turn it into an unknown outcome.
                    pass
            return _result(result)
        except anyio.get_cancelled_exc_class():
            try:
                call.cancel()  # the caller went away; runner still records the terminal result
            except invocation_channel.ChannelError:
                pass
            raise
        except invocation_channel.ChannelError:
            raise RuntimeError("The request could not finish. Its outcome is unconfirmed; "
                               "do not repeat it automatically.") from None


def _result(result: dict | str) -> types.CallToolResult:
    if isinstance(result, str):
        return types.CallToolResult(content=[types.TextContent(type="text", text=result)], isError=False)
    return types.CallToolResult(content=[types.TextContent(type="text", text=results.dumps(result))],
                                isError=result.get("status") != "ok")


async def serve(tool_server: ToolServer) -> None:
    try:
        async with stdio_server() as (read, write):
            options = tool_server.server.create_initialization_options(
                notification_options=NotificationOptions(tools_changed=tool_server._app_discovery))
            await tool_server.server.run(read, write, options)
    finally:
        tool_server.cancel_all(STOP_SECONDS)  # the input closed: the caller is gone


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description="Registered task tool server.")
    parser.add_argument(invocation_channel.REQUIRE_CHANNEL_ARGUMENT, action="store_true",
                        help="Require the private app invocation channel; never execute locally.")
    parser.add_argument(APP_DISCOVERY_ARGUMENT, action="store_true",
                        help="Expose direct tools and acknowledged skill-associated definitions for an app launch.")
    arguments = parser.parse_args(argv)
    try:
        tool_server = ToolServer(require_invocation_channel=arguments.require_invocation_channel,
                                 app_discovery=arguments.app_discovery)
    except invocation_channel.ChannelError:
        print("Task invocation is unavailable.", file=sys.stderr)
        return 1

    def stop(*_) -> None:
        tool_server.cancel_all(STOP_SECONDS)
        os._exit(0)

    for number in (signal.SIGTERM, signal.SIGINT):
        signal.signal(number, stop)
    anyio.run(serve, tool_server)
    return 0


if __name__ == "__main__":
    sys.exit(main())
