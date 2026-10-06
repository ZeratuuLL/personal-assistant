import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type {createHotelHost,HotelHost} from '../../browser-extension/src/hotel/host.js';
import {HotelHostError} from '../../browser-extension/src/hotel/host.js';
import type {HyattPublicPriceRequest} from '../../browser-extension/src/hotel/hyatt-public-price-protocol.js';
import {searchHyattOrdinary} from '../src/hyatt-public-search.js';
import {HotelError} from '../src/errors.js';
import {validateHotelResult,renderHotels,hotelJSON} from '../src/search.js';
import type {HotelQuery} from '../src/types.js';
import {hyattQuery,hyattFixture,readyHyattInitialResponse} from './fixtures/hyatt-public.js';

const query:HotelQuery={...hyattQuery,payments:['cash','points']};
function overlap(request:HyattPublicPriceRequest){
 const result=readyHyattInitialResponse(request);
 if(!('initialData' in result)||!result.initialData)throw Error('fixture');
 const data=result.initialData,first=data.properties[0]!;
 data.properties.push({...first,code:data.payment==='cash'?'hyatt-cash1':'hyatt-points1',name:data.payment==='cash'?'Cash only Hyatt':'Points only Hyatt'});
 data.candidateCount=data.payment==='cash'?4:3;data.scannedCount=data.candidateCount;data.rejections=[{reason:'status',count:data.candidateCount-2}];
 return result;
}
test('combined search serializes independent hosts and awaits cleanup under one profile lock',async t=>{
 const f=hyattFixture(t);await f.route();const events:string[]=[],hosts:HotelHost[]=[];
 let finishClose!:()=>void,closing!:()=>void;
 const closeStarted=new Promise<void>(resolve=>closing=resolve),releaseClose=new Promise<void>(resolve=>finishClose=resolve);
 const hostFactory:typeof createHotelHost=async()=>{
  const index=hosts.length+1;events.push(`create-${index}`);
  const host:HotelHost={...f.host,wait:async()=>{events.push(`wait-${index}`);},checkHyatt:async request=>{events.push(`proof-${index}`);return f.host.checkHyatt!(request,new AbortController().signal);},hyattPublicPrices:async request=>{
   events.push(`capture-${request.query.payment??'cash'}`);assert.equal(request.tabId,undefined);
   await assert.rejects(f.sessions.locked('hilton','transport',async()=>{}),{code:'PROFILE_BUSY'});return overlap(request);
  },close:async()=>{events.push(`close-start-${index}`);if(index===2){closing();await releaseClose;}await assert.rejects(f.sessions.locked('hilton','transport',async()=>{}),{code:'PROFILE_BUSY'});events.push(`close-end-${index}`);}};
  hosts.push(host);return host;
 };
 const running=searchHyattOrdinary({...query,payments:['points','cash']},{},{sessions:f.sessions,hostFactory,signal:new AbortController().signal});
 await closeStarted;
 assert.deepEqual(events,['create-1','wait-1','proof-1','close-start-1','close-end-1','create-2','wait-2','capture-cash','close-start-2']);assert.equal(hosts.length,2);finishClose();
 const result=await running;assert.equal(hosts.length,4);assert.notEqual(hosts[1],hosts[2]);
 assert.deepEqual(events,['create-1','wait-1','proof-1','close-start-1','close-end-1','create-2','wait-2','capture-cash','close-start-2','close-end-2','create-3','wait-3','capture-points','close-start-3','close-end-3','create-4','wait-4','proof-4','close-start-4','close-end-4']);
 assert.deepEqual(result.query.payments,['points','cash']);validateHotelResult(result,result.query);
 await f.sessions.locked('hilton','transport',async()=>{});assert.equal(fs.readFileSync(path.join(f.bridge,'account.json'),'utf8'),'not-an-account');
});
test('combined captures merge unique codes and retain offer times, per-hotel coverage and unknown candidate union',async t=>{
 const f=hyattFixture(t);await f.route();const captureTimes:string[]=[];f.hooks.response=request=>{const response=overlap(request);if(!('initialData' in response)||!response.initialData)throw Error('fixture');captureTimes.push(new Date(response.initialData.observedAt).toISOString());return response;};
 const result=await f.search(query),cashAt=captureTimes[0]!,pointsAt=captureTimes[1]!;
 validateHotelResult(result,query);assert.deepEqual(f.events,['wait','public','close','wait','public','close']);
 assert.equal(result.hotels.length,3);assert.equal(result.capturedAt,pointsAt);assert.equal(result.scan!.candidateHotels,null);assert.equal(result.scan!.scannedHotels,null);
 assert.equal(result.scan!.pricedHotels,3);assert.equal(result.scan!.eligibleHotels,3);assert.equal(result.scan!.budgetUnverifiedOffers,0);
 assert.deepEqual(result.scan!.captures,[{payment:'cash',candidateHotels:4,scannedHotels:4,truncated:false,capturedAt:cashAt},{payment:'points',candidateHotels:3,scannedHotels:3,truncated:false,capturedAt:pointsAt}]);
 const shared=result.hotels.find(hotel=>hotel.code==='hyatt-miads')!,cashOnly=result.hotels.find(hotel=>hotel.code==='hyatt-cash1')!,pointsOnly=result.hotels.find(hotel=>hotel.code==='hyatt-points1')!;
 assert.deepEqual(shared.offers!.map(offer=>offer.payment),['cash','points']);assert.notEqual(shared.offers![0]!.id,shared.offers![1]!.id);
 assert.deepEqual(shared.offers!.map(offer=>offer.capturedAt),[cashAt,pointsAt]);assert.equal(shared.roomsCapturedAt,pointsAt);assert.equal(cashOnly.roomsCapturedAt,cashAt);assert.equal(pointsOnly.roomsCapturedAt,pointsAt);
 assert.equal(shared.paymentCoverage!.cash.status,'available');assert.equal(shared.paymentCoverage!.points.status,'available');
 assert.equal(cashOnly.paymentCoverage!.cash.status,'available');assert.equal(cashOnly.paymentCoverage!.points.status,'unverified');
 assert.equal(pointsOnly.paymentCoverage!.cash.status,'unverified');assert.equal(pointsOnly.paymentCoverage!.points.status,'available');
 assert.equal(result.paymentCoverage!.cash.status,'available');assert.equal(result.paymentCoverage!.points.status,'available');
 assert.match(result.coverage,/3 unique priced hotels/);assert.match(result.coverage,/sequentially, not simultaneously/);assert.match(result.coverage,/union.*unknown/);
 const text=renderHotels(result,{});assert.match(text,/USD 155.17 per room\/night, from average/);assert.match(text,/21,000 World of Hyatt points per room\/night, from/);assert.match(text,/candidate.*union|union.*candidate/);assert.match(text,/cash.*4.*4/i);assert.match(text,/points.*3.*3/i);assert.doesNotMatch(text,/7 candidates|7 scanned|63,000/);
 const json=hotelJSON(result);assert.equal(json.scan!.candidateHotels,null);assert.equal(json.hotels.find(hotel=>hotel.code==='hyatt-miads')!.offers!.length,2);
 const budget=await f.search(query,{budgets:{points:{program:'World of Hyatt',max:100000}}});
 assert.equal(budget.scan!.budgetUnverifiedOffers,2);assert.equal(budget.scan!.eligibleHotels,2);assert.equal(budget.hotels.find(hotel=>hotel.code==='hyatt-miads')!.offers![1]!.eligibility,'budget-unverified');
 const allUnverified=await f.search(query,{budgets:{cash:{max:10000},points:{program:'World of Hyatt',max:100000}}});assert.equal(allUnverified.scan!.budgetUnverifiedOffers,4);assert.equal(allUnverified.scan!.eligibleHotels,0);assert.equal(hotelJSON(allUnverified).hotels.length,0);
});
test('second capture errors and cleanup failures suppress all combined success without retry',async t=>{
 const f=hyattFixture(t);await f.route();
 for(const reason of ['timeout','cancelled','cleanup-failed','connection-required'] as const){
  f.events.length=0;let captures=0;f.hooks.response=request=>{captures++;if(captures===2)throw new HotelHostError(reason);return overlap(request);};
  const code={timeout:'HOTEL_SEARCH_TIMEOUT',cancelled:'HOTEL_SEARCH_CANCELLED','cleanup-failed':'HOTEL_CLEANUP_FAILED','connection-required':'HOTEL_BROWSER_CONNECTION_REQUIRED'}[reason];
  await assert.rejects(f.search(query),error=>error instanceof HotelError&&error.code===code);assert.equal(captures,2);assert.deepEqual(f.events,['wait','public','close','wait','public','close']);
 }
 for(const status of ['browser-required','cleanup-failed','query-unverified'] as const){
  f.events.length=0;let captures=0;f.hooks.response=request=>{captures++;const result=overlap(request);if(captures===1)return result;
   if(!('initialData' in result)||!result.initialData)throw Error('fixture');
   result.status=status;result.diagnostic={stage:'price-read',reason:'query-proof',elapsedMs:500,stageElapsedMs:10,settlingState:null,read:null};result.initialData=status==='query-unverified'?{...result.initialData,status,properties:[],scannedCount:0,rejections:[],proof:{...result.initialData.proof,paymentMode:'mismatch'}}:null;return result;
  };
  await assert.rejects(f.search(query),error=>{assert.ok(error instanceof HotelError);assert.equal(error.code,{'browser-required':'HOTEL_BROWSER_CONNECTION_REQUIRED','cleanup-failed':'HOTEL_CLEANUP_FAILED','query-unverified':'HYATT_PUBLIC_PROOF_UNVERIFIED'}[status]);const file=error.message.match(/Public-price diagnostic: (.+)$/)?.[1];assert.ok(file);t.after(()=>fs.rmSync(path.dirname(file),{recursive:true,force:true}));return true;});
  assert.equal(captures,2);assert.deepEqual(f.events,['wait','public','close','wait','public','close']);
 }
 f.hooks.response=overlap;
 for(const failAt of [1,2]){let closes=0;f.events.length=0;f.host.close=async()=>{f.events.push('close');if(++closes===failAt)throw new HotelHostError('cleanup-failed');};await assert.rejects(f.search(query),{code:'HOTEL_CLEANUP_FAILED'});assert.equal(f.events.filter(event=>event==='public').length,failAt);}
});
test('cancellation at capture or cleanup boundaries never starts another capture or returns partial offers',async t=>{
 const f=hyattFixture(t);await f.route();
 for(const phase of ['first-result','first-cleanup','second-result','second-cleanup'] as const){
  f.events.length=0;const controller=new AbortController();let captures=0,closes=0;
  f.hooks.response=request=>{captures++;if(phase==='first-result'&&captures===1||phase==='second-result'&&captures===2)controller.abort();return overlap(request);};
  f.host.close=async()=>{f.events.push('close');closes++;if(phase==='first-cleanup'&&closes===1||phase==='second-cleanup'&&closes===2)controller.abort();};
  await assert.rejects(searchHyattOrdinary(query,{},{sessions:f.sessions,hostFactory:f.hostFactory,signal:controller.signal}),{code:'HOTEL_SEARCH_CANCELLED'});
  assert.equal(captures,phase.startsWith('first')?1:2);assert.equal(closes,captures);await f.sessions.locked('hilton','transport',async()=>{});
 }
});
