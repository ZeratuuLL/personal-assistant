"""Native partial output preserves the established public paragraph format."""
import json
import unittest
from packages.agent.runtimes.claude_code_local import ClaudeCodeLocal
from packages.agent.runtimes.base import Text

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


if __name__ == "__main__":
    unittest.main()
