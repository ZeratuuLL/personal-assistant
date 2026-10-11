import test from 'node:test';
import assert from 'node:assert/strict';
import {emptyIhgPriceResult,fallbackIhgPriceRewards,ihgMaxDistanceKm,ihgPriceCashLimit,ihgPriceResponseLimit,ihgPriceRewardLimit,ihgPriceVersion,ihgPriceResultMatchesRequest,validIhgPriceRequest,validIhgPricedHotel,type IhgPriceRequest,type IhgPricedHotel,type IhgPriceScanCoverage} from '../src/hotel/providers/ihg/protocol.js';
import {hotelFrameLimit,hotelOperations,hotelPayloadLimit} from '../src/hotel/operations.js';
import {hotelVersionProbes} from '../src/hotel/version-probes.js';

const expected={salt:'a'.repeat(64),identityDigest:'b'.repeat(64)};
const request:IhgPriceRequest={source:'ihg',profile:'synthetic',action:'search-prices-v2',expected,query:{destination:'Synthetic City',checkIn:'2099-11-23',checkOut:'2099-11-26',adults:2,currency:'USD',payments:['cash']},maxDistanceKm:25,name:null,brand:null};
const quote=(index=0)=>({roomCode:'KING',roomName:'1 King Standard',description:'Room only',rateCode:'FLEX'+index,rateName:'Best Flexible',refundable:true,memberRate:true,cancellation:'Cancel before arrival.',cancellationDeadline:'2099-11-22T18:00:00',averageNightlyBase:100,averageNightlyWithFees:110,averageNightlyWithTaxes:120,stayTotalWithTaxes:360,charges:[]});
const hotel=(index:number,quotes=[quote()]):IhgPricedHotel=>{const code=`H${String(index).padStart(4,'0')}`;return {code,name:'Holiday Inn Synthetic '+index,address:'1 Test Street',brand:'Holiday Inn',availability:'AVAILABLE',distanceKm:index/10,rating:null,roomLink:`https://www.ihg.com/hotels/us/en/find-hotels/select-roomrate?qSlH=${code}`,quotes,rewards:fallbackIhgPriceRewards(request)};};
const catalog={hotels:35,matching:35,withinDistance:35,distanceUnknown:0,extent:'requested-radius' as const,stopReason:'completed' as const};
const coverage=(priced:number,failed:number,unattempted=0,noVerifiedPrice=0):IhgPriceScanCoverage=>({catalog,attempts:{attempted:priced+failed+noVerifiedPrice,noVerifiedPrice,failed,stopReason:unattempted?'time-budget':'completed'},maxDistanceKm:25});
const payments={cash:{status:'available' as const,detail:null},points:{status:'not-requested' as const,detail:null},cash_points:{status:'not-requested' as const,detail:null}};
const result=(hotels:IhgPricedHotel[],scanCoverage:IhgPriceScanCoverage)=>({kind:'hotel-ihg-prices-v1',status:'complete',phase:'completed',proof:expected,query:request.query,observedAt:1,resolvedDestination:'Synthetic City, Test Region',hotels,maxDistanceKm:25,scanCoverage,paymentCoverage:payments,accountStage:null});

test('v32 request has no count ceiling and closes the distance bound',()=>{
 assert.equal(ihgPriceVersion,32);assert.equal(ihgMaxDistanceKm,160.9344);assert.equal(ihgPriceResponseLimit,256*1024);assert.equal(ihgPriceCashLimit,192*1024);assert.equal(ihgPriceRewardLimit,96*1024);assert.equal(validIhgPriceRequest(request),true);
 for(const maxDistanceKm of [Number.MIN_VALUE,ihgMaxDistanceKm])assert.equal(validIhgPriceRequest({...request,maxDistanceKm}),true);
 for(const bad of [{...request,scanLimit:1},{...request,maxDistanceKm:0},{...request,maxDistanceKm:-1},{...request,maxDistanceKm:Infinity},{...request,maxDistanceKm:ihgMaxDistanceKm+0.0001},(({maxDistanceKm:_,...rest})=>rest)(request),{...request,extra:true},{...request,action:'search-prices-v1'}])assert.equal(validIhgPriceRequest(bad),false,JSON.stringify(bad));
});

test('IHG operation and probe use the ordinary shared frame allowance',()=>{
 const accepted=hotelOperations['ihg-prices'].accept(request);assert.ok(accepted);assert.equal(accepted.frameLimit,hotelFrameLimit);assert.equal(hotelFrameLimit,256*1024+8192);assert.equal(hotelPayloadLimit,hotelFrameLimit);assert.equal(hotelVersionProbes.ihgPrices.version,32);
});

test('result accepts all valid in-bound hotels and rejects derived or inconsistent scan fields',()=>{
 const hotels=Array.from({length:35},(_,index)=>hotel(index));const value=result(hotels,coverage(35,0));assert.equal(ihgPriceResultMatchesRequest(value,request),true);
 for(const [name,mutate] of [['derived-selected',(v:any)=>v.scanCoverage.catalog.selected=35],['derived-unattempted',(v:any)=>v.scanCoverage.attempts.unattempted=0],['priced-mismatch',(v:any)=>v.scanCoverage.attempts.failed=1],['hotel-cap',(v:any)=>v.hotels.push(v.hotels[0])],['duplicate-code',(v:any)=>v.hotels[1].code=v.hotels[0].code],['missing-distance',(v:any)=>v.hotels[0].distanceKm=null],['outside-boundary',(v:any)=>v.hotels[0].distanceKm=25.0001],['private',(v:any)=>v.hotels[0].name='api_key=PRIVATE']] as const){const copy=structuredClone(value);mutate(copy);assert.equal(ihgPriceResultMatchesRequest(copy,request),false,name);}
});

test('catalog cap and opaque extent remain valid independent facts',()=>{
 const one=hotel(0),capped:IhgPriceScanCoverage={catalog:{hotels:120,matching:1,withinDistance:1,distanceUnknown:0,extent:'requested-radius',stopReason:'completed'},attempts:{attempted:1,noVerifiedPrice:0,failed:0,stopReason:'completed'},maxDistanceKm:25};
 assert.equal(ihgPriceResultMatchesRequest(result([one],capped),request),true);
 const opaque:IhgPriceScanCoverage={...capped,catalog:{...capped.catalog,hotels:1,extent:'provider-defined',stopReason:'completed'}};
 assert.equal(ihgPriceResultMatchesRequest(result([one],opaque),request),true);
});

test('attempt partition and stop reason are closed',()=>{
 const partial=coverage(0,10,25),value={...emptyIhgPriceResult(request,'partial','completed'),resolvedDestination:'Synthetic City, Test Region',scanCoverage:partial,paymentCoverage:{...emptyIhgPriceResult(request).paymentCoverage,cash:{status:'unverified' as const,detail:'25 selected hotels were not attempted because the scan stopped for time-budget.'}}};
 assert.equal(ihgPriceResultMatchesRequest(value,request),true);
 for(const mutate of [(scan:any)=>scan.attempts.failed=11,(scan:any)=>scan.attempts.stopReason='completed',(scan:any)=>scan.attempts.reason='network-error']){const scan=structuredClone(partial);mutate(scan);assert.equal(ihgPriceResultMatchesRequest({...value,scanCoverage:scan},request),false);}
 const disclosed={...result([hotel(0)],coverage(1,0,34)),status:'partial',paymentCoverage:{...payments,cash:{status:'available' as const,detail:'34 selected hotels were not attempted.'}}};assert.equal(ihgPriceResultMatchesRequest(disclosed,request),true);assert.equal(ihgPriceResultMatchesRequest({...disclosed,paymentCoverage:payments},request),false);
});

test('strict per-hotel and aggregate budgets reject oversized or private results',()=>{
 const heavyQuotes=Array.from({length:20},(_,index)=>({...quote(index),description:'d'.repeat(4000),cancellation:'c'.repeat(4000)}));const one=hotel(0,heavyQuotes);assert.equal(validIhgPricedHotel(one,request),true);const hotels=Array.from({length:30},(_,index)=>({...one,code:`H${String(index).padStart(4,'0')}`,name:'Holiday Inn Synthetic '+index,roomLink:`https://www.ihg.com/hotels/us/en/find-hotels/select-roomrate?qSlH=H${String(index).padStart(4,'0')}`}));const value=result(hotels,coverage(30,0,5));assert.ok(new TextEncoder().encode(JSON.stringify(value)).byteLength>ihgPriceResponseLimit);assert.equal(ihgPriceResultMatchesRequest(value,request),false);
 const privateResult={...result([hotel(0)],coverage(1,0,34)),private:'PRIVATE'};assert.equal(ihgPriceResultMatchesRequest(privateResult,request),false);
});
