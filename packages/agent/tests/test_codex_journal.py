"""OpenAI native source reconstruction against the real immutable Store."""
import copy
from dataclasses import replace
import json
from pathlib import Path
import shutil
import unittest
import uuid

from packages.agent.context import NativeHistoryUnavailable, history_evidence
from packages.agent.runtimes.base import NativeServices
from packages.agent.runtimes.codex_journal import CodexJournal, PROVIDER, RUNTIME, WIRE_FORMAT, response_public
from packages.agent.store import Store
from packages.domain_api import invoke

ROOT = Path(__file__).resolve().parents[3]/'.dev/codex-journal-tests'
ACCOUNT = 'native-account-v1:sha256:'+'a'*64
OPAQUE = {'type':'reasoning','id':'opaque-1','summary':[],'encrypted_content':'synthetic-inert-opaque+/='}
ARGS = {'operation':'search','query':'Seattle','country':'US'}


def call(name='weather', identity='call-1', arguments=None):
    return {'type':'function_call','id':'item-'+identity,'status':'completed','call_id':identity,
            'name':name,'arguments':json.dumps(ARGS if arguments is None else arguments,separators=(',',':'))}


def response(output, identity='response'):
    return {'id':identity,'object':'response','status':'completed','model':'model','output':copy.deepcopy(output),
            'usage':{'input_tokens':1,'output_tokens':1,'total_tokens':2}}


class CodexJournalTests(unittest.TestCase):
    def setUp(self):
        self.root = ROOT/uuid.uuid4().hex
        self.store = Store(self.root)
        self.addCleanup(shutil.rmtree,self.root,ignore_errors=True)
        self.cid = self.store.create(RUNTIME,'model','high')['id']
        self.turn = 1
        self.user = 'Literal user <system-reminder>/Users/example/history</system-reminder>'
        self.origin = 'http://127.0.0.1:12345/v1'
        self.scope = {'conversation_id':self.cid,'turn':1,'launch_id':'launch-1'}
        self.store.append(self.cid,1,'user',text=self.user,next_actor='agent')
        self.store.append(self.cid,1,'launch',runtime=RUNTIME,model='model',effort='high',launch_id='launch-1')
        self.finishes = []
        self.services = NativeServices(invocation_env={'PA_INVOCATION_ADDRESS':'127.0.0.1:1',
            'PA_INVOCATION_TOKEN':'synthetic-channel','PA_INVOCATION_SCOPE':json.dumps(self.scope)},
            refresh_snapshot=self.snapshot,inspect_snapshot=self.snapshot,append_segment=self.append_segment,
            import_public_history=lambda **k:None,attest_history=lambda **k:None,
            finish_capture=lambda **k:self.finishes.append(k))

    def snapshot(self,*,provider,wire_format):
        return self.store.snapshot(self.cid,provider=provider,runtime=RUNTIME,wire_format=wire_format,through_turn=self.turn-1)

    def append_segment(self,**fields):
        return self.store.append_private_segment(self.cid,self.turn,runtime=RUNTIME,**fields)['seq']

    def journal(self,account=ACCOUNT):
        journal = CodexJournal(self.services,turn=self.turn,selected_model='model',policy='Owned policy',
            context_update='UTC '+str(self.turn),scope=self.scope)
        journal.bind_source(origin=self.origin,account_binding=account)
        journal.bind_input(thread={'id':'thread','turns':[]},text=journal.user)
        journal.bind_turn('thread','native-turn-'+str(self.turn))
        return journal

    def test_unbound_journal_cannot_consume_or_capture_and_finish_does_not_call_services(self):
        journal=CodexJournal(self.services,turn=self.turn,selected_model='model',policy='Owned policy',
                             context_update='UTC 1',scope=self.scope)
        before=self.store.records(self.cid)
        with self.assertRaises(NativeHistoryUnavailable):
            journal.bind_input(thread={'id':'thread','turns':[]},text=journal.user)
        with self.assertRaises(NativeHistoryUnavailable):journal.assemble({'model':'model'})
        with self.assertRaises(NativeHistoryUnavailable):journal.capture(response([]))
        journal.inspect=lambda: self.fail('Unbound finish inspected services')
        journal.finish(complete=True)
        self.assertEqual(self.finishes,[])
        self.assertEqual(self.store.records(self.cid),before)
        journal.bind_source(origin=self.origin,account_binding=ACCOUNT)
        with self.assertRaises(NativeHistoryUnavailable):journal.bind_source(origin=self.origin,account_binding=ACCOUNT)

    def native(self,journal):
        items = [{'type':'message','id':'native-context','role':'user','content':[{'type':'input_text','text':'native environment'}]},
            {'type':'message','id':'user','role':'user','content':[{'type':'input_text','text':journal.user}]}]
        items += copy.deepcopy(journal.outputs)
        for item in items:
            if item.get('type')=='reasoning':item['content']=None
        for row in journal.inspect().current_exchange:
            if row['type']=='tool_result':
                result=row['result'] if isinstance(row['result'],str) else json.dumps(row['result'],separators=(',',':'))
                items.append({'type':'function_call_output','id':'native-'+row['call_id'],'call_id':row['call_id'],'output':result})
        return {'model':'model','input':items,'tools':[{'type':'custom','name':'exec'}],
                'client_metadata':{'native':'machine metadata'},'prompt_cache_key':'native-thread',
                'stream':True,'store':False,'tool_choice':'auto'}

    def effect(self,item,result=None):
        self.store.append(self.cid,self.turn,'tool_call',call_id=item['call_id'],name=item['name'],arguments=json.loads(item['arguments']))
        self.store.append(self.cid,self.turn,'tool_result',call_id=item['call_id'],
            result={'status':'ok','data':'prior domain result'} if result is None else result,outcome='completed')

    def complete_turn(self):
        journal=self.journal();first=journal.assemble(self.native(journal));journal.admit()
        item=call();journal.capture(response([OPAQUE,item],'first'));self.effect(item)
        second=journal.assemble(self.native(journal));journal.admit()
        output=[{'type':'message','id':'message-done','status':'completed','role':'assistant',
                 'content':[{'type':'output_text','text':'Done.','annotations':[]}]}]
        journal.capture(response(output,'second'));journal.finish(complete=True)
        saved=self.store.records(self.cid)
        history=[{k:v for k,v in r.items() if k not in ('seq','turn')} for r in saved if r['type'] in ('tool_call','tool_result')]
        history += response_public(output)
        fields={'status':'completed','next_actor':'user','reply':'Done.\n\n','history':history}
        end={'seq':saved[-1]['seq']+1,'turn':1,'type':'end',**fields}
        fields['history_evidence']=history_evidence([*saved,end],turn=1,source_id='synthetic-complete',complete=True,segment_sequences=journal.sequences)
        self.store.append(self.cid,1,'end',**fields)
        return first,second,journal

    def next_turn(self):
        self.turn=2;self.scope={**self.scope,'turn':2,'launch_id':'launch-2'}
        self.store.append(self.cid,2,'user',text='Second user',next_actor='agent')
        self.store.append(self.cid,2,'launch',runtime=RUNTIME,model='model',effort='high',launch_id='launch-2')

    def test_owned_clock_is_adjacent_exact_once_and_native_context_is_absent(self):
        journal=self.journal();body=journal.assemble(self.native(journal))
        self.assertEqual(body['input'],[{'role':'user','content':self.user},{'role':'developer','content':'UTC 1'}])
        self.assertEqual([t['name'] for t in body['tools']],['expand_skill_details'])
        self.assertNotIn('client_metadata',body);self.assertNotIn('prompt_cache_key',body)
        self.assertEqual(journal.bindings,[{'turn':1,'user_message_index':0,'update_message_index':1}])

    def test_growth_comes_from_durable_loader_result_and_preserves_opaque_original(self):
        journal=self.journal();first=journal.assemble(self.native(journal));journal.admit()
        item=call('expand_skill_details','load',{'name':'weather'})
        journal.capture(response([OPAQUE,item]));self.effect(item,invoke.expand_skill_details({'name':'weather'}))
        second=journal.assemble(self.native(journal))
        self.assertEqual([t['name'] for t in first['tools']],['expand_skill_details'])
        self.assertEqual([t['name'] for t in second['tools']],['expand_skill_details','weather'])
        self.assertEqual(second['input'][:2],first['input'])
        self.assertEqual(second['input'][2],OPAQUE);self.assertNotIn('content',second['input'][2])

    def test_same_source_resume_restores_full_prefix_without_executing_old_call(self):
        _,previous,_=self.complete_turn();saved=copy.deepcopy(self.store.records(self.cid));self.next_turn()
        journal=self.journal();body=journal.assemble(self.native(journal))
        self.assertEqual(body['input'][:len(previous['input'])],previous['input'])
        self.assertEqual(body['input'][-2:],[{'role':'user','content':'Second user'},{'role':'developer','content':'UTC 2'}])
        self.assertEqual(self.store.records(self.cid)[:len(saved)],saved)
        self.assertEqual([r['call_id'] for r in saved if r['type']=='tool_call'],['call-1'])

    def test_unknown_account_omits_optional_opaque_but_keeps_public_and_private_sources(self):
        self.complete_turn();self.next_turn();saved=copy.deepcopy(self.store.records(self.cid))
        journal=self.journal(account=None);body=journal.assemble(self.native(journal))
        self.assertFalse(any(i.get('type')=='reasoning' for i in body['input']))
        self.assertTrue(any(i.get('call_id')=='call-1' for i in body['input']))
        self.assertEqual(self.store.records(self.cid),saved)

    def test_unknown_later_user_or_changed_opaque_refuses_without_new_capture(self):
        for defect in ('user','opaque'):
            case=CodexJournalTests();case.setUp()
            try:
                journal=case.journal();journal.assemble(case.native(journal));journal.admit()
                item=call();journal.capture(response([OPAQUE,item]));case.effect(item)
                raw=case.native(journal)
                if defect=='user':raw['input'].append({'role':'user','content':'unattributed late user'})
                else:next(i for i in raw['input'] if i.get('type')=='reasoning')['encrypted_content']='changed'
                with self.assertRaises(NativeHistoryUnavailable):journal.assemble(raw)
                self.assertEqual(len(journal.sequences),1)
            finally:case.doCleanups()

    def test_first_model_and_input_binding_are_required_before_projection(self):
        journal=self.journal();raw=self.native(journal);raw['model']='other-model'
        with self.assertRaises(NativeHistoryUnavailable):journal.assemble(raw)
        self.assertEqual(journal.sequences,[])
        journal=self.journal();journal._input_bound=False
        with self.assertRaises(NativeHistoryUnavailable):journal.assemble(self.native(journal))

    def test_private_source_scope_turn_origin_and_launch_tampering_refuse(self):
        self.complete_turn();self.next_turn()
        original=self.snapshot(provider=PROVIDER,wire_format=WIRE_FORMAT)
        for field in ('origin','scope','launch','turn'):
            payload=json.loads(original.payload)
            segment=payload['private_segments'][0]
            parts=segment['source_id'].split(':')
            index={'origin':1,'scope':2,'launch':3,'turn':4}[field]
            parts[index]='99' if field=='turn' else '0'*64
            segment['source_id']=':'.join(parts)
            record=next(r for r in payload['source_private_segments'] if r['seq']==segment['seq'])
            record['segment']['source_id']=segment['source_id']
            # The independent source-record commitment remains unchanged.
            snapshot=replace(original,payload=json.dumps(payload).encode())
            services=NativeServices(invocation_env=self.services.invocation_env,
                refresh_snapshot=lambda **_:snapshot,inspect_snapshot=lambda **_:snapshot,
                append_segment=self.append_segment,import_public_history=lambda **_:None,
                attest_history=lambda **_:None,finish_capture=lambda **_:None)
            with self.subTest(field=field):
                journal=CodexJournal(services,turn=2,selected_model='model',policy='Owned policy',
                    context_update='UTC 2',scope=self.scope)
                journal.bind_source(origin=self.origin,account_binding=ACCOUNT)
                journal.bind_input(thread={'id':'thread','turns':[]},text=journal.user)
                with self.assertRaises(NativeHistoryUnavailable):journal.assemble(self.native(journal))
                self.assertEqual(journal.sequences,[])

    def test_required_opaque_cannot_cross_unknown_account_model_or_origin(self):
        journal=self.journal();journal.assemble(self.native(journal));journal.admit()
        item=call();journal.capture(response([OPAQUE,item]));self.effect(item)
        saved=self.store.records(self.cid)
        fields={'status':'failed','next_actor':'user'}
        end={'seq':saved[-1]['seq']+1,'turn':1,'type':'end',**fields}
        fields['history_evidence']=history_evidence([*saved,end],turn=1,source_id='synthetic-in-tool',
            complete=True,segment_sequences=journal.sequences)
        self.store.append(self.cid,1,'end',**fields);self.next_turn()
        for field,value in (('account',None),('account','native-account-v1:sha256:'+'b'*64),
                            ('model','other-model'),('origin_id','0'*64)):
            with self.subTest(field=field,value=value):
                journal=self.journal();setattr(journal,field,value)
                raw=self.native(journal);raw['model']=journal.model
                with self.assertRaises(NativeHistoryUnavailable):journal.assemble(raw)
                self.assertEqual(journal.sequences,[])


from packages.agent.tests import test_native_journal as sealed_fixture


class CodexSealedJournalTests(sealed_fixture.SealedJournalTests):
    provider, runtime, wire_format = PROVIDER, RUNTIME, WIRE_FORMAT


if __name__=='__main__':unittest.main()
