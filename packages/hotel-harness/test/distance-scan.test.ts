import assert from 'node:assert/strict';
import test from 'node:test';
import { distanceBasis, distanceScanPolicies, ScanLedger, validDistanceScanFacts, type DistanceScanPolicy } from '../../browser-extension/src/hotel/distance-scan.js';
import { hotelCapabilities } from '../src/sources.js';

test('all supported hotel providers advertise the shared distance capability',()=>{
 for(const source of ['ihg','hilton','marriott'] as const)assert.equal(hotelCapabilities[source].distance,distanceBasis);
});

test('distance algebra accepts a test-only future provider policy without source switches',()=>{
 const future:DistanceScanPolicy={label:'Future Hotels',defaultMaxDistanceKm:20,maxDistanceKm:40,scope:'future-only',extents:['requested-radius'],catalogCap:25,catalogPrices:'forbidden',catalogStopReasons:['completed'],attemptStopReasons:['completed','time-budget']};
 const facts={catalog:{hotels:3,matching:3,withinDistance:1,distanceUnknown:1,extent:'requested-radius' as const,stopReason:'completed' as const},attempts:{attempted:1,noVerifiedPrice:0,failed:0,stopReason:'completed' as const},maxDistanceKm:20};
 assert.equal(validDistanceScanFacts(facts,future),true);
 assert.equal(validDistanceScanFacts({...facts,catalog:{...facts.catalog,withinDistance:3}},future),false);
 assert.equal(validDistanceScanFacts({...facts,maxDistanceKm:41},future),false);
 const ledger=new ScanLedger();ledger.record('priced');ledger.record('failed');assert.deepEqual(ledger.coverage('time-budget'),{attempted:2,noVerifiedPrice:0,failed:1,stopReason:'time-budget'});
});

test('provider policies close catalog prices and stop reasons without source switches',()=>{
 const completed={catalog:{hotels:1,matching:1,withinDistance:1,distanceUnknown:0,stopReason:'completed' as const},attempts:{attempted:1,noVerifiedPrice:0,failed:0,stopReason:'completed' as const},maxDistanceKm:20};
 const cases=[
  {source:'ihg' as const,extent:'requested-radius' as const,catalogPrices:undefined,validStop:'network-error' as const,invalidStop:'provider-failure' as const},
  {source:'hilton' as const,extent:'provider-defined' as const,catalogPrices:undefined,validStop:'provider-failure' as const,invalidStop:'site-changed' as const},
  {source:'marriott' as const,extent:'provider-pagination' as const,catalogPrices:{priced:1},validStop:'result-budget' as const,invalidStop:'provider-failure' as const},
 ];
 for(const {source,extent,catalogPrices,validStop,invalidStop} of cases){
  const policy=distanceScanPolicies[source];
  const facts={...completed,catalog:{...completed.catalog,extent},...(catalogPrices?{catalogPrices}:{})};
  assert.equal(validDistanceScanFacts(facts,policy),true,`${source} valid completed coverage`);
  const partial={...facts,catalog:{...facts.catalog,withinDistance:1},attempts:{...facts.attempts,attempted:0,stopReason:validStop}};
  assert.equal(validDistanceScanFacts(partial,policy),true,`${source} valid provider stop`);
  assert.equal(validDistanceScanFacts({...partial,attempts:{...partial.attempts,stopReason:invalidStop}},policy),false,`${source} rejects unsupported stop`);
  assert.equal(validDistanceScanFacts({...facts,catalog:{...facts.catalog,stopReason:'site-changed'}},policy),source==='marriott',`${source} closes catalog stop reasons`);
 }
 const ihg={...completed,catalog:{...completed.catalog,extent:'requested-radius' as const}};
 const hilton={...completed,catalog:{...completed.catalog,extent:'provider-defined' as const}};
 const marriott={...completed,catalog:{...completed.catalog,extent:'provider-pagination' as const}};
 assert.equal(validDistanceScanFacts({...ihg,catalogPrices:{priced:1}},distanceScanPolicies.ihg),false);
 assert.equal(validDistanceScanFacts({...hilton,catalogPrices:{priced:1}},distanceScanPolicies.hilton),false);
 assert.equal(validDistanceScanFacts(marriott,distanceScanPolicies.marriott),false);
});
