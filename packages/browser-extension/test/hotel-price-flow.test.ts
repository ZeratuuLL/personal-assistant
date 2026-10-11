import test from 'node:test';
import assert from 'node:assert/strict';
import {performHiltonPriceSearch,hiltonPriceURLMatches} from '../src/hotel/providers/hilton/search.js';
import {hotelAccountProof} from '../src/hotel/proof.js';
import {nativeRequestBound,validHiltonPriceRequest,priceResultMatchesRequest,type HiltonPriceRequest} from '../src/hotel/providers/hilton/protocol.js';
const member='1234567890',expected=await hotelAccountProof('a'.repeat(64),member);
const request:HiltonPriceRequest={source:'hilton',profile:'example',action:'search-prices-v2',expected,query:{destination:'Miami, FL, United States',checkIn:'2026-11-23',checkOut:'2026-11-26',occupancy:[{adults:1,childAges:[]}],currency:'USD',payments:['cash']},maxDistanceKm:48.28032,name:null,brand:null};
function native(code='MIABVHX'){
 return {status:'partial',phase:'completed',requestCount:3,cacheOrigin:'existing',quotes:[{payment:'cash',strategy:'cash-refundable',ctyhocn:code,checkIn:request.query.checkIn,checkOut:request.query.checkOut,occupancy:request.query.occupancy,scope:'all_rooms_stay',rooms:[{roomTypeCode:'K1',roomTypeName:'King room',ratePlanCode:'FLEX',ratePlanName:'Flexible',adults:1,childAges:[]}],cash:{currency:'USD',totalMinor:45678,totalMajor:456.78,currencyExponent:2,taxes:56.78,serviceCharges:0,mandatoryFees:'unverified',serviceChargeDetails:[]},points:0,cancellation:{refundable:true,descriptions:['Cancel before the stated deadline.']}}],coverage:[{strategy:'cash-refundable',status:'quoted'},{strategy:'cash-nonrefundable',status:'unverified'}]};
}
// Scripted catalog continuity case, active after the first catalog run: `gets`
// overrides successive owned-tab reads; the targeted re-pin may reject or report
// loading once; `documentAfter` is the document every later pin reports.
interface ContinuityScript {gets?:{url?:string;pendingUrl?:string}[];documentAfter?:string;rejectPin?:boolean;rejectRun?:boolean;loading?:boolean}
function fixture({initial=member,final=member,nativeStatus='partial',wrongCode=false,catalogStatus='ok',catalogProgress=undefined as 'fetch-sent'|'response-received'|undefined,catalogFailure=undefined as 'environment-contract'|'request-failed'|undefined,catalogPendingReads=0,navigated=false,permission=true,canonicalize=false,catalogCount=1,finalState='authenticated',cleanupFails=false,nativeMutate=(_result:any,_index:number)=>{},continuity=undefined as ContinuityScript|undefined}={}){
 let next=2,doc=0,booked=false,priceReads=0,catalogReads=0,triggered=false,pinRejected=false,pinLoading=false;const rows=new Map<number,any>([[1,{id:1,windowId:7,url:'https://example.com/'}]]),navigation:string[]=[],removed:number[]=[],catalogOperations:any[]=[],alarmListeners=new Set<(alarm:{name:string})=>void>(),alarms:string[]=[];
 const api:any={permissions:{contains:async()=>permission},alarms:{create:async(name:string)=>{alarms.push(name);queueMicrotask(()=>{for(const listener of alarmListeners)listener({name});});},clear:async()=>true,onAlarm:{addListener:(listener:any)=>alarmListeners.add(listener),removeListener:(listener:any)=>alarmListeners.delete(listener)}},windows:{create:async()=>{throw Error('search must not create windows');},remove:async()=>{throw Error('search must not remove windows');},getAll:async()=>[{id:7,type:'normal'}],update:async()=>{throw Error('focus forbidden');}},
 tabs:{onCreated:{addListener(){},removeListener(){}},create:async(o:any)=>{assert.equal(o.active,false);const t={id:next++,windowId:7,url:o.url};rows.set(t.id,t);return t;},
 update:async(id:number,o:any)=>{assert.notEqual(id,1);assert.equal(o.active,undefined);navigation.push(o.url);if(o.url.includes('/book/reservation/rooms/'))booked=true;const t={...rows.get(id),url:canonicalize&&o.url.includes('hilton.com/en/')?o.url+(o.url.includes('?')?'&':'?')+'placeId=native':o.url};rows.set(id,t);doc++;return t;},query:async()=>[...rows.values()],get:async(id:number)=>triggered&&id!==1&&continuity?.gets?.length?{...rows.get(id),...continuity.gets.shift()}:rows.get(id),remove:async(id:number)=>{assert.notEqual(id,1);removed.push(id);if(cleanupFails)throw Error('synthetic cleanup failure');rows.delete(id);}},
 scripting:{executeScript:async(o:any)=>{
  const current='doc'+doc;if(o.target.documentIds)assert.deepEqual(o.target.documentIds,[current]);
  if(o.func.name==='hiltonDocument'){
   // After the first catalog run, the scripted continuity case shapes the targeted re-pin once and the untargeted landing pin.
   if(triggered&&continuity&&o.target.documentIds){
    if(continuity.rejectPin&&!pinRejected){pinRejected=true;throw Error('PRIVATE pin rejection https://www.hilton.com/en/private');}
    if(continuity.loading&&!pinLoading){pinLoading=true;return [{documentId:current,result:'loading'}];}
   }
   return [{documentId:triggered&&continuity?.documentAfter||current,result:'ready'}];
  }
  if(o.func.name==='hiltonPage')return [{documentId:current,result:booked&&finalState!=='authenticated'?{state:finalState}:{state:'authenticated',identity:booked?final:initial}}];
  if(o.func.name==='hiltonCatalogPage'){const operation=o.args[1];catalogOperations.push(operation);
   if(continuity&&operation?.action==='run'){const first=!triggered;triggered=true;if(first&&continuity.rejectRun)throw Error('PRIVATE run rejection https://www.hilton.com/en/private');}
   const pending=operation?.action==='run'&&catalogReads++<catalogPendingReads;return [{documentId:current,result:{status:pending?'pending':catalogStatus,resolvedDestination:!pending&&catalogStatus==='ok'?'Miami, Florida, USA':null,bounded:true,truncated:false,hotels:!pending&&catalogStatus==='ok'?Array.from({length:catalogCount},(_,i)=>({code:i?'MIA'+i+'HX':'MIABVHX',name:'Hampton Miami',brand:'Hampton',address:'Miami, FL',open:true,reservationEnabled:true,distanceKm:i+1})):[],...catalogProgress?{progress:catalogProgress}:{},...!pending&&catalogFailure?{failure:catalogFailure}:{}}}];}
  if(o.func.name==='hiltonNativePrices'){
   const result=native(wrongCode?'OTHERHX':o.args[0].ctyhocn);result.status=nativeStatus;
   if(!['partial','complete','timeout'].includes(nativeStatus)){result.quotes=[];result.coverage=[];result.phase='shop-availability';}
   nativeMutate(result,++priceReads);
   if(navigated){const tab=rows.get(o.target.tabId);tab.url='https://example.com/changed';}
   return [{documentId:current,result}];
  }throw Error('Unexpected page function '+o.func.name);
 }},runtime:{id:'fixture',getURL:(p:string)=>'chrome-extension://fixture/'+p,onMessage:{addListener(){},removeListener(){}}}};
 return {api,rows,navigation,removed,catalogOperations,alarms};
}
test('normal price flow keeps one inactive owned tab and binds final quotes',async()=>{
 const f=fixture(),o=await performHiltonPriceSearch(request,f.api,new AbortController().signal);
 assert.equal(o.result.status,'partial');assert.equal(o.cleanupComplete,true);assert.equal(o.result.hotels[0]?.prices.quotes[0]?.cash.totalMinor,45678);
 assert.equal(priceResultMatchesRequest(o.result,request),true);assert.deepEqual(f.removed,[2]);assert.equal(f.rows.size,1);
 assert.equal(f.navigation.length,4);assert.equal(f.navigation.filter(u=>u.includes('/book/')).length,1);
});
test('distance selection prices every observed in-boundary Hilton property without a count ceiling',async()=>{
 const f=fixture({catalogCount:12}),{result,cleanupComplete}=await performHiltonPriceSearch(request,f.api,new AbortController().signal);
 assert.equal(cleanupComplete,true);assert.equal(result.status,'partial');
 assert.equal(result.scan.catalog.hotels,12);assert.equal(result.scan.catalog.matching,12);assert.equal(result.scan.catalog.distanceUnknown,0);assert.equal(result.scan.catalog.withinDistance,12);
 assert.equal(result.hotels.length,12);assert.equal(result.scan.attempts.stopReason,'completed');assert.equal(Object.hasOwn(request,'scanLimit'),false);
 assert.deepEqual(result.hotels.map(h=>h.distanceKm),Array.from({length:12},(_,index)=>index+1));
});
test('initial account mismatch performs no catalog/price requests',async()=>{const f=fixture({initial:'9999999999'}),o=await performHiltonPriceSearch(request,f.api,new AbortController().signal);assert.equal(o.result.status,'identity-mismatch');assert.equal(o.result.hotels.length,0);assert.equal(f.navigation.length,1);assert.deepEqual(f.removed,[2]);});
test('final account mismatch discards every price',async()=>{const f=fixture({final:'9999999999'}),o=await performHiltonPriceSearch(request,f.api,new AbortController().signal);assert.equal(o.result.status,'identity-mismatch');assert.equal(o.result.phase,'final-account');assert.equal(o.result.hotels.length,0);assert.deepEqual(f.removed,[2]);});
for(const status of ['access-denied','rate-limited','challenge','account-changed','query-unverified'])test('native '+status+' stops without a return-home request',async()=>{
 const f=fixture({nativeStatus:status}),o=await performHiltonPriceSearch(request,f.api,new AbortController().signal);assert.equal(o.result.hotels.length,0);assert.equal(f.navigation.length,3);assert.equal(o.cleanupComplete,true);assert.equal(o.result.nativeFailure?.status,status);assert.equal(priceResultMatchesRequest(o.result,request),true);
});
test('wrong property response cannot enter returned quotes',async()=>{const f=fixture({wrongCode:true}),o=await performHiltonPriceSearch(request,f.api,new AbortController().signal);assert.equal(o.result.status,'site-changed');assert.equal(o.result.hotels.length,0);});
test('navigation during native request invalidates it',async()=>{const f=fixture({navigated:true}),o=await performHiltonPriceSearch(request,f.api,new AbortController().signal);assert.equal(o.result.status,'site-changed');assert.equal(o.result.hotels.length,0);assert.deepEqual(f.removed,[2]);});
test('permission failure opens no tab',async()=>{const f=fixture({permission:false}),o=await performHiltonPriceSearch(request,f.api,new AbortController().signal);assert.equal(o.result.status,'permission-required');assert.equal(f.navigation.length,0);assert.equal(f.rows.size,1);});
test('catalog refusal stops before booking',async()=>{const f=fixture({catalogStatus:'access-denied',catalogFailure:'environment-contract'}),o=await performHiltonPriceSearch(request,f.api,new AbortController().signal);assert.equal(o.result.status,'access-denied');assert.equal(o.result.catalogFailure,'environment-contract');assert.equal(f.navigation.length,2);assert.equal(o.result.hotels.length,0);});
test('catalog network failure preserves only its closed request progress',async()=>{
 for(const catalogProgress of ['fetch-sent','response-received'] as const){
  const f=fixture({catalogStatus:'network-error',catalogProgress,catalogFailure:'request-failed'}),o=await performHiltonPriceSearch(request,f.api,new AbortController().signal);
  assert.equal(o.result.status,'network-error');assert.equal(o.result.phase,'catalog');assert.equal(o.result.catalogProgress,catalogProgress);assert.equal(o.result.catalogFailure,'request-failed');assert.equal(priceResultMatchesRequest(o.result,request),true);
  assert.equal(priceResultMatchesRequest({...o.result,catalogProgress:'private-progress' as any},request),false);
  assert.equal(priceResultMatchesRequest({...o.result,phase:'pricing'},request),false);
  assert.equal(priceResultMatchesRequest({...o.result,status:'partial'},request),false);
  assert.equal(priceResultMatchesRequest({...o.result,catalogFailure:'private-reason' as any},request),false);
  assert.equal(priceResultMatchesRequest({...o.result,catalogFailure:null},request),false);
 }
});
test('catalog driver reuses one key across alarm-backed pending polls and always stops it',async()=>{
 const f=fixture({catalogPendingReads:2}),o=await performHiltonPriceSearch(request,f.api,new AbortController().signal);
 assert.equal(o.result.status,'partial');assert.equal(f.alarms.length,2);assert.equal(f.catalogOperations.length,4);
 assert.deepEqual(f.catalogOperations.map(operation=>operation.action),['run','run','run','stop']);
 assert.ok(f.catalogOperations.every(operation=>operation.key===f.catalogOperations[0].key&&/^[a-f0-9]{32}$/.test(operation.key)));
});
test('catalog continuity failures keep a finite pin reason, checked progress and one landing class',async()=>{
 const login='https://www.hilton.com/en/hilton-honors/login/',other='https://www.hilton.com/en/search/?query=Other',hotels='https://www.hilton.com/en/hotels/private-path/';
 const cases:[string,ContinuityScript,string,string][]=[
  ['navigation pending, then a new document on the same route',{gets:[{pendingUrl:login}],documentAfter:'replacement'},'continuity-navigation-pending','same-route-new-document'],
  ['blank, then the same document',{gets:[{url:'about:blank'}]},'continuity-blank','same-route-same-document'],
  ['route changed to sign-in',{gets:[{url:login},{url:login}]},'continuity-route-changed','hilton-sign-in'],
  ['route changed to another Hilton path',{gets:[{url:hotels},{url:hotels}]},'continuity-route-changed','hilton-other'],
  ['navigation pending to another origin',{gets:[{pendingUrl:'https://example.com/private'},{url:'https://example.com/private'}]},'continuity-navigation-pending','other-origin'],
  ['re-pin rejected',{rejectPin:true},'continuity-injection-rejected','same-route-same-document'],
  ['catalog injection rejected',{rejectRun:true},'continuity-injection-rejected','same-route-same-document'],
  ['document changed',{documentAfter:'replacement'},'continuity-document-changed','same-route-new-document'],
  ['document loading',{loading:true},'continuity-document-loading','same-route-same-document'],
  ['late pending navigation',{gets:[{},{pendingUrl:login}]},'continuity-late-pending','same-route-same-document'],
  ['late route change to another search',{gets:[{},{url:other},{url:other}]},'continuity-late-route','search-other-query'],
 ];
 for(const [name,continuity,reason,landing] of cases){
  const f=fixture({continuity,catalogProgress:'fetch-sent'}),o=await performHiltonPriceSearch(request,f.api,new AbortController().signal);
  assert.equal(o.result.status,'site-changed',name);assert.equal(o.result.phase,'catalog',name);assert.equal(o.result.catalogFailure,reason,name);assert.equal(o.result.catalogLanding,landing,name);
  // Progress comes from the failing poll itself, before the re-pin (none for a rejected run).
  assert.equal(o.result.catalogProgress,continuity.rejectRun?null:'fetch-sent',name);
  assert.equal(o.cleanupComplete,true,name);assert.equal(o.result.hotels.length,0,name);assert.equal(f.navigation.filter(url=>url.includes('/book/')).length,0,name);
  assert.equal(priceResultMatchesRequest(o.result,request),true,name);assert.doesNotMatch(JSON.stringify(o.result),/PRIVATE|private|example\.com|login|query=Other/,name);
  assert.equal(f.catalogOperations.filter(operation=>operation.action==='run').length,1,name+': no request retry');
 }
 // Unchecked progress from the page is never recorded.
 const unchecked=fixture({continuity:{gets:[{pendingUrl:login}]},catalogProgress:'PRIVATE' as any}),u=await performHiltonPriceSearch(request,unchecked.api,new AbortController().signal);
 assert.equal(u.result.catalogProgress,null);assert.equal(u.result.catalogFailure,'continuity-navigation-pending');
 // A landing that never settles within the 3 s bound stays `pending`.
 const pending=fixture({continuity:{gets:Array.from({length:40},()=>({pendingUrl:login}))}}),p=await performHiltonPriceSearch(request,pending.api,new AbortController().signal);
 assert.equal(p.result.catalogFailure,'continuity-navigation-pending');assert.equal(p.result.catalogLanding,'pending');assert.equal(p.cleanupComplete,true);
});
test('catalog landing validation is closed and optional',async()=>{
 const f=fixture({continuity:{gets:[{pendingUrl:'https://www.hilton.com/en/hilton-honors/login/'}]}}),{result}=await performHiltonPriceSearch(request,f.api,new AbortController().signal);
 assert.equal(priceResultMatchesRequest(result,request),true);
 const {catalogLanding:_landing,...older}=result;assert.equal(priceResultMatchesRequest(older,request),true,'older results without the field stay valid');
 assert.equal(priceResultMatchesRequest({...result,catalogLanding:null},request),true);
 assert.equal(priceResultMatchesRequest({...result,catalogLanding:'https://www.hilton.com/' as any},request),false);
 assert.equal(priceResultMatchesRequest({...result,catalogFailure:'environment-contract'},request),false,'landing only beside a continuity reason');
 assert.equal(priceResultMatchesRequest({...result,catalogFailure:'document-continuity'},request),false);
 assert.equal(priceResultMatchesRequest({...result,phase:'pricing'},request),false);
 const ok=fixture(),complete=await performHiltonPriceSearch(request,ok.api,new AbortController().signal);
 assert.equal(Object.hasOwn(complete.result,'catalogLanding'),false);assert.equal(priceResultMatchesRequest({...complete.result,catalogLanding:'pending'},request),false);
});
test('invalid request never initializes browser',async()=>{const f=fixture();await assert.rejects(performHiltonPriceSearch({...request,query:{...request.query,destination:''}},f.api,new AbortController().signal));assert.equal(f.navigation.length,0);});

test('native URL canonicalization preserves one pinned document and requested search/booking params',async()=>{
 const f=fixture({canonicalize:true}),o=await performHiltonPriceSearch(request,f.api,new AbortController().signal);
 assert.equal(o.result.status,'partial');assert.equal(o.result.hotels.length,1);assert.deepEqual(f.removed,[2]);
});
test('URL subset matching rejects changed or duplicated requested fields and other origins/paths',()=>{
 const search='https://www.hilton.com/en/search/?query=Miami';
 assert.equal(hiltonPriceURLMatches(search+'&placeId=123&numRooms=1',search),true);
 for(const actual of [search+'&query=Miami',search.replace('Miami','Paris'),search.replace('www.hilton.com','example.com'),search.replace('/search/','/book/')])assert.equal(hiltonPriceURLMatches(actual,search),false);
 const booking='https://www.hilton.com/en/book/reservation/rooms/?ctyhocn=MIABVHX&arrivalDate=2026-11-23&departureDate=2026-11-26&room1NumAdults=2&room2NumAdults=1&displayCurrency=USD';
 assert.equal(hiltonPriceURLMatches(booking+'&flow=rooms',booking),true);
 for(const key of ['ctyhocn','arrivalDate','departureDate','room1NumAdults','room2NumAdults','displayCurrency']){const u=new URL(booking);u.searchParams.append(key,u.searchParams.get(key)!);assert.equal(hiltonPriceURLMatches(u.href,booking),false);}
});

test('account stages are fixed failure diagnostics only for account phases',async()=>{
 const f=fixture(),{result}=await performHiltonPriceSearch(request,f.api,new AbortController().signal);
 assert.equal(priceResultMatchesRequest({...result,accountStage:'document-changing'},request),false);
 const fail={...result,status:'timeout',hotels:[],scan:{catalog:{hotels:0,matching:0,withinDistance:0,distanceUnknown:0,extent:'provider-defined' as const,stopReason:'completed' as const},attempts:{attempted:0,noVerifiedPrice:0,failed:0,stopReason:'completed' as const},maxDistanceKm:request.maxDistanceKm},requestCount:0,resolvedDestination:null,phase:'initial-account',accountStage:'document-changing'};
 assert.equal(priceResultMatchesRequest(fail,request),true);
 assert.equal(priceResultMatchesRequest({...fail,accountStage:'private-value'},request),false);
 assert.equal(priceResultMatchesRequest({...fail,phase:'pricing'},request),false);
});

const mixedRequest:HiltonPriceRequest={...request,maxDistanceKm:48.28032,query:{...request.query,payments:['cash','cash_points']}};
const demote=(result:any)=>{result.coverage.push({strategy:'cash_points',status:'unverified',reason:'graphql-errors'});};
test('demoted mixed request retains quotes, stops later properties and requires final account proof and owned cleanup',async()=>{
 const f=fixture({catalogCount:3,nativeMutate:demote}),{result,cleanupComplete}=await performHiltonPriceSearch(mixedRequest,f.api,new AbortController().signal);
 assert.equal(result.status,'partial');assert.equal(result.phase,'completed');assert.equal(result.scan.catalog.withinDistance,3);assert.equal(result.hotels.length,1);assert.equal(result.hotels[0]!.prices.quotes.length,1);
 assert.equal(result.hotels[0]!.prices.coverage.at(-1)!.reason,'graphql-errors');assert.equal(result.nativeFailure,null);assert.equal(priceResultMatchesRequest(result,mixedRequest),true);
 assert.equal(f.navigation.filter(u=>u.includes('/book/')).length,1);assert.equal(f.navigation.length,4);assert.equal(f.navigation.at(-1),f.navigation[0]);assert.equal(cleanupComplete,true);assert.deepEqual(f.removed,[2]);
});
test('demoted mixed request still clears every quote on final mismatch, refusal, missing session or cleanup failure',async()=>{
 for(const [options,status] of [[{final:'9999999999'},'identity-mismatch'],[{finalState:'access-denied'},'access-denied'],[{finalState:'signed-out'},'signed-out'],[{cleanupFails:true},'cleanup-failed']] as const){
  const f=fixture({...options,catalogCount:3,nativeMutate:demote}),{result,cleanupComplete}=await performHiltonPriceSearch(mixedRequest,f.api,new AbortController().signal);
  assert.equal(result.status,status);assert.equal(result.hotels.length,0);assert.equal(result.nativeFailure,null);assert.equal(f.navigation.filter(u=>u.includes('/book/')).length,1);assert.equal(f.navigation.length,4);assert.ok(f.removed.length>0);assert.equal(cleanupComplete,status!=='cleanup-failed');
 }
});
test('unknown or invalid optional mixed reason fails closed before a final account request',async()=>{
 for(const reason of ['PRIVATE_UNRECOGNIZED',undefined]){
  const f=fixture({catalogCount:3,nativeMutate(result){demote(result);result.coverage.at(-1).reason=reason;}}),{result}=await performHiltonPriceSearch(mixedRequest,f.api,new AbortController().signal);
  assert.equal(result.status,'site-changed');assert.equal(result.hotels.length,0);assert.equal(f.navigation.length,3);assert.deepEqual(f.removed,[2]);
 }
});
test('a fatal mixed-only response carries only its finite reason and performs no final-account request',async()=>{
 const req:HiltonPriceRequest={...mixedRequest,query:{...mixedRequest.query,payments:['cash_points']}};
 const f=fixture({catalogCount:3,nativeStatus:'query-unverified',nativeMutate(result){result.phase='mixed-totals';result.reason='graphql-errors';}}),{result}=await performHiltonPriceSearch(req,f.api,new AbortController().signal);
 assert.equal(result.status,'site-changed');assert.equal(result.hotels.length,0);assert.deepEqual(result.nativeFailure,{status:'query-unverified',phase:'mixed-totals',reason:'graphql-errors'});assert.equal(priceResultMatchesRequest(result,req),true);assert.equal(f.navigation.length,3);
 for(const reason of ['PRIVATE_UNRECOGNIZED',undefined])assert.equal(priceResultMatchesRequest({...result,nativeFailure:{...result.nativeFailure,reason}},req),false);
 assert.equal(priceResultMatchesRequest({...result,nativeFailure:{...result.nativeFailure,status:'access-denied'}},req),false);
});
test('a structural availability reason survives the host result and is rejected outside its phase',async()=>{
 for(const [phase,reason] of [['shop-availability','currency-missing'],['shop-availability','room-types-type'],['room-rates','room-types-count'],['room-rates','room-rates-type']] as const){
  const f=fixture({catalogCount:3,nativeStatus:'query-unverified',nativeMutate(result){result.phase=phase;result.reason=reason;}}),{result}=await performHiltonPriceSearch(request,f.api,new AbortController().signal);
  assert.equal(result.status,'site-changed');assert.equal(result.hotels.length,0);assert.deepEqual(result.nativeFailure,{status:'query-unverified',phase,reason});assert.equal(priceResultMatchesRequest(result,request),true);
  const wrong=[{phase:'payment-totals',reason},{phase:'mixed-totals',reason},...phase==='room-rates'&&['room-types-count','room-rates-type'].includes(reason)?[{phase:'shop-availability',reason}]:[]];
  for(const nativeFailure of wrong)assert.equal(priceResultMatchesRequest({...result,nativeFailure:{status:'query-unverified',...nativeFailure}},request),false,phase+reason+nativeFailure.phase);
 }
});
test('oversized later property discards earlier prices and stops scanning',async()=>{
 const f=fixture({catalogCount:3,nativeMutate(result,index){if(index===2){result.status='oversized';result.phase='mixed-totals';result.quotes=[];result.coverage=[];}}});
 const {result}=await performHiltonPriceSearch({...request,maxDistanceKm:48.28032},f.api,new AbortController().signal);
 assert.equal(result.status,'site-changed');assert.equal(result.hotels.length,0);assert.deepEqual(result.nativeFailure,{status:'oversized',phase:'mixed-totals'});assert.equal(f.navigation.filter(u=>u.includes('/book/')).length,2);assert.equal(f.navigation.length,4);assert.deepEqual(f.removed,[2]);
});
test('wire validation binds demoted coverage to requested payments',async()=>{
 const f=fixture({nativeMutate:demote}),{result}=await performHiltonPriceSearch(mixedRequest,f.api,new AbortController().signal);
 assert.equal(priceResultMatchesRequest(result,mixedRequest),true);
 assert.equal(priceResultMatchesRequest({...result,query:request.query},request),false);
});

test('normalization diagnostics preserve later property scans and final account proof',async()=>{
 const f=fixture({catalogCount:3,nativeMutate(result){result.coverage[1].validationReason='cancellation';}});
 const req={...request,maxDistanceKm:48.28032},{result,cleanupComplete}=await performHiltonPriceSearch(req,f.api,new AbortController().signal);
 assert.equal(result.status,'partial');assert.equal(result.hotels.length,3);assert.equal(result.scan.catalog.withinDistance,3);assert.equal(result.requestCount,9);assert.equal(priceResultMatchesRequest(result,req),true);
 assert.ok(result.hotels.every(h=>h.prices.quotes.length===1&&h.prices.coverage[1]!.validationReason==='cancellation'));
 assert.equal(f.navigation.filter(u=>u.includes('/book/')).length,3);assert.equal(f.navigation.length,6);assert.equal(f.navigation.at(-1),f.navigation[0]);assert.equal(cleanupComplete,true);assert.deepEqual(f.removed,[2]);
});
test('an unavailable first property does not abort pricing of later properties',async()=>{
 const f=fixture({catalogCount:2,nativeMutate(result,index){if(index===1){result.status='unavailable';result.quotes=[];for(const entry of result.coverage)entry.status='unavailable';}}});
 const req={...request,maxDistanceKm:48.28032},{result,cleanupComplete}=await performHiltonPriceSearch(req,f.api,new AbortController().signal);
 assert.equal(result.status,'partial');assert.equal(result.phase,'completed');assert.equal(result.hotels.length,2);assert.equal(result.hotels[0]!.prices.status,'unavailable');assert.equal(result.hotels[1]!.prices.status,'partial');
 assert.equal(result.hotels[1]!.prices.quotes.length,1);assert.equal(result.scan.catalog.withinDistance,2);assert.equal(priceResultMatchesRequest(result,req),true);
 assert.equal(f.navigation.filter(u=>u.includes('/book/')).length,2);assert.equal(f.navigation.at(-1),f.navigation[0]);assert.equal(cleanupComplete,true);
});
test('an aggregate result-budget omission remains an attempted Hilton failure',async()=>{
 const large='x'.repeat(500),req={...request,maxDistanceKm:160.9344};
 const f=fixture({catalogCount:40,nativeMutate(result){result.quotes[0].cancellation.descriptions=Array(20).fill(large);}}),{result}=await performHiltonPriceSearch(req,f.api,new AbortController().signal);
 assert.equal(result.status,'partial');assert.equal(result.scan.attempts.stopReason,'result-budget');assert.equal(result.resultBudgetFailures?.length,1);
 const attempted=result.hotels.length+result.resultBudgetFailures!.length;
 assert.equal(result.requestCount,attempted*3);assert.ok(attempted<result.scan.catalog.withinDistance);assert.equal(priceResultMatchesRequest(result,req),true);
 const mislabeled=structuredClone(result);delete mislabeled.resultBudgetFailures;assert.equal(priceResultMatchesRequest(mislabeled,req),false);
 const finalOnly={...structuredClone(result),hotels:[],resultBudgetFailures:[result.resultBudgetFailures![0]!],scan:{catalog:{hotels:1,matching:1,withinDistance:1,distanceUnknown:0,extent:'provider-defined' as const,stopReason:'completed' as const},attempts:{attempted:1,noVerifiedPrice:0,failed:1,stopReason:'completed' as const},maxDistanceKm:req.maxDistanceKm},requestCount:3};
 assert.equal(priceResultMatchesRequest(finalOnly,req),true,'a final attempted omission completes selection accounting');
});
test('normalization diagnostics never bypass final account and cleanup failures',async()=>{
 for(const [options,status] of [[{final:'9999999999'},'identity-mismatch'],[{cleanupFails:true},'cleanup-failed']] as const){
  const f=fixture({...options,catalogCount:2,nativeMutate(result){result.coverage[1].validationReason='cancellation';}}),{result}=await performHiltonPriceSearch({...request,maxDistanceKm:48.28032},f.api,new AbortController().signal);
  assert.equal(result.status,status);assert.equal(result.hotels.length,0);assert.equal(f.navigation.filter(u=>u.includes('/book/')).length,2);assert.ok(f.removed.length>0);
 }
});

test('bounded evidence crosses the proved flow only with matching request lengths and survives no final failure',async()=>{
 const evidence={kind:'cancellation',desiredRefundable:false,aggregateRefundable:null,selectedRefundable:[false],nonRefundable:null,isAfterCxlDeadline:null};
 for(const final of [member,'9999999999']){
  const f=fixture({final,nativeMutate(result){result.coverage[1].validationReason='cancellation';result.coverage[1].validationEvidence=evidence;}}),{result,cleanupComplete}=await performHiltonPriceSearch(request,f.api,new AbortController().signal);
  assert.equal(cleanupComplete,true);assert.deepEqual(f.removed,[2]);
  if(final!==member){assert.equal(result.status,'identity-mismatch');assert.equal(result.hotels.length,0);continue;}
  assert.equal(priceResultMatchesRequest(result,request),true);assert.deepEqual(result.hotels[0]!.prices.coverage[1]!.validationEvidence,evidence);
  const bad=structuredClone(result),entry=bad.hotels[0]!.prices.coverage[1]!;entry.validationEvidence={...evidence,kind:'cancellation',selectedRefundable:[false,false]};assert.equal(priceResultMatchesRequest(bad,request),false);
  entry.validationEvidence={...evidence,kind:'cancellation'};delete entry.validationReason;assert.equal(priceResultMatchesRequest(bad,request),false);
 }
});

test('corrective points contract failure stops all later properties and requires final proof and cleanup',async()=>{
 const req:HiltonPriceRequest={...request,maxDistanceKm:48.28032,query:{...request.query,payments:['cash','points','cash_points']}};
 const mutate=(r:any)=>{r.coverage.push({strategy:'points',status:'unverified',reason:'graphql-errors'},{strategy:'cash_points',status:'unverified'});};
 for(const [options,status] of [[{},'partial'],[{final:'9999999999'},'identity-mismatch'],[{finalState:'access-denied'},'access-denied'],[{cleanupFails:true},'cleanup-failed']] as const){
  const f=fixture({...options,catalogCount:3,nativeMutate:mutate}),{result,cleanupComplete}=await performHiltonPriceSearch(req,f.api,new AbortController().signal);
  assert.equal(result.status,status);assert.equal(f.navigation.filter(u=>u.includes('/book/')).length,1);assert.equal(f.navigation.length,4);assert.equal(cleanupComplete,status!=='cleanup-failed');assert.ok(f.removed.length>=1&&f.removed.every(id=>id===2));
  if(status==='partial'){assert.equal(result.hotels.length,1);assert.equal(result.hotels[0]!.prices.coverage[2]!.reason,'graphql-errors');assert.equal(priceResultMatchesRequest(result,req),true);}else assert.equal(result.hotels.length,0);
 }
});
test('unsupported multiroom scans are rejected before opening property pages',async()=>{
 const req:HiltonPriceRequest={...request,query:{...request.query,occupancy:Array.from({length:6},()=>({adults:2,childAges:[]}))}};
 assert.equal(validHiltonPriceRequest(req),false);
 const f=fixture();await assert.rejects(performHiltonPriceSearch(req,f.api,new AbortController().signal));
 const one={...request.query,occupancy:[{adults:2,childAges:[]}]};
 assert.equal(nativeRequestBound({...one,payments:['cash','points','cash_points']}),21);
 assert.equal(nativeRequestBound({...one,payments:['cash']}),14);
 assert.equal(nativeRequestBound({...one,payments:['points']}),6);
});
