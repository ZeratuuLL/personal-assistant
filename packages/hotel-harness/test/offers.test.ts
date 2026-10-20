import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderComparison,type HotelComparisonResult } from '../src/comparison.js';
import { offerEligibility,rankHotels,renderOffer,validateOffer } from '../src/offers.js';
import { hotelJSON,renderHotels,validateHotelResult } from '../src/search.js';
import { hotelDisplayOrder } from '../src/hotel-display.js';
import type { HotelOffer,HotelOption,HotelQuery,HotelResult,SearchCriteria } from '../src/types.js';
import { coverageFixture,resultFixture } from './fixtures/result.js';
const query:HotelQuery={source:'ihg',profile:'synthetic',destination:'Miami',checkIn:'2099-11-23',checkOut:'2099-11-25',occupancy:[{adults:2,childAges:[]}],currency:'USD',payments:['cash','points']};
const cash:NonNullable<HotelOffer['cash']>={currency:'USD',amount:400,total:400,taxesIncluded:'included',feesIncluded:'included',mandatoryCharges:'verified',charges:[],feeInformation:[]};
function roomOffers(code='KING',name='King',flex=400,advance=350,points:number|undefined=40000):HotelOffer[]{
 const common={rooms:[{code,name,quantity:1}],scope:{unit:'all_rooms_stay' as const,occupancy:query.occupancy,checkIn:query.checkIn,checkOut:query.checkOut},capturedAt:'2099-10-01T00:00:00.000Z'};
 return [
  {...common,id:code+':flex',payment:'cash',rateCode:'FLEX',rateName:'Room only flexible',productLabel:'Room only flexible',cancellation:{refundable:true},cash:{...cash,amount:flex,total:flex}},
  {...common,id:code+':advance',payment:'cash',rateCode:'ADVANCE',rateName:'Room only advance',productLabel:'Room only advance',cancellation:{refundable:false},cash:{...cash,amount:advance,total:advance}},
  ...(points===undefined?[]:[{...common,id:code+':points',payment:'points' as const,rateCode:'REWARD',rateName:'Reward night',productLabel:'Reward night',cancellation:{},points:{program:'IHG One Rewards',amount:points},cash:{currency:'USD',taxesIncluded:'unverified' as const,feesIncluded:'unverified' as const,mandatoryCharges:'unverified' as const,charges:[],feeInformation:[]}}]),
 ];
}
const hotel=(quote=cash):HotelOption=>{const offers=roomOffers();offers[0]!.cash=structuredClone(quote);return {code:'TEST1',name:'Example hotel',brand:'Holiday Inn',address:'Miami',currency:'USD',roomsCapturedAt:'2099-10-01T00:00:00.000Z',roomLink:'https://www.ihg.com/observed',offers,paymentCoverage:coverageFixture()};};
// Generic ranking/rendering tests start at their public canonical input boundary.
function selectedOffers(q:HotelQuery,property:HotelOption,criteria:SearchCriteria={}):HotelOffer[]{
 return property.offers.filter(offer=>q.payments.includes(offer.payment));
}
test('unknown mandatory fees and nightly amounts cannot satisfy all-room stay budgets',()=>{
 for(const offer of [hotel({...cash,total:undefined,feesIncluded:'unverified',mandatoryCharges:'unverified'}).offers[0]!,{...hotel().offers[0]!,scope:{...hotel().offers[0]!.scope,unit:'per_room_night' as const},cash:{...cash,amount:200,total:undefined}}]){
  assert.equal(offerEligibility(offer,{budgets:{cash:{max:500}}}),'budget-unverified');
 }
 const wrongCurrency=hotel().offers[0]!;wrongCurrency.cash!.currency='EUR';
 assert.throws(()=>validateOffer(wrongCurrency,query),{code:'SITE_CHANGED'});
});
test('excluded mandatory fees retain the provider amount and explicit complete total in presentation',()=>{
 const offer=hotel({...cash,total:450,feesIncluded:'excluded',charges:[{id:'resort',name:'Resort fee',kind:'FEE',stayAmount:50,amountScope:'all_rooms_stay',includedInStayTotal:false,rules:[]}]}).offers[0]!;
 assert.match(renderOffer(offer),/Resort fee: USD 50.00 per stay; excluded from provider stay amount; included in displayed total/);
 assert.equal(offer.cash!.amount,400);assert.equal(offer.cash!.total,450);
});
test('points budgets retain exact program units; mixed components and refund mechanisms are independently retained',()=>{
 const award=selectedOffers(query,hotel())[2]!;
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
 assert.equal(selectedOffers({...query,payments:['cash_points']},hotel()).length,0,'separate cash/points offers must never be synthesized into mixed products');
});
test('points-only ranks within its loyalty program and presentation cannot leak nonrequested or excluded sparse rates',()=>{
 const q={...query,payments:['points'] as HotelQuery['payments']},a=hotel(),b=hotel();
 a.code='HIGH';a.distanceKm=1;b.code='LOW';b.distanceKm=10;b.offers[2]!.points!.amount=20000;
 for(const property of [a,b])property.offers=selectedOffers(q,property);
 assert.equal(rankHotels([a,b],q)[0]?.code,'LOW');
 const result=resultFixture(q,[a,b],'2099-10-01T00:00:00Z');
 assert.equal(hotelDisplayOrder(result,{limit:1})[0]?.code,'LOW');
 const projected=hotelJSON(result,{limit:1});assert.equal(Object.hasOwn(projected.hotels[0]!, 'rooms'),false);assert.equal(projected.hotels[0]?.offers?.length,1);assert.equal(projected.hotels[0]?.offers?.[0]?.payment,'points');
 assert.equal(a.offers[0]!.points!.amount,40000,'projection does not mutate canonical offers');
});


function resultWithOffers(q:HotelQuery,properties:HotelOption[],criteria:SearchCriteria={}):HotelResult {
 for(const property of properties)property.offers=selectedOffers(q,property,criteria);
 return {...resultFixture(q,properties,'2099-10-01T00:00:00Z'),criteria:structuredClone(criteria)};
}
function comparisonWithResult(result:HotelResult,criteria:SearchCriteria={}):HotelComparisonResult {
 const {query:q}=result,stay={checkIn:q.checkIn,checkOut:q.checkOut};
 return {version:1,capturedAt:result.capturedAt,request:{targets:[{source:q.source,profile:q.profile}],destination:q.destination,occupancy:q.occupancy,currency:q.currency,payments:q.payments,stays:stay,criteria},plannedStays:[stay],attemptedStays:[stay],outcomes:[{query:q,status:'success',result}],coverage:'Synthetic comparison projection regression.'};
}
test('display limits keep the cheapest eligible cash room visible after points-biased native ordering',()=>{
 const property=hotel();
 property.offers=Array.from({length:5},(_,index)=>roomOffers('ROOM'+index,'Room '+index,800-index*50,750-index*50)).flat();
 property.offers.push(...roomOffers('CHEAP','Cash winner',240,200).filter(offer=>offer.payment==='cash'));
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
  assert.equal(offers.length,property.offers.length,'IHG JSON retains every eligible quote for the displayed hotel');
  assert.match(renderHotels(result,{limit:1,roomLimit}),/Cash winner \| cash \| USD 200.00 total/);
  assert.match(renderComparison(comparisonWithResult(result,{limit:1,roomLimit})),/Cash winner \| cash \| USD 200.00 total/);
 }
 assert.deepEqual(result,before,'ranking and projection leave the complete native capture unchanged');
});
test('room limits rank room types within requested payment kinds instead of comparing cash with points or mixed cash',()=>{
 const q={...query,payments:['cash','cash_points'] as HotelQuery['payments']},property=hotel();
 const award=roomOffers('SUITE','Points suite',400,350,90000)[2]!;
 const mixed:HotelOffer={...award,id:'SUITE:mixed',payment:'cash_points',rateCode:'MIXED',rateName:'Points and cash suite',productLabel:'Points and cash suite',points:{program:'IHG One Rewards',amount:90000},cash:{...cash,amount:50,total:50},mixed:{mechanism:'Native mixed rate',cashRefundRules:'Cash terms',pointsRefundRules:'Points terms',splitCoverage:'complete'}};
 property.offers=[...roomOffers('STANDARD','Cash standard',120,100).filter(offer=>offer.payment==='cash'),mixed];
 const result=resultWithOffers(q,[property]),text=renderHotels(result,{roomLimit:1});
 assert.match(text,/Room type: Cash standard/);
 assert.doesNotMatch(text,/Points suite|90,000|USD 50\.00/);
});
test('comparison prints provider-reported room and per-hotel payment coverage for every provider',()=>{
 const outcomes=(['ihg','hilton','marriott'] as const).map(source=>{
  const q={...query,source,payments:['cash'] as HotelQuery['payments']},property=hotel();
  property.code=source.toUpperCase();property.roomsCoverage=`${source} room coverage retained.`;
  property.offers=property.offers.filter(offer=>offer.payment==='cash');
  property.paymentCoverage={cash:{status:'available',detail:`${source} refundable strategy only`},points:{status:'not-requested'},cash_points:{status:'not-requested'}};
  return {query:q,status:'success' as const,result:resultFixture(q,[property])};
 });
 const result:HotelComparisonResult={version:1,capturedAt:'2099-10-01T00:00:00Z',request:{targets:outcomes.map(({query:q})=>({source:q.source,profile:q.profile})),destination:query.destination,occupancy:query.occupancy,currency:query.currency,payments:['cash'],stays:{checkIn:query.checkIn,checkOut:query.checkOut}},plannedStays:[{checkIn:query.checkIn,checkOut:query.checkOut}],attemptedStays:[{checkIn:query.checkIn,checkOut:query.checkOut}],outcomes,coverage:'Synthetic provider coverage regression.'};
 const text=renderComparison(result);
 for(const source of ['ihg','hilton','marriott']){
  assert.match(text,new RegExp(`${source} room coverage retained\\.`));
  assert.match(text,new RegExp(`Payments for this hotel: cash available \\(${source} refundable strategy only\\)`));
 }
});
test('points-only room display selects the lowest eligible native-program award before its room limit',()=>{
 const q={...query,payments:['points'] as HotelQuery['payments']},property=hotel();
 property.offers=[90000,40000,10000].flatMap((amount,index)=>roomOffers('POINTS'+index,'Award '+index,400,350,amount));
 const criteria:SearchCriteria={roomLimit:1,budgets:{points:{program:'IHG One Rewards',max:50000}}};
 const result=resultWithOffers(q,[property],criteria),before=structuredClone(result);
 const projected=hotelJSON(result,criteria),offers=projected.hotels[0]!.offers!;
 assert.equal(offers.length,2);assert.equal(offers[0]?.rooms[0]?.code,'POINTS2');assert.equal(offers[0]?.points?.amount,10000);assert.equal(offers[1]?.points?.amount,40000);
 assert.match(renderHotels(result,criteria),/Award 2 \| points \| 10,000 IHG One Rewards points/);
 assert.doesNotMatch(renderHotels(result,criteria),/Award 0|Award 1|cash \|/);
 assert.match(renderComparison(comparisonWithResult(result,criteria)),/Award 2 \| points \| 10,000 IHG One Rewards points/);
 assert.deepEqual(result,before);
});
test('budget-excluded rates cannot choose a room or leak back through its refundable alternative',()=>{
 const q={...query,payments:['cash'] as HotelQuery['payments']},property=hotel();
 property.offers=[...roomOffers('UNDER','Below budget',60,50),...roomOffers('WIN','Eligible advance',250,150),...roomOffers('OTHER','Other eligible',200,190)];
 const criteria:SearchCriteria={roomLimit:1,budgets:{cash:{min:100,max:200}}},result=resultWithOffers(q,[property],criteria),before=structuredClone(result);
 const offers=hotelJSON(result,criteria).hotels[0]!.offers!;
 assert.equal(offers.length,3);assert.equal(offers[0]?.rooms[0]?.code,'WIN');assert.equal(offers[0]?.cash?.total,150);assert.equal(offers[0]?.cancellation.refundable,false);
 for(const text of [renderHotels(result,criteria),renderComparison(comparisonWithResult(result,criteria))]){
  assert.match(text,/Eligible advance \| cash \| USD 150.00/);assert.doesNotMatch(text,/Below budget|Other eligible|USD 250.00|\| cash_points \|/);
 }
 assert.deepEqual(result,before);
});
test('normalized single and comparison text retain named fee amounts, inclusion and unknown award rules',()=>{
 const rule={name:'Resort fee',description:'Resort facilities charge applies per occupied room',values:['25'],currency:'USD',frequency:'PER_NIGHT',unit:'PER_ROOM',computation:'FIXED',paidAtHotel:true};
 const included={name:'Destination fee',description:'Includes local shuttle access',values:['10'],currency:'USD'};
 const property=hotel({...cash,total:undefined,feesIncluded:'unverified',mandatoryCharges:'unverified',
  charges:[{name:'Resort fee',kind:'FEE',includedInStayTotal:'unverified',rules:[rule]},
   {name:'Destination fee',kind:'FEE',stayAmount:20,includedInStayTotal:true,rules:[included]}],feeInformation:[rule,included]});
 property.offers.splice(1,1);property.offers[1]!.cash!.feeInformation=[rule];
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
 const offer=selectedOffers(query,hotel({...cash,charges:[includedTax]}))[0]!;
 const before=JSON.stringify(offer),rendered=renderOffer(offer);
 assert.equal(offer.cash?.total,400);
 assert.match(rendered,/USD 400.00 total with taxes\/fees/);
 assert.match(rendered,/Room tax: USD 40.00 per stay; already included in total/);
 assert.equal(JSON.stringify(offer),before);
 const uncertain=selectedOffers(query,hotel({...cash,total:undefined,feesIncluded:'unverified',mandatoryCharges:'unverified',charges:[includedTax]}))[0]!;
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

// Canonical sparse-price validation and rendering share the common offer boundary.
{
const query:HotelQuery={source:'ihg',profile:'fixture',destination:'Miami',checkIn:'2026-11-23',checkOut:'2026-11-25',occupancy:[{adults:1,childAges:[]}],currency:'USD',payments:['cash','points']};
const partial:NonNullable<HotelOffer['cash']>={currency:'USD',amount:180,taxesIncluded:'unverified',feesIncluded:'unverified',mandatoryCharges:'unverified',charges:[],feeInformation:[]};
function offer(cash=partial):HotelOffer{return {id:'flex',payment:'cash',rateCode:'FLEX',rateName:'Flexible',productLabel:'Flexible',rooms:[{code:'KING',name:'King',quantity:1}],scope:{unit:'unverified',occupancy:query.occupancy,checkIn:query.checkIn,checkOut:query.checkOut},cancellation:{refundable:true},capturedAt:'2026-09-12T00:00:00.000Z',cash};}
test('unknown price components remain unverified; invalid amounts, currency and inclusion evidence fail',()=>{
 validateOffer(offer(),query);
 const text=renderOffer(offer());assert.match(text,/USD 180.00 price unit unverified/);assert.match(text,/final (?:stay )?total unverified/);assert.doesNotMatch(text,/\b0\.00\b|including fees/);
 for(const cash of [{...partial,amount:NaN},{...partial,currency:'EUR'},{...partial,taxesIncluded:undefined}])assert.throws(()=>validateOffer(offer(cash as typeof partial),query),{code:'SITE_CHANGED'});
});
test('verified generic stay totals require complete tax and fee evidence',()=>{
 const complete=offer({...partial,amount:360,total:360,taxesIncluded:'included',feesIncluded:'included',mandatoryCharges:'verified'});complete.scope.unit='all_rooms_stay';
 validateOffer(complete,query);assert.match(renderOffer(complete),/USD 360.00 total with taxes\/fees/);
 for(const taxesIncluded of ['included','excluded','unverified'] as const)for(const feesIncluded of ['included','excluded','unverified'] as const){
  if(taxesIncluded==='included'&&feesIncluded==='included')continue;
  const uncertain={...complete,cash:{...partial,amount:360,taxesIncluded,feesIncluded}};
  validateOffer(uncertain,query);assert.match(renderOffer(uncertain),/USD 360.00 as quoted/);assert.match(renderOffer(uncertain),/final (?:stay )?total unverified/);
 }
});
test('rendering keeps provider coverage and fee inclusion separate from unknown amounts',()=>{
 const quote={...partial,charges:[{name:'Resort fee',kind:'FEE' as const,includedInStayTotal:'unverified' as const,rules:[]}],feeInformation:[{name:'Resort fee',description:'Resort fee paid at hotel',values:[]}]};
 const q={...query,source:'hilton' as const},capturedAt='2026-09-12T00:00:00.000Z';
 const result=resultFixture(q,[{code:'FL/MIAMI',name:'Example',address:'Miami',brand:'Hilton',currency:'USD',roomsCoverage:'Some rates were unavailable. Offers with unknown cancellation were omitted.',paymentCoverage:coverageFixture(),offers:[{id:'flex',payment:'cash',rateCode:'FLEX',rateName:'Flexible',productLabel:'Flexible',rooms:[{code:'KING',name:'King',quantity:1}],scope:{unit:'all_rooms_stay',occupancy:q.occupancy,checkIn:q.checkIn,checkOut:q.checkOut},cancellation:{refundable:true},capturedAt,cash:{currency:'USD',amount:quote.amount,charges:quote.charges,feeInformation:quote.feeInformation,taxesIncluded:'unverified',feesIncluded:'unverified',mandatoryCharges:'unverified'}}]}],capturedAt);
 result.notes=[{code:'listing-scope',detail:'Listing limited to the first page.'}];
 const text=renderHotels(result,{});
 assert.match(text,/^Hilton \|/);assert.match(text,/Listing limited to the first page/);assert.match(text,/Offers with unknown cancellation were omitted/);assert.match(text,/Resort fee: amount unverified; total inclusion unverified/);assert.match(text,/points unverified/);assert.doesNotMatch(text,/IHG|already included/);
 validateHotelResult(result,result.query);
 assert.throws(()=>validateHotelResult(result,{...result.query,occupancy:[{adults:2,childAges:[]}],currency:'USD',payments:['cash','points']}),{code:'SITE_CHANGED'});
 assert.throws(()=>validateHotelResult(result,{...result.query,source:'marriott'}),{code:'SITE_CHANGED'});
});
}

test('display projection preserves brand-name presort when price, distance and raw hotel name tie',()=>{
 const q:HotelQuery={...query,payments:['cash']};
 const properties=['Zulu','Alpha'].map(brand=>({...hotel(),code:brand,brand,distanceKm:1}));
 const result=resultWithOffers(q,properties),before=structuredClone(result);
 assert.deepEqual(rankHotels(properties,q).map(property=>property.code),['Zulu','Alpha'],'ordinary ranking retains input order for exact ties');
 assert.deepEqual(hotelJSON(result).hotels.map(property=>property.code),['Alpha','Zulu']);
 for(const text of [renderHotels(result,{}),renderComparison(comparisonWithResult(result,{}))]){
  assert.ok(text.indexOf('Alpha Example hotel')<text.indexOf('Zulu Example hotel'));
 }
 assert.deepEqual(result,before);
});

test('non-IHG room counts include returned rooms excluded by budget eligibility',()=>{
 for(const source of ['hilton','marriott'] as const){
  const q:HotelQuery={...query,source,payments:['cash']},property=hotel();
  property.offers=[...roomOffers('ELIGIBLE','Eligible room',180,150).filter(offer=>offer.payment==='cash'),...roomOffers('OVER','Over-budget room',600,550).filter(offer=>offer.payment==='cash')];
  const criteria:SearchCriteria={roomLimit:1,budgets:{cash:{max:200}}},result=resultWithOffers(q,[property],criteria);
  const projected=hotelJSON(result,criteria).hotels[0]!;
  assert.equal(projected.totalRoomTypesReturned,2,source);
  assert.ok(projected.offers.every(offer=>offer.rooms[0]?.code==='ELIGIBLE'),source);
 }
});
