"""The reference decoder on the dispatcher, against the fixture launchers and a fixture definition."""
import itertools
import json
import os
import shutil
from pathlib import Path

from packages.domain_api import decoder, definition, results, trace
from packages.run_cli.encoding import format_call
from packages.run_cli.tests.fixtures.exec.support import FIXTURE_REPO, ExecTestCase

REPO_ROOT = Path(__file__).resolve().parents[3]
TEST_HOMES = Path.home() / "Library" / "Application Support" / "Personal Assistant" / "test-homes"
_counter = itertools.count()

PROBE = {
    "tool": "probe", "description": "A fixture tool for the decoder tests.", "selector": "operation",
    "fields": {
        "value": {"type": "string", "description": "One value, delivered as one argument."},
        "name": {"type": "string", "description": "A second value."},
        "text": {"type": "string", "description": "Content to send."},
    },
    "operations": {
        "echo": {"description": "Record the values.", "effect": "read", "fields": ["value", "name"],
                 "required": ["value"],
                 "command": {"launcher": ["bin/fixture-tool"],
                             "args": ["record", {"field": "value"}, {"option": "--name", "field": "name"}]}},
        "send": {"description": "Send the content.", "effect": "write", "fields": ["text"], "required": ["text"],
                 "command": {"launcher": ["bin/fixture-tool"], "args": ["call", "tool", "--arguments-file", "-"],
                             "payload": {"text": {"$field": "text"}}}},
    },
    "errors": {}, "readiness": [],
}
SPECIAL = "Cambridge $(touch PA_MARK_DECODER) `x` ; | && > 'q' \"d\" \\n ~ * 東京 🙂"


class DecoderCase(ExecTestCase):
    def setUp(self):
        super().setUp()
        os.environ["PA_DOMAIN_API_HOME"] = str(self.scratch / "domain-api")
        self.trace_home = TEST_HOMES / f"domain-api-decoder-{os.getpid()}-{next(_counter)}" / "traces"
        os.environ[trace.HOME_ENV] = str(self.trace_home)
        self.addCleanup(self._remove_trace_home)
        folder = self.scratch / "definitions"
        folder.mkdir()
        (folder / "probe.json").write_text(json.dumps(PROBE), encoding="utf-8")
        self.definitions = definition.load_all(folder)
        self.seen = []

    def _remove_trace_home(self):
        shutil.rmtree(self.trace_home.parent, ignore_errors=True)
        try:
            TEST_HOMES.rmdir()
        except OSError:
            pass

    def decode(self, text):
        return decoder.decode(text, self.seen.append, definitions=self.definitions, catalog=self.catalog)

    def assert_no_marker(self):
        for folder in {FIXTURE_REPO, REPO_ROOT, Path.cwd(), self.scratch}:
            self.assertFalse((folder / "PA_MARK_DECODER").exists(), folder)


class DecoderTest(DecoderCase):
    def test_only_registered_calls_are_forwarded_in_order(self):
        first = {"operation": "echo", "value": "first"}
        last = {"operation": "echo", "value": "last", "name": "n"}
        text = "\n".join([
            "I will look that up now with bin/fixture-tool record prose.",
            "```sh",
            "touch PA_MARK_DECODER",
            "bin/fixture-tool record fenced",
            "```",
            format_call(first, name="probe"),
            format_call({"command": "touch PA_MARK_DECODER"}, name="bash"),
            format_call({"command": "bin/fixture-tool record via-run-cli"}, name="run_cli"),
            format_call(first, name="Probe"),
            format_call(first, name="probe_admin"),
            '<tool_call>{"name":"probe","arguments":{"operation":"echo","value":"broken"}</tool_call>',
            '<tool_call>{"name":"probe","arguments":{"operation":"echo","value":"a","value":"repeated"}}</tool_call>',
            format_call(last, name="probe"),
        ])
        records = self.decode(text)
        self.assertEqual([(record["call"]["name"], record["forwarded"]) for record in records],
                         [("probe", True), ("bash", False), ("run_cli", False), ("Probe", False),
                          ("probe_admin", False), ("probe", True)])
        self.assertEqual([launch["argv"] for launch in self.launches()],
                         [["record", "first"], ["record", "last", "--name", "n"]])
        for record in records:
            if record["forwarded"]:
                self.assertEqual(record["result"], {"status": "ok", "data": {"probe": True}})
            else:
                self.assertEqual((record["result"], record["call_id"]), (None, None))
        self.assert_no_marker()

    def test_text_without_a_call_forwards_nothing(self):
        for text in ("", "bin/fixture-tool record prose", "```\nbin/fixture-tool record fenced\n```",
                     '{"name":"probe","arguments":{"operation":"echo","value":"bare"}}', None, 5):
            with self.subTest(text=text):
                self.assertEqual(self.decode(text), [])
        self.assertEqual(self.launches(), [])
        self.assertEqual(self.seen, [])

    def test_data_arrives_unchanged_as_one_argument(self):
        arguments = {"operation": "echo", "value": SPECIAL, "name": "line one\nline two\ttab"}
        (record,) = self.decode("Calling.\n" + format_call(arguments, name="probe"))
        self.assertEqual(record["call"]["arguments"], arguments)
        self.assertEqual(record["result"]["status"], "ok")
        (launch,) = self.launches()
        self.assertEqual(launch["argv"], ["record", SPECIAL, "--name", "line one\nline two\ttab"])
        self.assert_no_marker()

    def test_payload_data_arrives_unchanged(self):
        (record,) = self.decode(format_call({"operation": "send", "text": SPECIAL}, name="probe_write"))
        self.assertEqual((record["forwarded"], record["result"]["status"]), (True, "ok"))
        (launch,) = self.launches()
        self.assertEqual(json.loads(launch["stdin"]), {"text": SPECIAL})
        self.assertEqual(launch["argv"], ["call", "tool", "--arguments-file", "-"])
        self.assert_no_marker()

    def test_a_binding_reaches_only_its_own_operations(self):
        self.assertEqual(sorted(decoder.registered(self.definitions)), ["probe", "probe_write"])
        records = self.decode(format_call({"operation": "send", "text": "x"}, name="probe")
                              + format_call({"operation": "echo", "value": "x"}, name="probe_write"))
        for record in records:
            self.assertEqual((record["forwarded"], record["result"]), (False, results.unsupported_operation()))
        self.assertEqual(self.launches(), [])

    def test_rejections_come_from_the_dispatcher(self):
        records = self.decode(format_call({"operation": "delete_all"}, name="probe")
                              + format_call({"operation": "echo", "value": "x", "command": "ls"}, name="probe")
                              + format_call("bin/fixture-tool record text", name="probe"))
        self.assertEqual([record["result"] for record in records],
                         [results.unsupported_operation(), results.invalid_parameter("command"),
                          results.unsupported_operation()])
        self.assertTrue(all(record["forwarded"] for record in records))
        self.assertEqual(self.launches(), [])

    def test_events_reach_the_callback_with_each_call_identifier(self):
        records = self.decode(format_call({"operation": "echo", "value": "a"}, name="probe")
                              + format_call({"operation": "echo", "value": "b"}, name="probe"))
        ids = [record["call_id"] for record in records]
        self.assertEqual(len(set(ids)), 2)
        self.assertEqual([event["call_id"] for event in self.seen if event["kind"] == "result"], ids)
        first_result = next(index for index, event in enumerate(self.seen) if event["kind"] == "result")
        self.assertTrue(all(event["call_id"] == ids[0] for event in self.seen[:first_result + 1]))
        self.assertTrue(all(event["call_id"] == ids[1] for event in self.seen[first_result + 1:]))
        self.assertEqual(self.seen[0]["kind"], "progress")

    def test_repository_definitions_register_read_and_write_names(self):
        names = decoder.registered(definition.load_all())
        self.assertIn("weather", names)
        self.assertNotIn("weather_write", names)
        self.assertIn("slack_write", names)
        self.assertNotIn("send_message", names["slack"][1])
        self.assertNotIn("run_cli", names)
