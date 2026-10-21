export type DistanceCatalogExtent = 'requested-radius' | 'provider-defined' | 'provider-pagination';
/** Why a scan stopped. `result-budget` is a result-collection resource bound (result bytes, or a
 * provider's local command budget), never time, a site change or a provider refusal. */
export type DistanceStopReason = 'completed' | 'time-budget' | 'result-budget' | 'provider-failure' | 'session-lost' | 'access-denied' | 'rate-limited' | 'network-error' | 'site-changed' | 'query-unverified' | 'cancelled' | 'not-requested';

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
    catalogStopReasons: readonly DistanceStopReason[];
    attemptStopReasons: readonly DistanceStopReason[];
}

export const distanceScanPolicies = {
    ihg: { label: 'IHG', defaultMaxDistanceKm: 48.28032, maxDistanceKm: 160.9344, scope: 'ihg-only', extents: ['requested-radius', 'provider-defined'], catalogCap: 120, catalogPrices: 'forbidden', catalogStopReasons: ['completed'], attemptStopReasons: ['completed', 'time-budget', 'result-budget', 'access-denied', 'rate-limited', 'network-error', 'site-changed', 'query-unverified', 'cancelled'] },
    hilton: { label: 'Hilton', defaultMaxDistanceKm: 48.28032, maxDistanceKm: 160.9344, scope: 'hilton-only', extents: ['provider-defined'], catalogCap: 150, catalogPrices: 'forbidden', catalogStopReasons: ['completed'], attemptStopReasons: ['completed', 'time-budget', 'result-budget', 'provider-failure', 'session-lost'] },
    marriott: { label: 'Marriott', defaultMaxDistanceKm: 48.28032, maxDistanceKm: 80.4672, scope: 'marriott-only', extents: ['provider-pagination'], catalogCap: null, catalogPrices: 'required', catalogStopReasons: ['completed', 'time-budget', 'access-denied', 'rate-limited', 'site-changed'], attemptStopReasons: ['completed', 'time-budget', 'result-budget', 'not-requested', 'site-changed', 'access-denied'] },
} as const satisfies Record<string, DistanceScanPolicy>;

export type DistanceScanSource = keyof typeof distanceScanPolicies;

export interface CatalogCoverage { hotels:number; matching:number; withinDistance:number; distanceUnknown:number; extent:DistanceCatalogExtent; stopReason:DistanceStopReason }
export interface AttemptCoverage { attempted:number; noVerifiedPrice:number; failed:number; stopReason:DistanceStopReason }
export interface DistanceScanFacts { catalog:CatalogCoverage; attempts:AttemptCoverage; maxDistanceKm:number; catalogPrices?:{priced:number} }

const count = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 0;
const exactKeys=(value:object,keys:string[])=>Object.keys(value).sort().join(',')===[...keys].sort().join(',');

export function validCatalogCoverage(catalog:CatalogCoverage,policy:DistanceScanPolicy):boolean {
    return !!catalog && exactKeys(catalog,['hotels','matching','withinDistance','distanceUnknown','extent','stopReason']) &&
        [catalog.hotels,catalog.matching,catalog.withinDistance,catalog.distanceUnknown].every(count) &&
        policy.extents.includes(catalog.extent) && policy.catalogStopReasons.includes(catalog.stopReason) &&
        (policy.catalogCap===null||catalog.hotels<=policy.catalogCap) && catalog.matching<=catalog.hotels &&
        catalog.distanceUnknown<=catalog.matching && catalog.withinDistance<=catalog.matching-catalog.distanceUnknown;
}
export function validAttemptCoverage(attempts:AttemptCoverage,selected:number,policy:DistanceScanPolicy):boolean {
    return !!attempts && exactKeys(attempts,['attempted','noVerifiedPrice','failed','stopReason']) &&
        [attempts.attempted,attempts.noVerifiedPrice,attempts.failed].every(count) &&
        policy.attemptStopReasons.includes(attempts.stopReason) && attempts.attempted<=selected &&
        attempts.noVerifiedPrice+attempts.failed<=attempts.attempted &&
        ((attempts.attempted===selected)===(attempts.stopReason==='completed'));
}

/** Provider-neutral scan algebra against an explicit policy (the extension's Hilton and the harness's
 * Marriott results protocols validate their coverage with it). Dependency-free. */
export function validDistanceScanFacts(facts: DistanceScanFacts, policy: DistanceScanPolicy): boolean {
    if(!facts||!exactKeys(facts,['catalog','attempts','maxDistanceKm',...(facts.catalogPrices===undefined?[]:['catalogPrices'])])||facts.catalogPrices!==undefined&&(!facts.catalogPrices||!exactKeys(facts.catalogPrices,['priced'])))return false;
    const {catalog,attempts}=facts;
    if (!validCatalogCoverage(catalog,policy) || !validAttemptCoverage(attempts,catalog.withinDistance,policy) || facts.catalogPrices !== undefined && !count(facts.catalogPrices.priced) ||
        (facts.catalogPrices === undefined) !== (policy.catalogPrices === 'forbidden') ||
        !Number.isFinite(facts.maxDistanceKm) || facts.maxDistanceKm <= 0 || facts.maxDistanceKm > policy.maxDistanceKm ||
        facts.catalogPrices !== undefined && facts.catalogPrices.priced > catalog.withinDistance)
        return false;
    return true;
}
