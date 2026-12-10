"""Owned subprocess/RPC lifecycle; scripted SDK tests are not vendor acceptance."""
import json
import os
import re
import socket
from pathlib import Path
from urllib.parse import urlsplit
import sys
import threading
import unittest
from unittest.mock import patch

from packages.agent.runtimes.base import Final, Native, Text, TurnContext
from packages.agent.context import NativeHistoryUnavailable
from packages.agent.runtimes.codex_app_server import CodexAppServer
from packages.agent.tests import test_codex_gateway as fixture
from packages.domain_api import dispatch

SDK = r'''
import http.client,json,os,sys
from urllib.parse import urlsplit
assert os.environ['HTTPS_PROXY']==os.environ['FIXTURE_AUTH_PROXY']
assert os.environ['NO_PROXY']=='127.0.0.1'
assert os.environ['no_proxy']=='127.0.0.1'
def send(m):print(json.dumps(m),flush=True)
def receive():return json.loads(sys.stdin.readline())
assert receive()['method']=='initialize'
send({'id':'initialize','result':{}})
assert receive()['method']=='initialized'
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
 if not calls:
  text=''.join(b['text'] for i in complete['output'] if i['type']=='message' for b in i['content'])
  send({'method':'item/agentMessage/delta','params':{'threadId':'thread','turnId':'native-turn-1','itemId':'done','delta':text}})
  send({'method':'item/completed','params':{'threadId':'thread','turnId':'native-turn-1','item':{'id':'done','type':'agentMessage','text':text}}})
  send({'method':'turn/completed','params':{'threadId':'thread','turn':{'id':'native-turn-1','status':'completed'}}})
  break
 for call in calls:
  send({'id':'rpc-'+call['call_id'],'method':'item/tool/call','params':{'threadId':'thread','turnId':'native-turn-1',
   'callId':call['call_id'],'tool':call['name'],'namespace':None,'arguments':json.loads(call['arguments'])}})
  result=receive()
  if 'result' not in result:sys.exit(4)
  items.append({'type':'function_call_output','call_id':call['call_id'],'output':result['result']['contentItems'][0]['text']})
'''


class CodexControllerTests(unittest.TestCase):
    snapshot = fixture.CodexGatewayTests.snapshot
    append_segment = fixture.CodexGatewayTests.append_segment
    make_gateway = fixture.CodexGatewayTests.make_gateway
    counter = fixture.CodexGatewayTests.counter

    def setUp(self):
        fixture.CodexGatewayTests.setUp(self)
        self.gateway.close()
        context=TurnContext(self.cid,1,self.root,self.root/'driver','sink','token',native_services=self.services)
        self.driver=CodexAppServer(context,upstream=self.origin,model='model',effort='high',policy='Owned policy',context_update='UTC 1')
        self.addCleanup(self.driver.close)
        self.program=self.root/'scripted_sdk.py';self.program.write_text(SDK)

    def run_driver(self,seen):
        with patch.object(self.driver,'command',return_value=[sys.executable,str(self.program)]):
            return self.driver.run('unused',self.user,on_event=seen.append,
                env={'FIXTURE_MODEL_URL':self.driver.gateway.address,
                     'FIXTURE_AUTH_PROXY':self.driver.auth_proxy.address})

    def test_typed_subprocess_loop_uses_private_registry_and_streams_exact_text(self):
        self.outputs=[[fixture.fixture.OPAQUE,fixture.fixture.call()],[fixture.message('SDK answer')]]
        seen=[]
        with patch.object(dispatch.execute,'start',side_effect=self.counter):result=self.run_driver(seen)
        self.assertEqual(result,Final(True))
        self.assertEqual(self.effects,['call-1'])
        self.assertEqual(''.join(e.text for e in seen if isinstance(e,Text)),'SDK answer\n\n')
        self.assertEqual(len([e for e in seen if isinstance(e,Native) and e.input_accepted]),1)
        self.assertIsNotNone(self.driver._process.poll())
        self.assertFalse(self.driver.gateway._thread.is_alive())
        self.assertFalse(self.driver.auth_proxy._thread.is_alive())
        self.assertFalse(any(w.is_alive() for w in self.driver._workers))
        self.assertEqual((self.driver.gateway.originated_requests,self.driver.gateway.forwarded_requests),(2,2))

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
        self.assertIsNotNone(self.driver._process.poll())
        self.assertFalse(self.driver.gateway._thread.is_alive())
        self.assertFalse(self.driver.auth_proxy._thread.is_alive())

    def test_start_failure_closes_listener_and_never_uses_an_unwrapped_fallback(self):
        with patch.object(self.driver,'command',return_value=['/no-such-fixture-executable']):
            with self.assertRaises(FileNotFoundError):self.driver.run('unused',self.user,env={})
        self.assertFalse(self.driver.gateway._thread.is_alive());self.assertEqual(self.seen,[])
        self.assertFalse(self.driver.auth_proxy._thread.is_alive())

    def test_auth_proxy_setup_failure_closes_already_created_model_listener(self):
        created=[]
        def gateway(*args,**kwargs):
            made=fixture.CodexGateway(*args,**kwargs);created.append(made);return made
        with patch('packages.agent.runtimes.codex_app_server.CodexGateway',side_effect=gateway), patch(
                'packages.agent.runtimes.codex_app_server.NativeAuthProxy',side_effect=NativeHistoryUnavailable()):
            with self.assertRaises(NativeHistoryUnavailable):
                CodexAppServer(self.driver.context,upstream=self.origin,model='model',effort='high',
                               policy='Owned policy',context_update='UTC 1')
        self.assertEqual(len(created),1)
        self.assertFalse(created[0]._thread.is_alive())

    def test_initial_rpc_write_failure_reaps_child_and_closes_listener(self):
        with patch.object(self.driver,'_send',side_effect=BrokenPipeError()):
            result=self.run_driver([])
        self.assertEqual(result,Final(False,'runtime_failed'))
        self.assertIsNotNone(self.driver._process.poll())
        self.assertFalse(self.driver.gateway._thread.is_alive())
        self.assertEqual(self.seen,[])

    def test_native_setup_login_refusal_keeps_its_classification(self):
        self.program.write_text(SDK.replace("send({'id':'initialize','result':{}})",
            "send({'id':'initialize','error':{'message':'401 Unauthorized'}});sys.exit(1)"))
        self.assertEqual(self.run_driver([]),Final(False,'runtime_not_logged_in'))
        self.assertEqual(self.seen,[])
        self.assertIsNotNone(self.driver._process.poll())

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
        self.assertEqual(command[2].count('(allow network-outbound'),2)
        self.assertIn('(deny network*)',command[2])
        self.assertEqual(set(re.findall(r'\(remote ip "([^"]+)"\)',command[2])),{
            'localhost:'+str(self.driver.gateway._server.server_port),
            'localhost:'+str(urlsplit(self.driver.auth_proxy.address).port)})

    def test_hostname_bypass_does_not_allow_model_origins_through_auth_proxy(self):
        address=urlsplit(self.driver.auth_proxy.address)
        with patch.object(self.driver.auth_proxy,'_connector') as connector:
            for host in ('chatgpt.com','api.openai.com','example.com'):
                with self.subTest(host=host),socket.create_connection((address.hostname,address.port),timeout=2) as client:
                    client.sendall(('CONNECT '+host+':443 HTTP/1.1\r\n\r\n').encode())
                    self.assertTrue(client.recv(100).startswith(b'HTTP/1.1 403 '))
            connector.assert_not_called()


if __name__=='__main__':unittest.main()
