export const distanceBasis = 'provider-straight-line-from-resolved-destination' as const;

export type DistanceCatalogExtent = 'requested-radius' | 'provider-defined' | 'provider-pagination';
export type DistanceStopReason = 'completed' | 'time-budget' | 'result-budget' | 'provider-failure' | 'access-denied' | 'rate-limited' | 'network-error' | 'site-changed' | 'query-unverified' | 'cancelled';

/** Provider facts needed to interpret a scan. Browser navigation and pricing stay
 * provider-owned; this policy contains only portable distance/accounting rules. */
export interface DistanceScanPolicy {
    label: string;
    defaultMaxDistanceKm: number;
    maxDistanceKm: number;
    scope: `${string}-only`;
    extents: readonly DistanceCatalogExtent[];
    catalogCap: number | null;
    publicCatalogPrices: boolean;
    attemptedAccounting: 'partitioned' | 'partial';
}

export const distanceScanPolicies = {
    ihg: { label: 'IHG', defaultMaxDistanceKm: 48.28032, maxDistanceKm: 160.9344, scope: 'ihg-only', extents: ['requested-radius', 'provider-defined'], catalogCap: 120, publicCatalogPrices: false, attemptedAccounting: 'partitioned' },
    hilton: { label: 'Hilton', defaultMaxDistanceKm: 48.28032, maxDistanceKm: 160.9344, scope: 'hilton-only', extents: ['provider-defined'], catalogCap: 150, publicCatalogPrices: false, attemptedAccounting: 'partitioned' },
    marriott: { label: 'Marriott', defaultMaxDistanceKm: 48.28032, maxDistanceKm: 80.4672, scope: 'marriott-only', extents: ['provider-pagination'], catalogCap: null, publicCatalogPrices: true, attemptedAccounting: 'partial' },
} as const satisfies Record<string, DistanceScanPolicy>;

export type DistanceScanSource = keyof typeof distanceScanPolicies;

export interface DistanceScanFacts {
    catalogHotels: number;
    matchingHotels: number;
    withinDistanceHotels: number;
    distanceUnknownHotels: number;
    selectedHotels: number;
    attemptedHotels: number;
    pricedHotels: number;
    noVerifiedPriceHotels: number;
    failedHotels: number;
    unattemptedHotels: number;
    stopReason: DistanceStopReason;
    maxDistanceKm: number;
    distanceBasis: typeof distanceBasis;
    distanceScope: `${string}-only`;
    distanceCatalogExtent: DistanceCatalogExtent;
    publicPricedHotels?: number;
}

const count = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 0;

/** Validate only provider-neutral scan algebra against an explicit policy. This is
 * intentionally dependency-free so protocols, harnesses and future providers can
 * share it without importing browser/session code. */
export function validDistanceScanFacts(facts: DistanceScanFacts, policy: DistanceScanPolicy): boolean {
    const counts = [facts.catalogHotels, facts.matchingHotels, facts.withinDistanceHotels, facts.distanceUnknownHotels, facts.selectedHotels, facts.attemptedHotels, facts.pricedHotels, facts.noVerifiedPriceHotels, facts.failedHotels, facts.unattemptedHotels];
    if (!counts.every(count) || facts.publicPricedHotels !== undefined && !count(facts.publicPricedHotels) ||
        facts.distanceBasis !== distanceBasis || facts.distanceScope !== policy.scope || !policy.extents.includes(facts.distanceCatalogExtent) ||
        !Number.isFinite(facts.maxDistanceKm) || facts.maxDistanceKm <= 0 || facts.maxDistanceKm > policy.maxDistanceKm ||
        policy.catalogCap !== null && facts.catalogHotels > policy.catalogCap || facts.matchingHotels > facts.catalogHotels ||
        facts.distanceUnknownHotels > facts.matchingHotels || facts.withinDistanceHotels > facts.matchingHotels - facts.distanceUnknownHotels ||
        facts.selectedHotels !== facts.withinDistanceHotels || facts.attemptedHotels > facts.selectedHotels ||
        facts.unattemptedHotels !== facts.selectedHotels - facts.attemptedHotels ||
        (facts.unattemptedHotels === 0) !== (facts.stopReason === 'completed') ||
        policy.publicCatalogPrices !== (facts.publicPricedHotels !== undefined) ||
        facts.publicPricedHotels !== undefined && facts.publicPricedHotels > facts.selectedHotels)
        return false;
    return policy.attemptedAccounting === 'partitioned'
        ? facts.pricedHotels + facts.noVerifiedPriceHotels + facts.failedHotels === facts.attemptedHotels
        : facts.noVerifiedPriceHotels + facts.failedHotels <= facts.attemptedHotels;
}

export function distanceScanIsTruncated(facts: Pick<DistanceScanFacts, 'catalogHotels' | 'distanceCatalogExtent' | 'unattemptedHotels' | 'stopReason'>, policy: DistanceScanPolicy): boolean {
    return facts.stopReason !== 'completed' || facts.unattemptedHotels > 0 || facts.distanceCatalogExtent === 'provider-defined' || policy.catalogCap !== null && facts.catalogHotels === policy.catalogCap;
}

export function distanceCatalogDescription(extent: DistanceCatalogExtent): string {
    if (extent === 'requested-radius') return 'Catalog request used the requested radius.';
    if (extent === 'provider-pagination') return 'Provider Distance order and contiguous pagination were validated; scanning stopped only after the boundary was crossed on a complete page or terminal pagination was proven.';
    return 'Provider supplied an opaque destination extent; returned rows were postfiltered, but other in-boundary properties may be omitted.';
}
