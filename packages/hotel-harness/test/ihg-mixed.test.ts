import {ihgPriceFixture,ihgQuery} from './fixtures/ihg-price.js';
import { hotelProvider } from '../src/providers/index.js';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import type { IhgPriceResult } from '../../browser-extension/src/hotel/providers/ihg/protocol.js';
import { renderComparison,type HotelComparisonResult } from '../src/comparison.js';
import { aggregatePaymentCoverage,offerEligibility,renderOffers } from '../src/offers.js';
import { normalizeIhgHotel } from '../src/providers/ihg/normalize.js';
import { parsePayments } from '../src/request.js';
import { hotelJSON,renderHotels } from '../src/search.js';
import type { HotelOption,HotelQuery,SearchCriteria } from '../src/types.js';
import { resultFixture } from './fixtures/result.js';

const query=ihgQuery,fixture=ihgPriceFixture;
const observed=JSON.parse(fs.readFileSync(new URL('./fixtures/ihg-points-cash-reward.json',import.meta.url),'utf8'));
const reward=(value:any)=>value.hotels[0].rewards.offers[0];
function property(value=fixture(),q=query,criteria:SearchCriteria={}):HotelOption {
 return normalizeIhgHotel(q,value as IhgPriceResult,criteria);
}

test('observed native Points & Cash totals and all six distinct splits survive parsing and normalization',()=>{
 const hotel=property(),mixed=hotel.offers!.filter(offer=>offer.payment==='cash_points');
 assert.equal(hotel.offers.filter(o=>o.payment==='cash_points').length,6);assert.equal(hotel.paymentCoverage.cash_points.status,'available');
 assert.equal(hotel.offers.find(o=>o.payment==='cash')?.cash?.total,240);assert.equal(hotel.offers.find(o=>o.payment==='points')?.points?.amount,41000);
 assert.deepEqual(mixed.map(offer=>[offer.points?.amount,offer.cash?.amount]),[[37000,38],[33000,66],[29000,90],[25000,110],[21000,130],[11000,176]]);
 assert.equal(new Set(mixed.map(offer=>offer.id)).size,6);
 for(const [i,offer] of mixed.entries()){
  const native=observed.rewardNights.pointsCash.options[i];
  assert.equal(offer.mixed?.depositId,native.depositId);assert.equal(offer.mixed?.purchaseConsent,native.consent);
  assert.equal(offer.mixed?.cashRefundRules,observed.rewardNights.pointsCash.nonRefundable);
  assert.equal(offer.mixed?.pointsRefundRules,observed.cancellation.description);
  assert.equal(offer.mixed?.pointsPurchased,native.totalPointsPurchased);assert.equal(offer.mixed?.pointsRedeemed,41000);
  assert.equal(offer.cash?.total,undefined);assert.equal(offer.cash?.mandatoryCharges,'unverified');
  assert.equal(offer.scope.unit,'all_rooms_stay');assert.equal(offer.mixed?.splitCoverage,'one-of-multiple');
  assert.equal(offer.cancellation.refundable,undefined);assert.equal(offer.mixed?.reservationRefundable,true);assert.equal(offer.mixed?.cashPurchaseRefundable,false);
 }

});
test('missing or empty mixed blocks stay unverified even when pure points were checked',()=>{
 for(const block of [undefined,null,{}, {options:[]}, {nonRefundable:observed.rewardNights.pointsCash.nonRefundable}]){
  const value=fixture();reward(value).pointsCash=block==null?null:{...block,options:block.options??[],invalid:false};
  const hotel=property(value);assert.equal(hotel.offers.some(o=>o.payment==='cash_points'),false);
  assert.equal(Object.hasOwn(hotel,'pointsChecked'),false);assert.equal(hotel.paymentCoverage?.cash_points.status,'unverified');
  assert.equal(hotel.offers.find(o=>o.payment==='points')?.points?.amount,41000);
 }
});
test('malformed mixed options invalidate only their room mixed capture, preserving cash and pure points',()=>{
 const edits:((value:any)=>void)[]=[
  value=>{reward(value).pointsCash.options[0].daily[0].stayDate='2026-11-24';},
  value=>{reward(value).pointsCash.options[0].daily[0].points++;},
  value=>{reward(value).pointsCash.options[0].daily[0].points=-1;},
  value=>{reward(value).pointsCash.options[0].averageDailyPoints=1;},
  value=>{reward(value).pointsCash.options[0].totalPoints=37000.5;},
  value=>{reward(value).pointsCash.options[0].currency='EUR';},
  value=>{reward(value).pointsCash.options[0].totalCash=-1;},
  value=>{reward(value).pointsCash.options[0].averageDailyCash=20;},
  value=>{reward(value).pointsCash.options[0].totalPointsPurchased=1;},
  value=>{reward(value).pointsCash.options[0].totalPointsRedeemed=41001;},
  value=>{reward(value).pointsCash.options[0].consent='';},
  value=>{reward(value).pointsCash.options[0].consent='x'.repeat(8193);},
  value=>{reward(value).pointsCash.nonRefundable=undefined;},
  value=>{reward(value).cancellation='';},
  value=>{reward(value).pointsCash.options[0].depositId='x'.repeat(129);},
  value=>{reward(value).pointsCash.options[0].depositId=undefined;},
  value=>{reward(value).pointsCash.options[1].depositId=reward(value).pointsCash.options[0].depositId;},
  value=>{reward(value).pointsCash.options='not-an-array';},
 ];
 for(const edit of edits){const value=fixture();edit(value);const hotel=property(value);
  assert.equal(hotel.offers.some(o=>o.payment==='cash_points'),false);assert.equal(hotel.paymentCoverage.cash_points.status,'error');
  assert.equal(hotel.offers.find(o=>o.payment==='cash')?.cash?.total,240);assert.equal(hotel.offers.find(o=>o.payment==='points')?.points?.amount,41000);
  assert.equal(hotel.paymentCoverage?.cash_points.status,'error');assert.match(hotel.paymentCoverage?.cash_points.detail??'',/could not be verified/);
 }
});
test('missing pure-points prerequisite cannot verify mixed amounts and does not erase cash',()=>{
 const value=fixture();reward(value).pointsOnly=null;
 const hotel=property(value);assert.equal(hotel.paymentCoverage.cash_points.status,'error');assert.equal(hotel.offers.find(o=>o.payment==='cash')?.cash?.total,240);
 assert.equal(hotel.offers!.some(offer=>offer.payment==='cash_points'),false);
});
test('option limits apply per native reward offer and per room; split identities are scoped to rate plan',()=>{
 const value=fixture(),r=reward(value),template=structuredClone(r.pointsCash.options[0]);
 r.pointsCash.options=Array.from({length:20},(_,i)=>({...structuredClone(template),depositId:'OPTION'+i}));
 assert.equal(property(value).offers.filter(o=>o.payment==='cash_points').length,20);
 r.pointsCash.options.push({...structuredClone(template),depositId:'EXCESS'});
 assert.equal(property(value).paymentCoverage.cash_points.status,'error');
 r.pointsCash.options.pop();
 for(let i=1;i<5;i++){const code='REWARD'+i;value.hotels[0]!.rewards.offers.push({...structuredClone(r),rateCode:code});}
 const full=property(value);assert.equal(full.offers.filter(o=>o.payment==='cash_points').length,100);
 assert.equal(new Set(full.offers!.filter(offer=>offer.payment==='cash_points').map(offer=>offer.id)).size,100);
 value.hotels[0]!.rewards.offers.push({...structuredClone(r),rateCode:'EXCESS'});
 const overflow=property(value);assert.equal(overflow.offers.some(o=>o.payment==='cash_points'),false);assert.equal(overflow.paymentCoverage.cash_points.status,'error');assert.equal(overflow.offers.find(o=>o.payment==='points')?.points?.amount,41000);
 const duplicate=fixture();duplicate.hotels[0]!.rewards.offers.push(structuredClone(reward(duplicate)));assert.equal(property(duplicate).paymentCoverage.cash_points.status,'error');
});
test('cash-only ignores malformed unrequested mixed fields, and mixed-only IHG requests are supported',()=>{
 const value=fixture();reward(value).pointsCash.options='broken';
 const q={...query,payments:['cash'] as HotelQuery['payments']},hotel=property(value,q);
 assert.equal(hotel.offers.some(o=>o.payment==='cash_points'),false);assert.equal(hotel.paymentCoverage.cash_points.status,'not-requested');
 assert.equal(hotel.offers!.length,1);assert.equal(hotel.paymentCoverage?.cash_points.status,'not-requested');
 const onlyMixed={...query,payments:['cash_points'] as HotelQuery['payments']};assert.doesNotThrow(()=>hotelProvider('ihg').assertQuerySupported(onlyMixed));
 assert.deepEqual(parsePayments(),['cash','points']);
 const mixed=property(fixture(),onlyMixed);assert.equal(mixed.offers!.length,6);assert.ok(mixed.offers!.every(offer=>offer.payment==='cash_points'));
 assert.throws(()=>hotelProvider('ihg').assertQuerySupported({...onlyMixed,occupancy:[...query.occupancy,...query.occupancy]}),{code:'OCCUPANCY_UNSUPPORTED'});
});
test('mixed cash budgets remain unverified while exact program points budgets select actual splits',()=>{
 const hotel=property(),only={...query,payments:['cash_points'] as HotelQuery['payments']};
 const cashCriteria={budgets:{cash:{max:1000}}};const cashBound=property(fixture(),only,cashCriteria).offers;assert.ok(cashBound.every(offer=>offerEligibility(offer,cashCriteria)==='budget-unverified'));
 const pointsBound=property(fixture(),only,{budgets:{points:{program:'IHG One Rewards',max:25000}}}).offers;
 assert.deepEqual(pointsBound.filter(offer=>offerEligibility(offer,{budgets:{points:{program:'IHG One Rewards',max:25000}}})==='eligible').map(offer=>offer.points?.amount),[25000,21000,11000]);
 const wrongCriteria={budgets:{points:{program:'Hilton Honors',max:999999}}};const wrongProgram=property(fixture(),only,wrongCriteria).offers;assert.ok(wrongProgram.every(offer=>offerEligibility(offer,wrongCriteria)==='budget-unverified'));
});
test('mixed coverage retains partial room failures at hotel and aggregate levels',()=>{
 const value=fixture(),bad=structuredClone(reward(value));
 bad.roomCode='BAD';bad.roomName='Second room';bad.pointsCash.nonRefundable='';
 value.hotels[0]!.rewards.offers.push(bad);
 const hotel=property(value);assert.equal(hotel.paymentCoverage?.cash_points.status,'available');assert.equal(hotel.paymentCoverage?.cash_points.failureCount,1);
 const coverage=aggregatePaymentCoverage(query,[hotel]);assert.equal(coverage.cash_points.status,'available');assert.equal(coverage.cash_points.failureCount,1);assert.match(coverage.cash_points.detail??'',/Partial failure/);
});

test('single and comparison output preserve all selected splits and separate cancellation from nonrefundable cash purchase',()=>{
 const q={...query,payments:['cash_points'] as HotelQuery['payments']},hotel=property(fixture(),q);
 const result=resultFixture(q,[hotel],hotel.roomsCapturedAt!);
 const stay={checkIn:q.checkIn,checkOut:q.checkOut};
 const comparison:HotelComparisonResult={version:1,capturedAt:result.capturedAt,request:{targets:[{source:q.source,profile:q.profile}],destination:q.destination,occupancy:q.occupancy,currency:q.currency,payments:q.payments,stays:stay,criteria:{roomLimit:1}},plannedStays:[stay],attemptedStays:[stay],outcomes:[{query:q,status:'success',result}],coverage:'Synthetic comparison.'};
 assert.equal(hotelJSON(result,{roomLimit:1}).hotels[0]?.offers?.length,6);
 for(const text of [renderHotels(result,{roomLimit:1}),renderComparison(comparison),renderOffers(hotel.offers!).join('\n')]){
  assert.match(text,/37,000 IHG One Rewards points \+ USD 38.00 cash purchase/);assert.match(text,/cash purchase non-refundable/);
  assert.match(text,/reservation cancellation: refundable subject to terms/);assert.match(text,/additional reward-stay cash fees unverified/);
  assert.match(text,/reward applicability unverified/);assert.match(text,/This point purchase fee is non-refundable/);
  assert.doesNotMatch(text,/I migrate|199998|USD 38.00 total with taxes/);
  assert.equal((text.match(/This point purchase fee is non-refundable/g)??[]).length,1,'shared native terms are displayed once per room/rate');
 }
});

test('mixed failures remain sticky across later valid rewards while pure points still select independently',()=>{
 for(const kind of ['pure-points','mixed'] as const)for(const failedFirst of [true,false]){
  const value=fixture(),bad=reward(value),good=structuredClone(bad);good.rateCode='GOOD';
  if(kind==='pure-points')bad.pointsOnly.totalPoints++;
  else bad.pointsCash.options[0].totalCash++;
  value.hotels[0]!.rewards.offers=failedFirst?[bad,good]:[good,bad];
  const before=structuredClone(value),hotel=property(value);
  assert.equal(hotel.paymentCoverage.cash_points.status,'error');
  assert.equal(hotel.paymentCoverage.cash_points.failureCount,1);
  assert.equal(hotel.offers.some(offer=>offer.payment==='cash_points'),false);
  assert.equal(hotel.offers.find(offer=>offer.payment==='cash')?.cash?.total,240);
  assert.equal(hotel.offers.find(offer=>offer.payment==='points')?.points?.amount,41000);
  if(kind==='pure-points')assert.equal(hotel.offers.find(offer=>offer.payment==='points')?.rateCode,'GOOD');
  assert.deepEqual(value,before,'normalization never mutates native evidence');
 }
});
