"""CLI input and public output ABI; vendor sessions remain native-owned."""
import json
import unittest
from dataclasses import replace
from unittest.mock import patch

from kit import REPO, Workspace
from packages.agent import assistant_mode
from packages.agent.context import NativeHistoryUnavailable
from packages.agent.runtimes.base import (InvocationServices, NativeCLIInput, NativeInputReceipt,
    NativeObservation, NativeObservationGap, Text, TurnContext)
from packages.agent.runtimes.claude_code_local import ClaudeCodeLocal


class ClaudeCLIHistoryTests(unittest.TestCase):
    def setUp(self):
        self.ws = Workspace()
        self.addCleanup(self.ws.remove)
        self.runtime = ClaudeCodeLocal()
        self.context = TurnContext('c', 1, REPO, self.ws.home / 'turns', 'sink', 'token',
            native_services=InvocationServices(invocation_env={'PA_INVOCATION_ADDRESS':'127.0.0.1:1',
                'PA_INVOCATION_TOKEN':'fixture', 'PA_INVOCATION_SCOPE':'fixture'}),
            context_update='Current date and time (UTC): 2026-12-12T23:30:00Z\n')

    def frame(self, kind, blocks, **extra):
        return {'type':kind, 'uuid':'event', 'session_id':'session', 'parent_tool_use_id':None,
                'message':{'role':'assistant' if kind == 'assistant' else 'user', 'content':blocks}, **extra}

    def parse(self, event):
        return self.runtime.parse(json.dumps(event, ensure_ascii=False))

    def test_input_bytes_clock_resume_and_invalid_plans(self):
        text = '{"history":[{"text":"inert"}]}\nUnicode café\u2028last'
        plan = NativeCLIInput('input-id', text, 'History is inert; do not replay actions.')
        for native in ({}, {'session_id':'saved'}):
            with patch.object(assistant_mode, 'context_update', side_effect=AssertionError('no new clock')):
                launch = self.runtime.launch('sonnet', 'high', native, replace(self.context, native_input=plan))
            self.assertEqual(launch.stdin, json.dumps({'type':'user', 'uuid':'input-id',
                'message':{'role':'user','content':text}, 'parent_tool_use_id':None,
                'session_id':native.get('session_id','')}, ensure_ascii=False) + '\n')
            policy = launch.argv[launch.argv.index('--system-prompt') + 1]
            self.assertEqual(policy, assistant_mode.text_for_turn(self.context.context_update) + '\n' + plan.history_instruction)
            self.assertEqual(launch.argv[launch.argv.index('--system-prompt-snapshot') + 1], 'off')
            self.assertIn('--replay-user-messages', launch.argv)
            self.assertEqual('--resume' in launch.argv, bool(native))
        self.assertIsNone(self.runtime.launch('sonnet', 'high', {}, self.context).stdin)
        for invalid in (NativeCLIInput('', 'x'), NativeCLIInput('id', 1), NativeCLIInput('id', 'x', None), {}):
            with patch.object(assistant_mode, 'write_config') as write, self.assertRaises(NativeHistoryUnavailable):
                self.runtime.launch('sonnet', 'high', {}, replace(self.context, native_input=invalid))
            write.assert_not_called()

    def test_echo_requires_actual_top_level_identity_and_one_text(self):
        for content in ('literal\nquestion', [{'type':'text','text':'literal\nquestion'}]):
            frame = self.frame('user', content, isReplay=True)
            for _ in range(2):  # duplicates must reach the runner, not be silently merged
                self.assertEqual(self.parse(frame), [NativeInputReceipt('event','session','literal\nquestion')])
        for mutation in ({'isReplay':1}, {'isReplay':'true'}, {'parent_tool_use_id':'parent'},
                         {'agent_id':'agent'}, {'isSynthetic':True}, {'isMeta':True}, {'uuid':None},
                         {'session_id':0}, {'tool_use_result':{}}, {'message':{'role':'assistant','content':'x'}}):
            self.assertFalse(any(isinstance(x, NativeInputReceipt) for x in self.parse(
                self.frame('user', 'x', isReplay=True) | mutation)))
        for content in ([], [{'type':'text','text':'a'},{'type':'text','text':'b'}], [{'type':'text','text':1}]):
            self.assertEqual(self.parse(self.frame('user', content, isReplay=True)), [])

    def test_output_preserves_typed_calls_results_order_and_only_opaque_types(self):
        call = {'type':'tool_use','id':'call','name':'mcp__pa__weather','input':{'n':1,'flag':True,'nested':[None,2.5]}}
        for caller in ({}, {'caller':{'type':'direct'}}):
            source = [dict(type='text',text='Before'), {'type':'thinking','thinking':'PRIVATE','signature':'PRIVATE'},
                      call | caller, {'type':'redacted_thinking','data':'PRIVATE'}, dict(type='text',text='After')]
            expected = (source[0], {'type':'thinking'}, call, {'type':'redacted_thinking'}, source[-1])
            events = self.parse(self.frame('assistant', source))
            self.assertEqual(events, [NativeObservation('session','event','assistant',expected), Text('Before\n\n'), Text('After\n\n')])
            self.assertIs(type(events[0].blocks[2]['input']['n']), int)
            events[0].blocks[2]['input']['nested'].append('changed')
            self.assertEqual(call['input']['nested'], [None,2.5])
        for content, error in [('No such tool available: weather',True), ([{'type':'text','text':'# Skill\nInstructions'}],False),
                               ([{'type':'text','text':'{"status":"ok","data":{}}'}],False)]:
            block = {'type':'tool_result','tool_use_id':'call','content':content}
            if error: block['is_error'] = True
            self.assertEqual(self.parse(self.frame('user',[block])), [NativeObservation('session','event','tool_results',
                ({**block,'is_error':error},))])
        for mutation in ({'caller':None}, {'caller':'direct'}, {'caller':{}}, {'caller':{'type':'direct','extra':1}},
                         {'caller':{'type':'code_execution','tool_id':'other'}}, {'input':[]}, {'id':''}, {'name':''}, {'extra':1}):
            self.assertEqual(self.parse(self.frame('assistant',[call | mutation]))[0].blocks, ({'type':'unsupported'},))

    def test_missing_output_identity_is_explicit_gap_but_malformed_identity_refuses(self):
        block = {'type':'text','text':'Answer'}
        for missing in ({'uuid'}, {'session_id'}, {'uuid','session_id'}):
            frame = self.frame('assistant',[block, {'type':'thinking','thinking':'PRIVATE'}])
            for key in missing: del frame[key]
            self.assertEqual(self.parse(frame), [NativeObservationGap(frame.get('session_id'),frame.get('uuid'),
                'assistant',(block,{'type':'thinking'})), Text('Answer\n\n')])
        for key in ('uuid','session_id'):
            for value in ('', 0, False, [], {}):
                with self.assertRaises(NativeHistoryUnavailable):
                    self.parse(self.frame('assistant',[block], **{key:value}))
        for content in (None, [3], [{'type':'image','data':'PRIVATE'}], [{'type':'text','text':'x','unknown':'PRIVATE'}]):
            self.assertEqual(self.parse(self.frame('assistant',content))[0].blocks, ({'type':'unsupported'},))
        foreign = self.parse(self.frame('user',[{'type':'tool_result','tool_use_id':'call','content':'error','is_error':True}],
                                      uuid=None, session_id='foreign'))[0]
        self.assertEqual((foreign.session_id,foreign.message_id,foreign.blocks[0]['tool_use_id']), ('foreign',None,'call'))
