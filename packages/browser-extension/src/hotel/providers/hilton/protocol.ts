import { hotelAccountStages, type HotelAccountStage } from '../../protocol.js';
import { exactKeys } from '../../../protocol.js';
import { validProof, type AccountProof } from '../../../account-protocol.js';
import { hiltonCatalogFailureReasons, hiltonCatalogContinuityReasons, hiltonCatalogLandings, type HiltonCatalogLanding, type HiltonCatalogFailureReason, type HiltonCatalogHotel, type HiltonCatalogProgress } from './search-page.js';
import { distanceScanPolicies, validDistanceScanFacts, type DistanceScanFacts } from '../../distance-scan.js';
export type HiltonPriceQuery = Omit<HiltonNativePriceInput, 'ctyhocn' | 'timeoutMs'> & {
    destination: string;
};
/** The current harness's profile-based request: no account expectation. */
export interface HiltonProfilePriceRequest {
    source: 'hilton';
    profile: string;
    action: 'search-prices-v2';
    query: HiltonPriceQuery;
    maxDistanceKm: number;
    name: string | null;
    brand: string | null;
}
/** Legacy 0.3 envelope: the profile request plus the bound account expectation. */
export interface HiltonPriceRequest extends HiltonProfilePriceRequest {
    expected: AccountProof;
}
export interface HiltonPricedHotel extends HiltonCatalogHotel {
    prices: HiltonNativePriceResult;
}
export interface HiltonResultBudgetFailure {
    code: string;
    requestCount: number;
}
export const pricePhases = ['initialization', 'initial-account', 'catalog', 'booking', 'pricing', 'final-account', 'completed', 'cleanup'] as const;
export const priceStatuses = ['complete', 'partial', 'signed-out', 'identity-mismatch', 'access-denied', 'rate-limited', 'challenge', 'site-changed', 'browser-required', 'permission-required', 'cancelled', 'timeout', 'network-error', 'cleanup-failed', 'destination-unverified'] as const;
/** The current harness's profile-based result: no account proof. */
export interface HiltonProfilePriceResult {
    kind: 'hotel-prices-v2';
    status: typeof priceStatuses[number];
    phase: typeof pricePhases[number];
    query: HiltonPriceQuery;
    observedAt: number;
    resolvedDestination: string | null;
    hotels: HiltonPricedHotel[];
    resultBudgetFailures?: HiltonResultBudgetFailure[];
    scan: DistanceScanFacts;
    requestCount: number;
    bounded: true;
    nativeFailure: {
        status: string;
        phase: string;
        reason?: HiltonNativePriceReason;
    } | null;
    accountStage: HotelAccountStage | null;
    catalogProgress?: HiltonCatalogProgress | null;
    catalogFailure?: HiltonCatalogFailureReason | null;
    catalogLanding?: HiltonCatalogLanding | null;
}
/** Legacy 0.3 result: the profile result plus the account proof it echoed. */
export interface HiltonPriceResult extends HiltonProfilePriceResult {
    proof: AccountProof;
}
export const priceResponseLimit = 256 * 1024;
export const hiltonMaxDistanceKm = distanceScanPolicies.hilton.maxDistanceKm;
export const defaultHiltonMaxDistanceKm = distanceScanPolicies.hilton.defaultMaxDistanceKm;
// Property code grammar at the catalog, result and native price boundaries: letters
// and digits with interior hyphens (for example LION-HF, observed live 2026-10-11).
export const hiltonPropertyCodePattern = /^[A-Z0-9][A-Z0-9-]{3,6}[A-Z0-9]$/;
const hiltonNativeCodePattern = /^[A-Z0-9][A-Z0-9-]{3,10}[A-Z0-9]$/;
const priceText = (v: unknown, n: number): v is string => typeof v === 'string' && v.trim().length > 0 && v.length <= n && !/[\x00-\x1f\x7f]/.test(v);
// One-room strategies may read up to two further fit room types after an empty one,
// and each one-room cash strategy may make two further payment-total reads after a
// final guarantee rejects a candidate of unknown refundability.
export function nativeRequestBound(q: HiltonPriceQuery): number { const one = q.occupancy.length === 1, cash = q.payments.includes('cash') ? 2 : 0, strategies = cash + (q.payments.some(p => p === 'points' || p === 'cash_points') ? 1 : 0); return strategies * (2 * q.occupancy.length + 1 + (one ? 2 : 0)) + (one ? cash * 2 : 0) + (q.payments.includes('cash_points') ? 1 : 0) + (q.payments.includes('points') ? 1 : 0); }
const withoutKey = <K extends string>(v: Record<string, unknown>, key: K) => { const { [key]: _omitted, ...rest } = v; return rest; };
export function validHiltonPriceRequest(v: unknown): v is HiltonPriceRequest {
    return exactKeys(v, ['source', 'profile', 'action', 'expected', 'query', 'maxDistanceKm', 'name', 'brand']) && validProof(v.expected) && validHiltonProfilePriceRequest(withoutKey(v, 'expected'));
}
export function validHiltonProfilePriceRequest(v: unknown): v is HiltonProfilePriceRequest {
    if (!exactKeys(v, ['source', 'profile', 'action', 'query', 'maxDistanceKm', 'name', 'brand']) || v.source !== 'hilton' || v.action !== 'search-prices-v2' || typeof v.profile !== 'string' || !/^[a-z0-9_-]{1,32}$/.test(v.profile) || typeof v.maxDistanceKm !== 'number' || !Number.isFinite(v.maxDistanceKm) || v.maxDistanceKm <= 0 || v.maxDistanceKm > hiltonMaxDistanceKm || v.name !== null && !priceText(v.name, 128) || v.brand !== null && !priceText(v.brand, 128))
        return false;
    const q = v.query;
    if (!exactKeys(q, ['destination', 'checkIn', 'checkOut', 'occupancy', 'currency', 'payments']) || !priceText(q.destination, 75))
        return false;
    const { destination, ...native } = q;
    return validHiltonNativePriceInput({ ...native, ctyhocn: 'MIABVHX' }) && nativeRequestBound(q as HiltonPriceQuery) <= 60;
}
/** An empty current-envelope result for a profile request (no account proof). */
export function emptyProfilePriceResult(req: HiltonProfilePriceRequest, status: HiltonProfilePriceResult['status'], phase: HiltonProfilePriceResult['phase'] = 'initialization'): HiltonProfilePriceResult {
    return { kind: 'hotel-prices-v2', status, phase, query: req.query, observedAt: Date.now(), resolvedDestination: null, hotels: [], scan: { catalog: { hotels: 0, matching: 0, withinDistance: 0, distanceUnknown: 0, extent: 'provider-defined', stopReason: 'completed' }, attempts: { attempted: 0, noVerifiedPrice: 0, failed: 0, stopReason: 'completed' }, maxDistanceKm: req.maxDistanceKm }, requestCount: 0, bounded: true, nativeFailure: null, accountStage: null, catalogProgress: null, catalogFailure: null };
}
export function priceResultMatchesRequest(v: unknown, req: HiltonPriceRequest): v is HiltonPriceResult {
    if (!validHiltonPriceRequest(req) || !v || typeof v !== 'object' || !Object.hasOwn(v, 'proof') || JSON.stringify((v as Record<string, unknown>).proof) !== JSON.stringify(req.expected))
        return false;
    return profilePriceResultMatchesRequest(withoutKey(v as Record<string, unknown>, 'proof'), withoutKey(req as unknown as Record<string, unknown>, 'expected') as unknown as HiltonProfilePriceRequest);
}
/** The shared result validation for the current profile envelope (and, through the legacy
 * wrapper above, the 0.3 one): query, coverage, price and capture-count checks. */
export function profilePriceResultMatchesRequest(v: unknown, req: HiltonProfilePriceRequest): v is HiltonProfilePriceResult {
    const base = ['kind', 'status', 'phase', 'query', 'observedAt', 'resolvedDestination', 'hotels', 'scan', 'requestCount', 'bounded', 'nativeFailure', 'accountStage'];
    const budgetFailures = v && typeof v === 'object' && 'resultBudgetFailures' in v ? v.resultBudgetFailures : [];
    const scan = v && typeof v === 'object' && 'scan' in v ? v.scan : null;
    const facts = scan as unknown as DistanceScanFacts;
    if (!validHiltonProfilePriceRequest(req) || !exactKeys(v, [...base, ...v && typeof v === 'object' && 'resultBudgetFailures' in v ? ['resultBudgetFailures'] : [], ...v && typeof v === 'object' && 'catalogProgress' in v ? ['catalogProgress'] : [], ...v && typeof v === 'object' && 'catalogFailure' in v ? ['catalogFailure'] : [], ...v && typeof v === 'object' && 'catalogLanding' in v ? ['catalogLanding'] : []]) || v.kind !== 'hotel-prices-v2' || !priceStatuses.includes(v.status as any) || !pricePhases.includes(v.phase as any) || JSON.stringify(v.query) !== JSON.stringify(req.query) || !Number.isSafeInteger(v.observedAt) || Number(v.observedAt) <= 0 || v.bounded !== true || v.resolvedDestination !== null && !priceText(v.resolvedDestination, 256) || !Array.isArray(v.hotels) || v.hotels.length > distanceScanPolicies.hilton.catalogCap || !Array.isArray(budgetFailures) || budgetFailures.length > distanceScanPolicies.hilton.catalogCap || !scan || typeof scan !== 'object' || !exactKeys(scan, ['catalog', 'attempts', 'maxDistanceKm']) || !scan.catalog || typeof scan.catalog !== 'object' || !exactKeys(scan.catalog, ['hotels', 'matching', 'withinDistance', 'distanceUnknown', 'extent', 'stopReason']) || !scan.attempts || typeof scan.attempts !== 'object' || !exactKeys(scan.attempts, ['attempted', 'noVerifiedPrice', 'failed', 'stopReason']) || !validDistanceScanFacts(facts, distanceScanPolicies.hilton) || facts.catalog.extent !== 'provider-defined' || facts.maxDistanceKm !== req.maxDistanceKm || v.hotels.length + budgetFailures.length !== facts.attempts.attempted || budgetFailures.length > 0 && !['result-budget', 'completed'].includes(facts.attempts.stopReason) || !Number.isSafeInteger(v.requestCount) || Number(v.requestCount) < 0 || v.catalogProgress !== undefined && v.catalogProgress !== null && (!['fetch-sent', 'response-received'].includes(String(v.catalogProgress)) || v.phase !== 'catalog' || ['complete', 'partial'].includes(String(v.status))) || v.catalogFailure !== undefined && v.catalogFailure !== null && (!hiltonCatalogFailureReasons.includes(v.catalogFailure as any) || v.phase !== 'catalog' || ['complete', 'partial'].includes(String(v.status))))
        return false;
    if (v.accountStage !== null && (!hotelAccountStages.includes(v.accountStage as any) || !['initial-account', 'final-account'].includes(String(v.phase)) || ['complete', 'partial'].includes(String(v.status))))
        return false;
    if (v.phase === 'catalog' && !['complete', 'partial'].includes(String(v.status)) && (v.catalogFailure === undefined || v.catalogFailure === null))
        return false;
    // Optional (absent in older results): a landing class only beside a finite continuity reason.
    if (v.catalogLanding !== undefined && v.catalogLanding !== null && (!hiltonCatalogLandings.includes(v.catalogLanding as any) || v.phase !== 'catalog' || ['complete', 'partial'].includes(String(v.status)) || !hiltonCatalogContinuityReasons.includes(v.catalogFailure as any)))
        return false;
    if (v.nativeFailure !== null && (!(exactKeys(v.nativeFailure, ['status', 'phase']) || exactKeys(v.nativeFailure, ['status', 'phase', 'reason'])) || ['complete', 'partial', 'unavailable', 'unsupported'].includes(String(v.nativeFailure.status)) || !validHiltonNativePriceResult({ ...v.nativeFailure, requestCount: 0, cacheOrigin: null, quotes: [], coverage: [] })))
        return false;
    if (!['complete', 'partial'].includes(String(v.status)) && (v.hotels.length || budgetFailures.length || v.resolvedDestination !== null && v.status !== 'destination-unverified'))
        return false;
    if (['complete', 'partial'].includes(String(v.status)) && v.phase !== 'completed')
        return false;
    let total = 0, noVerifiedPrice = 0, failed = budgetFailures.length;
    const seen = new Set<string>();
    for (const h of v.hotels) {
        if (!exactKeys(h, ['code', 'name', 'brand', 'address', 'open', 'reservationEnabled', 'distanceKm', 'prices']) || typeof h.code !== 'string' || !hiltonPropertyCodePattern.test(h.code) || seen.has(h.code) || !priceText(h.name, 256) || !priceText(h.brand, 128) || typeof h.address !== 'string' || h.address.length > 1024 || h.open !== null && typeof h.open !== 'boolean' || h.reservationEnabled !== null && typeof h.reservationEnabled !== 'boolean' || typeof h.distanceKm !== 'number' || !Number.isFinite(h.distanceKm) || h.distanceKm < 0 || h.distanceKm > req.maxDistanceKm || !validHiltonNativePriceResult(h.prices, { ctyhocn: h.code, checkIn: req.query.checkIn, checkOut: req.query.checkOut, occupancy: req.query.occupancy, currency: req.query.currency, payments: req.query.payments }))
            return false;
        seen.add(h.code);
        total += h.prices.requestCount;
        if (!h.prices.quotes.length) {
            if (['complete', 'unavailable'].includes(h.prices.status)) noVerifiedPrice++;
            else failed++;
        }
        for (const quote of h.prices.quotes)
            if (quote.ctyhocn !== h.code || quote.checkIn !== req.query.checkIn || quote.checkOut !== req.query.checkOut || quote.cash.currency !== req.query.currency || JSON.stringify(quote.occupancy) !== JSON.stringify(req.query.occupancy) || !req.query.payments.includes(quote.payment))
                return false;
    }
    for (const failure of budgetFailures) {
        if (!exactKeys(failure, ['code', 'requestCount']) || typeof failure.code !== 'string' || !hiltonPropertyCodePattern.test(failure.code) || seen.has(failure.code) || !Number.isSafeInteger(failure.requestCount) || Number(failure.requestCount) < 0 || Number(failure.requestCount) > 60)
            return false;
        seen.add(failure.code);
        total += Number(failure.requestCount);
    }
    return noVerifiedPrice === facts.attempts.noVerifiedPrice && failed === facts.attempts.failed && total === v.requestCount && new TextEncoder().encode(JSON.stringify(v)).byteLength <= priceResponseLimit;
}
export type HiltonNativePayment = 'cash' | 'points' | 'cash_points';
export type HiltonNativePriceStrategy = 'cash-refundable' | 'cash-nonrefundable' | 'points' | 'cash_points';
export interface HiltonNativePriceInput {
    ctyhocn: string;
    checkIn: string;
    checkOut: string;
    occupancy: {
        adults: number;
        childAges: number[];
    }[];
    currency: string;
    payments: HiltonNativePayment[];
    timeoutMs?: number;
}
export type HiltonNativePricePhase = 'validation' | 'configuration' | 'session' | 'shop-availability' | 'room-rates' | 'payment-totals' | 'mixed-totals' | 'completed';
export type HiltonNativePriceStatus = 'complete' | 'partial' | 'unavailable' | 'unsupported' | 'invalid-input' | 'config-unsupported' | 'session-required' | 'account-changed' | 'access-denied' | 'rate-limited' | 'challenge' | 'site-changed' | 'timeout' | 'network-error' | 'query-unverified' | 'oversized';
export const hiltonNativePriceReasons = ['response-metadata', 'malformed-json', 'malformed-envelope', 'graphql-errors', 'property-echo'] as const;
// Structural reasons for an availability response that parsed but lacks the verified shape.
// They are value-free, end the search, and never describe a payment-coverage entry.
export const hiltonNativeShopReasons = ['shop-avail-missing', 'shop-avail-type', 'currency-missing', 'currency-mismatch', 'room-types-missing', 'room-types-type'] as const;
export const hiltonNativeRoomReasons = ['room-types-count', 'room-type-mismatch', 'room-rates-type'] as const;
export type HiltonNativePriceReason = typeof hiltonNativePriceReasons[number] | typeof hiltonNativeShopReasons[number] | typeof hiltonNativeRoomReasons[number];
// Transport reasons fit any request phase; structural reasons only the phase that read that shape.
const fatalReasonFits = (phase: unknown, reason: unknown): boolean => {
    const among = (list: readonly string[]) => list.includes(reason as string);
    return among(hiltonNativePriceReasons) || phase === 'shop-availability' && among(hiltonNativeShopReasons) || phase === 'room-rates' && (among(hiltonNativeShopReasons) || among(hiltonNativeRoomReasons));
};
export const hiltonNativeValidationReasons = ['totals-shape', 'room-count', 'currency', 'cash-total', 'cash-reconciliation', 'points-total', 'add-ons', 'room-selection', 'room-metadata', 'occupancy', 'confidential-cash', 'retail-rate', 'cancellation', 'payment-amounts', 'policy-text', 'fee-details', 'room-name', 'base-award-unverified'] as const;
export type HiltonNativeValidationReason = typeof hiltonNativeValidationReasons[number];
export type HiltonNativeRedemptionKind = 'missing' | 'null' | 'empty' | 'string' | 'other';
export type HiltonNativeValidationEvidence = {
    kind: 'room-selection';
    failingIndex: number;
    selected: {
        roomTypeCode: string | null;
        ratePlanCode: string | null;
    }[];
    returned: {
        roomTypeCode: string | null;
        ratePlanCode: string | null;
        nestedRoomTypeCode: string | null;
        nestedRatePlanCode: string | null;
        nativeLinkage?: {
            currentRedemptionKind: HiltonNativeRedemptionKind;
            counterpartPresent: boolean;
            counterpartRatePlanCode: string | null;
            counterpartRedemptionKind: HiltonNativeRedemptionKind;
        };
    }[];
} | {
    kind: 'cancellation';
    desiredRefundable: boolean;
    aggregateRefundable: boolean | null;
    selectedRefundable: (boolean | null)[];
    nonRefundable: boolean | null;
    isAfterCxlDeadline: boolean | null;
};
export interface HiltonNativePriceRoom {
    roomTypeCode: string;
    roomTypeName: string;
    ratePlanCode: string;
    ratePlanName: string;
    adults: number;
    childAges: number[];
}
export interface HiltonNativePriceQuote {
    payment: HiltonNativePayment;
    strategy: HiltonNativePriceStrategy;
    ctyhocn: string;
    checkIn: string;
    checkOut: string;
    occupancy: {
        adults: number;
        childAges: number[];
    }[];
    scope: 'all_rooms_stay';
    rooms: HiltonNativePriceRoom[];
    cash: {
        currency: string;
        totalMinor: number;
        totalMajor: number;
        currencyExponent: number;
        taxes: number | null;
        serviceCharges: number | null;
        mandatoryFees: 'verified' | 'unverified';
        serviceChargeDetails: {
            description: string;
            amount: number;
        }[];
        /** Present only when every selected rate plan explicitly flags service charges and taxes as included. Absent means unverified, never excluded. */
        serviceChargesIncluded?: 'included';
    };
    points: number;
    cancellation: {
        refundable: boolean | null;
        descriptions: string[];
    };
    mixed?: {
        mechanism: 'hilton-points-and-money';
        splitCoverage: 'one-of-multiple';
        roomAllocations: ('points-and-money' | 'cash')[];
    };
}
export interface HiltonNativePriceResult {
    status: HiltonNativePriceStatus;
    reason?: HiltonNativePriceReason;
    phase: HiltonNativePricePhase;
    requestCount: number;
    cacheOrigin: 'existing' | 'ephemeral' | null;
    quotes: HiltonNativePriceQuote[];
    coverage: {
        strategy: HiltonNativePriceStrategy;
        status: 'quoted' | 'unavailable' | 'unverified' | 'unsupported';
        reason?: HiltonNativePriceReason;
        validationReason?: HiltonNativeValidationReason;
        validationEvidence?: HiltonNativeValidationEvidence;
    }[];
}
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const exact = (v: Record<string, unknown>, required: string[], optional: string[] = []): boolean => required.every(k => Object.hasOwn(v, k)) && Object.keys(v).every(k => required.includes(k) || optional.includes(k));
const integer = (v: unknown, min: number, max = Number.MAX_SAFE_INTEGER): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= min && v <= max;
const amount = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= Number.MAX_SAFE_INTEGER;
const text = (v: unknown, max: number): v is string => typeof v === 'string' && v.length > 0 && v.length <= max && !/[\u0000-\u001f\u007f]/.test(v);
const code = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9_-]{1,32}$/.test(v) && !/[0-9]{8,}/.test(v);
const date = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && Number.isFinite(Date.parse(v)) && new Date(v).toISOString().slice(0, 10) === v;
const occupancy = (v: unknown): v is HiltonNativePriceInput['occupancy'] => Array.isArray(v) && v.length === 1 && v.every(r => object(r) && exact(r, ['adults', 'childAges']) && integer(r.adults, 1, 3) && Array.isArray(r.childAges) && r.childAges.length === 0 && r.childAges.every(a => integer(a, 0, 17)));
const strategies = ['cash-refundable', 'cash-nonrefundable', 'points', 'cash_points'];
const payments = ['cash', 'points', 'cash_points'];
function validValidationEvidence(e: unknown, reason: unknown, strategy: string, expectedRooms?: number): boolean {
    if (reason !== 'room-selection' && reason !== 'cancellation' || reason === 'cancellation' && !['cash-refundable', 'cash-nonrefundable'].includes(strategy))
        return false;
    if (!object(e) || e.kind !== reason)
        return false;
    const tri = (v: unknown): v is boolean | null => v === null || typeof v === 'boolean';
    const safe = (v: unknown) => v === null || code(v);
    const linkage = (v: unknown) => object(v) && exact(v, ['currentRedemptionKind', 'counterpartPresent', 'counterpartRatePlanCode', 'counterpartRedemptionKind']) && typeof v.currentRedemptionKind === 'string' && ['missing', 'null', 'empty', 'string', 'other'].includes(v.currentRedemptionKind) && typeof v.counterpartPresent === 'boolean' && safe(v.counterpartRatePlanCode) && typeof v.counterpartRedemptionKind === 'string' && ['missing', 'null', 'empty', 'string', 'other'].includes(v.counterpartRedemptionKind);
    if (e.kind === 'room-selection') {
        if (!exact(e, ['kind', 'failingIndex', 'selected', 'returned']) || !Array.isArray(e.selected) || e.selected.length < 1 || e.selected.length > 9 || !Array.isArray(e.returned) || e.returned.length !== e.selected.length || expectedRooms !== undefined && e.selected.length !== expectedRooms || !integer(e.failingIndex, 0, e.selected.length - 1))
            return false;
        return e.selected.every(r => object(r) && exact(r, ['roomTypeCode', 'ratePlanCode']) && safe(r.roomTypeCode) && safe(r.ratePlanCode)) && e.returned.every(r => object(r) && exact(r, ['roomTypeCode', 'ratePlanCode', 'nestedRoomTypeCode', 'nestedRatePlanCode'], ['nativeLinkage']) && safe(r.roomTypeCode) && safe(r.ratePlanCode) && safe(r.nestedRoomTypeCode) && safe(r.nestedRatePlanCode) && (!Object.hasOwn(r, 'nativeLinkage') || linkage(r.nativeLinkage)));
    }
    if (!exact(e, ['kind', 'desiredRefundable', 'aggregateRefundable', 'selectedRefundable', 'nonRefundable', 'isAfterCxlDeadline']) || e.desiredRefundable !== (strategy === 'cash-refundable') || !tri(e.aggregateRefundable) || !tri(e.nonRefundable) || !tri(e.isAfterCxlDeadline) || !Array.isArray(e.selectedRefundable) || e.selectedRefundable.length < 1 || e.selectedRefundable.length > 9 || expectedRooms !== undefined && e.selectedRefundable.length !== expectedRooms || !e.selectedRefundable.every(tri))
        return false;
    const derived = e.nonRefundable === true || e.isAfterCxlDeadline === true ? false : e.nonRefundable === false && e.isAfterCxlDeadline === false ? true : null;
    return e.aggregateRefundable === derived && e.aggregateRefundable !== e.desiredRefundable;
}
export function validHiltonNativePriceInput(value: unknown): value is HiltonNativePriceInput {
    if (!object(value) || !exact(value, ['ctyhocn', 'checkIn', 'checkOut', 'occupancy', 'currency', 'payments'], ['timeoutMs']))
        return false;
    return typeof value.ctyhocn === 'string' && hiltonNativeCodePattern.test(value.ctyhocn) && date(value.checkIn) && date(value.checkOut) && value.checkOut > value.checkIn && occupancy(value.occupancy) && typeof value.currency === 'string' && /^[A-Z]{3}$/.test(value.currency) && Array.isArray(value.payments) && value.payments.length >= 1 && value.payments.length <= 3 && new Set(value.payments).size === value.payments.length && value.payments.every(p => typeof p === 'string' && payments.includes(p)) && (!Object.hasOwn(value, 'timeoutMs') || integer(value.timeoutMs, 1, 240000));
}
/** Validates the untrusted MAIN-world boundary, including complete-room scope. */
export function validHiltonNativePriceResult(value: unknown, expected?: HiltonNativePriceInput): value is HiltonNativePriceResult {
    if (expected !== undefined && !validHiltonNativePriceInput(expected))
        return false;
    if (!object(value) || !exact(value, ['status', 'phase', 'requestCount', 'cacheOrigin', 'quotes', 'coverage'], ['reason']))
        return false;
    const statuses = ['complete', 'partial', 'unavailable', 'unsupported', 'invalid-input', 'config-unsupported', 'session-required', 'account-changed', 'access-denied', 'rate-limited', 'challenge', 'site-changed', 'timeout', 'network-error', 'query-unverified', 'oversized'];
    const phases = ['validation', 'configuration', 'session', 'shop-availability', 'room-rates', 'payment-totals', 'mixed-totals', 'completed'];
    if (typeof value.status !== 'string' || !statuses.includes(value.status) || typeof value.phase !== 'string' || !phases.includes(value.phase) || !integer(value.requestCount, 0, 60) || ![null, 'existing', 'ephemeral'].includes(value.cacheOrigin as null | string) || !Array.isArray(value.quotes) || value.quotes.length > 4 || !Array.isArray(value.coverage) || value.coverage.length > 4)
        return false;
    try {
        if (JSON.stringify(value).length > 65536)
            return false;
    }
    catch {
        return false;
    }
    if (!['complete', 'partial', 'timeout'].includes(value.status) && value.quotes.length !== 0)
        return false;
    if (['complete', 'partial', 'unavailable', 'unsupported'].includes(value.status) && value.phase !== 'completed')
        return false;
    if (value.status === 'complete' && value.quotes.length === 0)
        return false;
    if (Object.hasOwn(value, 'reason') && (value.status !== 'query-unverified' || !['shop-availability', 'room-rates', 'payment-totals', 'mixed-totals'].includes(value.phase) || !fatalReasonFits(value.phase, value.reason)))
        return false;
    const seen = new Set<string>();
    for (const entry of value.coverage) {
        if (!object(entry) || !exact(entry, ['strategy', 'status'], ['reason', 'validationReason', 'validationEvidence']) || typeof entry.strategy !== 'string' || !strategies.includes(entry.strategy) || seen.has(entry.strategy) || !['quoted', 'unavailable', 'unverified', 'unsupported'].includes(String(entry.status)))
            return false;
        if (Object.hasOwn(entry, 'reason') && Object.hasOwn(entry, 'validationReason'))
            return false;
        if (Object.hasOwn(entry, 'reason') && (!['points', 'cash_points'].includes(entry.strategy) || entry.status !== 'unverified' || !['partial', 'timeout'].includes(value.status) || value.quotes.length === 0 || !(hiltonNativePriceReasons as readonly string[]).includes(String(entry.reason))))
            return false;
        if (Object.hasOwn(entry, 'validationReason') && (entry.status !== 'unverified' || !['partial', 'timeout'].includes(value.status) || !hiltonNativeValidationReasons.includes(entry.validationReason as HiltonNativeValidationReason) || entry.validationReason === 'base-award-unverified' && entry.strategy !== 'cash_points'))
            return false;
        if (Object.hasOwn(entry, 'validationEvidence') && (entry.status !== 'unverified' || !['partial', 'timeout'].includes(value.status) || !validValidationEvidence(entry.validationEvidence, entry.validationReason, entry.strategy, expected?.occupancy.length)))
            return false;
        seen.add(entry.strategy);
    }
    if (value.coverage.some(e => object(e) && e.validationReason === 'base-award-unverified') && value.coverage.some(e => object(e) && e.strategy === 'points' && e.status === 'quoted'))
        return false;
    if (expected) {
        const requested = [...expected.payments.includes('cash') ? ['cash-refundable', 'cash-nonrefundable'] : [], ...expected.payments.includes('points') ? ['points'] : [], ...expected.payments.includes('cash_points') ? ['cash_points'] : []];
        if (requested.length !== seen.size || requested.some(s => !seen.has(s)))
            return false;
    }
    const quoteStrategies = new Set<string>();
    for (const q of value.quotes) {
        if (!object(q) || !exact(q, ['payment', 'strategy', 'ctyhocn', 'checkIn', 'checkOut', 'occupancy', 'scope', 'rooms', 'cash', 'points', 'cancellation'], ['mixed']) || !payments.includes(String(q.payment)) || !strategies.includes(String(q.strategy)) || typeof q.strategy !== 'string' || quoteStrategies.has(q.strategy) || q.scope !== 'all_rooms_stay' || !occupancy(q.occupancy) || !date(q.checkIn) || !date(q.checkOut) || q.checkOut <= q.checkIn || typeof q.ctyhocn !== 'string' || !hiltonNativeCodePattern.test(q.ctyhocn))
            return false;
        quoteStrategies.add(q.strategy);
        if (q.payment !== (q.strategy.startsWith('cash-') ? 'cash' : q.strategy))
            return false;
        if (!Array.isArray(q.rooms) || q.rooms.length !== q.occupancy.length)
            return false;
        for (let i = 0; i < q.rooms.length; i++) {
            const r = q.rooms[i], o = q.occupancy[i];
            if (!object(r) || !o || !exact(r, ['roomTypeCode', 'roomTypeName', 'ratePlanCode', 'ratePlanName', 'adults', 'childAges']) || !code(r.roomTypeCode) || !code(r.ratePlanCode) || !text(r.roomTypeName, 180) || !text(r.ratePlanName, 180) || r.adults !== o.adults || JSON.stringify(r.childAges) !== JSON.stringify(o.childAges))
                return false;
        }
        const c = q.cash;
        if (!object(c) || !exact(c, ['currency', 'totalMinor', 'totalMajor', 'currencyExponent', 'taxes', 'serviceCharges', 'mandatoryFees', 'serviceChargeDetails'], ['serviceChargesIncluded']) || Object.hasOwn(c, 'serviceChargesIncluded') && c.serviceChargesIncluded !== 'included' || typeof c.currency !== 'string' || !/^[A-Z]{3}$/.test(c.currency) || !integer(c.currencyExponent, 0, 4) || !integer(c.totalMinor, 0) || !amount(c.totalMajor) || Math.abs(c.totalMajor * 10 ** c.currencyExponent - c.totalMinor) > 1.000001 || !(c.taxes === null || amount(c.taxes)) || !(c.serviceCharges === null || amount(c.serviceCharges)) || !['verified', 'unverified'].includes(String(c.mandatoryFees)) || !Array.isArray(c.serviceChargeDetails) || c.serviceChargeDetails.length > 40 || !c.serviceChargeDetails.every(d => object(d) && exact(d, ['description', 'amount']) && text(d.description, 512) && amount(d.amount)))
            return false;
        try {
            if (new Intl.NumberFormat('en', { style: 'currency', currency: c.currency }).resolvedOptions().maximumFractionDigits !== c.currencyExponent)
                return false;
        }
        catch {
            return false;
        }
        if (!integer(q.points, 0) || q.payment === 'cash' && q.points !== 0 || q.payment === 'points' && q.points === 0 || q.payment === 'cash_points' && (q.points === 0 || c.totalMinor === 0))
            return false;
        const cancel = q.cancellation;
        if (!object(cancel) || !exact(cancel, ['refundable', 'descriptions']) || ![true, false, null].includes(cancel.refundable as boolean | null) || !Array.isArray(cancel.descriptions) || cancel.descriptions.length > 20 || !cancel.descriptions.every(d => text(d, 512)))
            return false;
        if (q.strategy === 'cash-refundable' && cancel.refundable !== true || q.strategy === 'cash-nonrefundable' && cancel.refundable !== false)
            return false;
        if (q.payment === 'cash_points') {
            if (!object(q.mixed) || !exact(q.mixed, ['mechanism', 'splitCoverage', 'roomAllocations']) || q.mixed.mechanism !== 'hilton-points-and-money' || q.mixed.splitCoverage !== 'one-of-multiple' || !Array.isArray(q.mixed.roomAllocations) || q.mixed.roomAllocations.length !== q.rooms.length || !Array.from(q.mixed.roomAllocations).every(a => a === 'points-and-money' || a === 'cash') || !q.mixed.roomAllocations.includes('points-and-money'))
                return false;
        }
        else if (Object.hasOwn(q, 'mixed'))
            return false;
        if (!value.coverage.some(e => object(e) && e.strategy === q.strategy && e.status === 'quoted'))
            return false;
        if (expected && (q.ctyhocn !== expected.ctyhocn || q.checkIn !== expected.checkIn || q.checkOut !== expected.checkOut || c.currency !== expected.currency || JSON.stringify(q.occupancy) !== JSON.stringify(expected.occupancy) || !expected.payments.includes(q.payment as HiltonNativePayment)))
            return false;
    }
    if (value.coverage.some(e => object(e) && e.status === 'quoted' && !quoteStrategies.has(String(e.strategy))))
        return false;
    if (value.status === 'complete' && value.coverage.some(e => object(e) && e.status !== 'quoted'))
        return false;
    return true;
}
