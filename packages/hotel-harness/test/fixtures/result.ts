import { aggregatePaymentCoverage } from '../../src/offers.js';
import type { IhgHotelEvidence } from '../../src/providers/ihg/offers.js';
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
export function publicIhgHotel(hotel:IhgHotelEvidence):HotelOption {
 const {rooms,...rest}=hotel;return {...rest,offers:hotel.offers??[],paymentCoverage:hotel.paymentCoverage??coverageFixture()};
}
export function resultFixture(query:HotelQuery,hotels:HotelOption[]=[],capturedAt='2026-10-02T00:00:00.000Z'):HotelResult {
 return authenticatedFixture({query,hotels,capturedAt,cached:false,coverage:'Synthetic result.',paymentCoverage:aggregatePaymentCoverage(query,hotels),scan:{candidateHotels:hotels.length,scannedHotels:hotels.length,pricedHotels:hotels.filter(h=>h.offers.length).length,eligibleHotels:hotels.filter(h=>h.offers.some(o=>o.eligibility==='eligible')).length,scanLimit:10,truncated:false,ranking:'native payment alternatives; no price ranking',budgetUnverifiedOffers:hotels.reduce((n,h)=>n+h.offers.filter(o=>o.eligibility==='budget-unverified').length,0)}});
}
