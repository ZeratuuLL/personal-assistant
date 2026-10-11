import { aggregatePaymentCoverage } from '../../src/offers.js';
import type { HotelOption,HotelPriceEvidence,HotelQuery,HotelResult,PaymentCoverage } from '../../src/types.js';

export function coverageFixture():PaymentCoverage {return {cash:{status:'unverified'},points:{status:'unverified'},cash_points:{status:'unverified'}};}
// Synthetic completed account evidence for rendering/comparison tests. Production
// constructors remain in account operations; this helper performs no authentication.
export function authenticatedFixture(evidence:HotelPriceEvidence):HotelResult {
 const {source,profile}=evidence.query;
 const accountProvenance=source==='marriott'?{method:'same-source-identity-proof' as const,source,profile,transport:{source:'hilton' as const,profile:'transport'},bindingEstablishedAt:1,provedBefore:evidence.capturedAt,provedAfter:evidence.capturedAt}:
  {method:evidence.cached?'account-bound-historical-capture' as const:'in-operation-identity-proof' as const,source,profile,capturedAt:evidence.capturedAt};
 return {...evidence,version:7,accountContext:'identity-verified',rateAudience:'unverified',accountProvenance};
}
export function resultFixture(query:HotelQuery,hotels:HotelOption[]=[],capturedAt='2026-10-02T00:00:00.000Z'):HotelResult {
 hotels=hotels.map((hotel,index)=>hotel.distanceKm===undefined?{...hotel,distanceKm:index+1}:hotel);
 const count=hotels.length,scan={candidateHotels:count,scannedHotels:count,pricedHotels:hotels.filter(h=>h.offers.length).length,eligibleHotels:hotels.filter(h=>h.offers.some(o=>o.eligibility==='eligible')).length,truncated:query.source==='hilton',ranking:'native payment alternatives; no price ranking' as const,budgetUnverifiedOffers:hotels.reduce((n,h)=>n+h.offers.filter(o=>o.eligibility==='budget-unverified').length,0),
  ...(query.source==='ihg'?{catalogHotels:count,matchingHotels:count,withinDistanceHotels:count,distanceUnknownHotels:0,selectedHotels:count,attemptedHotels:count,noVerifiedPriceHotels:0,failedHotels:0,unattemptedHotels:0,stopReason:'completed' as const,maxDistanceKm:48.28032,distanceBasis:'provider-straight-line-from-resolved-destination' as const,distanceScope:'ihg-only' as const,distanceCatalogExtent:'requested-radius' as const}:{})};
 if(query.source==='hilton')Object.assign(scan,{catalogHotels:count,matchingHotels:count,withinDistanceHotels:count,distanceUnknownHotels:0,selectedHotels:count,attemptedHotels:count,noVerifiedPriceHotels:0,failedHotels:0,unattemptedHotels:0,stopReason:'completed' as const,maxDistanceKm:48.28032,distanceBasis:'provider-straight-line-from-resolved-destination' as const,distanceScope:'hilton-only' as const,distanceCatalogExtent:'provider-defined' as const});
 if(query.source==='marriott')Object.assign(scan,{catalogHotels:count,matchingHotels:count,withinDistanceHotels:count,distanceUnknownHotels:0,selectedHotels:count,attemptedHotels:count,publicPricedHotels:count,noVerifiedPriceHotels:0,failedHotels:0,unattemptedHotels:0,stopReason:'completed' as const,maxDistanceKm:48.28032,distanceBasis:'provider-straight-line-from-resolved-destination' as const,distanceScope:'marriott-only' as const,distanceCatalogExtent:'provider-pagination' as const});
 return authenticatedFixture({query,hotels,capturedAt,cached:false,coverage:'Synthetic result.',paymentCoverage:aggregatePaymentCoverage(query,hotels),scan});
}
