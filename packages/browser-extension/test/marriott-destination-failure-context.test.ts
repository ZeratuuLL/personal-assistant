import test from 'node:test';
import assert from 'node:assert/strict';
import {performMarriottDestination} from '../src/hotel/marriott-destination-flow.js';
import {marriottDestinationPage} from '../src/hotel/marriott-destination-page.js';
import {hotelDiscoveryPage,type HotelEntryPageResult} from '../src/hotel/discovery-page.js';
import {discoveryBytes,validHotelEntryPageResult} from '../src/hotel/discovery-protocol.js';
import {hotelEntryDocument,type HotelBrowserApi,type HotelTab} from '../src/hotel/tabs.js';
import {emptyMarriottDestination,marriottFailureContextReasons,marriottDestinationDiagnosticReasons,marriottDestinationDiagnosticStages,validMarriottDestinationPageResult,validMarriottDestinationResult,validMarriottDestinationFailureContext,type MarriottDestinationRequest,type MarriottDestinationPageResult,type MarriottDestinationDiagnostic,type MarriottDestinationResult} from '../src/hotel/marriott-destination-protocol.js';

const request:MarriottDestinationRequest={source:'marriott',profile:'synthetic',action:'dev-observe-marriott-destination-v1',destination:'Miami'};
const diagnostic:MarriottDestinationDiagnostic={stage:'input-readiness',reason:'input-missing'};
const page=():HotelEntryPageResult=>({state:'ready',evidence:{readyState:'complete',controls:[],links:[],scripts:[],config:{nextData:false,nextRoot:false,envKeys:[]}}});
const primary=(details:MarriottDestinationDiagnostic=diagnostic):MarriottDestinationPageResult=>({outcome:'site-changed',evidence:null,diagnostic:details});
function fixture(){
 const tabs=new Map<number,HotelTab>([[1,{id:1,url:'https://unrelated.example/'}]]),updates:unknown[]=[],calls:{func:unknown;target:unknown;args:unknown[]}[]=[],events:string[]=[];
 let pins=0;
 const hooks={document:'original-document',pinState:'ready',snapshotDocument:'original-document',snapshotRows:1,allowed:true,
  onPin:(_count:number)=>{},onGet:()=>{},primary:async():Promise<MarriottDestinationPageResult>=>primary(),snapshot:async():Promise<unknown>=>page(),remove:async(id:number)=>{tabs.delete(id);}};
 const api:HotelBrowserApi={permissions:{contains:async()=>hooks.allowed},windows:{getAll:async()=>[{id:7,type:'normal'}],update:async()=>{throw Error('No window focus');}},tabs:{
  onCreated:{addListener(){},removeListener(){}},create:async options=>{assert.deepEqual(options,{windowId:7,url:'about:blank',active:false});events.push('create');const tab={id:2,...options};tabs.set(2,tab);return tab;},
  update:async(id,options)=>{assert.deepEqual(options,{url:'https://www.marriott.com/'});updates.push(options);Object.assign(tabs.get(id)!,options);return {...tabs.get(id)!};},
  get:async id=>{hooks.onGet();return {...tabs.get(id)!};},query:async()=>[...tabs.values()],remove:async id=>{events.push('cleanup');await hooks.remove(id);},
 },scripting:{executeScript:async options=>{
  assert.equal(options.world,'ISOLATED');calls.push({func:options.func,target:options.target,args:options.args});
  if(options.func===hotelEntryDocument){hooks.onPin(++pins);return [{documentId:hooks.document,result:hooks.pinState as any}];}
  if(options.func===marriottDestinationPage){events.push('destination');assert.deepEqual(options.target,{tabId:2,documentIds:['original-document']});return [{documentId:'original-document',result:await hooks.primary() as any}];}
  assert.equal(options.func,hotelDiscoveryPage);events.push('snapshot');assert.deepEqual(options.target,{tabId:2,documentIds:['original-document']});assert.deepEqual(options.args,['marriott']);
  const result=await hooks.snapshot();return Array.from({length:hooks.snapshotRows},()=>({documentId:hooks.snapshotDocument,result:result as any}));
 }},runtime:{id:'fixture',getURL:path=>'chrome-extension://fixture/'+path,onMessage:{addListener(){},removeListener(){}}}};
 return {hooks,tabs,updates,calls,events,run:(signal=new AbortController().signal)=>performMarriottDestination(request,api,signal)};
}
function unchanged(result:MarriottDestinationResult,expected:MarriottDestinationDiagnostic=diagnostic){
 assert.equal(result.outcome,'site-changed');assert.equal(result.phase,'destination');assert.deepEqual(result.diagnostic,expected);assert.equal(result.evidence,null);assert.ok(validMarriottDestinationResult(result));
}

test('every eligible pre-focus failure reads once in its original document before owned cleanup',async()=>{
 for(const stage of ['input-readiness','opener-click'] as const)for(const reason of marriottFailureContextReasons){
  const f=fixture(),details={stage,reason};f.hooks.primary=async()=>primary(details);
  const {result,cleanupComplete}=await f.run();unchanged(result,details);assert.deepEqual(result.failureContext,{status:'captured',page:page()});assert.equal(cleanupComplete,true);
  assert.deepEqual(f.events,['create','destination','snapshot','cleanup']);assert.equal(f.calls.filter(call=>call.func===marriottDestinationPage).length,1);assert.equal(f.calls.filter(call=>call.func===hotelDiscoveryPage).length,1);
  assert.deepEqual(f.updates,[{url:'https://www.marriott.com/'}]);assert.deepEqual([...f.tabs.keys()],[1]);
  for(const call of f.calls.slice(1))assert.deepEqual(call.target,{tabId:2,documentIds:['original-document']});
 }
});

test('other reasons, later stages, recognized refusals and invalid page results never capture context',async()=>{
 const triggers=new Set<string>(marriottFailureContextReasons);
 const reads:MarriottDestinationPageResult[]=[
  ...marriottDestinationDiagnosticReasons.filter(reason=>!triggers.has(reason)).map(reason=>primary({stage:'input-readiness',reason})),
  ...marriottDestinationDiagnosticStages.filter(stage=>!['input-readiness','opener-click'].includes(stage)).map(stage=>primary({stage,reason:'input-missing'})),
  ...(['access-denied','challenge','rate-limited','timeout','cancelled'] as const).map(outcome=>({outcome,evidence:null,diagnostic:null})),
  {outcome:'site-changed',evidence:null,diagnostic:{stage:'input-readiness',reason:'PRIVATE'} as unknown as MarriottDestinationDiagnostic},
 ];
 for(const read of reads){const f=fixture();f.hooks.primary=async()=>read;const {result}=await f.run();assert.equal(result.failureContext,null);assert.equal(f.calls.filter(call=>call.func===hotelDiscoveryPage).length,0);}
 const denied=fixture();denied.hooks.allowed=false;const {result}=await denied.run();assert.equal(result.failureContext,null);assert.deepEqual(denied.calls,[]);
});

test('full URL and document guards discard context without re-pinning or changing the primary failure',async()=>{
 for(const when of ['before','after'] as const)for(const change of ['query','document','pending','closed'] as const){
  const f=fixture(),mutate=()=>{
   if(change==='query')f.tabs.get(2)!.url='https://www.marriott.com/?changed=1';
   if(change==='document')f.hooks.document='another-document';
   if(change==='pending')f.tabs.get(2)!.pendingUrl='https://www.marriott.com/later';
   if(change==='closed')f.tabs.delete(2);
  };
  if(when==='before')f.hooks.primary=async()=>{mutate();return primary();};else f.hooks.snapshot=async()=>{mutate();return page();};
  const {result}=await f.run();unchanged(result);assert.deepEqual(result.failureContext,{status:'pin-changed',page:null});
  assert.equal(f.calls.filter(call=>call.func===hotelDiscoveryPage).length,when==='before'?0:1);assert.equal(f.updates.length,1);
 }
});

test('malformed responses and API errors are read-failed, not inferred pin changes',async()=>{
 const malformed=[null,{},[],{state:'ready',evidence:null},{state:'pending',evidence:page().evidence},{state:'other',evidence:null},{state:'site-changed',evidence:null},{...page(),extra:'PRIVATE'}];
 for(const value of malformed){const f=fixture();f.hooks.snapshot=async()=>value;const {result}=await f.run();unchanged(result);assert.deepEqual(result.failureContext,{status:'read-failed',page:null});assert.doesNotMatch(JSON.stringify(result),/PRIVATE/);}
 for(const target of ['pre-pin','snapshot','post-pin','get'] as const){
  const f=fixture();
  if(target==='snapshot')f.hooks.snapshot=async()=>{throw Error('PRIVATE_EXCEPTION');};
  else if(target==='get')f.hooks.primary=async()=>{f.hooks.onGet=()=>{throw Error('PRIVATE_EXCEPTION');};return primary();};
  else f.hooks.onPin=count=>{if(count===(target==='pre-pin'?3:4))throw Error('PRIVATE_EXCEPTION');};
  const {result}=await f.run();unchanged(result);assert.deepEqual(result.failureContext,{status:'read-failed',page:null});assert.doesNotMatch(JSON.stringify(result),/PRIVATE_EXCEPTION/);
 }
 for(const rows of [0,2]){const f=fixture();f.hooks.snapshotRows=rows;const {result}=await f.run();unchanged(result);assert.equal(result.failureContext?.status,'read-failed');}
 const wrongDocument=fixture();wrongDocument.hooks.snapshotDocument='another-document';const {result}=await wrongDocument.run();unchanged(result);assert.equal(result.failureContext?.status,'pin-changed');
 const loading=fixture();loading.hooks.onPin=count=>{if(count===3)loading.hooks.pinState='loading';};const loaded=await loading.run();unchanged(loaded.result);assert.equal(loaded.result.failureContext?.status,'read-failed');
});

test('supplemental refusals and a successful empty read preserve their exact state without replacing the primary error',async()=>{
 for(const state of ['access-denied','challenge','rate-limited','pending'] as const){
  const f=fixture();f.hooks.snapshot=async()=>({state,evidence:null});const {result}=await f.run();unchanged(result);assert.deepEqual(result.failureContext,{status:'captured',page:{state,evidence:null}});
 }
 const f=fixture(),{result}=await f.run();unchanged(result);assert.equal(result.failureContext?.status,'captured');
 if(result.failureContext?.status==='captured')assert.deepEqual(result.failureContext.page.evidence?.controls,[]);
});

test('cancellation during pre-guard or the supplemental read preserves the primary failure',async()=>{
 for(const where of ['guard','snapshot']){
  const f=fixture(),abort=new AbortController();
  if(where==='guard')f.hooks.onPin=count=>{if(count===3)abort.abort();};else f.hooks.snapshot=async()=>{abort.abort();return page();};
  const {result,cleanupComplete}=await f.run(abort.signal);unchanged(result);assert.deepEqual(result.failureContext,{status:'read-failed',page:null});assert.equal(cleanupComplete,true);
  assert.equal(f.calls.filter(call=>call.func===hotelDiscoveryPage).length,where==='guard'?0:1);assert.deepEqual([...f.tabs.keys()],[1]);
 }
});

test('remaining operation deadline bounds each supplement and never replaces its established primary',async t=>{
 let now=1000;t.mock.method(Date,'now',()=>now);
 for(const where of ['before','snapshot','after'] as const){
  now=1000;const f=fixture();
  if(where==='before')f.hooks.primary=async()=>{now+=45000;return primary();};
  if(where==='snapshot')f.hooks.snapshot=async()=>{now+=45000;return page();};
  if(where==='after')f.hooks.onPin=count=>{if(count===4)now+=45000;};
  const {result,cleanupComplete}=await f.run();unchanged(result);assert.deepEqual(result.failureContext,{status:'timeout',page:null});assert.equal(cleanupComplete,true);
  assert.equal(f.calls.filter(call=>call.func===hotelDiscoveryPage).length,where==='before'?0:1);
 }
});

test('per-read and outer operation timers cannot overwrite a primary while the supplement is pending',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 for(const elapsed of [4000,45000]){
  const f=fixture();let release:()=>void=()=>{};
  f.hooks.snapshot=async()=>{await new Promise<void>(resolve=>{release=resolve;});return page();};
  const answer=f.run();for(let i=0;i<30&&!f.events.includes('snapshot');i++)await new Promise(resolve=>setImmediate(resolve));
  assert.ok(f.events.includes('snapshot'));t.mock.timers.tick(elapsed);release();
  const {result,cleanupComplete}=await answer;unchanged(result);assert.deepEqual(result.failureContext,{status:'timeout',page:null});assert.equal(cleanupComplete,true);
 }
});

function largePage(length:number):HotelEntryPageResult {
 const value=page();value.evidence!.scripts=Array.from({length:24},(_,i)=>'https://www.marriott.com/assets/'+String.fromCharCode(97+i)+'x'.repeat(length)+'.js');return value;
}
test('useful context over eight KiB is retained, context overflow is omitted, and cleanup discards everything',async()=>{
 const useful=largePage(400);assert.ok(discoveryBytes(useful)>8*1024);assert.ok(validHotelEntryPageResult(useful,'marriott'));
 const accepted=fixture();accepted.hooks.snapshot=async()=>useful;const good=await accepted.run();unchanged(good.result);assert.equal(good.result.failureContext?.status,'captured');assert.ok(discoveryBytes(good.result)<=24*1024);
 const overflow=Array.from({length:100},(_,i)=>largePage(850+i)).find(value=>validHotelEntryPageResult(value,'marriott')&&discoveryBytes({status:'captured',page:value})>23*1024);
 assert.ok(overflow,'The context envelope itself can exceed23KiB while the entry evidence is valid');
 const large=fixture();large.hooks.snapshot=async()=>overflow;const omitted=await large.run();unchanged(omitted.result);assert.deepEqual(omitted.result.failureContext,{status:'omitted-size',page:null});assert.ok(discoveryBytes(omitted.result)<=24*1024);
 const failed=fixture();failed.hooks.remove=async()=>{throw Error('Cannot close');};const cleaned=await failed.run();assert.equal(cleaned.cleanupComplete,false);assert.equal(cleaned.result.outcome,'cleanup-failed');assert.equal(cleaned.result.evidence,null);assert.equal(cleaned.result.failureContext,null);
});

test('final result strictly couples mandatory context to eligible failures while page results remain pre-capture',()=>{
 const value={...emptyMarriottDestination(request,'site-changed','destination',diagnostic),failureContext:{status:'captured' as const,page:page()}};
 assert.ok(validMarriottDestinationResult(value));assert.ok(validMarriottDestinationPageResult(primary()));
 const {failureContext:removed,...missing}=value;assert.equal(validMarriottDestinationResult(missing),false);assert.equal(validMarriottDestinationResult({...value,failureContext:null}),false);
 assert.equal(validMarriottDestinationPageResult({...primary(),failureContext:null}),false);
 for(const change of [{phase:'document-pinning'},{diagnostic:{stage:'refocus',reason:'input-missing'}},{diagnostic:{stage:'input-readiness',reason:'ancestor-limit'}},{outcome:'access-denied',diagnostic:null}])assert.equal(validMarriottDestinationResult({...value,...change}),false);
 for(const context of [{status:'captured',page:null},{status:'empty',page:null},{status:'read-failed',page:page()},{status:'captured',page:{state:'site-changed',evidence:null}},{status:'captured',page:{...page(),extra:1}},{status:'timeout',page:null,extra:1}])assert.equal(validMarriottDestinationFailureContext(context),false);
 for(const status of ['pin-changed','timeout','read-failed','omitted-size'])assert.ok(validMarriottDestinationResult({...value,failureContext:{status,page:null}}));
 assert.equal(validMarriottDestinationResult({...value,failureContext:{status:'captured',page:largePage(990)}}),false);
});
