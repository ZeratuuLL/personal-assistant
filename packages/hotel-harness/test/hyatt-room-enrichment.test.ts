import {offerEligibility} from '../src/offers.js';
import type {HotelOffer} from '../src/types.js';
import {selectHyattRoomCandidates} from '../src/hyatt-room-quotes.js';
import {normalizeHyattInitialPrices} from '../src/hyatt-initial-search.js';
import type {HyattPublicPriceRequest} from '../../browser-extension/src/hotel/hyatt-public-price-protocol.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {HotelHostError} from '../../browser-extension/src/hotel/host.js';
import {emptyHyattRoomQuotes,type HyattRoomQuotesStatus} from '../../browser-extension/src/hotel/hyatt-room-quotes-protocol.js';
import {searchHyattOrdinary} from '../src/hyatt-public-search.js';
import {validateHotelResult,hotelJSON,renderHotels,filterHotels} from '../src/search.js';
import {hyattFixture,hyattQuery,readyHyattInitialResponse} from './fixtures/hyatt-public.js';
import {emptyHyattRoomSelection,mixedOnlyHyattRoomSelection,readyHyattRoomQuotes} from './fixtures/hyatt-room-quotes.js';

const combined={...hyattQuery,payments:['cash','points'] as ('cash'|'points')[]};

test('ordinary combined search automatically enriches one hotel after both card hosts close',async t=>{
 const f=hyattFixture(t);await f.route();f.hooks.response=readyHyattInitialResponse;
 const modes:string[]=[];
 f.host.close=async()=>{await new Promise<void>(resolve=>setImmediate(resolve));f.events.push('close');};
 f.host.hyattRoomQuotes=async request=>{const payment=request.query.payments[0]!;assert.equal(request.query.payments.length,1);assert.deepEqual(f.events,payment==='cash'?['wait','public','close','wait','public','close','wait']:['wait','public','close','wait','public','close','wait','rooms-cash','close','wait']);f.events.push('rooms-'+payment);modes.push(payment);assert.deepEqual(request.query,{spiritCode:'miads',checkIn:hyattQuery.checkIn,checkOut:hyattQuery.checkOut,adults:2,rooms:1,payments:[payment]});return readyHyattRoomQuotes(request);};
 const query={...hyattQuery,payments:['cash','points'] as ('cash'|'points')[]},result=await f.search(query);validateHotelResult(result,query);
 assert.equal(result.hotels[0]!.offers!.length,8);assert.equal(result.hotels[0]!.offers!.filter(o=>o.publicPrice).length,2);assert.equal(f.events.at(-1),'close');assert.deepEqual(modes,['cash','points']);
 assert.equal(result.scan!.budgetUnverifiedOffers,0);assert.equal(result.scan!.eligibleHotels,1);assert.equal(result.scan!.captures!.length,2);assert.match(result.coverage,/Automatic room enrichment attempted for 1 of 1/);assert.match(result.paymentCoverage!.cash.detail!,/reconciled stay summaries/);
 assert.equal(hotelJSON(result).hotels[0]!.offers!.filter(o=>o.nativePrice).length,3);assert.match(renderHotels(result,{}),/State and local taxes \/ fees/);
 assert.match(result.hotels[0]!.roomsCoverage!,/2 distinct selected room\(s\)/);assert.match(result.hotels[0]!.roomsCoverage!,/cash room KING:/);assert.match(result.hotels[0]!.roomsCoverage!,/points room TWIN:/);assert.match(result.coverage,/equivalence is not established/);
 assert.ok(hotelJSON(result,{roomLimit:1}).hotels[0]!.offers!.every(o=>o.payment==='cash'));
});
test('combined cash-budget scan counts recalculate all eight preserved alternatives',async t=>{
 const f=hyattFixture(t);await f.route();f.hooks.response=readyHyattInitialResponse;f.host.hyattRoomQuotes=async r=>readyHyattRoomQuotes(r);
 const query={...hyattQuery,payments:['cash','points'] as ('cash'|'points')[]},criteria={budgets:{cash:{max:10000}}},result=await f.search(query,criteria);
 validateHotelResult(result,query);assert.equal(result.scan!.budgetUnverifiedOffers,8);assert.equal(result.scan!.eligibleHotels,0);assert.equal(result.hotels[0]!.offers!.length,8);assert.equal(hotelJSON(result).hotels.length,0);assert.match(result.coverage,/Cash budgets.*unverified/);
});
test('points stay summaries become eligible while nightly card and list remain budget-unverified',async t=>{
 const f=hyattFixture(t);await f.route();f.hooks.response=readyHyattInitialResponse;f.host.hyattRoomQuotes=async r=>readyHyattRoomQuotes(r);
 const query={...hyattQuery,payments:['points'] as 'points'[]},criteria={budgets:{points:{program:'World of Hyatt',max:70000}}},result=await f.search(query,criteria);
 validateHotelResult(result,query);assert.equal(result.scan!.budgetUnverifiedOffers,2);assert.equal(result.scan!.eligibleHotels,1);assert.equal(hotelJSON(result).hotels[0]!.offers!.length,1);
});
test('name and brand filtering happen before enrichment; DOM name hashes never supply room codes',async t=>{
 for(const criteria of [{name:'No match'},{brand:'Hyatt'}]){
  const f=hyattFixture(t);await f.route();f.hooks.response=readyHyattInitialResponse;f.host.hyattRoomQuotes=async()=>assert.fail('No room request for filtered hotel');
  const result=await f.search(hyattQuery,criteria);validateHotelResult(result,hyattQuery);assert.deepEqual(f.events,['wait','public','close']);assert.equal(result.hotels[0]!.offers!.length,1);
 }
 const f=hyattFixture(t);await f.route();f.host.hyattRoomQuotes=async()=>assert.fail('DOM fallback has no provider code');
 const result=await f.search();validateHotelResult(result,hyattQuery);assert.deepEqual(f.events,['wait','public','close']);assert.match(result.coverage,/no displayed hotel with a verified provider code/);
});
test('unsupported host capability keeps ordinary cards without another connection',async t=>{
 const f=hyattFixture(t);await f.route();f.hooks.response=readyHyattInitialResponse;const result=await f.search();
 validateHotelResult(result,hyattQuery);assert.deepEqual(f.events,['wait','public','close']);assert.match(result.coverage,/room capability unavailable/);assert.equal(result.hotels[0]!.offers!.length,1);
});
test('finite enrichment failures and old extension response retain cards after awaited cleanup',async t=>{
 for(const status of ['site-changed','timeout','unavailable','browser-required','permission-required','network-error'] as HyattRoomQuotesStatus[]){
  const f=hyattFixture(t);await f.route();f.hooks.response=readyHyattInitialResponse;f.host.hyattRoomQuotes=async r=>emptyHyattRoomQuotes(r,status);
  const result=await f.search();validateHotelResult(result,hyattQuery);assert.equal(result.hotels[0]!.offers!.length,1);assert.equal(result.hotels[0]!.roomsError,'cash:hyatt-room-'+status);assert.equal(f.events.at(-1),'close');
 }
 for(const reason of ['update-required','invalid-response','connection-required','timeout'] as const){
  const f=hyattFixture(t);await f.route();f.hooks.response=readyHyattInitialResponse;f.host.hyattRoomQuotes=async()=>{throw new HotelHostError(reason);};const result=await f.search();validateHotelResult(result,hyattQuery);assert.equal(result.hotels[0]!.roomsError,'cash:hyatt-room-'+reason);assert.equal(f.events.at(-1),'close');
 }
});
test('malformed room arithmetic cannot replace a valid hotel card',async t=>{
 const f=hyattFixture(t);await f.route();f.hooks.response=readyHyattInitialResponse;f.host.hyattRoomQuotes=async r=>{const response=readyHyattRoomQuotes(r);response.page!.quotes[0]!.summary!.totalAfterTax=1;return response;};
 const result=await f.search();validateHotelResult(result,hyattQuery);assert.equal(result.hotels[0]!.offers!.length,1);assert.equal(result.hotels[0]!.roomsError,'cash:hyatt-room-invalid-response');
});
test('caller cancellation and failed cleanup remain fatal rather than returning cards',async t=>{
 for(const status of ['cancelled','cleanup-failed'] as const){
  const f=hyattFixture(t);await f.route();f.hooks.response=readyHyattInitialResponse;f.host.hyattRoomQuotes=async r=>emptyHyattRoomQuotes(r,status);
  await assert.rejects(f.search(),{code:status==='cancelled'?'HOTEL_SEARCH_CANCELLED':'HOTEL_CLEANUP_FAILED'});assert.equal(f.events.at(-1),'close');
 }
 const f=hyattFixture(t);await f.route();f.hooks.response=readyHyattInitialResponse;const controller=new AbortController();
 f.host.hyattRoomQuotes=async request=>{controller.abort();return emptyHyattRoomQuotes(request,'cancelled');};
 await assert.rejects(searchHyattOrdinary(hyattQuery,{}, {sessions:f.sessions,hostFactory:f.hostFactory,signal:controller.signal}),{code:'HOTEL_SEARCH_CANCELLED'});assert.equal(f.events.at(-1),'close');
});
test('internal work deadline preserves cards only after successful cleanup acknowledgement',async t=>{
 const f=hyattFixture(t);await f.route();f.hooks.response=readyHyattInitialResponse;t.mock.timers.enable({apis:['setTimeout']});
 f.host.hyattRoomQuotes=async(request,signal)=>{t.mock.timers.tick(60000);assert.equal(signal.aborted,true);return emptyHyattRoomQuotes(request,'cancelled');};
 const result=await f.search();validateHotelResult(result,hyattQuery);assert.equal(result.hotels[0]!.roomsError,'cash:hyatt-room-timeout');assert.equal(result.hotels[0]!.offers!.length,1);assert.equal(f.events.at(-1),'close');
});
test('internal deadline with missing cleanup acknowledgement remains fatal',async t=>{
 const f=hyattFixture(t);await f.route();f.hooks.response=readyHyattInitialResponse;t.mock.timers.enable({apis:['setTimeout']});
 f.host.hyattRoomQuotes=async()=>{t.mock.timers.tick(60000);throw new HotelHostError('cleanup-failed');};
 await assert.rejects(f.search(),{code:'HOTEL_CLEANUP_FAILED'});assert.equal(f.events.at(-1),'close');
});
test('room handshake can connect after three seconds within the normal host wait contract',async t=>{
 const f=hyattFixture(t);await f.route();f.hooks.response=readyHyattInitialResponse;t.mock.timers.enable({apis:['setTimeout']});let waited=0,dispatched=0;
 f.host.wait=async(signal,timeout)=>{f.events.push('wait');if(timeout===undefined)return;assert.equal(timeout,35000);waited=4000;t.mock.timers.tick(waited);assert.equal(signal.aborted,false);};
 f.host.hyattRoomQuotes=async r=>{dispatched++;assert.equal(waited,4000);return readyHyattRoomQuotes(r);};
 const result=await f.search();validateHotelResult(result,hyattQuery);assert.equal(dispatched,1);assert.equal(result.hotels[0]!.offers!.filter(o=>o.nativePrice).length,4);assert.equal(result.hotels[0]!.roomsError,undefined);assert.deepEqual(f.events,['wait','public','close','wait','close']);
});
test('an unavailable room handshake is bounded at thirty-five seconds and retains cards',async t=>{
 const f=hyattFixture(t);await f.route();f.hooks.response=readyHyattInitialResponse;t.mock.timers.enable({apis:['setTimeout']});let waited=0,dispatched=0;
 f.host.wait=async(signal,timeout)=>{f.events.push('wait');if(timeout===undefined)return;assert.equal(timeout,35000);t.mock.timers.tick(timeout-1);assert.equal(signal.aborted,false);t.mock.timers.tick(1);waited=timeout;throw new HotelHostError('connection-required');};
 f.host.hyattRoomQuotes=async r=>{dispatched++;return readyHyattRoomQuotes(r);};
 const result=await f.search();validateHotelResult(result,hyattQuery);assert.equal(waited,35000);assert.equal(dispatched,0);assert.equal(result.hotels[0]!.offers!.length,1);assert.equal(result.hotels[0]!.roomsError,'cash:hyatt-room-connection-required');assert.deepEqual(f.events,['wait','public','close','wait','close']);
});
test('caller cancellation during the room handshake prevents room dispatch and awaits host close',async t=>{
 const f=hyattFixture(t);await f.route();f.hooks.response=readyHyattInitialResponse;const controller=new AbortController();let dispatched=0;
 f.host.wait=async(signal,timeout)=>{f.events.push('wait');if(timeout===undefined)return;assert.equal(timeout,35000);controller.abort();assert.equal(signal.aborted,true);throw new HotelHostError('cancelled');};
 f.host.hyattRoomQuotes=async r=>{dispatched++;return readyHyattRoomQuotes(r);};
 await assert.rejects(searchHyattOrdinary(hyattQuery,{}, {sessions:f.sessions,hostFactory:f.hostFactory,signal:controller.signal}),{code:'HOTEL_SEARCH_CANCELLED'});assert.equal(dispatched,0);assert.deepEqual(f.events,['wait','public','close','wait','close']);
});
test('handshake consumes the original sixty-second room deadline without resetting it to ninety-five seconds',async t=>{
 const f=hyattFixture(t);await f.route();f.hooks.response=readyHyattInitialResponse;t.mock.timers.enable({apis:['setTimeout']});let handshakeSignal:AbortSignal|undefined,dispatched=0;
 f.host.wait=async(signal,timeout)=>{f.events.push('wait');if(timeout===undefined)return;assert.equal(timeout,35000);handshakeSignal=signal;t.mock.timers.tick(34999);assert.equal(signal.aborted,false);};
 f.host.hyattRoomQuotes=async(r,signal)=>{dispatched++;assert.equal(signal,handshakeSignal);t.mock.timers.tick(25000);assert.equal(signal.aborted,false);t.mock.timers.tick(1);assert.equal(signal.aborted,true);return emptyHyattRoomQuotes(r,'cancelled');};
 const result=await f.search();validateHotelResult(result,hyattQuery);assert.equal(dispatched,1);assert.equal(result.hotels[0]!.roomsError,'cash:hyatt-room-timeout');assert.equal(result.hotels[0]!.offers!.length,1);assert.deepEqual(f.events,['wait','public','close','wait','close']);
});
test('requested modes execute cash then points regardless of input order, with no extra mode',async t=>{
 for(const payments of [['points','cash'],['cash'],['points']] as ('cash'|'points')[][]){
  const f=hyattFixture(t);await f.route();f.hooks.response=readyHyattInitialResponse;const modes:string[]=[];
  f.host.hyattRoomQuotes=async r=>{modes.push(r.query.payments[0]!);assert.equal(r.query.payments.length,1);return readyHyattRoomQuotes(r);};
  const query={...hyattQuery,payments},result=await f.search(query);validateHotelResult(result,query);assert.deepEqual(modes,['cash','points'].filter(mode=>payments.includes(mode as 'cash'|'points')));
 }
});
test('either room mode can fail softly without overwriting cards, prior native offers or per-mode coverage',async t=>{
 for(const failed of ['cash','points'] as const){
  const f=hyattFixture(t);await f.route();f.hooks.response=readyHyattInitialResponse;const modes:string[]=[];
  f.host.hyattRoomQuotes=async r=>{modes.push(r.query.payments[0]!);return r.query.payments[0]===failed?emptyHyattRoomQuotes(r,'timeout'):readyHyattRoomQuotes(r);};
  const result=await f.search(combined);validateHotelResult(result,combined);const hotel=result.hotels[0]!;
  assert.deepEqual(modes,['cash','points']);assert.equal(hotel.offers!.filter(o=>o.publicPrice).length,2);assert.equal(hotel.offers!.filter(o=>o.nativePrice).length,failed==='cash'?2:4);assert.equal(hotel.roomsError,undefined);
  assert.match(hotel.roomsCoverage!,new RegExp(failed+': Room capture unavailable \\(hyatt-room-timeout\\)'));assert.match(hotel.roomsCoverage!,/1 distinct selected room\(s\)/);assert.match(hotel.roomsCoverage!,failed==='cash'?/points room TWIN:/ : /cash room KING:/);
  assert.equal(hotel.paymentCoverage![failed].status,'available');assert.equal(hotel.paymentCoverage![failed].failureCount,1);assert.match(hotel.paymentCoverage![failed].detail!,/hyatt-room-timeout/);assert.equal(hotelJSON(result).partialFailures.length,0);
 }
});
test('both soft failures retain both finite reasons and all cards',async t=>{
 const f=hyattFixture(t);await f.route();f.hooks.response=readyHyattInitialResponse;f.host.hyattRoomQuotes=async r=>emptyHyattRoomQuotes(r,r.query.payments[0]==='cash'?'timeout':'site-changed');
 const result=await f.search(combined);validateHotelResult(result,combined);const hotel=result.hotels[0]!;
 assert.equal(hotel.offers!.length,2);assert.equal(hotel.roomsError,'cash:hyatt-room-timeout; points:hyatt-room-site-changed');assert.match(hotel.roomsCoverage!,/0 distinct selected room\(s\)/);assert.equal(result.paymentCoverage!.cash.failureCount,1);assert.equal(result.paymentCoverage!.points.failureCount,1);
});
test('each room mode gets a fresh deadline and the first timeout cannot cancel the next mode',async t=>{
 const f=hyattFixture(t);await f.route();f.hooks.response=readyHyattInitialResponse;t.mock.timers.enable({apis:['setTimeout']});const signals:AbortSignal[]=[];
 f.host.hyattRoomQuotes=async(r,signal)=>{
  signals.push(signal);assert.equal(signal.aborted,false);t.mock.timers.tick(59999);assert.equal(signal.aborted,false);t.mock.timers.tick(1);assert.equal(signal.aborted,true);return emptyHyattRoomQuotes(r,'cancelled');
 };
 const result=await f.search(combined);validateHotelResult(result,combined);assert.equal(signals.length,2);assert.notEqual(signals[0],signals[1]);assert.equal(f.events.filter(e=>e==='close').length,4);assert.equal(result.hotels[0]!.roomsError,'cash:hyatt-room-timeout; points:hyatt-room-timeout');
});
test('fatal cancellation or cleanup in either mode discards partial success and stops remaining modes',async t=>{
 for(const failureMode of ['cash','points'] as const)for(const status of ['cancelled','cleanup-failed'] as const){
  const f=hyattFixture(t);await f.route();f.hooks.response=readyHyattInitialResponse;const modes:string[]=[];
  f.host.hyattRoomQuotes=async r=>{const mode=r.query.payments[0]!;modes.push(mode);return mode===failureMode?emptyHyattRoomQuotes(r,status):readyHyattRoomQuotes(r);};
  await assert.rejects(f.search(combined),{code:status==='cancelled'?'HOTEL_SEARCH_CANCELLED':'HOTEL_CLEANUP_FAILED'});assert.deepEqual(modes,failureMode==='cash'?['cash']:['cash','points']);assert.equal(f.events.at(-1),'close');
 }
});
test('caller abort or failed host close between room modes prevents the points request',async t=>{
 for(const cancel of [true,false]){
  const f=hyattFixture(t);await f.route();f.hooks.response=readyHyattInitialResponse;const controller=new AbortController(),modes:string[]=[];let closes=0;
  f.host.hyattRoomQuotes=async r=>{modes.push(r.query.payments[0]!);return readyHyattRoomQuotes(r);};
  f.host.close=async()=>{f.events.push('close');if(++closes===3){if(cancel)controller.abort();else throw new HotelHostError('cleanup-failed');}};
  await assert.rejects(searchHyattOrdinary(combined,{}, {sessions:f.sessions,hostFactory:f.hostFactory,signal:controller.signal}),{code:cancel?'HOTEL_SEARCH_CANCELLED':'HOTEL_CLEANUP_FAILED'});assert.deepEqual(modes,['cash']);
 }
});
test('empty and adversarial mixed-only award lists retain cards and never establish no availability',async t=>{
 const f=hyattFixture(t);await f.route();f.hooks.response=readyHyattInitialResponse;f.host.hyattRoomQuotes=async r=>r.query.payments[0]==='cash'?emptyHyattRoomSelection(r):mixedOnlyHyattRoomSelection(r);
 const result=await f.search(combined);validateHotelResult(result,combined);const hotel=result.hotels[0]!;
 assert.equal(hotel.offers!.length,2);assert.equal(hotel.roomsError,undefined);assert.match(hotel.roomsCoverage!,/0 distinct selected room\(s\)/);assert.match(hotel.roomsCoverage!,/cash: Room enrichment: 0 selected/);assert.match(hotel.roomsCoverage!,/points: Room enrichment: 0 selected/);
 assert.match(result.paymentCoverage!.points.detail!,/availability remains unverified/);assert.doesNotMatch(result.coverage,/sold out|no availability|reconciled stay summaries/);
});
test('cash lists without summaries do not imply reconciled cash while successful points summaries remain explicit',async t=>{
 const f=hyattFixture(t);await f.route();f.hooks.response=readyHyattInitialResponse;
 f.host.hyattRoomQuotes=async r=>{const result=readyHyattRoomQuotes(r);if(r.query.payments[0]==='cash'){for(const quote of result.page!.quotes){quote.summary=null;quote.summaryStatus='denied';}result.page!.coverage.summariesSucceeded=0;result.page!.coverage.summariesFailed=2;}return result;};
 const result=await f.search(combined);validateHotelResult(result,combined);assert.equal(result.hotels[0]!.offers!.length,6);assert.doesNotMatch(result.paymentCoverage!.cash.detail!,/reconciled/);assert.match(result.paymentCoverage!.cash.detail!,/stay summaries unverified/);assert.match(result.paymentCoverage!.points.detail!,/reconciled stay totals/);assert.match(result.hotels[0]!.roomsCoverage!,/denied 2/);
});
test('ordinary CLI help and source descriptions include points and automatic room enrichment',()=>{
 for(const args of [['--help'],['sources']]){
  const execution=spawnSync(process.execPath,['--import','tsx','packages/hotel-harness/src/cli.ts',...args],{encoding:'utf8'});assert.equal(execution.status,0,execution.stderr);
  assert.match(execution.stdout,/Hyatt|hyatt/);assert.match(execution.stdout,/World of Hyatt points/);assert.match(execution.stdout,/automatic bounded room quotes/);assert.match(execution.stdout,/mandatory-charge completeness/);assert.doesNotMatch(execution.stdout,/Points are not attempted|Public USD cash only/);
 }
});

test('ordinary two-room combined orchestration carries count through both captures and reconciled quotes',async t=>{
 const f=hyattFixture(t);await f.route();const calls:string[]=[];
 f.hooks.response=r=>{assert.equal(r.query.rooms,2);assert.equal(r.query.adults,2);calls.push('card-'+(r.query.payment??'cash'));return readyHyattInitialResponse(r);};
 f.host.hyattRoomQuotes=async r=>{assert.equal(r.query.rooms,2);assert.equal(r.query.adults,2);calls.push('room-'+r.query.payments[0]);return readyHyattRoomQuotes(r);};
 const query={...combined,occupancy:[{adults:2,childAges:[]},{adults:2,childAges:[]}]},result=await f.search(query);validateHotelResult(result,query);
 assert.deepEqual(calls,['card-cash','card-points','room-cash']);assert.equal(result.hotels[0]!.offers!.length,6);
 assert.ok(result.hotels[0]!.offers!.filter(o=>o.publicPrice||o.nativePrice?.surface==='room-list').every(o=>o.scope.unit==='unverified'));
 const summaries=result.hotels[0]!.offers!.filter(o=>o.nativePrice?.surface==='room-summary');assert.equal(summaries.length,2);assert.equal(result.paymentCoverage!.points.status,'unsupported');assert.equal(result.hotels[0]!.paymentCoverage!.points.status,'unsupported');assert.match(result.paymentCoverage!.points.detail!,/one-room points search/);assert.match(result.paymentCoverage!.points.detail!,/must not be multiplied/);assert.ok(summaries.every(o=>o.rooms[0]!.quantity===2&&o.nativePrice!.amountBasis==='derived-per-room-times-quantity'));
 assert.match(renderHotels(result,{}),/USD 330.00 × 2 = USD 660.00/);assert.equal(f.events.at(-1),'close');
});

// Four synthetic hotels deliberately disagree between nightly-card order and
// the displayed distance/name order. No provider or browser is contacted.
function fourHotels(request:HyattPublicPriceRequest){
 const response=readyHyattInitialResponse(request);
 assert.ok('initialData' in response&&response.initialData);const data=response.initialData,base=data.properties[0]!;
 data.properties=['Andaz Miami','Dream Miami','Hyatt Centric Brickell','Zeta Cheapest'].map((name,index)=>({...base,name,code:['hyatt-miads','hyatt-miaaa','hyatt-miabb','hyatt-miacc'][index]!,amount:index===3?1:200+index}));
 data.candidateCount=4;data.scannedCount=4;data.rejections=[];return response;
}
function fourHotelResult(){
 const request:HyattPublicPriceRequest={action:'search-hyatt-public-prices-v1',source:'hyatt',profile:hyattQuery.profile,scanLimit:40,query:{destination:hyattQuery.destination,checkIn:hyattQuery.checkIn,checkOut:hyattQuery.checkOut,adults:2,rooms:1,payment:'cash'}};
 const response=fourHotels(request);return normalizeHyattInitialPrices(response.initialData!,hyattQuery,{});
}
test('enrichment selects inside the displayed limit, shares brand/name filtering, and never mutates the capture',()=>{
 const result=fourHotelResult(),snapshot=structuredClone(result),all=new Set(result.hotels.map(hotel=>hotel.code));
 assert.deepEqual(filterHotels(result,{limit:3}).map(h=>h.name),['Andaz Miami','Dream Miami','Hyatt Centric Brickell']);
 assert.equal(selectHyattRoomCandidates(result,all,{limit:3})[0]!.code,'hyatt-miads');
 assert.equal(selectHyattRoomCandidates(result,new Set(['hyatt-miaaa','hyatt-miacc']),{limit:3})[0]!.code,'hyatt-miaaa');
 assert.deepEqual(selectHyattRoomCandidates(result,new Set(['hyatt-miacc']),{limit:3}),[]);
 assert.deepEqual(result,snapshot);
 result.hotels[0]!.name='Miami';result.hotels[0]!.brand='Andaz';
 assert.deepEqual(selectHyattRoomCandidates(result,all,{name:'Andaz Miami',brand:'Andaz',limit:3}),filterHotels(result,{name:'Andaz Miami',brand:'Andaz',limit:3}));
 // Keep the no-scan projection's existing brand-aware display ordering too.
 delete result.scan;
 assert.equal(filterHotels(result,{name:'Andaz Miami',limit:1})[0]!.code,'hyatt-miads');
});
test('provisional budget selection never uses hotels with only excluded offers or mismatched names',()=>{
 const result=fourHotelResult(),all=new Set(result.hotels.map(hotel=>hotel.code)),criteria={limit:3,budgets:{cash:{max:50}}};
 for(const hotel of result.hotels)hotel.offers![0]!.eligibility='over-budget';
 assert.deepEqual(selectHyattRoomCandidates(result,all,criteria),[]);
 result.hotels[3]!.offers![0]!.eligibility='budget-unverified';
 assert.equal(selectHyattRoomCandidates(result,all,criteria)[0]!.code,'hyatt-miacc');
 assert.deepEqual(selectHyattRoomCandidates(result,all,{...criteria,name:'Andaz'}),[]);
 result.hotels[3]!.offers!.push({...result.hotels[3]!.offers![0]!,eligibility:'under-budget'});
 assert.equal(selectHyattRoomCandidates(result,all,criteria)[0]!.code,'hyatt-miacc');
});
test('ordinary limit-three enrichment fetches one displayed property in both modes, never the cheapest fourth card',async t=>{
 const f=hyattFixture(t);await f.route();f.hooks.response=fourHotels;
 const calls:{code:string;payment:string}[]=[];
 f.host.hyattRoomQuotes=async request=>{calls.push({code:request.query.spiritCode,payment:request.query.payments[0]!});return readyHyattRoomQuotes(request);};
 const result=await f.search(combined,{limit:3});validateHotelResult(result,combined);
 assert.deepEqual(calls,[{code:'miads',payment:'cash'},{code:'miads',payment:'points'}]);
 assert.ok(hotelJSON(result,{limit:3}).hotels.some(h=>h.code==='hyatt-miads'&&h.offers?.some(o=>o.nativePrice)));
 assert.match(result.coverage,/first displayed hotel.*not a cheapest-price claim/);
});
test('provisional points enrichment preserves a verified over-budget exclusion',async t=>{
 const f=hyattFixture(t);await f.route();f.hooks.response=readyHyattInitialResponse;let calls=0;
 f.host.hyattRoomQuotes=async request=>{calls++;return readyHyattRoomQuotes(request);};
 const query={...hyattQuery,payments:['points'] as 'points'[]};
 const result=await f.search(query,{budgets:{points:{program:'World of Hyatt',max:100}}});
 validateHotelResult(result,query);assert.equal(calls,1);assert.equal(hotelJSON(result).hotels.length,0);
 assert.ok(result.hotels[0]!.offers!.some(offer=>offer.eligibility==='over-budget'));
 assert.match(result.coverage,/provisional selection.*budget eligibility remains unverified/);
});

test('provisional selection evaluates requested payment alternatives independently using budget eligibility',()=>{
 const result=fourHotelResult();result.hotels=result.hotels.slice(0,1);result.query={...result.query,payments:['cash','points']};
 const hotel=result.hotels[0]!,base=hotel.offers![0]!,safe=new Set([hotel.code]);
 const criteria={budgets:{cash:{min:50,max:100},points:{program:'World of Hyatt',max:70000}}};
 // Exercise the selector contract with a known stay cash alternative and an
 // unresolved reward alternative; initial Hyatt cards do not claim these totals.
 const cash:HotelOffer={...structuredClone(base),scope:{...base.scope,unit:'all_rooms_stay'},cash:{...base.cash!,total:200,mandatoryCharges:'verified'}};
 delete cash.publicPrice;
 const points:HotelOffer={...structuredClone(base),payment:'points',points:{program:'World of Hyatt',amount:21000}};
 delete points.cash;delete points.publicPrice;
 cash.eligibility=offerEligibility(cash,criteria);points.eligibility=offerEligibility(points,criteria);
 assert.equal(cash.eligibility,'over-budget');assert.equal(points.eligibility,'budget-unverified');
 for(const offers of [[cash,points],[points,cash]]){
  hotel.offers=offers;const before=structuredClone(result);
  assert.equal(selectHyattRoomCandidates(result,safe,criteria)[0],hotel);
  assert.deepEqual(result,before,'selection does not relabel or reorder alternatives');
 }
 // Unknown eligibility for an unrequested payment cannot authorize enrichment.
 result.query.payments=['cash'];assert.deepEqual(selectHyattRoomCandidates(result,safe,criteria),[]);
 result.query.payments=['cash','points'];
 const low:HotelOffer={...structuredClone(cash),cash:{...cash.cash!,total:10}};low.eligibility=offerEligibility(low,criteria);
 assert.equal(low.eligibility,'under-budget');hotel.offers=[cash,low];
 assert.deepEqual(selectHyattRoomCandidates(result,safe,criteria),[]);
});
test('ordinary Hyatt search rejects scanLimit zero before any host activity',async t=>{
 const f=hyattFixture(t);await f.route();
 await assert.rejects(f.search(hyattQuery,{scanLimit:0}),{code:'INVALID_SEARCH'});
 assert.deepEqual(f.events,[]);assert.deepEqual(f.accountEvents,[]);
});
