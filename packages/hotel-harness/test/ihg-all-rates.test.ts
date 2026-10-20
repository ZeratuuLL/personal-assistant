import assert from 'node:assert/strict';
import test from 'node:test';
import {renderComparison, type HotelComparisonResult} from '../src/comparison.js';
import {projectIhgOffers} from '../src/providers/ihg/connector-offers.js';
import {normalizeIhgHotel} from '../src/providers/ihg/normalize.js';
import {ihgOffersBodyLimit, ihgPriceHotelLimit, ihgProfilePriceResultMatchesRequest, type IhgProfilePriceRequest} from '../src/providers/ihg/protocol.js';
import type {IhgPropertyProjection} from '../src/providers/ihg/search-page.js';
import {hotelJSON, renderHotels} from '../src/search.js';
import {renderOffer} from '../src/offers.js';
import type {HotelQuery} from '../src/types.js';
import {offersPayload} from './fixtures/ihg-connector.js';
import {resultFixture} from './fixtures/result.js';

const stay={checkIn:'2026-11-23',checkOut:'2026-11-25',adults:2};
const priceQuery={destination:'Miami',...stay,currency:'USD' as const,payments:['cash','points','cash_points'] as const};
const query:HotelQuery={source:'ihg',profile:'synthetic',destination:'Miami',checkIn:stay.checkIn,checkOut:stay.checkOut,occupancy:[{adults:2,childAges:[]}],currency:'USD',payments:['cash','points','cash_points']};
const property=(code='MIABC',distanceKm=1):IhgPropertyProjection=>({code,name:`Holiday Inn ${code}`,address:'1 Test Street, Miami, FL 33101, United States',brand:'Holiday Inn',availability:'AVAILABLE',distanceKm,rating:null,roomLink:`https://www.ihg.com/hotels/us/en/find-hotels/select-roomrate?qSlH=${code}`});

function productionShape(){
 const body=offersPayload({stay,code:'MIABC',rewards:true}),hotel=body.hotels[0],cash=hotel.rateDetails.offers[0],reward=hotel.rateDetails.offers[1],product=hotel.productDefinitions[0];
 hotel.productDefinitions=Array.from({length:13},(_,index)=>({...structuredClone(product),inventoryTypeCode:index===0?'KING':`ROOM${String(index).padStart(2,'0')}`,inventoryTypeName:`Room ${index}`}));
 const plans=Array.from({length:34},(_,index)=>({code:`RATE${String(index).padStart(2,'0')}`,name:`Standard rate ${index}`,areAmountsConfidential:false,isLoyaltyIdRequired:false}));
 Object.assign(plans[0]!,{name:'Best Flexible'});
 Object.assign(plans[1]!,{name:'Member Flexible',isLoyaltyIdRequired:true});
 Object.assign(plans[2]!,{name:'Advance Purchase Non-Refundable'});
 Object.assign(plans[3]!,{name:'Breakfast Package',isPackage:true});
 Object.assign(plans[4]!,{name:'Confidential negotiated rate',areAmountsConfidential:true});
 Object.assign(plans[5]!,{name:'Non-Refundable'});
 Object.assign(plans[6]!,{name:'Description rate',providerDescription:'Best Flexible'});
 Object.assign(plans[7]!,{name:'Fallback rate',additionalDescriptions:{longRateName:'Non-Refundable Long Rate'}});
 hotel.ratePlanDefinitions=[...plans,hotel.ratePlanDefinitions[1]];
 hotel.rateDetails.offers=plans.flatMap((plan,planIndex)=>hotel.productDefinitions.map((room:any,roomIndex:number)=>{
 const offer=structuredClone(cash),total=240+planIndex*26+roomIndex*2;
  offer.ratePlanCode=plan.code;offer.productUses[0].inventoryTypeCode=room.inventoryTypeCode;
  offer.policies.isRefundable=![2,5,7].includes(planIndex);offer.totalRate.amountAfterTax=String(total);
  offer.totalRate.average.baseAmount=String((total-40)/2);
  offer.totalRate.average.basePlusExcludedFeesAmount=String((total-20)/2);
  offer.totalRate.average.amountAfterTax=String(total/2);
  if(planIndex===3)offer.productUses.push({inventoryTypeCode:'BREAKFAST',isMainProduct:false,quantity:1});
  return offer;
 }));
 // A second native row with the same room/rate/refundability is still a distinct quote.
 const duplicate=structuredClone(hotel.rateDetails.offers[0]);duplicate.totalRate.amountAfterTax='222';
 duplicate.totalRate.average.baseAmount='91';duplicate.totalRate.average.basePlusExcludedFeesAmount='101';duplicate.totalRate.average.amountAfterTax='111';
 hotel.rateDetails.offers.push(duplicate,reward);
 return body;
}

test('all source-shaped room/rate rows survive without package rejection or identity collapse',()=>{
 const source=productionShape();
 assert.ok(new TextEncoder().encode(JSON.stringify(source)).byteLength<ihgOffersBodyLimit,'13 x 34 matrix fits the accepted offers-body contract');
 const page=projectIhgOffers(source,priceQuery as any,property());
 assert.equal(page.status,'ready');
 const native=page.hotel!;
 assert.equal(native.quotes.length,430,'13 x 34 cash rows plus one duplicate, minus 13 confidential rows');
 assert.equal(new Set(native.quotes.map(quote=>quote.sourceOfferIndex)).size,430);
 for(const roomCode of source.hotels[0].productDefinitions.map((room:any)=>room.inventoryTypeCode))
  assert.equal(native.quotes.filter(quote=>quote.roomCode===roomCode).length,roomCode==='KING'?34:33,roomCode);
 assert.equal(native.quotes.filter(quote=>quote.rateCode==='RATE00'&&quote.roomCode==='KING').length,2,'duplicate room/plan identities remain separate native rows');
 assert.equal(native.quotes.find(quote=>quote.rateCode==='RATE03')?.rateType,'Public package');
 assert.equal(native.quotes.find(quote=>quote.rateCode==='RATE01')?.rateType,'Member flexible');
 assert.equal(native.quotes.find(quote=>quote.rateCode==='RATE02')?.rateType,'Public advance purchase');
 assert.equal(native.quotes.find(quote=>quote.rateCode==='RATE00')?.rateType,'Public best flexible');
 assert.equal(native.quotes.find(quote=>quote.rateCode==='RATE05')?.rateType,'Public non-refundable');
 assert.equal(native.quotes.find(quote=>quote.rateCode==='RATE06')?.rateType,'Public best flexible','providerDescription contributes to rate type');
 assert.equal(native.quotes.find(quote=>quote.rateCode==='RATE07')?.rateType,'Public non-refundable','longRateName contributes to rate type');
 assert.equal(native.quotes.find(quote=>quote.rateCode==='RATE02')?.refundable,false);
 assert.equal(native.quotes.find(quote=>quote.rateCode==='RATE02')?.cancellationDeadline,'2026-11-22T18:00:00');
 assert.equal(native.quotes.find(quote=>quote.rateCode==='RATE00'&&quote.stayTotalWithTaxes===222)?.averageNightlyWithTaxes,111);
 assert.equal(native.quotes.some(quote=>quote.rateCode==='RATE04'),false,'confidential cash is excluded');
 assert.equal(native.rewards.offers.length,1);
 const raw={hotels:[native],resolvedDestination:'Miami, Florida, United States',observedAt:Date.parse('2026-10-20T00:00:00Z')} as any;
 const normalized=normalizeIhgHotel(query,raw);
 assert.equal(normalized.offers.filter(offer=>offer.payment==='cash').length,430);
 assert.equal(normalized.offers.filter(offer=>offer.payment==='points').length,1);
 assert.equal(normalized.offers.filter(offer=>offer.payment==='cash_points').length,6);
 assert.equal(new Set(normalized.offers.map(offer=>offer.id)).size,normalized.offers.length);
 assert.equal(normalized.offers.find(offer=>offer.rateCode==='RATE00')?.rateName,'Best Flexible [Public best flexible]');
 assert.equal(normalized.offers.find(offer=>offer.rateCode==='RATE05')?.rateName,'Non-Refundable [Public non-refundable]');
 assert.equal(normalized.offers.find(offer=>offer.rateCode==='RATE03'&&offer.rooms[0]?.code==='KING')?.cash?.total,318,'package preserves the provider after-tax stay total');
 assert.equal(normalized.offers.find(offer=>offer.rateCode==='RATE02'&&offer.rooms[0]?.code==='KING')?.cash?.total,292,'advance purchase preserves the provider after-tax stay total');
 const nonrefundable=normalized.offers.find(offer=>offer.rateCode==='RATE02'&&offer.rooms[0]?.code==='KING')!;
 assert.equal(nonrefundable.cancellation.deadline,undefined,'a non-refundable IHG rate does not publish the provider search-time deadline as a cancellation cutoff');
 assert.doesNotMatch(renderOffer(nonrefundable),/cancel by|cancel before/);
 const result=resultFixture(query,[normalized]);
 const json=hotelJSON(result);
 assert.equal(json.hotels[0]?.offers.length,437,'JSON retains every eligible quote in the displayed hotel');
 assert.equal(json.hotels[0]?.roomRateGroups?.length,13);
 assert.equal(json.hotels[0]?.roomRateGroups?.flatMap(group=>group.rateIds).length,437);
 assert.deepEqual(json.hotelProjection,{returnedHotels:1,nameBrandMatchedHotels:1,eligibleMatchedHotels:1,shownHotels:1,omittedByNameOrBrand:0,omittedWithoutEligibleQuotes:0,omittedByLimit:0,filters:{name:null,brand:null,limit:3},offers:'all-eligible-for-shown-hotels'});
 const four=Array.from({length:4},(_,index)=>({...structuredClone(normalized),code:`MIA${index}X`,name:`Holiday Inn ${index}`,distanceKm:index+1}));
 const limited=hotelJSON(resultFixture(query,four));
 assert.equal(limited.hotels.length,3);
 assert.ok(limited.hotelProjection);
 assert.deepEqual({returned:limited.hotelProjection.returnedHotels,shown:limited.hotelProjection.shownHotels,omitted:limited.hotelProjection.omittedByLimit},{returned:4,shown:3,omitted:1});
 const text=renderHotels(result,{});
 assert.match(text,/Showing the cheapest eligible quote per requested payment \(3 of 437 eligible quotes across \d+ room type\(s\)\); --all-rates lists every room type and rate\./);
 assert.equal((text.match(/ \| cash \|/g)??[]).length,1);
 assert.equal((text.match(/ \| points \|/g)??[]).length,1);
 assert.equal((text.match(/ \| cash_points \|/g)??[]).length,1);
 assert.match(text,/Best Flexible \[Public best flexible\]/);
 const detailed=renderHotels(result,{allRates:true,roomLimit:2});
 assert.equal((detailed.match(/^  Room type: .* \(\d+ rates?\)$/gm)??[]).length,2);
 assert.match(detailed,/Non-Refundable \[Public non-refundable\]/);
 const comparison=(criteria?:{roomLimit:number}):HotelComparisonResult=>({version:1,capturedAt:result.capturedAt,request:{targets:[{source:'ihg',profile:'synthetic'}],destination:query.destination,occupancy:query.occupancy,currency:'USD',payments:query.payments,stays:{checkIn:query.checkIn,checkOut:query.checkOut},...(criteria?{criteria}:{})},plannedStays:[{checkIn:query.checkIn,checkOut:query.checkOut}],attemptedStays:[{checkIn:query.checkIn,checkOut:query.checkOut}],outcomes:[{query,status:'success',result}],coverage:'Synthetic comparison.'});
 assert.match(renderComparison(comparison()),/Showing the cheapest eligible quote per requested payment \(3 of 437 eligible quotes/);
 assert.equal((renderComparison(comparison({roomLimit:2}),{allRates:true}).match(/^    Room type: /gm)??[]).length,2);
 assert.equal((renderComparison(comparison({roomLimit:2})).match(/^    Room type: /gm)??[]).length,2,'--room-limit alone lists that many room types');
});

test('wire bounds accept a complete 120-hotel result under the 4 MiB per-offers-body contract',()=>{
 assert.equal(ihgOffersBodyLimit,4*1024*1024);
 const cashQuery={...priceQuery,payments:['cash'] as ['cash']},request:IhgProfilePriceRequest={source:'ihg',profile:'synthetic',action:'search-prices-v2',query:cashQuery,maxDistanceKm:48.28032,name:null,brand:null};
 const page=projectIhgOffers(offersPayload({stay,code:'MIABC'}),cashQuery,property());
 assert.equal(page.status,'ready');
 const hotels=Array.from({length:120},(_,index)=>{
  const code=`H${String(index).padStart(4,'0')}`,hotel=structuredClone(page.hotel!);
  return {...hotel,code,name:`Holiday Inn ${code}`,distanceKm:1+index/100,roomLink:`https://www.ihg.com/hotels/us/en/find-hotels/select-roomrate?qSlH=${code}`};
 });
 const raw={kind:'hotel-ihg-prices-v1' as const,status:'complete' as const,phase:'completed' as const,query:cashQuery,observedAt:Date.parse('2026-10-20T00:00:00Z'),resolvedDestination:'Miami, Florida, United States',hotels,maxDistanceKm:48.28032,
  scanCoverage:{catalog:{hotels:120,matching:120,withinDistance:120,distanceUnknown:0,extent:'requested-radius' as const,stopReason:'completed' as const},attempts:{attempted:120,noVerifiedPrice:0,failed:0,stopReason:'completed' as const},maxDistanceKm:48.28032},
  paymentCoverage:{cash:{status:'available' as const,detail:null},points:{status:'not-requested' as const,detail:null},cash_points:{status:'not-requested' as const,detail:null}},accountStage:null};
 assert.equal(ihgProfilePriceResultMatchesRequest(raw,request),true);
});

test('an accepted source body reports the explicit result cap instead of dropping projected rows',()=>{
 const source=offersPayload({stay,code:'MIABC'}),hotel=source.hotels[0],cash=hotel.rateDetails.offers[0];
 // The provider sends the room description once, while the bounded projection
 // intentionally repeats it beside each distinct native row.
 hotel.productDefinitions[0].description='D'.repeat(4096);
 hotel.rateDetails.offers=Array.from({length:2200},()=>structuredClone(cash));
 const sourceBytes=new TextEncoder().encode(JSON.stringify(source)).byteLength;
 assert.ok(sourceBytes<ihgOffersBodyLimit,`${sourceBytes} source bytes must remain inside the accepted 4 MiB body`);
 assert.ok(2200*4096>ihgPriceHotelLimit,'the repeated projected description alone exceeds the hotel envelope');
 const page=projectIhgOffers(source,{...priceQuery,payments:['cash']},property());
 assert.deepEqual(page,{status:'site-changed',phase:'offers-projection-result-limit',hotel:null,rewardSummary:null});
});
