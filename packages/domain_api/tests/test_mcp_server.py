"""The tool server, driven by a stub client over the protocol's in-memory transport.

The fixture definition, catalog and launchers are the dispatcher tests' own; no real tool
or provider runs. The sink is a listener on a loopback port that this test opens.
"""
import json
import os
import socket
import threading

import anyio
from mcp.shared.memory import create_connected_server_and_client_session

from packages.domain_api import definition, events, execute, generate, results
from packages.domain_api.dispatch import dispatch
from packages.domain_api.mcp_server import Sink, ToolServer, load_bindings, load_skills
from packages.domain_api.tests.test_dispatch import PROBE, READY_MESSAGE, DispatchCase

READ_OPERATIONS = sorted(name for name, operation in PROBE["operations"].items() if operation["effect"] == "read")
WRITE_OPERATIONS = sorted(name for name, operation in PROBE["operations"].items() if operation["effect"] == "write")
OK_DOCUMENT = '{"schema_version":"probe.v1","hours":[1,2]}'
# A fixture skill index in the generator's format: one skill and one of its references.
SKILLS = [
    {"id": "probe-skill", "skill": "probe-skill", "kind": "skill", "description": "A fixture skill.",
     "text": "---\nname: probe-skill\n---\n\n# Probe\n\nUse the `probe` tool. Ünïcode stays as written.\n"},
    {"id": "probe-skill/notes", "skill": "probe-skill", "kind": "reference", "description": "Fixture notes.",
     "text": "# Notes\n\nA reference document.\n"},
]


class Listener:
    """A loopback listener that keeps the lines one connection writes."""

    def __init__(self):
        self._server = socket.create_server(("127.0.0.1", 0))
        self.address = "127.0.0.1:%d" % self._server.getsockname()[1]
        self.lines: list[dict] = []
        self.connections = 0
        self._thread = threading.Thread(target=self._accept, daemon=True)
        self._thread.start()

    def _accept(self):
        try:
            while True:
                connection, _ = self._server.accept()
                self.connections += 1
                with connection, connection.makefile("r", encoding="utf-8") as reader:
                    for line in reader:
                        self.lines.append(json.loads(line))
        except OSError:
            pass  # closed

    def kinds(self) -> list:
        return [line.get("kind", "hello") for line in self.lines]

    def close(self):
        self._server.close()


class ServerCase(DispatchCase):
    def setUp(self):
        super().setUp()
        probe = self.definitions["probe"]
        self.bindings = [generate.binding_entry(probe, name, effect, operations)
                         for name, effect, operations in generate.bindings(probe)]
        self.listener = Listener()
        self.addCleanup(self.listener.close)
        self.sink = Sink(self.listener.address, "turn-token")
        self.addCleanup(self.sink.close)
        self.tools = ToolServer(self.bindings, definitions=self.definitions, catalog=self.catalog, sink=self.sink,
                                skills=SKILLS)

    def with_client(self, work):
        """Run ``await work(session)`` against the server and return its value."""
        async def main():
            async with create_connected_server_and_client_session(self.tools.server) as session:
                return await work(session)
        return anyio.run(main)

    def call(self, name, arguments, **options):
        async def work(session):
            return await session.call_tool(name, arguments, **options)
        return self.with_client(work)

    def document(self, result) -> dict:
        self.assertEqual(len(result.content), 1)
        return json.loads(result.content[0].text)

    def emit(self, operation="read", stdout=OK_DOCUMENT, code=0):
        return {"operation": operation, "stdout_text": stdout, "stderr_text": "", "exit_code": code}


class ListTest(ServerCase):
    def test_a_stub_client_lists_exactly_the_bindings(self):
        async def work(session):
            return (await session.list_tools()).tools
        listed = self.with_client(work)
        self.assertEqual([tool.name for tool in listed], ["probe", "probe_write", "skill_text"])
        documentation = listed[-1]
        self.assertTrue(documentation.annotations.readOnlyHint)
        self.assertEqual(documentation.inputSchema, {
            "type": "object", "additionalProperties": False, "required": ["skill"],
            "properties": {"skill": {"type": "string", "enum": ["probe-skill", "probe-skill/notes"],
                                     "description": "The identifier of the skill or reference."}}})
        for tool, binding in zip(listed, self.bindings):
            self.assertEqual(tool.description, binding["description"])
            self.assertEqual(tool.inputSchema, binding["input_schema"])
            self.assertEqual(tool.annotations.readOnlyHint, binding["effect"] == "read")
        self.assertEqual(sorted(listed[0].inputSchema["properties"]["operation"]["enum"]), READ_OPERATIONS)
        self.assertEqual(sorted(listed[1].inputSchema["properties"]["operation"]["enum"]), WRITE_OPERATIONS)

    def test_the_default_server_lists_exactly_the_generated_tools(self):
        # Holds for whatever the generator last wrote, however many tools that is.
        generated = load_bindings()
        tools = ToolServer(sink=Sink(None))

        async def main():
            async with create_connected_server_and_client_session(tools.server) as session:
                return (await session.list_tools()).tools
        listed = anyio.run(main)
        # Exactly the generated tools and the one named documentation binding, which comes last.
        self.assertEqual([tool.name for tool in listed], [*(binding["name"] for binding in generated), "skill_text"])
        self.assertEqual(len({tool.name for tool in listed}), len(listed))
        self.assertEqual([tool.inputSchema for tool in listed[:-1]], [binding["input_schema"] for binding in generated])
        index = load_skills()
        self.assertEqual(listed[-1].inputSchema["properties"]["skill"]["enum"], [entry["id"] for entry in index])
        self.assertEqual(len([entry for entry in index if entry["kind"] == "skill"]), 10)
        for entry in index:  # every declared identifier returns its generated text, whole
            self.assertEqual(tools.skill_text({"skill": entry["id"]}), entry["text"])
        definitions = definition.load_all()
        for binding in generated:
            operations = definitions[binding["tool"]].operations
            self.assertTrue(binding["operations"])
            for name in binding["operations"]:  # a binding offers only operations of its own effect class
                self.assertEqual(operations[name].effect, binding["effect"], (binding["name"], name))
            self.assertIsNone(tools.refusal(binding["name"], {definitions[binding["tool"]].selector:
                                                              binding["operations"][0]}))
            others = [name for name in operations if name not in binding["operations"]]
            for name in others:
                self.assertEqual(tools.refusal(binding["name"], {definitions[binding["tool"]].selector: name}),
                                 results.unsupported_operation())


class SkillTextTest(ServerCase):
    def test_a_declared_identifier_returns_that_text_as_written(self):
        for entry in SKILLS:
            result = self.call("skill_text", {"skill": entry["id"]})
            self.assertFalse(result.isError)
            self.assertEqual([content.text for content in result.content], [entry["text"]])
        self.assertEqual(self.launches(), [])       # nothing is started
        self.assertEqual(self.listener.lines, [])   # and it is not a task: no events

    def test_unknown_identifiers_and_fields_are_refused(self):
        here = os.path.abspath(__file__)
        for identifier in ("nope", "probe-skill/", "probe-skill/other", "PROBE-SKILL", "", "../probe-skill", here,
                           "skills/weather/SKILL.md", "file://" + here, "https://example.com/x", 7, None,
                           ["probe-skill"], {"id": "probe-skill"}):
            result = self.call("skill_text", {"skill": identifier})
            self.assertTrue(result.isError, identifier)
            self.assertEqual(self.document(result), results.invalid_parameter("skill"))
        self.assertEqual(self.document(self.call("skill_text", {})), results.invalid_parameter("skill"))
        for field in ("path", "file", "url", "operation"):
            result = self.call("skill_text", {"skill": "probe-skill", field: here})
            self.assertTrue(result.isError)
            self.assertEqual(self.document(result), results.invalid_parameter(field))
        unnamed = self.call("skill_text", {"skill": "probe-skill", "../x": 1})
        self.assertEqual(self.document(unnamed), results.invalid_parameter(None))
        self.assertEqual(self.launches(), [])

    def test_a_request_opens_no_file(self):
        opened = []
        real_open = open

        def watching(file, *args, **kwargs):
            opened.append(str(file))
            return real_open(file, *args, **kwargs)

        import builtins
        from unittest.mock import patch
        with patch.object(builtins, "open", watching), patch("pathlib.Path.read_text", side_effect=AssertionError):
            self.assertEqual(self.tools.skill_text({"skill": "probe-skill"}), SKILLS[0]["text"])
            self.assertEqual(self.tools.skill_text({"skill": "/etc/hosts"}), results.invalid_parameter("skill"))
        self.assertEqual(opened, [])

    def test_a_generated_binding_cannot_take_the_name(self):
        taken = [{**self.bindings[0], "name": "skill_text"}]
        with self.assertRaises(ValueError):
            ToolServer(taken, definitions=self.definitions, catalog=self.catalog, sink=self.sink, skills=SKILLS)


class CallTest(ServerCase):
    def test_a_call_returns_the_dispatchers_result(self):
        result = self.call("probe", self.emit())
        self.assertFalse(result.isError)
        expected = dispatch("probe", self.emit(), None, definitions=self.definitions, catalog=self.catalog)
        self.assertEqual(expected, {"status": "ok", "data": {"schema_version": "probe.v1", "hours": [1, 2]}})
        self.assertEqual(result.content[0].text, results.dumps(expected))

    def test_an_error_result_is_the_dispatchers_and_is_marked(self):
        result = self.call("probe", {**self.emit(stdout="", code=2), "stderr_text": "Probe | INVALID_INPUT: bad value\n"})
        self.assertTrue(result.isError)
        self.assertEqual(self.document(result), {"status": "error", "error": "INVALID_INPUT",
                                                 "message": "The request could not be used as given."})
        self.assert_private(self.document(result))

    def test_a_field_fault_is_the_dispatchers_rejection(self):
        result = self.call("probe", {"operation": "read", "exit_code": "two"})
        self.assertTrue(result.isError)
        self.assertEqual(self.document(result), results.invalid_parameter("exit_code"))
        self.assertEqual(self.launches(), [])

    def test_an_unregistered_name_is_refused(self):
        for name in ("nope", "probe_admin", "PROBE", "probe.read", ""):
            result = self.call(name, self.emit())
            self.assertTrue(result.isError)
            self.assertEqual(self.document(result), results.unsupported_operation())
        self.assertEqual(self.launches(), [])
        self.assertEqual(self.listener.lines, [])

    def test_a_write_operation_through_the_read_binding_is_refused(self):
        for operation in WRITE_OPERATIONS:
            result = self.call("probe", {"operation": operation, "text": "x", "seconds": 0.1})
            self.assertTrue(result.isError)
            self.assertEqual(self.document(result), results.unsupported_operation())
        for operation in READ_OPERATIONS:  # and the write binding offers no read
            self.assertEqual(self.document(self.call("probe_write", {"operation": operation})),
                             results.unsupported_operation())
        for arguments in ({}, {"operation": 7}, {"operation": "delete_all"}):
            self.assertEqual(self.document(self.call("probe", arguments)), results.unsupported_operation())
        self.assertEqual(self.launches(), [])
        self.assertEqual(self.listener.lines, [])

    def test_a_write_operation_runs_through_the_write_binding(self):
        result = self.call("probe_write", self.emit("write"))
        self.assertEqual(self.document(result)["status"], "ok")
        self.assertEqual(len(self.launches()), 1)


class EventTest(ServerCase):
    def test_readiness_reaches_the_sink_and_the_host_before_the_result(self):
        progress = []

        async def note(sequence, total, message):
            progress.append((sequence, message))

        async def work(session):
            outcome = {}

            async def call():
                outcome["result"] = await session.call_tool(
                    "probe", {"operation": "slow_read", "seconds": 0.6}, progress_callback=note,
                    meta={"claudecode/toolUseId": "toolu_host_1"})

            async with anyio.create_task_group() as group:
                group.start_soon(call)
                with anyio.fail_after(10):
                    while "readiness" not in self.listener.kinds():
                        await anyio.sleep(0.01)
                outcome["pending_at_readiness"] = "result" not in outcome
            return outcome

        outcome = self.with_client(work)
        self.assertTrue(outcome["pending_at_readiness"], "the readiness line arrived while the call was pending")
        self.assertEqual(self.document(outcome["result"])["status"], "ok")
        self.assertTrue(self.wait_until(lambda: "result" in self.listener.kinds()))
        hello, *sent = self.listener.lines
        self.assertEqual(hello, {"sink": 1, "token": "turn-token"})
        self.assertEqual(self.listener.connections, 1)
        for line in sent:
            events.check(line)
        self.assertEqual({line["call_id"] for line in sent}, {"toolu_host_1"})  # the host's own identifier
        self.assertEqual([line["sequence"] for line in sent], list(range(1, len(sent) + 1)))
        kinds = [line["kind"] for line in sent]
        self.assertEqual((kinds[0], kinds[-1]), ("progress", "result"))
        readiness = next(line for line in sent if line["kind"] == "readiness")
        self.assertEqual(readiness["message"], READY_MESSAGE)
        # The same events, in the same order, as progress notifications on the call.
        self.assertEqual([sequence for sequence, _ in progress], [float(line["sequence"]) for line in sent])
        self.assertIn(READY_MESSAGE, [message for _, message in progress])
        self.assertEqual((progress[0][1], progress[-1][1]), ("started", "completed"))
        self.assertNotIn("toolu_host_1", outcome["result"].content[0].text)
        self.assertEqual(len(self.launches()), 1)

    def test_a_call_without_a_host_identifier_or_progress_request_still_reaches_the_sink(self):
        self.call("probe", self.emit())
        self.assertTrue(self.wait_until(lambda: "result" in self.listener.kinds()))
        self.assertRegex(self.listener.lines[-1]["call_id"], r"^c-[0-9a-f]{16}$")

    def test_a_sink_that_cannot_be_reached_changes_nothing(self):
        self.listener.close()
        for sink in (Sink("127.0.0.1:1"), Sink("203.0.113.9:80"), Sink("not an address"), Sink(None)):
            tools = ToolServer(self.bindings, definitions=self.definitions, catalog=self.catalog, sink=sink)

            async def main():
                async with create_connected_server_and_client_session(tools.server) as session:
                    return await session.call_tool("probe", self.emit())
            self.assertEqual(self.document(anyio.run(main))["status"], "ok")

    def test_only_a_loopback_sink_is_used(self):
        os.environ["PA_EVENT_SINK"], os.environ["PA_EVENT_TOKEN"] = self.listener.address, "t"
        self.assertEqual(Sink.from_environment()._address, ("127.0.0.1", int(self.listener.address.split(":")[1])))
        for address in ("203.0.113.9:80", "example.com:80", "127.0.0.1", "127.0.0.1:0", "/tmp/x.sock", ""):
            self.assertIsNone(Sink(address)._address, address)


class CallerGoneTest(ServerCase):
    def test_a_closed_connection_stops_the_call_and_lets_it_settle(self):
        async def work(session):
            async with anyio.create_task_group() as group:
                group.start_soon(session.call_tool, "probe_write", {"operation": "slow_write", "seconds": 30})
                with anyio.fail_after(10):
                    while "readiness" not in self.listener.kinds():
                        await anyio.sleep(0.01)
                group.cancel_scope.cancel()  # the client leaves with the call pending

        self.with_client(work)
        call_id = self.listener.lines[1]["call_id"]
        self.assertTrue(self.wait_until(lambda: execute.stopped_call(call_id) is not None, 20))
        stopped = execute.stopped_call(call_id)
        self.assertTrue(stopped["uncertain"])  # a write that was already sent stays uncertain
        self.assertEqual(len(self.launches()), 1)
        self.assertEqual(self.tools._active, set())

    def test_cancel_all_stops_every_call_in_progress(self):
        async def work(session):
            outcome = {}

            async def call():
                outcome["result"] = await session.call_tool("probe", {"operation": "slow_read", "seconds": 30})

            async with anyio.create_task_group() as group:
                group.start_soon(call)
                with anyio.fail_after(10):
                    while "readiness" not in self.listener.kinds():
                        await anyio.sleep(0.01)
                await anyio.to_thread.run_sync(self.tools.cancel_all)  # what a termination signal does
            return outcome["result"]

        result = self.with_client(work)
        self.assertTrue(result.isError)
        self.assertEqual(self.document(result)["status"], "error")
        self.assertEqual(len(self.launches()), 1)
