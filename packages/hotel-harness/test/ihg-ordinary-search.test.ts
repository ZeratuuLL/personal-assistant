import {ihgPriceFixture,ihgQuery} from './fixtures/ihg-price.js';
import {hotelConnectionFixture} from './fixtures/host.js';
import {withIhgRecovery} from '../src/providers/ihg/account.js';

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test,{ type TestContext } from 'node:test';
import { HotelHostError } from '../../browser-extension/src/hotel/host.js';
import { emptyIhgPriceResult,ihgPriceResultMatchesRequest,type IhgPriceRequest,type IhgPriceResult,type IhgPricedHotel,type IhgRewardOffer,type IhgRewardSummary } from '../../browser-extension/src/hotel/providers/ihg/protocol.js';
import { compareHotels,renderComparison } from '../src/comparison.js';
import { HotelError } from '../src/errors.js';
import { ihgOrdinaryAccountName,ihgOrdinaryRouteName,readBoundIhgOrdinaryConnection } from '../src/providers/ihg/state.js';
import { normalizeIhgHotel,projectIhgPriceResult } from '../src/providers/ihg/normalize.js';
import { searchIhgOrdinary,validateIhgOrdinarySearch } from '../src/providers/ihg/search.js';
import { hotelJSON,renderHotels } from '../src/search.js';
import { Sessions } from '../src/session.js';
import type { HotelQuery } from '../src/types.js';
import { authenticatedFixture,resultFixture } from './fixtures/result.js';

const query:HotelQuery={source:'ihg',profile:'synthetic',destination:'Synthetic City',checkIn:'2099-11-23',checkOut:'2099-11-26',occupancy:[{adults:2,childAges:[]}],currency:'USD',payments:['cash','points']};
const expected={salt:'a'.repeat(64),identityDigest:'b'.repeat(64)};
const request:IhgPriceRequest={source:'ihg',profile:query.profile,action:'search-prices-v1',expected,query:{destination:query.destination,checkIn:query.checkIn,checkOut:query.checkOut,adults:2,currency:'USD',payments:['cash','points']},maxDistanceKm:48.28032,name:null,brand:null};
const absent:IhgRewardSummary={status:'absent',rewardPlans:'none',rewardOffers:'none',correlated:'none',pointsOnly:'none',pointsCash:'none',options:'none',reasons:[],mixedDropped:false};
const pricedHotel:IhgPricedHotel={rewards:{summary:absent,offers:[],fees:[]},code:'TEST1',name:'Holiday Inn Synthetic',address:'1 Test Street',brand:'Holiday Inn',availability:'OPEN',distanceKm:1.2,rating:4.5,roomLink:'https://www.ihg.com/hotels/us/en/find-hotels/select-roomrate?qSlH=TEST1',quotes:[
 {roomCode:'KING',roomName:'1 King Standard',description:'Room only',rateCode:'FLEX',rateName:'Best Flexible',refundable:true,memberRate:true,cancellation:'Cancel before arrival.',cancellationDeadline:'2099-11-22T18:00:00',averageNightlyBase:100,averageNightlyWithFees:110,averageNightlyWithTaxes:120,stayTotalWithTaxes:360,charges:[{name:'Destination fee',kind:'FEE',stayAmount:30,includedInBase:false,rules:[{name:'Destination fee',description:'USD 10 per night',frequency:'PER_NIGHT',unit:'PER_ROOM',computation:'FLAT',values:['10'],currency:'USD',paidAtHotel:true}]},{name:'Taxes',kind:'TAX',stayAmount:30,includedInBase:false,rules:[]}]},
 {roomCode:'KING',roomName:'1 King Standard',description:'Room only',rateCode:'ADVANCE',rateName:'Advance Saver',refundable:false,memberRate:false,cancellation:'Non-refundable.',cancellationDeadline:null,averageNightlyBase:90,averageNightlyWithFees:100,averageNightlyWithTaxes:110,stayTotalWithTaxes:330,charges:[{name:'Taxes',kind:'TAX',stayAmount:60,includedInBase:false,rules:[]}]},
 ]};
const native:IhgPriceResult={kind:'hotel-ihg-prices-v1',status:'partial',phase:'completed',proof:expected,query:request.query,observedAt:Date.now(),resolvedDestination:'Synthetic City, Test Region',hotels:[pricedHotel],maxDistanceKm:request.maxDistanceKm,scanCoverage:{catalogHotels:2,matchingHotels:2,withinDistanceHotels:2,distanceUnknownHotels:0,selectedHotels:2,truncated:false,maxDistanceKm:request.maxDistanceKm,basis:'provider-straight-line-from-resolved-destination',extent:'requested-radius',scannedHotels:1,pricedHotels:1,failedHotels:0,scanUnattemptedHotels:1,stopReason:'time-budget',failures:[]},paymentCoverage:{cash:{status:'available',detail:'1 selected hotel was not attempted because the scan stopped for time-budget.'},points:{status:'unverified',detail:'IHG Reward Night data was not captured (absent).'},cash_points:{status:'not-requested',detail:null}},accountStage:null};
assert.equal(ihgPriceResultMatchesRequest(native,request),true);

test('the harness projection preserves verified cash totals, fees and refundability while leaving rewards unverified',()=>{
 const result=projectIhgPriceResult(query,native,{budgets:{cash:{max:400}}});
 assert.equal(Object.hasOwn(result,'accountContext'),false);assert.equal(result.resolvedDestination,'Synthetic City, Test Region');assert.equal(result.hotels.length,1);assert.equal(Object.hasOwn(result.scan,'scanLimit'),false);assert.equal(result.scan?.candidateHotels,2);assert.equal(result.scan?.truncated,true);
 const hotel=result.hotels[0]!,room=normalizeIhgHotel(query,native);assert.equal(room.offers.find(o=>o.payment==='cash'&&o.cancellation.refundable)?.cash?.total,360);assert.equal(room.offers.find(o=>o.payment==='cash'&&!o.cancellation.refundable)?.cash?.total,330);assert.equal(room.offers.find(o=>o.payment==='cash'&&o.cancellation.refundable)?.cash?.charges[0]?.stayAmount,30);assert.equal(room.offers.find(o=>o.payment==='cash'&&o.cancellation.refundable)?.cash?.feesIncluded,'included');assert.equal(room.offers.find(o=>o.payment==='cash'&&o.cancellation.refundable)?.cancellation.refundable,true);assert.equal(room.offers.find(o=>o.payment==='cash'&&!o.cancellation.refundable)?.cancellation.refundable,false);
 assert.deepEqual(hotel.offers!.map(offer=>[offer.rateCode,offer.cash?.total,offer.cancellation.refundable]),[['FLEX',360,true],['ADVANCE',330,false]]);assert.equal(hotel.paymentCoverage?.cash.status,'available');assert.equal(hotel.paymentCoverage?.points.status,'unverified');assert.equal(result.paymentCoverage?.points.status,'unverified');
 assert.match(hotel.paymentCoverage?.points.detail??'',/no usable Reward Night data for this search \(absent\)/);
 assert.match(result.coverage,/Every observed matching property inside the boundary was selected/);
 const rendered=renderHotels(authenticatedFixture(result),{});assert.match(rendered,/Every observed matching property inside the boundary was selected/);assert.match(rendered,/no verified price 0/);
 for(const value of [expected.salt,expected.identityDigest])assert.equal(JSON.stringify(result).includes(value),false);
});

// v19: the actual 2026-09-14 reward fields, projected as the offers page does,
// go through the shared IHG reward parser. The envelope is synthetic.
const observed=JSON.parse(fs.readFileSync(new URL('./fixtures/ihg-points-cash-reward.json',import.meta.url),'utf8'));
const rewardQuery:HotelQuery={...query,checkIn:'2026-11-23',checkOut:'2026-11-25',payments:['cash','points','cash_points']};
const day=(row:any)=>({stayDate:row.stayDate,points:row.points});
const observedOffer=():IhgRewardOffer=>({roomCode:'KING',roomName:'1 King Standard',description:'Room only',rateCode:'IVANI',rateName:'REWARD NIGHTS',refundable:observed.isRefundable,cancellation:observed.cancellation.description,cancellationDeadline:observed.cancellation.deadline.dateTime,
 pointsOnly:{totalPoints:observed.rewardNights.pointsOnly.totalPoints,averageDailyPoints:observed.rewardNights.pointsOnly.averageDailyPoints,daily:observed.rewardNights.pointsOnly.daily.map(day)},
 pointsCash:{nonRefundable:observed.rewardNights.pointsCash.nonRefundable,invalid:false,options:observed.rewardNights.pointsCash.options.map((option:any)=>({depositId:option.depositId,currency:'USD',totalPoints:option.totalPoints,averageDailyPoints:option.averageDailyPoints,daily:option.daily.map(day),totalCash:option.totalCash,averageDailyCash:option.averageDailyCash,totalPointsPurchased:option.totalPointsPurchased,totalPointsRedeemed:option.totalPointsRedeemed,consent:option.consent}))}});
const captured:IhgRewardSummary={...absent,status:'captured',rewardPlans:'1-9',rewardOffers:'1-9',correlated:'1-9',pointsOnly:'1-9',pointsCash:'1-9',options:'1-9'};
// Explicit existence instead of non-null claims.
function first<T>(values:readonly T[]|undefined,label:string):T {const value=values?.[0];assert.ok(value!==undefined,label);return value;}
const flexQuote=first(pricedHotel.quotes,'synthetic cash quote');
function observedPoints(){const points=observedOffer().pointsOnly;assert.ok(points,'observed pure points');return points;}
function projectedHotel(q:HotelQuery,offers:IhgRewardOffer[]){return normalizeIhgHotel(q,rewardResult(q,offers).native);}
function rewardResult(q:HotelQuery,offers:IhgRewardOffer[],summary=captured){
 const r:IhgPriceRequest={...request,query:{...request.query,checkIn:q.checkIn,checkOut:q.checkOut,payments:[...q.payments]}};
 // Two nights: base 200 + fee 20 + tax 20 reproduces the 240 stay total.
 const quotes=q.payments.includes('cash')?[{...flexQuote,cancellationDeadline:'2026-11-22T18:00:00',averageNightlyWithTaxes:120,stayTotalWithTaxes:240,charges:flexQuote.charges.map(charge=>({...charge,stayAmount:20}))}]:[];
 const fees=[{name:'Resort fee',description:'Reward applicability has not been verified',frequency:'PER_NIGHT',unit:null,computation:null,values:['25'],currency:'USD' as const,paidAtHotel:null}];
 const result:IhgPriceResult={...native,query:r.query,hotels:[{...pricedHotel,quotes,rewards:{summary,offers,fees:summary.status==='captured'?fees:[]}}],scanCoverage:{...native.scanCoverage!,catalogHotels:1,matchingHotels:1,withinDistanceHotels:1,selectedHotels:1,scannedHotels:1,scanUnattemptedHotels:0,stopReason:'completed'},paymentCoverage:{cash:{status:q.payments.includes('cash')?'available':'not-requested',detail:null},points:{status:q.payments.includes('points')?'unverified':'not-requested',detail:null},cash_points:{status:q.payments.includes('cash_points')?'unverified':'not-requested',detail:null}}};
 assert.equal(ihgPriceResultMatchesRequest(result,r),true);
 return {request:r,native:result};
}

test('pure points retain unknown cash fees beside usable cash',()=>{
 const q:HotelQuery={...rewardQuery,payments:['cash','points']};
 const hotel=projectedHotel(q,[{...observedOffer(),pointsCash:null}]);
 assert.equal(hotel.offers.find(o=>o.payment==='points')?.points?.amount,41000);
 assert.equal(hotel.offers.find(o=>o.payment==='points')?.cash?.mandatoryCharges,'unverified');
 assert.deepEqual(hotel.offers.find(o=>o.payment==='points')?.cash?.feeInformation.map(fee=>fee.name),['Resort fee']);
 assert.equal(hotel.offers.find(o=>o.payment==='cash'&&o.cancellation.refundable)?.cash?.total,240);
 assert.equal(hotel.paymentCoverage.points.status,'available');assert.equal(hotel.paymentCoverage.cash.status,'available');
});

test('a points-only request projects reward offers without cash, and validation accepts payment-only IHG searches',()=>{
 const q:HotelQuery={...rewardQuery,payments:['points']};assert.doesNotThrow(()=>validateIhgOrdinarySearch(q,{}));assert.doesNotThrow(()=>validateIhgOrdinarySearch({...rewardQuery,payments:['cash_points']},{}));assert.throws(()=>validateIhgOrdinarySearch(q,{scanLimit:1}),error=>error instanceof HotelError&&error.step==='scan-limit-unsupported');
 const {native}=rewardResult(q,[{...observedOffer(),pointsCash:null}]);assert.equal(native.status,'partial');assert.equal(native.paymentCoverage.cash.status,'not-requested');
 const hotel=normalizeIhgHotel(q,native);
 assert.deepEqual((hotel.offers??[]).map(offer=>[offer.payment,offer.points?.amount]),[['points',41000]]);assert.equal(hotel.paymentCoverage?.cash.status,'not-requested');assert.equal(hotel.paymentCoverage?.points.status,'available');
 assert.equal(hotel.offers.find(o=>o.payment==='cash'),undefined);
});

test('invalid reward arithmetic is an explicit points error that never discards cash, and reward-only failure remains covered',()=>{
 const bad:IhgRewardOffer={...observedOffer(),pointsCash:null,pointsOnly:{...observedPoints(),totalPoints:41001}};
 const q:HotelQuery={...rewardQuery,payments:['cash','points']},hotel=projectedHotel(q,[bad]),room=hotel;
 assert.equal(room.offers.find(o=>o.payment==='cash'&&o.cancellation.refundable)?.cash?.total,240);assert.equal(room.offers.some(o=>o.payment==='points'),false);
 assert.equal(hotel.paymentCoverage?.cash.status,'available');assert.equal(hotel.paymentCoverage?.points.status,'error');assert.match(hotel.paymentCoverage?.points.detail??'',/failed validation \(reward-points\)/);
 const only:HotelQuery={...rewardQuery,payments:['points']};
 const failed=projectIhgPriceResult(only,rewardResult(only,[bad]).native);assert.deepEqual(failed.hotels,[]);assert.equal(failed.scan.failedHotels,1);assert.match(failed.coverage,/selected properties produced no verified price/);
});

test('cash fee inclusion is downgraded when base plus not-included charges does not reproduce the stay total',()=>{
 const unproven={...flexQuote,charges:flexQuote.charges.filter(charge=>charge.kind==='FEE')};
 const unprovenResult:IhgPriceResult={...native,hotels:[{...pricedHotel,quotes:[unproven]}]};assert.equal(ihgPriceResultMatchesRequest(unprovenResult,request),true);const room=normalizeIhgHotel(query,unprovenResult);
 assert.equal(room.offers.find(o=>o.payment==='cash'&&o.cancellation.refundable)?.cash?.amount,360);assert.equal(room.offers.find(o=>o.payment==='cash'&&o.cancellation.refundable)?.cash?.total,undefined);assert.equal(room.offers.find(o=>o.payment==='cash'&&o.cancellation.refundable)?.cash?.taxesIncluded,'included');assert.equal(room.offers.find(o=>o.payment==='cash'&&o.cancellation.refundable)?.cash?.feesIncluded,'unverified');assert.equal(room.offers.find(o=>o.payment==='cash'&&o.cancellation.refundable)?.cash?.charges[0]?.includedInStayTotal,'unverified');
 const proven=normalizeIhgHotel(query,native);
 assert.equal(proven.offers.find(o=>o.payment==='cash'&&o.cancellation.refundable)?.cash?.feesIncluded,'included');assert.ok(proven.offers.find(o=>o.payment==='cash'&&o.cancellation.refundable)?.cash?.charges.every(charge=>charge.includedInStayTotal===true));
 assert.match(projectIhgPriceResult(query,unprovenResult).coverage??'',/Parking fees are not separately verified/);
});

test('refundable cash with observed cancellation terms beats a cheaper refundable quote without terms',()=>{
 const bare={...flexQuote,rateCode:'BARE',cancellation:null,averageNightlyBase:80,averageNightlyWithFees:80,averageNightlyWithTaxes:100,stayTotalWithTaxes:300,charges:[{name:'Taxes',kind:'TAX' as const,stayAmount:60,includedInBase:false,rules:[]}]};
 const bareResult:IhgPriceResult={...native,hotels:[{...pricedHotel,quotes:[bare,flexQuote]}]};assert.equal(ihgPriceResultMatchesRequest(bareResult,request),true);const room=normalizeIhgHotel(query,bareResult);
 assert.equal(room.offers.find(o=>o.payment==='cash'&&o.cancellation.refundable)?.rateCode,'FLEX');
});

test('pure points prefer a valid refundable reward rate, and an invalid refundable rate never masks a valid non-refundable one',()=>{
 const q:HotelQuery={...rewardQuery,payments:['cash','points']};
 const cheaperNonRefundable:IhgRewardOffer={...observedOffer(),rateCode:'NRWD',refundable:false,pointsCash:null,pointsOnly:{...observedPoints(),totalPoints:40000,averageDailyPoints:20000,daily:observedPoints().daily.map(row=>({...row,points:20000}))}};
 const refundable:IhgRewardOffer={...observedOffer(),refundable:true,pointsCash:null};
 for(const order of [[cheaperNonRefundable,refundable],[refundable,cheaperNonRefundable]]){
  const points=projectedHotel(q,order).offers.find(o=>o.payment==='points');assert.equal(points?.rateCode,'IVANI');assert.equal(points?.cancellation.refundable,true);assert.equal(points?.points?.amount,41000);
 }
 const invalidRefundable:IhgRewardOffer={...refundable,pointsOnly:{...observedPoints(),totalPoints:41001}};
 const hotel=projectedHotel(q,[invalidRefundable,cheaperNonRefundable]),points=hotel.offers.find(o=>o.payment==='points');
 assert.equal(points?.rateCode,'NRWD');assert.equal(points?.cancellation.refundable,false);assert.equal(points?.points?.amount,40000);
});

function configured(t:TestContext){
 class LocalSessions extends Sessions {override async locked<T>(source:string,profile:string,work:(directory:string)=>Promise<T>):Promise<T>{return work(this.ensure(source,profile));}}
 const {sessions,connection}=hotelConnectionFixture(t,{port:32123,token:'c'.repeat(64),sessions:root=>new LocalSessions(root)});
 const ihgDirectory=sessions.ensure('ihg',query.profile);
 const digest=createHash('sha256').update(JSON.stringify([connection.extensionId,connection.port,connection.token])).digest('hex');
 const route={version:1,source:'ihg',profile:query.profile,transport:{source:'hilton',profile:'transport'},connectionDigest:digest};
 const binding={version:1,source:'ihg',profile:query.profile,connectionDigest:digest,installationId:'d'.repeat(64),establishedAt:1,...expected};
 fs.writeFileSync(path.join(ihgDirectory,ihgOrdinaryRouteName),JSON.stringify(route)+'\n',{mode:0o600});fs.writeFileSync(path.join(ihgDirectory,ihgOrdinaryAccountName),JSON.stringify(binding)+'\n',{mode:0o600});
 return sessions;
}

test('the offline adapter remains unreachable when the installed host lacks hotel-ihg-search-v1',async t=>{
 const sessions=configured(t);let waited=0,closed=0;
 assert.doesNotThrow(()=>readBoundIhgOrdinaryConnection(query.profile,sessions));
 await assert.rejects(searchIhgOrdinary(query,{},{sessions,hostFactory:async()=>({async wait(){waited++;},async close(){closed++;}})}),error=>error instanceof HotelError&&error.code==='HOTEL_BROWSER_UPDATE_REQUIRED'&&error.step==='hotel-ihg-search-v1');
 assert.equal(waited,1);assert.equal(closed,1);
});

test('ordinary search proves the bound installation before and after one price operation',async t=>{
 const sessions=configured(t),installations:string[]=[];let expectedInstallationId:string|undefined,prices=0,closed=0;
 const result=await searchIhgOrdinary(query,{},{sessions,hostFactory:async (_connection,options)=>{expectedInstallationId=options?.expectedInstallationId;return {
  async wait(){},async installation(_signal,expectedId){installations.push(expectedId??'');return 'd'.repeat(64);},async ihgPrices(actual){prices++;assert.deepEqual(actual,request);return native;},async close(){closed++;},
 };}});
 assert.equal(expectedInstallationId,'d'.repeat(64));assert.deepEqual(installations,['d'.repeat(64),'d'.repeat(64)]);assert.equal(prices,1);assert.equal(closed,1);assert.equal(result.hotels[0]?.code,'TEST1');
});

test('ordinary IHG request has no count field and preserves the exact distance boundary',async t=>{
 const sessions=configured(t),seen:IhgPriceRequest[]=[];
 const run=(criteria:{maxDistanceKm?:number})=>searchIhgOrdinary(query,criteria,{sessions,hostFactory:async()=>({async wait(){},async installation(){return 'd'.repeat(64);},async ihgPrices(actual){seen.push(structuredClone(actual));return emptyIhgPriceResult(actual,'pricing-unavailable','offers');},async close(){}})});
 await assert.rejects(run({}),{code:'PRICING_UNAVAILABLE'});
 await assert.rejects(run({maxDistanceKm:12.5}),{code:'PRICING_UNAVAILABLE'});
 assert.deepEqual(seen.map(value=>[Object.hasOwn(value,'scanLimit'),value.maxDistanceKm]),[[false,48.28032],[false,12.5]]);
});

test('multi-property projection normalizes and ranks every returned hotel and aggregates partial failures',async()=>{
 const r:IhgPriceRequest={...request},hotel=(index:number):IhgPricedHotel=>{
  const total=330+index*3,code=`H${String(index).padStart(4,'0')}`,quote={...pricedHotel.quotes[1]!,averageNightlyWithTaxes:total/3,stayTotalWithTaxes:total,charges:[{...pricedHotel.quotes[1]!.charges[0]!,stayAmount:60+index*3}]};
  return {...pricedHotel,code,name:`Holiday Inn Synthetic ${index}`,distanceKm:27-index,roomLink:`https://www.ihg.com/hotels/us/en/find-hotels/select-roomrate?qSlH=${code}`,quotes:[quote]};
 };
 const hotels=Array.from({length:27},(_,index)=>hotel(index)),all:IhgPriceResult={...native,maxDistanceKm:r.maxDistanceKm,hotels,scanCoverage:{catalogHotels:27,matchingHotels:27,withinDistanceHotels:27,distanceUnknownHotels:0,selectedHotels:27,truncated:false,maxDistanceKm:r.maxDistanceKm,basis:'provider-straight-line-from-resolved-destination',extent:'requested-radius',scannedHotels:27,pricedHotels:27,failedHotels:0,scanUnattemptedHotels:0,stopReason:'completed',failures:[]},paymentCoverage:{...native.paymentCoverage,cash:{status:'available',detail:null}}};
 assert.equal(ihgPriceResultMatchesRequest(all,r),true);
 const projected=projectIhgPriceResult(query,all);assert.equal(projected.hotels.length,27);assert.equal(projected.hotels[0]?.code,'H0000');assert.equal(projected.hotels.at(-1)?.code,'H0026');assert.equal(Object.hasOwn(projected.scan,'scanLimit'),false);assert.equal(projected.scan.truncated,false);
 const unverified=hotel(0),verified=hotel(1);unverified.distanceKm=0;verified.distanceKm=10;unverified.quotes[0]!.charges[0]!.stayAmount=1;
 const ranked=projectIhgPriceResult(query,{...all,hotels:[unverified,verified],scanCoverage:{...all.scanCoverage!,catalogHotels:2,matchingHotels:2,withinDistanceHotels:2,selectedHotels:2,scannedHotels:2,pricedHotels:2}});
 assert.deepEqual(ranked.hotels.map(value=>value.code),['H0001','H0000']);assert.equal(ranked.hotels[1]!.offers[0]!.cash!.total,undefined);
 const partial:IhgPriceResult={...all,hotels:hotels.slice(0,2),scanCoverage:{...all.scanCoverage!,catalogHotels:3,matchingHotels:3,withinDistanceHotels:3,selectedHotels:3,scannedHotels:3,pricedHotels:2,failedHotels:1,failures:[{reason:'network-error',count:1}]}};
 assert.equal(ihgPriceResultMatchesRequest(partial,r),true);
 const evidence=projectIhgPriceResult(query,partial);assert.equal(evidence.hotels.length,2);assert.equal(evidence.scan.failedHotels,1);assert.equal(evidence.paymentCoverage.cash.failureCount,1);assert.match(evidence.paymentCoverage.cash.detail??'',/Partial coverage: 1 hotel pricing attempt/);
 const unavailable:IhgPriceResult={...partial,scanCoverage:{...partial.scanCoverage!,catalogHotels:4,matchingHotels:4,withinDistanceHotels:4,selectedHotels:4,scannedHotels:4,pricedHotels:2,failedHotels:2,failures:[{reason:'pricing-unavailable',count:1},{reason:'network-error',count:1}]}};
 assert.equal(ihgPriceResultMatchesRequest(unavailable,r),true);const split=projectIhgPriceResult(query,unavailable);
 assert.equal(split.scan.noVerifiedPriceHotels,1);assert.equal(split.scan.failedHotels,1);assert.equal(split.paymentCoverage.cash.failureCount,1);assert.match(split.coverage,/1 returned no verified price; 1 failed/);
 assert.match(split.paymentCoverage.points.detail??'',/no usable Reward Night data/);assert.match(split.paymentCoverage.points.detail??'',/Reward Night data was not captured/);
 const rendered=renderHotels(authenticatedFixture(evidence),{});for(const phrase of ['Catalog 3','matching 3','within boundary 3','distance unknown 0','selected 3','attempted 3','priced 2','no verified price 0','failed 1','unattempted 0','provider straight-line distance','IHG only','Catalog request used the requested radius','Provider 120-row catalog cap not reached','Every observed matching property inside the boundary was selected'])assert.ok(rendered.includes(phrase),phrase);
 const providerDefined=projectIhgPriceResult(query,{...partial,scanCoverage:{...partial.scanCoverage!,extent:'provider-defined',truncated:true}});
 assert.equal(providerDefined.scan.distanceCatalogExtent,'provider-defined');assert.equal(providerDefined.scan.truncated,true);assert.match(providerDefined.coverage,/opaque destination extent/);assert.match(renderHotels(authenticatedFixture(providerDefined),{}),/other in-boundary properties may be omitted/);
 const comparison=await compareHotels({targets:[{source:'ihg',profile:query.profile},{source:'hilton',profile:'synthetic'}],destination:query.destination,occupancy:query.occupancy,currency:query.currency,payments:query.payments,stays:{checkIn:query.checkIn,checkOut:query.checkOut},criteria:{maxDistanceKm:10}},{},async q=>q.source==='ihg'?authenticatedFixture(evidence):resultFixture(q));
 assert.match(renderComparison(comparison),/10 km applies independently to ihg, hilton provider-reported straight-line distance/);assert.match(renderComparison(comparison),/Catalog 3; matching 3; within boundary 3/);
 const budgetLimited:IhgPriceResult={...partial,scanCoverage:{...partial.scanCoverage!,failures:[{reason:'result-budget',count:1}]}};
 assert.equal(ihgPriceResultMatchesRequest(budgetLimited,r),true);
 const budgetEvidence=projectIhgPriceResult(query,budgetLimited);assert.match(budgetEvidence.coverage,/1 verified hotel result\(s\) were omitted by the aggregate result budget/);assert.match(budgetEvidence.paymentCoverage.cash.detail??'',/1 verified hotel result\(s\) omitted by the aggregate result budget/);assert.doesNotMatch(budgetEvidence.paymentCoverage.cash.detail??'',/pricing attempt\(s\) failed/);
});

test('empty IHG projections distinguish no in-boundary property from attempted properties with no verified price',()=>{
 const noBoundary:IhgPriceResult={...native,status:'complete',hotels:[],scanCoverage:{catalogHotels:3,matchingHotels:3,withinDistanceHotels:0,distanceUnknownHotels:3,selectedHotels:0,truncated:false,maxDistanceKm:request.maxDistanceKm,basis:'provider-straight-line-from-resolved-destination',extent:'requested-radius',scannedHotels:0,pricedHotels:0,failedHotels:0,scanUnattemptedHotels:0,stopReason:'completed',failures:[]},paymentCoverage:{cash:{status:'unverified',detail:'No in-boundary property was selected.'},points:{status:'unverified',detail:'No in-boundary property was selected.'},cash_points:{status:'not-requested',detail:null}}};
 assert.equal(ihgPriceResultMatchesRequest(noBoundary,request),true);const boundaryEvidence=projectIhgPriceResult(query,noBoundary);assert.deepEqual(boundaryEvidence.hotels,[]);assert.equal(boundaryEvidence.scan.selectedHotels,0);assert.equal(boundaryEvidence.scan.noVerifiedPriceHotels,0);assert.match(boundaryEvidence.coverage,/No observed matching IHG property was inside/);
 const noPrices:IhgPriceResult={...noBoundary,status:'partial',scanCoverage:{...noBoundary.scanCoverage!,withinDistanceHotels:2,distanceUnknownHotels:1,selectedHotels:2,scannedHotels:2,failedHotels:2,failures:[{reason:'pricing-unavailable',count:2}]}};
 assert.equal(ihgPriceResultMatchesRequest(noPrices,request),true);const priceEvidence=projectIhgPriceResult(query,noPrices);assert.deepEqual(priceEvidence.hotels,[]);assert.equal(priceEvidence.scan.selectedHotels,2);assert.equal(priceEvidence.scan.noVerifiedPriceHotels,2);assert.equal(priceEvidence.scan.failedHotels,0);assert.match(priceEvidence.coverage,/selected properties produced no verified price/);
});

test('a changed installation is rejected and the host still closes',async t=>{
 const sessions=configured(t);let closed=0;
 await assert.rejects(searchIhgOrdinary(query,{},{sessions,hostFactory:async()=>({async wait(){},async installation(){return 'e'.repeat(64);},async ihgPrices(){throw new Error('must not dispatch');},async close(){closed++;}})}),error=>error instanceof HotelError&&error.code==='PROFILE_MISMATCH');
 assert.equal(closed,1);
});

test('ordinary IHG failures preserve pricing, timeout, and cancellation meaning',async t=>{
 const sessions=configured(t);
 // Catalog destination ambiguity keeps the destination error; other catalog phases stay site-changed.
 for(const [status,phase,code] of [['pricing-unavailable','offers','PRICING_UNAVAILABLE'],['timeout','offers','HOTEL_SEARCH_TIMEOUT'],['cancelled','offers','HOTEL_SEARCH_CANCELLED'],
  ['query-unverified','catalog-destination-match','DESTINATION_AMBIGUOUS'],['query-unverified','catalog-destination-shape','DESTINATION_AMBIGUOUS'],['query-unverified','destination-clarify','DESTINATION_AMBIGUOUS'],
  ['site-changed','catalog-input-config','SITE_CHANGED'],['site-changed','catalog-config-timeout-page','SITE_CHANGED'],['site-changed','catalog-config-accessor','SITE_CHANGED'],['site-changed','catalog-destination-response-status','SITE_CHANGED'],
  ['query-unverified','offers-projection-currency-absent','SITE_CHANGED'],['query-unverified','offers-projection-currency-unsupported','SITE_CHANGED'],
  ['site-changed','offers-projection-products-absent','SITE_CHANGED'],['site-changed','offers-projection-products-type','SITE_CHANGED'],['site-changed','offers-projection-products-limit','SITE_CHANGED'],
  ['site-changed','offers-projection-rate-plans-absent','SITE_CHANGED'],['site-changed','offers-projection-rate-plans-type','SITE_CHANGED'],['site-changed','offers-projection-rate-plans-limit','SITE_CHANGED'],
  ['site-changed','offers-projection-offers-absent','SITE_CHANGED'],['site-changed','offers-projection-offers-type','SITE_CHANGED'],['site-changed','offers-projection-offers-limit','SITE_CHANGED']] as const){
  const failed=emptyIhgPriceResult(request,status,phase);
  await assert.rejects(searchIhgOrdinary(query,{},{sessions,hostFactory:async()=>({async wait(){},async installation(){return 'd'.repeat(64);},async ihgPrices(){return failed;},async close(){}})}),error=>error instanceof HotelError&&error.code===code&&error.step===`ihg-${phase}`);
 }
 // A failed aggregate has no compile-only result-level reward alias.
 const pointsQuery:HotelQuery={...query,payments:['points']},pointsRequest:IhgPriceRequest={...request,query:{...request.query,payments:['points']}};
 const explained=emptyIhgPriceResult(pointsRequest,'pricing-unavailable','offers-definitions');
 await assert.rejects(searchIhgOrdinary(pointsQuery,{},{sessions,hostFactory:async()=>({async wait(){},async installation(){return 'd'.repeat(64);},async ihgPrices(){return explained;},async close(){}})}),error=>error instanceof HotelError&&error.code==='PRICING_UNAVAILABLE'&&error.step==='ihg-offers-definitions');
 for(const [reason,code] of [['timeout','HOTEL_SEARCH_TIMEOUT'],['cancelled','HOTEL_SEARCH_CANCELLED']] as const){
  await assert.rejects(searchIhgOrdinary(query,{},{sessions,hostFactory:async()=>({async wait(){},async installation(){return 'd'.repeat(64);},async ihgPrices(){throw new HotelHostError(reason);},async close(){}})}),error=>error instanceof HotelError&&error.code===code&&error.step===`ihg-host-${reason==='timeout'?'timeout':'cancelled'}`);
 }
});


test('blank optional reward fee descriptions preserve all mixed options',()=>{
 const {native}=rewardResult(rewardQuery,[observedOffer()]);
 first(first(native.hotels,'hotel').rewards.fees,'fee').description='   ';
 const hotel=normalizeIhgHotel(rewardQuery,native);
 assert.equal(hotel.paymentCoverage?.cash_points.status,'available');
 assert.equal(hotel.offers.filter(o=>o.payment==='cash_points').length,6);
 assert.equal(first(hotel.offers.find(o=>o.payment==='points')?.cash?.feeInformation,'fee').description,undefined);
});

test('invalid reward-only inventory preserves its covered normalization failure when cash was also requested',()=>{
 const bad={...observedOffer(),pointsOnly:{...observedPoints(),totalPoints:41001}};
 const {native,request:r}=rewardResult(rewardQuery,[bad]);
 first(native.hotels,'hotel').quotes=[];native.paymentCoverage.cash={status:'unverified',detail:null};
 assert.ok(ihgPriceResultMatchesRequest(native,r));
 const projected=projectIhgPriceResult(rewardQuery,native);assert.deepEqual(projected.hotels,[]);assert.equal(projected.scan.failedHotels,1);assert.match(projected.paymentCoverage.points.detail??'',/returned hotel\(s\) failed normalization/);
});


test('single search and comparison explain reward budget exclusions without hiding eligible cash',async()=>{
 const q:HotelQuery={...rewardQuery,payments:['cash','points']};
 const {native}=rewardResult(q,[{...observedOffer(),pointsCash:null}]);
 const result=projectIhgPriceResult(q,native,{budgets:{cash:{max:400},points:{program:'IHG One Rewards',max:50000}}});
 assert.equal(result.scan?.budgetUnverifiedOffers,1);
 const text=renderHotels(authenticatedFixture(result),{});
 const line='1 offer(s) excluded because their complete cash or points cost could not be verified against the supplied budgets; this is not proof of unavailability.';
 assert.ok(text.includes(line));
 assert.match(text,/Cancellation policy: Cancel before arrival\./);
 const projected=hotelJSON(authenticatedFixture(result));
 assert.equal(projected.scan?.budgetUnverifiedOffers,1);
 assert.deepEqual(projected.hotels[0]!.offers!.map(offer=>offer.payment),['cash']);
 const comparison=await compareHotels({targets:[{source:'ihg',profile:q.profile}],destination:q.destination,occupancy:q.occupancy,currency:q.currency,payments:q.payments,stays:{checkIn:q.checkIn,checkOut:q.checkOut}},{},async()=>authenticatedFixture(result));
 assert.ok(renderComparison(comparison).includes(line));
 const unconstrained=projectIhgPriceResult(q,native);
 assert.equal(unconstrained.scan?.budgetUnverifiedOffers,0);
 assert.doesNotMatch(renderHotels(authenticatedFixture(unconstrained),{}),/offer\(s\) excluded/);
});

test('IHG retrieval and final-proof signed-out errors close without credential recovery',async t=>{
 const sessions=configured(t);
 for(const phase of ['offers','final-account'] as const){
  let closed=0,recoveries=0;
  await assert.rejects(withIhgRecovery(query.profile,(expectedContext,signal)=>searchIhgOrdinary(query,{signal},{sessions,expectedContext,hostFactory:async()=>({async wait(){},async installation(){return 'd'.repeat(64);},async ihgPrices(actual){return emptyIhgPriceResult(actual,'signed-out',phase);},async close(){closed++;}})}),{sessions,recover:async()=>{recoveries++;}}),{code:'SIGNED_OUT'});
  assert.equal(closed,1);assert.equal(recoveries,0);
 }
});

test('native IHG fee arithmetic preserves its rounding tolerance and never adds a listed charge twice',async()=>{
 const {normalizeIhgHotel}=await import('../src/providers/ihg/normalize.js');
 const {ihgPriceFixture,ihgQuery}=await import('./fixtures/ihg-price.js');
 for(const [fee,verified] of [[40,true],[40.04,true],[40.06,false]] as const){
  const native=ihgPriceFixture();native.hotels[0].quotes[0].charges[0].stayAmount=fee;
  const cash=normalizeIhgHotel(ihgQuery,native).offers.find(o=>o.payment==='cash')!.cash!;
  assert.equal(cash.amount,240);assert.equal(cash.total,verified?240:undefined);
  assert.equal(cash.feesIncluded,verified?'included':'unverified');
  assert.equal(cash.charges[0]!.includedInStayTotal,verified?true:'unverified');
 }
});

const roomQuery={...ihgQuery,payments:['cash','points'] as typeof ihgQuery.payments};

test('returns distinct room types with cheapest cash prices and explicit period/taxes',()=>{
 const native=ihgPriceFixture(),hotel=native.hotels[0],quote=hotel.quotes[0];
 hotel.rewards.offers=[];
 hotel.quotes=[
  {...quote,refundable:false,rateCode:'HIGH',averageNightlyBase:130,averageNightlyWithFees:130,averageNightlyWithTaxes:150,stayTotalWithTaxes:300},
  {...quote,refundable:false,rateCode:'LOW'},
  {...quote,refundable:false,roomCode:'QUEEN',roomName:'2 Queen Premium',averageNightlyBase:110,averageNightlyWithFees:110,averageNightlyWithTaxes:130,stayTotalWithTaxes:260},
 ];
 const rooms=normalizeIhgHotel(roomQuery,native).offers;
 assert.equal(rooms.length,2);
 assert.deepEqual(rooms.map(room=>room.rooms[0]!.code),['KING','QUEEN']);
 assert.equal(rooms[0]!.rooms[0]!.name,'1 King Standard');
 assert.equal(rooms[0]!.cash!.total,240);assert.equal(rooms[1]!.cash!.total,260);
 assert.equal(rooms[0]!.cash!.taxesIncluded,'included');assert.equal(rooms[0]!.cash!.feesIncluded,'included');
 assert.equal(rooms[0]!.cancellation.refundable,false);
});

test('keeps refundable, non-refundable and points alternatives from filtered native quotes',()=>{
 const native=ihgPriceFixture(),hotel=native.hotels[0],quote=hotel.quotes[0];
 hotel.quotes.push({...quote,refundable:false,rateCode:'ADVANCE',averageNightlyBase:80,averageNightlyWithFees:80,averageNightlyWithTaxes:100,stayTotalWithTaxes:200});
 const offers=normalizeIhgHotel(roomQuery,native).offers;
 assert.equal(offers.find(o=>o.payment==='cash'&&o.cancellation.refundable===false)!.cash!.total,200);
 assert.equal(offers.find(o=>o.payment==='cash'&&o.cancellation.refundable===true)!.cash!.total,240);
 assert.equal(offers.find(o=>o.payment==='points')!.points!.amount,41000);
 assert.equal(offers.find(o=>o.payment==='points')!.cash!.mandatoryCharges,'unverified');
});

test('fee breakdown is already in the stay total and preserves calculation rules',()=>{
 const native=ihgPriceFixture(),quote=native.hotels[0].quotes[0];
 quote.averageNightlyWithFees=110;
 quote.charges=[
  {name:'Resort Fee',kind:'FEE',stayAmount:20,includedInBase:false,rules:[{name:'Resort Fee',description:'Resort fee 10 USD per night',frequency:'PER_NIGHT',unit:'PER_PRODUCT',computation:'FLAT',currency:'USD',values:['10'],paidAtHotel:true}]},
  {name:'Tax',kind:'TAX',stayAmount:20,includedInBase:false,rules:[]},
 ];
 const cash=normalizeIhgHotel(roomQuery,native).offers.find(o=>o.payment==='cash')!.cash!;
 assert.equal(cash.total,240);assert.equal(cash.charges[0]!.stayAmount,20);
 assert.equal(cash.charges[0]!.includedInStayTotal,true);assert.equal(cash.charges[0]!.includedInBase,false);
 assert.equal(cash.charges[0]!.rules[0]!.frequency,'PER_NIGHT');assert.equal(cash.charges[0]!.rules[0]!.paidAtHotel,true);
});
