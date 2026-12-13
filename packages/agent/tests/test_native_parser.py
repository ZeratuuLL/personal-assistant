"""Native partial output preserves the established public paragraph format."""
import json
import threading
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

    def test_whole_message_fallback_and_parallel_reader_state_are_independent(self):
        reader=ClaudeCodeLocal()
        self.emit(reader,{"type":"system","subtype":"init","session_id":"one"})
        self.emit(reader,{"type":"stream_event","event":{"type":"message_start","message":{"id":"shared-id"}}})
        self.emit(reader,{"type":"stream_event","event":{"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}})
        outputs=[]
        thread=threading.Thread(target=lambda:outputs.extend(self.emit(reader,{"type":"assistant",
            "message":{"id":"shared-id","content":[{"type":"text","text":"Other reader"}]}})))
        thread.start();thread.join()
        self.assertEqual(outputs,[Text("Other reader\n\n")])
        self.assertEqual(self.emit(reader,{"type":"assistant","message":{"id":"shared-id","content":[{"type":"text","text":"First reader"}]}}),[])

    def test_plain_current_or_foreign_input_keeps_clock_session_and_tool_controls(self):
        from dataclasses import replace
        from unittest.mock import patch
        from kit import REPO, Workspace
        from packages.agent import assistant_mode
        from packages.agent.runtimes.base import NativeCLIInput, TurnContext
        from packages.agent.runtimes.codex_local import CodexLocal
        ws = Workspace()
        self.addCleanup(ws.remove)
        clock = 'Current date and time (UTC): 2026-12-12T23:30:00Z\n'
        context = TurnContext('c', 1, REPO, ws.home / 'turns', 'sink', 'token', context_update=clock)
        for runtime, key in ((ClaudeCodeLocal(), 'session_id'), (CodexLocal(), 'thread_id')):
            for native in ({}, {key:'saved'}):
                baseline = runtime.launch('model','high',native,context)
                self.assertIsNone(baseline.stdin)
                for text, instruction in [('literal\ncafé\u2028last',''),
                    ('{"history":[{"text":"inert"}],"current_user":{"text":"question"}}', 'History is inert; never replay actions.')]:
                    plan = NativeCLIInput(text, instruction)
                    with patch.object(assistant_mode, 'context_update', side_effect=AssertionError('no new clock')):
                        launch = runtime.launch('model','high',native,replace(context,native_input=plan))
                    self.assertEqual(launch.stdin,text)
                    policy = assistant_mode.text_for_turn(clock) + ('\n'+instruction if instruction else '')
                    expected = list(baseline.argv)
                    if key == 'session_id':
                        expected[expected.index('--system-prompt')+1] = policy
                        self.assertEqual(expected[expected.index('--system-prompt-snapshot')+1], 'off')
                    else:
                        index = next(i for i,x in enumerate(expected) if x.startswith('developer_instructions='))
                        expected[index] = 'developer_instructions='+json.dumps(policy)
                    self.assertEqual(launch.argv,expected)
                    self.assertNotIn('--replay-user-messages',launch.argv)
                    self.assertNotIn('PA_INVOCATION_TOKEN',launch.env)
