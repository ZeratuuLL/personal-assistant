import test from 'node:test';
import assert from 'node:assert/strict';
import {discoveryAction,discoveryKind,discoveryEntries,validDiscoveryEvidence,validDiscoveryRequest,validDiscoveryResult,discoveryMatchesRequest,type HotelDiscoveryRequest} from '../src/hotel/discovery-protocol.js';
import {emptyDiscovery,performHotelDiscovery} from '../src/hotel/discovery-flow.js';
import {hotelEntryDocument,HotelTabs,type HotelBrowserApi,type HotelTab} from '../src/hotel/tabs.js';
import {validHotelRequest,hotelFailures} from '../src/hotel/protocol.js';
import {hotelDiscoveryPage,type HotelEntryEvidence,type HotelEntryPageResult} from '../src/hotel/discovery-page.js';
const request:HotelDiscoveryRequest={source:'marriott',profile:'synthetic',step:'entry',action:discoveryAction};
const evidence=():HotelEntryEvidence=>({readyState:'complete',controls:[{tag:'input',type:'text',name:'destination',id:null,role:null,testId:null,label:'Destination',relevance:'search'}],links:[{label:'Find a hotel',path:'/search/default.mi'}],scripts:['https://www.marriott.com/assets/search.js'],config:{nextData:false,nextRoot:false,envKeys:[]}});
const layout=()=>({totalElements:20,nativeControls:10,visibleNativeControls:8,authExcludedControls:4,openShadowHosts:2,frames:1});
function fixture(){
 const tabs=new Map<number,HotelTab>([[1,{id:1,windowId:1,url:'https://unrelated.example/'}]]),updates:unknown[]=[],injections:unknown[]=[],created=new Set<(tab:HotelTab)=>void>();let next=2;
 const hooks={allowed:true,read:():HotelEntryPageResult=>({state:'ready',evidence:evidence()}),remove:async(id:number)=>{tabs.delete(id);}};
 const api:HotelBrowserApi={permissions:{contains:async options=>{assert.deepEqual(options.origins,['https://www.marriott.com/*']);return hooks.allowed;}},windows:{getAll:async()=>[{id:1,type:'normal'}],update:async()=>{throw Error('Must remain background');}},tabs:{onCreated:{addListener:fn=>{created.add(fn);},removeListener:fn=>{created.delete(fn);}},create:async options=>{assert.equal(options.active,false);const tab={id:next++,...options};tabs.set(tab.id,tab);return tab;},update:async(id,options)=>{updates.push(options);assert.equal(options.active,undefined);Object.assign(tabs.get(id)!,options);return {...tabs.get(id)!};},get:async id=>{if(!tabs.has(id))throw Error('Closed');return {...tabs.get(id)!};},query:async()=>[...tabs.values()],remove:id=>hooks.remove(id)},scripting:{executeScript:async options=>{injections.push(options);assert.equal(options.world,'ISOLATED');assert.ok(options.func===hotelEntryDocument||options.func===hotelDiscoveryPage);return [{documentId:'doc-a',result:(options.func===hotelEntryDocument?'ready':hooks.read()) as any}];}},runtime:{id:'synthetic',getURL:name=>'chrome-extension://synthetic/'+name,onMessage:{addListener:()=>{},removeListener:()=>{}}}};
 return {api,hooks,tabs,updates,injections,created,run:(signal=new AbortController().signal)=>performHotelDiscovery(request,api,signal)};
}
test('fixed discovery requests cannot carry account proof or browser control arguments',()=>{
 assert.equal(discoveryAction,'dev-discover-hotel-entry-v2');assert.equal(discoveryKind,'hotel-entry-evidence-v2');
 assert.equal(validDiscoveryRequest({...request,action:'dev-discover-hotel-entry-v1'}),false);
 assert.deepEqual(discoveryEntries,{marriott:'https://www.marriott.com/',hyatt:'https://www.hyatt.com/en-US/home?searchLang=en'});
 assert.ok(validDiscoveryRequest(request));assert.ok(validDiscoveryRequest({...request,source:'hyatt'}));
 for(const extra of ['url','script','selector','tabId','origin','expected'])assert.equal(validDiscoveryRequest({...request,[extra]:'untrusted'}),false);
 for(const source of ['hilton','ihg','unknown'])assert.equal(validDiscoveryRequest({...request,source}),false);
 assert.equal(validHotelRequest({...request,action:'attach',salt:'a'.repeat(64),nonce:'b'.repeat(64)}),false);
});
test('results require exact unverified context, matching scope, bounded safe metadata and finite phases',()=>{
 const result={...emptyDiscovery(request,'ready','completed'),evidence:evidence()};assert.ok(discoveryMatchesRequest(result,request));
 for(const bad of [{...result,context:'authenticated'},{...result,proof:{salt:'a'}},{...result,phase:'inspection'},{...result,source:'hyatt'},{...result,evidence:{...evidence(),controls:[{...evidence().controls[0],label:'person@example.com'}]}},{...result,evidence:{...evidence(),links:[{label:'Account',path:'/account/123456789'}]}},{...result,evidence:{...evidence(),scripts:['https://evil.example/assets/search.js']}},{...result,evidence:{...evidence(),scripts:['https://www.marriott.com/assets/search.js?token=secret']}}])assert.equal(discoveryMatchesRequest(bad,request),false);
 assert.equal(validDiscoveryResult({...emptyDiscovery(request,'cleanup-failed'),phase:'inspection'}),false);
 for(const control of ['password','hidden','email'])assert.equal(validDiscoveryResult({...result,evidence:{...evidence(),controls:[{...evidence().controls[0],type:control}]}}),false);
 assert.equal(validDiscoveryResult({...result,evidence:{...evidence(),config:{...evidence().config,extra:'x'.repeat(30000)}}}),false);
});
test('optional layout requires six exact bounded integer counts and their structural relationships',()=>{
 const result={...emptyDiscovery(request,'ready','completed'),evidence:{...evidence(),layout:layout()}};
 assert.ok(validDiscoveryResult(result));assert.ok(validDiscoveryResult({...result,evidence:evidence()}),'legacy ready evidence remains valid');
 const check=(value:unknown)=>validDiscoveryResult({...result,evidence:{...evidence(),layout:value}});
 for(const field of Object.keys(layout())){
  for(const invalid of [-1,0.5,24001,NaN,Infinity,'1',null,true,undefined])assert.equal(check({...layout(),[field]:invalid}),false,field+' invalid count');
  const missing:Record<string,number>={...layout()};delete missing[field];assert.equal(check(missing),false,field+' required');
 }
 for(const invalid of [null,undefined,[],{...layout(),extra:1},{...layout(),totalElements:9},{...layout(),visibleNativeControls:11},{...layout(),authExcludedControls:9},{...layout(),openShadowHosts:21},{...layout(),frames:21}])assert.equal(check(invalid),false);
 assert.ok(check(Object.fromEntries(Object.keys(layout()).map(key=>[key,24000]))),'inclusive numeric upper boundary');
});
test('only empty unrecognized inspection evidence may retain layout; legacy null and metadata-only ready remain valid',()=>{
 const empty={...evidence(),controls:[],links:[],scripts:[],layout:layout()};
 const result={...emptyDiscovery(request,'entry-unrecognized','inspection'),evidence:empty};
 assert.ok(validDiscoveryResult(result));assert.ok(validDiscoveryResult(emptyDiscovery(request,'entry-unrecognized','inspection')));
 assert.equal(validDiscoveryResult({...result,evidence:{...empty,layout:undefined}}),false);
 assert.equal(validDiscoveryResult({...result,evidence:{...evidence(),controls:[],links:[],scripts:[]}}),false);
 for(const field of ['controls','links','scripts'] as const)assert.equal(validDiscoveryResult({...result,evidence:{...empty,[field]:evidence()[field]}}),false);
 for(const phase of ['initialization','entry-document','completed','cleanup'])assert.equal(validDiscoveryResult({...result,phase}),false);
 for(const outcome of [...hotelFailures,'challenge','rate-limited'])assert.equal(validDiscoveryResult({...result,outcome,phase:outcome==='cleanup-failed'?'cleanup':'inspection'}),false);
 assert.ok(validDiscoveryResult({...emptyDiscovery(request,'ready','completed'),evidence:{...evidence(),controls:[]}}));
 assert.ok(validDiscoveryResult({...emptyDiscovery(request,'ready','completed'),evidence:{...evidence(),controls:[],layout:layout()}}));
});
test('discovery reads one fixed owned inactive page then acknowledges cleanup',async()=>{
 const f=fixture(),result=await f.run();assert.equal(result.result.outcome,'ready');assert.equal(result.result.phase,'completed');assert.equal(result.cleanupComplete,true);assert.deepEqual(f.updates,[{url:discoveryEntries.marriott}]);assert.deepEqual([...f.tabs.keys()],[1]);assert.equal(f.created.size,0);assert.ok(discoveryMatchesRequest(result.result,request));
});
test('missing optional site grant opens no tab and does not run account inspection',async()=>{
 const f=fixture();f.hooks.allowed=false;const result=await f.run();assert.equal(result.result.outcome,'permission-required');assert.equal(result.result.phase,'initialization');assert.deepEqual(f.updates,[]);assert.deepEqual(f.injections,[]);assert.deepEqual([...f.tabs.keys()],[1]);
});
test('refusal and challenge end the operation after one navigation without retry or evidence',async()=>{
 for(const state of ['access-denied','challenge','rate-limited'] as const){const f=fixture();f.hooks.read=()=>({state,evidence:null});const result=await f.run();assert.equal(result.result.outcome,state);assert.equal(result.result.evidence,null);assert.equal(result.result.phase,'inspection');assert.equal(f.updates.length,1);assert.deepEqual([...f.tabs.keys()],[1]);}
});
test('cleanup failure overrides usable evidence; cancellation is finite and has no focus',async()=>{
 const f=fixture();f.hooks.read=()=>({state:'ready',evidence:{...evidence(),layout:layout()}});f.hooks.remove=async()=>{throw Error('Cannot remove synthetic tab');};const result=await f.run();assert.equal(result.cleanupComplete,false);assert.equal(result.result.outcome,'cleanup-failed');assert.equal(result.result.phase,'cleanup');assert.equal(result.result.evidence,null);
 const cancelled=fixture(),abort=new AbortController();abort.abort();const stopped=await cancelled.run(abort.signal);assert.equal(stopped.result.outcome,'cancelled');assert.deepEqual([...cancelled.tabs.keys()],[1]);
});

test('zero-signal discovery is unrecognized rather than successful or refused',async()=>{
 const f=fixture();const empty={...evidence(),controls:[],links:[],scripts:[]};f.hooks.read=()=>({state:'ready',evidence:empty});
 const {result,cleanupComplete}=await f.run();assert.equal(result.outcome,'entry-unrecognized');assert.equal(result.phase,'inspection');assert.equal(result.evidence,null);assert.equal(cleanupComplete,true);assert.equal(f.updates.length,1);
 assert.equal(validDiscoveryResult({...emptyDiscovery(request,'ready','completed'),evidence:empty}),false);
 assert.equal(validDiscoveryResult(emptyDiscovery(request,'network-error','cleanup')),false);
});
test('unrecognized output keeps only the latest bounded layout after the existing readiness allowance',async t=>{
 const f=fixture();let now=1000,reads=0;t.mock.method(Date,'now',()=>now);
 f.hooks.read=()=>{now+=4000;reads++;return {state:'ready',evidence:{...evidence(),controls:[],links:[],scripts:[],layout:{...layout(),totalElements:20+reads}}};};
 const {result,cleanupComplete}=await f.run();
 assert.equal(result.outcome,'entry-unrecognized');assert.equal(result.phase,'inspection');assert.equal(reads,3);
 assert.equal(result.evidence?.layout?.totalElements,23);assert.ok(validDiscoveryResult(result));
 assert.equal(f.updates.length,1);assert.equal(cleanupComplete,true);
});
test('discovery tabs cannot call account, confirmation or focus operations',async()=>{
 const f=fixture(),tabs=new HotelTabs(f.api,new AbortController().signal,'marriott');await tabs.initialize();const id=await tabs.open('home');
 await assert.rejects(tabs.inspect(id));await assert.rejects(tabs.searchDocument(id));await assert.rejects(tabs.show(id));await assert.rejects(tabs.confirmation(id,'a'.repeat(64)));await assert.rejects(tabs.open('confirmation','a'.repeat(64)));
 assert.equal(f.injections.length,0);assert.equal(await tabs.close(),true);
});


test('client-rendered search controls get one bounded readiness allowance in the same tab',async()=>{
 const f=fixture();let reads=0;
 f.hooks.read=()=>({state:'ready',evidence:++reads<3?{...evidence(),readyState:'interactive',controls:[],links:[],scripts:[]}:evidence()});
 const {result,cleanupComplete}=await f.run();
 assert.equal(result.outcome,'ready');assert.equal(result.evidence?.controls[0]?.name,'destination');
 assert.equal(reads,3);assert.equal(f.updates.length,1);assert.equal(cleanupComplete,true);assert.deepEqual([...f.tabs.keys()],[1]);
});
test('late refusal overrides an earlier shell without retaining its metadata',async()=>{
 const f=fixture();let reads=0;
 f.hooks.read=()=>++reads===1?{state:'ready',evidence:{...evidence(),controls:[],layout:layout()}}:{state:'access-denied',evidence:null};
 const {result,cleanupComplete}=await f.run();
 assert.equal(result.outcome,'access-denied');assert.equal(result.evidence,null);assert.equal(reads,2);
 assert.equal(f.updates.length,1);assert.equal(cleanupComplete,true);
});
test('metadata-only pages finish after the bounded allowance with the latest read',async t=>{
 const f=fixture();let now=1000,reads=0;t.mock.method(Date,'now',()=>now);
 f.hooks.read=()=>{now+=4000;reads++;return {state:'ready',evidence:{...evidence(),controls:[],links:[{label:'Find a hotel',path:'/search/latest'+reads+'.mi'}]}};};
 const {result,cleanupComplete}=await f.run();
 assert.equal(result.outcome,'ready');assert.equal(reads,3);assert.equal(result.evidence?.links[0]?.path,'/search/latest3.mi');
 assert.equal(f.updates.length,1);assert.equal(cleanupComplete,true);
});
test('cancellation during control readiness closes only the owned tab',async()=>{
 const f=fixture(),abort=new AbortController();let reads=0;
 f.hooks.read=()=>{reads++;queueMicrotask(()=>abort.abort());return {state:'ready',evidence:{...evidence(),controls:[],layout:layout()}};};
 const {result,cleanupComplete}=await f.run(abort.signal);
 assert.equal(result.outcome,'cancelled');assert.equal(result.evidence,null);assert.equal(reads,1);assert.equal(cleanupComplete,true);assert.deepEqual([...f.tabs.keys()],[1]);
});

test('a later pending document cannot restart the allowance or revive shell evidence',async t=>{
 const f=fixture();let now=1000,reads=0;t.mock.method(Date,'now',()=>now);
 f.hooks.read=()=>{now+=4000;return ++reads===1?{state:'ready',evidence:{...evidence(),controls:[],layout:layout()}}:{state:'pending',evidence:null};};
 const {result,cleanupComplete}=await f.run();
 assert.equal(result.outcome,'timeout');assert.equal(result.evidence,null);assert.equal(reads,3);
 assert.equal(f.updates.length,1);assert.equal(cleanupComplete,true);
});
test('invalid latest layout and the overall deadline discard all earlier evidence',async t=>{
 const f=fixture();let reads=0;
 f.hooks.read=()=>({state:'ready',evidence:{...evidence(),controls:[],layout:{...layout(),frames:++reads===1?1:21}}});
 const invalid=await f.run();assert.equal(invalid.result.outcome,'site-changed');assert.equal(invalid.result.evidence,null);assert.equal(reads,2);assert.equal(invalid.cleanupComplete,true);
 let now=1000;t.mock.method(Date,'now',()=>now);const expired=fixture();
 expired.hooks.read=()=>{now+=45000;return {state:'ready',evidence:{...evidence(),layout:layout()}};};
 const timedOut=await expired.run();assert.equal(timedOut.result.outcome,'timeout');assert.equal(timedOut.result.evidence,null);assert.equal(timedOut.cleanupComplete,true);
});


test('v2 controls require finite relevance and Hyatt-only exact generic role/type variants',()=>{
 const check=(control:unknown,source:'marriott'|'hyatt'='hyatt')=>validDiscoveryEvidence({...evidence(),controls:[control],scripts:[]},source);
 const native=evidence().controls[0]!;assert.ok(check(native));assert.ok(check({...native,relevance:'unknown'}));
 for(const relevance of [undefined,null,'',false,'known','SEARCH',0,['search'],{value:'search'}])assert.equal(check({...native,relevance}),false);
 const {relevance,...missing}=native;assert.equal(check(missing),false);
 for(const role of ['button','searchbox','combobox']){
  const element={...native,tag:'element',type:null,role};assert.ok(check(element));assert.equal(check(element,'marriott'),false);
  for(const type of ['button','text','search','hidden','password','email',''])assert.equal(check({...element,type}),false);
 }
 for(const role of [null,'radio','checkbox','textbox','Button','button combobox',''])assert.equal(check({...native,tag:'element',type:null,role}),false);
 for(const tag of ['div',['input'],['element'],{value:'input'}])assert.equal(check({...native,tag}),false);assert.equal(check({...native,extra:'unexpected'}),false);
 assert.equal(validDiscoveryResult({...emptyDiscovery(request,'ready','completed'),kind:'hotel-entry-evidence-v1',evidence:evidence()}),false);
});

test('unknown controls preserve the readiness allowance until later search controls appear',async()=>{
 const f=fixture();let reads=0;
 f.hooks.read=()=>({state:'ready',evidence:++reads<3?{...evidence(),controls:[{...evidence().controls[0]!,relevance:'unknown',name:'preferences'}]}:evidence()});
 const {result,cleanupComplete}=await f.run();assert.equal(reads,3);assert.equal(result.outcome,'ready');
 assert.equal(result.evidence?.controls[0]?.relevance,'search');assert.equal(result.evidence?.controls[0]?.name,'destination');
 assert.equal(f.updates.length,1);assert.equal(cleanupComplete,true);
});

test('unknown-only controls return the latest descriptors after the full bounded allowance',async t=>{
 const f=fixture();let now=1000,reads=0;t.mock.method(Date,'now',()=>now);
 f.hooks.read=()=>{now+=4000;reads++;return {state:'ready',evidence:{...evidence(),controls:[{...evidence().controls[0]!,relevance:'unknown',name:'candidate-'+reads}],links:[],scripts:[]}};};
 const {result,cleanupComplete}=await f.run();assert.equal(reads,3);assert.equal(result.outcome,'ready');
 assert.equal(result.evidence?.controls[0]?.name,'candidate-3');assert.equal(result.evidence?.controls[0]?.relevance,'unknown');
 assert.equal(f.updates.length,1);assert.equal(cleanupComplete,true);
});

test('late refusal overrides unknown control descriptors without retaining evidence',async()=>{
 const f=fixture();let reads=0;
 f.hooks.read=()=>++reads===1?{state:'ready',evidence:{...evidence(),controls:[{...evidence().controls[0]!,relevance:'unknown'}]}}:{state:'access-denied',evidence:null};
 const {result,cleanupComplete}=await f.run();assert.equal(reads,2);assert.equal(result.outcome,'access-denied');assert.equal(result.evidence,null);
 assert.equal(f.updates.length,1);assert.equal(cleanupComplete,true);
});
