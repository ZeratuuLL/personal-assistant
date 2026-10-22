// The Marriott results page record and its validation, owned by the harness (never on the connector wire).
import { exactKeys } from '../../../../browser-extension/src/protocol.js';
import { distanceScanPolicies, validCatalogCoverage } from '../../distance-core.js';
// Output redaction is deliberately stricter than page context classification.
const privateText = /[\x00-\x1f\x7f]|[\w.+-]+@[\w.-]+\.[a-z]{2,}|bearer\s|(?:api[_-]?key|token|secret|authorization)\s*[:=]|(?:access|refresh|session)[_-]?token|eyJ[A-Za-z0-9_-]{16}|\d{7,}|account|profile|password|passcode|credential|username|email|authenticat|sign[\s_-]?in|log[\s_-]?in|member|loyalty|bonvoy|worldofhyatt|confirmation|payment|receipt|recent|history|saved/i;
export const safeMarriottText = (value: unknown, max: number): value is string => typeof value === 'string' && value.trim().length > 0 && value.length <= max && !privateText.test(value) && !/[<>]|https?:\/\//i.test(value);
// The public hotel brand suffix is not account membership data (in-flight
// e50a232). Only property names use it; all other text keeps safeMarriottText.
export const safeMarriottPropertyName = (value: unknown): value is string => typeof value === 'string' && value.length <= 256 && safeMarriottText(value.replace(/, a Member of Design Hotels(?:™)?$/i, ''), 256);
/** The bound of one results page record. */
export const marriottPublicPriceLimit = 8 * 1024 * 1024;
export const marriottCardFailures = ['name-missing', 'name-ambiguous', 'rate-ambiguous', 'invalid-rate'] as const;
export interface MarriottPublicProperty {
    name: string;
    amount: number | null;
    reference: string | null;
    propertyCode: string;
    distanceKm: number;
    sourcePage: number;
}
export interface MarriottPaginationProof {
    from: number;
    to: number;
    total: number;
    page: number;
    terminal: boolean;
    firstDistanceKm: number | null;
    lastDistanceKm: number | null;
}
export type MarriottCatalogStopReason = typeof distanceScanPolicies.marriott.catalogStopReasons[number];
export interface MarriottCatalogCoverage {
    catalog:{hotels:number;matching:number;withinDistance:number;distanceUnknown:number;extent:'provider-pagination';stopReason:MarriottCatalogStopReason};
    catalogPrices:{priced:number};
    maxDistanceKm: number;
}
export type MarriottDestinationProof = 'verified' | 'missing' | 'ambiguous' | 'mismatch' | 'unsafe';
export const marriottDestinationReadiness = ['not-evaluated', 'absent', 'shape-mismatch', 'hidden', 'context-rejected', 'visible-empty', 'visible', 'ambiguous'] as const;
export interface MarriottPriceReadiness {
    destination: typeof marriottDestinationReadiness[number];
    destinationHint: boolean | null;
    rateHint: boolean | null;
    wait: 'not-needed' | 'hints-ready' | 'expired' | 'context-changed' | 'budget-exhausted';
    waitMs: number;
    passes: 1 | 2;
    window?: 'short' | 'ordinary';
}
export interface MarriottPublicPricePage {
    documentRead?: 'replacement';
    initialResponseStatus?: number | null;
    ratesParsed: boolean;
    readiness: MarriottPriceReadiness;
    status: 'ready' | 'query-unverified' | 'pricing-unavailable' | 'access-denied' | 'challenge' | 'rate-limited' | 'site-changed';
    destinationProof: MarriottDestinationProof | null;
    properties: MarriottPublicProperty[];
    failures: {
        reason: typeof marriottCardFailures[number];
        count: number;
    }[];
    candidateCount: number;
    propertyCount: number;
    pagination: MarriottPaginationProof;
    coverage: MarriottCatalogCoverage;
    observedAt: number;
}
export const marriottPublicPriceStages = ['initialize', 'open-home', 'select-execution', 'submit-execution', 'default-settle', 'requested-navigation', 'requested-settle', 'direct-navigation', 'direct-settle', 'price-read', 'result-validation', 'cleanup'] as const;
const responseStatus = (v: unknown) => v === null || Number.isInteger(v) && Number(v) >= 100 && Number(v) <= 599;
const metadataKeys = (v: unknown, keys: string[]) => typeof v === 'object' && v !== null ? [...keys, ...['initialResponseStatus', 'documentRead'].filter(key => Object.hasOwn(v, key))] : keys;
const readinessKeys = (v: unknown) => typeof v === 'object' && v !== null ? [...['destination', 'destinationHint', 'rateHint', 'wait', 'waitMs', 'passes'], ...['window'].filter(key => Object.hasOwn(v, key))] : ['destination', 'destinationHint', 'rateHint', 'wait', 'waitMs', 'passes'];
const validDocumentRead = (v: Record<string, unknown>) => !Object.hasOwn(v, 'documentRead') || v.documentRead === 'replacement';
export function validMarriottPublicPricePage(v: unknown): v is MarriottPublicPricePage {
    if (!exactKeys(v, metadataKeys(v, ['status', 'destinationProof', 'ratesParsed', 'readiness', 'properties', 'failures', 'candidateCount', 'propertyCount', 'pagination', 'coverage', 'observedAt'])) || !validDocumentRead(v) || Object.hasOwn(v, 'initialResponseStatus') && !responseStatus(v.initialResponseStatus) || !['ready', 'query-unverified', 'pricing-unavailable', 'access-denied', 'challenge', 'rate-limited', 'site-changed'].includes(String(v.status)) || !Array.isArray(v.properties) || !Array.isArray(v.failures) || v.failures.length > marriottCardFailures.length || !Number.isSafeInteger(v.candidateCount) || Number(v.candidateCount) < 0 || !Number.isSafeInteger(v.propertyCount) || Number(v.propertyCount) < 0 || Number(v.propertyCount) > Number(v.candidateCount) || !Number.isSafeInteger(v.observedAt) || Number(v.observedAt) <= 0)
        return false;
    if (v.destinationProof !== null && !['verified', 'missing', 'ambiguous', 'mismatch', 'unsafe'].includes(String(v.destinationProof)) || ['ready', 'pricing-unavailable'].includes(String(v.status)) && v.destinationProof !== 'verified' || v.destinationProof !== null && v.destinationProof !== 'verified' && v.status !== 'query-unverified')
        return false;
    const r = v.readiness;
    if (v.documentRead === 'replacement' && (!Object.hasOwn(v, 'initialResponseStatus') || typeof r !== 'object' || r === null || (r as Record<string, unknown>).wait !== 'not-needed' || (r as Record<string, unknown>).passes !== 1))
        return false;
    if (typeof v.ratesParsed !== 'boolean' || !exactKeys(r, readinessKeys(r)) || !marriottDestinationReadiness.includes(r.destination as any) || ![null, true, false].includes(r.destinationHint as any) || ![null, true, false].includes(r.rateHint as any) || !['not-needed', 'hints-ready', 'expired', 'context-changed', 'budget-exhausted'].includes(String(r.wait)) || !Number.isSafeInteger(r.waitMs) || Number(r.waitMs) < 0 || Number(r.waitMs) > 120000 || ![1, 2].includes(Number(r.passes)) || typeof r.passes !== 'number' || r.passes === 1 && Object.hasOwn(r, 'window') || r.passes === 2 && !['short', 'ordinary'].includes(String(r.window)))
        return false;
    if (r.wait === 'not-needed' && (r.passes !== 1 || r.waitMs !== 0 || r.destinationHint !== null || r.rateHint !== null) || r.wait === 'hints-ready' && (r.passes !== 2 || r.destinationHint !== true || r.rateHint !== true) || r.window === 'short' && (r.wait !== 'expired' || r.destinationHint === true || r.rateHint === true))
        return false;
    const pagination = v.pagination as Record<string, unknown>, coverage = v.coverage as Record<string, unknown>;
    if (!exactKeys(pagination, ['from', 'to', 'total', 'page', 'terminal', 'firstDistanceKm', 'lastDistanceKm']) || ![pagination.from, pagination.to, pagination.total, pagination.page].every(Number.isSafeInteger) || Number(pagination.from) < 0 || Number(pagination.to) < Number(pagination.from) || Number(pagination.total) < Number(pagination.to) || Number(pagination.page) < 0 || typeof pagination.terminal !== 'boolean' || ![pagination.firstDistanceKm, pagination.lastDistanceKm].every(value => value === null || typeof value === 'number' && Number.isFinite(value) && value >= 0) || pagination.firstDistanceKm === null !== (pagination.lastDistanceKm === null) || pagination.firstDistanceKm !== null && Number(pagination.firstDistanceKm) > Number(pagination.lastDistanceKm))
        return false;
    if (!exactKeys(coverage,['catalog','catalogPrices','maxDistanceKm']) || !exactKeys(coverage.catalog,['hotels','matching','withinDistance','distanceUnknown','extent','stopReason']) || !exactKeys(coverage.catalogPrices,['priced']) || !validCatalogCoverage(coverage.catalog as any,distanceScanPolicies.marriott) || !Number.isFinite(coverage.maxDistanceKm) || Number(coverage.maxDistanceKm)<=0 || Number(coverage.maxDistanceKm)>distanceScanPolicies.marriott.maxDistanceKm || !Number.isSafeInteger(coverage.catalogPrices.priced) || Number(coverage.catalogPrices.priced)<0 || Number(coverage.catalogPrices.priced)>Number(coverage.catalog.withinDistance))
        return false;
    if (pagination.total !== coverage.catalog.hotels)
        return false;
    if (!v.ratesParsed && (v.candidateCount !== 0 || v.propertyCount !== 0 || v.properties.length !== 0 || v.failures.length !== 0) || ['ready', 'pricing-unavailable'].includes(String(v.status)) && !v.ratesParsed || v.ratesParsed && (v.destinationProof !== 'verified' || r.destination !== 'visible'))
        return false;
    if (v.destinationProof === 'verified' && r.destination !== 'visible' || v.destinationProof === 'ambiguous' && r.destination !== 'ambiguous' || v.destinationProof === 'missing' && !['absent', 'shape-mismatch', 'hidden', 'context-rejected', 'visible-empty'].includes(String(r.destination)))
        return false;
    if (v.ratesParsed && !['ready', 'pricing-unavailable'].includes(String(v.status)) || (r.destinationHint === null) !== (r.rateHint === null) || r.wait === 'context-changed' && v.status !== 'site-changed' || ['context-changed', 'budget-exhausted'].includes(String(r.wait)) && r.passes !== 1)
        return false;
    const names = new Set<string>(), reasons = new Set<string>();
    for (const h of v.properties) {
        if (!exactKeys(h, ['name', 'amount', 'reference', 'propertyCode', 'distanceKm', 'sourcePage']) || !safeMarriottPropertyName(h.name) || names.has(h.name) || h.amount !== null && (typeof h.amount !== 'number' || !Number.isFinite(h.amount) || h.amount <= 0 || h.amount > 100000) || (h.amount === null ? h.reference !== null : h.reference !== 'https://www.marriott.com/search/availabilityCalendar.mi') || typeof h.propertyCode !== 'string' || !/^[A-Z0-9]{3,10}$/.test(h.propertyCode) || typeof h.distanceKm !== 'number' || !Number.isFinite(h.distanceKm) || h.distanceKm < 0 || h.distanceKm > Number(coverage.maxDistanceKm) || !Number.isSafeInteger(h.sourcePage) || Number(h.sourcePage) < 1)
            return false;
        names.add(h.name);
    }
    for (const f of v.failures) {
        if (!exactKeys(f, ['reason', 'count']) || !marriottCardFailures.includes(f.reason as any) || reasons.has(String(f.reason)) || !Number.isSafeInteger(f.count) || Number(f.count) <= 0)
            return false;
        reasons.add(String(f.reason));
    }
    const properties = v.properties as MarriottPublicProperty[];
    const statusMatchesCoverage = v.status === 'ready' || properties.length === 0 && (v.status !== 'pricing-unavailable' || coverage.catalog.stopReason === 'completed');
    return statusMatchesCoverage && properties.filter(h => h.amount !== null).length === coverage.catalogPrices.priced && properties.length === coverage.catalog.withinDistance && properties.length <= Number(v.propertyCount) && properties.every((h, i) => i === 0 || properties[i - 1]!.distanceKm <= h.distanceKm) && new Set(properties.map(h => h.propertyCode)).size === properties.length && new TextEncoder().encode(JSON.stringify(v)).length <= marriottPublicPriceLimit;
}
