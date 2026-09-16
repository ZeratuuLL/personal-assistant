import test from 'node:test';
import assert from 'node:assert/strict';
import {discoveryAction,discoveryKind,discoveryEntries,discoveryRevision,validDiscoveryEvidence,validHotelEntryPageResult,validDiscoveryRequest,validDiscoveryResult,discoveryMatchesRequest,type HotelDiscoveryRequest} from '../src/hotel/discovery-protocol.js';
import {emptyDiscovery,performHotelDiscovery} from '../src/hotel/discovery-flow.js';
import {hotelEntryDocument,HotelTabs,type HotelBrowserApi,type HotelTab} from '../src/hotel/tabs.js';
import {validHotelRequest,hotelFailures} from '../src/hotel/protocol.js';
import {hotelDiscoveryPage,type HotelEntryEvidence,type HotelEntryPageResult} from '../src/hotel/discovery-page.js';
const request:HotelDiscoveryRequest={source:'marriott',profile:'synthetic',step:'entry',action:discoveryAction};
const evidence=():HotelEntryEvidence=>({readyState:'complete',controls:[{tag:'input',type:'text',name:'destination',id:null,role:null,testId:null,label:'Destination',relevance:'search'}],links:[{label:'Find a hotel',path:'/search/default.mi'}],scripts:['https://www.marriott.com/assets/search.js'],config:{nextData:false,nextRoot:false,envKeys:[]}});
const layout=()=>({totalElements:20,nativeControls:10,visibleNativeControls:8,authExcludedControls:4,openShadowHosts:2,frames:1});
function fixture(scope:HotelDiscoveryRequest=request){
 const tabs=new Map<number,HotelTab>([[1,{id:1,windowId:1,url:'https://unrelated.example/'}]]),updates:unknown[]=[],injections:unknown[]=[],created=new Set<(tab:HotelTab)=>void>();let next=2;
 const hooks={allowed:true,read:():HotelEntryPageResult=>({state:'ready',evidence:evidence()}),remove:async(id:number)=>{tabs.delete(id);}};
 const api:HotelBrowserApi={permissions:{contains:async options=>{assert.deepEqual(options.origins,[new URL(discoveryEntries[scope.source]).origin+'/*']);return hooks.allowed;}},windows:{getAll:async()=>[{id:1,type:'normal'}],update:async()=>{throw Error('Must remain background');}},tabs:{onCreated:{addListener:fn=>{created.add(fn);},removeListener:fn=>{created.delete(fn);}},create:async options=>{assert.equal(options.active,false);const tab={id:next++,...options};tabs.set(tab.id,tab);return tab;},update:async(id,options)=>{updates.push(options);assert.equal(options.active,undefined);Object.assign(tabs.get(id)!,options);return {...tabs.get(id)!};},get:async id=>{if(!tabs.has(id))throw Error('Closed');return {...tabs.get(id)!};},query:async()=>[...tabs.values()],remove:id=>hooks.remove(id)},scripting:{executeScript:async options=>{injections.push(options);assert.equal(options.world,'ISOLATED');assert.ok(options.func===hotelEntryDocument||options.func===hotelDiscoveryPage);return [{documentId:'doc-a',result:(options.func===hotelEntryDocument?'ready':hooks.read()) as any}];}},runtime:{id:'synthetic',getURL:name=>'chrome-extension://synthetic/'+name,onMessage:{addListener:()=>{},removeListener:()=>{}}}};
 return {api,hooks,tabs,updates,injections,created,run:(signal=new AbortController().signal)=>performHotelDiscovery(scope,api,signal)};
}
test('fixed discovery requests cannot carry account proof or browser control arguments',()=>{
 assert.equal(discoveryAction,'dev-discover-hotel-entry-v2');assert.equal(discoveryKind,'hotel-entry-evidence-v2');
 assert.equal(validDiscoveryRequest({...request,action:'dev-discover-hotel-entry-v1'}),false);
 assert.deepEqual(discoveryEntries,{marriott:'https://www.marriott.com/',hyatt:'https://www.hyatt.com/'});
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


test('optional publicFrames validates exact Hyatt-only declarations and visible-only metadata',()=>{
 assert.equal(discoveryRevision,10);
 const frame={kind:'hyatt-src',path:'/booking',id:'booking-frame',title:'Book a stay',visible:true};
 const base={...evidence(),scripts:[]};
 const check=(publicFrames:unknown,source:'marriott'|'hyatt'='hyatt')=>validDiscoveryEvidence({...base,publicFrames},source);
 assert.ok(check([frame]));assert.ok(check([{...frame,path:'/reservations/search'}]));assert.ok(check([]));assert.ok(check([{...frame,id:null,title:null}]));
 assert.ok(validDiscoveryEvidence({...base,layout:layout(),publicFrames:[frame]},'hyatt'));
 for(const kind of ['srcdoc','blank']){
  assert.ok(check([{...frame,kind,path:null}]));assert.equal(check([{...frame,kind}]),false);
 }
 for(const bad of [null,undefined,{},'frame',[null],Array.from({length:9},()=>frame)])assert.equal(check(bad),false);
 assert.ok(check(Array.from({length:8},()=>frame)));
 assert.equal(check([frame],'marriott'),false);assert.equal(check([],'marriott'),false);
 for(const key of Object.keys(frame)){
  const missing:Record<string,unknown>={...frame};delete missing[key];assert.equal(check([missing]),false,key+' required');
 }
 for(const bad of [{...frame,extra:'private'},{...frame,src:'https://www.hyatt.com/'},{...frame,visible:false},{...frame,visible:1},{...frame,visible:'true'},
  ...[null,undefined,0,['hyatt-src'],'same-origin','HYATT-SRC',''].map(kind=>({...frame,kind})),
  ...[null,undefined,[],0,'','booking','//evil.example/booking','https://www.hyatt.com/booking','/booking?secret=x','/booking#private','/booking\\private','/booking private','/booking\nprivate',
   '/booking/%70rivate','/booking/../public','/booking/./public','/765432109','/person@example.com','/eyJabcdefghijklmno0123456789','/'+('a'.repeat(512)),
   '/account','/profile','/password','/passcode','/credential','/username','/email','/authenticate','/sign_in','/log-out','/register','/enroll','/member','/loyalty','/bonvoy','/worldofhyatt','/confirmation','/payment','/receipt','/checkout','/reservations/confirmation',
  ].map(path=>({...frame,path})),
 ])assert.equal(check([bad]),false,JSON.stringify(bad));
 for(const key of ['id','title'])for(const value of [undefined,0,[],{},'','x'.repeat(129),'person@example.com','765432109','sessionToken=private','eyJabcdefghijklmno0123456789','My account','Member benefits','Payment'])assert.equal(check([{...frame,[key]:value}]),false,key+' '+JSON.stringify(value));
 assert.ok(check([{...frame,path:'/'+('a'.repeat(511)),id:'x'.repeat(128),title:'x'.repeat(128)}]));
 const crowded={...base,controls:Array.from({length:40},()=>({...base.controls[0]!,type:'x'.repeat(128),name:'x'.repeat(128),id:'x'.repeat(128),role:'x'.repeat(128),testId:'x'.repeat(128),label:'中'.repeat(128)})),publicFrames:[frame]};
 assert.equal(validDiscoveryEvidence(crowded,'hyatt'),false,'existing evidence byte limit includes frame metadata');
});

test('frame-only evidence remains unrecognized through the bounded readiness allowance and cleanup',async t=>{
 const hyatt:HotelDiscoveryRequest={...request,source:'hyatt'},f=fixture(hyatt);let now=1000,reads=0;t.mock.method(Date,'now',()=>now);
 const frameOnly:HotelEntryEvidence={...evidence(),controls:[],links:[],scripts:[],layout:layout(),publicFrames:[{kind:'hyatt-src',path:'/booking',id:null,title:null,visible:true}]};
 assert.ok(validDiscoveryResult({...emptyDiscovery(hyatt,'entry-unrecognized','inspection'),evidence:frameOnly}));
 assert.equal(validDiscoveryResult({...emptyDiscovery(hyatt,'ready','completed'),evidence:frameOnly}),false);
 const {layout:ignored,...withoutLayout}=frameOnly;
 assert.equal(validDiscoveryResult({...emptyDiscovery(hyatt,'entry-unrecognized','inspection'),evidence:withoutLayout}),false);
 f.hooks.read=()=>{now+=4000;reads++;return {state:'ready',evidence:{...frameOnly,publicFrames:[{...frameOnly.publicFrames![0]!,id:'frame-'+reads}]}};};
 const {result,cleanupComplete}=await f.run();
 assert.equal(result.outcome,'entry-unrecognized');assert.equal(result.phase,'inspection');assert.equal(reads,3);assert.equal(cleanupComplete,true);
 assert.equal(result.evidence?.publicFrames?.[0]?.id,'frame-3');assert.ok(validDiscoveryResult(result));assert.equal(f.updates.length,1);assert.deepEqual([...f.tabs.keys()],[1]);
});


test('Hyatt diagnostics require exact bounded records and never accept account or raw frame metadata',()=>{
 const diagnostics={omittedControls:{hidden:0,privateType:0,authContext:0,labelExcluded:0},customHosts:[{tag:'hotel-search',openShadow:true,nativeControls:2,genericControls:1}],frames:[{reason:'public',origin:'https://www.hyatt.com'}]};
 const check=(value:unknown,source:'marriott'|'hyatt'='hyatt')=>validDiscoveryEvidence({...evidence(),scripts:[],diagnostics:value},source);
 assert.ok(check(diagnostics));assert.equal(check(diagnostics,'marriott'),false);
 for(const value of [undefined,null,[],{},'diagnostic',{...diagnostics,extra:0}])assert.equal(check(value),false);
 for(const key of Object.keys(diagnostics)){const missing:Record<string,unknown>={...diagnostics};delete missing[key];assert.equal(check(missing),false);}
 for(const key of Object.keys(diagnostics.omittedControls)){
  const missing:Record<string,unknown>={...diagnostics.omittedControls};delete missing[key];assert.equal(check({...diagnostics,omittedControls:missing}),false);
  for(const value of [-1,.5,24001,NaN,Infinity,'1',true,null,undefined])assert.equal(check({...diagnostics,omittedControls:{...diagnostics.omittedControls,[key]:value}}),false);
 }
 assert.ok(check({...diagnostics,omittedControls:{hidden:24000,privateType:24000,authContext:24000,labelExcluded:24000}}));
 assert.equal(check({...diagnostics,omittedControls:{...diagnostics.omittedControls,secret:0}}),false);
 const host=diagnostics.customHosts[0]!;
 assert.ok(check({...diagnostics,customHosts:Array.from({length:32},()=>host)}));assert.equal(check({...diagnostics,customHosts:Array.from({length:33},()=>host)}),false);
 for(const key of Object.keys(host)){const missing:Record<string,unknown>={...host};delete missing[key];assert.equal(check({...diagnostics,customHosts:[missing]}),false);}
 for(const bad of [null,{},'host',{...host,extra:1},{...host,openShadow:1},{...host,openShadow:'true'},
  ...['','DIV','div','Hotel-Search','widget-765432109','account-widget','member-widget','worldofhyatt-widget','person@example.com','widget-eyJabcdefghijklmno0123456789','x-'+('x'.repeat(127))].map(tag=>({...host,tag})),
  ...['nativeControls','genericControls'].flatMap(key=>[-1,.5,24001,'1',null,undefined].map(value=>({...host,[key]:value}))),
 ])assert.equal(check({...diagnostics,customHosts:[bad]}),false,JSON.stringify(bad));
 const frame=diagnostics.frames[0]!;
 for(const reason of ['hidden','private-context','path-rejected','public'])assert.ok(check({...diagnostics,frames:[{reason,origin:null}]}));
 assert.ok(check({...diagnostics,frames:[{reason:'foreign-origin',origin:'https://booking.example'}]}));
 assert.ok(check({...diagnostics,frames:Array.from({length:8},()=>frame)}));assert.equal(check({...diagnostics,frames:Array.from({length:9},()=>frame)}),false);
 for(const bad of [null,{},'frame',{...frame,path:'/booking'},{...frame,src:'https://www.hyatt.com/'},{reason:'hidden'},{origin:null},
  ...['hidden','private-context','path-rejected'].map(reason=>({...frame,reason})),{reason:'foreign-origin',origin:null},{reason:'foreign-origin',origin:'https://www.hyatt.com'},
  ...['unknown',undefined,null,1,['public']].map(reason=>({...frame,reason})),
  ...['http://www.hyatt.com','https://booking.example','https://www.hyatt.com/','https://www.hyatt.com/path','https://www.hyatt.com?secret=x','https://www.hyatt.com#fragment','https://person:secret@www.hyatt.com','https://account.example','https://765432109.example','https://person@example.com','https://eyJabcdefghijklmno0123456789.example',1,[],undefined].map(origin=>({...frame,origin})),
 ])assert.equal(check({...diagnostics,frames:[bad]}),false,JSON.stringify(bad));
});


test('Marriott pageText validates exact public rows, deduplication, source scope and both caps',()=>{
 const row={kind:'leaf',text:'Please try again later.'};
 const check=(pageText:unknown,source:'marriott'|'hyatt'='marriott')=>validDiscoveryEvidence({...evidence(),scripts:[],pageText},source);
 assert.ok(check([]));assert.ok(check([row]));assert.equal(check([],'hyatt'),false);assert.equal(check([row],'hyatt'),false);
 for(const kind of ['title','heading','status','leaf'])assert.ok(check([{...row,kind}]));
 assert.ok(check([{...row,text:'x'.repeat(160)}]));
 assert.ok(check(Array.from({length:12},(_,i)=>({...row,text:'Public text '+i}))));
 for(const bad of [null,undefined,{},'text',[null],Array.from({length:13},(_,i)=>({...row,text:'Public text '+i})),[row,row],
  [{text:row.text}],[{kind:row.kind}],[{...row,extra:'private'}],[{...row,kind:['leaf']}],[{...row,kind:'body'}],
  ...['',' ','x'.repeat(161),'person@example.com','765432109','sessionToken=private','eyJabcdefghijklmno0123456789',
   'token=private','API key: private','access token private','apiKey: private','secret=private','authorization: private','My account','Your recent search was Miami','Saved trips','Payment receipt',
   '<b>raw markup</b>','See https://example.com/private','line\nline'].map(text=>[{...row,text}]),
  ...[undefined,null,0,[],{}].map(text=>[{...row,text}]),
  Array.from({length:5},(_,i)=>({...row,text:'中'.repeat(159)+i})),
 ])assert.equal(check(bad),false,JSON.stringify(bad));
 assert.ok(check([{kind:'leaf',text:'Same text'},{kind:'heading',text:'Same text'}]));
});

test('Marriott diagnostics require empty custom hosts and4 frames with source-aware declared origins',()=>{
 const diagnostics={omittedControls:{hidden:0,privateType:0,authContext:0,labelExcluded:0},customHosts:[],frames:[]};
 const check=(frames:unknown,extra:object={})=>validDiscoveryEvidence({...evidence(),diagnostics:{...diagnostics,frames,...extra}},'marriott');
 assert.ok(check([]));
 for(const reason of ['hidden','private-context','path-rejected','public'])assert.ok(check([{reason,origin:null}]));
 assert.ok(check([{reason:'public',origin:'https://www.marriott.com'}]));
 assert.ok(check([{reason:'foreign-origin',origin:'https://www.hyatt.com'}]));
 assert.ok(check(Array.from({length:4},()=>({reason:'public',origin:'https://www.marriott.com'}))));
 assert.equal(check(Array.from({length:5},()=>({reason:'public',origin:'https://www.marriott.com'}))),false);
 assert.equal(check([],{customHosts:[{tag:'public-widget',openShadow:false,nativeControls:0,genericControls:0}]}),false);
 for(const frame of [{reason:'public',origin:'https://www.hyatt.com'},{reason:'foreign-origin',origin:'https://www.marriott.com'},
  {reason:'foreign-origin',origin:null},{reason:'hidden',origin:'https://www.marriott.com'},
  {reason:'public',origin:'https://www.marriott.com/'},{reason:'public',origin:'https://www.marriott.com/path'},
  {reason:'public',origin:'https://www.marriott.com?secret=private'},{reason:'public',origin:'https://user:secret@www.marriott.com'},
  {reason:'public',origin:'http://www.marriott.com'},{reason:'public',origin:'https://www.marriott.com',path:'/booking'},
 ])assert.equal(check([frame]),false,JSON.stringify(frame));
});

test('shared page result validator requires exact finite state with ready evidence and null failures',()=>{
 const empty={...evidence(),controls:[],links:[],scripts:[],pageText:[],diagnostics:{omittedControls:{hidden:0,privateType:0,authContext:0,labelExcluded:0},customHosts:[],frames:[]}};
 assert.ok(validHotelEntryPageResult({state:'ready',evidence:empty},'marriott'));
 assert.equal(validHotelEntryPageResult({state:'ready',evidence:empty},'hyatt'),false);
 for(const state of ['pending','access-denied','challenge','rate-limited','site-changed']){
  assert.ok(validHotelEntryPageResult({state,evidence:null},'marriott'));assert.ok(validHotelEntryPageResult({state,evidence:null},'hyatt'));
  assert.equal(validHotelEntryPageResult({state,evidence:evidence()},'marriott'),false);
 }
 for(const value of [null,undefined,[],{},'ready',{state:'ready'},{evidence:null},{state:'ready',evidence:null},
  {state:'ready',evidence:[]},{state:'ready',evidence:{...evidence(),readyState:['complete']}},
  {state:'ready',evidence:evidence(),extra:'private'},
  ...['unknown','READY','',null,undefined,1,['ready']].map(state=>({state,evidence:null})),
 ])assert.equal(validHotelEntryPageResult(value,'marriott'),false,JSON.stringify(value));
 const crowded={...empty,controls:Array.from({length:40},()=>({...evidence().controls[0]!,type:'x'.repeat(128),name:'x'.repeat(128),id:'x'.repeat(128),role:'x'.repeat(128),testId:'x'.repeat(128),label:'中'.repeat(128)}))};
 assert.equal(validHotelEntryPageResult({state:'ready',evidence:crowded},'marriott'),false);
});
