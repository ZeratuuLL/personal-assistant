import test from 'node:test';
import assert from 'node:assert/strict';
import {emptyIhgPriceResult,fallbackIhgPriceRewards,ihgDistanceBasis,ihgMaxDistanceKm,ihgPriceCashLimit,ihgPriceResponseLimit,ihgPriceRewardLimit,ihgPriceVersion,ihgPriceResultMatchesRequest,validIhgPriceRequest,validIhgPricedHotel,type IhgPriceRequest,type IhgPricedHotel,type IhgPriceScanCoverage} from '../src/hotel/providers/ihg/protocol.js';
import {hotelFrameLimit,hotelOperations,hotelPayloadLimit} from '../src/hotel/operations.js';
import {hotelVersionProbes} from '../src/hotel/version-probes.js';

const expected={salt:'a'.repeat(64),identityDigest:'b'.repeat(64)};
const request:IhgPriceRequest={source:'ihg',profile:'synthetic',action:'search-prices-v1',expected,query:{destination:'Synthetic City',checkIn:'2099-11-23',checkOut:'2099-11-26',adults:2,currency:'USD',payments:['cash']},maxDistanceKm:25,name:null,brand:null};
const quote=(index=0)=>({roomCode:'KING',roomName:'1 King Standard',description:'Room only',rateCode:'FLEX'+index,rateName:'Best Flexible',refundable:true,memberRate:true,cancellation:'Cancel before arrival.',cancellationDeadline:'2099-11-22T18:00:00',averageNightlyBase:100,averageNightlyWithFees:110,averageNightlyWithTaxes:120,stayTotalWithTaxes:360,charges:[]});
const hotel=(index:number,quotes=[quote()]):IhgPricedHotel=>{const code=`H${String(index).padStart(4,'0')}`;return {code,name:'Holiday Inn Synthetic '+index,address:'1 Test Street',brand:'Holiday Inn',availability:'AVAILABLE',distanceKm:index/10,rating:null,roomLink:`https://www.ihg.com/hotels/us/en/find-hotels/select-roomrate?qSlH=${code}`,quotes,rewards:fallbackIhgPriceRewards(request)};};
const catalog={catalogHotels:35,matchingHotels:35,withinDistanceHotels:35,distanceUnknownHotels:0,selectedHotels:35,truncated:false,maxDistanceKm:25,basis:ihgDistanceBasis,extent:'requested-radius' as const};
const coverage=(pricedHotels:number,failedHotels:number,scanUnattemptedHotels=0,failures:IhgPriceScanCoverage['failures']=[]):IhgPriceScanCoverage=>({...catalog,scannedHotels:pricedHotels+failedHotels,pricedHotels,failedHotels,scanUnattemptedHotels,stopReason:scanUnattemptedHotels?'time-budget':'completed',failures});
const payments={cash:{status:'available' as const,detail:null},points:{status:'not-requested' as const,detail:null},cash_points:{status:'not-requested' as const,detail:null}};
const result=(hotels:IhgPricedHotel[],scanCoverage:IhgPriceScanCoverage)=>({kind:'hotel-ihg-prices-v1',status:'complete',phase:'completed',proof:expected,query:request.query,observedAt:1,resolvedDestination:'Synthetic City, Test Region',hotels,maxDistanceKm:25,scanCoverage,paymentCoverage:payments,accountStage:null});

test('v30 request has no count ceiling and closes the distance bound',()=>{
 assert.equal(ihgPriceVersion,30);assert.equal(ihgMaxDistanceKm,160.9344);assert.equal(ihgPriceResponseLimit,4*1024*1024);assert.equal(ihgPriceCashLimit,192*1024);assert.equal(ihgPriceRewardLimit,96*1024);assert.equal(validIhgPriceRequest(request),true);
 for(const maxDistanceKm of [Number.MIN_VALUE,ihgMaxDistanceKm])assert.equal(validIhgPriceRequest({...request,maxDistanceKm}),true);
 for(const bad of [{...request,scanLimit:1},{...request,maxDistanceKm:0},{...request,maxDistanceKm:-1},{...request,maxDistanceKm:Infinity},{...request,maxDistanceKm:ihgMaxDistanceKm+0.0001},(({maxDistanceKm:_,...rest})=>rest)(request),{...request,extra:true}])assert.equal(validIhgPriceRequest(bad),false,JSON.stringify(bad));
});

test('IHG operation and probe expose a scoped v30 aggregate frame allowance',()=>{
 const accepted=hotelOperations['ihg-prices'].accept(request);assert.ok(accepted);assert.equal(accepted.frameLimit,ihgPriceResponseLimit+4096);assert.equal(hotelFrameLimit,256*1024+8192);assert.equal(hotelPayloadLimit,accepted.frameLimit);assert.equal(hotelVersionProbes.ihgPrices.version,30);
});

test('result accepts every independently valid in-bound hotel and truthful catalog/scan coverage',()=>{
 const hotels=Array.from({length:35},(_,index)=>hotel(index));const value=result(hotels,coverage(35,0));assert.equal(ihgPriceResultMatchesRequest(value,request),true);
 for(const [name,mutate] of [['selected',(v:any)=>v.scanCoverage.selectedHotels=34],['count-limit-field',(v:any)=>v.scanCoverage.unattemptedHotels=1],['scan-unattempted',(v:any)=>v.scanCoverage.scanUnattemptedHotels=1],['priced',(v:any)=>v.scanCoverage.pricedHotels=34],['basis',(v:any)=>v.scanCoverage.basis='road'],['hotel-cap',(v:any)=>v.hotels.push(v.hotels[0])],['duplicate-code',(v:any)=>v.hotels[1].code=v.hotels[0].code],['missing-distance',(v:any)=>v.hotels[0].distanceKm=null],['outside-boundary',(v:any)=>v.hotels[0].distanceKm=25.0001],['private',(v:any)=>v.hotels[0].name='api_key=PRIVATE']] as const){const copy=structuredClone(value);mutate(copy);assert.equal(ihgPriceResultMatchesRequest(copy,request),false,name);}
});

test('catalog coverage treats an exact 120-row response as incomplete even without scan-limit omissions',()=>{
 const one=hotel(0),scan={catalogHotels:120,matchingHotels:1,withinDistanceHotels:1,distanceUnknownHotels:0,selectedHotels:1,truncated:true,maxDistanceKm:25,basis:ihgDistanceBasis,extent:'requested-radius',scannedHotels:1,pricedHotels:1,failedHotels:0,scanUnattemptedHotels:0,stopReason:'completed',failures:[]} satisfies IhgPriceScanCoverage;
 const value=result([one],scan);assert.equal(ihgPriceResultMatchesRequest(value,request),true);
 assert.equal(ihgPriceResultMatchesRequest({...value,scanCoverage:{...scan,truncated:false}},request),false);
});

test('opaque provider extent is valid only when catalog coverage remains truncated',()=>{
 const one=hotel(0),scan={...coverage(1,0),withinDistanceHotels:1,selectedHotels:1,extent:'provider-defined' as const,truncated:true};
 const value=result([one],scan);assert.equal(ihgPriceResultMatchesRequest(value,request),true);
 assert.equal(ihgPriceResultMatchesRequest({...value,scanCoverage:{...scan,truncated:false}},request),false);
});

test('result reports finite aggregated failures and distinguishes catalog truncation from scan-time unattempted hotels',()=>{
 const failureCoverage=coverage(0,10,25,[{reason:'network-error',count:4},{reason:'site-changed',count:6}]);const value={...emptyIhgPriceResult(request,'partial','completed'),resolvedDestination:'Synthetic City, Test Region',scanCoverage:failureCoverage,paymentCoverage:{...emptyIhgPriceResult(request).paymentCoverage,cash:{status:'unverified' as const,detail:'25 selected hotels were not attempted because the scan stopped for time-budget.'}}};assert.equal(ihgPriceResultMatchesRequest(value,request),true);
 for(const failures of [[{reason:'site-changed',count:6},{reason:'network-error',count:4}],[{reason:'PRIVATE',count:10}],[{reason:'network-error',count:9}],[{reason:'network-error',count:0}]])assert.equal(ihgPriceResultMatchesRequest({...value,scanCoverage:{...failureCoverage,failures}},request),false);
 assert.equal(failureCoverage.scanUnattemptedHotels,25,'selected candidates not reached');
 const partial={...result([hotel(0)],coverage(1,0,34)),status:'partial',paymentCoverage:{...payments,cash:{status:'available' as const,detail:'34 selected hotels were not attempted.'}}};assert.equal(ihgPriceResultMatchesRequest(partial,request),true);
 assert.equal(ihgPriceResultMatchesRequest({...partial,paymentCoverage:payments},request),false,'unattempted success requires partial payment detail');
});

test('cash-only partial success is limited to a disclosed mid-scan 403 or 429 stop',()=>{
 const one=hotel(0),base=result([one],coverage(1,0));
 const partial={...base,status:'partial' as const};
 assert.equal(ihgPriceResultMatchesRequest(partial,request),false);
 for(const reason of ['access-denied','rate-limited'] as const){
  const stopped={...partial,scanCoverage:{...catalog,scannedHotels:2,pricedHotels:1,failedHotels:1,scanUnattemptedHotels:33,stopReason:reason,failures:[{reason,count:1}]},paymentCoverage:{...payments,cash:{status:'available' as const,detail:`33 selected hotels were not attempted because the scan stopped for ${reason}.`}}};
  assert.equal(ihgPriceResultMatchesRequest(stopped,request),true,reason);
 }
});

test('strict per-hotel and aggregate budgets reject oversized or private results',()=>{
 const heavyQuotes=Array.from({length:20},(_,index)=>({...quote(index),description:'d'.repeat(4000),cancellation:'c'.repeat(4000)}));const one=hotel(0,heavyQuotes);assert.equal(validIhgPricedHotel(one,request),true);const hotels=Array.from({length:30},(_,index)=>({...one,code:`H${String(index).padStart(4,'0')}`,name:'Holiday Inn Synthetic '+index,roomLink:`https://www.ihg.com/hotels/us/en/find-hotels/select-roomrate?qSlH=H${String(index).padStart(4,'0')}`}));const value=result(hotels,coverage(30,0,5));assert.ok(new TextEncoder().encode(JSON.stringify(value)).byteLength>ihgPriceResponseLimit);assert.equal(ihgPriceResultMatchesRequest(value,request),false);
 const privateResult={...result([hotel(0)],{...catalog,scannedHotels:1,pricedHotels:1,failedHotels:0,scanUnattemptedHotels:34,stopReason:'time-budget',failures:[]}),private:'PRIVATE'};assert.equal(ihgPriceResultMatchesRequest(privateResult,request),false);
});
