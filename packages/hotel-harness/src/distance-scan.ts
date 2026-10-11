import { detailedPricedHotels, distanceCatalogDescription, distanceScanIsTruncated, distanceScanPolicies, selectedHotels, unattemptedHotels, validDistanceScanFacts, type DistanceScanFacts, type DistanceScanSource } from '../../browser-extension/src/hotel/distance-scan.js';
import {offerEligibility} from './offers.js';
import type { HotelOption, HotelQuery, ScanCoverage,SearchCriteria } from './types.js';

export function distanceScanProjection(source:DistanceScanSource,facts:DistanceScanFacts):ScanCoverage {
    if(!validDistanceScanFacts(facts,distanceScanPolicies[source])) throw new Error('invalid distance scan projection');
    return facts;
}
export const validDistanceCoverage=(scan:ScanCoverage,source:DistanceScanSource)=>validDistanceScanFacts(scan,distanceScanPolicies[source]);
export const isDistanceScanCoverage=(_scan:ScanCoverage):_scan is ScanCoverage=>true;
export const scanSelected=selectedHotels;
export const scanUnattempted=unattemptedHotels;
export const scanDetailedPriced=detailedPricedHotels;
export const scanPriced=(_scan:ScanCoverage,hotels:HotelOption[])=>hotels.filter(hotel=>hotel.offers.length>0).length;
export const scanEligible=(_scan:ScanCoverage,hotels:HotelOption[],criteria:SearchCriteria={})=>hotels.filter(hotel=>hotel.offers.some(offer=>offerEligibility(offer,criteria)==='eligible')).length;
export const scanBudgetUnverified=(_scan:ScanCoverage,hotels:HotelOption[],criteria:SearchCriteria={})=>hotels.reduce((sum,hotel)=>sum+hotel.offers.filter(offer=>offerEligibility(offer,criteria)==='budget-unverified').length,0);
export function scanRanking(query:HotelQuery):'cash total within priced set'|'points within one loyalty program'|'native payment alternatives; no price ranking'{return query.payments.includes('cash')?'cash total within priced set':query.payments.length===1&&query.payments[0]==='points'?'points within one loyalty program':'native payment alternatives; no price ranking';}
export function distanceScanSummary(scan:ScanCoverage,source:DistanceScanSource):string {
    const policy=distanceScanPolicies[source], catalog=scan.catalog, attempts=scan.attempts;
    const cap=policy.catalogCap===null?'':` Provider ${policy.catalogCap}-row catalog cap${catalog.hotels===policy.catalogCap?' reached; additional hotels may be omitted':' not reached'}.`;
    return `Catalog ${catalog.hotels}; matching ${catalog.matching}; within boundary ${catalog.withinDistance}; distance unknown ${catalog.distanceUnknown}; catalog stop ${catalog.stopReason}; selected ${catalog.withinDistance}; attempted ${attempts.attempted}; detailed priced ${detailedPricedHotels(scan)}; no verified price ${attempts.noVerifiedPrice}; failed ${attempts.failed}; unattempted ${unattemptedHotels(scan)}; detail stop ${attempts.stopReason}.${scan.catalogPrices?` Catalog prices ${scan.catalogPrices.priced}.`:''} Boundary ${scan.maxDistanceKm} km; provider straight-line distance from resolved destination; ${policy.label} only. Every observed matching property inside the boundary was selected. ${distanceCatalogDescription(catalog.extent)}${cap}`;
}
export const scanTruncated=(scan:ScanCoverage,source:DistanceScanSource)=>distanceScanIsTruncated(scan,distanceScanPolicies[source]);
