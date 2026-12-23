"""The tool server, driven by a stub client over the protocol's in-memory transport.

The fixture definition and launcher are the dispatcher tests' own; no real tool or provider
runs. The sink is a listener on a loopback port that this test opens.
"""
import json
import os
import re
import socket
import threading
import time
from unittest.mock import patch

import anyio
from mcp.shared.memory import create_connected_server_and_client_session

from packages.domain_api import definition, execute, generate, results, trace
from packages.domain_api.mcp_server import Sink, ToolServer
from packages.domain_api.tests.test_dispatch import PROBE, READY_MESSAGE, DispatchCase
from packages.domain_api.tests.test_execute import alive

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
    def test_a_stub_client_lists_all_tools_and_canonical_skill_expansion(self):
        async def listed(session):
            return (await session.list_tools()).tools
        self.assertEqual([tool.name for tool in self.with_client(listed)], ["probe", "expand_skill_details"])
        expected = generate.tools_document()["tools"]
        actual = self.with_client(listed, ToolServer(sink=Sink(None)))
        self.assertEqual([tool.name for tool in actual], [*(entry["name"] for entry in expected), "expand_skill_details"])
        self.assertEqual(len(actual), len(expected) + 1)
        for tool, entry in zip(actual, expected):
            self.assertEqual((tool.name, tool.description, tool.inputSchema),
                             (entry["name"], entry["description"], entry["input_schema"]))
        self.assertEqual({tool.name for tool in actual if tool.annotations.readOnlyHint},
                         {"flight", "gmail", "hotel", "map", "weather", "expand_skill_details"})

    def test_a_client_sees_every_operation_its_needs_and_whether_it_writes(self):
        async def listed(session):
            return (await session.list_tools()).tools
        received = {tool.name: tool.description for tool in self.with_client(listed, ToolServer(sink=Sink(None)))}
        for name, loaded in definition.load_all().items():
            reads, _, writes = received[name].partition(
                "\nOperations that make changes; use only for a change the person authorized:\n")
            shared, _, reads = reads.partition("\nOperations that only read:\n")
            shown = {(re.match(r"- (\w+): ", line)[1], effect): line
                     for effect, part in (("read", reads), ("write", writes)) for line in part.splitlines()}
            self.assertEqual(set(shown), {(op.name, op.effect) for op in loaded.operations.values()}, name)
            for op in loaded.operations.values():
                line = shown[op.name, op.effect]
                self.assertTrue(line.startswith(f"- {op.name}: {op.description}"), line)
                for field in op.required:
                    self.assertIn(f"`{field}`", line.partition(" Needs ")[2] + shared, (name, line))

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
        with patch.object(generate, "skill_text", side_effect=AssertionError("unexpected skill read")):
            server = ToolServer(root=self.scratch, sink=Sink(None))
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
        self.assertEqual(names, ["probe", "expand_skill_details"])
        self.assertEqual(len(self.launches()), 2)

    def test_a_call_returns_the_dispatchers_result(self):
        result = self.call("probe", EMIT)
        call = self.tools.registry.begin("probe", EMIT)
        expected = call.wait()
        self.assertEqual(call.wait(), expected)
        self.assertEqual(len(self.launches()), 2)
        self.assertEqual((result.isError, result.content[0].text), (False, results.dumps(expected)))
        for code, stdout in (("INVALID_INPUT", ""),
                             ("LOGIN_TIMEOUT", 'PA_READY sign in in the opened tab\n{"facts":[1]}')):
            failed = self.call("probe", {**EMIT, "stdout_text": stdout, "stderr_text": code + ": detail", "exit_code": 2})
            self.assertEqual((failed.isError, self.document(failed)["error"]), (True, code))
            self.assertNotIn("PA_READY", failed.content[0].text)
        self.assertEqual(self.document(failed)["partial"], {"facts": [1]})
        self.assertTrue(self.wait_until(lambda: sum(line.get("kind") == "readiness" for line in self.lines) == 1))

    def test_an_unregistered_name_and_an_undeclared_operation_are_refused(self):
        for name, arguments in [("nope", EMIT), ("PROBE", EMIT), ("probe_write", EMIT), ("probe", {}),
                                ("run_task", {"tool": "probe", "arguments": EMIT}),
                                ("skill_text", {"skill": "weather"}), ("mcp__pa__probe", EMIT),
                                ("probe", {"operation": "unknown"}), ("probe", {"operation": []})]:
            result = self.call(name, arguments)
            self.assertEqual((result.isError, self.document(result)), (True, results.unsupported_operation()), name)
        for field, value in (("exit_code", "bad"), ("unknown", 1)):
            self.assertEqual(self.document(self.call("probe", {**EMIT, field: value})), results.invalid_parameter(field))
        self.assertEqual(self.launches(), [])
        self.assertEqual(self.document(self.call("probe", {**EMIT, "operation": "write"}))["status"], "ok")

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
                group.start_soon(session.call_tool, "probe", {"operation": "slow_write", "seconds": 30})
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
        self.assertTrue(self.wait_until(lambda: not alive(stubborn)), "the member left behind was killed")
