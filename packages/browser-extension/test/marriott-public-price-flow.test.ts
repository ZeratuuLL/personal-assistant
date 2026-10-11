import test from 'node:test';
import assert from 'node:assert/strict';

import {marriottManagedValues,type MarriottPublicQuery} from '../src/hotel/providers/marriott/query.js';

import {assertMarriottRecapturedProperty,settleMarriottDirectResult,settleMarriottResult} from '../src/hotel/providers/marriott/search.js';

import { HotelFlowError, type HotelActivationPin } from '../src/hotel/runtime.js';
import {emptyMarriottPublicPrices,marriottPublicPriceVersion,marriottPriceReadPhases,marriottPricePinReasons,marriottInjectionObservations,marriottPublicStaticShell,marriottPublicStaticShellCandidate,validMarriottPricePageRead,validMarriottPriceInitialRead,validMarriottPriceReadDiagnostic,validMarriottPublicPriceDiagnostic,validMarriottPublicPriceRequest,validMarriottPublicPricePage,validMarriottPublicSelection,marriottPublicPricesMatch,type MarriottPublicPriceRequest,type MarriottPublicPricePage,type MarriottDirectSettlingDiagnostic,type MarriottPriceReadDiagnostic,type MarriottPricePageRead} from '../src/hotel/providers/marriott/protocol.js';
const label='MiamiFL, USA',q:MarriottPublicQuery={destination:'Miami, FL, USA',checkIn:'2026-11-23',checkOut:'2026-11-26',adults:2},request:MarriottPublicPriceRequest={source:'marriott',profile:'synthetic',action:'search-public-prices-v1',query:q,maxDistanceKm:48.28032,name:null,brand:null};
const old={...q,checkIn:'2026-09-16',checkOut:'2026-09-17',adults:1},oldHref='https://www.marriott.com/search/findHotels.mi?'+new URLSearchParams({...marriottManagedValues(old),'destinationAddress.destination':'Miami, FL, USA'}).toString()+'&placeId=opaque%2b%2F%3d&unknown=a+b%20c';
const page=():MarriottPublicPricePage=>({status:'ready',destinationProof:'verified',ratesParsed:true,readiness:{destination:'visible',destinationHint:null,rateHint:null,wait:'not-needed',waitMs:0,passes:1},properties:[{name:'JW Marriott Miami',amount:401,reference:'https://www.marriott.com/search/availabilityCalendar.mi',propertyCode:'MIAMJ',distanceKm:1.609344,sourcePage:1}],failures:[],candidateCount:2,propertyCount:1,pagination:{from:1,to:1,total:1,page:1,terminal:true,firstDistanceKm:1.609344,lastDistanceKm:1.609344},coverage:{catalogHotels:1,matchingHotels:1,withinDistanceHotels:1,distanceUnknownHotels:0,selectedHotels:1,attemptedHotels:0,publicPricedHotels:1,noVerifiedPriceHotels:0,failedHotels:0,unattemptedHotels:1,stopReason:'completed',maxDistanceKm:48.28032,basis:'provider-straight-line-from-resolved-destination',extent:'provider-pagination'},observedAt:Date.now()});
const pageRead=(value=page()):MarriottPricePageRead=>({status:value.status,ratesParsed:value.ratesParsed,candidateCount:value.candidateCount,propertyCount:value.propertyCount,readiness:{...value.readiness}});
const phaseOnly=(phase:MarriottPriceReadDiagnostic['phase']):MarriottPriceReadDiagnostic=>({phase,reason:null,pageRead:phase==='post-pin'?pageRead():null,urlChange:null,initialRead:null,executionPart:phase==='execution'||phase==='page-invalid'?'initial-snapshot':null});
const failurePage=(status:'query-unverified'|'pricing-unavailable'='query-unverified'):MarriottPublicPricePage=>({...page(),status,destinationProof:status==='query-unverified'?'missing':'verified',ratesParsed:status==='pricing-unavailable',readiness:{...page().readiness,destination:status==='query-unverified'?'absent':'visible'},properties:[],candidateCount:0,propertyCount:0,pagination:{from:0,to:0,total:0,page:0,terminal:true,firstDistanceKm:null,lastDistanceKm:null},coverage:{...page().coverage,catalogHotels:0,matchingHotels:0,withinDistanceHotels:0,distanceUnknownHotels:0,selectedHotels:0,attemptedHotels:0,publicPricedHotels:0,noVerifiedPriceHotels:0,failedHotels:0,unattemptedHotels:0}});
test('rate enrichment fails closed when its recaptured property is missing or changed',()=>{
 const expected=page().properties[0]!;
 assert.doesNotThrow(()=>assertMarriottRecapturedProperty(expected,{...expected}));
 for(const observed of [undefined,{...expected,sourcePage:2},{...expected,name:'Changed name'},{...expected,amount:402}])
  assert.throws(()=>assertMarriottRecapturedProperty(expected,observed),e=>e instanceof HotelFlowError&&e.reason==='site-changed');
});
test('an attempted Marriott detail omitted by the aggregate budget remains an attempted failure',()=>{
 const req={...request,rates:true as const,roomPoints:true as const},p=page();
 p.coverage={...p.coverage,attemptedHotels:1,noVerifiedPriceHotels:0,failedHotels:1,unattemptedHotels:0,stopReason:'completed'};
 const result={...emptyMarriottPublicPrices(req,'ready'),resolvedDestination:label,page:p,details:[{propertyCode:'MIAMJ',rates:{status:'unverified' as const,reason:'result-budget' as const,landing:null},roomPoints:{status:'unverified' as const,reason:'result-budget' as const}}]};
 assert.equal(marriottPublicPricesMatch(result,req),true);
 const reverted=structuredClone(result);reverted.details[0]!.rates.reason='cash-not-ready' as any;reverted.details[0]!.roomPoints.reason='cash-not-ready' as any;
 assert.equal(marriottPublicPricesMatch(reverted,req),false);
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
test('finite price protocol rejects arbitrary capabilities, forged page evidence and mismatched provenance',()=>{
 assert.ok(validMarriottPublicPriceRequest(request));for(const [key,value] of Object.entries({tabId:1,url:'https://www.marriott.com',script:'return document',selector:'#rate',expected:{}}))assert.equal(validMarriottPublicPriceRequest({...request,[key]:value}),false);
 for(const patch of [{adults:5},{checkIn:'2026-02-30'},{destination:'person@example.com'}])assert.equal(validMarriottPublicPriceRequest({...request,query:{...q,...patch}}),false);
 const p=page();assert.ok(validMarriottPublicPricePage(p));for(const patch of [{properties:[{...p.properties[0],reference:'https://foreign.example'}]},{properties:[{...p.properties[0],name:'account person'}]},{propertyCount:0},{status:'pricing-unavailable'},{accountContext:'verified'},{observedAt:0}])assert.equal(validMarriottPublicPricePage({...p,...patch}),false);
 const result={...emptyMarriottPublicPrices(request,'ready'),resolvedDestination:label,page:p,details:[{propertyCode:'MIAMJ'}]};assert.ok(marriottPublicPricesMatch(result,request));for(const patch of [{profile:'other'},{query:{...q,adults:1}},{accountContext:'verified'},{status:'site-changed'},{choices:[label]}])assert.equal(marriottPublicPricesMatch({...result,...patch},request),false);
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
test('r4 diagnostic field is required and strictly finite; invalid replacement has no retained evidence',()=>{
 const base=emptyMarriottPublicPrices(request,'timeout'),valid={stage:'select-execution',selection:null,directSettling:null,priceRead:null};assert.ok(marriottPublicPricesMatch({...base,diagnostic:valid},request));assert.ok(marriottPublicPricesMatch(base,request));const {diagnostic,...old}=base;assert.equal(marriottPublicPricesMatch(old,request),false);
 for(const patch of [{stage:'arbitrary'},{phase:'selection'},{elapsedMs:0},{stageElapsedMs:0},{elapsedMs:-1},{elapsedMs:120001},{elapsedMs:1.5},{elapsedMs:NaN},{stageElapsedMs:301},{stageElapsedMs:-1},{stageElapsedMs:Infinity},{tabId:7}])assert.equal(marriottPublicPricesMatch({...base,diagnostic:{...valid,...patch}},request),false);
 assert.equal(marriottPublicPricesMatch({...emptyMarriottPublicPrices(request,'ready'),resolvedDestination:label,page:page(),diagnostic:valid},request),false);assert.equal(emptyMarriottPublicPrices(request,'site-changed').diagnostic,null);
});

const directRequest:MarriottPublicPriceRequest={...request,action:'search-public-prices-direct-v1'};
test('a hung direct read expires at eight seconds and late callbacks cannot overwrite its timeout reason',async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:1000});let observation:MarriottDirectSettlingDiagnostic|undefined,late:((state:'document-loading')=>void)|undefined,reads=0;
 const started=Date.now(),pending=settleMarriottDirectResult({marriottDestinationDocument:async(_id,_expected,{observe}={})=>{reads++;late=observe;return new Promise(()=>{});}},2,q,started+60000,new AbortController().signal,value=>{observation=value;});
 let rejected=false;void pending.catch(()=>{rejected=true;});t.mock.timers.tick(7999);await new Promise(resolve=>setImmediate(resolve));assert.equal(rejected,false);
 t.mock.timers.tick(1);await assert.rejects(pending,e=>e instanceof HotelFlowError&&e.reason==='timeout');assert.equal(Date.now()-started,8000);
 assert.deepEqual(observation,{lastState:'read-timeout'});late?.('document-loading');assert.equal(observation?.lastState,'read-timeout');assert.equal(reads,1);
});

test('direct settling preserves read/pause deadlines and honors a shorter global remainder',async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:1000});let observation:MarriottDirectSettlingDiagnostic|undefined,reads=0;
 const start=Date.now(),pending=settleMarriottDirectResult({marriottDestinationDocument:async(_id,_expected,{observe}={})=>{reads++;await new Promise(resolve=>setTimeout(resolve,40));observe?.('document-loading');return null;}},2,q,start+500,new AbortController().signal,value=>{observation=value;});void pending.catch(()=>{});
 for(const ms of [40,250,40,170]){t.mock.timers.tick(ms);await new Promise(resolve=>setImmediate(resolve));}
 await assert.rejects(pending,e=>e instanceof HotelFlowError&&e.reason==='timeout');assert.equal(Date.now()-start,500);assert.equal(reads,2);assert.deepEqual(observation,{lastState:'document-loading'});
});

test('direct settling pause deadline retains its previous observation without claiming a read timeout',async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:1000});let observation:MarriottDirectSettlingDiagnostic|undefined,reads=0,shortTimers=0;
 const schedule=globalThis.setTimeout;t.mock.method(globalThis,'setTimeout',((callback:any,ms?:number,...args:any[])=>schedule(ms===50&&++shortTimers===1?()=>{}:callback,ms,...args)) as typeof setTimeout);
 const start=Date.now(),pending=settleMarriottDirectResult({marriottDestinationDocument:async(_id,_expected,{observe}={})=>{reads++;await Promise.resolve();t.mock.timers.tick(7950);observe?.('document-loading');return null;}},2,q,start+60000,new AbortController().signal,value=>{observation=value;});void pending.catch(()=>{});
 await new Promise(resolve=>setImmediate(resolve));t.mock.timers.tick(49);await new Promise(resolve=>setImmediate(resolve));
 t.mock.timers.tick(1);await assert.rejects(pending,e=>e instanceof HotelFlowError&&e.reason==='timeout');assert.equal(Date.now()-start,8000);assert.equal(reads,1);assert.deepEqual(observation,{lastState:'document-loading'});
});

test('direct settling rejects a late wakeup without assigning a read-timeout cause or adding another read',async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:1000});let observation:MarriottDirectSettlingDiagnostic|undefined,reads=0;
 const pending=settleMarriottDirectResult({marriottDestinationDocument:async(_id,_expected,{observe}={})=>{reads++;observe?.('pending-navigation');return null;}},2,q,Date.now()+60000,new AbortController().signal,value=>{observation=value;});void pending.catch(()=>{});
 await new Promise(resolve=>setImmediate(resolve));t.mock.timers.tick(17112);await assert.rejects(pending,e=>e instanceof HotelFlowError&&e.reason==='timeout');assert.equal(reads,1);assert.deepEqual(observation,{lastState:'pending-navigation'});
});

test('direct settling closed diagnostics reject wrong stages, retired telemetry and native direct evidence',()=>{
 const directSettling={lastState:'awaiting-stability'},diagnostic={stage:'direct-settle',selection:null,directSettling,priceRead:null},result={...emptyMarriottPublicPrices(directRequest,'timeout'),diagnostic};
 assert.ok(validMarriottPublicPriceDiagnostic(diagnostic));assert.ok(marriottPublicPricesMatch(result,directRequest));assert.equal(marriottPublicPricesMatch({...result,kind:'marriott-public-prices-v1'},request),false);
 const {directSettling:omitted,...stale}=diagnostic;assert.equal(validMarriottPublicPriceDiagnostic(stale),false);
 for(const patch of [{stage:'price-read'},{stage:'initialize'},{selection:null,directSettling:null,priceRead:null},{selection:null,directSettling:[]},{selection:null,directSettling:{...directSettling,href:'private'}}])assert.equal(validMarriottPublicPriceDiagnostic({...diagnostic,...patch}),false);
 for(const patch of [{iterations:1},{maxReadMs:0},{maxPauseMs:0},{lastState:'ready'},{lastState:'https://www.marriott.com'},{iterations:-1},{iterations:65},{iterations:1.5},{iterations:Infinity},{iterations:NaN},{iterations:0},{maxReadMs:-1},{maxReadMs:8001},{maxReadMs:NaN},{maxReadMs:1.5},{maxPauseMs:-1},{maxPauseMs:8001},{maxPauseMs:Infinity}])assert.equal(validMarriottPublicPriceDiagnostic({...diagnostic,selection:null,directSettling:{...directSettling,...patch}}),false);
 for(const state of [null,'pending-navigation','document-loading','awaiting-stability','read-timeout','tab-unavailable'])assert.ok(validMarriottPublicPriceDiagnostic({...diagnostic,selection:null,directSettling:{...directSettling,lastState:state}}));
 assert.ok(validMarriottPublicPriceDiagnostic({...diagnostic,selection:null,directSettling:{lastState:null}}));
 assert.equal(validMarriottPublicPriceDiagnostic({...diagnostic,selection:null,directSettling:{...directSettling,maxPauseMs:120000}}),false);
 const native={...emptyMarriottPublicPrices(request,'timeout'),diagnostic:{stage:'default-settle',selection:null,directSettling:null,priceRead:null}};assert.ok(marriottPublicPricesMatch(native,request));assert.equal(marriottPublicPricesMatch({...native,diagnostic:{...native.diagnostic,directSettling}},request),false);
});

test('direct-r3 confirms a ready pair immediately with no polling pause',async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:1000});
 const href='https://www.marriott.com/search/findHotels.mi?'+new URLSearchParams({'destinationAddress.destination':q.destination,...marriottManagedValues(q)}),pin={href,documentId:'ready'};
 const schedule=globalThis.setTimeout,pollDelays:number[]=[];t.mock.method(globalThis,'setTimeout',((callback:any,ms?:number,...args:any[])=>{if(ms===250)pollDelays.push(ms);return schedule(callback,ms,...args);}) as typeof setTimeout);
 let reads=0,observation:MarriottDirectSettlingDiagnostic|undefined;
 const start=Date.now(),out=await settleMarriottDirectResult({marriottDestinationDocument:async()=>{reads++;return pin;}},2,q,start+60000,new AbortController().signal,value=>{observation=value;});
 assert.deepEqual(out,pin);assert.equal(reads,2);assert.equal(Date.now(),start);assert.deepEqual(pollDelays,[]);assert.deepEqual(observation,{lastState:'awaiting-stability'});
});

test('direct-r3 changed pairs pause and discard both candidates before the next pair',async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:1000});
 const href='https://www.marriott.com/search/findHotels.mi?'+new URLSearchParams({'destinationAddress.destination':q.destination,...marriottManagedValues(q)}),a={href,documentId:'a'},b={href,documentId:'b'};
 let reads=0,done=false,observation:MarriottDirectSettlingDiagnostic|undefined;
 const start=Date.now(),pending=settleMarriottDirectResult({marriottDestinationDocument:async()=>[a,b,b,b][reads++]!},2,q,start+60000,new AbortController().signal,value=>{observation=value;});void pending.then(()=>{done=true;});
 await new Promise(resolve=>setImmediate(resolve));assert.equal(reads,2);assert.equal(done,false);
 t.mock.timers.tick(249);await new Promise(resolve=>setImmediate(resolve));assert.equal(reads,2);assert.equal(done,false);
 t.mock.timers.tick(1);assert.deepEqual(await pending,b);assert.equal(reads,4);assert.equal(Date.now()-start,250);assert.deepEqual(observation,{lastState:'awaiting-stability'});
});

test('direct-r3 missing first or confirmation samples pause, and never bridge a missing sample',async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:1000});
 const href='https://www.marriott.com/search/findHotels.mi?'+new URLSearchParams({'destinationAddress.destination':q.destination,...marriottManagedValues(q)}),pin={href,documentId:'ready'};
 let reads=0,observation:MarriottDirectSettlingDiagnostic|undefined;
 const start=Date.now(),pending=settleMarriottDirectResult({marriottDestinationDocument:async(_id,_expected,{observe}={})=>{const value=[null,pin,null,pin,pin][reads++];if(!value)observe?.('document-loading');return value!;}},2,q,start+60000,new AbortController().signal,value=>{observation=value;});
 await new Promise(resolve=>setImmediate(resolve));assert.equal(reads,1);assert.equal(observation?.lastState,'document-loading');
 t.mock.timers.tick(250);await new Promise(resolve=>setImmediate(resolve));assert.equal(reads,3);assert.equal(observation?.lastState,'document-loading');
 t.mock.timers.tick(250);assert.deepEqual(await pending,pin);assert.equal(reads,5);assert.equal(Date.now()-start,500);assert.deepEqual(observation,{lastState:'awaiting-stability'});
});

test('direct-r3 validates each confirmation and rejects invalid query or origin before a pause',async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:1000});
 const href='https://www.marriott.com/search/findHotels.mi?'+new URLSearchParams({'destinationAddress.destination':q.destination,...marriottManagedValues(q)}),pin={href,documentId:'ready'};
 for(const invalid of ['https://foreign.example/search/findHotels.mi','https://www.marriott.com/account',href.replace('numAdultsPerRoom=2','numAdultsPerRoom=1'),'not a URL']){
  for(const position of [1,2]){
   let reads=0,observation:MarriottDirectSettlingDiagnostic|undefined;
   await assert.rejects(settleMarriottDirectResult({marriottDestinationDocument:async()=>++reads===position?{...pin,href:invalid}:pin},2,q,Date.now()+60000,new AbortController().signal,value=>{observation=value;}),e=>e instanceof HotelFlowError&&e.reason==='site-changed');
   assert.equal(reads,position);
  }
 }
});

test('direct-r3 confirmation read uses the remaining deadline and ignores its late observation',async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:1000});
 const href='https://www.marriott.com/search/findHotels.mi?'+new URLSearchParams({'destinationAddress.destination':q.destination,...marriottManagedValues(q)}),pin={href,documentId:'ready'};
 let reads=0,observation:MarriottDirectSettlingDiagnostic|undefined,late:((state:'document-loading')=>void)|undefined;
 const start=Date.now(),pending=settleMarriottDirectResult({marriottDestinationDocument:async(_id,_expected,{observe}={})=>{if(++reads===1){await new Promise(resolve=>setTimeout(resolve,40));return pin;}late=observe;return new Promise(()=>{});}},2,q,start+60000,new AbortController().signal,value=>{observation=value;});void pending.catch(()=>{});
 t.mock.timers.tick(40);await new Promise(resolve=>setImmediate(resolve));assert.equal(reads,2);
 t.mock.timers.tick(7959);await new Promise(resolve=>setImmediate(resolve));assert.equal(observation?.lastState,'awaiting-stability');
 t.mock.timers.tick(1);await assert.rejects(pending,e=>e instanceof HotelFlowError&&e.reason==='timeout');assert.equal(Date.now()-start,8000);assert.deepEqual(observation,{lastState:'read-timeout'});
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
test('direct-r6 phase is required nullable closed finite evidence coupled to a thrown price-read with no returned page',()=>{
	assert.equal(marriottPublicPriceVersion,37);
 const diagnostic={stage:'price-read',selection:null,directSettling:null,priceRead:null},base={...emptyMarriottPublicPrices(directRequest,'site-changed'),diagnostic};
 assert.ok(marriottPublicPricesMatch(base,directRequest));const {priceRead:omitted,...stale}=diagnostic;assert.equal(validMarriottPublicPriceDiagnostic(stale),false);
 for(const priceRead of [undefined,{},[],{phase:null},{phase:'complete'},{phase:'https://www.marriott.com/'},{phase:'execution',reason:'PRIVATE'},'execution',true])assert.equal(validMarriottPublicPriceDiagnostic({...diagnostic,priceRead}),false);
 for(const phase of marriottPriceReadPhases){
  const observed={...diagnostic,priceRead:phaseOnly(phase)};assert.ok(validMarriottPublicPriceDiagnostic(observed));assert.ok(marriottPublicPricesMatch({...base,diagnostic:observed},directRequest));assert.ok(marriottPublicPricesMatch({...base,kind:'marriott-public-prices-v1',diagnostic:observed},request));
  for(const stage of ['initialize','select-execution','result-validation','cleanup'])assert.equal(validMarriottPublicPriceDiagnostic({...observed,stage}),false);
  assert.equal(validMarriottPublicPriceDiagnostic({...observed,stage:'direct-settle',selection:null,directSettling:{lastState:null}}),false);
  for(const status of ['query-unverified','pricing-unavailable'] as const){const returned:Record<string,unknown>={...base,status,page:failurePage(status),diagnostic:observed};assert.equal(marriottPublicPricesMatch(returned,directRequest),false);assert.equal(marriottPublicPricesMatch({...returned,diagnostic},directRequest),true);assert.equal(marriottPublicPricesMatch({...returned,failureContext:{status:'pin-changed',page:null}},directRequest),false);}
  assert.equal(marriottPublicPricesMatch({...base,status:'ready',page:page(),diagnostic:observed},directRequest),false);
  assert.equal(marriottPublicPricesMatch({...base,diagnostic:observed,failureContext:{status:'pin-changed',page:null}},directRequest),false);
 }
});
test('direct-r8 closed nested diagnostics reject contradictory reasons, projections and URL summaries',()=>{
 const diagnostic={stage:'price-read',selection:null,directSettling:null,priceRead:{...phaseOnly('post-pin'),reason:'document-changed',pageRead:pageRead()}},base={...emptyMarriottPublicPrices(directRequest,'site-changed'),diagnostic};assert.ok(marriottPublicPricesMatch(base,directRequest));
 const check=(priceRead:unknown)=>validMarriottPublicPriceDiagnostic({...diagnostic,priceRead});
 for(const field of ['reason','pageRead','urlChange']){const missing={...diagnostic.priceRead};delete (missing as any)[field];assert.equal(check(missing),false);}
 for(const patch of [{reason:'input-missing'},{reason:'script-failed',phase:'execution'},{reason:'document-changed',phase:'page-invalid'},{phase:'pre-pin'},{pageRead:[]},{urlChange:{}},{urlChange:{kind:'equivalent',changedManagedKeys:[],addedKeyCount:0,removedKeyCount:0}},{private:'SECRET'}])assert.equal(check({...diagnostic.priceRead,...patch}),false);
 for(const phase of ['pre-pin','post-pin'] as const)for(const reason of marriottPricePinReasons){const urlChange=reason==='url-changed'?{kind:'unavailable',changedManagedKeys:[],addedKeyCount:null,removedKeyCount:null}:null;assert.ok(check({...phaseOnly(phase),reason,urlChange}));}
 assert.equal(check({...phaseOnly('pre-pin'),reason:'url-changed'}),false);
 assert.equal(marriottPublicPricesMatch({...base,status:'ready',page:page()},directRequest),false);assert.equal(marriottPublicPricesMatch({...base,status:'query-unverified',page:failurePage()},directRequest),false);
 const projection=pageRead();assert.ok(validMarriottPricePageRead(projection));
 for(const patch of [{readiness:{...projection.readiness,hintSamples:0}},{readiness:{...projection.readiness,pauseOvershootClass:'none'}},{status:'arbitrary'},{ratesParsed:false},{candidateCount:-1},{candidateCount:NaN},{candidateCount:1.5},{propertyCount:0},{propertyCount:3},{propertyCount:Infinity},{properties:[]},{destinationProof:'verified'},{readiness:{...projection.readiness,raw:'PRIVATE'}},{readiness:{...projection.readiness,destinationHint:true}},{readiness:{...projection.readiness,passes:2}},{readiness:{...projection.readiness,waitMs:1}},{readiness:{...projection.readiness,waitMs:120001}},{readiness:{...projection.readiness,hintSamples:-1}},{readiness:{...projection.readiness,hintSamples:31}},{readiness:{...projection.readiness,hintSamples:1.5}},{readiness:{...projection.readiness,hintSamples:1}},{readiness:{...projection.readiness,pauseOvershootClass:'lt1s'}},{readiness:{...projection.readiness,pauseOvershootClass:'private-value'}},{readiness:{...projection.readiness,wait:'hints-ready'}},{readiness:{...projection.readiness,wait:'context-changed'}},{readiness:{...projection.readiness,wait:'budget-exhausted',passes:2}}])assert.equal(validMarriottPricePageRead({...projection,...patch}),false);
 const unparsed=pageRead(failurePage());assert.ok(validMarriottPricePageRead(unparsed));for(const patch of [{candidateCount:1},{propertyCount:1},{status:'ready'},{ratesParsed:true}])assert.equal(validMarriottPricePageRead({...unparsed,...patch}),false);
 const waiting={...projection,readiness:{...projection.readiness,destinationHint:true,rateHint:true,wait:'hints-ready',waitMs:5000,passes:2,window:'ordinary' as const}};assert.ok(validMarriottPricePageRead(waiting));assert.ok(validMarriottPricePageRead({...unparsed,status:'site-changed',readiness:{...unparsed.readiness,wait:'context-changed'}}));
});
const flush=()=>new Promise<void>(resolve=>setImmediate(resolve));
async function tick(t:any,ms:number){t.mock.timers.tick(ms);await flush();}
test('controller-r7 historical diagnostics are closed, eligible-only and phase-coupled',()=>{
 const initialRead={...pageRead(failurePage()),destinationProof:'missing' as const};assert.ok(validMarriottPriceInitialRead(initialRead));
 for(const initial of [{...pageRead(page()),destinationProof:'verified'},{...initialRead,destinationProof:'unsafe'},{...initialRead,readiness:{...initialRead.readiness,destination:'hidden'}},{...initialRead,properties:[]},{...initialRead,readiness:{...initialRead.readiness,wait:'budget-exhausted'}},{...pageRead(failurePage('pricing-unavailable')),destinationProof:'verified',candidateCount:1}])assert.equal(validMarriottPriceInitialRead(initial),false);
 const base={...phaseOnly('execution'),executionPart:'hints',initialRead};assert.ok(validMarriottPriceReadDiagnostic(base));
 for(const patch of [{initialRead:null},{executionPart:null},{executionPart:'initial-snapshot'},{executionPart:'raw'},{phase:'pre-pin'},{pageRead:pageRead()},{initialRead:{...initialRead,raw:'PRIVATE'}}])assert.equal(validMarriottPriceReadDiagnostic({...base,...patch}),false);
 for(const field of ['initialRead','executionPart']){const missing:Record<string,unknown>={...base};delete missing[field];assert.equal(validMarriottPriceReadDiagnostic(missing),false);}
 assert.ok(validMarriottPriceReadDiagnostic({...base,phase:'page-invalid'}));assert.ok(validMarriottPriceReadDiagnostic({...base,phase:'post-pin',executionPart:null,pageRead:pageRead()}));assert.equal(validMarriottPriceReadDiagnostic({...phaseOnly('post-pin'),pageRead:null}),false);
});
// Room points (v26): the reached room page, its proven cash room, then the site's points mode.
type RoomPointsState={checked:boolean;form:boolean};
// The site: Edit opens the header search form, the box checks, Update Search loads a new room page.
const sitePoints=(mode:string,_args:unknown[],state:RoomPointsState)=>mode==='inspect'?{outcome:'ready',points:state.checked,form:state.form}:mode==='open-search'?(state.form=true,{outcome:'issued'}):mode==='select-points'?(state.checked=true,{outcome:'issued'}):mode==='submit-points'?{outcome:'issued'}:{outcome:'rows',change:'changed',room:'Guest room, 2 Double',match:'cash-room',open:'already-open',rows:['Guest room, 2 Double','Hide Rates','Reward row'],omitted:0};

test('production price contract rejects retired snapshots and card-points requests',()=>{
 assert.equal(validMarriottPublicPriceRequest({...directRequest,points:true}),false);
 const result=emptyMarriottPublicPrices(directRequest,'site-changed');
 assert.equal(marriottPublicPricesMatch({...result,failureContext:null},directRequest),false);
 const ratesRequest={...directRequest,rates:true as const};
 const ratesResult=emptyMarriottPublicPrices(ratesRequest,'site-changed');
 assert.equal(marriottPublicPricesMatch({...ratesResult,rates:{context:null}},ratesRequest),false);
});
