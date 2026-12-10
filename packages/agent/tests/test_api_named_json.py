"""Formal generic envelopes: streaming text isolation and atomic call decoding."""
import copy
import json
import unittest

import jsonschema

from packages.agent.api.named_json import CODEC, SCHEMA, ProtocolError, TextStream, call_id, decode, encode_results

GENERATION = "12345678-1234-4234-9234-123456789abc"


def envelope(text="", calls=()):
    return json.dumps({"text": text, "calls": list(calls)}, ensure_ascii=True)


class NamedJSONTests(unittest.TestCase):
    def test_schema_is_generic_closed_protocol_and_does_not_disclose_functional_interfaces(self):
        expected = {"type": "object", "properties": {"text": {"type": "string"}, "calls": {
            "type": "array", "items": {"type": "object", "properties": {
                "name": {"type": "string"}, "arguments_json": {"type": "string"}},
                "required": ["name", "arguments_json"], "additionalProperties": False}}},
            "required": ["text", "calls"], "additionalProperties": False}
        self.assertEqual(SCHEMA, expected)
        self.assertEqual(CODEC, "named-json-v1")
        validator = jsonschema.Draft202012Validator(SCHEMA)
        # Tool names/arguments remain opaque to this generic response schema.
        for name, arguments in (("expand_skill_details", '{"name":"a skill"}'),
                                ("arbitrary_future_tool", '{"any_field":[true,1,null]}')):
            value = {"text": "", "calls": [{"name": name, "arguments_json": arguments}]}
            validator.validate(value)
            self.assertEqual(decode(json.dumps(value)).calls[0].name, name)
        for value in ({"text": ""}, {"text": "", "calls": [], "tools": []},
                      {"text": "", "calls": [{"name": "x", "arguments": {}}]},
                      {"text": "", "calls": [{"name": "x", "arguments_json": "{}", "id": "model-id"}]}):
            self.assertTrue(list(validator.iter_errors(value)))

    def test_stream_emits_decoded_text_incrementally_and_buffers_surrogate_pairs(self):
        stream = TextStream()
        self.assertEqual(stream.feed('{"text":"Hello '), "Hello ")
        self.assertEqual(stream.feed('\\uD83D'), "")
        self.assertEqual(stream.feed('\\uDE'), "")
        self.assertEqual(stream.feed('80 and \\"quoted\\"'), '🚀 and "quoted"')
        self.assertEqual(stream.feed('","calls":[{"name":"PRIVATE_TOOL","arguments_json":'), "")
        self.assertEqual(stream.feed('"{\\"text\\":\\"ARGUMENT_SECRET\\"}"}]}'), "")
        result = stream.finish()
        self.assertEqual(result.text, 'Hello 🚀 and "quoted"')
        self.assertEqual(result.calls[0].arguments, {"text": "ARGUMENT_SECRET"})

    def test_all_chunk_boundaries_handle_escaped_keys_controls_unicode_and_calls_before_text(self):
        text = '漢字 🚀 "quoted" \\ / \n\r\t\b\f end'
        calls = [{"name": "PRIVATE_TOOL", "arguments_json": json.dumps({
            "text": "ARGUMENT_SECRET", "nested": {"text": "NEVER_UI"}, "punctuation": '"},"text":"FAKE_UI"'})}]
        for value in ({"text": text, "calls": calls}, {"calls": calls, "text": text}):
            raw = json.dumps(value, ensure_ascii=True).replace('"text":', '"te\\u0078t":', 1)
            for split in range(len(raw) + 1):
                stream = TextStream()
                emitted = stream.feed(raw[:split]) + stream.feed(raw[split:])
                self.assertEqual(emitted, text, split)
                self.assertEqual(stream.finish(), decode(raw))
                self.assertNotIn("PRIVATE_TOOL", emitted)
                self.assertNotIn("ARGUMENT_SECRET", emitted)
                self.assertNotIn("FAKE_UI", emitted)
            stream = TextStream()
            self.assertEqual("".join(stream.feed(c) for c in raw), text)
            self.assertEqual(stream.finish().text, text)

    def test_complete_decode_preserves_types_raw_arguments_and_generic_names(self):
        arguments = {"integer": 2 ** 100, "fraction": 1.25, "flag": True, "nothing": None,
                     "numeric_string": "47.61", "array": [False, {"x": [1, 2]}]}
        raw_arguments = " \n" + json.dumps(arguments) + "\t "
        result = decode(envelope("answer", [{"name": "weather", "arguments_json": raw_arguments}]))
        self.assertEqual(result.calls[0].arguments_json, raw_arguments)
        self.assertEqual(result.calls[0].arguments, arguments)
        self.assertIs(type(result.calls[0].arguments["integer"]), int)
        self.assertIs(type(result.calls[0].arguments["fraction"]), float)
        self.assertIs(type(result.calls[0].arguments["flag"]), bool)
        self.assertIs(type(result.calls[0].arguments["numeric_string"]), str)
        self.assertEqual(decode(envelope()).calls, ())

    def test_any_invalid_argument_prevents_the_entire_batch_becoming_dispatchable(self):
        invalid = ('[]', 'null', 'true', '1', '"object"', '{} {}', '{',
                   '{"x":1,"x":2}', '{"x":{"a":1,"a":2}}', '{"x":NaN}',
                   '{"x":Infinity}', '{"x":-Infinity}', '{"x":1e999}', '{"x":"\\ud800"}')
        for raw_arguments in invalid:
            raw = envelope("partial user text", [
                {"name": "valid_first_write", "arguments_json": '{"confirmed":true}'},
                {"name": "invalid_second", "arguments_json": raw_arguments}])
            dispatched = []
            with self.subTest(arguments=raw_arguments), self.assertRaises(ProtocolError):
                response = decode(raw)
                dispatched.extend(call.name for call in response.calls)
            self.assertEqual(dispatched, [])
            stream = TextStream()
            self.assertEqual(stream.feed(raw), "partial user text")
            with self.assertRaises(ProtocolError):
                stream.finish()  # Streamed text is never a successful saved response.

    def test_invalid_envelopes_and_strings_fail_without_raw_error_disclosure_or_fallback(self):
        bad = ['prose PRIVATE_SENTINEL', '["PRIVATE_SENTINEL"]', '{"text":"x","calls":[]} {}',
               '{"text":"x","calls":[],}', '{"text":"x","text":"PRIVATE_SENTINEL","calls":[]}',
               '{"text":"x","calls":[],"ca\\u006cls":[]}', '{"calls":[]}',
               '{"text":false,"calls":[]}', '{"text":"x","calls":{}}',
               '{"text":"x","calls":[{"name":"x","arguments_json":{}}]}',
               '{"text":"x","calls":[{"name":"x","arguments_json":"{}","extra":1}]}',
               '{"text":"x","calls":[{"name":"x","name":"y","arguments_json":"{}"}]}',
               '{"type":"function_call","name":"PRIVATE_SENTINEL","arguments":"{}"}',
               '{"text":"\\x41","calls":[]}', '{"text":"\\uXX00","calls":[]}',
               '{"text":"\\ud800x","calls":[]}', '{"text":"\\udc00","calls":[]}',
               '{"text":"\\ud800","calls":[]}', '{"text":"unescaped\nline","calls":[]}',
               '{"text":"unfinished\\', '{"text":"x","calls":[']
        for raw in bad:
            with self.subTest(raw=raw), self.assertRaises(ProtocolError) as error:
                decode(raw)
            self.assertEqual(str(error.exception), "Invalid named-json-v1 response")
            with self.subTest(stream=raw), self.assertRaises(ProtocolError):
                stream = TextStream()
                for char in raw:
                    stream.feed(char)
                stream.finish()

    def test_stream_is_terminal_after_failure_or_finish(self):
        stream = TextStream()
        stream.feed(envelope("done"))
        stream.finish()
        for operation in (lambda: stream.feed(" "), stream.finish):
            with self.assertRaises(ProtocolError):
                operation()
        stream = TextStream()
        with self.assertRaises(ProtocolError):
            stream.feed("plain text")
        with self.assertRaises(ProtocolError):
            stream.feed(envelope("cannot recover"))
        stream = TextStream()
        with self.assertRaises(ProtocolError):
            stream.feed(b"not a decoded provider string")
        with self.assertRaises(ProtocolError):
            stream.feed(envelope("cannot recover"))

    def test_result_content_is_deterministic_correlated_full_json_with_no_native_frames(self):
        ids = [call_id(GENERATION, i) for i in range(3)]
        self.assertEqual(ids[0], "nj1_12345678123442349234123456789abc_0")
        self.assertEqual(len(set(ids)), 3)
        self.assertEqual(ids, [call_id(GENERATION, i) for i in range(3)])
        records = [{"call_id": ids[0], "call_index": 0, "name": "first", "outcome": "completed",
                    "result": {"units": "°C", "values": [1, True, None]}},
                   {"call_id": ids[1], "call_index": 1, "name": "second", "outcome": "failed",
                    "result": {"status": "rejected", "error": "invalid_parameter", "parameter": "coordinate"}},
                   {"call_id": ids[2], "call_index": 2, "name": "write", "outcome": "uncertain",
                    "result": {"partial": {"written": 1}, "remaining": None}}]
        before = copy.deepcopy(records)
        encoded = encode_results(records)
        reordered_keys = json.loads(json.dumps(records, sort_keys=True))
        self.assertEqual(encode_results(reordered_keys), encoded)
        self.assertEqual(json.loads(encoded), {"tool_results": records})
        self.assertNotIn("tool_use_id", encoded)
        self.assertNotIn("function_call_output", encoded)
        self.assertEqual(records, before)
        for changed in ([records[0], records[0]], [{**records[0], "call_index": True}],
                        [{**records[0], "outcome": "success"}], [{**records[0], "result": float("inf")}],
                        [{**records[0], "extra": "private trace"}]):
            with self.assertRaises(ProtocolError):
                encode_results(changed)
        for identity, index in (("not-a-uuid", 0), (GENERATION, -1), (GENERATION, True), (GENERATION.upper(), 0)):
            with self.assertRaises(ProtocolError):
                call_id(identity, index)


if __name__ == "__main__":
    unittest.main()
