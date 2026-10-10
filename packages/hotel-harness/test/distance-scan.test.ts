import assert from 'node:assert/strict';
import test from 'node:test';
import { distanceBasis, ScanLedger, validDistanceScanFacts, type DistanceScanPolicy } from '../../browser-extension/src/hotel/distance-scan.js';
import { hotelCapabilities } from '../src/sources.js';

test('all supported hotel providers advertise the shared distance capability',()=>{
 for(const source of ['ihg','hilton','marriott'] as const)assert.equal(hotelCapabilities[source].distance,distanceBasis);
});

test('distance algebra accepts a test-only future provider policy without source switches',()=>{
 const future:DistanceScanPolicy={label:'Future Hotels',defaultMaxDistanceKm:20,maxDistanceKm:40,scope:'future-only',extents:['requested-radius'],catalogCap:25};
 const facts={catalog:{hotels:3,matching:3,withinDistance:1,distanceUnknown:1,extent:'requested-radius' as const},attempts:{attempted:1,noVerifiedPrice:0,failed:0,stopReason:'completed' as const},maxDistanceKm:20};
 assert.equal(validDistanceScanFacts(facts,future),true);
 assert.equal(validDistanceScanFacts({...facts,catalog:{...facts.catalog,withinDistance:3}},future),false);
 assert.equal(validDistanceScanFacts({...facts,maxDistanceKm:41},future),false);
 const ledger=new ScanLedger();ledger.record('priced');ledger.record('failed');assert.deepEqual(ledger.coverage('time-budget'),{attempted:2,noVerifiedPrice:0,failed:1,stopReason:'time-budget'});
});
