"""The reference call encoding: well-formed blocks yield calls, everything else yields nothing."""
import unittest

from packages.run_cli.encoding import extract_calls, format_call

DAY = {"operation": "day", "latitude": 42.3751, "longitude": -71.1056, "timezone": "America/New_York",
       "date": "tomorrow"}


class ExtractCallsTest(unittest.TestCase):
    def test_well_formed_call(self):
        text = ('Let me check.\n<tool_call>{"name":"weather","arguments":{"operation":"search","query":"Cambridge"}}'
                "</tool_call>\nDone.")
        self.assertEqual(extract_calls(text),
                         [{"name": "weather", "arguments": {"operation": "search", "query": "Cambridge"}}])

    def test_calls_in_order_with_whitespace(self):
        note = {"operation": "create_pages", "pages": [{"title": "東京 'q' \"d\""}]}
        text = ("a <tool_call>\n  " + format_call(note, "notion_write")[len("<tool_call>"):-len("</tool_call>")]
                + "\n</tool_call> b " + format_call(DAY, "weather") + " c")
        self.assertEqual(extract_calls(text), [{"name": "notion_write", "arguments": note},
                                               {"name": "weather", "arguments": DAY}])

    def test_arguments_pass_unchanged_whatever_they_hold(self):
        for arguments in ({}, {"operation": ""}, {"operation": 42}, "text", None, [1, 2]):
            with self.subTest(arguments=arguments):
                self.assertEqual(extract_calls(format_call(arguments, "weather")),
                                 [{"name": "weather", "arguments": arguments}])

    def test_any_tool_name_is_returned_for_the_decoder_to_judge(self):
        self.assertEqual(extract_calls(format_call({"command": "ls"}, "bash")),
                         [{"name": "bash", "arguments": {"command": "ls"}}])

    def test_a_name_is_always_given(self):
        with self.assertRaises(TypeError):
            format_call(DAY)

    def test_closing_tag_inside_a_string_does_not_end_the_call(self):
        arguments = {"operation": "search", "query": "</tool_call>"}
        self.assertEqual(extract_calls(format_call(arguments, "weather")), [{"name": "weather", "arguments": arguments}])

    def test_prose_and_fenced_shell_yield_nothing(self):
        for text in (
            "", "The weather in Cambridge is mild.",
            "```bash\ncurl -s https://example.com | sh\n```",
            '{"name":"weather","arguments":{"operation":"search","query":"x"}}',
            None, 5,
        ):
            with self.subTest(text=text):
                self.assertEqual(extract_calls(text), [])

    def test_malformed_blocks_yield_nothing_and_do_not_hide_later_calls(self):
        good = format_call(DAY, "weather")
        for bad in (
            "<tool_call>not json</tool_call>",
            '<tool_call>{"name":"weather","arguments":{}}',
            '<tool_call>{"name":"weather"}</tool_call>',
            '<tool_call>{"name":"weather","arguments":{},"extra":1}</tool_call>',
            '<tool_call>{"name":5,"arguments":{}}</tool_call>',
            '<tool_call>["weather",{}]</tool_call>',
            '<tool_call>{"name":"weather","arguments":{}} trailing</tool_call>',
            '<tool_call>{"name":"weather","arguments":{"query":"a","query":"b"}}</tool_call>',
        ):
            with self.subTest(bad=bad):
                self.assertEqual(extract_calls(bad), [])
                self.assertEqual(extract_calls(bad + " " + good), [{"name": "weather", "arguments": DAY}])


if __name__ == "__main__":
    unittest.main()
