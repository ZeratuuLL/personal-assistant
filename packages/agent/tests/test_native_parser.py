"""Native partial output preserves the established public paragraph format."""
import json
import unittest
from packages.agent.runtimes.claude_code_local import ClaudeCodeLocal
from packages.agent.runtimes.codex_local import CodexLocal
from packages.agent.runtimes.base import Text, ToolCall, ToolResult, shown_outcome, tool_outcome

class NativeParserTests(unittest.TestCase):
    def emit(self,reader,event):
        return reader.parse(json.dumps(event))

    def test_partial_text_arrives_early_and_full_message_does_not_repeat_it(self):
        reader=ClaudeCodeLocal()
        self.emit(reader,{"type":"system","subtype":"init","session_id":"synthetic"})
        events=[
          {"type":"message_start","message":{"id":"message-1"}},
          {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}},
          {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"First"}},
          {"type":"content_block_stop","index":0},
          {"type":"content_block_start","index":1,"content_block":{"type":"text","text":""}},
          {"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":"Second"}},
          {"type":"content_block_stop","index":1}]
        outputs=[]
        for event in events:
            outputs.extend(self.emit(reader,{"type":"stream_event","event":event}))
            if event["type"]=="content_block_delta" and event["index"]==0:
                self.assertEqual(outputs,[Text("First")])
        full={"type":"assistant","message":{"id":"message-1","content":[
            {"type":"text","text":"First"},{"type":"text","text":"Second"}]}}
        self.assertEqual(self.emit(reader,full),[])
        self.assertEqual("".join(e.text for e in outputs),"First\n\nSecond\n\n")


# Result text printed for a task call, whether it is flagged as an error, and the call's outcome.
# A failed, completed or uncertain body of our tool server is kept; the CLI's own text never is.
OURS = [
    (json.dumps({"status": "ok", "data": {"rows": "x" * 200_000}}), False, "completed"),
    ('{"status":"ok","data":{"schema_version":"weather.v1"}}', False, "completed"),
    ('{"status":"error","error":"invalid_input","message":"Not accepted."}', True, "failed"),
    ('{"status":"error","error":"unknown_error","uncertain":true}', True, "uncertain"),
]
NOT_OURS = [
    ("Connection closed", True, "uncertain"),
    ("<persisted-output>\nOutput too large (58.6KB).", False, "uncertain"),
    ('{"status":"error","error":"x","message":"\n\n... [20000 characters truncated] ...\n\n"}', True, "uncertain"),
    ("Plain text", False, "uncertain"),
    ('{"status":"new"}', False, "uncertain"),
    ("[" * 100_000, False, "uncertain"),
]
RESULTS = [*((*row, json.loads(row[0])) for row in OURS), *((*row, None) for row in NOT_OURS)]


class ToolCallTests(unittest.TestCase):
    """Lines as printed by Claude Code 2.1.346 and codex-cli 0.175.0, shortened."""

    def claude(self, kind, block, **fields):
        return ClaudeCodeLocal().parse(json.dumps({"type": kind, "parent_tool_use_id": None, **fields,
                                                   "message": {"id": "msg_1", "role": kind, "content": [block]}}))

    def codex(self, kind, **fields):
        return CodexLocal().parse(json.dumps({"type": kind, "item": {
            "id": "item_2", "type": "mcp_tool_call", "server": "pa", "tool": "weather",
            "arguments": {"date": "tomorrow"}, "result": None, "error": None, "status": "in_progress", **fields}}))

    def test_claude_call(self):
        block = {"type": "tool_use", "id": "toolu_1", "name": "mcp__pa__weather", "input": {"date": "tomorrow"}}
        self.assertEqual(self.claude("assistant", block), [ToolCall("toolu_1", "weather", {"date": "tomorrow"})])
        for name in ("Bash", "mcp__pa__\ud800", None, ["mcp__pa__weather"]):
            self.assertEqual(self.claude("assistant", {**block, "name": name}), [])
        self.assertEqual(self.claude("assistant", block, parent_tool_use_id="toolu_0"), [])

    def test_an_unusable_claude_block_is_skipped_without_its_neighbours(self):
        good = {"type": "tool_use", "id": "toolu_1", "name": "mcp__pa__weather"}
        content = [{"type": "text", "text": "Before"}, {**good, "id": 7}, None, {**good, "id": "\ud800"}, {"type": "tool_use"}, good,
                   {"type": "text", "text": "After"}]
        line = {"type": "assistant", "message": {"id": ["odd"], "content": content}}
        self.assertEqual(ClaudeCodeLocal().parse(json.dumps(line)),
                         [Text("Before\n\n"), ToolCall("toolu_1", "weather", {}), Text("After\n\n")])
        for message in (None, [], {"content": None}, {"content": [{"type": "tool_result", "tool_use_id": {}}]}):
            self.assertEqual(ClaudeCodeLocal().parse(json.dumps({"type": "user", "message": message})), [])
        ok = {"type": "text", "text": '{"status":"ok"}'}
        for content in (None, 5, [ok, None], [ok, {"type": "text"}], [ok, {"type": "image", "text": ""}]):
            self.assertEqual(self.claude("user", {"type": "tool_result", "tool_use_id": "toolu_1", "content": content}),
                             [ToolResult("toolu_1", None, "uncertain")])

    def test_claude_results(self):
        for text, is_error, outcome, body in RESULTS:
            with self.subTest(text=text[:80]):
                block = {"type": "tool_result", "tool_use_id": "toolu_1",
                         **({"content": text, "is_error": True} if is_error
                            else {"content": [{"type": "text", "text": text}]})}
                self.assertEqual(self.claude("user", block), [ToolResult("toolu_1", body, outcome)])

    def test_codex_call(self):
        self.assertEqual(self.codex("item.started"), [ToolCall("item_2", "weather", {"date": "tomorrow"})])
        self.assertEqual(self.codex("item.started", arguments=None), [ToolCall("item_2", "weather", {})])
        for odd in ({"server": "other"}, {"tool": None}, {"id": 2}, {"id": "\ud800"}):
            self.assertEqual(self.codex("item.started", **odd), [])
        for item in (None, [], {}, {"type": "mcp_tool_call"}):
            self.assertEqual(CodexLocal().parse(json.dumps({"type": "item.completed", "item": item})), [])
        for result in (None, "text", {"content": 5}):
            self.assertEqual(self.codex("item.completed", status="completed", result=result),
                             [ToolResult("item_2", None, "uncertain")])
        self.assertEqual(CodexLocal().parse(json.dumps({"type": "item.completed", "item": {
            "id": "item_0", "type": "error", "message": "Code Mode is unavailable"}})), [])

    def test_codex_results(self):
        for text, is_error, outcome, body in RESULTS:
            with self.subTest(text=text[:80]):
                self.assertEqual(self.codex("item.completed", status="failed" if is_error else "completed",
                                            result={"content": [{"type": "text", "text": text}]}),
                                 [ToolResult("item_2", body, outcome)])

    def test_a_skill_load_gives_its_outcome_and_never_the_text(self):
        refused = '{"status":"rejected","error":"invalid_parameter"}'
        for text, error, outcome in (("# Weather\nAsk for a day.", False, "completed"), (refused, True, "failed"),
                                     (refused, False, "failed"), ("Connection closed", True, "uncertain"), ("", False, "uncertain")):
            with self.subTest(text=text, error=error):
                reader, content = ClaudeCodeLocal(), [{"type": "text", "text": text}]
                blocks = [{"type": "tool_use", "id": "s", "name": "mcp__pa__expand_skill_details", "input": {"name": "weather"}},
                          {"type": "tool_result", "tool_use_id": "s", "content": text if error else content, "is_error": error}]
                lines = [{"type": kind, "message": {"id": "m", "content": [block]}}
                         for kind, block in zip(("assistant", "user"), blocks)]
                self.assertEqual([item for line in lines for item in reader.parse(json.dumps(line))],
                                 [ToolCall("s", "expand_skill_details", {"name": "weather"}), ToolResult("s", None, outcome)])
                self.assertEqual(self.codex("item.completed", tool="expand_skill_details", result={"content": content},
                                            status="failed" if error else "completed"), [ToolResult("item_2", None, outcome)])
        self.assertEqual(self.codex("item.completed", tool="expand_skill_details", status="failed"),
                         [ToolResult("item_2", None, "uncertain")])

    def test_outcome_of_a_dispatched_result(self):
        for result, outcome in [
            ({"status": "error", "error": "cancelled", "uncertain": True}, "uncertain"),
            ({"status": "error", "error": "cancelled"}, "cancelled"),
            ({"status": "rejected", "error": "invalid_parameter"}, "failed"),
            ({"status": "ok"}, "completed"), ("Skill text", "completed"),
        ]:
            with self.subTest(result=result):
                self.assertEqual(tool_outcome(result), outcome)

    def test_only_a_confirmed_result_is_shown_as_a_success(self):
        for result, outcome in [({"status": "ok"}, "completed"), ({"status": "ok", "uncertain": True}, "uncertain"),
                                ({"status": "error", "error": "cancelled"}, "cancelled"), ({}, "uncertain"),
                                ({"status": "rejected"}, "failed"), ("Plain text", "uncertain"), (None, "uncertain")]:
            with self.subTest(result=result):
                self.assertEqual(shown_outcome(result), outcome)


if __name__ == "__main__":
    unittest.main()
