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
SECRET = "do-not-echo-5512"
SPECIAL ="Cambridge $(touch PA_MARK_DECODER) `x` ; | && > 'q' \"d\" \\n ~ * 東京 🙂"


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
        ok = {"status": "ok", "data": {"probe": True}}
        unsupported, malformed = results.unsupported_operation(), results.invalid_parameter(None)
        self.assertEqual([(record["call"] and record["call"]["name"], record["forwarded"], record["result"])
                          for record in records],
                         [("probe", True, ok), ("bash", False, unsupported), ("run_cli", False, unsupported),
                          ("Probe", False, unsupported), ("probe_admin", False, unsupported),
                          (None, False, malformed), (None, False, malformed), ("probe", True, ok)])
        self.assertEqual([launch["argv"] for launch in self.launches()],
                         [["record", "first"], ["record", "last", "--name", "n"]])
        for record in records:
            self.assertEqual(record["call_id"] is not None, record["forwarded"])
        self.assert_no_marker()

    def test_an_unregistered_name_is_answered_as_unsupported(self):
        (record,) = self.decode("Trying.\n" + format_call({"command": f"echo {SECRET}"}, name="bash"))
        self.assertEqual(record, {"call": {"name": "bash", "arguments": {"command": f"echo {SECRET}"}},
                                  "forwarded": False, "call_id": None, "result": results.unsupported_operation()})
        self.assertEqual(self.launches(), [])
        self.assertEqual(self.seen, [])

    def test_a_malformed_block_is_answered_as_an_invalid_parameter(self):
        cases = {
            '<tool_call>{"name":"probe","arguments":{"operation":"echo","value":"%s"}</tool_call>': None,  # unbalanced
            '<tool_call>{"name":"probe","arguments":{"value":"a","value":"%s"}}</tool_call>': None,  # repeated key
            '<tool_call>{"name":"probe","arguments":{"value":"%s"}} and then prose': None,  # never closed
            '<tool_call>\n  {"arguments":{"value":"%s"}}</tool_call>': "name",
            '<tool_call>{"name":["probe"],"arguments":{"value":"%s"}}</tool_call>': "name",
            '<tool_call>{"name":"probe","input":{"value":"%s"}}</tool_call>': "arguments",
            '<tool_call>{"name":"probe","arguments":{"value":"%s"},"command":"ls"}</tool_call>': "command",
            '<tool_call>{"name":"probe","arguments":{"value":"%s"},"x; rm":1}</tool_call>': None,
        }
        for block, parameter in cases.items():
            with self.subTest(block=block):
                (record,) = self.decode("Calling now.\n" + block % SECRET)
                self.assertEqual(record, {"call": None, "forwarded": False, "call_id": None,
                                          "result": results.invalid_parameter(parameter)})
                self.assertNotIn(SECRET, results.dumps(record["result"]))
        self.assertEqual(self.launches(), [])

    def test_invalid_input_is_answered_as_an_invalid_parameter(self):
        records = self.decode(format_call({"operation": "echo", "value": 5, "name": SECRET}, name="probe")
                              + format_call({"operation": "echo"}, name="probe")
                              + format_call({"operation": "echo", "value": "x", SECRET: 1}, name="probe")
                              + format_call(f"record {SECRET}", name="probe")
                              + format_call([SECRET], name="probe_write"))
        self.assertEqual([record["result"] for record in records],
                         [results.invalid_parameter("value"), results.invalid_parameter("value"),
                          results.invalid_parameter(None), results.invalid_parameter("arguments"),
                          results.invalid_parameter("arguments")])
        self.assertEqual([record["forwarded"] for record in records], [True, True, True, False, False])
        for record in records:
            self.assertNotIn(SECRET, results.dumps(record["result"]))
        self.assertEqual(self.launches(), [])

    def test_prose_and_fenced_examples_are_not_calls(self):
        example = format_call({"operation": "echo", "value": "example"}, name="probe")
        texts = ("", "bin/fixture-tool record prose", "```\nbin/fixture-tool record fenced\n```",
                 '{"name":"probe","arguments":{"operation":"echo","value":"bare"}}',
                 f"A call looks like this:\n```\n{example}\n```\nThat is the format.",
                 f"~~~text\n{example}\n<tool_call>{{broken\n~~~",
                 f"Unfinished example:\n```json\n{example}\n",
                 "Wrap the object in `<tool_call>` and `</tool_call>` tags.",
                 "The <tool_call> tag comes first, then the JSON.",
                 None, 5)
        for text in texts:
            with self.subTest(text=text):
                self.assertEqual(self.decode(text), [])
        self.assertEqual(self.launches(), [])
        self.assertEqual(self.seen, [])

    def test_a_call_after_a_closed_fence_is_still_a_call(self):
        example = format_call({"operation": "echo", "value": "example"}, name="probe")
        real = format_call({"operation": "echo", "value": "real"}, name="probe")
        records = self.decode(f"The format:\n```\n{example}\n```\nNow the call.\n{real}\n")
        self.assertEqual([record["call"]["arguments"]["value"] for record in records], ["real"])
        self.assertEqual([launch["argv"] for launch in self.launches()], [["record", "real"]])

    def test_the_call_identifier_stays_out_of_the_answer(self):
        records = self.decode(format_call({"operation": "echo", "value": "a"}, name="probe")
                              + format_call({"operation": "echo", "value": 5}, name="probe"))
        for record in records:
            self.assertRegex(record["call_id"], r"^c-[0-9a-f]{16}$")
            self.assertNotIn(record["call_id"], results.dumps(record["result"]))
            self.assertNotIn("call_id", record["result"])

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
                          results.invalid_parameter("arguments")])
        self.assertEqual([record["forwarded"] for record in records], [True, True, False])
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
