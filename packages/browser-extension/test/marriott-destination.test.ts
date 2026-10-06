import test from 'node:test';
import assert from 'node:assert/strict';
import {marriottDestinationAction,marriottDestinationKind,marriottDestinationVersion,validMarriottDestinationRequest,validMarriottDestinationEvidence,validMarriottDestinationResult,validMarriottDestinationDiagnostic,validMarriottDestinationPageResult,marriottDestinationMatchesRequest,emptyMarriottDestination,type MarriottDestinationRequest,type MarriottDestinationEvidence,type MarriottDestinationPageResult} from '../src/hotel/marriott-destination-protocol.js';
import {performMarriottDestination} from '../src/hotel/marriott-destination-flow.js';
import {marriottDestinationPage} from '../src/hotel/marriott-destination-page.js';
import {hotelEntryDocument,type HotelBrowserApi,type HotelTab} from '../src/hotel/tabs.js';
const request:MarriottDestinationRequest={source:'marriott',profile:'synthetic',action:marriottDestinationAction,destination:'Miami'};
const evidence=():MarriottDestinationEvidence=>({relationships:[{owner:'input',attribute:'aria-controls',status:'resolved',ids:['locations']}],options:[{id:'miami',label:'Miami, Florida, USA'}],scopeStatus:'unresolved',catalogCount:1,formControls:[],candidates:[]});
function fixture(){
 const tabs=new Map<number,HotelTab>([[1,{id:1,url:'https://unrelated.example/'}]]),updates:unknown[]=[],injections:unknown[]=[],created=new Set<(tab:HotelTab)=>void>();
 const hooks={allowed:true,doc:'doc-a',pin:()=>{},read:async():Promise<MarriottDestinationPageResult>=>({outcome:'catalog',evidence:evidence(),diagnostic:null}),remove:async(id:number)=>{tabs.delete(id);}};
 const api:HotelBrowserApi={permissions:{contains:async options=>{assert.deepEqual(options,{permissions:['scripting'],origins:['https://www.marriott.com/*']});return hooks.allowed;}},windows:{getAll:async()=>[{id:2,type:'normal'}],update:async()=>{throw Error('No OS focus');}},tabs:{onCreated:{addListener:fn=>{created.add(fn);},removeListener:fn=>{created.delete(fn);}},create:async options=>{assert.deepEqual(options,{windowId:2,url:'about:blank',active:false});const tab={id:2,...options};tabs.set(2,tab);return tab;},update:async(id,options)=>{assert.equal(options.active,undefined);updates.push(options);Object.assign(tabs.get(id)!,options);return {...tabs.get(id)!};},get:async id=>({...tabs.get(id)!}),query:async()=>[...tabs.values()],remove:id=>hooks.remove(id)},scripting:{executeScript:async options=>{
  injections.push(options);assert.equal(options.world,'ISOLATED');
  if(options.func===hotelEntryDocument){hooks.pin();return [{documentId:hooks.doc,result:'ready' as any}];}
  assert.equal(options.func,marriottDestinationPage);assert.deepEqual(options.target,{tabId:2,documentIds:['doc-a']});assert.equal(options.args[0],'Miami');assert.equal(options.args[1],'https://www.marriott.com/');
  return [{documentId:'doc-a',result:await hooks.read() as any}];
 }},runtime:{id:'synthetic',getURL:name=>'chrome-extension://synthetic/'+name,onMessage:{addListener(){},removeListener(){}}}};
 return {api,hooks,tabs,updates,injections,created,run:(signal=new AbortController().signal)=>performMarriottDestination(request,api,signal)};
}
test('destination requests allow only the fixed operation and explicit safe destination',()=>{
 assert.equal(marriottDestinationAction,'dev-observe-marriott-destination-v1');assert.equal(marriottDestinationKind,'hotel-marriott-destination-v1');assert.equal(marriottDestinationVersion,10);assert.ok(validMarriottDestinationRequest(request));
 for(const extra of ['url','script','selector','tabId','account','proof','expected','step'])assert.equal(validMarriottDestinationRequest({...request,[extra]:'untrusted'}),false);
 for(const destination of ['',null,42,[],{},' ', 'x'.repeat(121),'a\nb','person@example.com','sessionToken=secret','Bearer secret','Account 12345','https://example.com','password=secret','token=secret','api_key=private','secret=private','authorization=private'])assert.equal(validMarriottDestinationRequest({...request,destination}),false);
 for(const source of ['hilton','hyatt',null,[]])assert.equal(validMarriottDestinationRequest({...request,source}),false);
 assert.equal(validMarriottDestinationRequest({...request,action:'dev-observe-marriott-destination-v2'}),false);
});
test('exact public evidence/result schemas enforce finite outcomes, scope, caps and safe fields',()=>{
 const base={...emptyMarriottDestination(request,'catalog','completed'),evidence:evidence()};assert.ok(marriottDestinationMatchesRequest(base,request));
 for(const bad of [{...base,source:'hyatt'},{...base,profile:'different'},{...base,context:'authenticated'},{...base,proof:{}},{...base,phase:'destination'},{...base,outcome:'ready'},{...base,observedAt:0},{...base,evidence:null}])assert.equal(marriottDestinationMatchesRequest(bad,request),false);
 const relation=evidence().relationships[0]!,option=evidence().options[0]!;
 for(const bad of [{...evidence(),extra:1},{...evidence(),options:Array.from({length:13},()=>option)},{...evidence(),options:[option,option]},{...evidence(),options:[{...option,value:'private'}]},{...evidence(),options:[{...option,label:'person@example.com'}]},{...evidence(),options:[{...option,id:'history-option'}]},{...evidence(),relationships:[]},{...evidence(),relationships:Array.from({length:9},()=>relation)},...['owner','attribute','ids'].map(key=>({...evidence(),relationships:[{...relation,[key]:undefined}]})),{...evidence(),relationships:[relation,relation]},{...evidence(),relationships:[{...relation,attribute:'onclick'}]},{...evidence(),relationships:[{...relation,ids:['locations','locations']}]},{...evidence(),relationships:[{...relation,attribute:'list',ids:['a','b']}]},{...evidence(),relationships:[{...relation,owner:'combobox',attribute:'list'}]}])assert.equal(validMarriottDestinationEvidence(bad),false);
 assert.ok(validMarriottDestinationResult({...base,outcome:'structure',evidence:{...evidence(),options:[]}}));
 assert.ok(validMarriottDestinationResult({...base,outcome:'structure',evidence:{...evidence(),relationships:[],options:[],catalogCount:0}}));
 for(const outcome of ['no-catalog','unsupported-relationship'])assert.equal(validMarriottDestinationResult({...base,outcome}),false);
 assert.equal(validMarriottDestinationResult({...base,outcome:'structure',phase:'destination'}),false);
 assert.ok(validMarriottDestinationResult(emptyMarriottDestination(request,'cleanup-failed','cleanup')));
 assert.equal(validMarriottDestinationResult(emptyMarriottDestination(request,'cleanup-failed','destination')),false);
 assert.equal(validMarriottDestinationResult({...base,outcome:'access-denied',phase:'destination'}),false);
});
test('one inactive fixed homepage is pinned through one form operation and owned cleanup',async()=>{
 const f=fixture(),{result,cleanupComplete}=await f.run();assert.equal(result.outcome,'catalog');assert.equal(cleanupComplete,true);assert.ok(validMarriottDestinationResult(result));assert.deepEqual(f.updates,[{url:'https://www.marriott.com/'}]);assert.deepEqual([...f.tabs.keys()],[1]);assert.equal(f.created.size,0);assert.equal(f.injections.filter((call:any)=>call.func===marriottDestinationPage).length,1);
});
test('permission and preemptive cancellation create no provider page',async()=>{
 const f=fixture();f.hooks.allowed=false;assert.equal((await f.run()).result.outcome,'permission-required');assert.deepEqual(f.updates,[]);assert.deepEqual([...f.tabs.keys()],[1]);
 const stopped=fixture(),abort=new AbortController();abort.abort();assert.equal((await stopped.run(abort.signal)).result.outcome,'cancelled');assert.deepEqual(stopped.updates,[]);
});
test('changed document/URL after fill discards catalog and never repeats an action',async()=>{
 for(const documentChange of [false,true]){
  const f=fixture();f.hooks.read=async()=>{if(documentChange)f.hooks.doc='doc-b';else f.tabs.get(2)!.url='https://www.marriott.com/changed';return {outcome:'catalog',evidence:evidence(),diagnostic:null};};
  const {result,cleanupComplete}=await f.run();assert.equal(result.outcome,'site-changed');assert.equal(result.evidence,null);assert.equal(cleanupComplete,true);assert.equal(f.updates.length,1);
 }
});
test('explicit refusal survives subsequent navigation while no evidence is retained',async()=>{
 for(const outcome of ['access-denied','challenge','rate-limited'] as const){
  const f=fixture();f.hooks.read=async()=>{f.tabs.get(2)!.url='https://www.marriott.com/blocked';return {outcome,evidence:null,diagnostic:null};};
  const {result,cleanupComplete}=await f.run();assert.equal(result.outcome,outcome);assert.equal(result.evidence,null);assert.equal(cleanupComplete,true);
 }
});
test('cleanup failure overrides evidence and cancellations still close only owned pages',async()=>{
 const f=fixture();f.hooks.remove=async()=>{throw Error('Synthetic remove failure');};const failure=await f.run();assert.equal(failure.cleanupComplete,false);assert.equal(failure.result.outcome,'cleanup-failed');assert.equal(failure.result.evidence,null);
 const stopped=fixture(),abort=new AbortController();stopped.hooks.read=async()=>{abort.abort();return {outcome:'catalog',evidence:evidence(),diagnostic:null};};
 const cancelled=await stopped.run(abort.signal);assert.equal(cancelled.result.outcome,'cancelled');assert.equal(cancelled.result.evidence,null);assert.equal(cancelled.cleanupComplete,true);assert.deepEqual([...stopped.tabs.keys()],[1]);
});
test('overall deadline wins over late successful evidence and malformed evidence fails closed',async t=>{
 const malformed=fixture();malformed.hooks.read=async()=>({outcome:'catalog',evidence:{...evidence(),options:[{id:'public',label:'person@example.com'}]},diagnostic:null});
 assert.equal((await malformed.run()).result.outcome,'site-changed');
 let now=1000;t.mock.method(Date,'now',()=>now);const f=fixture();f.hooks.read=async()=>{now+=45000;return {outcome:'catalog',evidence:evidence(),diagnostic:null};};
 const {result,cleanupComplete}=await f.run();assert.equal(result.outcome,'timeout');assert.equal(result.evidence,null);assert.equal(cleanupComplete,true);
});

test('diagnostics require exact finite stage/reason and only accompany site-changed without evidence',()=>{
 const diagnostic={stage:'input-readiness',reason:'context-account'};
 const result={...emptyMarriottDestination(request,'site-changed','destination'),diagnostic,failureContext:{status:'read-failed',page:null}};
 assert.ok(validMarriottDestinationResult(result));
 assert.ok(validMarriottDestinationResult({...result,diagnostic:{stage:'opener-click',reason:'input-readonly'}}));
 assert.ok(validMarriottDestinationPageResult({outcome:'site-changed',evidence:null,diagnostic}));
 for(const reason of ['input-disabled','input-readonly','input-aria-disabled'])assert.ok(validMarriottDestinationPageResult({outcome:'site-changed',evidence:null,diagnostic:{stage:'input-readiness',reason}}));
 for(const stage of ['opener-click','pre-fill-reacquisition','refocus','input-reacquisition'])assert.ok(validMarriottDestinationPageResult({outcome:'site-changed',evidence:null,diagnostic:{stage,reason:'input-missing'}}));
 for(const bad of [null,{},[],{...diagnostic,stage:'private metadata'},{...diagnostic,reason:'person@example.com'},{...diagnostic,error:'private'},{...diagnostic,stage:['input-readiness']},{...diagnostic,reason:null}]){
  assert.equal(validMarriottDestinationDiagnostic(bad),false);assert.equal(validMarriottDestinationResult({...result,diagnostic:bad}),false);
 }
 const {diagnostic:removed,...legacy}=result;assert.equal(validMarriottDestinationResult(legacy),false);
 assert.equal(validMarriottDestinationResult({...result,evidence:evidence()}),false);
 for(const outcome of ['catalog','structure','permission-required','access-denied','cancelled','timeout','cleanup-failed'])assert.equal(validMarriottDestinationResult({...result,outcome}),false);
 assert.equal(validMarriottDestinationPageResult({outcome:'site-changed',evidence:null,diagnostic,extra:'private'}),false);
 for(const label of ['Bonvoy Miami','Worldofhyatt Miami'])assert.equal(validMarriottDestinationEvidence({...evidence(),options:[{id:'public',label}]}),false);
});
test('initial, pre-fill and final document guards return distinct stages and discard evidence',async()=>{
 const initial=fixture();initial.hooks.doc='';
 const unavailable=await initial.run();assert.deepEqual(unavailable.result.diagnostic,{stage:'initial-pin',reason:'document-unavailable'});assert.equal(unavailable.result.evidence,null);
 for(const [pin,stage] of [[2,'pre-fill-pin'],[3,'final-pin']] as const){
  const f=fixture();let count=0;f.hooks.pin=()=>{if(++count===pin)f.hooks.doc='changed';};
  const {result}=await f.run();assert.deepEqual(result.diagnostic,{stage,reason:'document-changed'});assert.equal(result.evidence,null);
  assert.equal(f.injections.filter((call:any)=>call.func===marriottDestinationPage).length,pin===2?0:1);
 }
 const navigation=fixture();navigation.hooks.read=async()=>{navigation.tabs.get(2)!.url='https://www.marriott.com/changed';return {outcome:'catalog',evidence:evidence(),diagnostic:null};};
 assert.deepEqual((await navigation.run()).result.diagnostic,{stage:'final-pin',reason:'url-changed'});
});
test('injection errors, malformed page diagnostics and extra fields cannot leak raw exceptions or evidence',async()=>{
 const initial=fixture();initial.hooks.pin=()=>{throw Error('PRIVATE_EXCEPTION');};
 assert.deepEqual((await initial.run()).result.diagnostic,{stage:'initial-pin',reason:'script-failed'});
 const script=fixture();script.hooks.read=async()=>{throw Error('PRIVATE_EXCEPTION');};
 const failed=await script.run();assert.deepEqual(failed.result.diagnostic,{stage:'page-execution',reason:'script-failed'});assert.doesNotMatch(JSON.stringify(failed),/PRIVATE_EXCEPTION/);
 for(const page of [{outcome:'catalog',evidence:evidence(),diagnostic:null,extra:'PRIVATE_VALUE'},
  {outcome:'site-changed',evidence:null,diagnostic:{stage:'input-readiness',reason:'PRIVATE_VALUE'}},
  {outcome:'catalog',evidence:evidence(),diagnostic:{stage:'catalog-read',reason:'unexpected-exception'}}]){
  const f=fixture();f.hooks.read=async()=>page as MarriottDestinationPageResult;const {result}=await f.run();
  assert.deepEqual(result.diagnostic,{stage:'result-validation',reason:'page-result-invalid'});assert.equal(result.evidence,null);assert.doesNotMatch(JSON.stringify(result),/PRIVATE_VALUE/);
 }
});
test('a validated terminal page diagnostic survives later navigation, but cleanup failure discards it',async()=>{
 for(const stage of ['input-readiness','pre-fill-reacquisition','input-reacquisition'] as const)for(const cleanup of [true,false]){
  const f=fixture();f.hooks.read=async()=>{f.tabs.get(2)!.url='https://www.marriott.com/changed';return {outcome:'site-changed',evidence:null,diagnostic:{stage,reason:'context-footer'}};};
  if(!cleanup)f.hooks.remove=async()=>{throw Error('Synthetic cleanup failure');};
  const {result}=await f.run();assert.equal(result.outcome,cleanup?'site-changed':'cleanup-failed');assert.equal(result.evidence,null);
  assert.deepEqual(result.diagnostic,cleanup?{stage,reason:'context-footer'}:null);
 }
});

test('structure survives final pinning and owned cleanup as completed developer evidence',async()=>{
 const f=fixture();f.hooks.read=async()=>({outcome:'structure',diagnostic:null,evidence:{...evidence(),relationships:[],options:[],catalogCount:0}});
 const {result,cleanupComplete}=await f.run();assert.equal(result.outcome,'structure');assert.equal(result.phase,'completed');assert.equal(cleanupComplete,true);assert.equal(result.evidence?.scopeStatus,'unresolved');assert.deepEqual([...f.tabs.keys()],[1]);
});

test('strict schema validates relationship statuses, exact catalog counts and scope invariants',()=>{
 const base={...evidence(),options:[]};
 for(const status of ['malformed','unresolved','excluded','mismatched'] as const){
  const relation={...base.relationships[0]!,status,ids:['malformed','excluded'].includes(status)?[]:['locations']};
  assert.ok(validMarriottDestinationEvidence({...base,catalogCount:0,relationships:[relation]}));
  assert.equal(validMarriottDestinationEvidence({...base,relationships:[relation]}),false);
 }
 for(const count of [-1,1.5,36,'1',null])assert.equal(validMarriottDestinationEvidence({...base,catalogCount:count}),false);
 for(const relation of [
  {...base.relationships[0]!,status:'unknown'},
  {...base.relationships[0]!,status:'malformed',ids:['locations']},
  {...base.relationships[0]!,status:'excluded',ids:['locations']},
  {...base.relationships[0]!,status:'unresolved',ids:[]},
  {...base.relationships[0]!,ids:['person@example.com']},
 ])assert.equal(validMarriottDestinationEvidence({...base,relationships:[relation]}),false);
 const controls:MarriottDestinationEvidence['formControls']=[{kind:'destination',tag:'input',role:'textbox',id:null,label:'Destination'},{kind:'submit',tag:'button',role:null,id:null,label:'Find Hotels'}];
 const candidate:MarriottDestinationEvidence['candidates'][number]={tag:'div',role:'option',id:null,label:'Miami',affordance:'option',relation:'scope-descendant',appeared:true};
 const captured={...base,scopeStatus:'captured',formControls:controls,candidates:[candidate]};assert.ok(validMarriottDestinationEvidence(captured));
 for(const scopeStatus of ['unresolved','too-large','excluded','ambiguous']){
  assert.equal(validMarriottDestinationEvidence({...captured,scopeStatus}),false);
  assert.equal(validMarriottDestinationEvidence({...captured,scopeStatus,formControls:[]}),false);
  assert.ok(validMarriottDestinationEvidence({...captured,scopeStatus,formControls:[],candidates:[{...candidate,relation:'aria-target'}]}));
 }
 for(const bad of [
  {...captured,scopeStatus:'private'},
  {...captured,formControls:[...controls,controls[0]]},
  {...captured,formControls:[{...controls[0],tag:'div'}]},
  {...captured,formControls:[{...controls[1],role:'textbox'}]},
  {...captured,formControls:[{...controls[0],label:'person@example.com'}]},
  {...captured,formControls:[{...controls[0],id:'123456789'}]},
  {...captured,candidates:Array.from({length:13},()=>candidate)},
  ...[{tag:'custom-element'},{role:'tab'},{affordance:'submit'},{affordance:'link'},{relation:'nearby'},{appeared:1},{id:'123456789'},{label:'person@example.com'},{href:'/place'}].map(change=>({...captured,candidates:[{...candidate,...change}]})),
 ])assert.equal(validMarriottDestinationEvidence(bad),false);
 assert.equal(validMarriottDestinationEvidence({...captured,catalogCount:0,relationships:[],candidates:[{...candidate,relation:'aria-target'}]}),false);
});

test('catalogCount permits thirty-five distinct references without allowing ambiguous options',()=>{
 const relationships:MarriottDestinationEvidence['relationships']=[];let next=0;
 for(const owner of ['input','combobox'] as const)for(const attribute of ['aria-controls','aria-owns','aria-activedescendant','list'] as const){
  if(owner==='combobox'&&attribute==='list')continue;
  relationships.push({owner,attribute,status:'resolved',ids:Array.from({length:['list','aria-activedescendant'].includes(attribute)?1:8},()=>`catalog-${next++}`)});
 }
 const ambiguous={...evidence(),catalogCount:35,relationships,options:[]};assert.ok(validMarriottDestinationEvidence(ambiguous));
 assert.equal(validMarriottDestinationEvidence({...ambiguous,options:evidence().options}),false);
 const result={...emptyMarriottDestination(request,'structure','completed'),evidence:ambiguous};assert.ok(validMarriottDestinationResult(result));assert.equal(validMarriottDestinationResult({...result,outcome:'catalog'}),false);
});


test('document-appeared requires true novelty and relation-free candidate identities stay unique',()=>{
 const candidate:MarriottDestinationEvidence['candidates'][number]={tag:'div',role:'option',id:null,label:'Miami',affordance:'option',relation:'document-appeared',appeared:true};
 for(const scopeStatus of ['captured','unresolved','too-large','excluded','ambiguous'] as const){
  const base={...evidence(),scopeStatus,catalogCount:0,relationships:[],options:[],formControls:[],candidates:[candidate]};
  assert.ok(validMarriottDestinationEvidence(base));assert.ok(validMarriottDestinationPageResult({outcome:'structure',evidence:base,diagnostic:null}));
  assert.equal(validMarriottDestinationEvidence({...base,candidates:[{...candidate,appeared:false}]}),false);
  assert.equal(validMarriottDestinationEvidence({...base,candidates:[candidate,{...candidate}]}),false);
 }
 const captured={...evidence(),scopeStatus:'captured',candidates:[candidate,{...candidate,relation:'aria-target',appeared:false}]};
 assert.equal(validMarriottDestinationEvidence(captured),false);
 assert.equal(validMarriottDestinationEvidence({...captured,candidates:[candidate,{...candidate,relation:'scope-descendant',appeared:false}]}),false);
 assert.ok(validMarriottDestinationDiagnostic({stage:'catalog-read',reason:'baseline-limit'}));
 assert.equal(validMarriottDestinationDiagnostic({stage:'catalog-read',reason:'baseline-overflow'}),false);
});
