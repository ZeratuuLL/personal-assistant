import {test} from 'node:test';
import assert from 'node:assert/strict';
import {normalizeHotelOffers,offerEligibility,paymentCoverage,rankHotels,validateOffer,renderOffer} from '../src/offers.js';
import {hotelJSON,filterHotels} from '../src/search.js';
import type {CashQuote,HotelOffer,HotelOption,HotelQuery,HotelResult} from '../src/types.js';
const query:HotelQuery={source:'ihg',profile:'synthetic',destination:'Miami',checkIn:'2099-11-23',checkOut:'2099-11-25',occupancy:[{adults:2,childAges:[]}],currency:'USD',payments:['cash','points']};
const cash:CashQuote={currency:'USD',rateCode:'FLEX',rateName:'Room only flexible',stayTotalWithTaxes:400,refundable:true,taxesIncluded:'included',feesIncluded:'included',charges:[],feeInformation:[]};
const hotel=(quote=cash):HotelOption=>({code:'TEST1',name:'Example hotel',brand:'Holiday Inn',address:'Miami',currency:'USD',availability:'OPEN',priceBasis:'unverified',roomsCapturedAt:'2099-10-01T00:00:00Z',roomLink:'https://www.ihg.com/observed',scanned:true,pointsChecked:true,rooms:[{code:'KING',name:'King',description:'',currency:'USD',cashRefundable:quote,cashNonRefundable:{...cash,rateCode:'ADVANCE',rateName:'Room only advance',stayTotalWithTaxes:350,refundable:false},points:{rateCode:'REWARD',rateName:'Reward night',totalPoints:40000,averageNightlyPoints:20000,additionalCashCharges:'unverified',feeInformation:[]}}]});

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
 assert.equal(paymentCoverage(q,property).cash.status,'available');assert.equal(paymentCoverage(q,property).cash_points.status,'unsupported');
 assert.equal(paymentCoverage({...q,payments:['cash']},property).points.status,'not-requested');
 property.offers=[];assert.equal(paymentCoverage(q,property).points.status,'checked-unavailable');
 property.pointsChecked=false;assert.equal(paymentCoverage(q,property).points.status,'unverified');
 property.pointsError='POINTS_DATA_UNVERIFIED';assert.equal(paymentCoverage(q,property).points.status,'error');
});
test('points-only ranks within its loyalty program and presentation cannot leak nonrequested or excluded sparse rates',()=>{
 const q={...query,payments:['points'] as HotelQuery['payments']},a=hotel(),b=hotel();
 a.code='HIGH';a.distanceKm=1;b.code='LOW';b.distanceKm=10;b.rooms![0]!.points!.totalPoints=20000;
 for(const property of [a,b])property.offers=normalizeHotelOffers(q,property);
 assert.equal(rankHotels([a,b],q)[0]?.code,'LOW');
 const result:HotelResult={version:5,query:q,hotels:[a,b],capturedAt:'2099-10-01T00:00:00Z',cached:false,coverage:'Synthetic complete capture',scan:{candidateHotels:2,scannedHotels:2,pricedHotels:2,eligibleHotels:2,scanLimit:10,truncated:false,ranking:'points within one loyalty program',budgetUnverifiedOffers:0}};
 assert.equal(filterHotels(result,{limit:1})[0]?.code,'LOW');
 const projected=hotelJSON(result,{limit:1});assert.equal(projected.hotels[0]?.rooms,undefined);assert.equal(projected.hotels[0]?.offers?.length,1);assert.equal(projected.hotels[0]?.offers?.[0]?.payment,'points');
 assert.equal(a.rooms?.[0]?.cashRefundable?.stayTotalWithTaxes,400,'projection does not mutate native capture');
});
