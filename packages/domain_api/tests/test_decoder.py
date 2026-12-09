"""The reference decoder on the dispatcher, against the fixture launcher."""
import json

from packages.domain_api import decoder, results

from .test_dispatch import DispatchCase

VALUE = "Cambridge $(touch PA_MARK) `x` ; | 'q' \"d\" </tool_call> 東京 🙂"


def call(name, arguments):
    return decoder.OPEN + json.dumps({"name": name, "arguments": arguments}, ensure_ascii=False) + decoder.CLOSE


def emit(**fields):
    return {"operation": "read", "stdout_text": "ok", **fields}


class DecoderTest(DispatchCase):
    def decode(self, text):
        return decoder.decode(text, self.seen.append, definitions=self.definitions, root=self.root)

    def test_registered_calls_are_forwarded_in_order_and_every_other_call_is_answered(self):
        text = "\n".join([
            "I will look that up with bin/fixture-tool emit; the <tool_call> tag comes first.",
            "```sh\ntouch PA_MARK\n```",
            call("probe", emit(stdout_text=VALUE)),
            call("bash", {"command": "touch PA_MARK"}),
            call("run_cli", {"command": "bin/fixture-tool emit"}),
            '<tool_call>{"name":"probe","arguments":{"operation":"read"}',
            '<tool_call>{"name":"probe","arguments":"emit"}</tool_call>',
            call("probe", {"operation": "delete_all"}),
            call("probe", emit(exit_code="two")),
            call("probe", emit(stdout_text="last")),
        ])
        records = self.decode(text)
        ok = lambda value: {"status": "ok", "data": value}
        unsupported, malformed = results.unsupported_operation(), results.invalid_parameter(None)
        self.assertEqual([(record["forwarded"], record["result"]) for record in records],
                         [(True, ok(VALUE)), (False, unsupported), (False, unsupported), (False, malformed),
                          (False, malformed), (False, unsupported), (True, results.invalid_parameter("exit_code")),
                          (True, ok("last"))])
        self.assertEqual([launch["argv"][2] for launch in self.launches()], [VALUE, "last"])  # one argument, unchanged
        for record in records:
            self.assertEqual(record["call_id"] is not None, record["forwarded"])
            self.assertNotIn(str(record["call_id"]), results.dumps(record["result"]))
        self.assertEqual([event["call_id"] for event in self.seen if event["kind"] == "result"],
                         [records[0]["call_id"], records[-1]["call_id"]])

    def test_prose_is_not_a_call(self):
        for text in ("", "bin/fixture-tool emit", '{"name":"probe","arguments":{"operation":"read"}}',
                     "Wrap the object in `<tool_call>` tags.", None):
            self.assertEqual(self.decode(text), [])
        self.assertEqual(self.launches(), [])

    def test_a_fenced_example_is_not_dispatched_and_a_real_call_outside_it_is(self):
        example = call("probe_write", {"operation": "send", "text": "example"})
        real = call("probe_write", {"operation": "send", "text": "real"})
        text = (f"Example only:\n```\n{example}\n```\nAnd in another style:\n~~~json\n{example}\n~~~\n"
                f"Now the call.\n{real}\nAn unfinished example:\n```\n{example}\n")
        records = self.decode(text)
        self.assertEqual([record["call"]["arguments"]["text"] for record in records], ["real"])
        self.assertEqual([json.loads(launch["stdin"]) for launch in self.launches()], [{"text": "real"}])
        self.assertEqual(self.decode(f"```\n{example}\n```"), [])

    def test_a_read_binding_cannot_reach_a_write(self):
        self.assertEqual(sorted(decoder.registered(self.definitions)), ["probe", "probe_write"])
        records = self.decode(call("probe", {"operation": "send", "text": "x"}) + call("probe_write", emit()))
        self.assertEqual([(record["forwarded"], record["result"]) for record in records],
                         [(False, results.unsupported_operation())] * 2)
        self.assertEqual(self.launches(), [])
        (sent,) = self.decode(call("probe_write", {"operation": "send", "text": VALUE}))
        self.assertEqual((sent["result"]["status"], json.loads(self.launches()[0]["stdin"])), ("ok", {"text": VALUE}))
