import test from 'node:test';
import assert from 'node:assert/strict';
import {marriottNativeSearchAction,marriottNativeSearchVersion,emptyMarriottNativeSearch,marriottNativeFailureContextEligible,validMarriottNativeSearchRequest,validMarriottNativeSearchPageResult,validMarriottNativeSelectionEvidence,validMarriottNativeSearchResult,marriottNativeSearchMatchesRequest,type MarriottNativeSearchRequest,type MarriottNativeSearchPageResult} from '../src/hotel/marriott-native-search-protocol.js';
import {projectMarriottUrl,validMarriottUrlContract} from '../src/hotel/marriott-native-search-url.js';
import {performMarriottNativeSearch} from '../src/hotel/marriott-native-search-flow.js';
import {discoveryBytes} from '../src/hotel/discovery-protocol.js';
import {marriottFailureContextReasons,validMarriottDestinationFailureContext} from '../src/hotel/marriott-destination-protocol.js';
import {marriottDestinationPage} from '../src/hotel/marriott-destination-page.js';
import {hotelDiscoveryPage,type HotelEntryPageResult} from '../src/hotel/discovery-page.js';
import {HotelTabs,HotelFlowError,hotelEntryDocument,type HotelBrowserApi,type HotelTab} from '../src/hotel/tabs.js';
const label='MiamiFL, USA',request:MarriottNativeSearchRequest={source:'marriott',profile:'synthetic',action:marriottNativeSearchAction,destination:'Miami',optionLabel:label};
const page=():HotelEntryPageResult=>({state:'ready',evidence:{readyState:'complete',controls:[{tag:'input',type:'text',name:null,id:null,role:null,testId:null,label:'date-picker',relevance:'search'}],links:[],scripts:[],config:{nextData:false,nextRoot:false,envKeys:[]},pageText:[{kind:'heading',text:'Public hotel prices'}]}});
function fixture(){
 const tabs=new Map<number,HotelTab>([[1,{id:1,url:'https://unrelated.example/'}]]),injections:any[]=[],updates:unknown[]=[],created=new Set<any>();
 const hooks={allowed:true,doc:'original',pending:false,pin:()=>{},select:async():Promise<any>=>({outcome:'selection-verified',diagnostic:null,selectionReason:null,selectionEvidence:null}),submit:async():Promise<any>=>{hooks.doc='results';tabs.get(2)!.url='https://www.marriott.com/search/findHotels.mi?fromDate=2027-01-02&toDate=01%2F04%2F2027&destination='+encodeURIComponent(label)+'&token=never-export&opaque=eyJprivate';return {outcome:'submission-acknowledged',diagnostic:null,selectionReason:null,selectionEvidence:null};},read:async():Promise<any>=>page(),remove:async(id:number)=>{tabs.delete(id);}};
 const api:HotelBrowserApi={permissions:{contains:async()=>hooks.allowed},windows:{getAll:async()=>[{id:2,type:'normal'}],update:async()=>{throw Error('No focus');}},tabs:{onCreated:{addListener:fn=>created.add(fn),removeListener:fn=>created.delete(fn)},create:async options=>{assert.equal(options.active,false);const tab={id:2,...options};tabs.set(2,tab);return tab;},update:async(id,options)=>{assert.equal(options.active,undefined);updates.push(options);Object.assign(tabs.get(id)!,options);return {...tabs.get(id)!};},get:async id=>({...tabs.get(id)!,...(hooks.pending?{pendingUrl:'https://www.marriott.com/search'}:{})}),query:async()=>[...tabs.values()],remove:id=>hooks.remove(id)},scripting:{executeScript:async options=>{
  injections.push(options);assert.equal(options.world,'ISOLATED');
  if(options.func===hotelEntryDocument){hooks.pin();return [{documentId:hooks.doc,result:'ready' as any}];}
  if(options.func===hotelDiscoveryPage){assert.deepEqual(options.target.documentIds,[hooks.doc]);return [{documentId:hooks.doc,result:await hooks.read()}];}
  assert.equal(options.func,marriottDestinationPage);assert.deepEqual(options.target,{tabId:2,documentIds:['original']});assert.equal(options.args[4],label);
  const mode=options.args[3];const value=await (mode==='select'?hooks.select():hooks.submit());return value===undefined?[]:[{documentId:'original',result:value}];
 }},runtime:{id:'synthetic',getURL:name=>'chrome-extension://synthetic/'+name,onMessage:{addListener(){},removeListener(){}}}};
 return {api,hooks,tabs,injections,updates,created,run:(signal=new AbortController().signal)=>performMarriottNativeSearch(request,api,signal),actions:()=>injections.filter(call=>call.func===marriottDestinationPage).map(call=>call.args[3])};
}
test('fixed native contract rejects extra capabilities, unsafe input and forged result context',()=>{
 assert.equal(marriottNativeSearchVersion,5);assert.ok(validMarriottNativeSearchRequest(request));
 for(const extra of ['url','script','selector','tabId','account','proof','step'])assert.equal(validMarriottNativeSearchRequest({...request,[extra]:'untrusted'}),false);
 for(const optionLabel of ['',null,42,'person@example.com','account Miami','password=private','Bearer private','x'.repeat(161)])assert.equal(validMarriottNativeSearchRequest({...request,optionLabel}),false);
 const result=emptyMarriottNativeSearch(request,'permission-required');assert.ok(marriottNativeSearchMatchesRequest(result,request));
 for(const bad of [{...result,context:'authenticated'},{...result,profile:'other'},{...result,optionLabel:'Orlando'},{...result,proof:{}},{...result,selectionVerified:false,submission:'acknowledged'},{...result,navigation:'observed'},{...result,contract:{}}])assert.equal(marriottNativeSearchMatchesRequest(bad,request),false);
});
test('bounded URL exports recognized date formats and values only, never tokens, credentials or opaque strings',()=>{
 const contract=projectMarriottUrl('https://www.marriott.com/search?iso=2024-02-29&compact=20270203&slash=02%2F04%2F2027&badDate=2025-02-29&rooms=2&flag=true&lat=25.761681&lng=-80.191788&place='+encodeURIComponent(label)+'&opaque=private-token&password=secret&bad%20name=secret&duplicate=1&duplicate=2',label)!;
 assert.ok(validMarriottUrlContract(contract,label));assert.equal(contract.unsafeNamesOmitted,2);assert.equal(contract.dateValues,'observed');
 assert.deepEqual(contract.parameters.map(row=>row.kind),['date','date','date','integer','boolean','coordinate','coordinate','submitted-label','omitted','omitted','omitted']);assert.doesNotMatch(JSON.stringify(contract),/secret|private-token|password|bad name/);assert.equal(contract.parameters.find(row=>row.name==='duplicate')?.value,null);
 for(const href of ['https://www.marriott.com/account/search?date=2027-01-01','https://foreign.example/search','https://user:pass@www.marriott.com/search','https://www.marriott.com/%61ccount/search','https://www.marriott.com/search?x='+('a'.repeat(16385)),'https://www.marriott.com/search?'+Array.from({length:257},()=> 'a=1').join('&')])assert.equal(projectMarriottUrl(href,label),null);
 assert.equal(projectMarriottUrl('https://www.marriott.com/search?x=opaque',label)?.dateValues,'unavailable');
});
test('URL valued rows get caps first; oversized valued rows fail rather than truncate and malformed projection is rejected',()=>{
 const href='https://www.marriott.com/search?'+Array.from({length:40},(_,i)=>'unknown'+i+'=opaque').join('&')+'&stay=2027-01-02';const c=projectMarriottUrl(href,label)!;assert.equal(c.parameters[0]!.name,'stay');assert.equal(c.parameters.length,32);assert.equal(c.rowsOmitted,9);assert.ok(validMarriottUrlContract(c,label));
 assert.equal(projectMarriottUrl('https://www.marriott.com/search?'+Array.from({length:33},(_,i)=>'safe'+i+'=1').join('&'),label),null);
 assert.equal(projectMarriottUrl('https://www.marriott.com/search?'+Array.from({length:25},(_,i)=>'x'.repeat(62)+i+'=2027-01-01').join('&'),label),null);
 for(const bad of [{...c,extra:1},{...c,dateValues:'unavailable'},{...c,parameters:[{name:'token',kind:'integer',value:'1'}]},{...c,parameters:[{name:'x',kind:'submitted-label',value:'other'}]},{...c,parameters:[{name:'x',kind:'omitted',value:'private'}]}])assert.equal(validMarriottUrlContract(bad,label),false);
});
test('native same-origin full navigation submits once, pins result and returns no collector evidence',async()=>{
 const f=fixture(),outcome=await f.run();assert.equal(outcome.cleanupComplete,true);assert.equal(outcome.result.outcome,'url-contract');assert.equal(outcome.result.submission,'acknowledged');assert.equal(outcome.result.navigation,'observed');assert.ok(validMarriottNativeSearchResult(outcome.result));assert.equal(outcome.result.controls,null);assert.doesNotMatch(JSON.stringify(outcome.result),/Public hotel prices|never-export|eyJprivate|pageText|scripts|links/);assert.deepEqual(f.actions(),['select','submit']);assert.deepEqual([...f.tabs.keys()],[1]);assert.equal(f.created.size,0);assert.deepEqual(f.updates,[{url:'https://www.marriott.com/'}]);
});
test('same-document SPA navigation and missing/lost submit acknowledgement are observed independently without retry',async()=>{
 for(const missing of ['none','missing','throw']){
  const f=fixture();f.hooks.submit=async()=>{f.tabs.get(2)!.url='https://www.marriott.com/search?destination='+encodeURIComponent(label);if(missing==='throw')throw Error('Lost response after zero or one click');return missing==='missing'?undefined:{outcome:'submission-acknowledged',diagnostic:null,selectionReason:null,selectionEvidence:null};};
  const result=(await f.run()).result;assert.equal(result.outcome,'url-contract');assert.equal(result.submission,missing==='none'?'acknowledged':'unconfirmed');assert.equal(result.navigation,'observed');assert.deepEqual(f.actions(),['select','submit']);assert.equal(result.contract?.dateValues,'unavailable');
 }
});
test('unverified selection projects only current collector control descriptors and forbids submission',async()=>{
 const f=fixture();f.hooks.select=async()=>({outcome:'selection-unverified',diagnostic:null,selectionReason:'no-option',selectionEvidence:null});const result=(await f.run()).result;assert.equal(result.outcome,'selection-unverified');assert.equal(result.selectionVerified,false);assert.equal(result.submission,'not-attempted');assert.equal(result.controls?.[0]?.label,'date-picker');assert.deepEqual(f.actions(),['select']);assert.doesNotMatch(JSON.stringify(result),/Public hotel prices|pageText|scripts|links/);assert.ok(validMarriottNativeSearchResult(result));
});
test('r10 asynchronous original-form reads crossing deadline are timeout; acknowledgement loss never causes a retry',async t=>{
 let now=1000;t.mock.method(Date,'now',()=>now);
 for(const loss of [false,true]){const f=fixture();let submitted=false;f.hooks.submit=async()=>{submitted=true;return loss?undefined:{outcome:'submission-acknowledged',diagnostic:null,selectionReason:null,selectionEvidence:null};};f.hooks.pin=()=>{if(submitted)now+=2500;};const result=(await f.run()).result;assert.equal(result.outcome,'timeout');assert.equal(result.navigation,'not-observed');assert.equal(result.submission,loss?'unconfirmed':'acknowledged');assert.equal(result.controls,null);assert.equal(collectorCalls(f),0);assert.deepEqual(f.actions(),['select','submit']);}
});
test('privacy/refusal and off-origin/private outcomes fail finitely after one attempted submission',async()=>{
 for(const kind of ['off-origin','private','challenge','rate-limited','access-denied']){
  const f=fixture();if(kind==='off-origin'||kind==='private')f.hooks.submit=async()=>{f.tabs.get(2)!.url=kind==='off-origin'?'https://foreign.example/search':'https://www.marriott.com/reservation';return {outcome:'submission-acknowledged',diagnostic:null,selectionReason:null,selectionEvidence:null};};else f.hooks.read=async()=>({state:kind,evidence:null});
  const result=(await f.run()).result;assert.equal(result.outcome,['off-origin','private'].includes(kind)?'site-changed':kind);assert.equal(result.contract,null);assert.equal(result.controls,null);assert.equal(result.submission,'acknowledged');assert.deepEqual(f.actions(),['select','submit']);
 }
});
test('original URL/document races, malformed replies and expired total budget never submit twice',async t=>{
 for(const kind of ['url','doc','malformed-select','malformed-submit','changed-again','collector-malformed','collector-race']){
  const f=fixture();const original=f.hooks.submit;
  if(kind==='url'||kind==='doc')f.hooks.select=async()=>{if(kind==='url')f.tabs.get(2)!.url='https://www.marriott.com/changed';else f.hooks.doc='different';return {outcome:'selection-verified',diagnostic:null,selectionReason:null,selectionEvidence:null};};
  if(kind==='malformed-select')f.hooks.select=async()=>({outcome:'selection-verified',value:'private',diagnostic:null,selectionReason:null,selectionEvidence:null});
  if(kind==='malformed-submit')f.hooks.submit=async()=>({outcome:'submission-acknowledged',diagnostic:null,value:'private'});
  if(kind==='changed-again'){let pins=0;f.hooks.submit=async()=>{await original();f.hooks.pin=()=>{if(++pins>=2)f.tabs.get(2)!.url='https://www.marriott.com/changed-again';};return {outcome:'submission-acknowledged',diagnostic:null,selectionReason:null,selectionEvidence:null};};}
  if(kind==='collector-malformed')f.hooks.read=async()=>({...page(),value:'private'});
  if(kind==='collector-race')f.hooks.read=async()=>{f.hooks.doc='raced';return page();};
  const result=(await f.run()).result;assert.equal(result.outcome,kind==='changed-again'?'url-contract':'site-changed',kind);if(kind!=='changed-again')assert.equal(result.contract,null);assert.ok(f.actions().filter(mode=>mode==='submit').length<=1);
 }
 let now=1000;t.mock.method(Date,'now',()=>now);const f=fixture();f.hooks.select=async()=>{now+=60000;return {outcome:'selection-verified',diagnostic:null,selectionReason:null,selectionEvidence:null};};assert.equal((await f.run()).result.outcome,'timeout');assert.deepEqual(f.actions(),['select']);
});
test('permission, cancellation, pending navigation and owned cleanup preserve finite outcomes',async t=>{
 const denied=fixture();denied.hooks.allowed=false;assert.equal((await denied.run()).result.outcome,'permission-required');assert.deepEqual(denied.actions(),[]);
 const abort=new AbortController();abort.abort();const cancelled=fixture();assert.equal((await cancelled.run(abort.signal)).result.outcome,'cancelled');assert.deepEqual(cancelled.updates,[]);
 const during=fixture(),stop=new AbortController();during.hooks.select=async()=>{stop.abort();return {outcome:'selection-verified',diagnostic:null,selectionReason:null,selectionEvidence:null};};assert.equal((await during.run(stop.signal)).result.outcome,'cancelled');assert.deepEqual(during.actions(),['select']);assert.deepEqual([...during.tabs.keys()],[1]);
 const cleanup=fixture();cleanup.hooks.select=async()=>({outcome:'selection-unverified',diagnostic:null,selectionReason:'no-option',selectionEvidence:null});cleanup.hooks.remove=async()=>{throw Error('remove failed');};assert.equal((await cleanup.run()).result.outcome,'cleanup-failed');
 let now=1000;t.mock.method(Date,'now',()=>now);const pending=fixture();pending.hooks.submit=async()=>{pending.hooks.pending=true;return {outcome:'submission-acknowledged',diagnostic:null,selectionReason:null,selectionEvidence:null};};const get=pending.api.tabs.get;pending.api.tabs.get=async id=>{now+=2500;return get(id);};assert.equal((await pending.run()).result.outcome,'timeout');assert.deepEqual(pending.actions(),['select','submit']);
});

test('navigation arriving only at the observation boundary fails finitely with no result read or repeat',async t=>{
 let now=1000;t.mock.method(Date,'now',()=>now);const f=fixture();let submitted=false,reads=0;
 f.hooks.submit=async()=>{submitted=true;return {outcome:'submission-acknowledged',diagnostic:null,selectionReason:null,selectionEvidence:null};};
 f.hooks.pin=()=>{if(submitted){now+=2500;if(++reads===4)f.tabs.get(2)!.url='https://www.marriott.com/late-search?stay=2027-01-02';}};
 const result=(await f.run()).result;assert.equal(result.outcome,'timeout');assert.equal(result.submission,'acknowledged');assert.equal(result.navigation,'not-observed');assert.equal(result.contract,null);assert.deepEqual(f.actions(),['select','submit']);assert.equal(f.injections.filter(call=>call.func===hotelDiscoveryPage).length,0);
});

const readinessDiagnostic={stage:'input-readiness',reason:'input-missing'} as const;
const readinessResult=()=>emptyMarriottNativeSearch(request,'site-changed','selection',readinessDiagnostic);
function readinessFixture(){const f=fixture();f.hooks.select=async()=>({outcome:'site-changed',diagnostic:readinessDiagnostic,selectionReason:null,selectionEvidence:null});return f;}
const collectorCalls=(f:ReturnType<typeof fixture>)=>f.injections.filter(call=>call.func===hotelDiscoveryPage).length;
test('r4 native readiness eligibility uses exact native phase/action provenance and existing finite structural reasons',()=>{
 for(const reason of marriottFailureContextReasons){const result={...readinessResult(),diagnostic:{stage:'input-readiness' as const,reason}};assert.ok(marriottNativeFailureContextEligible(result));assert.equal(validMarriottNativeSearchResult(result),false);assert.ok(validMarriottNativeSearchResult({...result,failureContext:{status:'captured',page:page()}}));}
 const captured={...readinessResult(),failureContext:{status:'captured',page:page()}};assert.ok(validMarriottNativeSearchResult(captured));
 assert.equal(validMarriottNativeSearchResult({...captured,controls:page().evidence!.controls}),false);
 for(const change of [{phase:'destination'},{phase:'initialization'},{phase:'submission'},{phase:'result-observation'},{phase:'completed'},{outcome:'timeout'},{outcome:'access-denied'},{diagnostic:{stage:'catalog-read',reason:'input-missing'}},{diagnostic:{stage:'input-readiness',reason:'dom-limit'}},{selectionVerified:true},{submission:'unconfirmed'},{navigation:'observed'}]){
  assert.equal(marriottNativeFailureContextEligible({...readinessResult(),...change} as any),false);assert.equal(validMarriottNativeSearchResult({...captured,...change}),false);
 }
 for(const context of [undefined,null,{status:'captured',page:{...page(),private:'secret'}},{status:'captured',page:{state:'site-changed',evidence:null}},{status:'read-failed',page:page()},{status:'captured',page:page(),raw:'secret'}])assert.equal(validMarriottNativeSearchResult({...captured,failureContext:context}),false);
 const {failureContext,...oldSchema}=captured;assert.equal(validMarriottNativeSearchResult(oldSchema),false);
 for(const status of ['pin-changed','timeout','read-failed','omitted-size'])assert.ok(validMarriottNativeSearchResult({...captured,failureContext:{status,page:null}}));
});
test('r4 missing input retains primary diagnostic plus one sanitized original-pin context and never submits',async()=>{
 const f=readinessFixture();const value=page();value.evidence!.layout={totalElements:48,nativeControls:3,visibleNativeControls:2,authExcludedControls:1,openShadowHosts:0,frames:0};f.hooks.read=async()=>value;
 const outcome=await f.run(),result=outcome.result;assert.equal(result.outcome,'site-changed');assert.equal(result.phase,'selection');assert.deepEqual(result.diagnostic,readinessDiagnostic);assert.deepEqual(result.failureContext,{status:'captured',page:value});assert.equal(result.controls,null);assert.equal(result.submission,'not-attempted');assert.equal(result.navigation,'not-observed');assert.equal(result.selectionVerified,false);assert.ok(validMarriottNativeSearchResult(result));assert.equal(collectorCalls(f),1);assert.deepEqual(f.actions(),['select']);assert.deepEqual([...f.tabs.keys()],[1]);assert.equal(outcome.cleanupComplete,true);
 const read=f.injections.find(call=>call.func===hotelDiscoveryPage);assert.deepEqual(read.target,{tabId:2,documentIds:['original']});
});
test('r4 collector refusal is supplemental state rather than a replacement primary failure',async()=>{
 for(const state of ['access-denied','challenge','rate-limited'] as const){const f=readinessFixture();f.hooks.read=async()=>({state,evidence:null});const result=(await f.run()).result;assert.equal(result.outcome,'site-changed');assert.deepEqual(result.diagnostic,readinessDiagnostic);assert.deepEqual(result.failureContext,{status:'captured',page:{state,evidence:null}});assert.equal(collectorCalls(f),1);assert.deepEqual(f.actions(),['select']);}
});
test('r4 malformed/read-error/pin-race context preserves the original failure without additional action or reader',async()=>{
 for(const kind of ['malformed','error','href-race','doc-race'] as const){const f=readinessFixture();f.hooks.read=async()=>{if(kind==='error')throw Error('Raw provider diagnostic must not escape');if(kind==='href-race')f.tabs.get(2)!.url='https://www.marriott.com/changed';if(kind==='doc-race')f.hooks.doc='changed';return kind==='malformed'?{...page(),raw:'private'}:page();};const result=(await f.run()).result;assert.equal(result.outcome,'site-changed');assert.deepEqual(result.diagnostic,readinessDiagnostic);assert.equal(result.failureContext?.status,kind.endsWith('race')?'pin-changed':'read-failed');assert.equal(result.controls,null);assert.ok(validMarriottNativeSearchResult(result));assert.equal(collectorCalls(f),1);assert.deepEqual(f.actions(),['select']);assert.doesNotMatch(JSON.stringify(result),/Raw provider|private/);}
});
test('r4 supplemental deadline and cancellation do not erase the primary missing-input outcome',async t=>{
 let now=1000;t.mock.method(Date,'now',()=>now);const late=readinessFixture();late.hooks.read=async()=>{now+=60000;return page();};const expired=(await late.run()).result;assert.equal(expired.outcome,'site-changed');assert.deepEqual(expired.diagnostic,readinessDiagnostic);assert.deepEqual(expired.failureContext,{status:'timeout',page:null});assert.equal(collectorCalls(late),1);assert.deepEqual(late.actions(),['select']);
 const stopped=readinessFixture(),abort=new AbortController();stopped.hooks.read=async()=>{abort.abort();return page();};const cancelled=(await stopped.run(abort.signal)).result;assert.equal(cancelled.outcome,'site-changed');assert.deepEqual(cancelled.diagnostic,readinessDiagnostic);assert.deepEqual(cancelled.failureContext,{status:'read-failed',page:null});assert.equal(collectorCalls(stopped),1);assert.deepEqual(stopped.actions(),['select']);assert.deepEqual([...stopped.tabs.keys()],[1]);
});
test('r4 one-read invariant holds across mutually exclusive readiness, selection and navigated-result branches',async()=>{
 const readiness=readinessFixture(),unverified=fixture(),navigated=fixture();unverified.hooks.select=async()=>({outcome:'selection-unverified',diagnostic:null,selectionReason:'no-option',selectionEvidence:null});
 for(const f of [readiness,unverified,navigated]){const result=(await f.run()).result;assert.equal(collectorCalls(f),1);if(f===readiness)assert.notEqual(result.failureContext,null);else assert.equal(result.failureContext,null);}
});
test('r4 context throws remain finite; combined/context size caps omit whole context and cleanup keeps precedence',async t=>{
 const failure=readinessFixture();t.mock.method(HotelTabs.prototype,'marriottFailureContext',async()=>{throw Error('Unknown supplemental failure');});const error=(await failure.run()).result;assert.equal(error.outcome,'site-changed');assert.deepEqual(error.diagnostic,readinessDiagnostic);assert.deepEqual(error.failureContext,{status:'read-failed',page:null});t.mock.restoreAll();
 const large=page();large.evidence!.controls=Array.from({length:40},()=>({tag:'input',type:'text',name:'公'.repeat(128),id:'公'.repeat(128),role:'公'.repeat(128),testId:'公'.repeat(128),label:'公'.repeat(128),relevance:'unknown'}));const f=readinessFixture();f.hooks.read=async()=>large;const oversized=(await f.run()).result;assert.equal(oversized.failureContext?.status,'omitted-size');assert.equal(oversized.outcome,'site-changed');assert.equal(collectorCalls(f),1);
 // Exercise the outer aggregate cap even when a supplemental implementation
 // returns more than its own budget, and preserve the entire primary metadata.
 const aggregate=readinessFixture();t.mock.method(HotelTabs.prototype,'marriottFailureContext',async()=>({status:'captured' as const,page:large}));const limited=(await aggregate.run()).result;assert.deepEqual(limited.failureContext,{status:'omitted-size',page:null});assert.ok(discoveryBytes(limited)<=24*1024);assert.ok(validMarriottNativeSearchResult(limited));t.mock.restoreAll();
 const cleanup=readinessFixture();cleanup.hooks.remove=async()=>{throw Error('Owned cleanup failed');};const cleaned=await cleanup.run();assert.equal(cleaned.cleanupComplete,false);assert.equal(cleaned.result.outcome,'cleanup-failed');assert.equal(cleaned.result.failureContext,null);
});

test('r4 pending context per-read and outer timers preserve the primary and terminate the sole read',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 for(const elapsed of [4000,60000]){
  const f=readinessFixture();let started=false,release:()=>void=()=>{};f.hooks.read=async()=>{started=true;await new Promise<void>(resolve=>{release=resolve;});return page();};
  const answer=f.run();for(let i=0;i<40&&!started;i++)await new Promise(resolve=>setImmediate(resolve));assert.equal(started,true);t.mock.timers.tick(elapsed);release();
  const outcome=await answer;assert.equal(outcome.result.outcome,'site-changed');assert.deepEqual(outcome.result.diagnostic,readinessDiagnostic);assert.deepEqual(outcome.result.failureContext,{status:'timeout',page:null});assert.equal(outcome.cleanupComplete,true);assert.equal(collectorCalls(f),1);assert.deepEqual(f.actions(),['select']);
 }
});

function borrowedFixture(){
 const f=fixture(),borrowed={...request,tabId:2},forbidden:Record<string,number>={},signal=()=>new AbortController().signal;
 f.tabs.set(2,{id:2,url:'https://www.marriott.com/',active:true,status:'complete'});
 const deny=(name:string)=>{forbidden[name]=(forbidden[name]??0)+1;throw Error('Borrowed API forbidden: '+name);};
 for(const name of ['create','update','query','remove'] as const)f.api.tabs[name]=async()=>deny('tabs.'+name);
 f.api.tabs.onCreated={addListener:()=>deny('listener.add'),removeListener:()=>deny('listener.remove')};
 f.api.windows={getAll:async()=>deny('windows.getAll'),update:async()=>deny('windows.update')};
 f.api.permissions.contains=async options=>{assert.deepEqual(options,{permissions:['scripting'],origins:['https://www.marriott.com/*']});return f.hooks.allowed;};
 return {...f,borrowed,forbidden,run:(inputSignal=signal())=>performMarriottNativeSearch(borrowed,f.api,inputSignal),assertQuiet:()=>assert.deepEqual(forbidden,{})};
}
test('r5 strict optional numeric tab ID and exact existing-tab provenance never export browser ID',()=>{
 for(const tabId of [1,2,2147483647])assert.ok(validMarriottNativeSearchRequest({...request,tabId}));
 for(const tabId of [undefined,null,0,-1,2147483648,1.1,NaN,Infinity,'2',true,{},[]])assert.equal(validMarriottNativeSearchRequest({...request,tabId}),false);
 const existing={...request,tabId:2},result=emptyMarriottNativeSearch(existing,'permission-required');assert.equal(result.inspection,'existing-tab');assert.ok(marriottNativeSearchMatchesRequest(result,existing));assert.equal(Object.hasOwn(result,'tabId'),false);
 assert.equal(marriottNativeSearchMatchesRequest(result,request),false);const {inspection,...missing}=result;assert.equal(marriottNativeSearchMatchesRequest(missing,existing),false);
 for(const marker of [undefined,null,'owned','existing',[],{}])assert.equal(validMarriottNativeSearchResult({...result,inspection:marker}),false);
 assert.equal(validMarriottNativeSearchResult({...result,tabId:2}),false);
});
test('r5 borrowed homepage uses existing public modes, same-tab results and zero browser/window/listener mutations',async()=>{
 const f=borrowedFixture(),outcome=await f.run();assert.equal(outcome.result.outcome,'url-contract');assert.equal(outcome.result.inspection,'existing-tab');assert.ok(marriottNativeSearchMatchesRequest(outcome.result,f.borrowed));assert.equal(outcome.result.submission,'acknowledged');assert.equal(outcome.result.navigation,'observed');assert.equal(outcome.cleanupComplete,true);assert.deepEqual(f.actions(),['select','submit']);assert.equal(collectorCalls(f),1);assert.deepEqual([...f.tabs.keys()],[1,2]);assert.equal(f.created.size,0);assert.deepEqual(f.updates,[]);f.assertQuiet();
});
test('r5 borrowed missing, wrong-origin, userinfo, private and non-homepage targets fail before page actions',async()=>{
 for(const route of ['missing','https://foreign.example/','https://user:pass@www.marriott.com/','https://www.marriott.com/account','https://www.marriott.com/search','https://www.marriott.com/%2F']){
  const f=borrowedFixture();if(route==='missing')f.api.tabs.get=async()=>{throw Error('Target absent');};else f.tabs.get(2)!.url=route;
  const outcome=await f.run();assert.equal(outcome.result.outcome,'site-changed',route);assert.equal(outcome.result.inspection,'existing-tab');assert.equal(outcome.cleanupComplete,true);assert.deepEqual(f.actions(),[]);assert.equal(collectorCalls(f),0);f.assertQuiet();
 }
});
test('r5 constructor validates borrowed provider/ID before listeners and only permits three Marriott target methods',async()=>{
 const f=borrowedFixture(),signal=new AbortController().signal;
 for(const source of ['hilton','hyatt'] as const)assert.throws(()=>new HotelTabs(f.api,signal,source,false,2),HotelFlowError);
 for(const id of [0,-1,1.1,2147483648])assert.throws(()=>new HotelTabs(f.api,signal,'marriott',false,id),HotelFlowError);
 const tabs=new HotelTabs(f.api,signal,'marriott',false,2);await tabs.initialize();assert.equal((tabs as any).owned.size,0);const pin={documentId:'original',href:'https://www.marriott.com/'};
 for(const forbidden of [()=>tabs.open('home'),()=>tabs.navigate(2,'home'),()=>tabs.show(2),()=>tabs.confirmation(2,'a'.repeat(64)),()=>tabs.inspect(2),()=>tabs.searchDocument(2),()=>tabs.recoveryDocument(2),()=>tabs.readStaticCache(2),()=>tabs.discoverEntry(2),()=>tabs.discoverEntryLegacy(2),()=>tabs.observeMarriottDestination(2,pin,'Miami',Date.now()+30000),()=>tabs.marriottDestinationDocument(1),()=>tabs.marriottNativePage(1,pin,'Miami',label,Date.now()+30000,'select')])await assert.rejects(forbidden(),HotelFlowError);
 assert.deepEqual(await tabs.marriottFailureContext(1,pin,Date.now()+30000),{status:'read-failed',page:null});assert.equal((tabs as any).owned.size,0);assert.equal(await tabs.close(),true);f.assertQuiet();
 const unexpected=new HotelTabs(f.api,signal,'marriott',false,2);(unexpected as any).owned.add(2);assert.equal(await unexpected.close(),false);assert.equal((unexpected as any).owned.size,1);f.assertQuiet();
});
test('r5 borrowed readiness context, refusal and selection-unverified keep exact provenance and leave tab open',async()=>{
 for(const kind of ['readiness','unverified','refusal'] as const){const f=borrowedFixture();f.hooks.select=async()=>kind==='readiness'?{outcome:'site-changed',diagnostic:readinessDiagnostic,selectionReason:null,selectionEvidence:null}:kind==='unverified'?{outcome:'selection-unverified',diagnostic:null,selectionReason:'no-option',selectionEvidence:null}:{outcome:'access-denied',diagnostic:null,selectionReason:null,selectionEvidence:null};
  const outcome=await f.run();assert.equal(outcome.result.inspection,'existing-tab');assert.equal(outcome.result.outcome,kind==='readiness'?'site-changed':kind==='unverified'?'selection-unverified':'access-denied');assert.equal(outcome.result.submission,'not-attempted');assert.equal(outcome.cleanupComplete,true);assert.equal(collectorCalls(f),kind==='refusal'?0:1);assert.deepEqual(f.actions(),['select']);assert.equal(f.tabs.has(2),true);if(kind==='readiness')assert.equal(outcome.result.failureContext?.status,'captured');else assert.equal(outcome.result.failureContext,null);f.assertQuiet();}
});
test('r5 borrowed original pin races and lost submit acknowledgement never retry or adopt descendants',async()=>{
 for(const kind of ['url','doc','lost-ack'] as const){const f=borrowedFixture();if(kind==='lost-ack'){const submit=f.hooks.submit;f.hooks.submit=async()=>{await submit();f.tabs.set(3,{id:3,openerTabId:2,url:'https://www.marriott.com/'});throw Error('Lost response');};}else f.hooks.select=async()=>{if(kind==='url')f.tabs.get(2)!.url='https://www.marriott.com/changed';else f.hooks.doc='changed';return {outcome:'selection-verified',diagnostic:null,selectionReason:null,selectionEvidence:null};};
  const outcome=await f.run();assert.equal(outcome.result.outcome,kind==='lost-ack'?'url-contract':'site-changed');assert.equal(outcome.result.inspection,'existing-tab');assert.equal(outcome.result.submission,kind==='lost-ack'?'unconfirmed':'not-attempted');assert.ok(f.actions().filter(mode=>mode==='submit').length<=1);assert.equal(f.tabs.has(2),true);if(kind==='lost-ack')assert.equal(f.tabs.has(3),true);f.assertQuiet();}
});
test('r5 borrowed permission/cancellation/deadline/pending targets remain finite with no substitute or cleanup query',async t=>{
 const permission=borrowedFixture();permission.hooks.allowed=false;const denied=await permission.run();assert.equal(denied.result.outcome,'permission-required');assert.equal(denied.result.inspection,'existing-tab');assert.deepEqual(permission.actions(),[]);permission.assertQuiet();
 const stop=new AbortController();stop.abort();const cancelled=borrowedFixture();assert.equal((await cancelled.run(stop.signal)).result.outcome,'cancelled');assert.deepEqual(cancelled.actions(),[]);cancelled.assertQuiet();
 const during=borrowedFixture(),abort=new AbortController();during.hooks.select=async()=>{abort.abort();return {outcome:'selection-verified',diagnostic:null,selectionReason:null,selectionEvidence:null};};assert.equal((await during.run(abort.signal)).result.outcome,'cancelled');assert.deepEqual(during.actions(),['select']);during.assertQuiet();
 let now=1000;t.mock.method(Date,'now',()=>now);const pending=borrowedFixture();pending.hooks.pending=true;const get=pending.api.tabs.get;pending.api.tabs.get=async id=>{now+=30000;return get(id);};const waiting=await pending.run();assert.equal(waiting.result.outcome,'timeout');assert.equal(waiting.result.inspection,'existing-tab');assert.deepEqual(pending.actions(),[]);pending.assertQuiet();
 const late=borrowedFixture();late.hooks.select=async()=>{now+=60000;return {outcome:'selection-verified',diagnostic:null,selectionReason:null,selectionEvidence:null};};assert.equal((await late.run()).result.outcome,'timeout');assert.deepEqual(late.actions(),['select']);late.assertQuiet();
});
test('r10 borrowed unchanged reads crossing the observation deadline time out without controls',async t=>{
 let now=1000;t.mock.method(Date,'now',()=>now);const f=borrowedFixture();let submitted=false;f.hooks.submit=async()=>{submitted=true;return {outcome:'submission-acknowledged',diagnostic:null,selectionReason:null,selectionEvidence:null};};f.hooks.pin=()=>{if(submitted)now+=2500;};const result=(await f.run()).result;assert.equal(result.outcome,'timeout');assert.equal(result.inspection,'existing-tab');assert.equal(result.controls,null);assert.equal(result.failureContext,null);assert.equal(collectorCalls(f),0);assert.deepEqual(f.actions(),['select','submit']);f.assertQuiet();
});

test('r5 borrowed full href/document changes before selection preflight permit zero page actions',async()=>{
 for(const kind of ['href','document'] as const){const f=borrowedFixture();let reads=0;f.hooks.pin=()=>{if(++reads===2){if(kind==='href')f.tabs.get(2)!.url='https://www.marriott.com/?changed=true';else f.hooks.doc='changed';}};const result=(await f.run()).result;assert.equal(result.outcome,'site-changed');assert.equal(result.inspection,'existing-tab');assert.deepEqual(f.actions(),[]);assert.equal(collectorCalls(f),0);f.assertQuiet();}
});

test('r6 exactly observed homepage paths permit fixed borrowed selection with no browser/window/listener mutations',async()=>{
 for(const path of ['/','/default.mi']){const f=borrowedFixture();f.tabs.get(2)!.url='https://www.marriott.com'+path;f.hooks.select=async()=>({outcome:'selection-unverified',diagnostic:null,selectionReason:'no-option',selectionEvidence:null});const result=(await f.run()).result;assert.equal(result.outcome,'selection-unverified',path);assert.equal(result.inspection,'existing-tab');assert.deepEqual(f.actions(),['select']);assert.equal(collectorCalls(f),1);assert.equal(result.submission,'not-attempted');assert.equal(f.tabs.has(2),true);f.assertQuiet();}
});
test('r6 homepage allowlist rejects near, encoded, extended and unrelated routes before actions without mutation',async()=>{
 for(const path of ['/default.mi/','/default.missing','/default.mi/account','/DEFAULT.mi','/%64efault.mi','/search','/account']){const f=borrowedFixture();f.tabs.get(2)!.url='https://www.marriott.com'+path;const result=(await f.run()).result;assert.equal(result.outcome,'site-changed',path);assert.equal(result.phase,'document-pinning');assert.deepEqual(result.diagnostic,{stage:'initial-pin',reason:'url-changed'});assert.deepEqual(f.actions(),[]);assert.equal(collectorCalls(f),0);assert.equal(result.submission,'not-attempted');f.assertQuiet();}
});
test('r6 transition between allowed homepaths after the original pin still blocks all public actions',async()=>{
 for(const initial of ['/','/default.mi']){const f=borrowedFixture();f.tabs.get(2)!.url='https://www.marriott.com'+initial;let reads=0;f.hooks.pin=()=>{if(++reads===2)f.tabs.get(2)!.url='https://www.marriott.com'+(initial==='/'?'/default.mi':'/');};const result=(await f.run()).result;assert.equal(result.outcome,'site-changed');assert.deepEqual(f.actions(),[]);assert.equal(collectorCalls(f),0);assert.equal(result.submission,'not-attempted');f.assertQuiet();}
});


test('r7 native page/final reason coupling is strict, mandatory and request provenance remains exact',()=>{
 for(const reason of ['no-option','ambiguous','option-unusable','post-click'] as const){
  assert.ok(validMarriottNativeSearchPageResult({outcome:'selection-unverified',diagnostic:null,selectionReason:reason,selectionEvidence:reason==='post-click'?{reason:'value-mismatch' as const,acceptedDestination:null}:null},'select'));
  const existing={...request,tabId:321},result={...emptyMarriottNativeSearch(existing,'selection-unverified','completed'),selectionReason:reason,selectionEvidence:reason==='post-click'?{reason:'value-mismatch' as const,acceptedDestination:null}:null};
  assert.ok(marriottNativeSearchMatchesRequest(result,existing));assert.equal(marriottNativeSearchMatchesRequest(result,request),false);
  assert.equal(validMarriottNativeSearchPageResult({outcome:'selection-verified',diagnostic:null,selectionReason:reason,selectionEvidence:reason==='post-click'?{reason:'value-mismatch' as const,acceptedDestination:null}:null},'select'),false);
  assert.equal(validMarriottNativeSearchResult({...emptyMarriottNativeSearch(request,'permission-required'),selectionReason:reason,selectionEvidence:reason==='post-click'?{reason:'value-mismatch' as const,acceptedDestination:null}:null}),false);
 }
 for(const reason of [undefined,null,'unknown',42,['no-option'],{reason:'no-option'}]){
  assert.equal(validMarriottNativeSearchPageResult({outcome:'selection-unverified',diagnostic:null,selectionReason:reason,selectionEvidence:reason==='post-click'?{reason:'value-mismatch' as const,acceptedDestination:null}:null},'select'),false);
  assert.equal(validMarriottNativeSearchResult({...emptyMarriottNativeSearch(request,'selection-unverified','completed'),selectionReason:reason,selectionEvidence:reason==='post-click'?{reason:'value-mismatch' as const,acceptedDestination:null}:null}),false);
 }
 for(const outcome of ['selection-verified','submission-acknowledged','access-denied'] as const){const mode=outcome==='submission-acknowledged'?'submit':'select';assert.ok(validMarriottNativeSearchPageResult({outcome,diagnostic:null,selectionReason:null,selectionEvidence:null},mode));assert.equal(validMarriottNativeSearchPageResult({outcome,diagnostic:null},mode),false);}
 const {selectionReason,...oldResult}=emptyMarriottNativeSearch(request,'permission-required');assert.equal(validMarriottNativeSearchResult(oldResult),false);
});
test('r7 flow propagates every unverified reason but context and cleanup failures clear it',async()=>{
 for(const reason of ['no-option','ambiguous','option-unusable','post-click'] as const){const f=borrowedFixture();f.hooks.select=async()=>({outcome:'selection-unverified',diagnostic:null,selectionReason:reason,selectionEvidence:reason==='post-click'?{reason:'value-mismatch' as const,acceptedDestination:null}:null});const result=(await f.run()).result;assert.equal(result.selectionReason,reason);assert.equal(result.inspection,'existing-tab');assert.equal(collectorCalls(f),1);assert.equal(result.submission,'not-attempted');f.assertQuiet();}
 for(const kind of ['refusal','read-error','cleanup'] as const){const f=fixture();f.hooks.select=async()=>({outcome:'selection-unverified',diagnostic:null,selectionReason:'post-click',selectionEvidence:{reason:'value-mismatch',acceptedDestination:null}});if(kind==='refusal')f.hooks.read=async()=>({state:'challenge',evidence:null});if(kind==='read-error')f.hooks.read=async()=>{throw Error('supplement unavailable');};if(kind==='cleanup')f.hooks.remove=async()=>{throw Error('cleanup unavailable');};const result=(await f.run()).result;assert.notEqual(result.outcome,'selection-unverified');assert.equal(result.selectionReason,null);assert.equal(result.submission,'not-attempted');assert.ok(validMarriottNativeSearchResult(result));}
});


test('r8 page/final selection evidence coupling, exact shape and narrow privacy predicates are strict',()=>{
 const base={outcome:'selection-unverified',diagnostic:null,selectionReason:'post-click'};
 for(const reason of ['input-unavailable','catalog-invalid','value-mismatch','catalog-not-dismissed'] as const){const evidence={reason,acceptedDestination:null};assert.ok(validMarriottNativeSelectionEvidence(evidence));assert.ok(validMarriottNativeSearchPageResult({...base,selectionEvidence:evidence},'select'));assert.ok(validMarriottNativeSearchResult({...emptyMarriottNativeSearch(request,'selection-unverified','completed'),selectionReason:'post-click',selectionEvidence:evidence}));}
 for(const acceptedDestination of ['Miami Area','x'.repeat(160)])assert.ok(validMarriottNativeSelectionEvidence({reason:'value-mismatch',acceptedDestination}));
 for(const evidence of [undefined,null,{}, {reason:'unknown',acceptedDestination:null},{reason:'input-unavailable',acceptedDestination:'Miami'},{reason:'value-mismatch'},{reason:'value-mismatch',acceptedDestination:null,raw:'never-export'},...['','person@example.com','Register','Enroll','Sign out','Log out','Checkout','Saved','Recent','History','x'.repeat(161),'https://example.com/','line\nvalue',42,[]].map(acceptedDestination=>({reason:'value-mismatch',acceptedDestination}))]){assert.equal(validMarriottNativeSearchPageResult({...base,selectionEvidence:evidence},'select'),false);assert.equal(validMarriottNativeSearchResult({...emptyMarriottNativeSearch(request,'selection-unverified','completed'),selectionReason:'post-click',selectionEvidence:evidence}),false);}
 for(const selectionReason of ['no-option','ambiguous','option-unusable']){const result={...emptyMarriottNativeSearch(request,'selection-unverified','completed'),selectionReason,selectionEvidence:{reason:'value-mismatch',acceptedDestination:'Miami'}};assert.equal(validMarriottNativeSearchResult(result),false);assert.equal(validMarriottNativeSearchPageResult({...base,selectionReason,selectionEvidence:result.selectionEvidence},'select'),false);}
 const {selectionEvidence,...old}=emptyMarriottNativeSearch(request,'permission-required');assert.equal(validMarriottNativeSearchResult(old),false);assert.equal(validMarriottNativeSearchResult({...emptyMarriottNativeSearch(request,'permission-required'),selectionEvidence:{reason:'input-unavailable',acceptedDestination:null}}),false);
});
test('r8 flow carries bounded post-click evidence with provenance and clears it on changed outcomes',async()=>{
 for(const kind of ['preserve','refusal','read-error','cleanup'] as const){const f=fixture(),evidence={reason:'value-mismatch' as const,acceptedDestination:'Miami Area'};f.hooks.select=async()=>({outcome:'selection-unverified',diagnostic:null,selectionReason:'post-click',selectionEvidence:evidence});if(kind==='refusal')f.hooks.read=async()=>({state:'challenge',evidence:null});if(kind==='read-error')f.hooks.read=async()=>{throw Error('read failure');};if(kind==='cleanup')f.hooks.remove=async()=>{throw Error('cleanup failure');};const result=(await f.run()).result;assert.deepEqual(result.selectionEvidence,kind==='preserve'?evidence:null);assert.equal(result.selectionReason,kind==='preserve'?'post-click':null);assert.equal(result.submission,'not-attempted');assert.ok(validMarriottNativeSearchResult(result));}
});


test('r9 submit injection host bound is eight seconds and remains capped by the global deadline without replay',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});t.mock.method(Date,'now',()=>1000);
 for(const budget of [30000,3000]){const f=borrowedFixture(),tabs=new HotelTabs(f.api,new AbortController().signal,'marriott',false,2);await tabs.initialize();let calls=0,settled=false;f.api.scripting.executeScript=async options=>{assert.equal(options.func,marriottDestinationPage);assert.equal(options.args[3],'submit');calls++;return new Promise(()=>{});};
  const answer=tabs.marriottNativePage(2,{documentId:'original',href:'https://www.marriott.com/'},'Miami',label,1000+budget,'submit');void answer.then(()=>{settled=true;});
  const bound=Math.min(8000,budget);t.mock.timers.tick(Math.min(4000,bound-1));await new Promise(resolve=>setImmediate(resolve));assert.equal(settled,false);t.mock.timers.tick(bound-Math.min(4000,bound-1));assert.equal(await answer,null);assert.equal(calls,1);await tabs.close();f.assertQuiet();
 }
});


test('r9 a page submit-readiness timeout maps to valid submission timeout without interpreting the unconfirmed marker as a click',async()=>{
 const f=fixture();f.hooks.submit=async()=>({outcome:'timeout',diagnostic:null,selectionReason:null,selectionEvidence:null});const result=(await f.run()).result;assert.equal(result.outcome,'timeout');assert.equal(result.phase,'submission');assert.equal(result.selectionVerified,true);assert.equal(result.submission,'unconfirmed');assert.equal(result.navigation,'not-observed');assert.equal(result.diagnostic,null);assert.equal(result.selectionReason,null);assert.equal(result.selectionEvidence,null);assert.deepEqual(f.actions(),['select','submit']);assert.equal(collectorCalls(f),0);assert.ok(validMarriottNativeSearchResult(result));
});

test('r10 stable original samples preserve owned/borrowed retained-form compatibility with one strict collector',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:1000});
 for(const borrowed of [false,true]){const f=borrowed?borrowedFixture():fixture();f.hooks.submit=async()=>({outcome:'submission-acknowledged',diagnostic:null,selectionReason:null,selectionEvidence:null});let done=false;const p=f.run();void p.then(()=>{done=true;});for(let i=0;i<80&&!done;i++){await new Promise(resolve=>setImmediate(resolve));t.mock.timers.tick(250);}const out=await p;assert.equal(out.result.outcome,'retained-form');assert.equal(out.result.navigation,'retained-form');assert.equal(out.result.controls?.[0]?.label,'date-picker');assert.equal(collectorCalls(f),1);assert.deepEqual(f.actions(),['select','submit']);if(borrowed)(f as ReturnType<typeof borrowedFixture>).assertQuiet();}
});
