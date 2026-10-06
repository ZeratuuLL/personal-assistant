import test from 'node:test';
import assert from 'node:assert/strict';
import {performMarriottPublicPriceSearch} from '../src/hotel/marriott-public-price-flow.js';
import {marriottPublicPricePage} from '../src/hotel/marriott-public-price-page.js';
import {marriottDestinationPage} from '../src/hotel/marriott-destination-page.js';
import {hotelDiscoveryPage,type HotelEntryPageResult} from '../src/hotel/discovery-page.js';
import {discoveryBytes,validHotelEntryPageResult} from '../src/hotel/discovery-protocol.js';
import {validMarriottDestinationFailureContext} from '../src/hotel/marriott-destination-protocol.js';
import {marriottManagedValues,type MarriottPublicQuery} from '../src/hotel/marriott-public-query.js';
import {marriottPublicPriceUrlsEquivalent} from '../src/hotel/marriott-price-url-change.js';
import {settleMarriottDirectResult,settleMarriottResult} from '../src/hotel/marriott-result-settling.js';
import {marriottNativePointsPage} from '../src/hotel/marriott-points-native-page.js';
import {marriottRoomRatesPage} from '../src/hotel/marriott-room-rates-page.js';
import {marriottRoomPointsPage} from '../src/hotel/marriott-room-points-page.js';
import {marriottRateLinkPage} from '../src/hotel/marriott-rate-link-page.js';
import {HotelTabs,HotelFlowError,MarriottDestinationFlowError,MarriottPriceInjectionFlowError,hotelEntryDocument,type HotelBrowserApi,type HotelTab,type HotelActivationPin} from '../src/hotel/tabs.js';
import {emptyMarriottPublicPrices,marriottPublicPriceLimit,marriottPublicPriceVersion,marriottPriceReadPhases,marriottPricePinReasons,marriottInjectionObservations,marriottPublicStaticShell,marriottPublicStaticShellCandidate,validMarriottPricePageRead,validMarriottPriceInitialRead,validMarriottPriceReadDiagnostic,validMarriottPublicPriceDiagnostic,validMarriottPublicPriceRequest,validMarriottPublicPricePage,validMarriottPublicSelection,marriottPublicPricesMatch,type MarriottPublicPriceRequest,type MarriottPublicPricePage,type MarriottDirectSettlingDiagnostic,type MarriottPriceReadDiagnostic,type MarriottPricePageRead} from '../src/hotel/marriott-public-price-protocol.js';
const label='MiamiFL, USA',q:MarriottPublicQuery={destination:'Miami, FL, USA',checkIn:'2026-11-23',checkOut:'2026-11-26',adults:2},request:MarriottPublicPriceRequest={source:'marriott',profile:'synthetic',action:'search-public-prices-v1',query:q,scanLimit:40};
const old={...q,checkIn:'2026-09-16',checkOut:'2026-09-17',adults:1},oldHref='https://www.marriott.com/search/findHotels.mi?'+new URLSearchParams({...marriottManagedValues(old),'destinationAddress.destination':'Miami, FL, USA'}).toString()+'&placeId=opaque%2b%2F%3d&unknown=a+b%20c';
const page=():MarriottPublicPricePage=>({status:'ready',destinationProof:'verified',ratesParsed:true,readiness:{destination:'visible',destinationHint:null,rateHint:null,wait:'not-needed',waitMs:0,passes:1,hintSamples:0,pauseOvershootClass:'none'},properties:[{name:'JW Marriott Miami',amount:401,reference:'https://www.marriott.com/search/availabilityCalendar.mi'}],failures:[],candidateCount:2,propertyCount:1,truncated:false,observedAt:Date.now()});
const pageRead=(value=page()):MarriottPricePageRead=>({status:value.status,ratesParsed:value.ratesParsed,candidateCount:value.candidateCount,propertyCount:value.propertyCount,readiness:{...value.readiness}});
const phaseOnly=(phase:MarriottPriceReadDiagnostic['phase']):MarriottPriceReadDiagnostic=>({phase,reason:null,pageRead:phase==='post-pin'?pageRead():null,urlChange:null,initialRead:null,executionPart:phase==='execution'||phase==='page-invalid'?'initial-snapshot':null});
const failurePage=(status:'query-unverified'|'pricing-unavailable'='query-unverified'):MarriottPublicPricePage=>({...page(),status,destinationProof:status==='query-unverified'?'missing':'verified',ratesParsed:status==='pricing-unavailable',readiness:{...page().readiness,destination:status==='query-unverified'?'absent':'visible'},properties:[],candidateCount:0,propertyCount:0});
const contextPage=():HotelEntryPageResult=>({state:'ready',evidence:{readyState:'complete',controls:[],links:[],scripts:[],config:{nextData:false,nextRoot:false,envKeys:[]},layout:{totalElements:2804,nativeControls:189,visibleNativeControls:66,authExcludedControls:0,openShadowHosts:0,frames:0}}});
function fixture(){
 const tabs=new Map<number,HotelTab>([[1,{id:1,url:'https://unrelated.example/'}]]),creates:{windowId:number;url:string;active:false}[]=[],updates:{url?:string;active?:true}[]=[],injections:any[]=[],listeners=new Set<any>();let rawUpdates=0;
 const hooks={allowed:true,doc:'original',priceDoc:'dated-result',pin:():'ready'|'loading'=>'ready',select:async():Promise<any>=>({outcome:'selection-verified',diagnostic:null,selectionReason:null,selectionEvidence:null,optionLabel:label,choices:[label]}),submit:async():Promise<any>=>{hooks.doc='default-result';tabs.get(2)!.url=oldHref;return {outcome:'submission-acknowledged',diagnostic:null,selectionReason:null,selectionEvidence:null};},collect:async():Promise<any>=>page(),hints:async():Promise<any>=>({state:'sampled',destinationHint:true,rateHint:true}),snapshot:async():Promise<any>=>contextPage(),update:(options:{url?:string})=>{if(options.url?.startsWith('https://www.marriott.com/search'))hooks.doc='dated-result';},remove:async(id:number)=>{tabs.delete(id);}};
 const api:HotelBrowserApi={permissions:{contains:async()=>hooks.allowed},windows:{getAll:async()=>[{id:2,type:'normal'}],update:async()=>{throw Error('No focus');}},tabs:{onCreated:{addListener:fn=>listeners.add(fn),removeListener:fn=>listeners.delete(fn)},create:async options=>{assert.equal(options.active,false);assert.equal(options.url,'about:blank');creates.push({...options});const tab={id:2,...options};tabs.set(2,tab);return tab;},update:async(id,options)=>{assert.equal(options.active,undefined);rawUpdates++;updates.push(options);Object.assign(tabs.get(id)!,options);hooks.update(options);return {...tabs.get(id)!};},get:async id=>({...tabs.get(id)!}),query:async()=>[...tabs.values()],remove:id=>hooks.remove(id)},scripting:{executeScript:async options=>{
  injections.push(options);assert.equal(options.world,'ISOLATED');
  if(options.func===hotelEntryDocument){const state=hooks.pin();return [{documentId:hooks.doc,result:state as any}];}
  if(options.func===marriottPublicPricePage){assert.deepEqual(options.target.documentIds,[hooks.priceDoc]);return [{documentId:hooks.doc,result:await (options.args[4]==='hints'?hooks.hints():hooks.collect())}];}
  if(options.func===hotelDiscoveryPage){assert.deepEqual(options.target,{tabId:2,documentIds:[hooks.priceDoc]});assert.deepEqual(options.args,['marriott']);return [{documentId:hooks.doc,result:await hooks.snapshot()}];}
  assert.equal(options.func,marriottDestinationPage);assert.deepEqual(options.target.documentIds,['original']);const mode=options.args[3];const value=await (mode==='public-select'?hooks.select():hooks.submit());return value===undefined?[]:[{documentId:'original',result:value}];
 }},runtime:{id:'synthetic',getURL:name=>'chrome-extension://synthetic/'+name,onMessage:{addListener(){},removeListener(){}}}};
 return {api,tabs,hooks,creates,updates,rawUpdates:()=>rawUpdates,injections,listeners,replacePriceDocument:()=>{hooks.doc='replacement';hooks.priceDoc='replacement';tabs.get(2)!.url+='&deviceType=desktop-web&view=list#/0/';},run:(signal=new AbortController().signal,req=request)=>performMarriottPublicPriceSearch(req,api,signal),actions:()=>injections.filter(call=>call.func===marriottDestinationPage).map(call=>call.args[3]),collects:()=>injections.filter(call=>call.func===marriottPublicPricePage).length};
}
test('r10 plain script rejection gets finite provenance and one guarded current-document observation without accepting prices',async()=>{
 for(const mode of ['same','replaced','loading','get-rejected','pending','foreign','managed','extra','probe-rejected','missing','malformed-id','post-pending','post-url']){
  const f=fixture(),get=f.api.tabs.get,execute=f.api.scripting.executeScript;let failed=false,gets=0,probes=0;
  f.hooks.collect=async()=>{failed=true;if(mode==='replaced')f.hooks.doc='replacement-private-id';if(mode==='pending')f.tabs.get(2)!.pendingUrl='https://private.invalid/';if(mode==='foreign')f.tabs.get(2)!.url='https://private.invalid/search';if(mode==='managed')f.tabs.get(2)!.url=f.tabs.get(2)!.url!.replace('numAdultsPerRoom=2','numAdultsPerRoom=1');if(mode==='extra')f.tabs.get(2)!.url+='&privateKey=SECRET';throw Error('PRIVATE script message https://private.invalid/');};
  f.api.tabs.get=async id=>{if(failed){gets++;if(mode==='get-rejected')throw Error('PRIVATE tab error');}return get(id);};
  f.api.scripting.executeScript=async options=>{if(failed&&options.func===hotelEntryDocument){probes++;assert.deepEqual(options.target,{tabId:2});assert.equal(options.world,'ISOLATED');assert.equal(options.injectImmediately,true);if(mode==='probe-rejected')throw Error('PRIVATE probe');if(mode==='post-pending')f.tabs.get(2)!.pendingUrl=f.tabs.get(2)!.url;if(mode==='post-url')f.tabs.get(2)!.url+='&view=list';if(mode==='missing')return [];if(mode==='malformed-id')return [{documentId:42 as any,result:'ready' as any}];if(mode==='loading')return [{documentId:'dated-result',result:'loading' as any}];}return execute(options);};
  const out=await f.run(undefined,directRequest),d=out.result.diagnostic!.priceRead!,expected=mode==='replaced'?'replaced':mode==='get-rejected'?'tab-unavailable':mode==='pending'?'navigation-pending':['foreign','managed','extra'].includes(mode)?'untrusted-or-query-changed':mode==='probe-rejected'?'probe-failed':['missing','malformed-id'].includes(mode)?'unavailable':mode.startsWith('post-')?'context-changed':'same';
  assert.equal(out.result.status,'site-changed',mode);assert.equal(d.reason,'injection-failed');assert.equal(d.injectionObservation,expected,mode);assert.equal(d.phase,'execution');assert.equal(d.executionPart,'initial-snapshot');assert.equal(out.result.page,null);assert.equal(out.result.failureContext,null);assert.equal(f.collects(),1);assert.equal(probes,['get-rejected','pending','foreign','managed','extra'].includes(mode)?0:1);assert.equal(gets,probes===0||mode==='probe-rejected'?1:2);assert.equal(out.cleanupComplete,true);assert.deepEqual([...f.tabs.keys()],[1]);assert.ok(marriottPublicPricesMatch(out.result,directRequest));assert.doesNotMatch(JSON.stringify(out),/PRIVATE|SECRET|private.invalid|replacement-private-id|documentId/);
 }
});
test('r10 observation accepts only existing presentation equivalence and never repins a replaced document',async()=>{
 const f=fixture();f.hooks.collect=async()=>{f.tabs.get(2)!.url+='&deviceType=desktop-web&view=list#/0/';f.hooks.doc='replacement';throw Error('script rejected');};const out=await f.run(undefined,directRequest);assert.equal(out.result.diagnostic!.priceRead!.injectionObservation,'replaced');assert.equal(out.result.page,null);assert.equal(f.collects(),1);assert.equal(f.updates.length,1);assert.equal(out.cleanupComplete,true);
});
test('r10 diagnostic observer exceptions do not change reads, and known HotelFlowError reasons keep original handling',async t=>{
 const f=await controllerFixture();const value=await f.runRead(60000,()=>{throw Error('PRIVATE observer');});assert.equal(value.status,'ready');assert.equal(f.collects(),1);await f.tabs.close();
 for(const reason of ['timeout','cancelled','site-changed','network-error','access-denied'] as const){const g=fixture();g.hooks.collect=async()=>{throw new HotelFlowError(reason);};const out=await g.run(undefined,directRequest);assert.equal(out.result.status,reason);assert.equal(out.result.diagnostic!.priceRead!.reason,null);assert.equal(Object.hasOwn(out.result.diagnostic!.priceRead!,'injectionObservation'),false);assert.equal(g.injections.filter(x=>x.func===hotelEntryDocument&&!x.target.documentIds).length,2);assert.equal(out.cleanupComplete,true);}
 t.mock.method(HotelTabs.prototype,'marriottPublicPrices',async()=>{throw Error('PRIVATE non-script failure');});const outside=fixture(),out=await outside.run(undefined,directRequest);assert.equal(out.result.status,'network-error');assert.equal(out.result.diagnostic!.priceRead,null);
});
test('r10 observation has a global four-second dispatch floor, one four-second total bound and cancellation stops all later reads',async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:1000});
 for(const mode of ['floor','exact','timeout','cancel']){
  t.mock.timers.setTime(1000);const abort=new AbortController(),f=await controllerFixture(abort.signal),get=f.api.tabs.get;let failed=false,gets=0;
  f.hooks.collect=async()=>{failed=true;if(mode==='floor'||mode==='exact')t.mock.timers.setTime(61000-(mode==='floor'?3999:4000));throw Error('PRIVATE injection');};
  f.api.tabs.get=async id=>{if(failed){gets++;if(mode==='timeout'||mode==='cancel')return new Promise(()=>{});}return get(id);};
  const operation=f.runRead();void operation.catch(()=>{});await flush();if(mode==='timeout')await tick(t,4000);if(mode==='cancel')abort.abort();
  await assert.rejects(operation,error=>mode==='cancel'?error instanceof HotelFlowError&&error.reason==='cancelled':error instanceof MarriottPriceInjectionFlowError&&error.observation===(mode==='floor'?'budget-unavailable':mode==='timeout'?'timeout':'same'));
  assert.equal(gets,mode==='floor'?0:mode==='exact'?2:1);assert.equal(f.collects(),1);await f.tabs.close();
 }
});
test('r10 borrowed or unowned targets cannot start supplemental observation and cleanup failure still clears diagnostics',async()=>{
 const f=fixture(),borrowed=new HotelTabs(f.api,new AbortController().signal,'marriott',false,2);f.tabs.set(2,{id:2,url:oldHref});await assert.rejects(borrowed.marriottPublicPrices(2,{documentId:'original',href:oldHref},label,q,40,Date.now()+60000),error=>error instanceof HotelFlowError&&error.reason==='site-changed');assert.equal(f.injections.length,0);await borrowed.close();assert.ok(f.tabs.has(2));
 const g=fixture();g.hooks.collect=async()=>{throw Error('PRIVATE');};g.hooks.remove=async()=>{throw Error('cleanup');};const out=await g.run(undefined,directRequest);assert.equal(out.result.status,'cleanup-failed');assert.equal(out.result.diagnostic!.priceRead,null);assert.equal(out.result.page,null);
});
test('r10 initial HTTP metadata is historical through a later rejection; final snapshots do not request another navigation read',async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:1000});
 for(const fail of [true,false]){const f=fixture();let captures=0;f.hooks.collect=async()=>{if(++captures===1)return {...failurePage(),initialResponseStatus:403};if(fail)throw Error('PRIVATE final script');return page();};const pending=f.run(undefined,directRequest);await flush();await tick(t,1000);const out=await pending;if(fail){assert.equal(out.result.diagnostic!.priceRead!.initialRead!.initialResponseStatus,403);assert.equal(out.result.diagnostic!.priceRead!.reason,'injection-failed');assert.equal(out.result.diagnostic!.priceRead!.executionPart,'final-snapshot');}else{assert.equal(out.result.status,'ready');assert.equal(out.result.page!.initialResponseStatus,403);}assert.deepEqual(f.injections.filter(x=>x.func===marriottPublicPricePage).map(x=>[x.args[4],x.args[5]]),[['snapshot',true],['hints',false],['snapshot',false]]);assert.ok(marriottPublicPricesMatch(out.result,directRequest));assert.equal(out.cleanupComplete,true);}
});
test('r10 additive HTTP and injection diagnostics have finite strict validators and preserve legacy fixture shapes',()=>{
 for(const status of [undefined,null,100,200,599]){const metadata=status===undefined?{}:{initialResponseStatus:status};assert.ok(validMarriottPublicPricePage({...page(),...metadata}));assert.ok(validMarriottPricePageRead({...pageRead(),...metadata}));assert.ok(validMarriottPriceInitialRead({...pageRead(failurePage()),destinationProof:'missing',...metadata}));}
 for(const initialResponseStatus of [0,99,600,200.1,'200',true,NaN,Infinity,undefined])assert.equal(validMarriottPublicPricePage({...page(),initialResponseStatus}),false);
 for(const observation of marriottInjectionObservations)assert.ok(validMarriottPriceReadDiagnostic({...phaseOnly('execution'),reason:'injection-failed',injectionObservation:observation}));
 for(const patch of [{injectionObservation:'PRIVATE'},{injectionObservation:{}},{reason:null,injectionObservation:'same'},{reason:'injection-failed'},{reason:'injection-failed',injectionObservation:'same',phase:'page-invalid'},{reason:'injection-failed',injectionObservation:'same',urlChange:{}}])assert.equal(validMarriottPriceReadDiagnostic({...phaseOnly('execution'),...patch}),false);
});
test('a bounded HTTP-success sparse shell is classified only after the exact eight-second evidence shape',()=>{
 const candidate={...failurePage(),initialResponseStatus:200};assert.equal(marriottPublicStaticShellCandidate(candidate),true);
 const shell={...failurePage(),initialResponseStatus:200,readiness:{...failurePage().readiness,destinationHint:false,rateHint:false,wait:'expired' as const,waitMs:8000,passes:2 as const,window:'short' as const}};
 assert.ok(validMarriottPublicPricePage(shell));assert.equal(marriottPublicStaticShell(shell),true);for(const waitMs of [12190,20088,30000,120000])assert.equal(marriottPublicStaticShell({...shell,readiness:{...shell.readiness,destinationHint:null,rateHint:null,waitMs}}),true);
 const ordinary={...shell,readiness:{...shell.readiness,window:'ordinary' as const}};assert.ok(validMarriottPublicPricePage(ordinary));assert.equal(marriottPublicStaticShell(ordinary),false);
 const {window:missingWindow,...withoutWindow}=shell.readiness;assert.equal(validMarriottPublicPricePage({...shell,readiness:withoutWindow}),false);assert.equal(validMarriottPublicPricePage({...candidate,readiness:{...candidate.readiness,window:'short'}}),false);assert.equal(validMarriottPublicPricePage({...shell,readiness:{...shell.readiness,wait:'hints-ready',destinationHint:true,rateHint:true}}),false);assert.equal(validMarriottPublicPricePage({...shell,readiness:{...shell.readiness,destinationHint:true,rateHint:false}}),false);
 for(const patch of [{initialResponseStatus:403},{candidateCount:1},{failures:[{reason:'name-missing',count:1}]},{destinationProof:'mismatch'},{readiness:{...shell.readiness,waitMs:6999}},{readiness:{...shell.readiness,destinationHint:true,rateHint:false}},{readiness:{...shell.readiness,destination:'visible-empty'}}]){assert.equal(marriottPublicStaticShell({...shell,...patch} as MarriottPublicPricePage),false);assert.equal(marriottPublicStaticShellCandidate({...candidate,...patch} as MarriottPublicPricePage),false);}
});
test('complete owned price flow submits once, updates actual accepted URL once, collects one pinned dated page and cleans only owned tabs',async()=>{
 const f=fixture(),out=await f.run();assert.equal(out.cleanupComplete,true);assert.equal(out.result.status,'ready');assert.ok(marriottPublicPricesMatch(out.result,request));assert.deepEqual(f.actions(),['public-select','submit']);assert.deepEqual(f.creates,[{windowId:2,url:'about:blank',active:false}]);assert.equal(f.rawUpdates(),2);assert.equal(f.updates.length,2);assert.equal(f.updates[0]!.url,'https://www.marriott.com/');const actual=new URL(f.updates[1]!.url!);assert.equal(actual.searchParams.get('fromDate'),'11/23/2026');assert.equal(actual.searchParams.get('fromToDate_submit'),'11/26/2026');assert.equal(actual.searchParams.get('numAdultsPerRoom'),'2');assert.ok(f.updates[1]!.url!.endsWith('&placeId=opaque%2b%2F%3d&unknown=a+b%20c'));assert.equal(f.collects(),1);assert.deepEqual([...f.tabs.keys()],[1]);assert.equal(f.listeners.size,0);assert.doesNotMatch(JSON.stringify(out.result),/placeId|opaque|unknown|cookie|proof|total/);
});
test('lost submit acknowledgement is never retried, while observed independent result can still complete',async()=>{
 for(const lost of ['none','throw']){const f=fixture(),submit=f.hooks.submit;f.hooks.submit=async()=>{await submit();if(lost==='throw')throw Error('Unknown zero or one click');return undefined;};assert.equal((await f.run()).result.status,'ready');assert.deepEqual(f.actions(),['public-select','submit']);assert.equal(f.collects(),1);}
});
test('destination ambiguity and finite refusals do no submit, URL update or price read',async()=>{
 for(const kind of ['ambiguous','challenge','access-denied','rate-limited']){const f=fixture();f.hooks.select=async()=>kind==='ambiguous'?{outcome:'selection-unverified',diagnostic:null,selectionReason:'ambiguous',selectionEvidence:null,optionLabel:null,choices:[label,'Miami FL, United States']}:{outcome:kind,diagnostic:null,selectionReason:null,selectionEvidence:null,optionLabel:null,choices:[]};const out=await f.run();assert.equal(out.result.status,kind==='ambiguous'?'destination-ambiguous':kind);assert.deepEqual(f.actions(),['public-select']);assert.equal(f.updates.length,1);assert.equal(f.collects(),0);assert.equal(out.cleanupComplete,true);}
});
test('invalid observed date contract, changed original pin and postcollector races discard prices without a replay',async()=>{
 for(const kind of ['bad-url','pre-submit-race','collector-race','invalid-page','wrong-header']){const f=fixture();
  if(kind==='bad-url'){const submit=f.hooks.submit;f.hooks.submit=async()=>{const v=await submit();f.tabs.get(2)!.url=oldHref.replace('roomCount=1','roomCount=2');return v;};}
  if(kind==='pre-submit-race')f.hooks.select=async()=>{f.hooks.doc='different';return {outcome:'selection-verified',diagnostic:null,selectionReason:null,selectionEvidence:null,optionLabel:label,choices:[label]};};
  if(kind==='collector-race')f.hooks.collect=async()=>{const p=page();f.hooks.doc='changed-after';return p;};
  if(kind==='invalid-page')f.hooks.collect=async()=>({...page(),proof:{}});
  if(kind==='wrong-header')f.hooks.collect=async()=>({...page(),status:'query-unverified',ratesParsed:false,properties:[],candidateCount:0,propertyCount:0});
  const out=await f.run();assert.equal(out.result.status,kind==='wrong-header'?'query-unverified':'site-changed',kind);assert.equal(out.result.page?.properties.length??0,0);assert.ok(f.actions().filter(m=>m==='submit').length<=1);assert.ok(f.updates.length<=2);assert.equal(out.cleanupComplete,true);
 }
});
test('permission, cancellation and failed owned removal remain finite',async()=>{
 const f=fixture();f.hooks.allowed=false;assert.equal((await f.run()).result.status,'permission-required');assert.equal(f.updates.length,0);const cancelled=fixture(),abort=new AbortController();abort.abort();assert.equal((await cancelled.run(abort.signal)).result.status,'cancelled');const cleanup=fixture();cleanup.hooks.remove=async()=>{throw Error('Failed removal');};const out=await cleanup.run();assert.equal(out.result.status,'cleanup-failed');assert.equal(out.cleanupComplete,false);assert.equal(out.result.page,null);
});
test('finite price protocol rejects arbitrary capabilities, forged page evidence and mismatched provenance',()=>{
 assert.ok(validMarriottPublicPriceRequest(request));for(const [key,value] of Object.entries({tabId:1,url:'https://www.marriott.com',script:'return document',selector:'#rate',expected:{}}))assert.equal(validMarriottPublicPriceRequest({...request,[key]:value}),false);
 for(const patch of [{adults:5},{checkIn:'2026-02-30'},{destination:'person@example.com'}])assert.equal(validMarriottPublicPriceRequest({...request,query:{...q,...patch}}),false);
 const p=page();assert.ok(validMarriottPublicPricePage(p));for(const patch of [{properties:[{...p.properties[0],reference:'https://foreign.example'}]},{properties:[{...p.properties[0],name:'account person'}]},{propertyCount:0},{status:'pricing-unavailable'},{accountContext:'verified'},{observedAt:0}])assert.equal(validMarriottPublicPricePage({...p,...patch}),false);
 const result={...emptyMarriottPublicPrices(request,'ready'),resolvedDestination:label,page:p};assert.ok(marriottPublicPricesMatch(result,request));for(const patch of [{profile:'other'},{query:{...q,adults:1}},{accountContext:'verified'},{status:'site-changed'},{choices:[label]}])assert.equal(marriottPublicPricesMatch({...result,...patch},request),false);
 assert.equal(validMarriottPublicSelection({outcome:'selection-verified',diagnostic:null,selectionReason:null,selectionEvidence:null,optionLabel:label,choices:[]}),false);
});
const original:HotelActivationPin={href:'https://www.marriott.com/',documentId:'original'},a:HotelActivationPin={href:'https://www.marriott.com/search/findHotels.mi',documentId:'intermediate'},b:HotelActivationPin={href:a.href,documentId:'final'};
async function drive<T>(t:any,p:Promise<T>):Promise<T>{let done=false;void p.then(()=>{done=true;},()=>{done=true;});for(let i=0;i<80&&!done;i++){await new Promise(resolve=>setImmediate(resolve));t.mock.timers.tick(250);}return p;}
test('shared settling replaces changing allowed pins and resets pending/original samples; only consecutive stable samples settle',async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:1000});
 for(const sequence of [[a,b,b],[a,null,b,b],[a,original,b,b],[a,{...a,href:'https://www.marriott.com/search/loading.mi'},b,b]]){let index=0;const p=settleMarriottResult({marriottDestinationDocument:async()=>sequence[index++]??b},2,original,60000,new AbortController().signal),out=await drive(t,p);assert.equal(out.navigation,'observed');assert.deepEqual(out.pin,b);}
});
test('shared settling classifies genuine transition failure vs exhausted unchanged or pending timeout',async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:1000});
 for(const kind of ['change','pending','revert','original']){let index=0;const start=Date.now(),p=settleMarriottResult({marriottDestinationDocument:async()=>kind==='change'?{...a,documentId:String(index++)}:kind==='pending'?null:kind==='revert'&&index++===0?a:original},2,original,start+60000,new AbortController().signal);void p.catch(()=>{});if(kind==='original')assert.equal((await drive(t,p)).navigation,'retained-form');else await assert.rejects(drive(t,p),e=>e instanceof HotelFlowError&&e.reason===(kind==='pending'?'timeout':'site-changed'));}
});
test('shared settling checks asynchronous late deadline and rejects foreign/private candidates',async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:1000});
 for(const href of ['https://foreign.example/search','https://www.marriott.com/account','https://www.marriott.com/%61ccount'])await assert.rejects(settleMarriottResult({marriottDestinationDocument:async()=>({...b,href})},2,original,Date.now()+60000,new AbortController().signal),HotelFlowError);
 let reads=0;const p=settleMarriottResult({marriottDestinationDocument:async()=>{if(++reads===2)t.mock.timers.tick(8000);return b;}},2,original,Date.now()+60000,new AbortController().signal);void p.catch(()=>{});await assert.rejects(drive(t,p),e=>e instanceof HotelFlowError&&e.reason==='timeout');assert.equal(reads,2);
});

test('already-requested accepted result reuses the same pinned query collector without redundant update',async()=>{
 const f=fixture();f.hooks.submit=async()=>{f.hooks.doc='dated-result';f.tabs.get(2)!.url='https://www.marriott.com/search/findHotels.mi?'+new URLSearchParams({...marriottManagedValues(q),'destinationAddress.destination':'Miami, FL, USA'}).toString();return {outcome:'submission-acknowledged',diagnostic:null,selectionReason:null,selectionEvidence:null};};const out=await f.run();assert.equal(out.result.status,'ready');assert.equal(f.updates.length,1);assert.equal(f.collects(),1);assert.deepEqual(f.actions(),['public-select','submit']);
});
test('choice-required classification needs actual suggestions; no-choice catalog anomaly never claims destination ambiguity',async()=>{
 for(const choices of [[label],[]]){const f=fixture();f.hooks.select=async()=>({outcome:'selection-unverified',diagnostic:null,selectionReason:choices.length?'no-option':'ambiguous',selectionEvidence:null,optionLabel:null,choices});const out=await f.run();assert.equal(out.result.status,choices.length?'destination-ambiguous':'selection-unverified');assert.deepEqual(out.result.choices,choices);assert.deepEqual(f.actions(),['public-select']);}
 for(const reason of ['option-unusable','post-click'] as const){const f=fixture();f.hooks.select=async()=>({outcome:'selection-unverified',diagnostic:null,selectionReason:reason,selectionEvidence:reason==='post-click'?{reason:'value-mismatch',acceptedDestination:'Miami Beach'}:null,optionLabel:label,choices:[label]});const out=await f.run();assert.equal(out.result.status,'selection-unverified');assert.deepEqual(out.result.choices,[]);assert.deepEqual(f.actions(),['public-select']);}
 assert.equal(marriottPublicPricesMatch(emptyMarriottPublicPrices(request,'destination-ambiguous'),request),false);
});

test('r4 every nonready flow outcome carries actual bounded stage evidence, and ready is null',async()=>{
 const ready=await fixture().run();assert.equal(ready.result.diagnostic,null);
 for(const outcome of ['selection-unverified','challenge','timeout'] as const){const f=fixture();f.hooks.select=async()=>({outcome,diagnostic:null,selectionReason:outcome==='selection-unverified'?'no-option':null,selectionEvidence:null,optionLabel:null,choices:outcome==='selection-unverified'?[label]:[]});const out=await f.run();assert.equal(out.result.diagnostic!.stage,'select-execution');assert.ok(validMarriottPublicPriceDiagnostic(out.result.diagnostic));assert.deepEqual(f.actions(),['public-select']);assert.ok(marriottPublicPricesMatch(out.result,request));}
 for(const status of ['query-unverified','pricing-unavailable'] as const){const f=fixture();f.hooks.collect=async()=>({...page(),status,ratesParsed:status==='pricing-unavailable',properties:[],candidateCount:0,propertyCount:0});const out=await f.run();assert.equal(out.result.status,status);assert.equal(out.result.diagnostic!.stage,'price-read');assert.ok(marriottPublicPricesMatch(out.result,request));}
 const cleanup=fixture();cleanup.hooks.remove=async()=>{throw Error('No cleanup');};const out=await cleanup.run();assert.equal(out.result.status,'cleanup-failed');assert.equal(out.result.diagnostic!.stage,'cleanup');assert.equal(out.result.page,null);
});
test('selection failure retains only the bounded page stage and reason',async()=>{
 const f=fixture(),selection={stage:'input-reacquisition' as const,reason:'input-missing' as const};
 f.hooks.select=async()=>({outcome:'site-changed',diagnostic:selection,selectionReason:null,selectionEvidence:null,optionLabel:null,choices:[]});
 const out=await f.run();assert.equal(out.result.status,'site-changed');assert.deepEqual(out.result.diagnostic!.selection,selection);assert.equal(out.result.diagnostic!.stage,'select-execution');assert.ok(validMarriottPublicPriceDiagnostic(out.result.diagnostic));assert.ok(marriottPublicPricesMatch(out.result,request));
 assert.equal(validMarriottPublicPriceDiagnostic({...out.result.diagnostic,stage:'cleanup'}),false);
 assert.equal(validMarriottPublicPriceDiagnostic({...out.result.diagnostic,selection:{...selection,private:'PRIVATE'}}),false);
});
test('r4 finite stage isolates selection, submit, default/requested settle, navigation and reader timeouts without replay',async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:1000});
 for(const stage of ['select-execution','submit-execution','default-settle','requested-navigation','requested-settle','price-read'] as const){const f=fixture();
  if(stage==='select-execution')f.hooks.select=async()=>{t.mock.timers.tick(300);throw new HotelFlowError('timeout');};
  if(stage==='submit-execution')f.hooks.submit=async()=>{t.mock.timers.tick(200);return {outcome:'timeout',diagnostic:null,selectionReason:null,selectionEvidence:null};};
  if(stage==='default-settle'||stage==='requested-settle')f.hooks.pin=()=>f.hooks.doc===(stage==='default-settle'?'default-result':'dated-result')?'loading':'ready';
  if(stage==='requested-navigation')f.hooks.update=options=>{if(options.url?.includes('/search/'))throw new HotelFlowError('timeout');};
  if(stage==='price-read')f.hooks.collect=async()=>{throw new HotelFlowError('timeout');};
  const out=await drive(t,f.run());assert.equal(out.result.status,'timeout',stage);assert.equal(out.result.diagnostic!.stage,stage);assert.ok(validMarriottPublicPriceDiagnostic(out.result.diagnostic));assert.ok(marriottPublicPricesMatch(out.result,request));assert.ok(f.actions().filter(x=>x==='submit').length<=1);assert.ok(f.updates.length<=2);assert.equal(out.cleanupComplete,true);assert.doesNotMatch(JSON.stringify(out.result.diagnostic),/href|document|destination|tabId|cookie/);
 }
});
test('r4 diagnostic field is required and strictly finite; invalid replacement has no retained evidence',()=>{
 const base=emptyMarriottPublicPrices(request,'timeout'),valid={stage:'select-execution',elapsedMs:300,stageElapsedMs:200,selection:null,directSettling:null,priceRead:null};assert.ok(marriottPublicPricesMatch({...base,diagnostic:valid},request));assert.ok(marriottPublicPricesMatch(base,request));const {diagnostic,...old}=base;assert.equal(marriottPublicPricesMatch(old,request),false);
 for(const patch of [{stage:'arbitrary'},{phase:'selection'},{elapsedMs:-1},{elapsedMs:120001},{elapsedMs:1.5},{elapsedMs:NaN},{stageElapsedMs:301},{stageElapsedMs:-1},{stageElapsedMs:Infinity},{tabId:7}])assert.equal(marriottPublicPricesMatch({...base,diagnostic:{...valid,...patch}},request),false);
 assert.equal(marriottPublicPricesMatch({...emptyMarriottPublicPrices(request,'ready'),resolvedDestination:label,page:page(),diagnostic:valid},request),false);assert.equal(emptyMarriottPublicPrices(request,'site-changed').diagnostic,null);
});

const directRequest:MarriottPublicPriceRequest={...request,action:'search-public-prices-direct-v1'};
test('direct-r5 terminal price failures capture once in the original document and preserve pre-capture diagnostic timing',async t=>{
 let now=1000;t.mock.method(Date,'now',()=>now);
 for(const status of ['query-unverified','pricing-unavailable'] as const){
  const started=now,f=fixture();f.hooks.collect=async()=>{now+=100;return failurePage(status);};f.hooks.snapshot=async()=>{now+=4000;return contextPage();};
  const out=await f.run(undefined,directRequest);assert.equal(out.result.status,status);assert.deepEqual(out.result.diagnostic,{stage:'price-read',elapsedMs:200,stageElapsedMs:200,selection:null,directSettling:null,priceRead:null});assert.equal(now-started,4200);
  assert.deepEqual(out.result.failureContext,{status:'captured',page:contextPage()});assert.equal(f.injections.filter(call=>call.func===hotelDiscoveryPage).length,1);assert.equal(f.collects(),3);assert.equal(f.updates.length,1);assert.deepEqual(f.actions(),[]);assert.equal(out.cleanupComplete,true);assert.ok(marriottPublicPricesMatch(out.result,directRequest));
 }
});
test('direct static shell returns after eight seconds with one bounded failure-context read',async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:1000});const f=fixture();let snapshots=0;
 f.hooks.collect=async()=>{snapshots++;return {...failurePage(),initialResponseStatus:200};};f.hooks.hints=async()=>({state:'sampled',destinationHint:false,rateHint:false});
 const pending=f.run(undefined,directRequest);void pending.catch(()=>{});await flush();for(let elapsed=0;elapsed<8000;elapsed+=1000)await tick(t,1000);const out=await pending;
	 assert.equal(out.result.status,'query-unverified');assert.ok(out.result.page&&marriottPublicStaticShell(out.result.page));assert.deepEqual(out.result.failureContext,{status:'captured',page:contextPage()});assert.equal(f.injections.filter(call=>call.func===hotelDiscoveryPage).length,1);assert.equal(snapshots,2);assert.equal(out.cleanupComplete,true);
});
test('direct parsed-zero ordinary evidence degrading to an absent shell stays site-changed and captures context',async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:1000});const f=fixture();let snapshots=0;
 f.hooks.collect=async()=>++snapshots===1?failurePage('pricing-unavailable'):{...failurePage(),initialResponseStatus:200};f.hooks.hints=async()=>({state:'sampled',destinationHint:false,rateHint:false});
 const pending=f.run(undefined,directRequest);void pending.catch(()=>{});await flush();for(let elapsed=0;elapsed<30000;elapsed+=1000)await tick(t,1000);const out=await pending;
 assert.equal(out.result.status,'query-unverified');assert.equal(out.result.page!.readiness.window,'ordinary');assert.equal(marriottPublicStaticShell(out.result.page!),false);assert.equal(out.result.failureContext?.status,'captured');assert.equal(f.injections.filter(call=>call.func===hotelDiscoveryPage).length,1);assert.equal(snapshots,2);assert.equal(out.cleanupComplete,true);
});
test('direct-r5 ordinary requests, ready pages, refusals and reader errors never capture context',async()=>{
 for(const req of [request,directRequest])for(const status of ['ready','query-unverified','pricing-unavailable','access-denied','challenge','rate-limited','site-changed'] as const){
  if(req===directRequest&&['query-unverified','pricing-unavailable'].includes(status))continue;
  const f=fixture();f.hooks.collect=async()=>status==='ready'?page():['query-unverified','pricing-unavailable'].includes(status)?failurePage(status as 'query-unverified'|'pricing-unavailable'):{...failurePage(),status,destinationProof:null,readiness:{...page().readiness,destination:'not-evaluated'}};
  const out=await f.run(undefined,req);assert.equal(out.result.status,status);assert.equal(out.result.failureContext,null);assert.equal(f.injections.filter(call=>call.func===hotelDiscoveryPage).length,0);
 }
 for(const reason of ['timeout','cancelled','network-error'] as const){const f=fixture();f.hooks.collect=async()=>{throw new HotelFlowError(reason);};const out=await f.run(undefined,directRequest);assert.equal(out.result.status,reason);assert.equal(out.result.failureContext,null);assert.equal(f.injections.filter(call=>call.func===hotelDiscoveryPage).length,0);}
});
test('direct-r5 capture requires the full eighteen-second global remainder, including exact and expired boundaries',async t=>{
 let now=1000;t.mock.method(Date,'now',()=>now);let elapsed=0,captures=0;
 const verified:HotelActivationPin={documentId:'verified-capture',href:'https://www.marriott.com/search/findHotels.mi?verified=1'};
 t.mock.method(HotelTabs.prototype,'marriottPublicPrices',async()=>{now+=elapsed;return {page:failurePage(),pin:verified};});
 t.mock.method(HotelTabs.prototype,'marriottFailureContext',async(_id:number,pin:HotelActivationPin,deadline:number,sameUrl?:(expected:string,current:string|undefined)=>boolean)=>{captures++;assert.equal(pin,verified);assert.equal(deadline-now,18000);assert.equal(sameUrl,marriottPublicPriceUrlsEquivalent);return {status:'pin-changed',page:null};});
 for(elapsed of [42000,42001,60000,60001]){const before=captures,f=fixture(),out=await f.run(undefined,directRequest);assert.equal(out.result.status,'query-unverified');assert.deepEqual(out.result.diagnostic,{stage:'price-read',elapsedMs:elapsed,stageElapsedMs:elapsed,selection:null,directSettling:null,priceRead:null});assert.equal(captures-before,elapsed===42000?1:0);assert.deepEqual(out.result.failureContext,elapsed===42000?{status:'pin-changed',page:null}:null);assert.equal(out.cleanupComplete,true);}
});
test('direct-r5 all thrown capture failures become null without changing original status or timing',async t=>{
 let now=1000;t.mock.method(Date,'now',()=>now);let thrown:unknown,captures=0;
 t.mock.method(HotelTabs.prototype,'marriottFailureContext',async()=>{captures++;now+=61000;throw thrown;});
 for(thrown of [new HotelFlowError('timeout'),new HotelFlowError('cancelled'),new HotelFlowError('site-changed'),new Error('PRIVATE_CAPTURE'),null]){
  const f=fixture();f.hooks.collect=async()=>{now+=100;return failurePage();};const out=await f.run(undefined,directRequest);
  assert.equal(out.result.status,'query-unverified');assert.equal(out.result.failureContext,null);assert.deepEqual(out.result.diagnostic,{stage:'price-read',elapsedMs:200,stageElapsedMs:200,selection:null,directSettling:null,priceRead:null});assert.equal(out.cleanupComplete,true);assert.ok(marriottPublicPricesMatch(out.result,directRequest));
 }assert.equal(captures,5);
});
test('direct-r5 actual context guards retain pin-changed as evidence and never re-pin or retry',async()=>{
 for(const when of ['before','after'] as const){const f=fixture();f.hooks.collect=async()=>failurePage();let pins=0;
  if(when==='before')f.hooks.pin=()=>{if(++pins===5)f.hooks.doc='changed';return 'ready';};else f.hooks.snapshot=async()=>{f.hooks.doc='changed';return contextPage();};
  const out=await f.run(undefined,directRequest);assert.equal(out.result.status,'query-unverified');assert.equal(out.result.diagnostic!.stage,'price-read');assert.deepEqual(out.result.failureContext,{status:'pin-changed',page:null});assert.equal(f.injections.filter(call=>call.func===hotelDiscoveryPage).length,when==='before'?0:1);assert.equal(f.collects(),3);assert.equal(f.updates.length,1);assert.deepEqual(f.actions(),[]);assert.ok(f.injections.every(call=>call.target.documentIds===undefined||call.target.documentIds[0]==='dated-result'));assert.equal(out.cleanupComplete,true);
 }
});
test('direct-r5 owned cleanup failure discards the captured context and original page',async()=>{
 const f=fixture();f.hooks.collect=async()=>failurePage();f.hooks.remove=async()=>{throw Error('Cannot close');};const out=await f.run(undefined,directRequest);assert.equal(f.injections.filter(call=>call.func===hotelDiscoveryPage).length,1);assert.equal(out.cleanupComplete,false);assert.equal(out.result.status,'cleanup-failed');assert.equal(out.result.failureContext,null);assert.equal(out.result.page,null);assert.equal(out.result.diagnostic!.stage,'cleanup');
});
test('direct-r5 protocol requires a nullable bounded existing context coupled only to direct terminal price failures',()=>{
 const result={...emptyMarriottPublicPrices(directRequest,'query-unverified'),page:failurePage(),diagnostic:{stage:'price-read' as const,elapsedMs:100,stageElapsedMs:100,selection:null,directSettling:null,priceRead:null},failureContext:{status:'captured' as const,page:contextPage()}};
 assert.ok(marriottPublicPricesMatch(result,directRequest));assert.ok(marriottPublicPricesMatch({...result,failureContext:null},directRequest));const {failureContext,...missing}=result;assert.equal(marriottPublicPricesMatch(missing,directRequest),false);
 for(const patch of [{page:null},{diagnostic:null},{diagnostic:{...result.diagnostic,stage:'initialize'}},{status:'timeout',page:null},{status:'cleanup-failed',page:null},{status:'ready',page:page(),diagnostic:null}])assert.equal(marriottPublicPricesMatch({...result,...patch},directRequest),false);
 assert.equal(marriottPublicPricesMatch({...result,kind:'marriott-public-prices-v1'},request),false);
 for(const status of ['pin-changed','timeout','read-failed','omitted-size'])assert.ok(marriottPublicPricesMatch({...result,failureContext:{status,page:null}},directRequest));
 for(const context of [{status:'captured',page:null},{status:'unknown',page:null},{status:'read-failed',page:contextPage()},{status:'captured',page:{state:'site-changed',evidence:null}},{status:'captured',page:{...contextPage(),extra:'PRIVATE'}},{status:'timeout',page:null,extra:1}])assert.equal(marriottPublicPricesMatch({...result,failureContext:context},directRequest),false);
 const large=(length:number)=>{const value=contextPage();value.evidence!.scripts=Array.from({length:24},(_,i)=>'https://www.marriott.com/assets/'+String.fromCharCode(97+i)+'x'.repeat(length)+'.js');return {status:'captured',page:value};};
 const useful=large(850);assert.ok(validMarriottDestinationFailureContext(useful));assert.ok(marriottPublicPricesMatch({...result,failureContext:useful},directRequest));assert.equal(marriottPublicPriceLimit,128*1024);assert.ok(discoveryBytes({...result,failureContext:useful})<=marriottPublicPriceLimit);
 const over=Array.from({length:150},(_,i)=>large(850+i)).find(value=>validHotelEntryPageResult(value.page,'marriott')&&discoveryBytes(value)>23*1024);assert.ok(over);assert.equal(validMarriottDestinationFailureContext(over),false);assert.equal(marriottPublicPricesMatch({...result,failureContext:over},directRequest),false);
});
test('one hung direct document read is capped by the remaining eight-second observation budget',async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:1000});let reads=0;const started=Date.now();
 const pending=settleMarriottDirectResult({marriottDestinationDocument:async()=>{reads++;return new Promise(()=>{});}},2,q,started+60000,new AbortController().signal);void pending.catch(()=>{});
 let rejected=false;void pending.catch(()=>{rejected=true;});t.mock.timers.tick(7999);await new Promise(resolve=>setImmediate(resolve));assert.equal(rejected,false);
 t.mock.timers.tick(1);await assert.rejects(pending,e=>e instanceof HotelFlowError&&e.reason==='timeout');assert.equal(reads,1);assert.equal(Date.now()-started,8000);
});
test('direct flow owns one inactive blank tab before one fixed results navigation and price read',async()=>{
 const f=fixture(),out=await f.run(undefined,directRequest);assert.equal(out.result.kind,'marriott-public-prices-direct-v1');assert.equal(out.result.status,'ready');assert.equal(out.result.resolvedDestination,null);assert.ok(marriottPublicPricesMatch(out.result,directRequest));assert.equal(marriottPublicPricesMatch(out.result,request),false);assert.deepEqual(f.creates,[{windowId:2,url:'about:blank',active:false}]);assert.equal(f.rawUpdates(),1);assert.equal(f.updates.length,1);assert.equal(new URL(f.updates[0]!.url!).pathname,'/search/findHotels.mi');assert.deepEqual(f.actions(),[]);assert.equal(f.collects(),1);assert.deepEqual([...f.tabs.keys()],[1]);assert.equal(out.cleanupComplete,true);
});
test('direct guards and reader failures discard prices, preserve stage and never redirect or replay',async()=>{
 for(const kind of ['foreign','private','query','pre-reader-race','post-reader-race','proof','refusal']){
  const f=fixture(),update=f.hooks.update;f.hooks.update=options=>{update(options);if(kind==='foreign')f.tabs.get(2)!.url='https://foreign.example/';if(kind==='private')f.tabs.get(2)!.url='https://www.marriott.com/account';if(kind==='query')f.tabs.get(2)!.url=options.url!.replace('numAdultsPerRoom=2','numAdultsPerRoom=1');};
  let pins=0;if(kind==='pre-reader-race')f.hooks.pin=()=>{if(++pins===3)f.hooks.doc='changed-before';return 'ready';};
  if(kind==='post-reader-race')f.hooks.collect=async()=>{f.hooks.doc='changed-after';return page();};
  if(kind==='proof')f.hooks.collect=async()=>({...page(),status:'query-unverified',destinationProof:'missing',ratesParsed:false,readiness:{...page().readiness,destination:'absent'},properties:[],candidateCount:0,propertyCount:0});
  if(kind==='refusal')f.hooks.collect=async()=>({...page(),status:'challenge',destinationProof:null,ratesParsed:false,readiness:{...page().readiness,destination:'not-evaluated'},properties:[],candidateCount:0,propertyCount:0});
  const out=await f.run(undefined,directRequest);assert.equal(out.result.status,kind==='proof'?'query-unverified':kind==='refusal'?'challenge':'site-changed',kind);assert.equal(out.result.page?.properties.length??0,0);assert.equal(out.result.diagnostic!.stage,['foreign','private','query'].includes(kind)?'direct-settle':'price-read');assert.ok(marriottPublicPricesMatch(out.result,directRequest));assert.equal(f.updates.length,1);assert.deepEqual(f.actions(),[]);assert.equal(out.cleanupComplete,true);assert.deepEqual([...f.tabs.keys()],[1]);
 }
});
test('direct input validation precedes tab creation and its provenance cannot assert native resolution',async()=>{
 const f=fixture();await assert.rejects(f.run(undefined,{...directRequest,query:{...q,adults:5}}),HotelFlowError);assert.equal(f.tabs.size,1);assert.equal(f.updates.length,0);
 const result={...emptyMarriottPublicPrices(directRequest,'ready'),page:page()};assert.ok(marriottPublicPricesMatch(result,directRequest));for(const patch of [{kind:'marriott-public-prices-v1'},{resolvedDestination:label},{page:{...page(),destinationProof:null}},{page:{...page(),destinationProof:'unsafe'}}])assert.equal(marriottPublicPricesMatch({...result,...patch},directRequest),false);
});
test('direct settling resets loading and document changes; late or never-ready samples fail within eight seconds',async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:1000});const href='https://www.marriott.com/search/findHotels.mi?'+new URLSearchParams({'destinationAddress.destination':q.destination,...marriottManagedValues(q)}),a={href,documentId:'a'},b={href,documentId:'b'};
 for(const sequence of [[a,b,b],[a,null,b,b],[null,a,null,b,b]]){let index=0;assert.deepEqual(await drive(t,settleMarriottDirectResult({marriottDestinationDocument:async()=>sequence[index++]??b},2,q,Date.now()+60000,new AbortController().signal)),b);}
 for(const kind of ['pending','changing','late']){let index=0;const promise=settleMarriottDirectResult({marriottDestinationDocument:async()=>{if(kind==='late'&&++index===2)t.mock.timers.tick(8000);return kind==='pending'?null:kind==='changing'?{...a,documentId:String(index++)}:a;}},2,q,Date.now()+60000,new AbortController().signal);void promise.catch(()=>{});await assert.rejects(drive(t,promise),e=>e instanceof HotelFlowError&&e.reason==='timeout');}
 const f=fixture();f.hooks.pin=()=>'loading';const out=await drive(t,f.run(undefined,directRequest));assert.equal(out.result.status,'timeout');assert.equal(out.result.diagnostic!.stage,'direct-settle');assert.equal(f.collects(),0);assert.equal(out.cleanupComplete,true);
});
test('direct cleanup owns descendants, preserves unrelated tabs and handles a direct creation that finishes after its bound',async t=>{
 const f=fixture(),update=f.hooks.update;f.hooks.update=options=>{update(options);const descendant={id:3,openerTabId:2,url:'https://www.marriott.com/'};f.tabs.set(3,descendant);for(const listener of f.listeners)listener(descendant);};assert.equal((await f.run(undefined,directRequest)).cleanupComplete,true);assert.deepEqual([...f.tabs.keys()],[1]);
 t.mock.timers.enable({apis:['setTimeout','Date'],now:1000});const late=fixture();const create=late.api.tabs.create;late.api.tabs.create=options=>new Promise(resolve=>setTimeout(()=>{void create(options).then(resolve);},5500));const out=await drive(t,late.run(undefined,directRequest));assert.equal(out.result.status,'timeout');assert.equal(out.result.diagnostic!.stage,'direct-navigation');assert.equal(out.cleanupComplete,true);assert.deepEqual([...late.tabs.keys()],[1]);assert.equal(late.creates.length,1);assert.equal(late.rawUpdates(),0);
});

test('direct blank-create refusal is terminal and never attempts a provider navigation',async()=>{
 const f=fixture();let attempts=0;f.api.tabs.create=async options=>{attempts++;assert.deepEqual(options,{windowId:2,url:'about:blank',active:false});throw Error('synthetic create refusal');};
 const out=await f.run(undefined,directRequest);assert.equal(out.result.status,'network-error');assert.equal(out.result.diagnostic!.stage,'direct-navigation');assert.equal(out.cleanupComplete,true);assert.equal(attempts,1);assert.equal(f.rawUpdates(),0);assert.deepEqual([...f.tabs.keys()],[1]);
});

test('direct-r2 observations distinguish existing pending, loading, alternating-ready and unavailable reads without price actions',async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:1000});
 for(const kind of ['pending','blank','blank-after','loading','alternating','disagree','unavailable'] as const){
  const f=fixture();let reads=0;
  if(kind==='pending'||kind==='blank'){const update=f.hooks.update;f.hooks.update=options=>{update(options);if(kind==='pending')f.tabs.get(2)!.pendingUrl=options.url;else f.tabs.get(2)!.url='about:blank';};}
  if(kind==='loading')f.hooks.pin=()=>'loading';
  if(kind==='alternating')f.hooks.pin=()=>{f.hooks.doc=String(reads++);return 'ready';};
  if(kind==='disagree')f.hooks.pin=()=>{f.tabs.get(2)!.url=f.tabs.get(2)!.url!.split('#')[0]+'#'+String(reads++);return 'ready';};
  if(kind==='blank-after')f.hooks.pin=()=>{f.tabs.get(2)!.url='about:blank';return 'ready';};
  if(kind==='unavailable'){const get=f.api.tabs.get;f.api.tabs.get=async id=>{if(id===2)throw Error('Missing tab');return get(id);};}
  const out=await drive(t,f.run(undefined,directRequest)),d=out.result.diagnostic!;
  assert.equal(out.result.status,kind==='unavailable'?'site-changed':'timeout',kind);assert.equal(d.stage,'direct-settle');assert.equal(d.directSettling?.lastState,kind==='unavailable'?'tab-unavailable':kind==='loading'?'document-loading':kind==='alternating'||kind==='disagree'?'awaiting-stability':'pending-navigation');
  assert.ok(d.directSettling!.iterations>=1&&d.directSettling!.iterations<=64);assert.ok(validMarriottPublicPriceDiagnostic(d));assert.ok(marriottPublicPricesMatch(out.result,directRequest));assert.equal(f.updates.length,1);assert.deepEqual(f.actions(),[]);assert.equal(f.collects(),0);assert.equal(out.cleanupComplete,true);
  if(kind==='pending'||kind==='blank')assert.equal(f.injections.length,0);
 }
});

test('direct-r2 hung read reports read-timeout and bounded duration, and late callbacks cannot overwrite it',async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:1000});let observation:MarriottDirectSettlingDiagnostic|undefined,late:((state:'document-loading')=>void)|undefined,reads=0;
 const pending=settleMarriottDirectResult({marriottDestinationDocument:async(_id,_expected,_stage,observe)=>{reads++;late=observe;return new Promise(()=>{});}},2,q,Date.now()+60000,new AbortController().signal,value=>{observation=value;});void pending.catch(()=>{});
 t.mock.timers.tick(8000);await assert.rejects(pending,e=>e instanceof HotelFlowError&&e.reason==='timeout');
 assert.deepEqual(observation,{lastState:'read-timeout',iterations:1,maxReadMs:8000,maxPauseMs:0});late?.('document-loading');assert.equal(observation?.lastState,'read-timeout');assert.equal(reads,1);
});

test('direct-r2 records existing read and pause durations independently and honors a shorter global remainder',async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:1000});let observation:MarriottDirectSettlingDiagnostic|undefined,reads=0;
 const start=Date.now(),pending=settleMarriottDirectResult({marriottDestinationDocument:async(_id,_expected,_stage,observe)=>{reads++;await new Promise(resolve=>setTimeout(resolve,40));observe?.('document-loading');return null;}},2,q,start+500,new AbortController().signal,value=>{observation=value;});void pending.catch(()=>{});
 for(const ms of [40,250,40,170]){t.mock.timers.tick(ms);await new Promise(resolve=>setImmediate(resolve));}
 await assert.rejects(pending,e=>e instanceof HotelFlowError&&e.reason==='timeout');assert.equal(Date.now()-start,500);assert.equal(reads,2);assert.deepEqual(observation,{lastState:'document-loading',iterations:2,maxReadMs:40,maxPauseMs:250});
});

test('direct-r2 a pause deadline retains its previous observation and records a pause rather than a read timeout',async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:1000});let observation:MarriottDirectSettlingDiagnostic|undefined,reads=0,shortTimers=0;
 const schedule=globalThis.setTimeout;t.mock.method(globalThis,'setTimeout',((callback:any,ms?:number,...args:any[])=>schedule(ms===50&&++shortTimers===1?()=>{}:callback,ms,...args)) as typeof setTimeout);
 const start=Date.now(),pending=settleMarriottDirectResult({marriottDestinationDocument:async(_id,_expected,_stage,observe)=>{reads++;await Promise.resolve();t.mock.timers.tick(7950);observe?.('document-loading');return null;}},2,q,start+60000,new AbortController().signal,value=>{observation=value;});void pending.catch(()=>{});
 await new Promise(resolve=>setImmediate(resolve));t.mock.timers.tick(49);await new Promise(resolve=>setImmediate(resolve));assert.equal(observation?.maxPauseMs,0);
 t.mock.timers.tick(1);await assert.rejects(pending,e=>e instanceof HotelFlowError&&e.reason==='timeout');assert.equal(Date.now()-start,8000);assert.equal(reads,1);assert.deepEqual(observation,{lastState:'document-loading',iterations:1,maxReadMs:7950,maxPauseMs:50});
});

test('direct-r2 event-loop delay is observed without assigning a read-timeout cause or adding another read',async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:1000});let observation:MarriottDirectSettlingDiagnostic|undefined,reads=0;
 const pending=settleMarriottDirectResult({marriottDestinationDocument:async(_id,_expected,_stage,observe)=>{reads++;observe?.('pending-navigation');return null;}},2,q,Date.now()+60000,new AbortController().signal,value=>{observation=value;});void pending.catch(()=>{});
 await new Promise(resolve=>setImmediate(resolve));t.mock.timers.tick(17112);await assert.rejects(pending,e=>e instanceof HotelFlowError&&e.reason==='timeout');assert.equal(reads,1);assert.deepEqual(observation,{lastState:'pending-navigation',iterations:1,maxReadMs:0,maxPauseMs:17112});
});

test('direct-r2 required closed diagnostics reject wrong stages, malformed counters/durations and native direct evidence',()=>{
 const directSettling={lastState:'awaiting-stability',iterations:2,maxReadMs:100,maxPauseMs:250},diagnostic={stage:'direct-settle',elapsedMs:8200,stageElapsedMs:8000,selection:null,directSettling,priceRead:null},result={...emptyMarriottPublicPrices(directRequest,'timeout'),diagnostic};
 assert.ok(validMarriottPublicPriceDiagnostic(diagnostic));assert.ok(marriottPublicPricesMatch(result,directRequest));assert.equal(marriottPublicPricesMatch({...result,kind:'marriott-public-prices-v1'},request),false);
 const {directSettling:omitted,...stale}=diagnostic;assert.equal(validMarriottPublicPriceDiagnostic(stale),false);
 for(const patch of [{stage:'price-read'},{stage:'initialize'},{selection:null,directSettling:null,priceRead:null},{selection:null,directSettling:[]},{selection:null,directSettling:{...directSettling,href:'private'}}])assert.equal(validMarriottPublicPriceDiagnostic({...diagnostic,...patch}),false);
 for(const patch of [{lastState:'ready'},{lastState:'https://www.marriott.com'},{iterations:-1},{iterations:65},{iterations:1.5},{iterations:Infinity},{iterations:NaN},{iterations:0},{maxReadMs:-1},{maxReadMs:8001},{maxReadMs:NaN},{maxReadMs:1.5},{maxPauseMs:-1},{maxPauseMs:8001},{maxPauseMs:Infinity}])assert.equal(validMarriottPublicPriceDiagnostic({...diagnostic,selection:null,directSettling:{...directSettling,...patch}}),false);
 for(const state of [null,'pending-navigation','document-loading','awaiting-stability','read-timeout','tab-unavailable'])assert.ok(validMarriottPublicPriceDiagnostic({...diagnostic,selection:null,directSettling:{...directSettling,lastState:state}}));
 assert.ok(validMarriottPublicPriceDiagnostic({...diagnostic,selection:null,directSettling:{lastState:null,iterations:0,maxReadMs:0,maxPauseMs:0}}));
 assert.ok(validMarriottPublicPriceDiagnostic({...diagnostic,elapsedMs:120000,stageElapsedMs:120000,selection:null,directSettling:{...directSettling,maxPauseMs:120000}}));
 const native={...emptyMarriottPublicPrices(request,'timeout'),diagnostic:{stage:'default-settle',elapsedMs:8000,stageElapsedMs:8000,selection:null,directSettling:null,priceRead:null}};assert.ok(marriottPublicPricesMatch(native,request));assert.equal(marriottPublicPricesMatch({...native,diagnostic:{...native.diagnostic,directSettling}},request),false);
});


test('direct-r3 confirms a ready pair immediately with no polling pause',async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:1000});
 const href='https://www.marriott.com/search/findHotels.mi?'+new URLSearchParams({'destinationAddress.destination':q.destination,...marriottManagedValues(q)}),pin={href,documentId:'ready'};
 const schedule=globalThis.setTimeout,pollDelays:number[]=[];t.mock.method(globalThis,'setTimeout',((callback:any,ms?:number,...args:any[])=>{if(ms===250)pollDelays.push(ms);return schedule(callback,ms,...args);}) as typeof setTimeout);
 let reads=0,observation:MarriottDirectSettlingDiagnostic|undefined;
 const start=Date.now(),out=await settleMarriottDirectResult({marriottDestinationDocument:async()=>{reads++;return pin;}},2,q,start+60000,new AbortController().signal,value=>{observation=value;});
 assert.deepEqual(out,pin);assert.equal(reads,2);assert.equal(Date.now(),start);assert.deepEqual(pollDelays,[]);assert.deepEqual(observation,{lastState:'awaiting-stability',iterations:2,maxReadMs:0,maxPauseMs:0});
});

test('direct-r3 changed pairs pause and discard both candidates before the next pair',async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:1000});
 const href='https://www.marriott.com/search/findHotels.mi?'+new URLSearchParams({'destinationAddress.destination':q.destination,...marriottManagedValues(q)}),a={href,documentId:'a'},b={href,documentId:'b'};
 let reads=0,done=false,observation:MarriottDirectSettlingDiagnostic|undefined;
 const start=Date.now(),pending=settleMarriottDirectResult({marriottDestinationDocument:async()=>[a,b,b,b][reads++]!},2,q,start+60000,new AbortController().signal,value=>{observation=value;});void pending.then(()=>{done=true;});
 await new Promise(resolve=>setImmediate(resolve));assert.equal(reads,2);assert.equal(done,false);
 t.mock.timers.tick(249);await new Promise(resolve=>setImmediate(resolve));assert.equal(reads,2);assert.equal(done,false);
 t.mock.timers.tick(1);assert.deepEqual(await pending,b);assert.equal(reads,4);assert.equal(Date.now()-start,250);assert.deepEqual(observation,{lastState:'awaiting-stability',iterations:4,maxReadMs:0,maxPauseMs:250});
});

test('direct-r3 missing first or confirmation samples pause, and never bridge a missing sample',async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:1000});
 const href='https://www.marriott.com/search/findHotels.mi?'+new URLSearchParams({'destinationAddress.destination':q.destination,...marriottManagedValues(q)}),pin={href,documentId:'ready'};
 let reads=0,observation:MarriottDirectSettlingDiagnostic|undefined;
 const start=Date.now(),pending=settleMarriottDirectResult({marriottDestinationDocument:async(_id,_expected,_stage,observe)=>{const value=[null,pin,null,pin,pin][reads++];if(!value)observe?.('document-loading');return value!;}},2,q,start+60000,new AbortController().signal,value=>{observation=value;});
 await new Promise(resolve=>setImmediate(resolve));assert.equal(reads,1);assert.equal(observation?.lastState,'document-loading');
 t.mock.timers.tick(250);await new Promise(resolve=>setImmediate(resolve));assert.equal(reads,3);assert.equal(observation?.lastState,'document-loading');
 t.mock.timers.tick(250);assert.deepEqual(await pending,pin);assert.equal(reads,5);assert.equal(Date.now()-start,500);assert.deepEqual(observation,{lastState:'awaiting-stability',iterations:5,maxReadMs:0,maxPauseMs:250});
});

test('direct-r3 validates each confirmation and rejects invalid query or origin before a pause',async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:1000});
 const href='https://www.marriott.com/search/findHotels.mi?'+new URLSearchParams({'destinationAddress.destination':q.destination,...marriottManagedValues(q)}),pin={href,documentId:'ready'};
 for(const invalid of ['https://foreign.example/search/findHotels.mi','https://www.marriott.com/account',href.replace('numAdultsPerRoom=2','numAdultsPerRoom=1'),'not a URL']){
  for(const position of [1,2]){
   let reads=0,observation:MarriottDirectSettlingDiagnostic|undefined;
   await assert.rejects(settleMarriottDirectResult({marriottDestinationDocument:async()=>++reads===position?{...pin,href:invalid}:pin},2,q,Date.now()+60000,new AbortController().signal,value=>{observation=value;}),e=>e instanceof HotelFlowError&&e.reason==='site-changed');
   assert.equal(reads,position);assert.equal(observation?.iterations,position);assert.equal(observation?.maxPauseMs,0);
  }
 }
});

test('direct-r3 confirmation read uses the remaining deadline and ignores its late observation',async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:1000});
 const href='https://www.marriott.com/search/findHotels.mi?'+new URLSearchParams({'destinationAddress.destination':q.destination,...marriottManagedValues(q)}),pin={href,documentId:'ready'};
 let reads=0,observation:MarriottDirectSettlingDiagnostic|undefined,late:((state:'document-loading')=>void)|undefined;
 const start=Date.now(),pending=settleMarriottDirectResult({marriottDestinationDocument:async(_id,_expected,_stage,observe)=>{if(++reads===1){await new Promise(resolve=>setTimeout(resolve,40));return pin;}late=observe;return new Promise(()=>{});}},2,q,start+60000,new AbortController().signal,value=>{observation=value;});void pending.catch(()=>{});
 t.mock.timers.tick(40);await new Promise(resolve=>setImmediate(resolve));assert.equal(reads,2);assert.equal(observation?.maxReadMs,40);assert.equal(observation?.maxPauseMs,0);
 t.mock.timers.tick(7959);await new Promise(resolve=>setImmediate(resolve));assert.equal(observation?.lastState,'awaiting-stability');
 t.mock.timers.tick(1);await assert.rejects(pending,e=>e instanceof HotelFlowError&&e.reason==='timeout');assert.equal(Date.now()-start,8000);assert.deepEqual(observation,{lastState:'read-timeout',iterations:2,maxReadMs:7960,maxPauseMs:0});
 late?.('document-loading');assert.equal(observation?.lastState,'read-timeout');assert.equal(reads,2);
});

test('direct-r3 cancellation before or between confirmation reads never starts another read',async()=>{
 const href='https://www.marriott.com/search/findHotels.mi?'+new URLSearchParams({'destinationAddress.destination':q.destination,...marriottManagedValues(q)}),pin={href,documentId:'ready'};
 for(const when of ['before','between']){
  const abort=new AbortController();let reads=0;if(when==='before')abort.abort();
  await assert.rejects(settleMarriottDirectResult({marriottDestinationDocument:async()=>{reads++;abort.abort();return pin;}},2,q,Date.now()+60000,abort.signal),e=>e instanceof HotelFlowError&&e.reason==='cancelled');assert.equal(reads,when==='before'?0:1);
 }
});

test('direct-r3 browser update wakes a pending navigation without waiting for its timer fallback',async()=>{
 const href='https://www.marriott.com/search/findHotels.mi?'+new URLSearchParams({'destinationAddress.destination':q.destination,...marriottManagedValues(q)}),pin={href,documentId:'ready'};
 let reads=0,revision=0,wake=()=>{},waits=0;
 const tabs={
  marriottDestinationDocument:async()=>++reads===1?null:pin,
  marriottUpdateRevision:()=>revision,
  waitForMarriottUpdate:async(_id:number,after:number)=>{waits++;assert.equal(after,0);await new Promise<void>(resolve=>{wake=resolve;});return revision;},
 };
 const pending=settleMarriottDirectResult(tabs,2,q,Date.now()+60000,new AbortController().signal);
 await new Promise(resolve=>setImmediate(resolve));assert.equal(reads,1);assert.equal(waits,1);
 revision++;wake();assert.deepEqual(await pending,pin);assert.equal(reads,3);assert.equal(waits,1);
});

test('controller-r8 a delayed initial guard cannot dispatch a snapshot below its floor',async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:1000});
 for(const elapsed of [0,15000,39000,40000,41000,42000,47500,47501,58000,59000]){
  const f=fixture(),started=Date.now();let pins=0;
  f.hooks.pin=()=>{if(++pins===3)t.mock.timers.tick(elapsed);return 'ready';};
  const out=await f.run(undefined,directRequest),hasBudget=elapsed<=47500;assert.equal(out.result.status,hasBudget?'ready':'timeout');
  const call=f.injections.find(item=>item.func===marriottPublicPricePage);
  if(hasBudget){assert.ok(call);assert.equal(call.args.length,6);assert.equal(call.args[5],true);assert.deepEqual(call.args.slice(1,4),[q,q.destination,40]);assert.equal(call.args[4],'snapshot');}
  else{assert.equal(call,undefined);assert.equal(out.result.diagnostic!.priceRead!.executionPart,'initial-snapshot');assert.equal(out.result.page,null);assert.equal(out.result.failureContext,null);}
  assert.equal(f.collects(),hasBudget?1:0);assert.deepEqual(f.actions(),[]);assert.equal(f.updates.length,1);assert.equal(out.cleanupComplete,true);
 }
});


test('direct-r6 native and direct failures expose only the last attempted price-read phase with no context capture or replay',async()=>{
 for(const req of [request,directRequest])for(const phase of marriottPriceReadPhases){
  const f=fixture();let datedPins=0;
  if(phase==='pre-pin')f.hooks.pin=()=>{if(f.hooks.doc==='dated-result'&&++datedPins===3)f.hooks.doc='changed-before';return 'ready';};
  if(phase==='execution')f.hooks.collect=async()=>{throw new HotelFlowError('site-changed');};
  if(phase==='page-invalid')f.hooks.collect=async()=>({...page(),extra:'PRIVATE'});
  if(phase==='post-pin')f.hooks.collect=async()=>{f.hooks.doc='changed-after';return page();};
  const out=await f.run(undefined,req);assert.equal(out.result.status,'site-changed',phase);assert.equal(out.result.diagnostic!.stage,'price-read');assert.deepEqual(out.result.diagnostic!.priceRead,{...phaseOnly(phase),reason:phase==='pre-pin'||phase==='post-pin'?'document-changed':null,pageRead:phase==='post-pin'?pageRead():null});assert.equal(out.result.page,null);assert.equal(out.result.failureContext,null);assert.ok(marriottPublicPricesMatch(out.result,req));
  assert.equal(f.collects(),phase==='pre-pin'?0:1);assert.equal(f.injections.filter(call=>call.func===hotelDiscoveryPage).length,0);assert.equal(f.updates.length,req===directRequest?1:2);assert.deepEqual(f.actions(),req===directRequest?[]:['public-select','submit']);assert.equal(out.cleanupComplete,true);assert.deepEqual([...f.tabs.keys()],[1]);
  assert.doesNotMatch(JSON.stringify(out.result.diagnostic),/PRIVATE|changed-before|changed-after|href|documentId|tabId/);
 }
});
test('direct-r7 the bounded thirty-two-second execution timeout retains its phase and ignores a late page',async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:1000});
 for(const req of [request,directRequest]){
  const f=fixture();let resolvePage:((value:MarriottPublicPricePage)=>void)|undefined;f.hooks.collect=()=>new Promise(resolve=>{resolvePage=resolve;});
  let done=false;const pending=f.run(undefined,req);void pending.then(()=>{done=true;});
  for(let i=0;i<10&&!resolvePage;i++){await new Promise(resolve=>setImmediate(resolve));if(!resolvePage)t.mock.timers.tick(250);}
  assert.ok(resolvePage);t.mock.timers.tick(31999);await new Promise(resolve=>setImmediate(resolve));assert.equal(done,false);
  t.mock.timers.tick(1);const out=await pending;assert.equal(out.result.status,'timeout');assert.deepEqual(out.result.diagnostic!.priceRead,phaseOnly('execution'));assert.equal(out.result.diagnostic!.stageElapsedMs,32000);assert.equal(out.result.failureContext,null);assert.equal(out.result.page,null);assert.equal(out.cleanupComplete,true);assert.ok(marriottPublicPricesMatch(out.result,req));
  const injections=f.injections.length;resolvePage(page());await new Promise(resolve=>setImmediate(resolve));assert.equal(f.injections.length,injections);assert.deepEqual(out.result.diagnostic!.priceRead,phaseOnly('execution'));assert.equal(f.collects(),1);
 }
});
test('direct-r6 cancellation during execution and cleanup failure preserve existing precedence',async()=>{
 for(const req of [request,directRequest])for(const cleanupFailure of [false,true]){
  const f=fixture(),abort=new AbortController();f.hooks.collect=async()=>{abort.abort();return new Promise(()=>{});};if(cleanupFailure)f.hooks.remove=async()=>{throw Error('Cannot close');};
  const out=await f.run(abort.signal,req);assert.equal(out.result.status,cleanupFailure?'cleanup-failed':'cancelled');assert.equal(out.result.diagnostic!.stage,cleanupFailure?'cleanup':'price-read');assert.deepEqual(out.result.diagnostic!.priceRead,cleanupFailure?null:phaseOnly('execution'));assert.equal(out.result.page,null);assert.equal(out.result.failureContext,null);assert.equal(out.cleanupComplete,!cleanupFailure);assert.ok(marriottPublicPricesMatch(out.result,req));assert.equal(f.collects(),1);assert.equal(f.injections.filter(call=>call.func===hotelDiscoveryPage).length,0);
 }
});
test('direct-r6 returned pages clear the interruption phase, including r5 context annotations; ready keeps no diagnostic',async()=>{
 for(const req of [request,directRequest])for(const status of ['ready','query-unverified','pricing-unavailable','access-denied','challenge','rate-limited','site-changed'] as const){
  const f=fixture();f.hooks.collect=async()=>status==='ready'?page():status==='query-unverified'||status==='pricing-unavailable'?failurePage(status):{...failurePage(),status,destinationProof:null,readiness:{...page().readiness,destination:'not-evaluated'}};
  const out=await f.run(undefined,req);assert.equal(out.result.status,status);assert.ok(out.result.page);assert.equal(out.result.diagnostic?.priceRead??null,null);if(status==='ready')assert.equal(out.result.diagnostic,null);else assert.equal(out.result.diagnostic!.priceRead,null);assert.ok(marriottPublicPricesMatch(out.result,req));
  const contextExpected=req===directRequest&&(status==='query-unverified'||status==='pricing-unavailable');assert.equal(f.injections.filter(call=>call.func===hotelDiscoveryPage).length,contextExpected?1:0);assert.equal(out.result.failureContext!==null,contextExpected);
 }
});
test('direct-r6 phase is required nullable closed finite evidence coupled to a thrown price-read with no returned page',()=>{
	assert.equal(marriottPublicPriceVersion,33);
 const diagnostic={stage:'price-read',elapsedMs:5939,stageElapsedMs:5939,selection:null,directSettling:null,priceRead:null},base={...emptyMarriottPublicPrices(directRequest,'site-changed'),diagnostic};
 assert.ok(marriottPublicPricesMatch(base,directRequest));const {priceRead:omitted,...stale}=diagnostic;assert.equal(validMarriottPublicPriceDiagnostic(stale),false);
 for(const priceRead of [undefined,{},[],{phase:null},{phase:'complete'},{phase:'https://www.marriott.com/'},{phase:'execution',reason:'PRIVATE'},'execution',true])assert.equal(validMarriottPublicPriceDiagnostic({...diagnostic,priceRead}),false);
 for(const phase of marriottPriceReadPhases){
  const observed={...diagnostic,priceRead:phaseOnly(phase)};assert.ok(validMarriottPublicPriceDiagnostic(observed));assert.ok(marriottPublicPricesMatch({...base,diagnostic:observed},directRequest));assert.ok(marriottPublicPricesMatch({...base,kind:'marriott-public-prices-v1',diagnostic:observed},request));
  for(const stage of ['initialize','select-execution','result-validation','cleanup'])assert.equal(validMarriottPublicPriceDiagnostic({...observed,stage}),false);
  assert.equal(validMarriottPublicPriceDiagnostic({...observed,stage:'direct-settle',selection:null,directSettling:{lastState:null,iterations:0,maxReadMs:0,maxPauseMs:0}}),false);
  for(const status of ['query-unverified','pricing-unavailable'] as const){const returned:Record<string,unknown>={...base,status,page:failurePage(status),diagnostic:observed};assert.equal(marriottPublicPricesMatch(returned,directRequest),false);assert.equal(marriottPublicPricesMatch({...returned,diagnostic},directRequest),true);assert.equal(marriottPublicPricesMatch({...returned,failureContext:{status:'pin-changed',page:null}},directRequest),false);}
  assert.equal(marriottPublicPricesMatch({...base,status:'ready',page:page(),diagnostic:observed},directRequest),false);
  assert.equal(marriottPublicPricesMatch({...base,diagnostic:observed,failureContext:{status:'pin-changed',page:null}},directRequest),false);
 }
});


test('controller-r8 initial ceiling, global trailer and dispatch floor bound the first snapshot',async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:1000});
 for(const [remaining,expectedBound] of [[60000,32000],[45000,32000],[40500,32000],[40000,31500],[21000,12500],[18000,9500],[17000,8500],[12500,4000],[12499,0],[8500,0],[1000,0]] as const){
  const f=fixture(),tabs=new HotelTabs(f.api,new AbortController().signal,'marriott');await tabs.initialize();const id=await tabs.openMarriottResults(q),pin=await tabs.marriottDestinationDocument(id);assert.ok(pin);f.hooks.collect=()=>new Promise(()=>{});
  const started=Date.now(),phases:string[]=[];let finished=false;const pending=tabs.marriottPublicPrices(id,pin,q.destination,q,40,started+remaining,phase=>phases.push(phase));void pending.then(()=>{finished=true;},()=>{finished=true;});
  await new Promise(resolve=>setImmediate(resolve));const call=f.injections.find(item=>item.func===marriottPublicPricePage);
  if(expectedBound){assert.ok(call);assert.equal(call.args[4],'snapshot');t.mock.timers.tick(expectedBound-1);await new Promise(resolve=>setImmediate(resolve));assert.equal(finished,false);t.mock.timers.tick(1);}else assert.equal(call,undefined);
  await assert.rejects(pending,e=>e instanceof HotelFlowError&&e.reason==='timeout');assert.equal(Date.now()-started,expectedBound);assert.deepEqual(phases,['pre-pin','execution']);assert.equal(f.collects(),expectedBound?1:0);assert.equal(f.updates.length,1);assert.deepEqual(f.actions(),[]);assert.equal(await tabs.close(),true);assert.deepEqual([...f.tabs.keys()],[1]);
 }
});
test('direct-r7 failure capture still requires actual remaining budget after the longer reader and post-pin',async t=>{
 let now=1000;t.mock.method(Date,'now',()=>now);
 for(const postPinMs of [0,13000]){
  const started=now,f=fixture();let pins=0;f.hooks.pin=()=>{if(++pins===4)now+=postPinMs;return 'ready';};f.hooks.collect=async()=>{now+=30000;return {...failurePage('pricing-unavailable'),candidateCount:1,failures:[{reason:'name-missing',count:1}]};};
  const out=await f.run(undefined,directRequest);assert.equal(out.result.status,'pricing-unavailable');assert.equal(out.result.diagnostic!.elapsedMs,now-started);assert.equal(out.result.diagnostic!.priceRead,null);assert.equal(out.result.failureContext!==null,postPinMs===0);assert.equal(f.injections.filter(call=>call.func===hotelDiscoveryPage).length,postPinMs===0?1:0);assert.equal(f.collects(),1);assert.equal(f.updates.length,1);assert.equal(out.cleanupComplete,true);assert.ok(marriottPublicPricesMatch(out.result,directRequest));
 }
});


test('direct-r8 retains six original pin reasons and only a non-offer validated post-pin projection in native/direct failures',async()=>{
 for(const req of [request,directRequest])for(const phase of ['pre-pin','post-pin'] as const)for(const reason of marriottPricePinReasons){
  const f=fixture(),execute=f.api.scripting.executeScript;let pinnedReads=0;
  f.api.scripting.executeScript=async options=>{
   if(options.func===hotelEntryDocument&&options.target.documentIds?.[0]==='dated-result'&&++pinnedReads===(phase==='pre-pin'?1:2)){
    if(reason==='script-failed')throw Error('PRIVATE SCRIPT ERROR');
    if(reason==='document-unavailable')return [];
    if(reason==='document-changed')return [{documentId:'changed',result:'ready' as any}];
    if(reason==='document-not-ready')return [{documentId:'dated-result',result:'loading' as any}];
    if(reason==='origin-mismatch')return [{documentId:'dated-result',result:'untrusted' as any}];
    const result=await execute(options);f.tabs.get(2)!.url+='#after-read-change';return result;
   }
   return execute(options);
  };
  const out=await f.run(undefined,req),observed=out.result.diagnostic!.priceRead!;assert.equal(out.result.status,'site-changed');assert.equal(observed.phase,phase);assert.equal(observed.reason,reason);assert.deepEqual(observed.pageRead,phase==='post-pin'?pageRead():null);assert.deepEqual(observed.urlChange,reason==='url-changed'?{kind:'fragment-only',changedManagedKeys:[],addedKeyCount:0,removedKeyCount:0}:null);assert.equal(out.result.page,null);assert.equal(out.result.failureContext,null);assert.ok(marriottPublicPricesMatch(out.result,req));
  assert.doesNotMatch(JSON.stringify(observed),/JW Marriott|401|availabilityCalendar|after-read-change|PRIVATE|documentId|properties|amount|observedAt/);assert.equal(f.collects(),phase==='post-pin'?1:0);assert.equal(pinnedReads,phase==='post-pin'?2:1);assert.equal(f.injections.filter(call=>call.func===hotelDiscoveryPage).length,0);assert.equal(f.updates.length,req===directRequest?1:2);assert.deepEqual(f.actions(),req===directRequest?[]:['public-select','submit']);assert.equal(out.cleanupComplete,true);assert.deepEqual([...f.tabs.keys()],[1]);
 }
});
test('direct-r8 first-check URL change uses the original metadata while pending navigation retains no URL classification',async()=>{
 for(const kind of ['managed','other','pending']){
  const f=fixture();f.hooks.collect=async()=>{const tab=f.tabs.get(2)!;if(kind==='pending')tab.pendingUrl=tab.url+'#pending';else if(kind==='managed')tab.url=tab.url!.replace('numAdultsPerRoom=2','numAdultsPerRoom=1');else tab.url+='&privateAccountKey=SECRET';return page();};
  const out=await f.run(undefined,directRequest),d=out.result.diagnostic!.priceRead!;assert.equal(d.phase,'post-pin');assert.equal(d.reason,kind==='pending'?'document-not-ready':'url-changed');assert.deepEqual(d.pageRead,pageRead());assert.deepEqual(d.urlChange,kind==='pending'?null:{kind:kind==='managed'?'managed-query-changed':'other-query-changed',changedManagedKeys:kind==='managed'?['numAdultsPerRoom']:[],addedKeyCount:kind==='managed'?0:1,removedKeyCount:0});assert.doesNotMatch(JSON.stringify(d),/SECRET|privateAccountKey/);assert.equal(f.collects(),1);assert.equal(f.injections.filter(call=>call.func===hotelEntryDocument).length,3);assert.equal(out.result.page,null);assert.equal(out.cleanupComplete,true);assert.ok(marriottPublicPricesMatch(out.result,directRequest));
 }
});
test('direct-r8 projections retain only validated pages, clear on return, and cannot survive cleanup failure',async()=>{
 for(const invalid of [true,false]){
  const f=fixture();f.hooks.collect=async()=>{if(invalid)return {...page(),extra:'PRIVATE'};f.hooks.doc='changed-after';return page();};if(!invalid)f.hooks.remove=async()=>{throw Error('Failed cleanup');};const out=await f.run(undefined,directRequest);assert.equal(out.result.status,invalid?'site-changed':'cleanup-failed');assert.equal(out.result.page,null);assert.deepEqual(out.result.diagnostic!.priceRead,invalid?phaseOnly('page-invalid'):null);assert.equal(out.result.failureContext,null);
 }
 for(const value of [page(),failurePage()]){const f=fixture();f.hooks.collect=async()=>value;const out=await f.run(undefined,directRequest);assert.equal(out.result.diagnostic?.priceRead??null,null);assert.equal(out.result.status,value.status);}
});
test('direct-r8 closed nested diagnostics reject contradictory reasons, projections and URL summaries',()=>{
 const diagnostic={stage:'price-read',elapsedMs:100,stageElapsedMs:100,selection:null,directSettling:null,priceRead:{...phaseOnly('post-pin'),reason:'document-changed',pageRead:pageRead()}},base={...emptyMarriottPublicPrices(directRequest,'site-changed'),diagnostic};assert.ok(marriottPublicPricesMatch(base,directRequest));
 const check=(priceRead:unknown)=>validMarriottPublicPriceDiagnostic({...diagnostic,priceRead});
 for(const field of ['reason','pageRead','urlChange']){const missing={...diagnostic.priceRead};delete (missing as any)[field];assert.equal(check(missing),false);}
 for(const patch of [{reason:'input-missing'},{reason:'script-failed',phase:'execution'},{reason:'document-changed',phase:'page-invalid'},{phase:'pre-pin'},{pageRead:[]},{urlChange:{}},{urlChange:{kind:'equivalent',changedManagedKeys:[],addedKeyCount:0,removedKeyCount:0}},{private:'SECRET'}])assert.equal(check({...diagnostic.priceRead,...patch}),false);
 for(const phase of ['pre-pin','post-pin'] as const)for(const reason of marriottPricePinReasons){const urlChange=reason==='url-changed'?{kind:'unavailable',changedManagedKeys:[],addedKeyCount:null,removedKeyCount:null}:null;assert.ok(check({...phaseOnly(phase),reason,urlChange}));}
 assert.equal(check({...phaseOnly('pre-pin'),reason:'url-changed'}),false);
 assert.equal(marriottPublicPricesMatch({...base,status:'ready',page:page()},directRequest),false);assert.equal(marriottPublicPricesMatch({...base,status:'query-unverified',page:failurePage()},directRequest),false);
 const projection=pageRead();assert.ok(validMarriottPricePageRead(projection));
 for(const patch of [{status:'arbitrary'},{ratesParsed:false},{candidateCount:-1},{candidateCount:2049},{candidateCount:NaN},{candidateCount:1.5},{propertyCount:0},{propertyCount:3},{propertyCount:Infinity},{properties:[]},{destinationProof:'verified'},{readiness:{...projection.readiness,raw:'PRIVATE'}},{readiness:{...projection.readiness,destinationHint:true}},{readiness:{...projection.readiness,passes:2}},{readiness:{...projection.readiness,waitMs:1}},{readiness:{...projection.readiness,waitMs:120001}},{readiness:{...projection.readiness,hintSamples:-1}},{readiness:{...projection.readiness,hintSamples:31}},{readiness:{...projection.readiness,hintSamples:1.5}},{readiness:{...projection.readiness,hintSamples:1}},{readiness:{...projection.readiness,pauseOvershootClass:'lt1s'}},{readiness:{...projection.readiness,pauseOvershootClass:'private-value'}},{readiness:{...projection.readiness,wait:'hints-ready'}},{readiness:{...projection.readiness,wait:'context-changed'}},{readiness:{...projection.readiness,wait:'budget-exhausted',passes:2}}])assert.equal(validMarriottPricePageRead({...projection,...patch}),false);
 const unparsed=pageRead(failurePage());assert.ok(validMarriottPricePageRead(unparsed));for(const patch of [{candidateCount:1},{propertyCount:1},{status:'ready'},{ratesParsed:true}])assert.equal(validMarriottPricePageRead({...unparsed,...patch}),false);
 const waiting={...projection,readiness:{...projection.readiness,destinationHint:true,rateHint:true,wait:'hints-ready',waitMs:5000,passes:2,window:'ordinary' as const}};assert.ok(validMarriottPricePageRead(waiting));assert.ok(validMarriottPricePageRead({...unparsed,status:'site-changed',readiness:{...unparsed.readiness,wait:'context-changed'}}));
});


test('direct-r10 public-price pin checks accept presentation and exact initial-fragment changes at all four URL positions',async()=>{
 const variants=['','&deviceType=desktop-web','&view=list','&deviceType=desktop-web&view=list'].flatMap(value=>[value,value+'#/0/']);
 for(const position of [1,2,3,4])for(const before of variants)for(const after of variants){
  const f=fixture(),tabs=new HotelTabs(f.api,new AbortController().signal,'marriott');await tabs.initialize();const id=await tabs.openMarriottResults(q),base=f.tabs.get(id)!.url!;
  f.tabs.get(id)!.url=base+before;
  const pin=await tabs.marriottDestinationDocument(id);assert.ok(pin);const get=f.api.tabs.get;let gets=0;
  f.api.tabs.get=async tabId=>{if(++gets===position)f.tabs.get(tabId)!.url=base+after;return get(tabId);};
  const phases:string[]=[];try{const {page:result,pin:final}=await tabs.marriottPublicPrices(id,pin,q.destination,q,40,Date.now()+60000,phase=>phases.push(phase));assert.equal(result.status,'ready');
   // The returned pin is the same document with the href verified by the final read.
   assert.deepEqual(final,{documentId:pin.documentId,href:base+(position===4?before:after)});assert.equal(gets,4);assert.deepEqual(phases,['pre-pin','execution','page-invalid','post-pin']);assert.equal(f.collects(),1);assert.equal(f.updates.length,1);assert.deepEqual(f.actions(),[]);assert.equal(f.injections.find(call=>call.func===marriottPublicPricePage).args[0],pin.href);assert.ok(f.injections.every(call=>!call.target.documentIds||call.target.documentIds[0]===pin.documentId));}finally{assert.equal(await tabs.close(),true);assert.deepEqual([...f.tabs.keys()],[1]);}
 }
});
test('direct-r10 pending navigation and unapproved URL changes with accepted fragments discard prices at every pin read',async()=>{
 for(const position of [1,2,3,4])for(const change of ['pending','unknown','managed','wrong-value','duplicate','fragment','bare-fragment','other-result','encoded-fragment','managed-fragment','unknown-fragment','wrong-value-fragment','duplicate-fragment','path','origin']){
  const f=fixture(),tabs=new HotelTabs(f.api,new AbortController().signal,'marriott');await tabs.initialize();const id=await tabs.openMarriottResults(q),pin=await tabs.marriottDestinationDocument(id);assert.ok(pin);const get=f.api.tabs.get;let gets=0;
  f.api.tabs.get=async tabId=>{if(++gets===position){const tab=f.tabs.get(tabId)!;if(change==='pending')tab.pendingUrl=tab.url+'&view=list#/0/';else tab.url=change==='managed'||change==='managed-fragment'?tab.url!.replace('roomCount=1','roomCount=2')+(change==='managed-fragment'?'&deviceType=desktop-web&view=list#/0/':''):change==='path'?tab.url!.replace('/search/findHotels.mi','/account'):change==='origin'?tab.url!.replace('www.marriott.com','foreign.example'):tab.url+({unknown:'&unknown=x','wrong-value':'&view=map',duplicate:'&view=list&view=list',fragment:'#fragment','bare-fragment':'#','other-result':'#/1/','encoded-fragment':'#%2F0%2F','unknown-fragment':'&unknown=x#/0/','wrong-value-fragment':'&view=map#/0/','duplicate-fragment':'&view=list&view=list#/0/'}[change]??'');}return get(tabId);};
  const phases:string[]=[];try{await assert.rejects(tabs.marriottPublicPrices(id,pin,q.destination,q,40,Date.now()+60000,phase=>phases.push(phase)),e=>e instanceof MarriottDestinationFlowError&&e.diagnostic.reason===(change==='pending'?'document-not-ready':change==='origin'&&[1,3].includes(position)?'origin-mismatch':'url-changed'));assert.equal(phases.at(-1),position<=2?'pre-pin':'post-pin');assert.equal(f.collects(),position<=2?0:1);assert.equal(f.updates.length,1);assert.deepEqual(f.actions(),[]);}finally{assert.equal(await tabs.close(),true);}
 }
});
test('direct-r10 accepted fragment cannot accept a replacement pinned document or a loading document',async()=>{
 for(const phase of ['pre-pin','execution','post-pin'])for(const state of ['changed','loading']){
  if(phase==='execution'&&state==='loading')continue;
  const f=fixture(),tabs=new HotelTabs(f.api,new AbortController().signal,'marriott');await tabs.initialize();const id=await tabs.openMarriottResults(q),pin=await tabs.marriottDestinationDocument(id);assert.ok(pin);f.tabs.get(id)!.url+='&deviceType=desktop-web&view=list#/0/';
  const execute=f.api.scripting.executeScript;let pins=0;
  f.api.scripting.executeScript=async options=>{
   if(options.func===hotelEntryDocument&&++pins===(phase==='pre-pin'?1:2))return [{documentId:state==='changed'?'replacement':pin.documentId,result:(state==='loading'?'loading':'ready') as any}];
   if(phase==='execution'&&options.func===marriottPublicPricePage)return [{documentId:'replacement',result:page() as any}];
   return execute(options);
  };
  try{await assert.rejects(tabs.marriottPublicPrices(id,pin,q.destination,q,40,Date.now()+60000),e=>e instanceof HotelFlowError&&(phase==='execution'||e instanceof MarriottDestinationFlowError&&e.diagnostic.reason===(state==='changed'?'document-changed':'document-not-ready')));assert.equal(f.updates.length,1);assert.deepEqual(f.actions(),[]);}finally{assert.equal(await tabs.close(),true);}
 }
});
test('direct-r10 native and non-price callers retain strict presentation and fragment URL checks inside a pin read',async()=>{
 for(const method of ['document','native-select','public-select','requested-navigation'])for(const position of [1,2])for(const addition of ['&deviceType=desktop-web&view=list','#/0/','&deviceType=desktop-web&view=list#/0/']){
  const f=fixture(),tabs=new HotelTabs(f.api,new AbortController().signal,'marriott');await tabs.initialize();const id=await tabs.openMarriottResults(q),pin=await tabs.marriottDestinationDocument(id);assert.ok(pin);const get=f.api.tabs.get;let gets=0;
  f.api.tabs.get=async tabId=>{if(++gets===position)f.tabs.get(tabId)!.url+=addition;return get(tabId);};
  const operation=()=>method==='document'?tabs.marriottDestinationDocument(id,pin):method==='native-select'?tabs.marriottNativePage(id,pin,q.destination,q.destination,Date.now()+60000,'select'):method==='public-select'?tabs.marriottPublicSelect(id,pin,q.destination,Date.now()+60000):tabs.marriottRequestedNavigation(id,pin,q.destination,q,Date.now()+60000);
  try{await assert.rejects(operation,e=>e instanceof MarriottDestinationFlowError&&e.diagnostic.reason==='url-changed');assert.equal(f.collects(),0);assert.equal(f.updates.length,1);assert.deepEqual(f.actions(),[]);}finally{assert.equal(await tabs.close(),true);}
 }
});
test('direct-r12 supplemental failure context shares only the public presentation equivalence',async()=>{
 const accepted=['&deviceType=desktop-web','&view=list','&deviceType=desktop-web&view=list#/0/'];
 for(const addition of accepted){
  const f=fixture(),tabs=new HotelTabs(f.api,new AbortController().signal,'marriott');await tabs.initialize();const id=await tabs.openMarriottResults(q),pin=await tabs.marriottDestinationDocument(id);assert.ok(pin);f.tabs.get(id)!.url+=addition;
  try{assert.deepEqual(await tabs.marriottFailureContext(id,pin,Date.now()+30000,marriottPublicPriceUrlsEquivalent),{status:'captured',page:contextPage()});assert.equal(f.collects(),0);assert.equal(f.updates.length,1);assert.deepEqual(f.actions(),[]);}finally{assert.equal(await tabs.close(),true);}
 }
 const rejected=['managed','path','origin','fragment','pending','document','strict-presentation'] as const;
 for(const change of rejected){
  const f=fixture(),tabs=new HotelTabs(f.api,new AbortController().signal,'marriott');await tabs.initialize();const id=await tabs.openMarriottResults(q),pin=await tabs.marriottDestinationDocument(id);assert.ok(pin);const tab=f.tabs.get(id)!;
  if(change==='managed')tab.url=tab.url!.replace('roomCount=1','roomCount=2');
  else if(change==='path')tab.url=tab.url!.replace('/search/findHotels.mi','/account');
  else if(change==='origin')tab.url=tab.url!.replace('www.marriott.com','foreign.example');
  else if(change==='fragment')tab.url+='#/1/';
  else if(change==='pending')tab.pendingUrl=tab.url+'&view=list#/0/';
  else if(change==='document')f.hooks.doc='replacement';
  else tab.url+='&deviceType=desktop-web&view=list#/0/';
  const comparator=change==='strict-presentation'?undefined:marriottPublicPriceUrlsEquivalent;
  try{assert.deepEqual(await tabs.marriottFailureContext(id,pin,Date.now()+30000,comparator),{status:'pin-changed',page:null},change);assert.equal(f.collects(),0);assert.equal(f.updates.length,1);assert.deepEqual(f.actions(),[]);}finally{assert.equal(await tabs.close(),true);}
 }
});

async function controllerFixture(signal=new AbortController().signal){
 const f=fixture(),tabs=new HotelTabs(f.api,signal,'marriott');await tabs.initialize();const id=await tabs.openMarriottResults(q),pin=await tabs.marriottDestinationDocument(id);assert.ok(pin);f.injections.length=0;
 let calls=0;const get=f.api.tabs.get;f.api.tabs.get=async id=>{calls++;return get(id);};
 const phases:MarriottPriceReadDiagnostic[]=[];
 const runPinned=(remaining=60000,observe?:(phase:MarriottPriceReadDiagnostic)=>void,allowReplacement=false)=>tabs.marriottPublicPrices(id,pin,q.destination,q,40,Date.now()+remaining,(phase,pageRead=null,executionPart=null,initialRead=null,documentRead?:'replacement')=>{const value={...(documentRead?{documentRead}:{}),phase,reason:null,pageRead,executionPart,initialRead,urlChange:null};phases.push(value);observe?.(value);},allowReplacement);
 return {...f,tabs,id,pin,phases,calls:()=>calls+f.injections.length,runPinned,runRead:(remaining=60000,observe?:(phase:MarriottPriceReadDiagnostic)=>void,allowReplacement=false)=>runPinned(remaining,observe,allowReplacement).then(value=>value.page)};
}
const flush=()=>new Promise<void>(resolve=>setImmediate(resolve));
async function tick(t:any,ms:number){t.mock.timers.tick(ms);await flush();}
function armReplacement(f:Pick<ReturnType<typeof fixture>,'hooks'|'replacePriceDocument'>,fresh:MarriottPublicPricePage,initial:MarriottPublicPricePage={...failurePage(),initialResponseStatus:200}){
 let snapshots=0;
 f.hooks.collect=async()=>++snapshots===1?initial:fresh;
 f.hooks.hints=async()=>{f.replacePriceDocument();throw Error('original hints document replaced');};
 return ()=>snapshots;
}
test('replacement-r3 direct hint rejection reads one exact successor with no stale epoch facts or actions',async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:1000});
 const f=fixture(),fresh={...page(),initialResponseStatus:201,observedAt:2001,properties:[{name:'Replacement Hotel',amount:222,reference:'https://www.marriott.com/search/availabilityCalendar.mi'}]};armReplacement(f,fresh);
 const pending=f.run(undefined,directRequest);await flush();await tick(t,1000);const out=await pending;
 assert.equal(out.result.status,'ready');assert.equal(out.result.diagnostic,null);assert.equal(out.result.failureContext,null);assert.equal(out.result.page!.documentRead,'replacement');assert.equal(out.result.page!.initialResponseStatus,201);assert.equal(out.result.page!.observedAt,2001);assert.equal(out.result.page!.properties[0]!.name,'Replacement Hotel');assert.deepEqual(out.result.page!.readiness,page().readiness);
 const reads=f.injections.filter(call=>call.func===marriottPublicPricePage);assert.deepEqual(reads.map(call=>[call.target.documentIds?.[0],call.args[4],call.args[5]]),[['dated-result','snapshot',true],['dated-result','hints',false],['replacement','snapshot',true]]);assert.equal(f.injections.filter(call=>call.func===hotelEntryDocument&&call.target.documentIds?.[0]==='replacement').length,3);
 assert.equal(f.updates.length,1);assert.deepEqual(f.actions(),[]);assert.equal(out.cleanupComplete,true);assert.deepEqual([...f.tabs.keys()],[1]);assert.ok(marriottPublicPricesMatch(out.result,directRequest));assert.doesNotMatch(JSON.stringify(out),/initialResponseStatus":200|hints-ready|"passes":2/);
});
test('replacement-r3 read returns the adopted successor pin with its verified current href',async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:1000});
 const f=await controllerFixture();armReplacement(f,{...page(),initialResponseStatus:201});
 const pending=f.runPinned(60000,undefined,true);void pending.catch(()=>{});await flush();await tick(t,1000);const {page:value,pin}=await pending;
 assert.equal(value.status,'ready');assert.equal(value.documentRead,'replacement');
 assert.deepEqual(pin,{documentId:'replacement',href:(await f.api.tabs.get(f.id)).url});assert.notEqual(pin.documentId,f.pin.documentId);assert.notEqual(pin.href,f.pin.href);
 assert.ok(marriottPublicPriceUrlsEquivalent(f.pin.href,pin.href));assert.equal(await f.tabs.close(),true);
});
test('replacement-r3 points start on the adopted successor cash document, never the superseded settled pin',async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:1000});
 const f=fixture();armReplacement(f,{...page(),initialResponseStatus:201});const execute=f.api.scripting.executeScript,native:any[]=[];
 // One native selection is answered as unverified controls, so the step ends without further actions.
 f.api.scripting.executeScript=async options=>{if(options.func===marriottNativePointsPage){native.push(options);return [{documentId:options.target.documentIds![0]!,result:{outcome:'controls-unverified'} as any}];}return execute(options);};
 const pending=f.run(undefined,{...directRequest,points:true});await flush();await tick(t,1000);const out=await pending;
 assert.equal(out.result.status,'ready');assert.equal(out.result.page!.documentRead,'replacement');
 assert.deepEqual(out.result.points,{status:'unverified',reason:'controls-unverified',properties:[]},'a stale settled pin would end as context-changed before any action');
 assert.equal(native.length,1);assert.deepEqual(native[0].target.documentIds,['replacement']);assert.equal(native[0].args[2],'select-points');
 // The cash href passed to the actuator is the successor's verified current href.
 assert.match(native[0].args[0],/deviceType=desktop-web&view=list#\/0\/$/);
 assert.deepEqual(f.actions(),[]);assert.equal(f.updates.length,1);assert.equal(out.cleanupComplete,true);assert.ok(marriottPublicPricesMatch(out.result,{...directRequest,points:true}));
});
test('rates-r1 ready cash follows the verified card own rate link once in the same owned inactive tab and captures the landing',async()=>{
 const f=fixture(),execute=f.api.scripting.executeScript,rate='https://www.marriott.com/search/availabilityCalendar.mi?propertyCode=MIAJW&fromDate=11%2F23%2F2026',links:any[]=[],captures:any[]=[];
 f.hooks.update=options=>{if(options.url?.includes('/search/availabilityCalendar.mi'))f.hooks.doc='rate-landing';else if(options.url?.startsWith('https://www.marriott.com/search'))f.hooks.doc='dated-result';};
 f.api.scripting.executeScript=async options=>{
  if(options.func===marriottRateLinkPage){links.push(options);return [{documentId:options.target.documentIds![0]!,result:{outcome:'found',href:rate} as any}];}
  if(options.func===hotelDiscoveryPage&&options.args.length===2){captures.push(options);return [{documentId:f.hooks.doc,result:contextPage() as any}];}
  return execute(options);
 };
 const req={...directRequest,rates:true as const},out=await f.run(undefined,req);
 assert.equal(out.result.status,'ready');assert.equal(out.result.page!.status,'ready');
 assert.deepEqual(out.result.rates,{status:'unverified',reason:'reader-pending',landing:{pathClass:'availability-calendar'},context:{status:'captured',page:contextPage()}});
 assert.equal(links.length,1);assert.deepEqual(links[0].target.documentIds,['dated-result']);assert.deepEqual(links[0].args.slice(1),['JW Marriott Miami',401]);
 // Exactly one extra navigation, to the site's own link, in the same tab and never activated.
 assert.equal(f.updates.length,2);assert.equal(f.updates[1]!.url,rate);assert.ok(f.updates.every(update=>update.active===undefined));assert.equal(f.creates.length,1);
 assert.equal(captures.length,1);assert.deepEqual(captures[0].target.documentIds,['rate-landing']);assert.deepEqual(captures[0].args,['marriott',true]);
 assert.deepEqual(f.actions(),[]);assert.equal(out.cleanupComplete,true);assert.deepEqual([...f.tabs.keys()],[1]);
 assert.ok(marriottPublicPricesMatch(out.result,req));assert.doesNotMatch(JSON.stringify(out.result),/propertyCode|fromDate=11/);
});
test('rates-v29 home-form ready cash follows the same verified card link on its own pinned cash document; a missing link stays finite',async()=>{
 for(const found of [true,false]){
  const f=fixture(),execute=f.api.scripting.executeScript,rate='https://www.marriott.com/search/availabilityCalendar.mi?propertyCode=MIAJW&fromDate=11%2F23%2F2026',links:any[]=[],captures:any[]=[];
  f.hooks.update=options=>{if(options.url?.includes('/search/availabilityCalendar.mi'))f.hooks.doc='rate-landing';else if(options.url?.startsWith('https://www.marriott.com/search'))f.hooks.doc='dated-result';};
  f.api.scripting.executeScript=async options=>{
   if(options.func===marriottRateLinkPage){links.push(options);return [{documentId:options.target.documentIds![0]!,result:(found?{outcome:'found',href:rate}:{outcome:'not-found'}) as any}];}
   if(options.func===hotelDiscoveryPage&&options.args.length===2){captures.push(options);return [{documentId:f.hooks.doc,result:contextPage() as any}];}
   return execute(options);
  };
  const req={...request,rates:true as const,roomPoints:true as const},out=await f.run(undefined,req);
  assert.equal(out.result.kind,'marriott-public-prices-v1');assert.equal(out.result.status,'ready');assert.equal(out.result.resolvedDestination,label);assert.deepEqual(f.actions(),['public-select','submit']);
  // The link is read once, on the home-form branch's verified cash document with its verified href.
  assert.equal(links.length,1);assert.deepEqual(links[0].target.documentIds,['dated-result']);assert.equal(links[0].args[0],f.injections.find(call=>call.func===marriottPublicPricePage).args[0]);assert.deepEqual(links[0].args.slice(1),['JW Marriott Miami',401]);
  if(found){
   assert.deepEqual(out.result.rates,{status:'unverified',reason:'reader-pending',landing:{pathClass:'availability-calendar'},context:{status:'captured',page:contextPage()}});
   assert.equal(f.updates.length,3);assert.equal(f.updates.at(-1)!.url,rate);assert.equal(captures.length,1);assert.deepEqual(captures[0].target.documentIds,['rate-landing']);
  }else{
   // No invented link: a missing card link is a verified failure with no navigation.
   assert.deepEqual(out.result.rates,{status:'unverified',reason:'link-not-found',landing:null,context:null});assert.equal(f.updates.length,2);assert.equal(captures.length,0);
  }
  // Room points only after a reached room page; neither outcome here reached one.
  assert.deepEqual(out.result.roomPoints,{status:'unverified',reason:'rates-not-reached'});
  assert.ok(f.updates.every(update=>update.active===undefined));assert.equal(f.creates.length,1);assert.equal(out.cleanupComplete,true);assert.deepEqual([...f.tabs.keys()],[1]);
  assert.ok(marriottPublicPricesMatch(out.result,req));assert.doesNotMatch(JSON.stringify(out.result),/propertyCode|fromDate=11/);
 }
});
test('rates-r1 unready cash never reads or follows a rate link',async()=>{
 const f=fixture();f.hooks.collect=async()=>failurePage('pricing-unavailable');const req={...directRequest,rates:true as const},out=await f.run(undefined,req);
 assert.equal(out.result.status,'pricing-unavailable');assert.deepEqual(out.result.rates,{status:'unverified',reason:'cash-not-ready',landing:null,context:null});
 assert.equal(f.injections.filter(call=>call.func===marriottRateLinkPage).length,0);assert.equal(f.updates.length,1);assert.ok(marriottPublicPricesMatch(out.result,req));
});
test('replacement-r3 empty, refusal and wrong rendered query are terminal fresh successor outputs',async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:1000});
 const terminal=[
  {...failurePage(),initialResponseStatus:201},
  {...failurePage(),initialResponseStatus:201,destinationProof:'mismatch' as const,readiness:{...page().readiness}},
  {...failurePage(),initialResponseStatus:403,status:'access-denied' as const,destinationProof:null,readiness:{...page().readiness,destination:'not-evaluated' as const}}
 ];
 for(const fresh of terminal){t.mock.timers.setTime(1000);const f=fixture();armReplacement(f,fresh);const pending=f.run(undefined,directRequest);await flush();await tick(t,1000);const out=await pending;
  assert.equal(out.result.status,fresh.status);assert.equal(out.result.page!.documentRead,'replacement');assert.equal(out.result.page!.initialResponseStatus,fresh.initialResponseStatus);assert.equal(out.result.page!.properties.length,0);assert.equal(out.result.diagnostic!.priceRead,null);assert.deepEqual(out.result.failureContext,fresh.status==='query-unverified'?{status:'captured',page:contextPage()}:null);assert.ok(f.injections.filter(call=>call.func===hotelDiscoveryPage).every(call=>call.target.documentIds[0]==='replacement'));assert.deepEqual(f.injections.filter(call=>call.func===marriottPublicPricePage).map(call=>call.args[4]),['snapshot','hints','snapshot']);assert.deepEqual(f.actions(),[]);assert.equal(f.updates.length,1);assert.equal(out.cleanupComplete,true);assert.ok(marriottPublicPricesMatch(out.result,directRequest));
 }
});
test('replacement-r3 requires direct opt-in, fresh one-pass 2xx missing-destination evidence and a plain rejected hint',async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:1000});
 const expired={...failurePage(),initialResponseStatus:200,readiness:{...failurePage().readiness,destinationHint:false,rateHint:false,wait:'expired' as const,waitMs:1,passes:2 as const,window:'ordinary' as const}};
 const initials=[failurePage(),{...failurePage(),initialResponseStatus:null},{...failurePage(),initialResponseStatus:199},{...failurePage(),initialResponseStatus:300},{...failurePage('pricing-unavailable'),initialResponseStatus:200},expired];
 for(const initial of initials){t.mock.timers.setTime(1000);const f=await controllerFixture();armReplacement(f,{...page(),initialResponseStatus:201},initial);const pending=f.runRead(60000,undefined,true);void pending.catch(()=>{});await flush();await tick(t,1000);await assert.rejects(pending,e=>e instanceof MarriottPriceInjectionFlowError&&e.observation==='replaced'&&!e.replacementPin);assert.deepEqual(f.injections.filter(call=>call.func===marriottPublicPricePage).map(call=>[call.target.documentIds?.[0],call.args[4]]),[['dated-result','snapshot'],['dated-result','hints']]);await f.tabs.close();}
 t.mock.timers.setTime(1000);const directOff=await controllerFixture();armReplacement(directOff,{...page(),initialResponseStatus:201},{...failurePage(),initialResponseStatus:200});const pending=directOff.runRead();void pending.catch(()=>{});await flush();await tick(t,1000);await assert.rejects(pending,e=>e instanceof MarriottPriceInjectionFlowError&&e.observation==='replaced'&&!e.replacementPin);assert.equal(directOff.injections.filter(call=>call.func===marriottPublicPricePage&&call.target.documentIds?.[0]==='replacement').length,0);await directOff.tabs.close();
 for(const status of ['access-denied','challenge','rate-limited'] as const){t.mock.timers.setTime(1000);const f=await controllerFixture();f.hooks.collect=async()=>({...failurePage(),initialResponseStatus:status==='access-denied'?403:429,status,destinationProof:null,readiness:{...page().readiness,destination:'not-evaluated'}});const out=await f.runRead(60000,undefined,true);assert.equal(out.status,status);assert.deepEqual(f.injections.filter(call=>call.func===marriottPublicPricePage).map(call=>call.args[4]),['snapshot']);await f.tabs.close();}
});
test('replacement-r3 exact successor guards reject a third document, changed query and wrong snapshot identity',async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:1000});
 for(const kind of ['first-guard-third','guard-query-change','snapshot-third','post-guard-third'] as const){t.mock.timers.setTime(1000);const f=fixture();armReplacement(f,{...page(),initialResponseStatus:201});const execute=f.api.scripting.executeScript;let replacementGuards=0;
  f.api.scripting.executeScript=async options=>{const rows=await execute(options);if(options.func===hotelEntryDocument&&options.target.documentIds?.[0]==='replacement'){replacementGuards++;if(kind==='guard-query-change'&&replacementGuards===1)f.tabs.get(2)!.url=f.tabs.get(2)!.url!.replace('numAdultsPerRoom=2','numAdultsPerRoom=1');if(kind==='first-guard-third'&&replacementGuards===1||kind==='post-guard-third'&&replacementGuards===3)return rows.map(row=>({...row,documentId:'third'}));}if(kind==='snapshot-third'&&options.func===marriottPublicPricePage&&options.target.documentIds?.[0]==='replacement')return rows.map(row=>({...row,documentId:'third'}));return rows;};
  const pending=f.run(undefined,directRequest);await flush();await tick(t,1000);const out=await pending,d=out.result.diagnostic!.priceRead!;assert.equal(out.result.status,'site-changed');assert.equal(out.result.page,null);assert.equal(d.documentRead,'replacement');assert.equal(d.initialRead,null);assert.equal(d.phase,kind==='snapshot-third'?'page-invalid':kind==='post-guard-third'?'post-pin':'pre-pin');assert.equal(d.reason,kind==='guard-query-change'?'url-changed':kind==='snapshot-third'?null:'document-changed');assert.equal(f.injections.filter(call=>call.func===marriottPublicPricePage).length,kind.startsWith('first')||kind.startsWith('guard-')?2:3);assert.deepEqual(f.actions(),[]);assert.equal(f.updates.length,1);assert.equal(out.cleanupComplete,true);assert.ok(marriottPublicPricesMatch(out.result,directRequest));
 }
});
test('replacement-r3 cancellation, exhausted fixed capture window and cleanup failure start no successor snapshot',async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:1000});
 for(const kind of ['cancel','deadline','cleanup'] as const){t.mock.timers.setTime(1000);const abort=new AbortController(),f=fixture();armReplacement(f,{...page(),initialResponseStatus:201});if(kind==='cleanup')f.hooks.remove=async()=>{throw Error('close failed');};const execute=f.api.scripting.executeScript;let stopped=false;
  f.api.scripting.executeScript=async options=>{const rows=await execute(options);if(!stopped&&options.func===hotelEntryDocument&&options.target.documentIds?.[0]==='replacement'){stopped=true;if(kind==='deadline')t.mock.timers.tick(40000);else abort.abort();}return rows;};
  const pending=f.run(abort.signal,directRequest);await flush();await tick(t,1000);const out=await pending;assert.equal(out.result.status,kind==='cleanup'?'cleanup-failed':kind==='deadline'?'timeout':'cancelled');assert.equal(out.result.page,null);assert.equal(out.result.diagnostic!.priceRead,kind==='cleanup'?null:out.result.diagnostic!.priceRead);if(kind!=='cleanup'){assert.equal(out.result.diagnostic!.priceRead!.documentRead,'replacement');assert.equal(out.result.diagnostic!.priceRead!.initialRead,null);}assert.equal(f.injections.filter(call=>call.func===marriottPublicPricePage&&call.target.documentIds?.[0]==='replacement').length,0);assert.deepEqual(f.actions(),[]);assert.equal(f.updates.length,1);assert.equal(out.cleanupComplete,kind!=='cleanup');
 }
});
test('controller-r7 exact two wait cases use serial hints after one second and one final snapshot',async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:1000});
 const eligible=[failurePage(),{...failurePage(),readiness:{...failurePage().readiness,destination:'visible-empty' as const}},failurePage('pricing-unavailable')];
 const terminal=[page(),{...failurePage(),destinationProof:'mismatch' as const,readiness:{...page().readiness}},{...failurePage(),destinationProof:'unsafe' as const,readiness:{...page().readiness}},{...failurePage(),readiness:{...failurePage().readiness,destination:'hidden' as const}},{...failurePage(),destinationProof:'verified' as const,readiness:{...page().readiness}},{...failurePage('pricing-unavailable'),candidateCount:1,failures:[{reason:'name-missing' as const,count:1}]},{...failurePage(),status:'challenge' as const,destinationProof:null,readiness:{...page().readiness,destination:'not-evaluated' as const}}];
 for(const initial of [...eligible,...terminal]){
  const f=await controllerFixture();let snapshots=0;f.hooks.collect=async()=>++snapshots===1?initial:page();const pending=f.runRead();await flush();
  if(eligible.includes(initial)){assert.equal(f.collects(),1);await tick(t,999);assert.equal(f.collects(),1);await tick(t,1);}
  const result=await pending;assert.equal(snapshots,eligible.includes(initial)?2:1);assert.equal(f.calls(),eligible.includes(initial)?9:7);
  assert.deepEqual(f.injections.filter(call=>call.func===marriottPublicPricePage).map(call=>call.args[4]),eligible.includes(initial)?['snapshot','hints','snapshot']:['snapshot']);
	  if(eligible.includes(initial)){assert.deepEqual(result.readiness,{...page().readiness,destinationHint:true,rateHint:true,wait:'hints-ready',waitMs:1000,passes:2,hintSamples:1,window:'ordinary'});assert.deepEqual(f.phases.at(-1)!.initialRead,{...pageRead(initial),destinationProof:initial.destinationProof});}
  else assert.equal(f.phases.at(-1)!.initialRead,null);
  assert.ok(f.phases.every(validMarriottPriceReadDiagnostic));assert.ok(f.injections.every(call=>call.target.documentIds?.[0]===f.pin.documentId));await f.tabs.close();
 }
});
test('controller-r8 a six-second final snapshot succeeds after natural hint cutoff within the fixed capture window',async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:1000});
 for(const initialMs of [0,5000]){
  const f=await controllerFixture(),start=Date.now(),cutoff=Math.min(initialMs+30000,32000);let snapshots=0,finalStarted=0,finished=false;
  f.hooks.collect=async()=>{if(++snapshots===1){t.mock.timers.tick(initialMs);return failurePage();}finalStarted=Date.now();return new Promise(resolve=>setTimeout(()=>resolve(page()),6000));};f.hooks.hints=async()=>({state:'sampled',destinationHint:false,rateHint:false});
  const pending=f.runRead();void pending.then(()=>{finished=true;},()=>{finished=true;});await flush();for(let elapsed=initialMs;elapsed<cutoff;elapsed+=1000)await tick(t,1000);
  assert.equal(finalStarted-start,cutoff);await tick(t,5999);assert.equal(finished,false);await tick(t,1);
  const result=await pending;assert.equal(result.status,'ready');assert.equal(Date.now()-start,cutoff+6000);assert.equal(result.readiness.wait,'expired');assert.equal(result.readiness.waitMs,cutoff-initialMs);assert.equal(result.readiness.passes,2);assert.equal(snapshots,2);assert.ok(f.calls()<=38);assert.equal(f.injections.filter(call=>call.func===hotelEntryDocument).length,2);assert.equal(f.phases.at(-1)!.executionPart,null);await f.tabs.close();
 }
});
test('controller-r8 direct replacement opt-in preserves the sparse false-hints expiry without successor adoption',async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:1000});
 const f=await controllerFixture();let snapshots=0;
 f.hooks.collect=async()=>{snapshots++;return {...failurePage(),initialResponseStatus:200};};
 f.hooks.hints=async()=>({state:'sampled',destinationHint:false,rateHint:false});
 const pending=f.runRead(60000,undefined,true);void pending.catch(()=>{});await flush();
 for(let elapsed=0;elapsed<8000;elapsed+=1000)await tick(t,1000);
 const result=await pending;
 assert.equal(result.status,'query-unverified');assert.equal(result.initialResponseStatus,200);assert.equal(result.destinationProof,'missing');assert.equal(result.ratesParsed,false);assert.equal(result.candidateCount,0);assert.equal(result.propertyCount,0);assert.deepEqual(result.properties,[]);assert.equal(snapshots,2);
	 assert.deepEqual(result.readiness,{...failurePage().readiness,destinationHint:false,rateHint:false,wait:'expired',waitMs:8000,passes:2,hintSamples:7,window:'short'});
 assert.equal(f.injections.filter(call=>call.func===marriottPublicPricePage&&call.target.documentIds?.[0]!=='dated-result').length,0);
 assert.equal(f.phases.at(-1)!.documentRead,undefined);assert.equal(f.phases.at(-1)!.initialRead?.initialResponseStatus,200);assert.equal(f.updates.length,1);assert.deepEqual(f.actions(),[]);assert.equal(await f.tabs.close(),true);assert.deepEqual((await f.api.tabs.query({})).map(tab=>tab.id),[1]);
});
test('controller-r11 preserves thirty seconds for non-shell and legacy sparse reads',async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:1000});
 for(const [initial,allowReplacement] of [[{...failurePage(),initialResponseStatus:200,readiness:{...failurePage().readiness,destination:'visible-empty' as const}},true],[{...failurePage(),initialResponseStatus:403},true],[{...failurePage(),initialResponseStatus:200},false]] as const){
  const f=await controllerFixture();let done=false;f.hooks.collect=async()=>initial;f.hooks.hints=async()=>({state:'sampled',destinationHint:false,rateHint:false});const pending=f.runRead(60000,undefined,allowReplacement);void pending.then(()=>{done=true;},()=>{done=true;});await flush();
  for(let elapsed=0;elapsed<8000;elapsed+=1000)await tick(t,1000);assert.equal(done,false);for(let elapsed=8000;elapsed<30000;elapsed+=1000)await tick(t,1000);const result=await pending;assert.equal(result.readiness.waitMs,30000);assert.equal(result.readiness.wait,'expired');assert.equal(result.readiness.window,'ordinary');assert.equal(marriottPublicStaticShell(result),false);await f.tabs.close();
 }
});
test('controller-r11 any live hint restores the ordinary window before the final snapshot',async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:1000});const f=await controllerFixture();let snapshots=0,done=false;
 f.hooks.collect=async()=>++snapshots===1?{...failurePage(),initialResponseStatus:200}:page();f.hooks.hints=async()=>({state:'sampled',destinationHint:true,rateHint:false});const pending=f.runRead(60000,undefined,true);void pending.then(()=>{done=true;},()=>{done=true;});await flush();
 for(let elapsed=0;elapsed<8000;elapsed+=1000)await tick(t,1000);assert.equal(done,false);for(let elapsed=8000;elapsed<30000;elapsed+=1000)await tick(t,1000);const result=await pending;assert.equal(result.status,'ready');assert.equal(result.readiness.wait,'expired');assert.equal(result.readiness.waitMs,30000);assert.equal(result.readiness.window,'ordinary');assert.equal(snapshots,2);await f.tabs.close();
});
test('controller-r12 a restored ordinary window cannot become a static shell after later hints disappear',async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:1000});const f=await controllerFixture();let snapshots=0,hints=0;
 f.hooks.collect=async()=>{snapshots++;return {...failurePage(),initialResponseStatus:200};};
 f.hooks.hints=async()=>++hints===1?{state:'sampled',destinationHint:true,rateHint:false}:{state:'sampled',destinationHint:false,rateHint:false};
 const pending=f.runRead(60000,undefined,true);void pending.catch(()=>{});await flush();for(let elapsed=0;elapsed<30000;elapsed+=1000)await tick(t,1000);
 const result=await pending;assert.equal(result.readiness.window,'ordinary');assert.equal(result.readiness.waitMs,30000);assert.equal(result.readiness.destinationHint,false);assert.equal(result.readiness.rateHint,false);assert.equal(marriottPublicStaticShell(result),false);assert.equal(snapshots,2);await f.tabs.close();
});
test('controller-r12 a suspended short-window wake retains explicit provenance without hint samples',async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:1000});const f=await controllerFixture(),schedule=setTimeout;let snapshots=0;
 t.mock.method(globalThis,'setTimeout',(callback:any,ms?:number,...args:any[])=>ms===1000?schedule(callback,20000,...args):schedule(callback,ms,...args));
 f.hooks.collect=async()=>{snapshots++;return {...failurePage(),initialResponseStatus:200};};
 const pending=f.runRead(60000,undefined,true);void pending.catch(()=>{});await flush();await tick(t,20000);const result=await pending;
 assert.equal(result.readiness.window,'short');assert.equal(result.readiness.waitMs,20000);assert.equal(result.readiness.destinationHint,null);assert.equal(result.readiness.rateHint,null);assert.equal(result.readiness.hintSamples,0);assert.equal(result.readiness.pauseOvershootClass,'ge15s');assert.equal(marriottPublicStaticShell(result),true);assert.equal(f.injections.filter(call=>call.args[4]==='hints').length,0);assert.equal(snapshots,2);await f.tabs.close();
});
test('controller-r8 no remaining wait opportunity returns only initial unverified state after terminal guard',async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:1000});
 for(const remaining of [12500,14500,16500]){
  const f=await controllerFixture();f.hooks.collect=async()=>failurePage();const result=await f.runRead(remaining);assert.equal(result.status,'query-unverified');assert.deepEqual(result.readiness,{...failurePage().readiness,wait:'budget-exhausted'});assert.equal(f.calls(),7);assert.equal(f.collects(),1);assert.ok(f.phases.at(-1)!.initialRead);assert.ok(validMarriottPublicPricePage(result));await f.tabs.close();
 }
});
test('controller-r8 a timed-out clearable pause permits only a final snapshot with the dispatch floor remaining',async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:1000});
 for(const elapsed of [30000,36000,36001,40000]){
  const f=await controllerFixture(),schedule=setTimeout;let snapshots=0,pauseFired=0;
  t.mock.method(globalThis,'setTimeout',(callback:any,ms?:number,...args:any[])=>ms===1000?schedule(()=>{pauseFired++;callback(...args);},60000):schedule(callback,ms,...args));
  f.hooks.collect=async()=>++snapshots===1?failurePage():page();
  const pending=f.runRead();void pending.catch(()=>{});await flush();await tick(t,elapsed);
  if(elapsed<=36000){const result=await pending;assert.equal(result.status,'ready');assert.equal(result.readiness.wait,'expired');assert.equal(result.readiness.waitMs,elapsed);assert.equal(result.readiness.passes,2);assert.equal(snapshots,2);}
  else{await assert.rejects(pending,e=>e instanceof HotelFlowError&&e.reason==='timeout');assert.equal(snapshots,1);assert.equal(f.phases.at(-1)!.executionPart,'final-snapshot');assert.deepEqual(f.phases.at(-1)!.initialRead,{...pageRead(failurePage()),destinationProof:'missing'});}
  assert.equal(f.injections.filter(call=>call.args[4]==='hints').length,0);assert.ok(f.phases.every(validMarriottPriceReadDiagnostic));
  const calls=f.calls();await tick(t,60000);assert.equal(pauseFired,0);assert.equal(f.calls(),calls);await f.tabs.close();t.mock.restoreAll();
 }
});
test('controller-r8 cancellation clears a delayed controller pause without a final capture',async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:1000});
 const abort=new AbortController(),f=await controllerFixture(abort.signal),schedule=setTimeout;let pauseFired=0;
 t.mock.method(globalThis,'setTimeout',(callback:any,ms?:number,...args:any[])=>ms===1000?schedule(()=>{pauseFired++;callback(...args);},60000):schedule(callback,ms,...args));
 f.hooks.collect=async()=>failurePage();const pending=f.runRead();void pending.catch(()=>{});await flush();abort.abort();
 await assert.rejects(pending,e=>e instanceof HotelFlowError&&e.reason==='cancelled');assert.equal(f.collects(),1);assert.equal(f.phases.at(-1)!.executionPart,'hints');
 await tick(t,60000);assert.equal(pauseFired,0);assert.equal(f.collects(),1);await f.tabs.close();
});
test('controller-r8 the global trailer also clips the wait cutoff and final snapshot window',async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:1000});
 const f=await controllerFixture(),started=Date.now();let snapshots=0,finalStarted=0;
 f.hooks.collect=async()=>{if(++snapshots===1)return failurePage();finalStarted=Date.now();return new Promise(resolve=>setTimeout(()=>resolve(page()),6000));};f.hooks.hints=async()=>({state:'sampled',destinationHint:false,rateHint:false});
 const pending=f.runRead(25000);void pending.catch(()=>{});await flush();for(let elapsed=0;elapsed<8000;elapsed+=1000)await tick(t,1000);await tick(t,500);
 assert.equal(finalStarted-started,8500);await tick(t,6000);const result=await pending;assert.equal(result.status,'ready');assert.equal(result.readiness.waitMs,8500);assert.equal(Date.now()-started,14500);assert.equal(snapshots,2);await f.tabs.close();
});
test('controller-r8 late immediate replies cannot escape initial, hint or final per-read ceilings',async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:1000});
 for(const part of ['initial-snapshot','hints','final-snapshot'] as const){
  const f=await controllerFixture();let snapshots=0;
  f.hooks.collect=async()=>{snapshots++;if(part==='initial-snapshot'){t.mock.timers.tick(35000);return page();}if(snapshots===1)return failurePage();t.mock.timers.tick(9000);return page();};
  f.hooks.hints=async()=>{if(part==='hints')t.mock.timers.tick(3000);return {state:'sampled',destinationHint:true,rateHint:true};};
  const pending=f.runRead();void pending.catch(()=>{});await flush();if(part!=='initial-snapshot')await tick(t,1000);
  await assert.rejects(pending,e=>e instanceof HotelFlowError&&e.reason==='timeout');assert.equal(f.phases.at(-1)!.phase,'execution');assert.equal(f.phases.at(-1)!.executionPart,part);assert.equal(snapshots,part==='final-snapshot'?2:1);assert.equal(f.injections.filter(call=>call.func===hotelEntryDocument).length,1);await f.tabs.close();
 }
});
test('controller-r7 malformed, rejected, changed and timed-out hints are terminal with historical nonoffer evidence',async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:1000});
 for(const kind of ['malformed','rejected','changed','wrong-document','timeout','cancel']){
  const f=fixture(),abort=new AbortController();let resolveHint:((value:any)=>void)|undefined;f.hooks.collect=async()=>failurePage();
  f.hooks.hints=async()=>{if(kind==='rejected')throw new HotelFlowError('network-error');if(kind==='changed')return {state:'context-changed',destinationHint:false,rateHint:false};if(kind==='wrong-document'){f.hooks.doc='changed';return {state:'sampled',destinationHint:true,rateHint:true};}if(kind==='timeout'||kind==='cancel')return new Promise(resolve=>{resolveHint=resolve;});return {state:'sampled',destinationHint:true,rateHint:true,raw:'PRIVATE'};};
  if(kind==='wrong-document'){const execute=f.api.scripting.executeScript;f.api.scripting.executeScript=async options=>{const reads=await execute(options);return options.func===marriottPublicPricePage&&options.args[4]==='hints'?reads.map(read=>({...read,documentId:'changed'})):reads;};}
  const pending=f.run(abort.signal,directRequest);await flush();await tick(t,1000);if(kind==='timeout')await tick(t,2500);if(kind==='cancel')abort.abort();
  const out=await pending,d=out.result.diagnostic!.priceRead!;assert.equal(out.result.page,null);assert.equal(out.result.failureContext,null);assert.equal(d.executionPart,'hints');assert.deepEqual(d.initialRead,{...pageRead(failurePage()),destinationProof:'missing'});assert.equal(d.phase,['malformed','changed','wrong-document'].includes(kind)?'page-invalid':'execution');assert.ok(marriottPublicPricesMatch(out.result,directRequest));assert.equal(f.collects(),2);assert.deepEqual([...f.tabs.keys()],[1]);
  const before=JSON.stringify(out),calls=f.injections.length;resolveHint?.({state:'sampled',destinationHint:true,rateHint:true});await flush();assert.equal(f.injections.length,calls);assert.equal(JSON.stringify(out),before);assert.doesNotMatch(JSON.stringify(d),/properties|amount|observedAt|PRIVATE/);
 }
});
test('controller-r7 final read failures retain initial evidence and pending terminal navigation rejects all offers',async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:1000});
 for(const kind of ['malformed','timeout','pending','cancel-cleanup']){
  const f=fixture(),abort=new AbortController();let snapshots=0,resolveFinal:((value:any)=>void)|undefined;
  f.hooks.collect=async()=>{if(++snapshots===1)return failurePage('pricing-unavailable');if(kind==='malformed')return {...page(),extra:'PRIVATE'};if(kind==='timeout')return new Promise(resolve=>{resolveFinal=resolve;});if(kind==='cancel-cleanup'){abort.abort();return new Promise(()=>{});}f.tabs.get(2)!.pendingUrl=f.tabs.get(2)!.url;return page();};
  if(kind==='cancel-cleanup')f.hooks.remove=async()=>{throw Error('Cannot close');};
  const pending=f.run(abort.signal,directRequest);await flush();await tick(t,1000);if(kind==='timeout')await tick(t,8000);const out=await pending;
  assert.equal(out.result.page,null);assert.equal(out.result.failureContext,null);assert.equal(f.collects(),3);
  if(kind==='cancel-cleanup'){assert.equal(out.result.status,'cleanup-failed');assert.equal(out.result.diagnostic!.priceRead,null);}
  else{const d=out.result.diagnostic!.priceRead!;assert.equal(d.executionPart,kind==='pending'?null:'final-snapshot');assert.equal(d.phase,kind==='pending'?'post-pin':kind==='timeout'?'execution':'page-invalid');assert.deepEqual(d.initialRead,{...pageRead(failurePage('pricing-unavailable')),destinationProof:'verified'});assert.equal(d.pageRead!==null,kind==='pending');assert.ok(marriottPublicPricesMatch(out.result,directRequest));}
  const calls=f.injections.length;resolveFinal?.(page());await flush();assert.equal(f.injections.length,calls);
 }
});
test('controller-r7 guard calls clip to global deadline and expired validation starts no next API',async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:1000});
 for(const when of ['validation','initial-get','initial-script','terminal-get']){
  const f=await controllerFixture();let getCount=0,scriptCount=0;const get=f.api.tabs.get,execute=f.api.scripting.executeScript;
  f.api.tabs.get=async id=>{getCount++;if(when==='initial-get'&&getCount===1||when==='terminal-get'&&getCount===3)return new Promise(()=>{});const tab=await get(id);if(when==='validation'&&getCount===1){let read=false;Object.defineProperty(tab,'pendingUrl',{get(){if(!read){read=true;t.mock.timers.tick(100);}return undefined;}});}return tab;};
  f.api.scripting.executeScript=async options=>{scriptCount++;if(when==='initial-script'&&options.func===hotelEntryDocument)return new Promise(()=>{});return execute(options);};
  const start=Date.now(),pending=f.runRead(when==='terminal-get'?20000:100);void pending.catch(()=>{});await flush();if(when!=='validation')await tick(t,when==='terminal-get'?2000:100);await assert.rejects(pending,e=>e instanceof HotelFlowError&&e.reason==='timeout');assert.equal(Date.now()-start,when==='terminal-get'?2000:100);assert.equal(getCount,when==='terminal-get'?3:1);assert.equal(scriptCount,when==='validation'||when==='initial-get'?0:when==='initial-script'?1:2);await f.tabs.close();
 }
});
test('controller-r7 cutoff crossing before hint dispatch is natural expiry; a late initial response cannot continue',async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:1000});
 for(const point of ['before-pause','before-read','read-budget','late-initial']){
  const f=await controllerFixture();let snapshots=0,notifications=0;f.hooks.collect=async()=>{if(++snapshots===1){if(point==='late-initial')t.mock.timers.tick(32000);return failurePage();}return page();};
  const pending=f.runRead(60000,d=>{if(d.phase==='execution'&&d.executionPart==='hints'&&++notifications===(point==='read-budget'?2:1)&&['before-pause','read-budget'].includes(point))t.mock.timers.tick(point==='read-budget'?29000:30000);});void pending.catch(()=>{});await flush();
  if(point==='late-initial'){await assert.rejects(pending,e=>e instanceof HotelFlowError&&e.reason==='timeout');assert.equal(f.collects(),1);}
  else{
   if(point==='before-read'){const now=Date.now;let reads=0;t.mock.method(Date,'now',()=>{if(++reads===2)t.mock.timers.tick(29000);return now();});}
   if(point!=='before-pause')await tick(t,1000);const result=await pending;assert.equal(result.readiness.wait,'expired',point);assert.equal(result.readiness.passes,2);assert.equal(f.collects(),2);assert.equal(f.calls(),8);
  }
  await f.tabs.close();t.mock.restoreAll();
 }
});
test('controller-r7 historical diagnostics are closed, eligible-only and phase-coupled',()=>{
 const initialRead={...pageRead(failurePage()),destinationProof:'missing' as const};assert.ok(validMarriottPriceInitialRead(initialRead));
 for(const initial of [{...pageRead(page()),destinationProof:'verified'},{...initialRead,destinationProof:'unsafe'},{...initialRead,readiness:{...initialRead.readiness,destination:'hidden'}},{...initialRead,properties:[]},{...initialRead,readiness:{...initialRead.readiness,wait:'budget-exhausted'}},{...pageRead(failurePage('pricing-unavailable')),destinationProof:'verified',candidateCount:1}])assert.equal(validMarriottPriceInitialRead(initial),false);
 const base={...phaseOnly('execution'),executionPart:'hints',initialRead};assert.ok(validMarriottPriceReadDiagnostic(base));
 for(const patch of [{initialRead:null},{executionPart:null},{executionPart:'initial-snapshot'},{executionPart:'raw'},{phase:'pre-pin'},{pageRead:pageRead()},{initialRead:{...initialRead,raw:'PRIVATE'}}])assert.equal(validMarriottPriceReadDiagnostic({...base,...patch}),false);
 for(const field of ['initialRead','executionPart']){const missing:Record<string,unknown>={...base};delete missing[field];assert.equal(validMarriottPriceReadDiagnostic(missing),false);}
 assert.ok(validMarriottPriceReadDiagnostic({...base,phase:'page-invalid'}));assert.ok(validMarriottPriceReadDiagnostic({...base,phase:'post-pin',executionPart:null,pageRead:pageRead()}));assert.equal(validMarriottPriceReadDiagnostic({...phaseOnly('post-pin'),pageRead:null}),false);
});


test('a changed room document preserves verified cash and a valid partial result',async()=>{
 const f=fixture(),execute=f.api.scripting.executeScript;
 const rate='https://www.marriott.com/search/availabilityCalendar.mi?propertyCode=MIAJW';
 f.hooks.update=options=>{if(options.url===rate){f.hooks.doc='room-doc';f.tabs.get(2)!.url='https://www.marriott.com/reservation/rateListMenu.mi';}else f.hooks.doc='dated-result';};
 f.api.scripting.executeScript=async options=>{
  if(options.func===marriottRateLinkPage)return [{documentId:'dated-result',result:{outcome:'found',href:rate} as any}];
  if(options.func===hotelDiscoveryPage)return [{documentId:'room-doc',result:contextPage() as any}];
  if(options.func===marriottRoomRatesPage)return [{documentId:'room-doc',result:{outcome:'context-changed'} as any}];
  return execute(options);
 };
 const req={...directRequest,rates:true as const},out=await f.run(undefined,req);
 assert.equal(out.result.status,'ready');assert.equal(out.result.page!.properties[0]!.amount,401);
 assert.deepEqual(out.result.rates,{status:'unverified',reason:'context-changed',landing:null,context:null});
 assert.ok(marriottPublicPricesMatch(out.result,req));assert.equal(out.cleanupComplete,true);assert.equal(f.updates.length,2);
});
// Room points (v26): the reached room page, its proven cash room, then the site's points mode.
type RoomPointsState={checked:boolean;form:boolean};
function roomPointsFixture(points:(mode:string,args:unknown[],state:RoomPointsState)=>unknown){
 const f=fixture(),execute=f.api.scripting.executeScript,state:RoomPointsState={checked:false,form:false},calls:string[]=[],pointsArgs:unknown[][]=[],pointsDocs:string[]=[];
 const rate='https://www.marriott.com/search/availabilityCalendar.mi?propertyCode=MIAJW';
 f.hooks.update=options=>{if(options.url===rate){f.hooks.doc='room-doc';f.tabs.get(2)!.url='https://www.marriott.com/reservation/rateListMenu.mi';}else f.hooks.doc='dated-result';};
 f.api.scripting.executeScript=async options=>{
  if(options.func===marriottRateLinkPage)return [{documentId:'dated-result',result:{outcome:'found',href:rate} as any}];
  if(options.func===hotelDiscoveryPage)return [{documentId:'room-doc',result:contextPage() as any}];
  if(options.func===marriottRoomRatesPage){calls.push('cash:'+options.args[3]);return [{documentId:'room-doc',result:(options.args[3]==='inspect'?{outcome:'ready',taxes:true}:{outcome:'rows',change:'changed',room:'Guest room, 2 Double',rows:['Guest room, 2 Double','Hide Rates','Cash row'],omitted:0}) as any}];}
  if(options.func===marriottRoomPointsPage){
   calls.push('points:'+options.args[3]);pointsArgs.push(options.args);
   const documentId=options.target.documentIds![0]!,result=points(String(options.args[3]),options.args,state) as any;pointsDocs.push(options.args[3]+'@'+documentId);
   // The site's own Update Search loads one new room page document in the same tab.
   if(options.args[3]==='submit-points'&&result?.outcome==='issued')f.hooks.doc='points-doc';
   return [{documentId,result}];
  }
  return execute(options);
 };
 return {f,calls,pointsArgs,pointsDocs,state};
}
// The site: Edit opens the header search form, the box checks, Update Search loads a new room page.
const sitePoints=(mode:string,_args:unknown[],state:RoomPointsState)=>mode==='inspect'?{outcome:'ready',points:state.checked,form:state.form}:mode==='open-search'?(state.form=true,{outcome:'issued'}):mode==='select-points'?(state.checked=true,{outcome:'issued'}):mode==='submit-points'?{outcome:'issued'}:{outcome:'rows',change:'changed',room:'Guest room, 2 Double',match:'cash-room',open:'already-open',rows:['Guest room, 2 Double','Hide Rates','Reward row'],omitted:0};
test('room points run after the cash room step, click the points box once and never alter the cash parts',async()=>{
 const {f,calls,pointsArgs,pointsDocs}=roomPointsFixture(sitePoints);
 const req={...directRequest,rates:true as const,roomPoints:true as const},out=await f.run(undefined,req);
 assert.equal(out.result.status,'ready');assert.ok(marriottPublicPricesMatch(out.result,req));assert.equal(out.cleanupComplete,true);
 const rates=out.result.rates!;assert.equal(rates.reason,'rates-unparsed');assert.deepEqual(rates.room!.rows,['Guest room, 2 Double','Hide Rates','Cash row']);
 const roomPoints=out.result.roomPoints!;assert.equal(roomPoints.reason,'points-unparsed');
 assert.deepEqual({...roomPoints.room,observedAt:0},{name:'Guest room, 2 Double',match:'cash-room',mode:'points-checked',open:'already-open',change:'changed',rows:['Guest room, 2 Double','Hide Rates','Reward row'],omitted:0,observedAt:0});
 assert.ok(roomPoints.room!.observedAt>=rates.room!.observedAt&&roomPoints.room!.observedAt<=Date.now());
 // Cash first, then exactly one points click; the proven cash room and its text are passed for preference only.
 assert.equal(calls.indexOf('cash:expand')<calls.indexOf('points:inspect'),true);assert.equal(calls.filter(call=>call==='points:open-search').length,1);assert.equal(calls.filter(call=>call==='points:select-points').length,1);assert.equal(calls.filter(call=>call==='points:submit-points').length,1);assert.equal(calls.filter(call=>call==='points:read').length,1);
 assert.ok(calls.indexOf('points:open-search')<calls.indexOf('points:select-points'));
 // The read ran only on the new document the site loaded after Update Search.
 assert.equal(pointsDocs.find(call=>call.startsWith('open-search@')),'open-search@room-doc');assert.equal(pointsDocs.find(call=>call.startsWith('select-points@')),'select-points@room-doc');assert.equal(pointsDocs.find(call=>call.startsWith('submit-points@')),'submit-points@room-doc');assert.equal(pointsDocs.find(call=>call.startsWith('read@')),'read@points-doc');
 const read=pointsArgs.find(args=>args[3]==='read')!;assert.deepEqual(read.slice(4,6),['Guest room, 2 Double',['Guest room, 2 Double','Hide Rates','Cash row']]);
 assert.equal(f.updates.length,2);assert.ok(f.updates.every(update=>update.active===undefined));assert.deepEqual([...f.tabs.keys()],[1]);
});
test('every room-points failure keeps the exact cash parts and one finite reason; cash-only requests never touch points',async()=>{
 const cash=roomPointsFixture(sitePoints),cashReq={...directRequest,rates:true as const},cashOut=await cash.f.run(undefined,cashReq);
 assert.equal(Object.hasOwn(cashOut.result,'roomPoints'),false);assert.ok(!cash.calls.some(call=>call.startsWith('points:')));assert.ok(marriottPublicPricesMatch(cashOut.result,cashReq));
 const cases:[(mode:string,args:unknown[],state:RoomPointsState)=>unknown,string][]=[
  [(mode)=>mode==='inspect'?{outcome:'ready',points:true,form:false}:assert.fail('no action on an unexplained points mode'),'points-mode-unverified'],
  [(mode)=>mode==='inspect'?{outcome:'header-mismatch'}:assert.fail('no action without the verified header'),'header-mismatch'],
  [(mode,args,state)=>mode==='open-search'?{outcome:'points-control-unverified'}:mode==='select-points'||mode==='submit-points'||mode==='read'?assert.fail('no action without Edit'):sitePoints(mode,args,state),'points-control-unverified'],
  [(mode,args,state)=>mode==='select-points'?{outcome:'points-control-unverified'}:mode==='submit-points'||mode==='read'?assert.fail('no submit or read'):sitePoints(mode,args,state),'points-control-unverified'],
  [(mode,args,state)=>mode==='submit-points'?{outcome:'points-control-unverified'}:mode==='read'?assert.fail('no read without Update Search'):sitePoints(mode,args,state),'points-control-unverified'],
  [(mode,args,state)=>mode==='read'?{outcome:'room-replaced'}:sitePoints(mode,args,state),'room-replaced'],
  [(mode,args,state)=>mode==='read'?{outcome:'rows',change:'changed',room:'Guest room, 2 Double',match:'cash-room',open:'already-open',rows:['x'],omitted:0,price:1}:sitePoints(mode,args,state),'context-changed']];
 for(const [script,reason] of cases){
  const {f,calls}=roomPointsFixture(script),req={...directRequest,rates:true as const,roomPoints:true as const},out=await f.run(undefined,req);
  assert.equal(out.result.status,'ready',reason);assert.ok(marriottPublicPricesMatch(out.result,req),reason);assert.equal(out.cleanupComplete,true);
  // Every failure is the plain finite part; no probe, trace or page capture rides on it.
  assert.deepEqual(out.result.roomPoints,{status:'unverified',reason},reason);
  const rates=out.result.rates!;assert.equal(rates.reason,'rates-unparsed');assert.deepEqual(rates.room!.rows,['Guest room, 2 Double','Hide Rates','Cash row']);assert.equal(out.result.page!.properties[0]!.amount,401);
  assert.ok(calls.filter(call=>call==='points:select-points').length<=1,reason);
 }
 // When the cash room step did not reach a verified room page, nothing is clicked.
 const f=fixture(),execute=f.api.scripting.executeScript,req={...directRequest,rates:true as const,roomPoints:true as const};
 f.api.scripting.executeScript=async options=>{
  if(options.func===marriottRateLinkPage)return [{documentId:'dated-result',result:{outcome:'not-found'} as any}];
  if(options.func===marriottRoomPointsPage||options.func===marriottRoomRatesPage)assert.fail('no room page work without a reached room page');
  return execute(options);
 };
 const out=await f.run(undefined,req);
 assert.equal(out.result.status,'ready');assert.equal(out.result.rates!.reason,'link-not-found');assert.deepEqual(out.result.roomPoints,{status:'unverified',reason:'rates-not-reached'});
 assert.ok(marriottPublicPricesMatch(out.result,req));
 // Unready cash keeps the cash-not-ready reason for both parts.
 const unready=fixture();unready.hooks.collect=async()=>failurePage('pricing-unavailable');const failed=await unready.run(undefined,req);
 assert.deepEqual(failed.result.roomPoints,{status:'unverified',reason:'cash-not-ready'});assert.ok(marriottPublicPricesMatch(failed.result,req));
});
