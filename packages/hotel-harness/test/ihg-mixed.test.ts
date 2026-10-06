import { assertProviderQuerySupported } from '../src/search.js';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import type { IhgPriceResult } from '../../browser-extension/src/hotel/providers/ihg/protocol.js';
import { renderComparison,type HotelComparisonResult } from '../src/comparison.js';
import { aggregatePaymentCoverage,renderOffers } from '../src/offers.js';
import { normalizeIhgHotel } from '../src/providers/ihg/normalize.js';
import type { IhgHotelEvidence } from '../src/providers/ihg/offers.js';
import { normalizeHotelOffers,paymentCoverage } from '../src/providers/ihg/offers.js';
import { validateRooms } from '../src/providers/ihg/quotes.js';
import { parsePayments } from '../src/request.js';
import { hotelJSON,renderHotels } from '../src/search.js';
import type { HotelOption,HotelQuery } from '../src/types.js';
import { publicIhgHotel,resultFixture } from './fixtures/result.js';

// Actual reward fields captured from the native one-room/two-adult response on
// 2026-09-14. The surrounding room/cash fixture is synthetic regression data.
// No account identity, consent action or booking request is part of this fixture.
const observed=JSON.parse(fs.readFileSync(new URL('./fixtures/ihg-points-cash-reward.json',import.meta.url),'utf8'));
const query:HotelQuery={source:'ihg',profile:'synthetic',destination:'Miami',checkIn:'2026-11-23',checkOut:'2026-11-25',occupancy:[{adults:2,childAges:[]}],currency:'USD',payments:['cash','points','cash_points']};
function fixture():any {
 return {kind:'hotel-ihg-prices-v1',status:'complete',phase:'completed',observedAt:Date.parse('2026-09-14T00:04:47Z'),resolvedDestination:'Miami',candidateHotels:1,scannedHotels:1,scanLimit:1,
  hotels:[{code:'TEST1',name:'Synthetic IHG hotel',brand:'Holiday Inn',address:'Miami',availability:'OPEN',distanceKm:null,rating:null,roomLink:'https://www.ihg.com/observed-room',
   quotes:[{roomCode:'KING',roomName:'1 King Standard',description:'',rateCode:'FLEX',rateName:'Best Flexible',averageNightlyBase:100,averageNightlyWithFees:100,averageNightlyWithTaxes:120,stayTotalWithTaxes:240,refundable:true,memberRate:false,cancellation:null,cancellationDeadline:null,charges:[{name:'Taxes',kind:'TAX',stayAmount:40,includedInBase:false,rules:[]}]}],
   rewards:{summary:{status:'captured',reasons:[]},fees:[{name:'Resort facilities fee',description:'Reward applicability has not been verified',values:['25'],currency:'USD',frequency:'PER_NIGHT',unit:null,computation:null,paidAtHotel:null}],offers:[{roomCode:'KING',roomName:'1 King Standard',description:'',rateCode:'IVANI',rateName:'REWARD NIGHTS',refundable:observed.isRefundable,cancellation:observed.cancellation.description,cancellationDeadline:observed.cancellation.deadline?.dateTime??null,pointsOnly:structuredClone(observed.rewardNights.pointsOnly),pointsCash:{...structuredClone(observed.rewardNights.pointsCash),invalid:false}}]}}],rewardSummary:{status:'captured',reasons:[]}};
}
const reward=(value:any)=>value.hotels[0].rewards.offers[0];
function property(value=fixture(),q=query):IhgHotelEvidence & {offers:HotelOption['offers'];paymentCoverage:HotelOption['paymentCoverage']} {
 return normalizeIhgHotel(q,value as IhgPriceResult);
}

test('observed native Points & Cash totals and all six distinct splits survive parsing and normalization',()=>{
 const hotel=property(),room=hotel.rooms![0]!,mixed=hotel.offers!.filter(offer=>offer.payment==='cash_points');
 assert.equal(room.cashPoints?.length,6);assert.equal(room.cashPointsCoverage?.status,'available');
 assert.equal(room.cashRefundable?.stayTotalWithTaxes,240);assert.equal(room.points?.totalPoints,41000);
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
 validateRooms(hotel.rooms!,'USD',query);
});
test('missing or empty mixed blocks stay unverified even when pure points were checked',()=>{
 for(const block of [undefined,null,{}, {options:[]}, {nonRefundable:observed.rewardNights.pointsCash.nonRefundable}]){
  const value=fixture();reward(value).pointsCash=block==null?null:{...block,options:block.options??[],invalid:false};
  const hotel=property(value);assert.equal(hotel.rooms![0]!.cashPoints,undefined);
  assert.equal(hotel.pointsChecked,false);assert.equal(hotel.paymentCoverage?.cash_points.status,'unverified');
  assert.equal(hotel.rooms![0]!.points?.totalPoints,41000);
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
 for(const edit of edits){const value=fixture();edit(value);const hotel=property(value),room=hotel.rooms![0]!;
  assert.equal(room.cashPoints,undefined);assert.equal(room.cashPointsCoverage?.status,'error');
  assert.equal(room.cashRefundable?.stayTotalWithTaxes,240);assert.equal(room.points?.totalPoints,41000);
  assert.equal(hotel.paymentCoverage?.cash_points.status,'error');assert.match(hotel.paymentCoverage?.cash_points.detail??'',/could not be verified/);
 }
});
test('missing pure-points prerequisite cannot verify mixed amounts and does not erase cash',()=>{
 const value=fixture();reward(value).pointsOnly=null;
 const hotel=property(value);assert.equal(hotel.rooms![0]!.cashPointsCoverage?.status,'error');assert.equal(hotel.rooms![0]!.cashRefundable?.stayTotalWithTaxes,240);
 assert.equal(hotel.offers!.some(offer=>offer.payment==='cash_points'),false);
});
test('option limits apply per native reward offer and per room; split identities are scoped to rate plan',()=>{
 const value=fixture(),r=reward(value),template=structuredClone(r.pointsCash.options[0]);
 r.pointsCash.options=Array.from({length:20},(_,i)=>({...structuredClone(template),depositId:'OPTION'+i}));
 assert.equal(property(value).rooms![0]!.cashPoints?.length,20);
 r.pointsCash.options.push({...structuredClone(template),depositId:'EXCESS'});
 assert.equal(property(value).rooms![0]!.cashPointsCoverage?.status,'error');
 r.pointsCash.options.pop();
 for(let i=1;i<5;i++){const code='REWARD'+i;value.hotels[0].rewards.offers.push({...structuredClone(r),rateCode:code});}
 const full=property(value);assert.equal(full.rooms![0]!.cashPoints?.length,100);validateRooms(full.rooms!,'USD',query);
 assert.equal(new Set(full.offers!.filter(offer=>offer.payment==='cash_points').map(offer=>offer.id)).size,100);
 value.hotels[0].rewards.offers.push({...structuredClone(r),rateCode:'EXCESS'});
 const overflow=property(value);assert.equal(overflow.rooms![0]!.cashPoints,undefined);assert.equal(overflow.rooms![0]!.cashPointsCoverage?.status,'error');assert.equal(overflow.rooms![0]!.points?.totalPoints,41000);
 const duplicate=fixture();duplicate.hotels[0].rewards.offers.push(structuredClone(reward(duplicate)));assert.equal(property(duplicate).rooms![0]!.cashPointsCoverage?.status,'error');
});
test('cash-only ignores malformed unrequested mixed fields, and mixed-only IHG requests are supported',()=>{
 const value=fixture();reward(value).pointsCash.options='broken';
 const q={...query,payments:['cash'] as HotelQuery['payments']},hotel=property(value,q);
 assert.equal(hotel.rooms![0]!.cashPoints,undefined);assert.equal(hotel.rooms![0]!.cashPointsCoverage,undefined);
 assert.equal(hotel.offers!.length,1);assert.equal(hotel.paymentCoverage?.cash_points.status,'not-requested');
 const onlyMixed={...query,payments:['cash_points'] as HotelQuery['payments']};assert.doesNotThrow(()=>assertProviderQuerySupported(onlyMixed));
 assert.deepEqual(parsePayments(),['cash','points']);
 const mixed=property(fixture(),onlyMixed);assert.equal(mixed.offers!.length,6);assert.ok(mixed.offers!.every(offer=>offer.payment==='cash_points'));
 assert.throws(()=>assertProviderQuerySupported({...onlyMixed,occupancy:[...query.occupancy,...query.occupancy]}),{code:'OCCUPANCY_UNSUPPORTED'});
});
test('mixed cash budgets remain unverified while exact program points budgets select actual splits',()=>{
 const hotel=property(),only={...query,payments:['cash_points'] as HotelQuery['payments']};
 const cashBound=normalizeHotelOffers(only,hotel,{budgets:{cash:{max:1000}}});assert.ok(cashBound.every(offer=>offer.eligibility==='budget-unverified'));
 const pointsBound=normalizeHotelOffers(only,hotel,{budgets:{points:{program:'IHG One Rewards',max:25000}}});
 assert.deepEqual(pointsBound.filter(offer=>offer.eligibility==='eligible').map(offer=>offer.points?.amount),[25000,21000,11000]);
 const wrongProgram=normalizeHotelOffers(only,hotel,{budgets:{points:{program:'Hilton Honors',max:999999}}});assert.ok(wrongProgram.every(offer=>offer.eligibility==='budget-unverified'));
});
test('mixed coverage retains partial room failures at hotel and aggregate levels',()=>{
 const value=fixture(),bad=structuredClone(reward(value));
 bad.roomCode='BAD';bad.roomName='Second room';bad.pointsCash.nonRefundable='';
 value.hotels[0].rewards.offers.push(bad);
 const hotel=property(value);assert.equal(hotel.paymentCoverage?.cash_points.status,'available');assert.equal(hotel.paymentCoverage?.cash_points.failureCount,1);
 const coverage=aggregatePaymentCoverage(query,[publicIhgHotel(hotel)]);assert.equal(coverage.cash_points.status,'available');assert.equal(coverage.cash_points.failureCount,1);assert.match(coverage.cash_points.detail??'',/Partial failure/);
});

test('single and comparison output preserve all selected splits and separate cancellation from nonrefundable cash purchase',()=>{
 const hotel=property(),q={...query,payments:['cash_points'] as HotelQuery['payments']};hotel.offers=normalizeHotelOffers(q,hotel);hotel.paymentCoverage=paymentCoverage(q,hotel);
 const result=resultFixture(q,[publicIhgHotel(hotel)],hotel.roomsCapturedAt!);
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
