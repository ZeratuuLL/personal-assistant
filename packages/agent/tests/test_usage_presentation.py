"""The terminal shows durable usage unchanged, including incomplete and unknown cost."""
import contextlib
import io
import json
import subprocess
import sys
import unittest

import httpx
from kit import REPO, Server, Workspace
from packages.agent import chat
from packages.agent.context import public_history
from packages.agent.store import Store

COMPLETE = {'requests':2, 'complete':True, 'input_tokens':300, 'cache_read_tokens':20,
            'cache_write_tokens':10, 'output_tokens':40, 'reasoning_tokens':10, 'cost_usd':'0.000000001234'}


class UsagePresentationTests(unittest.TestCase):
    def test_saved_failed_cancelled_mixed_and_missing_usage_survives_reopen_without_replay(self):
        ws = Workspace()
        self.addCleanup(ws.remove)
        store = Store(ws.home)
        cid = store.create('stub-one','model','low')['id']
        cases = [('completed',COMPLETE), ('failed',{**COMPLETE,'requests':3,'complete':False,'cost_usd':None}),
                 ('cancelled',{**COMPLETE,'complete':False,'cost_usd':None}),
                 ('interrupted',{'requests':1,'input_tokens':7,'cost_usd':'0.1'}),
                 ('completed',{**COMPLETE,'cost_usd':None}), ('completed',None)]
        for turn, (status, usage) in enumerate(cases, 1):
            store.append(cid, turn, 'user', text='question', runtime='stub-one', model='model', effort='low')
            if usage is not None:
                store.append(cid, turn, 'usage', data={**usage,'input_tokens':1})
                store.append(cid, turn, 'usage', data=usage)  # cumulative, not additive
            store.append(cid, turn, 'end', status=status, next_actor='user' if status == 'completed' else 'agent',
                         **({'reply':'answer'} if status == 'completed' else {}))
        before = store.records(cid)
        expected = None
        for _ in range(2):
            server = Server(ws).start()
            try:
                read = server.read(cid)
                if expected is not None: self.assertEqual(read, expected)
                expected = read
                self.assertEqual(read['usage']['reported_turns'],5)
                self.assertEqual(read['usage']['unreported_turns'],1)
                self.assertEqual(read['usage']['totals']['input_tokens'],1207)
                self.assertFalse(read['usage']['totals']['complete'])
                self.assertIsNone(read['usage']['totals']['cost_usd'])
                result = subprocess.run([sys.executable,'-m','packages.agent.cli','chat','--port',str(server.port),
                    '--resume',cid], cwd=REPO, input='', text=True, capture_output=True, timeout=10)
                self.assertEqual(result.returncode,0,result.stderr)
                for text in ('uncached input 300', 'cost USD 1.234E-9', 'reasoning 10 (included in output)',
                             '[turn 2: observed usage; incomplete', '[turn 5: usage;', '[turn 6: usage unavailable]',
                             'reported turns 5; unreported turns 1', 'cost unknown'):
                    self.assertIn(text,result.stdout)
            finally:
                server.stop()
        self.assertEqual(store.records(cid),before)
        self.assertNotIn('cost_usd',json.dumps(public_history(before)))
        self.assertEqual(ws.invocations(),[])

    def test_streamed_terminal_prints_exact_server_accounting_after_answer(self):
        for usage in (COMPLETE, {**COMPLETE,'complete':False,'cost_usd':None}, None):
            summary = {'reported_turns':int(usage is not None),'unreported_turns':int(usage is None),'totals':usage}
            events = [('text',{'text':'answer'}), ('turn_completed',{'turn':1,'usage':usage,'conversation_usage':summary})]
            body = ''.join('event: '+name+'\ndata: '+json.dumps(data)+'\n\n' for name,data in events)
            with httpx.Client(transport=httpx.MockTransport(lambda _: httpx.Response(200,text=body)),
                              base_url='http://fixture') as client, contextlib.redirect_stdout(io.StringIO()) as out:
                self.assertTrue(chat._turn(client,'conversation','question'))
            self.assertEqual(out.getvalue(), 'answer\n'+chat._usage_line('turn 1',usage)+'\n'+
                chat._usage_line(f"conversation (reported turns {summary['reported_turns']}; unreported turns {summary['unreported_turns']})",
                                 usage,conversation=True)+'\n')
