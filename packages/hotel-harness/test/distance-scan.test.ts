import assert from 'node:assert/strict';
import test from 'node:test';
import { distanceBasis, distanceScanPolicies, validDistanceScanFacts, type DistanceScanPolicy } from '../../browser-extension/src/hotel/distance-scan.js';
import { hotelCapabilities } from '../src/sources.js';

test('all supported hotel providers advertise the shared distance capability',()=>{
 for(const source of ['ihg','hilton','marriott'] as const)assert.equal(hotelCapabilities[source].distance,distanceBasis);
});

test('distance algebra accepts a test-only future provider policy without source switches',()=>{
 const future:DistanceScanPolicy={label:'Future Hotels',defaultMaxDistanceKm:20,maxDistanceKm:40,scope:'future-only',extents:['requested-radius'],catalogCap:25,publicCatalogPrices:false,attemptedAccounting:'partitioned'};
 const facts={catalogHotels:3,matchingHotels:3,withinDistanceHotels:1,distanceUnknownHotels:1,selectedHotels:1,attemptedHotels:1,pricedHotels:1,noVerifiedPriceHotels:0,failedHotels:0,unattemptedHotels:0,stopReason:'completed' as const,maxDistanceKm:20,distanceBasis,distanceScope:'future-only' as const,distanceCatalogExtent:'requested-radius' as const};
 assert.equal(validDistanceScanFacts(facts,future),true);
 assert.equal(validDistanceScanFacts({...facts,withinDistanceHotels:2},future),false);
 assert.equal(validDistanceScanFacts({...facts,maxDistanceKm:41},future),false);
 assert.equal(distanceScanPolicies.marriott.publicCatalogPrices,true);
});
