import test from 'node:test';
import assert from 'node:assert/strict';
import {hyattRoomQuotesMatch} from '../../browser-extension/src/hotel/hyatt-room-quotes-protocol.js';
import {hyattRoomRequest,hyattRoomPaymentCoverage,normalizeHyattRoomQuotes,selectHyattRoomCandidates} from '../src/hyatt-room-quotes.js';
import {normalizeHyattPublicPrices} from '../src/hyatt-public-search.js';
import {validateOffer,offerEligibility,projectOffers,renderOffers} from '../src/offers.js';
import {hotelJSON,renderHotels,validateUnattestedHotelResult} from '../src/search.js';
import type {HotelOffer,HotelQuery} from '../src/types.js';
import {hyattQuery,readyHyattInitialResponse} from './fixtures/hyatt-public.js';
import {readyHyattRoomQuotes} from './fixtures/hyatt-room-quotes.js';

const query:HotelQuery={...hyattQuery,payments:['cash','points']};
function sample(q=query){
 const cardRequest={source:'hyatt' as const,profile:q.profile,action:'search-hyatt-public-prices-v1' as const,query:{destination:q.destination,checkIn:q.checkIn,checkOut:q.checkOut,adults:q.occupancy[0]!.adults,...(q.occupancy.length===2?{rooms:2}:{})},scanLimit:40};
 const result=normalizeHyattPublicPrices(readyHyattInitialResponse(cardRequest),{...q,payments:['cash']});result.query=structuredClone(q);
 const hotel=result.hotels[0]!,captures=q.payments.map(payment=>{
  const singleQuery={...q,payments:[payment]},request=hyattRoomRequest(singleQuery,hotel.code),wire=readyHyattRoomQuotes(request);assert.ok(hyattRoomQuotesMatch(wire,request));
  const normalized=normalizeHyattRoomQuotes(wire,singleQuery,hotel,{},'2026-09-17T12:00:00Z');hotel.offers!.push(...normalized.offers);return {singleQuery,request,wire,...normalized};
 });
 hotel.roomsCoverage=captures.map(capture=>capture.coverage).join(' ');
 validateUnattestedHotelResult(result,q);return {result,hotel,captures,...captures[0]!,offers:captures.flatMap(capture=>capture.offers)};
}

test('harness room requests and source-shaped fixtures refuse a combined room query',()=>{
 assert.throws(()=>hyattRoomRequest(query,'hyatt-miads'),{code:'INVALID_SEARCH'});
 const request=hyattRoomRequest({...query,payments:['cash']},'hyatt-miads');request.query.payments=['cash','points'];assert.throws(()=>readyHyattRoomQuotes(request),/single-payment request/);
 const {captures}=sample();assert.deepEqual(captures.map(c=>c.wire.page!.list!.context.rateFilter),['standard','woh']);
 assert.ok(captures[0]!.wire.page!.list!.rooms[0]!.plans.every(plan=>plan.ratePlanCategory==='CASH'));assert.ok(captures[1]!.wire.page!.list!.rooms[0]!.plans.every(plan=>plan.ratePlanCategory==='POINTS'));
});

test('native room offers retain source scopes, six distinct alternatives and honest cash completeness',()=>{
 const {offers,result}=sample();assert.equal(offers.length,6);assert.equal(result.hotels[0]!.offers!.length,7);
 const list=offers.find(o=>o.rateCode==='FLEX'&&o.nativePrice!.surface==='room-list')!,summary=offers.find(o=>o.rateCode==='FLEX'&&o.nativePrice!.surface==='room-summary')!;
 assert.equal(list.cash!.amount,100);assert.equal(list.cash!.taxesIncluded,'unverified');assert.equal(list.scope.unit,'per_room_night');assert.equal(list.nativePrice!.providerAmountBasis,'per_room_night');
 assert.equal(summary.cash!.amount,330);assert.equal(summary.scope.unit,'all_rooms_stay');assert.equal(summary.nativePrice!.providerAmountBasis,'per_room_stay');assert.equal(summary.cash!.taxesIncluded,'included');assert.equal(summary.cash!.feesIncluded,'unverified');
 assert.deepEqual(summary.cash!.charges,[{name:'State and local taxes / fees',kind:'TAXES_AND_FEES',stayAmount:30,amountScope:'all_rooms_stay',includedInStayTotal:true,rules:[]}]);
 for(const offer of offers){assert.equal(offer.cash?.total,undefined);assert.equal(offer.cash?.mandatoryCharges,'unverified');assert.equal(offer.nativePrice!.responseQueryEcho,'unverified');assert.equal(offer.nativePrice!.rateAudience,'unverified');assert.equal(offer.publicPrice,undefined);assert.equal(offer.rooms[0]!.quantity,1);}
 const award=offers.find(o=>o.payment==='points'&&o.nativePrice!.surface==='room-summary')!;
 assert.equal(award.points!.amount,63000);assert.equal(award.cash!.amount,undefined);assert.equal(award.nativeTerms!.mealPlan,null);
 assert.equal(summary.cancellation.refundable,undefined);assert.equal(summary.cancellation.deadline,undefined);assert.equal(offers.find(o=>o.rateCode==='PREPAY')!.cancellation.refundable,false);
});
test('null pure-points wire currency preserves dated stay points without inventing cash amounts or zero fees',()=>{
 const {captures,hotel,result}=sample(),award=captures[1]!,wireSummary=award.wire.page!.quotes[0]!.summary!;
 assert.equal(wireSummary.currencyCode,null);assert.equal(wireSummary.hotelCurrencyCode,null);assert.equal(wireSummary.totalBeforeTax,null);assert.equal(wireSummary.totalTax,null);assert.equal(wireSummary.totalAfterTax,null);
 assert.equal(captures[0]!.wire.page!.quotes[0]!.summary!.currencyCode,'USD');assert.equal(captures[0]!.wire.page!.quotes[0]!.summary!.hotelCurrencyCode,'USD');
 const normalized=normalizeHyattRoomQuotes(award.wire,award.singleQuery,hotel),summary=normalized.offers.find(offer=>offer.nativePrice!.surface==='room-summary')!;
 assert.deepEqual(summary.points,{program:'World of Hyatt',amount:63000});assert.equal(summary.scope.unit,'all_rooms_stay');assert.equal(summary.scope.checkIn,query.checkIn);assert.equal(summary.scope.checkOut,query.checkOut);
 // USD remains the requested quote context, not provider cash metadata or proof
 // that an award's taxes/fees are zero. Both cash amount fields stay absent.
 assert.equal(award.singleQuery.currency,'USD');assert.deepEqual(summary.cash,{currency:'USD',taxesIncluded:'unverified',feesIncluded:'unverified',mandatoryCharges:'unverified',charges:[],feeInformation:[]});
 assert.equal(Object.hasOwn(summary.cash!,'amount'),false);assert.equal(Object.hasOwn(summary.cash!,'total'),false);
 assert.equal(offerEligibility(summary,{budgets:{points:{program:'World of Hyatt',max:63000}}}),'eligible');assert.equal(offerEligibility(summary,{budgets:{cash:{max:0}}}),'budget-unverified');
 validateOffer(summary,award.singleQuery);validateUnattestedHotelResult(result,query);
 const text=renderOffers([summary]).join('\n');assert.match(text,/63,000 World of Hyatt points per room\/stay/);assert.match(text,/additional cash fees unverified/);assert.doesNotMatch(text,/USD 0\.00|zero fees|no fees/i);
});
test('summary failures preserve valid selected nightly quotes and finite per-status coverage',()=>{
 const {wire,hotel,request,singleQuery,captures}=sample();wire.page!.quotes[0]!.summary=null;wire.page!.quotes[0]!.summaryStatus='denied';wire.page!.quotes[1]!.summary=null;wire.page!.quotes[1]!.summaryStatus='budget-skipped';
 wire.page!.coverage={summariesSelected:2,summariesAttempted:1,summariesSucceeded:0,summariesFailed:1,truncated:false};
 assert.ok(hyattRoomQuotesMatch(wire,request));const normalized=normalizeHyattRoomQuotes(wire,singleQuery,hotel);
 assert.equal(normalized.offers.length,2);assert.ok(normalized.offers.every(o=>o.nativePrice!.surface==='room-list'));assert.match(normalized.coverage,/denied 1; budget-skipped 1/);
 assert.doesNotMatch(hyattRoomPaymentCoverage(query,normalized.offers).cash.detail!,/reconciled/);
 const award=captures[1]!,pointPlan=award.wire.page!.list!.rooms[0]!.plans[0]!;pointPlan.points=null;pointPlan.rate=21000;
 assert.throws(()=>normalizeHyattRoomQuotes(award.wire,award.singleQuery,hotel),{code:'UNEXPECTED_RESPONSE'});
});
test('independent wire validation rejects corrupt arithmetic, dates and claimed proof before normalization',()=>{
 const changes:((wire:any)=>void)[]=[
  w=>{w.page.quotes[0].summary.totalAfterTax=331;},w=>{w.page.quotes[0].summary.totalBeforeTax=null;},
  w=>{w.page.quotes[0].summary.nightly[0].rate=99.999;},w=>{w.page.quotes[0].summary.nightly[0].date=w.page.quotes[0].summary.nightly[1].date;},
  w=>{w.page.quotes[0].summary.nightly.pop();},w=>{w.page.quotes[0].summary.taxes[0].amount=29;},
  w=>{w.page.quotes[0].summary.mandatoryChargeCompleteness='complete';},
  w=>{w.page.quotes[0].summary.responseQueryEcho='verified';},w=>{w.page.list.context.spiritCode='other';},w=>{w.page.list.rooms[0].plans[0].rateFlags=['MEMBER_DISCOUNT'];}
 ];
 const {hotel,wire,singleQuery,captures}=sample();for(const change of changes){const value=structuredClone(wire);change(value);assert.throws(()=>normalizeHyattRoomQuotes(value,singleQuery,hotel),{code:'UNEXPECTED_RESPONSE'});}
 const award=captures[1]!;award.wire.page!.quotes[0]!.summary!.totalPoints=62000;assert.throws(()=>normalizeHyattRoomQuotes(award.wire,award.singleQuery,hotel),{code:'UNEXPECTED_RESPONSE'});
 const cents=structuredClone(wire),summary=cents.page!.quotes[0]!.summary!;
 summary.nightly.forEach(row=>{row.rate=0.1+0.2;});summary.totalBeforeTax=0.9;summary.totalTax=0.09;summary.totalAfterTax=0.99;summary.taxes[0]!.amount=0.09;
 assert.equal(normalizeHyattRoomQuotes(cents,singleQuery,hotel).offers.find(o=>o.rateCode==='FLEX'&&o.nativePrice!.surface==='room-summary')!.cash!.amount,0.99);
});
test('native offer validator rejects cross-provider, completeness, scope, policy and fee promotions',()=>{
 const {offers}=sample(),summary=offers.find(o=>o.nativePrice!.surface==='room-summary'&&o.payment==='cash')!;
 const changes:((offer:any)=>void)[]=[o=>{o.nativePrice.source='hilton';},o=>{o.nativePrice.responseQueryEcho='verified';},o=>{o.nativePrice.providerAmountBasis='per_room_night';},o=>{o.scope.unit='per_room_night';},o=>{o.cash.total=330;},o=>{o.cash.mandatoryCharges='verified';},o=>{o.cash.feesIncluded='included';},o=>{o.cash.charges[0].kind='TAX';},o=>{o.cash.charges[0].includedInStayTotal=false;},o=>{o.cancellation.refundable=true;},o=>{o.cancellation.refundable=false;},o=>{o.cancellation.deadline='2026-11-21';},o=>{o.rooms[0].quantity=2;},o=>{o.publicPrice={source:'hyatt'};},o=>{delete o.nativeTerms;}];
 for(const change of changes){const offer=structuredClone(summary);change(offer);assert.throws(()=>validateOffer(offer,query),{code:'SITE_CHANGED'});}
 assert.throws(()=>validateOffer(summary,{...query,source:'ihg'}),{code:'SITE_CHANGED'});
 const legacy:any=structuredClone(summary);delete legacy.nativePrice;delete legacy.nativeTerms;assert.throws(()=>validateOffer(legacy,{...query,source:'ihg'}),{code:'SITE_CHANGED'});
 const noRefund=structuredClone(summary);noRefund.cancellation={description:' NO REFUND ',refundable:false};validateOffer(noRefund,query);
 noRefund.cancellation.description='NO REFUND after cancellation cutoff';assert.throws(()=>validateOffer(noRefund,query),{code:'SITE_CHANGED'});
});
test('result validator pins property, unique offer identity and the six-native/two-card bounds',()=>{
 const {result}=sample();
 for(const mutate of [(r:any)=>{r.hotels[0].offers[1].nativePrice.propertyCode='wrong';},(r:any)=>{r.hotels[0].offers[1].id=r.hotels[0].offers[0].id;},(r:any)=>{const extra=structuredClone(r.hotels[0].offers[1]);extra.id='extra';r.hotels[0].offers.push(extra);},(r:any)=>{const extra=structuredClone(r.hotels[0].offers[0]);extra.id='extra-card';r.hotels[0].offers.push(extra);}]){
  const copy=structuredClone(result);mutate(copy);assert.throws(()=>validateUnattestedHotelResult(copy,query),{code:'SITE_CHANGED'});
 }
});
test('cash budgets stay unknown, dated points budgets work without assuming cash fees are zero',()=>{
 const {offers}=sample(),cash=offers.find(o=>o.payment==='cash'&&o.nativePrice!.surface==='room-summary')!,points=offers.find(o=>o.payment==='points'&&o.nativePrice!.surface==='room-summary')!;
 assert.equal(offerEligibility(cash,{budgets:{cash:{max:1000}}}),'budget-unverified');assert.equal(offerEligibility(points,{budgets:{points:{program:'World of Hyatt',max:63000}}}),'eligible');assert.equal(offerEligibility(points,{budgets:{points:{program:'World of Hyatt',max:62000}}}),'over-budget');
 assert.equal(offerEligibility(points,{budgets:{points:{program:'World of Hyatt',max:100000},cash:{max:1000}}}),'budget-unverified');
 assert.equal(offerEligibility(offers.find(o=>o.payment==='points'&&o.nativePrice!.surface==='room-list')!,{budgets:{points:{program:'World of Hyatt',max:100000}}}),'budget-unverified');
});
test('normal human projection surfaces distinct policies and summaries before roomless cards',()=>{
 const {result,hotel}=sample(),projected=projectOffers(hotel.offers!,query,2);
 assert.equal(projected.length,3);assert.ok(projected.every(o=>o.nativePrice!.surface==='room-summary'));assert.equal(hotel.offers!.length,7);
 const text=renderOffers(projected).join('\n');assert.match(text,/Cancel by 11:59 PM hotel time two days before arrival/);assert.match(text,/NO REFUND/);assert.match(text,/USD 330.00/);assert.match(text,/Source taxes-and-fees — State and local taxes \/ fees/);assert.match(text,/included in quoted after-tax stay amount/);assert.match(text,/mandatory-charge completeness unverified/);assert.match(text,/63,000 World of Hyatt points per room\/stay/);
 assert.equal(hotelJSON(result).hotels[0]!.offers!.filter(o=>o.nativePrice).length,3);assert.match(renderHotels(result,{}),/Cancellation policy:/);
 const limited=hotelJSON(result,{roomLimit:1}).hotels[0]!.offers!;assert.equal(limited.length,2);assert.ok(limited.every(o=>o.payment==='cash'));assert.equal(new Set(projected.map(o=>o.rooms[0]!.code)).size,2);
});
test('candidate selection uses verified codes, filters and leading payment order',()=>{
 const {result,hotel}=sample();hotel.offers=hotel.offers!.filter(o=>o.publicPrice);
 const copy=(code:string,name:string,amount:number)=>({...structuredClone(hotel),code,name,offers:hotel.offers!.map(o=>({...o,cash:{...o.cash!,amount}}))});
 result.hotels=[copy('hyatt-bravo','Match B',80),copy('hyatt-alpha','Match A',80),copy('hyatt-cheap','Other',10),copy('hyatt-deadbeef01234567','Match Hash',1)];
 const safe=new Set(result.hotels.map(h=>h.code));assert.equal(selectHyattRoomCandidates(result,safe,{name:'match',limit:10})[0]!.code,'hyatt-alpha');assert.equal(selectHyattRoomCandidates(result,safe,{brand:'Hyatt'}).length,0);assert.equal(selectHyattRoomCandidates(result,new Set(),{}).length,0);
 result.query={...query,payments:['points']};for(const [i,h]of result.hotels.entries())h.offers=h.offers!.map(o=>({...o,payment:'points' as const,points:{program:'World of Hyatt',amount:(4-i)*10000}}));
 assert.equal(selectHyattRoomCandidates(result,safe,{name:'match'})[0]!.code,'hyatt-alpha');
});

test('two identical rooms keep raw amounts but derive reconciled summaries and every tax exactly once',()=>{
 const q={...query,payments:['cash'] as HotelQuery['payments'],occupancy:[{adults:2,childAges:[]},{adults:2,childAges:[]}]},s=sample(q);
 const cash=s.offers.find(o=>o.rateCode==='FLEX'&&o.nativePrice!.surface==='room-summary')!,list=s.offers.find(o=>o.rateCode==='FLEX'&&o.nativePrice!.surface==='room-list')!;
 assert.equal(s.wire.page!.quotes[0]!.summary!.totalAfterTax,330);assert.equal(cash.cash!.amount,660);assert.equal(cash.cash!.charges[0]!.stayAmount,60);assert.equal(cash.rooms[0]!.quantity,2);assert.equal(cash.scope.unit,'all_rooms_stay');
 assert.equal(cash.nativePrice!.amountBasis,'derived-per-room-times-quantity');assert.equal(cash.nativePrice!.providerPerRoomCash,330);assert.equal(cash.nativePrice!.providerPerRoomTaxTotal,30);assert.deepEqual(cash.nativePrice!.providerPerRoomTaxes,[{name:'State and local taxes / fees',amount:30}]);
 assert.equal(list.cash!.amount,100);assert.equal(list.scope.unit,'unverified');assert.equal(list.nativePrice!.amountBasis,'unverified');assert.equal(list.nativePrice!.providerAmountBasis,'unverified');
 assert.equal(s.hotel.offers![0]!.scope.unit,'unverified');assert.equal(s.hotel.offers![0]!.cash!.amount,155.17);
 assert.equal(offerEligibility(cash,{budgets:{cash:{max:1000}}}),'budget-unverified');assert.equal(offerEligibility(list,{budgets:{points:{program:'World of Hyatt',max:100000}}}),'budget-unverified');
 const text=renderOffers([cash,list,s.hotel.offers![0]!]).join('\n');assert.match(text,/USD 330.00 × 2 = USD 660.00/);assert.match(text,/for 2 rooms\/stay, derived/);assert.match(text,/price unit unverified/);assert.match(s.coverage,/not cheapest or best/);
 validateUnattestedHotelResult(s.result,q);
});
test('two-room offers reject missing or contradictory derivation, charges, quantity and units',()=>{
 const q={...query,payments:['cash'] as HotelQuery['payments'],occupancy:[{adults:2,childAges:[]},{adults:2,childAges:[]}]},s=sample(q),cash=s.offers.find(o=>o.rateCode==='FLEX'&&o.nativePrice!.surface==='room-summary')!;
 for(const mutate of [(o:any)=>{delete o.nativePrice.providerPerRoomCash;},(o:any)=>{o.nativePrice.amountBasis='provider-per-room';},(o:any)=>{o.nativePrice.providerPerRoomCash=331;},(o:any)=>{o.nativePrice.providerPerRoomPoints=0;},(o:any)=>{o.cash.amount*=2;},(o:any)=>{o.cash.charges[0].stayAmount=30;},(o:any)=>{o.nativePrice.providerPerRoomTaxTotal=29;},(o:any)=>{o.nativePrice.providerPerRoomTaxes[0].name='Another tax';},(o:any)=>{o.rooms[0].quantity=1;},(o:any)=>{o.scope.unit='per_room_night';}]){const bad=structuredClone(cash);mutate(bad);assert.throws(()=>validateOffer(bad,q),{code:'SITE_CHANGED'});}
 const one=sample().offers.find(o=>o.nativePrice!.surface==='room-summary')!;one.nativePrice!.providerPerRoomCash=330;assert.throws(()=>validateOffer(one,query),{code:'SITE_CHANGED'});
 const list=s.offers.find(o=>o.nativePrice!.surface==='room-list')!;list.scope.unit='per_room_night';assert.throws(()=>validateOffer(list,q),{code:'SITE_CHANGED'});
 for(const occupancy of [[{adults:2,childAges:[]},{adults:3,childAges:[]}],[{adults:2,childAges:[]},{adults:2,childAges:[8]}],Array.from({length:3},()=>({adults:2,childAges:[]}))])assert.throws(()=>hyattRoomRequest({...q,payments:['cash'],occupancy},'hyatt-miarm'),{code:'INVALID_SEARCH'});
 const wrong=structuredClone(s.wire);wrong.page!.list!.context.numRooms=1;assert.throws(()=>normalizeHyattRoomQuotes(wrong,s.singleQuery,s.hotel),{code:'UNEXPECTED_RESPONSE'});
});

test('derived multiplicands reject unsafe numbers and null tax rows without inventing award cash',()=>{
 const q={...query,payments:['cash'] as HotelQuery['payments'],occupancy:[{adults:2,childAges:[]},{adults:2,childAges:[]}]},s=sample(q),cash=s.offers.find(o=>o.rateCode==='FLEX'&&o.nativePrice!.surface==='room-summary')!,points=sample().offers.find(o=>o.payment==='points'&&o.nativePrice!.surface==='room-summary')!;
 for(const value of [NaN,Infinity,Number.MAX_SAFE_INTEGER,330.001,-1]){const bad=structuredClone(cash);bad.nativePrice!.providerPerRoomCash=value;assert.throws(()=>validateOffer(bad,q),{code:'SITE_CHANGED'});}
 const nullRow=structuredClone(cash);nullRow.nativePrice!.providerPerRoomTaxes=[null as any];assert.throws(()=>validateOffer(nullRow,q),{code:'SITE_CHANGED'});
 const inventedCash=structuredClone(points);inventedCash.cash!.amount=0;inventedCash.cash!.taxesIncluded='included';assert.throws(()=>validateOffer(inventedCash,query),{code:'SITE_CHANGED'});
});

test('two-room points never become normalized award inventory or available coverage',()=>{
 const q={...query,occupancy:[{adults:2,childAges:[]},{adults:2,childAges:[]}]};
 for(const payments of [['points'],['cash','points']] as HotelQuery['payments'][])assert.throws(()=>hyattRoomRequest({...q,payments},'hyatt-miarm'),{code:'INVALID_SEARCH'});
 const point=structuredClone(sample().offers.find(o=>o.payment==='points'&&o.nativePrice!.surface==='room-summary')!);
 point.rooms[0]!.quantity=2;point.scope.occupancy=structuredClone(q.occupancy);point.points!.amount*=2;point.nativePrice!.amountBasis='derived-per-room-times-quantity';
 assert.throws(()=>validateOffer(point,q),{code:'SITE_CHANGED'});
 const coverage=hyattRoomPaymentCoverage(q,[point]);assert.equal(coverage.points.status,'unsupported');assert.match(coverage.points.detail!,/one-room points search/);
});
