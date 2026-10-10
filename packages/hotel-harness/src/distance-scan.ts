import { distanceCatalogDescription, distanceScanIsTruncated, distanceScanPolicies, validDistanceScanFacts, type DistanceScanFacts, type DistanceScanSource } from '../../browser-extension/src/hotel/distance-scan.js';
import type { ScanCoverage } from './types.js';

type ScanProjectionBase = Pick<ScanCoverage, 'candidateHotels' | 'scannedHotels' | 'pricedHotels' | 'eligibleHotels' | 'ranking' | 'budgetUnverifiedOffers'>;
export function distanceScanProjection(source: DistanceScanSource, base: ScanProjectionBase, facts: Omit<DistanceScanFacts, 'distanceBasis' | 'distanceScope' | 'pricedHotels'>): ScanCoverage {
    const policy = distanceScanPolicies[source];
    const complete: DistanceScanFacts = { ...facts, pricedHotels: base.pricedHotels, distanceBasis: 'provider-straight-line-from-resolved-destination', distanceScope: policy.scope };
    return { ...base, ...complete, truncated: distanceScanIsTruncated(complete, policy) };
}

export function validDistanceCoverage(scan: ScanCoverage, source: DistanceScanSource): boolean {
    if (!isDistanceScanCoverage(scan)) return false;
    const policy = distanceScanPolicies[source];
    return validDistanceScanFacts(scan, policy) && scan.truncated === distanceScanIsTruncated(scan, policy) && scan.candidateHotels === scan.catalogHotels && scan.scannedHotels === scan.attemptedHotels;
}

export function isDistanceScanCoverage(scan: ScanCoverage): scan is Extract<ScanCoverage, { distanceBasis: string }> {
    return Object.hasOwn(scan, 'distanceBasis');
}

export function distanceScanSummary(scan: Extract<ScanCoverage, { distanceBasis: string }>): string {
    const policy = Object.values(distanceScanPolicies).find(candidate => candidate.scope === scan.distanceScope);
    if (!policy) return '';
    const cap = policy.catalogCap === null ? '' : ` Provider ${policy.catalogCap}-row catalog cap${scan.catalogHotels === policy.catalogCap ? ' reached; additional hotels may be omitted' : ' not reached'}.`;
    return `Catalog ${scan.catalogHotels}; matching ${scan.matchingHotels}; within boundary ${scan.withinDistanceHotels}; distance unknown ${scan.distanceUnknownHotels}; selected ${scan.selectedHotels}; attempted ${scan.attemptedHotels}; priced ${scan.pricedHotels}; no verified price ${scan.noVerifiedPriceHotels}; failed ${scan.failedHotels}; unattempted ${scan.unattemptedHotels}; scan stop ${scan.stopReason}. Boundary ${scan.maxDistanceKm} km; provider straight-line distance from resolved destination; ${policy.label} only. Every observed matching property inside the boundary was selected. ${distanceCatalogDescription(scan.distanceCatalogExtent)}${cap}`;
}
