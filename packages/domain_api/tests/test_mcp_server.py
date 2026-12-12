"""The tool server, driven by a stub client over the protocol's in-memory transport.

The fixture definition and launcher are the dispatcher tests' own; no real tool or provider
runs. The sink is a listener on a loopback port that this test opens.
"""
import json
import os
import socket
import threading
import time
import sys
from unittest.mock import patch

import anyio
import mcp.types as types
from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client
from mcp.server.session import ServerSession
from mcp.shared.memory import create_connected_server_and_client_session

from packages.domain_api import definition, execute, generate, invoke, results, trace
from packages.domain_api.invocation_channel import Authority, ChannelError, Client, Server, ADDRESS_ENV, TOKEN_ENV, SCOPE_ENV
from packages.domain_api.dispatch import dispatch
from packages.domain_api.mcp_server import Sink, ToolServer
from packages.domain_api.tests.test_dispatch import PROBE, READY_MESSAGE, DispatchCase
from packages.domain_api.tests.test_invocation_channel import Ledger, SCOPE, TOKEN

WRITES = sorted(name for name, operation in PROBE["operations"].items() if operation["effect"] == "write")


def _alive(pid: int) -> bool:
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    return True
EMIT = {"operation": "read", "stdout_text": '{"hours":[1,2]}', "stderr_text": "", "exit_code": 0}


class ServerCase(DispatchCase):
    def setUp(self):
        super().setUp()
        self.lines = []
        listener = socket.create_server(("127.0.0.1", 0))
        self.addCleanup(listener.close)

        def accept():
            try:
                connection, _ = listener.accept()
            except OSError:
                return
            with connection, connection.makefile("r", encoding="utf-8") as reader:
                for line in reader:
                    self.lines.append(json.loads(line))
        threading.Thread(target=accept, daemon=True).start()
        self.tools = ToolServer(definitions=self.definitions, root=self.root,
                                sink=Sink("127.0.0.1:%d" % listener.getsockname()[1], "turn-token"))

    def with_client(self, work, tools=None):
        async def main():
            async with create_connected_server_and_client_session((tools or self.tools).server) as session:
                return await work(session)
        return anyio.run(main)

    def call(self, name, arguments, **options):
        return self.with_client(lambda session: session.call_tool(name, arguments, **options))

    def document(self, result) -> dict:
        return json.loads(result.content[0].text)

    async def until_ready(self):
        with anyio.fail_after(10):
            while not any(line.get("kind") == "readiness" for line in self.lines):
                await anyio.sleep(0.01)


class ToolServerTest(ServerCase):
    def test_a_stub_client_lists_all_bindings_and_canonical_skill_expansion(self):
        async def names(session):
            return [tool.name for tool in (await session.list_tools()).tools]
        self.assertEqual(self.with_client(names), ["probe", "probe_write", "expand_skill_details"])
        # The repository's own server: every binding the definitions give, then the documentation binding.
        built = [binding["name"] for binding in generate.tools_document()["tools"]]
        self.assertEqual(self.with_client(names, ToolServer(sink=Sink(None))), [*built, "expand_skill_details"])
        for name in ("calendar_write", "notion_write", "slack_write"):
            self.assertIn(name, built)

    def test_discovery_keeps_complete_schemas_and_read_write_annotations(self):
        expected = generate.tools_document()["tools"]
        server = ToolServer(sink=Sink(None))
        async def listed(session):
            return (await session.list_tools()).tools
        actual = self.with_client(listed, server)
        self.assertEqual(len(actual), len(expected) + 1)
        for tool, entry in zip(actual, expected):
            self.assertEqual((tool.name, tool.description, tool.inputSchema),
                             (entry["name"], entry["description"], entry["input_schema"]))
            self.assertEqual(tool.annotations.readOnlyHint, entry["effect"] == "read")
        self.assertTrue(actual[-1].annotations.readOnlyHint)

    def test_standalone_weather_search_executes_without_loading_a_skill(self):
        # Real maintained weather definition, registry, validator and executor;
        # only the utility process is synthetic, so no provider/account is contacted.
        launcher = self.scratch / "bin" / "weather"
        launcher.parent.mkdir()
        launcher.write_text("#!/usr/bin/env python3\nimport json, os, sys\nfrom pathlib import Path\n"
                            "record = {'argv': sys.argv[1:], 'pid': os.getpid()}\n"
                            "Path(os.environ['PA_FIXTURE_OUT'], 'launches.jsonl').write_text(json.dumps(record) + '\\n')\n"
                            "print(json.dumps({'candidates': [{'name': 'Cambridge'}]}))\n")
        launcher.chmod(0o700)
        environment = {key: value for key, value in os.environ.items() if not key.startswith("PA_INVOCATION_")}
        with patch.dict(os.environ, environment, clear=True), \
             patch.object(generate, "skill_text", side_effect=AssertionError("unexpected skill read")):
            server = ToolServer(root=self.scratch, sink=Sink(None))
            self.assertIsNone(server._channel)
            result = self.with_client(lambda session: session.call_tool(
                "weather", {"operation": "search", "query": "Cambridge", "country": "US"}), server)
        self.assertFalse(result.isError)
        self.assertEqual(self.document(result), {"status": "ok", "data": {"candidates": [{"name": "Cambridge"}]}})
        self.assertEqual([launch["argv"] for launch in self.launches()], [["search", "Cambridge", "--country", "US"]])

    def test_calls_execute_before_and_after_expansion_with_unchanged_full_discovery(self):
        async def work(session):
            before = await session.call_tool("probe", EMIT)
            expanded = await session.call_tool("expand_skill_details", {"name": "weather"})
            after = await session.call_tool("probe", EMIT)
            names = [tool.name for tool in (await session.list_tools()).tools]
            return before, expanded, after, names
        before, expanded, after, names = self.with_client(work)
        self.assertEqual(self.document(before), self.document(after))
        self.assertEqual(expanded.content[0].text, generate.skill_text("weather"))
        self.assertEqual(names, ["probe", "probe_write", "expand_skill_details"])
        self.assertEqual(len(self.launches()), 2)

    def test_a_call_returns_the_dispatchers_result(self):
        result = self.call("probe", EMIT)
        expected = dispatch("probe", EMIT, None, definitions=self.definitions, root=self.root)
        self.assertEqual((result.isError, result.content[0].text), (False, results.dumps(expected)))
        failed = self.call("probe", {**EMIT, "stdout_text": "", "stderr_text": "INVALID_INPUT: bad\n", "exit_code": 2})
        self.assertEqual((failed.isError, self.document(failed)["error"]), (True, "INVALID_INPUT"))

    def test_an_unregistered_name_and_an_operation_outside_the_binding_are_refused(self):
        for name, arguments in [("nope", EMIT), ("PROBE", EMIT), ("probe_write", EMIT), ("probe", {}),
                                *(("probe", {"operation": operation, "text": "x", "seconds": 1}) for operation in WRITES)]:
            result = self.call(name, arguments)
            self.assertEqual((result.isError, self.document(result)), (True, results.unsupported_operation()), name)
        self.assertEqual(self.launches(), [])
        self.assertEqual(self.document(self.call("probe_write", {**EMIT, "operation": "write"}))["status"], "ok")

    def test_expansion_returns_a_canonical_skill_and_refuses_everything_else(self):
        result = self.call("expand_skill_details", {"name": "weather"})
        self.assertEqual((result.isError, result.content[0].text), (False, generate.skill_text("weather")))
        for arguments, field in [({"name": "nope"}, "name"), ({"name": "../weather"}, "name"), ({}, "name"),
                                 ({"name": __file__}, "name"), ({"name": "weather", "path": __file__}, "path")]:
            refused = self.call("expand_skill_details", arguments)
            self.assertEqual((refused.isError, self.document(refused)), (True, results.invalid_parameter(field)))

    def test_readiness_reaches_only_the_app_sink_before_the_result(self):
        progress = []

        async def note(sequence, total, message):
            progress.append(message)

        async def work(session):
            outcome = {}

            async def call():
                outcome["result"] = await session.call_tool("probe", {"operation": "slow_read", "seconds": 0.6},
                                                            progress_callback=note, meta={"claudecode/toolUseId": "toolu_1"})
            async with anyio.create_task_group() as group:
                group.start_soon(call)
                await self.until_ready()
                outcome["pending"] = "result" not in outcome
            return outcome
        outcome = self.with_client(work)
        self.assertTrue(outcome["pending"], "the readiness line arrived while the call was pending")
        self.assertEqual(self.document(outcome["result"])["status"], "ok")
        self.assertTrue(self.wait_until(lambda: self.lines[-1].get("kind") == "result"))
        self.assertEqual(self.lines[0], {"sink": 1, "token": "turn-token"})
        self.assertEqual({line["call_id"] for line in self.lines[1:]}, {"toolu_1"})  # the host's own identifier
        self.assertEqual([line["sequence"] for line in self.lines[1:]], list(range(1, len(self.lines))))
        self.assertEqual(progress, [])
        self.assertIn(READY_MESSAGE, [line.get("message") for line in self.lines])
        self.assertEqual(self.document(outcome["result"]), {"status": "ok", "data": {"probe": True}})

    def test_a_closed_connection_stops_the_call_and_a_stopped_write_is_uncertain(self):
        async def work(session):
            async with anyio.create_task_group() as group:
                group.start_soon(session.call_tool, "probe_write", {"operation": "slow_write", "seconds": 30})
                await self.until_ready()
                group.cancel_scope.cancel()  # the client leaves with the write pending
        self.with_client(work)
        call_id = self.lines[1]["call_id"]
        self.assertTrue(self.wait_until(lambda: trace.lookup(call_id) is not None, 20))
        filed = trace.lookup(call_id)["trace"]
        self.assertEqual((filed["outcome"], filed["returned"]), ("cancelled", {"error": "cancelled", "uncertain": True}))
        self.assertEqual(len(self.launches()), 1)
        with self.assertRaises(ProcessLookupError):
            os.kill(self.launches()[0]["pid"], 0)

    def stop_a_server_running(self, flag: str) -> float:
        """Stop a server, the way it stops itself, while it runs ``slow FLAG``; how long the stop took."""
        probe = json.loads(json.dumps(PROBE))
        probe["operations"]["stubborn"] = {"description": "Wait.", "effect": "read", "fields": ["seconds"],
                                           "command": ["slow", flag, "$fields"]}
        (self.scratch / "definitions" / "probe.json").write_text(json.dumps(probe), encoding="utf-8")
        tools = ToolServer(definitions=definition.load_all(self.scratch / "definitions"), root=self.root,
                           sink=self.tools._sink)

        async def work(session):
            async with anyio.create_task_group() as group:
                group.start_soon(session.call_tool, "probe", {"operation": "stubborn", "seconds": 30})
                await self.until_ready()
                started = time.monotonic()
                await anyio.to_thread.run_sync(tools.cancel_all, 10)  # what the server does when it is stopped
                group.cancel_scope.cancel()
            return time.monotonic() - started
        with patch.dict(execute.start.__kwdefaults__, {"terminate_after": 0.5, "kill_after": 1.2}):
            return self.with_client(work, tools)

    def test_a_stopping_server_stays_until_a_command_that_ignores_the_interrupt_is_terminated(self):
        # The interrupt is ignored, so only the later terminate step ends the command: the server must still be there.
        took = self.stop_a_server_running("--ignore-interrupt")
        self.assertTrue(0.4 <= took < 1.2, took)  # and it leaves once the group is gone, before the kill step
        with self.assertRaises(ProcessLookupError):
            os.kill(self.launches()[0]["pid"], 0)

    def test_a_stopping_server_stays_for_a_group_member_that_outlives_the_command(self):
        # The command itself exits at the interrupt; a process it left in its group ignores interrupt and
        # terminate. The call is over at once, but the server stays until the kill step has run.
        took = self.stop_a_server_running("--stubborn-child")
        self.assertTrue(1.1 <= took < 5, took)
        self.assertTrue((self.out / "interrupted").exists(), "the command itself ended at the interrupt")
        stubborn = json.loads((self.out / "stubborn.json").read_text())["pid"]
        self.assertTrue(self.wait_until(lambda: not _alive(stubborn)), "the member left behind was killed")


class AppDiscoveryTest(DispatchCase):
    """Local MCP evidence only; no claim that a vendor refreshes its model tools."""

    def setUp(self):
        super().setUp()
        self.ledger = Ledger(self.scratch / "discovery-ledger.jsonl")
        self.authority = Authority(scope=SCOPE, ledger=self.ledger,
                                   registry=invoke.Registry(root=self.scratch), on_child=lambda child: None)
        self.channel_server = Server(self.authority, TOKEN)
        self.addCleanup(self.channel_server.close)
        self.channel = Client(self.channel_server.address, TOKEN, SCOPE)
        self.tools = ToolServer(channel=self.channel, app_discovery=True, sink=Sink(None))

    def run_client(self, work, tools=None):
        self.notifications = []
        async def message(item):
            if isinstance(item, types.ServerNotification):
                self.notifications.append(item.root.method)
        async def run():
            async with create_connected_server_and_client_session(
                    (tools or self.tools).server, message_handler=message) as session:
                return await work(session)
        return anyio.run(run)

    async def names(self, session):
        return [tool.name for tool in (await session.list_tools()).tools]

    async def call(self, session, name, arguments, identity):
        return await session.call_tool(name, arguments, meta={"claudecode/toolUseId": identity})

    def test_app_mode_requires_channel_and_includes_unassociated_direct_functions(self):
        with patch.dict(os.environ, {key: value for key, value in os.environ.items()
                                     if not key.startswith("PA_INVOCATION_")}, clear=True):
            with patch.object(invoke, "Registry") as registry:
                with self.assertRaises(ChannelError):
                    ToolServer(app_discovery=True)
                registry.assert_not_called()
        direct = ToolServer(definitions=self.definitions, channel=self.channel, app_discovery=True, sink=Sink(None))
        self.assertEqual(self.run_client(self.names, direct), ["expand_skill_details", "probe", "probe_write"])

    def test_lost_loader_acknowledgment_does_not_grow_discovery(self):
        def fail(record):
            if record["phase"] == "result":
                raise OSError("synthetic result acknowledgment failure")
        self.ledger.after = fail
        async def work(session):
            result = await self.call(session, "expand_skill_details", {"name": "weather"}, "lost-ack")
            self.assertTrue(result.isError)
            self.assertEqual(await self.names(session), ["expand_skill_details"])
            self.assertEqual(self.notifications, [])
        self.run_client(work)
        self.assertEqual([record["phase"] for record in self.ledger.records()], ["begin", "result"])
        self.assertIsNone(self.authority.seal(0))

    def test_older_authoritative_discovery_reply_cannot_remove_a_loaded_skill(self):
        async def work(session):
            await self.call(session, "expand_skill_details", {"name": "weather"}, "load")
            with patch.object(self.channel, "discovery", return_value=()):
                self.assertEqual(await self.names(session), ["expand_skill_details", "weather"])
        self.run_client(work)

    def test_initial_loader_then_two_skills_accumulate_normal_definitions_and_notifications(self):
        async def work(session):
            self.assertEqual(await self.names(session), ["expand_skill_details"])
            first = await self.call(session, "expand_skill_details", {"name": "weather"}, "load-weather")
            self.assertEqual(first.content[0].text, generate.skill_text("weather"))
            self.assertEqual(await self.names(session), ["expand_skill_details", "weather"])
            second = await self.call(session, "expand_skill_details", {"name": "meeting-scheduling"}, "load-meeting")
            self.assertEqual(second.content[0].text, generate.skill_text("meeting-scheduling"))
            self.assertEqual(await self.names(session), ["expand_skill_details", "calendar", "calendar_write", "gmail", "weather"])
            actual = (await session.list_tools()).tools
            expected = invoke.visible_definitions(["weather", "meeting-scheduling"])
            self.assertEqual([(tool.name, tool.description, tool.inputSchema) for tool in actual],
                             [(item["name"], item["description"], item["input_schema"]) for item in expected])
            await self.call(session, "expand_skill_details", {"name": "weather"}, "load-weather")
        self.run_client(work)
        self.assertEqual(self.notifications, ["notifications/tools/list_changed"] * 2)
        self.assertEqual([record["phase"] for record in self.ledger.records()], ["begin", "result"] * 2)
        self.assertEqual(self.launches(), [])

    def test_failed_loader_does_not_grow_discovery_and_correction_can_succeed(self):
        async def work(session):
            invalid = await self.call(session, "expand_skill_details", {"name": "weather", "extra": True}, "invalid")
            self.assertTrue(invalid.isError)
            with patch.object(generate, "skill_text", side_effect=OSError("synthetic unavailable skill")):
                failed = await self.call(session, "expand_skill_details", {"name": "weather"}, "failed")
            self.assertTrue(failed.isError)
            self.assertEqual(await self.names(session), ["expand_skill_details"])
            self.assertEqual(self.notifications, [])
            corrected = await self.call(session, "expand_skill_details", {"name": "weather"}, "corrected")
            self.assertFalse(corrected.isError)
            self.assertEqual(await self.names(session), ["expand_skill_details", "weather"])
        self.run_client(work)
        self.assertEqual(self.notifications, ["notifications/tools/list_changed"])

    def test_unlisted_valid_weather_call_executes_once_with_real_identity_and_malformed_correction(self):
        launcher = self.scratch / "bin" / "weather"
        launcher.parent.mkdir()
        launcher.write_text("#!/usr/bin/env python3\nimport json, os, sys\nfrom pathlib import Path\n"
                            "with Path(os.environ['PA_FIXTURE_OUT'], 'launches.jsonl').open('a') as stream:\n"
                            " stream.write(json.dumps({'argv':sys.argv[1:], 'pid':os.getpid()})+'\\n')\n"
                            "print(json.dumps({'candidates':[{'name':'Cambridge'}]}))\n")
        launcher.chmod(0o700)
        async def work(session):
            self.assertEqual(await self.names(session), ["expand_skill_details"])
            arguments = {"operation": "search", "query": "Cambridge", "country": "US"}
            # Present-but-malformed native metadata must never fall back to an app ID.
            invalid_identity = await session.call_tool("weather", arguments, meta={"claudecode/toolUseId": ""})
            self.assertTrue(invalid_identity.isError)
            self.assertEqual(self.ledger.records(), [])
            bad = await self.call(session, "weather", {**arguments, "query": 3}, "native:weather/bad")
            self.assertTrue(bad.isError)
            self.assertEqual(self.launches(), [])
            ordinary = await session.call_tool("weather", arguments)
            self.assertFalse(ordinary.isError)
            called = await self.call(session, "weather", arguments, "native:weather/1")
            repeated = await self.call(session, "weather", arguments, "native:weather/1")
            self.assertEqual(called.content, repeated.content)
            self.assertEqual(called.content, ordinary.content)
            self.assertFalse(called.isError)
            self.assertEqual(json.loads(called.content[0].text), {
                "status": "ok", "data": {"candidates": [{"name": "Cambridge"}]}})
            self.assertEqual(await self.names(session), ["expand_skill_details"])
        self.run_client(work)
        self.assertEqual(len(self.launches()), 2)
        records = self.ledger.records()
        self.assertEqual([record["identity_origin"] for record in records], ["native"] * 2 + ["app_mcp"] * 2 + ["native"] * 2)
        self.assertEqual(records[2]["binding"], records[3]["binding"])
        self.assertTrue(records[2]["binding"]["host_call_id"].startswith("app-mcp-"))
        self.assertEqual([record["binding"]["host_call_id"] for record in records[:2] + records[4:]],
                         ["native:weather/bad"] * 2 + ["native:weather/1"] * 2)

    def test_restart_uses_authoritative_paired_loads_and_survives_skill_revision_changes(self):
        from packages.agent.api.wire import loaded_skills
        history = [
            {"type": "tool_call", "call_id": "a", "name": "expand_skill_details", "arguments": {"name": "weather"}},
            {"type": "tool_result", "call_id": "a", "outcome": "completed", "result": "previous authored revision"},
            {"type": "tool_call", "call_id": "b", "name": "expand_skill_details", "arguments": {"name": "slack"}},
            {"type": "tool_result", "call_id": "b", "outcome": "failed", "result": {"status": "error"}},
            {"type": "tool_result", "call_id": "unpaired", "outcome": "completed", "result": "not an expansion"},
        ]
        authority = Authority(scope=SCOPE, ledger=Ledger(self.scratch / "restart-ledger.jsonl"),
                              loaded_skills=loaded_skills(history))
        server = Server(authority, TOKEN)
        self.addCleanup(server.close)
        channel = Client(server.address, TOKEN, SCOPE)
        tools = ToolServer(channel=channel, app_discovery=True, sink=Sink(None))
        async def work(session):
            self.assertEqual(await self.names(session), ["expand_skill_details", "weather"])
            await self.call(session, "expand_skill_details", {"name": "place-info"}, "next-load")
            self.assertEqual(await self.names(session), ["expand_skill_details", "map", "weather"])
        self.run_client(work, tools)
        restarted_mcp = ToolServer(channel=channel, app_discovery=True, sink=Sink(None))
        self.assertEqual(self.run_client(self.names, restarted_mcp), ["expand_skill_details", "map", "weather"])

    def test_notification_or_discovery_failure_keeps_acknowledged_result(self):
        async def work(session):
            with patch.object(ServerSession, "send_tool_list_changed", side_effect=anyio.BrokenResourceError):
                answer = await self.call(session, "expand_skill_details", {"name": "weather"}, "first")
            self.assertFalse(answer.isError)
            self.assertEqual(answer.content[0].text, generate.skill_text("weather"))
            with patch.object(self.channel, "discovery", side_effect=ChannelError("channel_unavailable")):
                answer = await self.call(session, "expand_skill_details", {"name": "place-info"}, "second")
            self.assertFalse(answer.isError)
            self.assertEqual(answer.content[0].text, generate.skill_text("place-info"))
            self.assertEqual(await self.names(session), ["expand_skill_details", "map", "weather"])
        self.run_client(work)
        self.assertEqual([record["phase"] for record in self.ledger.records()], ["begin", "result"] * 2)

    def test_stdio_app_flag_advertises_list_changes_and_initial_discovery(self):
        home = self.scratch / "empty-home"
        home.mkdir()
        env = {"HOME": str(home), "PATH": os.defpath, ADDRESS_ENV: self.channel_server.address,
               TOKEN_ENV: TOKEN, SCOPE_ENV: json.dumps(SCOPE)}
        notifications = []
        async def message(item):
            if isinstance(item, types.ServerNotification):
                notifications.append(item.root.method)
        async def run():
            params = StdioServerParameters(command=sys.executable,
                args=["-m", "packages.domain_api.mcp_server", "--app-discovery"], env=env)
            async with stdio_client(params) as (read, write):
                async with ClientSession(read, write, message_handler=message) as session:
                    initialized = await session.initialize()
                    self.assertTrue(initialized.capabilities.tools.listChanged)
                    self.assertEqual(await self.names(session), ["expand_skill_details"])
                    result = await session.call_tool("expand_skill_details", {"name": "weather"})
                    self.assertFalse(result.isError)
                    self.assertEqual(await self.names(session), ["expand_skill_details", "weather"])
        anyio.run(run)
        self.assertEqual(notifications, ["notifications/tools/list_changed"])
        self.assertEqual([record["identity_origin"] for record in self.ledger.records()], ["app_mcp", "app_mcp"])
