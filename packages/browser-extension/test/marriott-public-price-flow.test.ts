import test from 'node:test';
import assert from 'node:assert/strict';
import {performMarriottPublicPriceSearch} from '../src/hotel/marriott-public-price-flow.js';
import {marriottPublicPricePage} from '../src/hotel/marriott-public-price-page.js';
import {marriottDestinationPage} from '../src/hotel/marriott-destination-page.js';
import {marriottManagedValues,type MarriottPublicQuery} from '../src/hotel/marriott-public-query.js';
import {settleMarriottResult} from '../src/hotel/marriott-result-settling.js';
import {HotelFlowError,hotelEntryDocument,type HotelBrowserApi,type HotelTab,type HotelActivationPin} from '../src/hotel/tabs.js';
import {emptyMarriottPublicPrices,validMarriottPublicPriceDiagnostic,validMarriottPublicPriceRequest,validMarriottPublicPricePage,validMarriottPublicSelection,marriottPublicPricesMatch,type MarriottPublicPriceRequest,type MarriottPublicPricePage} from '../src/hotel/marriott-public-price-protocol.js';
const label='MiamiFL, USA',q:MarriottPublicQuery={destination:'Miami, FL, USA',checkIn:'2026-11-23',checkOut:'2026-11-26',adults:2},request:MarriottPublicPriceRequest={source:'marriott',profile:'synthetic',action:'search-public-prices-v1',query:q,scanLimit:40};
const old={...q,checkIn:'2026-09-16',checkOut:'2026-09-17',adults:1},oldHref='https://www.marriott.com/search/findHotels.mi?'+new URLSearchParams({...marriottManagedValues(old),'destinationAddress.destination':'Miami, FL, USA'}).toString()+'&placeId=opaque%2b%2F%3d&unknown=a+b%20c';
const page=():MarriottPublicPricePage=>({status:'ready',properties:[{name:'JW Marriott Miami',amount:401,reference:'https://www.marriott.com/search/availabilityCalendar.mi'}],failures:[],candidateCount:2,propertyCount:1,truncated:false,observedAt:Date.now()});
function fixture(){
 const tabs=new Map<number,HotelTab>([[1,{id:1,url:'https://unrelated.example/'}]]),updates:{url?:string;active?:true}[]=[],injections:any[]=[],listeners=new Set<any>();
 const hooks={allowed:true,doc:'original',pin:():'ready'|'loading'=>'ready',select:async():Promise<any>=>({outcome:'selection-verified',diagnostic:null,selectionReason:null,selectionEvidence:null,optionLabel:label,choices:[label]}),submit:async():Promise<any>=>{hooks.doc='default-result';tabs.get(2)!.url=oldHref;return {outcome:'submission-acknowledged',diagnostic:null,selectionReason:null,selectionEvidence:null};},collect:async():Promise<any>=>page(),update:(options:{url?:string})=>{if(options.url?.startsWith('https://www.marriott.com/search'))hooks.doc='dated-result';},remove:async(id:number)=>{tabs.delete(id);}};
 const api:HotelBrowserApi={permissions:{contains:async()=>hooks.allowed},windows:{getAll:async()=>[{id:2,type:'normal'}],update:async()=>{throw Error('No focus');}},tabs:{onCreated:{addListener:fn=>listeners.add(fn),removeListener:fn=>listeners.delete(fn)},create:async options=>{assert.equal(options.active,false);const tab={id:2,...options};tabs.set(2,tab);return tab;},update:async(id,options)=>{assert.equal(options.active,undefined);updates.push(options);Object.assign(tabs.get(id)!,options);hooks.update(options);return {...tabs.get(id)!};},get:async id=>({...tabs.get(id)!}),query:async()=>[...tabs.values()],remove:id=>hooks.remove(id)},scripting:{executeScript:async options=>{
  injections.push(options);assert.equal(options.world,'ISOLATED');
  if(options.func===hotelEntryDocument){const state=hooks.pin();return [{documentId:hooks.doc,result:state as any}];}
  if(options.func===marriottPublicPricePage){assert.deepEqual(options.target.documentIds,['dated-result']);return [{documentId:hooks.doc,result:await hooks.collect()}];}
  assert.equal(options.func,marriottDestinationPage);assert.deepEqual(options.target.documentIds,['original']);const mode=options.args[3];const value=await (mode==='public-select'?hooks.select():hooks.submit());return value===undefined?[]:[{documentId:'original',result:value}];
 }},runtime:{id:'synthetic',getURL:name=>'chrome-extension://synthetic/'+name,onMessage:{addListener(){},removeListener(){}}}};
 return {tabs,hooks,updates,injections,listeners,run:(signal=new AbortController().signal)=>performMarriottPublicPriceSearch(request,api,signal),actions:()=>injections.filter(call=>call.func===marriottDestinationPage).map(call=>call.args[3]),collects:()=>injections.filter(call=>call.func===marriottPublicPricePage).length};
}
test('complete owned price flow submits once, updates actual accepted URL once, collects one pinned dated page and cleans only owned tabs',async()=>{
 const f=fixture(),out=await f.run();assert.equal(out.cleanupComplete,true);assert.equal(out.result.status,'ready');assert.ok(marriottPublicPricesMatch(out.result,request));assert.deepEqual(f.actions(),['public-select','submit']);assert.equal(f.updates.length,2);assert.equal(f.updates[0]!.url,'https://www.marriott.com/');const actual=new URL(f.updates[1]!.url!);assert.equal(actual.searchParams.get('fromDate'),'11/23/2026');assert.equal(actual.searchParams.get('fromToDate_submit'),'11/26/2026');assert.equal(actual.searchParams.get('numAdultsPerRoom'),'2');assert.ok(f.updates[1]!.url!.endsWith('&placeId=opaque%2b%2F%3d&unknown=a+b%20c'));assert.equal(f.collects(),1);assert.deepEqual([...f.tabs.keys()],[1]);assert.equal(f.listeners.size,0);assert.doesNotMatch(JSON.stringify(out.result),/placeId|opaque|unknown|cookie|proof|total/);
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
  if(kind==='wrong-header')f.hooks.collect=async()=>({...page(),status:'query-unverified',properties:[],propertyCount:0});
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
 for(const status of ['query-unverified','pricing-unavailable'] as const){const f=fixture();f.hooks.collect=async()=>({...page(),status,properties:[],propertyCount:0});const out=await f.run();assert.equal(out.result.status,status);assert.equal(out.result.diagnostic!.stage,'price-read');assert.ok(marriottPublicPricesMatch(out.result,request));}
 const cleanup=fixture();cleanup.hooks.remove=async()=>{throw Error('No cleanup');};const out=await cleanup.run();assert.equal(out.result.status,'cleanup-failed');assert.equal(out.result.diagnostic!.stage,'cleanup');assert.equal(out.result.page,null);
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
 const base=emptyMarriottPublicPrices(request,'timeout'),valid={stage:'select-execution',elapsedMs:300,stageElapsedMs:200};assert.ok(marriottPublicPricesMatch({...base,diagnostic:valid},request));assert.ok(marriottPublicPricesMatch(base,request));const {diagnostic,...old}=base;assert.equal(marriottPublicPricesMatch(old,request),false);
 for(const patch of [{stage:'arbitrary'},{phase:'selection'},{elapsedMs:-1},{elapsedMs:120001},{elapsedMs:1.5},{elapsedMs:NaN},{stageElapsedMs:301},{stageElapsedMs:-1},{stageElapsedMs:Infinity},{tabId:7}])assert.equal(marriottPublicPricesMatch({...base,diagnostic:{...valid,...patch}},request),false);
 assert.equal(marriottPublicPricesMatch({...emptyMarriottPublicPrices(request,'ready'),resolvedDestination:label,page:page(),diagnostic:valid},request),false);assert.equal(emptyMarriottPublicPrices(request,'site-changed').diagnostic,null);
});
