import test from 'node:test';
import assert from 'node:assert/strict';
import {performHiltonPriceSearch,hiltonPriceURLMatches} from '../src/hotel/price-flow.js';
import {hotelAccountProof} from '../src/hotel/proof.js';
import {nativeRequestBound,validHiltonPriceRequest,priceResultMatchesRequest,type HiltonPriceRequest} from '../src/hotel/price-protocol.js';
const member='1234567890',expected=await hotelAccountProof('a'.repeat(64),member);
const request:HiltonPriceRequest={source:'hilton',profile:'example',action:'search-prices-v1',expected,query:{destination:'Miami, FL, United States',checkIn:'2026-11-23',checkOut:'2026-11-26',occupancy:[{adults:1,childAges:[]}],currency:'USD',payments:['cash']},scanLimit:1,name:null,brand:null};
function native(code='MIABVHX'){
 return {status:'partial',phase:'completed',requestCount:3,cacheOrigin:'existing',quotes:[{payment:'cash',strategy:'cash-refundable',ctyhocn:code,checkIn:request.query.checkIn,checkOut:request.query.checkOut,occupancy:request.query.occupancy,scope:'all_rooms_stay',rooms:[{roomTypeCode:'K1',roomTypeName:'King room',ratePlanCode:'FLEX',ratePlanName:'Flexible',adults:1,childAges:[]}],cash:{currency:'USD',totalMinor:45678,totalMajor:456.78,currencyExponent:2,taxes:56.78,serviceCharges:0,mandatoryFees:'unverified',serviceChargeDetails:[]},points:0,cancellation:{refundable:true,descriptions:['Cancel before the stated deadline.']}}],coverage:[{strategy:'cash-refundable',status:'quoted'},{strategy:'cash-nonrefundable',status:'unverified'}]};
}
function fixture({initial=member,final=member,nativeStatus='partial',wrongCode=false,catalogStatus='ok',navigated=false,permission=true,canonicalize=false,catalogCount=1,finalState='authenticated',cleanupFails=false,nativeMutate=(_result:any,_index:number)=>{}}={}){
 let next=2,doc=0,booked=false,priceReads=0;const rows=new Map<number,any>([[1,{id:1,windowId:7,url:'https://example.com/'}]]),navigation:string[]=[],removed:number[]=[];
 const api:any={permissions:{contains:async()=>permission},windows:{getAll:async()=>[{id:7,type:'normal'}],update:async()=>{throw Error('focus forbidden');}},
 tabs:{onCreated:{addListener(){},removeListener(){}},create:async(o:any)=>{assert.equal(o.active,false);const t={id:next++,windowId:7,url:o.url};rows.set(t.id,t);return t;},
 update:async(id:number,o:any)=>{assert.notEqual(id,1);assert.equal(o.active,undefined);navigation.push(o.url);if(o.url.includes('/book/reservation/rooms/'))booked=true;const t={...rows.get(id),url:canonicalize&&o.url.includes('hilton.com/en/')?o.url+(o.url.includes('?')?'&':'?')+'placeId=native':o.url};rows.set(id,t);doc++;return t;},query:async()=>[...rows.values()],get:async(id:number)=>rows.get(id),remove:async(id:number)=>{assert.notEqual(id,1);removed.push(id);if(cleanupFails)throw Error('synthetic cleanup failure');rows.delete(id);}},
 scripting:{executeScript:async(o:any)=>{
  const current='doc'+doc;if(o.target.documentIds)assert.deepEqual(o.target.documentIds,[current]);
  if(o.func.name==='hiltonDocument')return [{documentId:current,result:'ready'}];
  if(o.func.name==='hiltonPage')return [{documentId:current,result:booked&&finalState!=='authenticated'?{state:finalState}:{state:'authenticated',identity:booked?final:initial}}];
  if(o.func.name==='hiltonCatalogPage')return [{documentId:current,result:{status:catalogStatus,resolvedDestination:catalogStatus==='ok'?'Miami, Florida, USA':null,bounded:true,hotels:catalogStatus==='ok'?Array.from({length:catalogCount},(_,i)=>({code:i?'MIA'+i+'HX':'MIABVHX',name:'Hampton Miami',brand:'Hampton',address:'Miami, FL',open:true,reservationEnabled:true})):[]}}];
  if(o.func.name==='hiltonNativePrices'){
   const result=native(wrongCode?'OTHERHX':o.args[0].ctyhocn);result.status=nativeStatus;
   if(!['partial','complete','timeout'].includes(nativeStatus)){result.quotes=[];result.coverage=[];result.phase='shop-availability';}
   nativeMutate(result,++priceReads);
   if(navigated){const tab=rows.get(o.target.tabId);tab.url='https://example.com/changed';}
   return [{documentId:current,result}];
  }throw Error('Unexpected page function '+o.func.name);
 }},runtime:{id:'fixture',getURL:(p:string)=>'chrome-extension://fixture/'+p,onMessage:{addListener(){},removeListener(){}}}};
 return {api,rows,navigation,removed};
}
test('normal price flow keeps one inactive owned tab and binds final quotes',async()=>{
 const f=fixture(),o=await performHiltonPriceSearch(request,f.api,new AbortController().signal);
 assert.equal(o.result.status,'partial');assert.equal(o.cleanupComplete,true);assert.equal(o.result.hotels[0]?.prices.quotes[0]?.cash.totalMinor,45678);
 assert.equal(priceResultMatchesRequest(o.result,request),true);assert.deepEqual(f.removed,[2]);assert.equal(f.rows.size,1);
 assert.equal(f.navigation.length,4);assert.equal(f.navigation.filter(u=>u.includes('/book/')).length,1);
});
test('initial account mismatch performs no catalog/price requests',async()=>{const f=fixture({initial:'9999999999'}),o=await performHiltonPriceSearch(request,f.api,new AbortController().signal);assert.equal(o.result.status,'identity-mismatch');assert.equal(o.result.hotels.length,0);assert.equal(f.navigation.length,1);assert.deepEqual(f.removed,[2]);});
test('final account mismatch discards every price',async()=>{const f=fixture({final:'9999999999'}),o=await performHiltonPriceSearch(request,f.api,new AbortController().signal);assert.equal(o.result.status,'identity-mismatch');assert.equal(o.result.phase,'final-account');assert.equal(o.result.hotels.length,0);assert.deepEqual(f.removed,[2]);});
for(const status of ['access-denied','rate-limited','challenge','account-changed','query-unverified'])test('native '+status+' stops without a return-home request',async()=>{
 const f=fixture({nativeStatus:status}),o=await performHiltonPriceSearch(request,f.api,new AbortController().signal);assert.equal(o.result.hotels.length,0);assert.equal(f.navigation.length,3);assert.equal(o.cleanupComplete,true);assert.equal(o.result.nativeFailure?.status,status);assert.equal(priceResultMatchesRequest(o.result,request),true);
});
test('wrong property response cannot enter returned quotes',async()=>{const f=fixture({wrongCode:true}),o=await performHiltonPriceSearch(request,f.api,new AbortController().signal);assert.equal(o.result.status,'site-changed');assert.equal(o.result.hotels.length,0);});
test('navigation during native request invalidates it',async()=>{const f=fixture({navigated:true}),o=await performHiltonPriceSearch(request,f.api,new AbortController().signal);assert.equal(o.result.status,'site-changed');assert.equal(o.result.hotels.length,0);assert.deepEqual(f.removed,[2]);});
test('permission failure opens no tab',async()=>{const f=fixture({permission:false}),o=await performHiltonPriceSearch(request,f.api,new AbortController().signal);assert.equal(o.result.status,'permission-required');assert.equal(f.navigation.length,0);assert.equal(f.rows.size,1);});
test('catalog refusal stops before booking',async()=>{const f=fixture({catalogStatus:'access-denied'}),o=await performHiltonPriceSearch(request,f.api,new AbortController().signal);assert.equal(o.result.status,'access-denied');assert.equal(f.navigation.length,2);assert.equal(o.result.hotels.length,0);});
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
 const fail={...result,status:'timeout',hotels:[],catalogCount:0,plannedHotels:0,requestCount:0,resolvedDestination:null,phase:'initial-account',accountStage:'document-changing'};
 assert.equal(priceResultMatchesRequest(fail,request),true);
 assert.equal(priceResultMatchesRequest({...fail,accountStage:'private-value'},request),false);
 assert.equal(priceResultMatchesRequest({...fail,phase:'pricing'},request),false);
});

const mixedRequest:HiltonPriceRequest={...request,scanLimit:3,query:{...request.query,payments:['cash','cash_points']}};
const demote=(result:any)=>{result.coverage.push({strategy:'cash_points',status:'unverified',reason:'graphql-errors'});};
test('demoted mixed request retains quotes, stops later properties and requires final account proof and owned cleanup',async()=>{
 const f=fixture({catalogCount:3,nativeMutate:demote}),{result,cleanupComplete}=await performHiltonPriceSearch(mixedRequest,f.api,new AbortController().signal);
 assert.equal(result.status,'partial');assert.equal(result.phase,'completed');assert.equal(result.plannedHotels,3);assert.equal(result.hotels.length,1);assert.equal(result.hotels[0]!.prices.quotes.length,1);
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
test('oversized later property discards earlier prices and stops scanning',async()=>{
 const f=fixture({catalogCount:3,nativeMutate(result,index){if(index===2){result.status='oversized';result.phase='mixed-totals';result.quotes=[];result.coverage=[];}}});
 const {result}=await performHiltonPriceSearch({...request,scanLimit:3},f.api,new AbortController().signal);
 assert.equal(result.status,'site-changed');assert.equal(result.hotels.length,0);assert.deepEqual(result.nativeFailure,{status:'oversized',phase:'mixed-totals'});assert.equal(f.navigation.filter(u=>u.includes('/book/')).length,2);assert.equal(f.navigation.length,4);assert.deepEqual(f.removed,[2]);
});
test('wire validation binds demoted coverage to requested payments',async()=>{
 const f=fixture({nativeMutate:demote}),{result}=await performHiltonPriceSearch(mixedRequest,f.api,new AbortController().signal);
 assert.equal(priceResultMatchesRequest(result,mixedRequest),true);
 assert.equal(priceResultMatchesRequest({...result,query:request.query},request),false);
});

test('normalization diagnostics preserve later property scans and final account proof',async()=>{
 const f=fixture({catalogCount:3,nativeMutate(result){result.coverage[1].validationReason='cancellation';}});
 const req={...request,scanLimit:3},{result,cleanupComplete}=await performHiltonPriceSearch(req,f.api,new AbortController().signal);
 assert.equal(result.status,'partial');assert.equal(result.hotels.length,3);assert.equal(result.plannedHotels,3);assert.equal(result.requestCount,9);assert.equal(priceResultMatchesRequest(result,req),true);
 assert.ok(result.hotels.every(h=>h.prices.quotes.length===1&&h.prices.coverage[1]!.validationReason==='cancellation'));
 assert.equal(f.navigation.filter(u=>u.includes('/book/')).length,3);assert.equal(f.navigation.length,6);assert.equal(f.navigation.at(-1),f.navigation[0]);assert.equal(cleanupComplete,true);assert.deepEqual(f.removed,[2]);
});
test('normalization diagnostics never bypass final account and cleanup failures',async()=>{
 for(const [options,status] of [[{final:'9999999999'},'identity-mismatch'],[{cleanupFails:true},'cleanup-failed']] as const){
  const f=fixture({...options,catalogCount:2,nativeMutate(result){result.coverage[1].validationReason='cancellation';}}),{result}=await performHiltonPriceSearch({...request,scanLimit:2},f.api,new AbortController().signal);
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
 const req:HiltonPriceRequest={...request,scanLimit:3,query:{...request.query,payments:['cash','points','cash_points']}};
 const mutate=(r:any)=>{r.coverage.push({strategy:'points',status:'unverified',reason:'graphql-errors'},{strategy:'cash_points',status:'unverified'});};
 for(const [options,status] of [[{},'partial'],[{final:'9999999999'},'identity-mismatch'],[{finalState:'access-denied'},'access-denied'],[{cleanupFails:true},'cleanup-failed']] as const){
  const f=fixture({...options,catalogCount:3,nativeMutate:mutate}),{result,cleanupComplete}=await performHiltonPriceSearch(req,f.api,new AbortController().signal);
  assert.equal(result.status,status);assert.equal(f.navigation.filter(u=>u.includes('/book/')).length,1);assert.equal(f.navigation.length,4);assert.equal(cleanupComplete,status!=='cleanup-failed');assert.ok(f.removed.length>=1&&f.removed.every(id=>id===2));
  if(status==='partial'){assert.equal(result.hotels.length,1);assert.equal(result.hotels[0]!.prices.coverage[2]!.reason,'graphql-errors');assert.equal(priceResultMatchesRequest(result,req),true);}else assert.equal(result.hotels.length,0);
 }
});
test('the shared corrective request bound reduces six-room points-only scans before opening property pages',async()=>{
 const req:HiltonPriceRequest={...request,scanLimit:30,query:{...request.query,payments:['points'],occupancy:Array.from({length:6},()=>({adults:2,childAges:[]}))}};
 assert.equal(nativeRequestBound(req.query),14);assert.equal(validHiltonPriceRequest(req),true);
 assert.equal(nativeRequestBound({...req.query,occupancy:Array.from({length:9},()=>({adults:1,childAges:[]})),payments:['cash','points','cash_points']}),59);
 assert.equal(nativeRequestBound({...req.query,payments:['cash_points']}),14,'mixed-only uses baseline plus mixed, not a points correction');
 const f=fixture({catalogCount:12,nativeMutate(r){r.quotes=[];r.coverage=[{strategy:'points',status:'unverified'}];r.requestCount=14;}}),{result,cleanupComplete}=await performHiltonPriceSearch(req,f.api,new AbortController().signal);
 assert.equal(result.plannedHotels,8);assert.equal(result.hotels.length,8);assert.equal(result.requestCount,112);assert.equal(f.navigation.filter(u=>u.includes('/book/')).length,8);assert.equal(priceResultMatchesRequest(result,req),true);assert.equal(cleanupComplete,true);
 assert.equal(priceResultMatchesRequest({...result,plannedHotels:9},req),false);
});
