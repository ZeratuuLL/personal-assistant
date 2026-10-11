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
    catalogPrices: 'required' | 'forbidden';
    stopReasons: readonly DistanceStopReason[];
}

export const distanceScanPolicies = {
    ihg: { label: 'IHG', defaultMaxDistanceKm: 48.28032, maxDistanceKm: 160.9344, scope: 'ihg-only', extents: ['requested-radius', 'provider-defined'], catalogCap: 120, catalogPrices: 'forbidden', stopReasons: ['completed', 'time-budget', 'result-budget', 'access-denied', 'rate-limited', 'network-error', 'site-changed', 'query-unverified', 'cancelled'] },
    hilton: { label: 'Hilton', defaultMaxDistanceKm: 48.28032, maxDistanceKm: 160.9344, scope: 'hilton-only', extents: ['provider-defined'], catalogCap: 150, catalogPrices: 'forbidden', stopReasons: ['completed', 'time-budget', 'result-budget', 'provider-failure'] },
    marriott: { label: 'Marriott', defaultMaxDistanceKm: 48.28032, maxDistanceKm: 80.4672, scope: 'marriott-only', extents: ['provider-pagination'], catalogCap: null, catalogPrices: 'required', stopReasons: ['completed', 'time-budget', 'result-budget', 'access-denied', 'rate-limited', 'site-changed'] },
} as const satisfies Record<string, DistanceScanPolicy>;

export type DistanceScanSource = keyof typeof distanceScanPolicies;

export interface CatalogCoverage { hotels:number; matching:number; withinDistance:number; distanceUnknown:number; extent:DistanceCatalogExtent }
export interface AttemptCoverage { attempted:number; noVerifiedPrice:number; failed:number; stopReason:DistanceStopReason }
export interface CatalogPriceCoverage { priced:number }
export interface DistanceScanFacts { catalog:CatalogCoverage; attempts:AttemptCoverage; maxDistanceKm:number; catalogPrices?:CatalogPriceCoverage }

const count = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 0;
const exactKeys=(value:object,keys:string[])=>Object.keys(value).sort().join(',')===[...keys].sort().join(',');

/** Validate only provider-neutral scan algebra against an explicit policy. This is
 * intentionally dependency-free so protocols, harnesses and future providers can
 * share it without importing browser/session code. */
export function validDistanceScanFacts(facts: DistanceScanFacts, policy: DistanceScanPolicy): boolean {
    if(!facts||!exactKeys(facts,['catalog','attempts','maxDistanceKm',...(facts.catalogPrices===undefined?[]:['catalogPrices'])])||!facts.catalog||!exactKeys(facts.catalog,['hotels','matching','withinDistance','distanceUnknown','extent'])||!facts.attempts||!exactKeys(facts.attempts,['attempted','noVerifiedPrice','failed','stopReason'])||facts.catalogPrices!==undefined&&(!facts.catalogPrices||!exactKeys(facts.catalogPrices,['priced'])))return false;
    const {catalog,attempts}=facts;
    const counts = [catalog.hotels,catalog.matching,catalog.withinDistance,catalog.distanceUnknown,attempts.attempted,attempts.noVerifiedPrice,attempts.failed];
    if (!counts.every(count) || facts.catalogPrices !== undefined && !count(facts.catalogPrices.priced) ||
        (facts.catalogPrices === undefined) !== (policy.catalogPrices === 'forbidden') ||
        !policy.extents.includes(catalog.extent) ||
        !policy.stopReasons.includes(attempts.stopReason) ||
        !Number.isFinite(facts.maxDistanceKm) || facts.maxDistanceKm <= 0 || facts.maxDistanceKm > policy.maxDistanceKm ||
        policy.catalogCap !== null && catalog.hotels > policy.catalogCap || catalog.matching > catalog.hotels ||
        catalog.distanceUnknown > catalog.matching || catalog.withinDistance > catalog.matching-catalog.distanceUnknown ||
        attempts.attempted > catalog.withinDistance || attempts.noVerifiedPrice+attempts.failed > attempts.attempted ||
        (attempts.attempted === catalog.withinDistance) !== (attempts.stopReason === 'completed') ||
        facts.catalogPrices !== undefined && facts.catalogPrices.priced > catalog.withinDistance)
        return false;
    return true;
}

export const selectedHotels=(facts:DistanceScanFacts)=>facts.catalog.withinDistance;
export const unattemptedHotels=(facts:DistanceScanFacts)=>facts.catalog.withinDistance-facts.attempts.attempted;
export const detailedPricedHotels=(facts:DistanceScanFacts)=>facts.attempts.attempted-facts.attempts.noVerifiedPrice-facts.attempts.failed;
export function distanceScanIsTruncated(facts: DistanceScanFacts, policy: DistanceScanPolicy): boolean {
    return facts.attempts.stopReason !== 'completed' || unattemptedHotels(facts)>0 || facts.catalog.extent === 'provider-defined' || policy.catalogCap !== null && facts.catalog.hotels === policy.catalogCap;
}

export class ScanLedger {
    attempted=0; noVerifiedPrice=0; failed=0;
    record(outcome:'priced'|'no-verified-price'|'failed'):void { this.attempted++; if(outcome==='no-verified-price')this.noVerifiedPrice++; else if(outcome==='failed')this.failed++; }
    coverage(stopReason:DistanceStopReason):AttemptCoverage{return {attempted:this.attempted,noVerifiedPrice:this.noVerifiedPrice,failed:this.failed,stopReason};}
}

export function distanceCatalogDescription(extent: DistanceCatalogExtent): string {
    if (extent === 'requested-radius') return 'Catalog request used the requested radius.';
    if (extent === 'provider-pagination') return 'Provider Distance order and contiguous pagination were validated; scanning stopped only after the boundary was crossed on a complete page or terminal pagination was proven.';
    return 'Provider supplied an opaque destination extent; returned rows were postfiltered, but other in-boundary properties may be omitted.';
}
