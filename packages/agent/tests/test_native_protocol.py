"""Production native frame gate: effects require complete acknowledged calls."""
import json
import unittest
from types import SimpleNamespace

from packages.agent.runtimes.native_protocol import NativeNames, NativeProtocolError, ResponseStream


def frame(kind, **fields):
    return ("event: " + kind + "\ndata: " + json.dumps({"type": kind, **fields}) + "\n\n").encode()


def events(name="weather", call_id="host-call", block_type="tool_use"):
    return [frame("message_start", message={"id":"message", "type":"message", "role":"assistant",
                 "model":"model", "content":[], "usage":{}, "stop_reason":None}),
            frame("content_block_start", index=0, content_block={"type":block_type, "id":call_id,
                 "name":name, "input":{}}),
            frame("content_block_delta", index=0, delta={"type":"input_json_delta", "partial_json":'{"operation":"search","query":"/Users/example/literal"}'}),
            frame("content_block_stop", index=0),
            frame("message_delta", delta={"stop_reason":"tool_use","stop_sequence":None}),
            frame("message_stop")]


class NativeGateTests(unittest.TestCase):
    def setup_gate(self, capture=None):
        self.captures, self.admitted = [], []
        names = NativeNames(SimpleNamespace(bindings={"weather":object()}))
        return ResponseStream(names, capture or self.captures.append, self.admitted.extend)

    def test_registered_call_before_skill_load_releases_only_after_capture(self):
        gate = self.setup_gate()
        parts = events()
        emitted = gate.feed(parts[0])
        for part in parts[1:-1]:
            emitted += gate.feed(part)
        self.assertNotIn(b"tool_use", b"".join(emitted))
        self.assertEqual((self.captures,self.admitted),([],[]))
        emitted += gate.feed(parts[-1])
        gate.finish()
        self.assertEqual(self.admitted,[{"call_id":"host-call","name":"weather", "arguments":{"operation":"search","query":"/Users/example/literal"}}])
        self.assertEqual(self.captures[0]["content"][0]["name"],"weather")
        self.assertIn(b"mcp__pa_native__weather", b"".join(emitted))

    def test_hidden_or_foreign_builtin_names_never_reach_sdk(self):
        for name in ("Bash","exec","wait","spawn_agent","functions.exec","mcp__other__weather","mcp__pa__weather","mcp__pa_native__Bash"):
            with self.subTest(name=name):
                gate=self.setup_gate()
                gate.feed(events(name)[0])
                with self.assertRaises(NativeProtocolError):
                    gate.feed(events(name)[1])
                self.assertEqual((self.captures,self.admitted),([],[]))

    def test_other_execution_response_forms_refuse_even_with_registered_name(self):
        for kind in ("server_tool_use","custom_tool_call","function_call","computer_use","code_execution_tool_result","web_search_tool_result"):
            with self.subTest(kind=kind):
                gate=self.setup_gate()
                gate.feed(events(block_type=kind)[0])
                with self.assertRaises(NativeProtocolError):
                    gate.feed(events(block_type=kind)[1])
                self.assertEqual(self.admitted,[])

    def test_failed_capture_ack_keeps_complete_call_inert(self):
        def rejected(_):
            raise RuntimeError("storage unavailable")
        gate=self.setup_gate(rejected)
        for part in events()[:-1]:
            gate.feed(part)
        with self.assertRaises(RuntimeError):
            gate.feed(events()[-1])
        self.assertEqual(self.admitted,[])

    def test_incomplete_call_or_response_never_admits(self):
        for cut in range(1,len(events())):
            gate=self.setup_gate()
            for part in events()[:cut]:
                gate.feed(part)
            with self.assertRaises(NativeProtocolError):
                gate.finish()
            self.assertEqual(self.admitted,[])

    def test_fragmented_frames_preserve_complete_arguments(self):
        gate=self.setup_gate()
        for byte in b"".join(events()):
            gate.feed(bytes([byte]))
        gate.finish()
        self.assertEqual(self.admitted[0]["arguments"]["query"],"/Users/example/literal")

    def test_crlf_frames_split_between_carriage_return_and_newline(self):
        gate=self.setup_gate()
        for byte in b"".join(events()).replace(b"\n",b"\r\n"):
            gate.feed(bytes([byte]))
        gate.finish()
        self.assertEqual(len(self.admitted),1)

    def test_unrecognized_top_level_execution_fields_refuse(self):
        gate=self.setup_gate()
        with self.assertRaises(NativeProtocolError):
            gate.feed(frame("message_start",message={"id":"m","type":"message","role":"assistant","content":[],"tool_calls":[{"name":"Bash"}]}))

    def test_text_streams_before_final_capture(self):
        gate=self.setup_gate()
        gate.feed(events()[0])
        gate.feed(frame("content_block_start",index=0,content_block={"type":"text","text":""}))
        emitted=gate.feed(frame("content_block_delta",index=0,delta={"type":"text_delta","text":"early"}))
        self.assertIn(b"early",b"".join(emitted))
        self.assertEqual(self.captures,[])
        gate.feed(frame("content_block_stop",index=0))
        gate.feed(frame("message_delta",delta={"stop_reason":"end_turn","stop_sequence":None}))
        gate.feed(frame("message_stop"))
        gate.finish()
        self.assertEqual(self.captures[0]["content"],[{"type":"text","text":"early"}])

    def test_duplicate_call_identity_and_namespace_override_refuse(self):
        names=NativeNames(SimpleNamespace(bindings={"weather":object()}))
        with self.assertRaises(NativeProtocolError):
            names.call({"type":"tool_use","id":"id","name":"weather","input":{},"namespace":"exec"})
        gate=self.setup_gate()
        for part in events()[:4]:
            gate.feed(part)
        with self.assertRaises(NativeProtocolError):
            gate.feed(frame("content_block_start",index=1,content_block={"type":"tool_use","id":"host-call","name":"weather","input":{}}))
        self.assertEqual(self.admitted,[])

    def test_unknown_event_refuses_instead_of_transparent_forwarding(self):
        gate=self.setup_gate()
        with self.assertRaises(NativeProtocolError):
            gate.feed(frame("response.output_item.done",item={"type":"local_shell_call"}))


if __name__=="__main__":
    unittest.main()
