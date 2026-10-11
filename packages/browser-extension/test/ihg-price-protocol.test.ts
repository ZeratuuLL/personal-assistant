import test from 'node:test';
import assert from 'node:assert/strict';
import {emptyIhgPriceResult,fallbackIhgPriceRewards,ihgOffersPagePhases,ihgPricePhases,ihgPriceResultMatchesRequest,validIhgPriceRewards,type IhgPriceRequest,type IhgRewardSummary} from '../src/hotel/providers/ihg/protocol.js';

const expected={salt:'a'.repeat(64),identityDigest:'b'.repeat(64)};
const request:IhgPriceRequest={source:'ihg',profile:'synthetic',action:'search-prices-v2',expected,query:{destination:'Synthetic City',checkIn:'2099-11-23',checkOut:'2099-11-26',adults:2,currency:'USD',payments:['cash','points']},maxDistanceKm:25,name:null,brand:'Holiday Inn'};
const absent:IhgRewardSummary={status:'absent',rewardPlans:'none',rewardOffers:'none',correlated:'none',pointsOnly:'none',pointsCash:'none',options:'none',reasons:[],mixedDropped:false};

test('IHG v32 retains the closed offers phase table and exact empty-result envelope',()=>{
 for(const phase of ihgOffersPagePhases)assert.ok((ihgPricePhases as readonly string[]).includes(phase),phase);
 for(const phase of ['offers-projection-products','offers-projection-currency','offers-projection-offers-missing','offers-projection-','offers-projection-USD','api_key=PRIVATE'])assert.equal(ihgPriceResultMatchesRequest(emptyIhgPriceResult(request,'site-changed',phase as any),request),false,phase);
 const pending=emptyIhgPriceResult(request);assert.equal(pending.status,'migration-pending');assert.equal(Object.hasOwn(pending,'scanLimit'),false);assert.equal(pending.maxDistanceKm,25);assert.equal(pending.scanCoverage,null);assert.equal(ihgPriceResultMatchesRequest(pending,request),true);
 assert.equal(ihgPriceResultMatchesRequest({...pending,private:'PRIVATE'},request),false);
});

test('reward validation remains request-bound and rejects private nested data',()=>{
 const notRequested={...request,query:{...request.query,payments:['cash' as const]}};assert.equal(validIhgPriceRewards(fallbackIhgPriceRewards(notRequested),notRequested),true);
 assert.equal(validIhgPriceRewards(fallbackIhgPriceRewards(request),request),true);
 assert.equal(validIhgPriceRewards({...fallbackIhgPriceRewards(request),summary:absent,private:'PRIVATE'},request),false);
 const privateSummary={...fallbackIhgPriceRewards(request),fees:[{name:'api_key=PRIVATE',description:null,frequency:null,unit:null,computation:null,values:[],currency:null,paidAtHotel:null}]};assert.equal(validIhgPriceRewards(privateSummary,request),false);
});

test('v23 account stages remain limited to terminal account failures',()=>{
 const stamp=(status:Parameters<typeof emptyIhgPriceResult>[1],phase:Parameters<typeof emptyIhgPriceResult>[2],accountStage:unknown)=>({...emptyIhgPriceResult(request,status,phase),accountStage});
 for(const status of ['signed-out','identity-mismatch','timeout','access-denied','challenge','network-error','site-changed'] as const)for(const phase of ['initial-account','final-account'] as const)assert.equal(ihgPriceResultMatchesRequest(stamp(status,phase,'ihg-controls-unavailable'),request),true,status+phase);
 assert.equal(ihgPriceResultMatchesRequest(stamp('cancelled','initial-account','ihg-controls-unavailable'),request),false);
 assert.equal(ihgPriceResultMatchesRequest(stamp('timeout','cleanup','ihg-controls-unavailable'),request),false);
});
