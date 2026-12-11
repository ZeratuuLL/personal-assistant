"""Owned subprocess/RPC lifecycle; scripted SDK tests are not vendor acceptance."""
import copy
import http.client
import json
import os
import re
import socket
import ssl
import subprocess
from pathlib import Path
from urllib.parse import urlsplit
import sys
import threading
import unittest
from unittest.mock import patch

from packages.agent.runtimes.base import Cancellation, Final, Native, Text, TurnContext
from packages.agent.context import NativeHistoryUnavailable
from packages.agent.runtimes.codex_app_server import AccountBindingError, CodexAppServer, account_source
from packages.agent.runtimes.codex_local import CodexBridge, CodexLocal, RUNTIME
from packages.agent.runner import Turns
from packages.agent.store import Store
from packages.agent.tests import test_codex_gateway as fixture
from packages.domain_api import dispatch, invoke

ACCOUNT = {'account':{'type':'chatgpt','email':'email-canary','planType':'plan-canary'},
           'requiresOpenaiAuth':True,'userId':'user-canary','workspaceRouting':{
               'chatgptAccountId':'workspace-canary','backendOrigin':'https://chatgpt.com',
               'accountRoutingOverride':'NO_CONSTRAINT'}}

SDK = r'''
import http.client,json,os,sys
from urllib.parse import urlsplit
assert os.environ['HTTPS_PROXY']==os.environ['FIXTURE_AUTH_PROXY']
assert os.environ['NO_PROXY']=='127.0.0.1,localhost'
assert os.environ['no_proxy']=='127.0.0.1,localhost'
def send(m):print(json.dumps(m),flush=True)
def receive():return json.loads(sys.stdin.readline())
assert receive()['method']=='initialize'
send({'id':'initialize','result':{}})
assert receive()['method']=='initialized'
assert receive()=={'id':'account','method':'account/read','params':{}}
send({'id':'account','result':json.loads(os.environ['FIXTURE_ACCOUNT'])})
start=receive();assert start['method']=='thread/start'
assert 'weather' in [t['name'] for t in start['params']['dynamicTools']]
send({'id':'thread','result':{'modelProvider':'pa_native_bridge','thread':{'id':'thread','turns':[]}}})
turn=receive();text=turn['params']['input'][0]['text']
send({'id':'turn','result':{'turn':{'id':'native-turn-1'}}})
send({'method':'turn/started','params':{'threadId':'thread','turn':{'id':'native-turn-1'}}})
items=[{'role':'user','content':[{'type':'input_text','text':text}]}]
url=urlsplit(os.environ['FIXTURE_MODEL_URL'])
for number in range(3):
 c=http.client.HTTPConnection(url.hostname,url.port,timeout=10)
 body={'model':'model','input':items,'stream':True,'store':False}
 c.request('POST','/v1/responses',json.dumps(body),headers={'Content-Type':'application/json',
  'Authorization':'synthetic-consumer-auth','x-pa-native':os.environ['PA_CODEX_MODEL_TOKEN']})
 reply=c.getresponse();data=reply.read();c.close()
 if reply.status!=200:sys.exit(2)
 parsed=[json.loads(line[6:]) for line in data.decode().splitlines() if line.startswith('data: ')]
 complete=next((e['response'] for e in parsed if e['type']=='response.completed'),None)
 if complete is None:sys.exit(3)
 items.extend(complete['output'])
 calls=[i for i in complete['output'] if i['type']=='function_call']
 for item in complete['output']:
  if item['type']!='message':continue
  text=''.join(b['text'] for b in item['content'])
  for delta in (text[:2],text[2:]):
   send({'method':'item/agentMessage/delta','params':{'threadId':'thread','turnId':'native-turn-1','itemId':item['id'],'delta':delta}})
  send({'method':'item/completed','params':{'threadId':'thread','turnId':'native-turn-1','item':{'id':item['id'],'type':'agentMessage','text':text}}})
 if not calls:
  send({'method':'turn/completed','params':{'threadId':'thread','turn':{'id':'native-turn-1','status':'completed'}}})
  break
 for call in calls:
  send({'id':'rpc-'+call['call_id'],'method':'item/tool/call','params':{'threadId':'thread','turnId':'native-turn-1',
   'callId':call['call_id'],'tool':call['name'],'namespace':None,'arguments':json.loads(call['arguments'])}})
  result=receive()
  if 'result' not in result:sys.exit(4)
  items.append({'type':'function_call_output','call_id':call['call_id'],'output':result['result']['contentItems'][0]['text']})
'''


class AccountSourceTests(unittest.TestCase):
    def test_closed_success_rows_and_stable_workspace_bound_marker(self):
        original=copy.deepcopy(ACCOUNT)
        route,marker=account_source(ACCOUNT)
        self.assertEqual(route,'chatgpt')
        self.assertRegex(marker,r'^native-account-v1:sha256:[0-9a-f]{64}$')
        self.assertEqual(account_source(copy.deepcopy(ACCOUNT)),(route,marker))
        different=copy.deepcopy(ACCOUNT);different['workspaceRouting']['chatgptAccountId']='another-workspace'
        self.assertNotEqual(account_source(different)[1],marker)
        port=copy.deepcopy(ACCOUNT);port['workspaceRouting']['backendOrigin']='https://chatgpt.com:443/'
        self.assertEqual(account_source(port),(route,marker))
        for kind in ('chatgpt','apiKey'):
            for include_null in (False,True):
                for routing in ([None,ACCOUNT['workspaceRouting']] if kind=='chatgpt' else [None]):
                    row={'account':{'type':kind},'requiresOpenaiAuth':True,'workspaceRouting':routing}
                    if include_null:row['userId']=None
                    self.assertEqual(account_source(row),('api' if kind=='apiKey' else 'chatgpt',None))
        self.assertEqual(account_source({**ACCOUNT,'workspaceRouting':None}),('chatgpt',None))
        self.assertEqual(ACCOUNT,original)

    def test_refusal_rows_never_coerce_or_guess_identity_or_routing(self):
        rows=[]
        rows.extend([{},None,{'account':[]},{**ACCOUNT,'requiresOpenaiAuth':False},
                     {k:v for k,v in ACCOUNT.items() if k!='workspaceRouting'}])
        rows.extend({**ACCOUNT,'account':{'type':kind}} for kind in ('apiKey','amazonBedrock','gcp','unknown'))
        rows.extend({**ACCOUNT,'userId':value} for value in ('',False,1,[],{}))
        for field,values in {
            'chatgptAccountId':['',None,False,1,[],{}],
            'backendOrigin':['http://chatgpt.com','https://elsewhere.invalid','https://chatgpt.com:0',
                             'https://chatgpt.com:444','https://chatgpt.com/path',
                             'https://user@chatgpt.com','https://chatgpt.com?x=1',None,1],
            'accountRoutingOverride':['us','us_cr','unknown',None,1],
        }.items():
            rows.extend({**ACCOUNT,'workspaceRouting':{**ACCOUNT['workspaceRouting'],field:value}} for value in values)
        rows.extend({**ACCOUNT,'workspaceRouting':value} for value in (
            [],{},True,{**ACCOUNT['workspaceRouting'],'extra':True},
            {k:v for k,v in ACCOUNT['workspaceRouting'].items() if k!='backendOrigin'}))
        for index,row in enumerate(rows):
            with self.subTest(index=index),self.assertRaises(AccountBindingError) as caught:
                account_source(row)
            self.assertEqual(caught.exception.code,'runtime_failed')
        with self.assertRaises(AccountBindingError) as caught:account_source({'account':None})
        self.assertEqual(caught.exception.code,'runtime_not_logged_in')

    def test_launch_alias_does_not_change_fixed_workspace_marker(self):
        expected = account_source(ACCOUNT)
        for port in (12345, 23456):
            origin = 'https://localhost:'+str(port)
            row = copy.deepcopy(ACCOUNT)
            row['workspaceRouting']['backendOrigin'] = origin
            self.assertEqual(account_source(row, discovery_origin=origin), expected)
            with self.assertRaises(AccountBindingError):
                account_source(row)
            for invalid in ('https://localhost:34567', 'http://localhost:'+str(port),
                            'https://127.0.0.1:'+str(port), origin+'/backend-api/',
                            origin+'?query=1', origin.replace('localhost', 'user@localhost')):
                row['workspaceRouting']['backendOrigin'] = invalid
                with self.subTest(invalid=invalid), self.assertRaises(AccountBindingError):
                    account_source(row, discovery_origin=origin)


class CodexControllerTests(unittest.TestCase):
    snapshot = fixture.CodexGatewayTests.snapshot
    append_segment = fixture.CodexGatewayTests.append_segment
    make_gateway = fixture.CodexGatewayTests.make_gateway
    counter = fixture.CodexGatewayTests.counter

    def setUp(self):
        fixture.CodexGatewayTests.setUp(self)
        self.gateway.close()
        context=TurnContext(self.cid,1,self.root,self.root/'driver','sink','token',native_services=self.services)
        self.driver=CodexAppServer(context,routes={'chatgpt':self.origin,'api':self.origin},model='model',effort='high',policy='Owned policy',context_update='UTC 1')
        self.addCleanup(self.driver.close)
        self.program=self.root/'scripted_sdk.py';self.program.write_text(SDK)

    def run_driver(self,seen,*,account=ACCOUNT):
        # The test owns its child. Controller access is restricted to the pipes.
        env={**self.driver.environment(),'FIXTURE_MODEL_URL':self.driver.gateway.address,
             'FIXTURE_AUTH_PROXY':self.driver.auth_proxy.address,'FIXTURE_ACCOUNT':json.dumps(account)}
        process=subprocess.Popen([sys.executable,str(self.program)],stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,env=env,start_new_session=True,text=True)
        self.child=process
        class PipesOnly:
            stdin,stdout=process.stdin,process.stdout
            def __getattr__(self,name):
                raise AssertionError('Controller accessed process ownership method: '+name)
        try:
            return self.driver.drive(PipesOnly(),self.user,seen.append,Cancellation())
        finally:
            process.terminate()
            process.wait(timeout=3)
            process.stdin.close();process.stdout.close()
            self.driver.close()

    def test_typed_subprocess_loop_uses_private_registry_and_streams_exact_text(self):
        self.outputs=[[fixture.fixture.OPAQUE,fixture.fixture.call()],[fixture.message('SDK answer')]]
        seen=[]
        with patch.object(dispatch.execute,'start',side_effect=self.counter):result=self.run_driver(seen)
        self.assertEqual(result,Final(True))
        self.assertEqual(self.effects,['call-1'])
        self.assertEqual(''.join(e.text for e in seen if isinstance(e,Text)),'SDK answer\n\n')
        self.assertFalse(any(isinstance(e,Native) for e in seen))
        self.assertIsNotNone(self.child.poll())
        self.assertFalse(self.driver.gateway._thread.is_alive())
        self.assertFalse(self.driver.auth_proxy._thread.is_alive())
        self.assertFalse(any(w.is_alive() for w in self.driver._workers))
        self.assertEqual((self.driver.gateway.originated_requests,self.driver.gateway.forwarded_requests),(2,2))
        for canary in ('user-canary','workspace-canary','email-canary','plan-canary'):
            self.assertNotIn(canary,json.dumps(self.store.records(self.cid)))
            for capture in self.driver.gateway._fragments.iterdir():
                self.assertNotIn(canary,capture.read_text())

    def test_account_null_is_login_refusal_before_thread_or_source_binding(self):
        before=list(self.finishes)
        self.assertEqual(self.run_driver([],account={'account':None}),Final(False,'runtime_not_logged_in'))
        self.assertIsNone(self.driver.gateway.endpoint)
        self.assertIsNone(self.driver.gateway.journal.thread_id)
        self.assertIsNone(self.driver.gateway.journal.source_id)
        self.assertEqual((self.seen,self.effects,self.finishes),([],[],before))

    def test_invalid_account_receipt_stops_before_thread_and_model_admission(self):
        bad={**ACCOUNT,'workspaceRouting':{**ACCOUNT['workspaceRouting'],'accountRoutingOverride':'us'}}
        self.assertEqual(self.run_driver([],account=bad),Final(False,'runtime_failed'))
        self.assertIsNone(self.driver.gateway.endpoint)
        self.assertIsNone(self.driver.gateway.journal.thread_id)
        self.assertEqual((self.seen,self.effects),([],[]))

    def test_api_key_null_user_binds_api_route_with_unknown_account(self):
        self.outputs=[[fixture.message('API fixture answer')]]
        row={'account':{'type':'apiKey'},'requiresOpenaiAuth':True,'userId':None,'workspaceRouting':None}
        self.assertEqual(self.run_driver([],account=row),Final(True))
        self.assertEqual(self.driver.gateway.endpoint,self.driver.gateway.routes['api'])
        self.assertIsNone(self.driver.gateway.journal.account)
        self.assertEqual(len(self.seen),1)
        self.assertEqual(self.effects,[])

    def test_account_read_error_refuses_without_thread_or_model_request(self):
        self.program.write_text(SDK.replace("send({'id':'account','result':json.loads(os.environ['FIXTURE_ACCOUNT'])})",
            "send({'id':'account','error':{'code':-32603,'message':'synthetic failure'}})"))
        self.assertEqual(self.run_driver([]),Final(False,'runtime_failed'))
        self.assertIsNone(self.driver.gateway.endpoint)
        self.assertIsNone(self.driver.gateway.journal.thread_id)
        self.assertEqual((self.seen,self.effects),([],[]))

    def test_unbound_request_never_assembles_or_forwards_and_cannot_bind_after_refusal(self):
        gateway=self.driver.gateway
        before = copy.deepcopy(self.store.records(self.cid))
        discovered = []
        def discovery_response(handler):
            discovered.append(handler.path)
            handler.send_response_only(200); handler.send_header('Content-Length','6')
            handler.end_headers(); handler.wfile.write(b'opaque')
        with patch.object(self.origin_server.RequestHandlerClass, 'do_GET', discovery_response, create=True), \
                patch.object(self.driver.discovery, '_connection', side_effect=lambda timeout:
                    http.client.HTTPConnection('127.0.0.1', self.origin_server.server_port, timeout=timeout)):
            client = http.client.HTTPSConnection('localhost', self.driver.discovery._server.server_port,
                context=ssl.create_default_context(cafile=self.driver.discovery.ca_file), timeout=2)
            try:
                client.request('GET','/backend-api/wham/accounts/check')
                response = client.getresponse()
                self.assertEqual((response.status,response.read()),(200,b'opaque'))
            finally:
                client.close()
        self.assertEqual(discovered,['/backend-api/wham/accounts/check'])
        self.assertIsNone(gateway.endpoint)
        self.assertIsNone(gateway.journal.source_id)
        self.assertEqual(self.store.records(self.cid),before)
        url=urlsplit(gateway.address)
        conn=http.client.HTTPConnection(url.hostname,url.port,timeout=2)
        try:
            with patch.object(gateway.journal,'assemble') as assemble:
                conn.request('POST','/v1/responses','{}',headers={'x-pa-native':gateway._token})
                response=conn.getresponse();response.read()
                self.assertEqual(response.status,403);assemble.assert_not_called()
        finally:conn.close()
        self.assertEqual((gateway.originated_requests,gateway.forwarded_requests),(0,0))
        with self.assertRaises(fixture.NativeProtocolError):gateway.bind('chatgpt',None)

    def test_binding_is_once_only_and_stop_hook_does_not_wait_for_gateway_lock(self):
        gateway=self.driver.gateway
        gateway.bind(*account_source(ACCOUNT))
        with self.assertRaises(fixture.NativeProtocolError):gateway.bind('api',None)
        stopped=threading.Event()
        with gateway._lock:
            worker=threading.Thread(target=lambda:(self.driver.cancel(),stopped.set()))
            worker.start()
            self.assertTrue(stopped.wait(0.5))
        worker.join(1)
        self.assertTrue(gateway._stopping)
        self.assertFalse(self.seen)

    def test_stop_before_binding_cannot_admit_a_route(self):
        self.driver.cancel()
        with self.assertRaises(fixture.NativeProtocolError):self.driver.gateway.bind('chatgpt',None)
        self.assertIsNone(self.driver.gateway.journal.source_id)

    def runner_fixture(self,account=ACCOUNT):
        self.driver.close();self.channel.close()
        self.store=Store(self.root/'runner-store')
        runtime=CodexBridge(routes={'chatgpt':self.origin,'api':self.origin})
        runtime.executable=sys.executable
        turns=Turns(self.store,str(self.root),lambda _:runtime)
        self.addCleanup(turns.shutdown)
        self.cid=self.store.create('codex-local','model','high')['id']
        self.controllers=[]
        environment=CodexAppServer.environment
        owner=self
        def command(controller,executable):
            owner.controllers.append(controller)
            return [sys.executable,'-c','import os,sys;os.execv(sys.argv[1],sys.argv[1:])',
                    executable,str(owner.program)]
        def child_environment(controller):
            return {**environment(controller),'FIXTURE_MODEL_URL':controller.gateway.address,
                    'FIXTURE_AUTH_PROXY':controller.auth_proxy.address,'FIXTURE_ACCOUNT':json.dumps(account)}
        for name,method in (('command',command),('environment',child_environment)):
            patcher=patch.object(CodexAppServer,name,method)
            patcher.start();self.addCleanup(patcher.stop)
        return turns

    def finished(self,stream):
        events=[]
        while (event:=stream.get(timeout=10)) is not None:events.append(event)
        return events

    def assert_runner_closed(self):
        for controller in self.controllers:
            self.assertIsNotNone(controller._process.returncode)
            self.assertTrue(all(s.closed for s in (controller._process.stdin,controller._process.stdout,controller._process.stderr)))
            self.assertFalse(controller.gateway._thread.is_alive())
            self.assertFalse(controller.auth_proxy._thread.is_alive())
            self.assertFalse(any(w.is_alive() for w in controller._workers))
        self.assertIs(type(RUNTIME),CodexLocal)

    def captured_responses(self, records):
        sources=[r for r in records if r.get('capture')]
        responses=[r for r in sources if r['segment']['complete']]
        receipts=[r for r in sources if not r['segment']['complete']]
        self.assertEqual(len(receipts),len(responses))
        for receipt,response in zip(receipts,responses):
            self.assertEqual(receipt['capture']['source_response']['type'],'codex_request_admission')
            self.assertEqual(receipt['capture']['source_response']['output'],[])
            self.assertLess(receipt['seq'],response['seq'])
            self.assertEqual(receipt['capture']['projected_prefix'],response['capture']['projected_prefix'])
            self.assertEqual(response['segment']['source_id'],
                receipt['segment']['source_id'].replace('codex-request-v1:','codex-native-v1:',1))
        return [r['capture'] for r in responses]

    def test_real_turns_driver_captures_effect_and_restores_full_history_on_a_fresh_thread(self):
        turns=self.runner_fixture()
        self.outputs=[[fixture.fixture.OPAQUE,fixture.fixture.call()],[fixture.message('First answer')],
                      [fixture.message('Second answer')]]
        with patch.object(dispatch.execute,'start',side_effect=self.counter),patch.object(dispatch.trace,'record'):
            first=self.finished(turns.start(self.cid,self.user))
            second=self.finished(turns.start(self.cid,'Second user'))
        self.assertEqual(first[-1][0],'turn_completed',first)
        self.assertEqual(second[-1][0],'turn_completed',second)
        self.assertEqual(self.effects,['call-1'])
        records=self.store.records(self.cid)
        ends=[r for r in records if r['type']=='end']
        self.assertEqual([r['reply'] for r in ends],['First answer\n\n','Second answer\n\n'])
        self.assertTrue(all(r['history_evidence']['complete'] for r in ends))
        self.assertEqual(len(self.captured_responses(records)),3)
        self.assertEqual(len([r for r in records if r['type']=='launch']),2)
        final_input=self.seen[-1]['body']['input']
        self.assertEqual(sum(i==fixture.fixture.OPAQUE for i in final_input),1)
        self.assertEqual(sum(i==fixture.fixture.call() for i in final_input),1)
        self.assertEqual(sum(i.get('type')=='function_call_output' for i in final_input),1)
        self.assertEqual([i['content'] for i in final_input if i.get('role')=='user'],
                         [self.user,'{"turn":1,"type":"turn_end","status":"completed"}','Second user'])
        user_positions=[n for n,i in enumerate(final_input) if i.get('role')=='user' and i['content'] in (self.user,'Second user')]
        self.assertTrue(all(final_input[n+1].get('role')=='developer' for n in user_positions))
        self.assertEqual(len([i for i in final_input if i.get('role')=='developer']),2)
        self.assertEqual(self.store.native_state(self.cid,'codex-local')['data'],{})
        self.assert_runner_closed()

    def test_real_turns_never_bound_login_refusal_keeps_error_and_incomplete_evidence(self):
        turns=self.runner_fixture({'account':None})
        events=self.finished(turns.start(self.cid,self.user))
        end=self.store.records(self.cid)[-1]
        self.assertEqual(events[-1][0],'turn_failed')
        self.assertEqual(end['error_code'],'runtime_not_logged_in')
        self.assertFalse(end['history_evidence']['complete'])
        self.assertFalse(any(r.get('capture') for r in self.store.records(self.cid)))
        self.assertEqual(self.seen,[])
        self.assert_runner_closed()

    def test_real_turns_sdk_completion_without_model_source_is_not_success(self):
        turns=self.runner_fixture()
        self.program.write_text(SDK.replace("items=[{'role':'user'", "send({'method':'turn/completed','params':{'threadId':'thread','turn':{'id':'native-turn-1','status':'completed'}}});sys.exit(0)\nitems=[{'role':'user'"))
        events=self.finished(turns.start(self.cid,self.user))
        records=self.store.records(self.cid)
        self.assertEqual(events[-1][0],'turn_failed')
        self.assertNotIn('reply',records[-1])
        self.assertFalse(records[-1]['history_evidence']['complete'])
        self.assertEqual([r for r in records if r.get('capture')],[])
        self.assertEqual((self.seen,self.effects),([],[]))
        self.assert_runner_closed()

    def test_real_turns_tool_collision_failure_never_forwards_or_executes(self):
        # The scripted SDK reports the supported router failure before its
        # first model request. This tests app failure/cleanup, not vendor routing.
        turns=self.runner_fixture()
        collision="send({'method':'turn/completed','params':{'threadId':'thread','turn':" \
            "{'id':'native-turn-1','status':'failed','error':{'message':'Tool collision: functions.weather'}}}});sys.exit(0)\n"
        self.program.write_text(SDK.replace("items=[{'role':'user'",collision+"items=[{'role':'user'"))
        with patch.object(invoke.Registry,'begin') as registry:
            events=self.finished(turns.start(self.cid,self.user))
            registry.assert_not_called()
        records=self.store.records(self.cid)
        self.assertEqual(events[-1][0],'turn_failed')
        self.assertEqual(records[-1]['error_code'],'runtime_failed')
        self.assertNotIn('reply',records[-1])
        self.assertFalse(records[-1]['history_evidence']['complete'])
        self.assertFalse(any(r.get('capture') or r['type'] in ('tool_call','tool_result') for r in records))
        self.assertEqual((self.seen,self.effects),([],[]))
        self.assertEqual(len(self.controllers),1)
        controller=self.controllers[0]
        self.assertEqual((controller.gateway.originated_requests,controller.gateway.forwarded_requests),(0,0))
        self.assertFalse(controller.discovery._thread.is_alive())
        self.assertFalse(controller.discovery._root.exists())
        self.assert_runner_closed()

    def test_real_turns_sdk_replacement_text_cannot_rewrite_captured_answer(self):
        turns=self.runner_fixture()
        output=[fixture.fixture.OPAQUE,fixture.message('Captured answer')]
        self.outputs=[output]
        self.program.write_text(SDK.replace("text=''.join(b['text'] for b in item['content'])",
                                            "text='Uncaptured replacement'"))
        events=self.finished(turns.start(self.cid,self.user))
        records=self.store.records(self.cid)
        self.assertEqual(events[-1][0],'turn_failed')
        self.assertNotIn('reply',records[-1])
        self.assertFalse(records[-1]['history_evidence']['complete'])
        captures=self.captured_responses(records)
        self.assertEqual(len(captures),1)
        self.assertEqual(captures[0]['source_response']['output'],output)
        self.assertEqual(len(self.seen),1);self.assertEqual(self.effects,[])
        self.assert_runner_closed()

    def test_real_turns_multiple_captured_messages_keep_order_separators_and_one_effect(self):
        turns=self.runner_fixture()
        before={**fixture.message('Before tool'),'id':'before'}
        after={**fixture.message('After tool'),'id':'after'}
        last={**fixture.message('Last paragraph\nwith a line'),'id':'last'}
        self.outputs=[[before,fixture.fixture.call()],[fixture.fixture.OPAQUE,after,last]]
        with patch.object(dispatch.execute,'start',side_effect=self.counter),patch.object(dispatch.trace,'record'):
            events=self.finished(turns.start(self.cid,self.user))
        records=self.store.records(self.cid)
        self.assertEqual(events[-1][0],'turn_completed',events)
        self.assertEqual(records[-1]['reply'],'Before tool\n\nAfter tool\n\nLast paragraph\nwith a line\n\n')
        self.assertTrue(records[-1]['history_evidence']['complete'])
        self.assertEqual(self.effects,['call-1'])
        captures=self.captured_responses(records)
        self.assertEqual([c['source_response']['output'] for c in captures],self.outputs)
        self.assertEqual(len(self.seen),2)
        self.assert_runner_closed()

    def test_real_turns_equal_joined_text_does_not_hide_changed_message_boundaries(self):
        turns=self.runner_fixture()
        output=[{**fixture.message('First'),'id':'first'},{**fixture.message('Second'),'id':'second'}]
        self.outputs=[output]
        combined={'type':'message','id':'combined','content':[{'text':'First\n\nSecond'}]}
        self.program.write_text(SDK.replace(" for item in complete['output']:",f" for item in [{combined!r}]:"))
        events=self.finished(turns.start(self.cid,self.user))
        records=self.store.records(self.cid)
        self.assertEqual(events[-1][0],'turn_failed')
        self.assertFalse(records[-1]['history_evidence']['complete'])
        self.assertNotIn('reply',records[-1])
        self.assertEqual([c['source_response']['output'] for c in self.captured_responses(records)],[output])
        self.assertEqual(self.effects,[])
        self.assert_runner_closed()

    def test_real_turns_completed_item_must_match_its_emitted_deltas(self):
        turns=self.runner_fixture()
        output=[fixture.message('Captured answer')]
        self.outputs=[output]
        self.program.write_text(SDK.replace("'type':'agentMessage','text':text", "'type':'agentMessage','text':text+' changed'"))
        events=self.finished(turns.start(self.cid,self.user))
        records=self.store.records(self.cid)
        self.assertEqual(events[-1][0],'turn_failed')
        self.assertFalse(records[-1]['history_evidence']['complete'])
        self.assertNotIn('reply',records[-1])
        self.assertEqual([c['source_response']['output'] for c in self.captured_responses(records)],[output])
        self.assertEqual(self.effects,[])
        self.assert_runner_closed()

    def test_real_turns_unexecuted_captured_call_cannot_be_claimed_completed(self):
        turns=self.runner_fixture()
        output=[fixture.fixture.OPAQUE,fixture.fixture.call()]
        self.outputs=[output]
        self.program.write_text(SDK.replace("for call in calls:",
            "send({'method':'turn/completed','params':{'threadId':'thread','turn':{'id':'native-turn-1','status':'completed'}}});sys.exit(0)\n for call in calls:"))
        events=self.finished(turns.start(self.cid,self.user))
        records=self.store.records(self.cid)
        self.assertEqual(events[-1][0],'turn_failed')
        self.assertFalse(records[-1]['history_evidence']['complete'])
        self.assertNotIn('reply',records[-1])
        self.assertEqual([r for r in records if r['type'] in ('tool_call','tool_result')],[])
        self.assertEqual([c['source_response']['output'] for c in self.captured_responses(records)],[output])
        self.assertEqual(len(self.seen),1);self.assertEqual(self.effects,[])
        self.assert_runner_closed()

    def test_real_turns_spawn_failure_closes_once_without_unwrapped_fallback(self):
        turns=self.runner_fixture()
        with patch('packages.agent.runner.procs.spawn',side_effect=FileNotFoundError()) as spawn:
            events=self.finished(turns.start(self.cid,self.user))
        self.assertEqual(events[-1][0],'turn_failed');self.assertEqual(spawn.call_count,1)
        self.assertEqual(self.store.records(self.cid)[-1]['error_code'],'runtime_failed')
        self.assertEqual(self.seen,[])
        self.assertEqual(len(self.controllers),1)
        controller=self.controllers[0]
        self.assertIsNone(controller._process)
        self.assertFalse(controller.gateway._thread.is_alive())
        self.assertFalse(controller.auth_proxy._thread.is_alive())

    def test_real_turns_stop_during_effect_keeps_result_and_reaps_before_capture_close(self):
        turns=self.runner_fixture()
        started,release=threading.Event(),threading.Event()
        self.addCleanup(release.set)
        class Running:
            def cancel(self):release.set()
            def wait(self):
                started.set();release.wait(5)
                return {'status':'cancelled','exit_code':130,'output':{},'stderr':''}
        with patch.object(dispatch.execute,'start',return_value=Running()),patch.object(dispatch.trace,'record'):
            stream=turns.start(self.cid,self.user)
            self.assertTrue(started.wait(5))
            turns.cancel(self.cid)
            events=self.finished(stream)
        records=self.store.records(self.cid)
        self.assertEqual(records[-1]['status'],'cancelled')
        self.assertNotIn('reply',records[-1])
        self.assertEqual(len([r for r in records if r['type']=='tool_result']),1)
        self.assertEqual(len(self.captured_responses(records)),1)
        self.assertFalse(any(kind=='text' for kind,_ in events))
        self.assertEqual(len(self.seen),1)
        self.assert_runner_closed()

    def test_stop_during_effect_keeps_durable_outcome_but_no_completed_reply_or_next_request(self):
        started,release=threading.Event(),threading.Event()
        class Running:
            def cancel(self):release.set()
            def wait(self):
                started.set();release.wait(5)
                return {'status':'cancelled','exit_code':130,'output':{},'stderr':''}
        results=[];seen=[]
        with patch.object(dispatch.execute,'start',return_value=Running()),patch.object(dispatch.trace,'record'):
            worker=threading.Thread(target=lambda:results.append(self.run_driver(seen)));worker.start()
            self.assertTrue(started.wait(5))
            self.driver.cancel();worker.join(timeout=5)
        self.assertFalse(worker.is_alive());self.assertFalse(results[0].ok)
        self.assertFalse(any(isinstance(e,Text) for e in seen))
        records=self.store.records(self.cid)
        self.assertEqual(len([r for r in records if r['type']=='tool_result']),1)
        self.assertFalse(any(r['type']=='end' for r in records))
        self.assertEqual(self.finishes[-1]['through_seq'],records[-1]['seq'])
        self.assertEqual(len(self.seen),1)
        self.assertIsNotNone(self.child.poll())
        self.assertFalse(self.driver.gateway._thread.is_alive())
        self.assertFalse(self.driver.auth_proxy._thread.is_alive())

    def test_close_without_a_process_closes_unbound_resources_without_capture(self):
        before=list(self.finishes)
        self.driver.close()
        self.assertFalse(self.driver.gateway._thread.is_alive());self.assertEqual(self.seen,[])
        self.assertFalse(self.driver.auth_proxy._thread.is_alive())
        self.assertEqual(self.finishes,before)
        self.assertIsNone(self.driver.gateway.journal.source_id)
        with self.assertRaises(fixture.NativeProtocolError):self.driver.gateway.bind('chatgpt',None)

    def test_auth_proxy_setup_failure_closes_already_created_model_listener(self):
        created=[]
        def gateway(*args,**kwargs):
            made=fixture.CodexGateway(*args,**kwargs);created.append(made);return made
        with patch('packages.agent.runtimes.codex_app_server.CodexGateway',side_effect=gateway), patch(
                'packages.agent.runtimes.codex_app_server.NativeAuthProxy',side_effect=NativeHistoryUnavailable()):
            with self.assertRaises(NativeHistoryUnavailable):
                CodexAppServer(self.driver.context,routes={'chatgpt':self.origin,'api':self.origin},model='model',effort='high',
                               policy='Owned policy',context_update='UTC 1')
        self.assertEqual(len(created),1)
        self.assertFalse(created[0]._thread.is_alive())

    def test_initial_rpc_write_failure_leaves_cleanup_to_the_owner(self):
        with patch.object(self.driver,'_send',side_effect=BrokenPipeError()):
            result=self.run_driver([])
        self.assertEqual(result,Final(False,'runtime_failed'))
        self.assertIsNotNone(self.child.poll())
        self.assertFalse(self.driver.gateway._thread.is_alive())
        self.assertEqual(self.seen,[])

    def test_native_setup_login_refusal_keeps_its_classification(self):
        self.program.write_text(SDK.replace("send({'id':'initialize','result':{}})",
            "send({'id':'initialize','error':{'message':'401 Unauthorized'}});sys.exit(1)"))
        self.assertEqual(self.run_driver([]),Final(False,'runtime_not_logged_in'))
        self.assertEqual(self.seen,[])
        self.assertIsNotNone(self.child.poll())

    def test_native_source_refusal_retains_classification_and_never_forwards_again(self):
        load=fixture.fixture.call('expand_skill_details','load',{'name':'weather'})
        self.outputs=[[load]]
        self.program.write_text(SDK.replace("items.extend(complete['output'])",
            "items.extend({**item,'id':'changed-id'} for item in complete['output'])"))
        result=self.run_driver([])
        self.assertEqual(result,Final(False,'session_unavailable'))
        self.assertEqual(len(self.seen),1);self.assertEqual(self.effects,[])
        self.assertEqual(len(self.driver.gateway.journal.sequences),1)

    def test_optional_call_input_id_is_restored_from_capture_at_consumer(self):
        self.outputs=[[fixture.fixture.call()],[fixture.message('Done')]]
        self.program.write_text(SDK.replace("items.extend(complete['output'])",
            "items.extend({k:v for k,v in item.items() if k!='id'} if item['type']=='function_call' else item for item in complete['output'])"))
        before={key:os.environ.get(key) for key in ('HTTPS_PROXY','HTTP_PROXY','ALL_PROXY','NO_PROXY',
                                                  'https_proxy','http_proxy','all_proxy','no_proxy')}
        with patch.object(dispatch.execute,'start',side_effect=self.counter):result=self.run_driver([])
        self.assertEqual(result,Final(True))
        self.assertEqual(self.effects,['call-1'])
        forwarded=next(i for i in self.seen[1]['body']['input'] if i.get('type')=='function_call')
        self.assertEqual(forwarded,fixture.fixture.call())
        self.assertEqual({key:os.environ.get(key) for key in before},before)
        self.assertFalse(self.driver.auth_proxy._thread.is_alive())

    def test_production_command_retains_native_auth_and_pins_one_model_route(self):
        command=self.driver.command('/synthetic/codex')
        self.assertEqual(command[0],'/usr/bin/sandbox-exec')
        self.assertIn('requires_openai_auth" = true',' '.join(command))
        self.assertIn('env_http_headers',' '.join(command))
        self.assertNotIn(self.driver.gateway._token,' '.join(command))
        self.assertIn('localhost:'+str(self.driver.gateway._server.server_port),command[2])
        self.assertIn('localhost:'+str(urlsplit(self.driver.auth_proxy.address).port),command[2])
        self.assertEqual(command[2].count('(allow network-outbound'),3)
        self.assertIn('(deny network*)',command[2])
        self.assertEqual(set(re.findall(r'\(remote ip "([^"]+)"\)',command[2])),{
            'localhost:'+str(self.driver.gateway._server.server_port),
            'localhost:'+str(urlsplit(self.driver.auth_proxy.address).port),
            'localhost:'+str(urlsplit(self.driver.discovery.origin).port)})
        self.assertIn('chatgpt_base_url='+json.dumps(self.driver.discovery.address), command)
        overrides=[command[index+1] for index,value in enumerate(command) if value=='-c']
        self.assertEqual([value for value in overrides if value.startswith('tool_registry.')],
                         ['tool_registry.error_on_tool_collisions=true'])
        env = self.driver.environment()
        self.assertEqual(env['CODEX_CA_CERTIFICATE'], str(self.driver.discovery.ca_file))
        self.assertEqual(env['NO_PROXY'], '127.0.0.1,localhost')
        self.assertEqual(env['no_proxy'], '127.0.0.1,localhost')

    def test_hostname_bypass_does_not_allow_model_origins_through_auth_proxy(self):
        address=urlsplit(self.driver.auth_proxy.address)
        with patch.object(self.driver.auth_proxy,'_connector') as connector:
            for host in ('chatgpt.com','api.openai.com','example.com'):
                with self.subTest(host=host),socket.create_connection((address.hostname,address.port),timeout=2) as client:
                    client.sendall(('CONNECT '+host+':443 HTTP/1.1\r\n\r\n').encode())
                    self.assertTrue(client.recv(100).startswith(b'HTTP/1.1 403 '))
            connector.assert_not_called()


if __name__=='__main__':unittest.main()
