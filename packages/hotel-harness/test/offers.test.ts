import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderComparison,type HotelComparisonResult } from '../src/comparison.js';
import { offerEligibility,rankHotels,renderOffer,validateOffer } from '../src/offers.js';
import type { IhgHotelEvidence } from '../src/providers/ihg/offers.js';
import { normalizeHotelOffers,paymentCoverage } from '../src/providers/ihg/offers.js';
import type { CashQuote } from '../src/providers/ihg/types.js';
import { filterHotels,hotelJSON,renderHotels } from '../src/search.js';
import type { HotelOffer,HotelQuery,HotelResult,SearchCriteria } from '../src/types.js';
import { publicIhgHotel,resultFixture } from './fixtures/result.js';
const query:HotelQuery={source:'ihg',profile:'synthetic',destination:'Miami',checkIn:'2099-11-23',checkOut:'2099-11-25',occupancy:[{adults:2,childAges:[]}],currency:'USD',payments:['cash','points']};
const cash:CashQuote={currency:'USD',rateCode:'FLEX',rateName:'Room only flexible',stayTotalWithTaxes:400,refundable:true,taxesIncluded:'included',feesIncluded:'included',charges:[],feeInformation:[]};
const hotel=(quote=cash):IhgHotelEvidence=>({code:'TEST1',name:'Example hotel',brand:'Holiday Inn',address:'Miami',currency:'USD',availability:'OPEN',priceBasis:'unverified',roomsCapturedAt:'2099-10-01T00:00:00Z',roomLink:'https://www.ihg.com/observed',scanned:true,pointsChecked:true,rooms:[{code:'KING',name:'King',description:'',currency:'USD',cashRefundable:quote,cashNonRefundable:{...cash,rateCode:'ADVANCE',rateName:'Room only advance',stayTotalWithTaxes:350,refundable:false},points:{rateCode:'REWARD',rateName:'Reward night',totalPoints:40000,averageNightlyPoints:20000,additionalCashCharges:'unverified',feeInformation:[]}}]});

test('legacy IHG normalization preserves native stay total, occupancy, fee inclusion and independent cancellation rates',()=>{
 const property=hotel({...cash,charges:[{name:'Resort fee',kind:'FEE',stayAmount:50,includedInStayTotal:true,rules:[]}]}),offers=normalizeHotelOffers(query,property);
 assert.equal(offers.length,3);assert.equal(offers[0]?.cash?.total,400);assert.equal(offers[1]?.cash?.total,350);
 assert.equal(offers[0]?.scope.unit,'all_rooms_stay');assert.deepEqual(offers[0]?.scope.occupancy,query.occupancy);
 assert.equal(offers[0]?.cancellation.refundable,true);assert.equal(offers[1]?.cancellation.refundable,false);
 assert.equal(offers[2]?.points?.program,'IHG One Rewards');assert.equal(offers[2]?.points?.amount,40000);
 assert.equal(offers[2]?.cash?.total,undefined);assert.equal(offers[2]?.cash?.mandatoryCharges,'unverified');
 assert.match(renderOffer(offers[2]!),/additional cash charges unverified/);
});
test('unknown mandatory fees and nightly amounts cannot satisfy all-room stay budgets',()=>{
 for(const quote of [{...cash,stayTotalWithTaxes:undefined,stayTotal:400,feesIncluded:'unverified' as const},{...cash,stayTotalWithTaxes:undefined,averageNightlyWithTaxes:200}]){
  const offer=normalizeHotelOffers(query,hotel(quote),{budgets:{cash:{max:500}}})[0]!;
  assert.equal(offer.cash?.total,undefined);assert.equal(offer.eligibility,'budget-unverified');
 }
 const native=normalizeHotelOffers(query,hotel({...cash,averageNightlyWithTaxes:240}))[0]!;
 assert.equal(native.cash?.total,400,'native total wins over nightly arithmetic');
 const wrongCurrency=hotel();wrongCurrency.rooms![0]!.currency='EUR';
 assert.throws(()=>normalizeHotelOffers(query,wrongCurrency),{code:'SITE_CHANGED'});
});
test('excluded mandatory fees are added once only with complete native coverage, unique IDs and all-room stay basis',()=>{
 const base:CashQuote={...cash,stayTotalWithTaxes:undefined,stayTotal:400,feesIncluded:'excluded',excludedChargeCoverage:'complete',charges:[{id:'resort',name:'Resort fee',kind:'FEE',stayAmount:50,amountScope:'all_rooms_stay',includedInStayTotal:false,rules:[]}]};
 const normalized=(quote:CashQuote)=>normalizeHotelOffers(query,hotel(quote))[0]!;
 assert.equal(normalized(base).cash?.total,450);
 assert.match(renderOffer(normalized(base)),/Resort fee: USD 50.00 per stay; excluded from provider stay amount; included in displayed total/);
 assert.equal(normalized({...base,excludedChargeCoverage:undefined}).cash?.total,undefined);
 assert.equal(normalized({...base,charges:[...base.charges,...base.charges]}).cash?.total,undefined);
 assert.equal(normalized({...base,charges:[{...base.charges[0]!,amountScope:undefined}]}).cash?.total,undefined);
 assert.equal(normalized({...cash,charges:[{...base.charges[0]!,includedInStayTotal:true}]}).cash?.total,400);
});
test('points budgets retain exact program units; mixed components and refund mechanisms are independently retained',()=>{
 const award=normalizeHotelOffers(query,hotel())[2]!;
 assert.equal(offerEligibility(award,{budgets:{points:{program:'IHG One Rewards',max:45000}}}),'eligible');
 assert.equal(offerEligibility(award,{budgets:{points:{program:'Hilton Honors',max:45000}}}),'budget-unverified');
 assert.equal(offerEligibility(award,{budgets:{cash:{max:0},points:{program:'IHG One Rewards',max:45000}}}),'budget-unverified');
 const mixed:HotelOffer={...award,id:'native-mixed',payment:'cash_points',productLabel:'IHG Points & Cash',points:{program:'IHG One Rewards',amount:20000},cash:{currency:'USD',amount:150,total:150,taxesIncluded:'included',feesIncluded:'included',mandatoryCharges:'verified',charges:[],feeInformation:[]},mixed:{mechanism:'Purchase additional points',cashRefundRules:'Points purchase is non-refundable',pointsRefundRules:'Points credited on eligible cancellation',splitCoverage:'one-of-multiple'}};
 validateOffer(mixed,query);
 assert.equal(offerEligibility(mixed,{budgets:{cash:{max:160},points:{program:'IHG One Rewards',max:25000}}}),'eligible');
 assert.equal(offerEligibility(mixed,{budgets:{cash:{max:140},points:{program:'IHG One Rewards',max:25000}}}),'over-budget');
 assert.equal(offerEligibility(mixed,{budgets:{cash:{max:160},points:{program:'IHG One Rewards',max:19000}}}),'over-budget');
 assert.throws(()=>validateOffer({...mixed,mixed:undefined},query),{code:'SITE_CHANGED'});
 assert.match(renderOffer(mixed),/one-of-multiple; cash: Points purchase is non-refundable/);
 assert.equal(normalizeHotelOffers({...query,payments:['cash_points']},hotel()).length,0,'separate cash/points offers must never be synthesized into mixed products');
});
test('payment coverage distinguishes available, unavailable, unsupported, error, unverified and not requested',()=>{
 const q={...query,payments:['cash','points','cash_points'] as HotelQuery['payments']},property=hotel();property.offers=normalizeHotelOffers(q,property);
 assert.equal(paymentCoverage(q,property).cash.status,'available');assert.equal(paymentCoverage(q,property).cash_points.status,'unverified');
 assert.equal(paymentCoverage({...q,payments:['cash']},property).points.status,'not-requested');
 property.offers=[];assert.equal(paymentCoverage(q,property).points.status,'checked-unavailable');
 property.pointsChecked=false;assert.equal(paymentCoverage(q,property).points.status,'unverified');
 property.pointsError='POINTS_DATA_UNVERIFIED';assert.equal(paymentCoverage(q,property).points.status,'error');
});
test('points-only ranks within its loyalty program and presentation cannot leak nonrequested or excluded sparse rates',()=>{
 const q={...query,payments:['points'] as HotelQuery['payments']},a=hotel(),b=hotel();
 a.code='HIGH';a.distanceKm=1;b.code='LOW';b.distanceKm=10;b.rooms![0]!.points!.totalPoints=20000;
 for(const property of [a,b])property.offers=normalizeHotelOffers(q,property);
 assert.equal(rankHotels([a,b].map(publicIhgHotel),q)[0]?.code,'LOW');
 const result=resultFixture(q,[a,b].map(publicIhgHotel),'2099-10-01T00:00:00Z');
 assert.equal(filterHotels(result,{limit:1})[0]?.code,'LOW');
 const projected=hotelJSON(result,{limit:1});assert.equal(Object.hasOwn(projected.hotels[0]!, 'rooms'),false);assert.equal(projected.hotels[0]?.offers?.length,1);assert.equal(projected.hotels[0]?.offers?.[0]?.payment,'points');
 assert.equal(a.rooms?.[0]?.cashRefundable?.stayTotalWithTaxes,400,'projection does not mutate native capture');
});


function resultWithOffers(q:HotelQuery,properties:IhgHotelEvidence[],criteria:SearchCriteria={}):HotelResult {
 for(const property of properties)property.offers=normalizeHotelOffers(q,property,criteria);
 return resultFixture(q,properties.map(publicIhgHotel),'2099-10-01T00:00:00Z');
}
function comparisonWithResult(result:HotelResult,criteria:SearchCriteria={}):HotelComparisonResult {
 const {query:q}=result,stay={checkIn:q.checkIn,checkOut:q.checkOut};
 return {version:1,capturedAt:result.capturedAt,request:{targets:[{source:q.source,profile:q.profile}],destination:q.destination,occupancy:q.occupancy,currency:q.currency,payments:q.payments,stays:stay,criteria},plannedStays:[stay],attemptedStays:[stay],outcomes:[{query:q,status:'success',result}],coverage:'Synthetic comparison projection regression.'};
}
test('display limits keep the cheapest eligible cash room visible after points-biased native ordering',()=>{
 const property=hotel(),base=property.rooms![0]!;
 property.rooms=Array.from({length:5},(_,index)=>({...structuredClone(base),code:'ROOM'+index,name:'Room '+index,
  cashRefundable:{...cash,stayTotalWithTaxes:800-index*50},cashNonRefundable:{...base.cashNonRefundable!,stayTotalWithTaxes:750-index*50}}));
 property.rooms.push({...structuredClone(base),code:'CHEAP',name:'Cash winner',points:undefined,
  cashRefundable:{...cash,stayTotalWithTaxes:240},cashNonRefundable:{...base.cashNonRefundable!,stayTotalWithTaxes:200}});
 property.distanceKm=20;
 const competing=hotel();competing.code='OTHER';competing.distanceKm=1;
 const result=resultWithOffers(query,[competing,property]),before=structuredClone(result);
 for(const roomLimit of [1,3]){
  const projected=hotelJSON(result,{limit:1,roomLimit});
  assert.equal(projected.hotels[0]?.code,property.code);
  const offers=projected.hotels[0]!.offers!;
  assert.ok(offers.every(offer=>property.offers!.includes(offer)),'projection returns original quoted alternatives without synthesizing a combination');
  assert.equal(offers[0]?.cash?.total,200);assert.equal(offers[0]?.rooms[0]?.code,'CHEAP');
  assert.deepEqual(offers.filter(offer=>offer.rooms[0]?.code==='CHEAP').map(offer=>offer.cancellation.refundable),[false,true]);
  assert.match(renderHotels(result,{limit:1,roomLimit}),/Cash winner \| cash \| USD 200.00 total/);
  assert.match(renderComparison(comparisonWithResult(result,{limit:1,roomLimit})),/Cash winner \| cash \| USD 200.00 total/);
 }
 assert.deepEqual(result,before,'ranking and projection leave the complete native capture unchanged');
});
test('points-only room display selects the lowest eligible native-program award before its room limit',()=>{
 const q={...query,payments:['points'] as HotelQuery['payments']},property=hotel(),base=property.rooms![0]!;
 property.rooms=[90000,40000,10000].map((amount,index)=>({...structuredClone(base),code:'POINTS'+index,name:'Award '+index,points:{...base.points!,totalPoints:amount,averageNightlyPoints:amount/2}}));
 const criteria:SearchCriteria={roomLimit:1,budgets:{points:{program:'IHG One Rewards',max:50000}}};
 const result=resultWithOffers(q,[property],criteria),before=structuredClone(result);
 const projected=hotelJSON(result,criteria),offers=projected.hotels[0]!.offers!;
 assert.equal(offers.length,1);assert.equal(offers[0]?.rooms[0]?.code,'POINTS2');assert.equal(offers[0]?.points?.amount,10000);
 assert.match(renderHotels(result,criteria),/Award 2 \| points \| 10,000 IHG One Rewards points/);
 assert.doesNotMatch(renderHotels(result,criteria),/Award 0|Award 1|cash \|/);
 assert.match(renderComparison(comparisonWithResult(result,criteria)),/Award 2 \| points \| 10,000 IHG One Rewards points/);
 assert.deepEqual(result,before);
});
test('budget-excluded rates cannot choose a room or leak back through its refundable alternative',()=>{
 const q={...query,payments:['cash'] as HotelQuery['payments']},property=hotel(),base=property.rooms![0]!;
 property.rooms=[
  {...structuredClone(base),code:'UNDER',name:'Below budget',cashRefundable:{...cash,stayTotalWithTaxes:60},cashNonRefundable:{...base.cashNonRefundable!,stayTotalWithTaxes:50}},
  {...structuredClone(base),code:'WIN',name:'Eligible advance',cashRefundable:{...cash,stayTotalWithTaxes:250},cashNonRefundable:{...base.cashNonRefundable!,stayTotalWithTaxes:150}},
  {...structuredClone(base),code:'OTHER',name:'Other eligible',cashRefundable:{...cash,stayTotalWithTaxes:200},cashNonRefundable:{...base.cashNonRefundable!,stayTotalWithTaxes:190}},
 ];
 const criteria:SearchCriteria={roomLimit:1,budgets:{cash:{min:100,max:200}}},result=resultWithOffers(q,[property],criteria),before=structuredClone(result);
 const offers=hotelJSON(result,criteria).hotels[0]!.offers!;
 assert.equal(offers.length,1);assert.equal(offers[0]?.rooms[0]?.code,'WIN');assert.equal(offers[0]?.cash?.total,150);assert.equal(offers[0]?.cancellation.refundable,false);
 for(const text of [renderHotels(result,criteria),renderComparison(comparisonWithResult(result,criteria))]){
  assert.match(text,/Eligible advance \| cash \| USD 150.00/);assert.doesNotMatch(text,/Below budget|Other eligible|USD 250.00|\| cash_points \|/);
 }
 assert.deepEqual(result,before);
});
test('normalized single and comparison text retain named fee amounts, inclusion and unknown award rules',()=>{
 const rule={name:'Resort fee',description:'Resort facilities charge applies per occupied room',values:['25'],currency:'USD',frequency:'PER_NIGHT',unit:'PER_ROOM',computation:'FIXED',paidAtHotel:true};
 const included={name:'Destination fee',description:'Includes local shuttle access',values:['10'],currency:'USD'};
 const property=hotel({...cash,stayTotalWithTaxes:undefined,stayTotal:400,feesIncluded:'unverified',
  charges:[{name:'Resort fee',kind:'FEE',includedInStayTotal:'unverified',rules:[rule]},
   {name:'Destination fee',kind:'FEE',stayAmount:20,includedInStayTotal:true,rules:[included]}],feeInformation:[rule,included]});
 property.rooms![0]!.cashNonRefundable=undefined;property.rooms![0]!.points!.feeInformation=[rule];
 const result=resultWithOffers(query,[property]),before=structuredClone(result);
 for(const text of [renderHotels(result,{roomLimit:1}),renderComparison(comparisonWithResult(result,{roomLimit:1}))]){
  assert.match(text,/Resort fee: amount unverified; total inclusion unverified/);
  assert.match(text,/Destination fee: USD 20.00 per stay; already included in total/);
  assert.match(text,/Resort facilities charge applies per occupied room; values: 25 USD; frequency: PER_NIGHT; unit: PER_ROOM; calculation: FIXED; paid at hotel/);
  assert.match(text,/Hotel fee information \(reward applicability unverified\): Resort fee/);
  assert.match(text,/Includes local shuttle access/);assert.match(text,/final total unverified/);
  assert.doesNotMatch(text,/USD 0.00|USD 450.00|USD 420.00/);
  assert.equal((text.match(/Resort facilities charge applies per occupied room/g)??[]).length,2,'same fee rule appears once per cash/award offer, not again as duplicate cash metadata');
 }
 assert.deepEqual(result,before);
});


test('IHG included tax details render without adding them again or implying unknown fees are complete',()=>{
 const includedTax={name:'Room tax',kind:'TAX' as const,stayAmount:40,amountScope:'all_rooms_stay' as const,includedInStayTotal:true as const,rules:[]};
 const offer=normalizeHotelOffers(query,hotel({...cash,charges:[includedTax]}))[0]!;
 const before=JSON.stringify(offer),rendered=renderOffer(offer);
 assert.equal(offer.cash?.total,400);
 assert.match(rendered,/USD 400.00 total with taxes\/fees/);
 assert.match(rendered,/Room tax: USD 40.00 per stay; already included in total/);
 assert.equal(JSON.stringify(offer),before);
 const uncertain=normalizeHotelOffers(query,hotel({...cash,stayTotalWithTaxes:undefined,stayTotal:400,feesIncluded:'unverified',charges:[includedTax]}))[0]!;
 assert.equal(uncertain.cash?.total,undefined);
 assert.match(renderOffer(uncertain),/USD 400.00 as quoted; final total unverified/);
 assert.match(renderOffer(uncertain),/Room tax: USD 40.00 per stay; already included in total/);
});

test('partial points failure stays explicit while confirmed absence can be reported',()=>{
 const result=resultFixture({source:'ihg',profile:'fixture',destination:'Miami',checkIn:'2026-11-23',checkOut:'2026-11-25',occupancy:[{adults:1,childAges:[]}],currency:'USD',payments:['cash','points']});
 result.paymentCoverage.points={status:'error',detail:'POINTS_DATA_UNVERIFIED'};
 assert.match(renderHotels(result,{}),/points error \(POINTS_DATA_UNVERIFIED\)/);
 assert.doesNotMatch(renderHotels(result,{}),/checked-unavailable/);
 result.paymentCoverage.points={status:'checked-unavailable'};
 assert.match(renderHotels(result,{}),/points checked-unavailable/);
});
