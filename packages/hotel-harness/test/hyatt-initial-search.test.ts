import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {hyattPublicPricesMatch,type HyattPublicPriceRequest,type HyattPublicPriceResult} from '../../browser-extension/src/hotel/hyatt-public-price-protocol.js';
import {normalizeHyattPublicPrices} from '../src/hyatt-public-search.js';
import {validateOffer,renderOffer} from '../src/offers.js';
import {validateUnattestedHotelResult,renderHotels,hotelJSON} from '../src/search.js';
import {HotelError} from '../src/errors.js';
import type {HotelQuery} from '../src/types.js';
import {hyattQuery as query,hyattFixture,readyHyattInitialResponse} from './fixtures/hyatt-public.js';
const request:HyattPublicPriceRequest={source:'hyatt',profile:query.profile,action:'search-hyatt-public-prices-v1',query:{destination:query.destination,checkIn:query.checkIn,checkOut:query.checkOut,adults:2},scanLimit:40};
const initial=(req=request):HyattPublicPriceResult=>readyHyattInitialResponse(req);
test('initial data becomes ordinary nightly offers with stable identity and separate numeric alternative amounts',()=>{
 const response=initial();assert.ok(hyattPublicPricesMatch(response,request));const result=normalizeHyattPublicPrices(response,query);
 validateUnattestedHotelResult(result,query);assert.equal(result.version,6);assert.equal(result.hotels[0]!.code,'hyatt-miads');const offer=result.hotels[0]!.offers![0]!;
 assert.equal(offer.cash!.amount,155.17);assert.equal(offer.cash!.total,undefined);assert.equal(offer.publicPrice!.nightlyIncludingFeesBeforeTaxes,200.17);assert.equal(offer.publicPrice!.nightlyAfterTax,228.2);
 assert.deepEqual(offer.cash!.charges,[]);assert.deepEqual(offer.cash!.feeInformation,[]);assert.equal(offer.cash!.mandatoryCharges,'unverified');assert.equal(offer.points,undefined);assert.equal(offer.mixed,undefined);assert.deepEqual(offer.cancellation,{});assert.deepEqual(offer.rooms,[]);
 assert.equal(result.paymentCoverage!.points.status,'not-requested');assert.equal(result.scan!.scannedHotels,2);assert.equal(result.scan!.pricedHotels,1);assert.match(result.coverage,/initial data/);
 const json=hotelJSON(result);assert.equal(json.hotels[0]!.offers![0]!.publicPrice!.nightlyAfterTax,228.2);
});
test('text renders fee-inclusive and after-tax search figures without adding them or inventing stay totals',()=>{
 const result=normalizeHyattPublicPrices(initial(),query),text=renderHotels(result,{});
 assert.match(text,/USD 155.17 per room\/night, from average/);assert.match(text,/including fees before taxes: USD 200.17/);assert.match(text,/after tax: USD 228.20/);
 assert.match(text,/alternative nightly search figures/);assert.match(text,/final stay total.*unverified/);assert.doesNotMatch(text,/USD 684.60|USD 583.54|refundable|member rate/i);
});
test('alternative amounts do not satisfy whole-stay budgets or change legacy fee inclusion semantics',()=>{
 const result=normalizeHyattPublicPrices(initial(),query,{budgets:{cash:{max:1000}}}),offer=result.hotels[0]!.offers![0]!;
 assert.equal(offer.eligibility,'budget-unverified');assert.equal(result.scan!.budgetUnverifiedOffers,1);assert.equal(hotelJSON(result).hotels.length,0);
 assert.equal(offer.cash!.taxesIncluded,'unverified');assert.equal(offer.cash!.feesIncluded,'unverified');
});
test('alternative nightly fields require initial-data provenance and bounded positive numbers',()=>{
 const offer=normalizeHyattPublicPrices(initial(),query).hotels[0]!.offers![0]!;
 for(const value of [NaN,Infinity,-1,0,100000,'228.2',undefined]){
  const changed=structuredClone(offer);(changed.publicPrice as any).nightlyAfterTax=value;assert.throws(()=>validateOffer(changed,query),HotelError);
 }
 for(const unitSource of ['card','list-legend'] as const){const changed=structuredClone(offer);changed.publicPrice!.unitSource=unitSource;assert.throws(()=>validateOffer(changed,query),HotelError);}
 const noFigures=structuredClone(offer);delete noFigures.publicPrice!.nightlyAfterTax;delete noFigures.publicPrice!.nightlyIncludingFeesBeforeTaxes;validateOffer(noFigures,query);assert.doesNotMatch(renderOffer(noFigures),/Provider-reported nightly/);
});
test('ordinary source route proves the selected account around initial-data retrieval without credentials',async t=>{
 const f=hyattFixture(t);await f.route();f.hooks.response=initial;const result=await f.search();
 assert.equal(result.hotels[0]!.offers![0]!.publicPrice!.unitSource,'initial-props');assert.equal(result.accountContext,'identity-verified');assert.deepEqual(f.accountEvents,['wait','proof','close','wait','proof','close']);assert.deepEqual(f.events,['wait','public','close']);assert.equal(fs.readFileSync(path.join(f.bridge,'account.json'),'utf8'),'not-an-account');
});
test('initial proof failure reports the missing page context without suggesting login',async t=>{
 const f=hyattFixture(t);await f.route();f.hooks.response=req=>{
  const value=initial(req);if(!('initialData' in value)||!value.initialData)throw Error('fixture');
  value.status='query-unverified';value.initialData.status='query-unverified';value.initialData.properties=[];value.initialData.scannedCount=0;value.initialData.rejections=[];value.initialData.proof.occupancy='mismatch';
  value.diagnostic={stage:'price-read',reason:'query-proof',elapsedMs:400,stageElapsedMs:100,settlingState:null,read:null};return value;
 };
 await assert.rejects(f.search(),error=>{
  assert.ok(error instanceof HotelError);assert.equal(error.code,'HYATT_PUBLIC_PROOF_UNVERIFIED');assert.match(error.message,/occupancy mismatch/);assert.doesNotMatch(error.message,/auth login|saved password|Guests:/);
  const artifact=error.message.match(/Public-price diagnostic: (.+)$/)?.[1];assert.ok(artifact);t.after(()=>fs.rmSync(path.dirname(artifact),{recursive:true,force:true}));return true;
 });
});
test('points-only initial capture preserves denomination, nightly scope and its own timestamp',async t=>{
 const pointsQuery:HotelQuery={...query,payments:['points']},pointsRequest:HyattPublicPriceRequest={...request,query:{...request.query,payment:'points'}};
 const response=initial(pointsRequest),result=normalizeHyattPublicPrices(response,pointsQuery),offer=result.hotels[0]!.offers![0]!;
 validateUnattestedHotelResult(result,pointsQuery);assert.deepEqual(offer.points,{program:'World of Hyatt',amount:21000});assert.equal(offer.cash,undefined);assert.equal(offer.mixed,undefined);
 assert.deepEqual(offer.publicPrice,{source:'hyatt',payment:'points',paymentModeProof:'verified',unitSource:'initial-props',modifier:'from'});assert.deepEqual(offer.rooms,[]);assert.deepEqual(offer.cancellation,{});assert.equal(offer.scope.unit,'per_room_night');
 assert.ok('initialData' in response&&response.initialData);assert.equal(offer.capturedAt,new Date(response.initialData.observedAt).toISOString());assert.equal(result.capturedAt,offer.capturedAt);assert.equal(result.hotels[0]!.roomsCapturedAt,offer.capturedAt);
 assert.equal(result.paymentCoverage!.cash.status,'not-requested');assert.equal(result.paymentCoverage!.points.status,'available');assert.match(result.coverage,/points mode.*World of Hyatt points denomination verified/);
 const text=renderHotels(result,{});assert.match(text,/21,000 World of Hyatt points per room\/night, from/);assert.match(text,/stay total and additional cash fees unverified/);assert.match(text,/cancellation.*unverified/);assert.doesNotMatch(text,/USD 21,000|63,000|after tax:/);
 const f=hyattFixture(t);await f.route();f.hooks.response=initial;const ordinary=await f.search(pointsQuery);assert.deepEqual(f.events,['wait','public','close']);assert.equal(ordinary.hotels[0]!.offers![0]!.points!.amount,21000);
});
test('nightly points cannot satisfy whole-stay points or cash budgets',()=>{
 const pointsQuery:HotelQuery={...query,payments:['points']},pointsRequest:HyattPublicPriceRequest={...request,query:{...request.query,payment:'points'}};
 for(const budgets of [{points:{program:'World of Hyatt',max:100000}},{cash:{max:10000}}]){
  const result=normalizeHyattPublicPrices(initial(pointsRequest),pointsQuery,{budgets});
  assert.equal(result.hotels[0]!.offers![0]!.eligibility,'budget-unverified');assert.equal(result.scan!.budgetUnverifiedOffers,1);assert.equal(result.scan!.eligibleHotels,0);assert.deepEqual(hotelJSON(result).hotels,[]);
 }
});
test('initial normalizer requires a matching single-payment capture and proof',()=>{
 const pointsQuery:HotelQuery={...query,payments:['points']},pointsRequest:HyattPublicPriceRequest={...request,query:{...request.query,payment:'points'}};
 assert.throws(()=>normalizeHyattPublicPrices(initial(),pointsQuery),{code:'UNEXPECTED_RESPONSE'});
 assert.throws(()=>normalizeHyattPublicPrices(initial(pointsRequest),query),{code:'UNEXPECTED_RESPONSE'});
 assert.throws(()=>normalizeHyattPublicPrices(initial(),{...query,payments:['cash','points']}),{code:'UNEXPECTED_RESPONSE'});
 for(const key of ['paymentMode','denomination'] as const){
  const response=initial(pointsRequest);if(!('initialData' in response)||!response.initialData)throw Error('fixture');response.initialData.proof[key]='mismatch';
  assert.throws(()=>normalizeHyattPublicPrices(response,pointsQuery),{code:'UNEXPECTED_RESPONSE'});
 }
});
