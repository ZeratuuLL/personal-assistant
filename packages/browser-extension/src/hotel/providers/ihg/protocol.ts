import { validProof, type AccountProof } from '../../../account-protocol.js';
import { hotelAccountStages, type HotelAccountStage, hotelFailures, type HotelBrowserFailure } from '../../protocol.js';
import { exactKeys } from '../../../protocol.js';
// v15: a rejected destination-route injection has fixed phases, with at most one
// read-only retry after a pinned same-href document replacement.
// v16 identifies injection, re-pin and retry failures before each awaited step.
// v17: the catalog helper's destination lookup reports `catalog-` phases.
// v18: the catalog helper waits (bounded) for complete public page configuration.
// v19: Reward Night projection (points and Points & Cash) from the same offers
// response, payment-only queries, and a 320 KiB total: the unchanged 192 KiB cash
// part plus a separate 96 KiB reward part. The extension never marks points
// available; the harness does so only after its own arithmetic validation.
// v20: the shared IHG account reader (account v12) needs the site's own visible
// sign-out; its new account stages can appear in initial/final account failures.
// v21: the account reader (account v13) counts only hooked header account anchors.
// v22: the account reader (account v14) adds the rendered fallback Sign In.
// v23: account timeouts and terminal account failures may carry a finite stage.
// v24: the account reader (account v15) reads a fallback-only registered header as SDK-only signed-out.
export const ihgPriceVersion = 24;
export const ihgPriceResponseLimit = 320 * 1024;
export const ihgPriceCashLimit = 192 * 1024;
export const ihgPriceRewardLimit = 96 * 1024;
export const ihgPricePhases = ['initialization', 'initial-account', 'destination-clarify', 'destination-injection', 'destination-injection-repin', 'destination-injection-repin-origin', 'destination-injection-repin-document', 'destination-injection-retry', 'destination-injection-rejected', 'destination-injection-replaced', 'destination-injection-moved', 'catalog-input-query', 'catalog-input-document', 'catalog-input-config', 'catalog-config-timeout-absent', 'catalog-config-timeout-page', 'catalog-config-timeout-endpoint', 'catalog-config-timeout-key', 'catalog-config-lexical', 'catalog-config-invalid-page', 'catalog-config-invalid-endpoint', 'catalog-config-invalid-key', 'catalog-config-threw', 'catalog-config-accessor', 'catalog-config-document', 'catalog-destination-request', 'catalog-destination-response-document', 'catalog-destination-response-4xx', 'catalog-destination-response-5xx', 'catalog-destination-response-status', 'catalog-destination-response-body', 'catalog-destination-shape', 'catalog-destination-match', 'input-query', 'input-document', 'input-config', 'destination-request', 'destination-response-document', 'destination-response-4xx', 'destination-response-5xx', 'destination-response-status', 'destination-response-length', 'destination-response-body', 'destination-response-json', 'destination-shape', 'destination-selection', 'redirect-config', 'redirect-request', 'redirect-response-document', 'redirect-response-4xx', 'redirect-response-5xx', 'redirect-response-status', 'redirect-response-length', 'redirect-response-body', 'redirect-response-json', 'redirect-shape', 'redirect-proof', 'redirect', 'results-navigation', 'property-projection', 'property-projection-input-contract', 'property-projection-input-document', 'property-projection-input-query', 'property-projection-dom-limit', 'property-projection-anchor-limit', 'property-projection-card-limit', 'property-projection-property-conflict', 'property-projection-document-changed', 'property-projection-exception', 'property-projection-no-correlated-anchor', 'property-projection-no-projectable-property', 'property-projection-filter-miss', 'offers', 'offers-execution', 'offers-validation', 'offers-validation-hotel', 'offers-validation-envelope', 'offers-validation-property', 'offers-validation-property-shape', 'offers-validation-property-code', 'offers-validation-property-name', 'offers-validation-property-address', 'offers-validation-property-brand', 'offers-validation-property-availability', 'offers-validation-property-distance', 'offers-validation-property-rating', 'offers-validation-property-link', 'offers-validation-room-link', 'offers-validation-quotes', 'offers-validation-rewards', 'offers-validation-quote', 'offers-validation-identity', 'offers-input-query', 'offers-input-document', 'offers-input-property', 'offers-correlation', 'offers-config', 'offers-fetch', 'offers-response-document', 'offers-response-href', 'offers-response-4xx', 'offers-response-5xx', 'offers-response-status', 'offers-response-length', 'offers-response-body', 'offers-response-size-lt4m', 'offers-response-size-ge4m', 'offers-response-html', 'offers-response-json', 'offers-shape', 'offers-projection', 'offers-definitions', 'offers-room', 'offers-occupancy', 'offers-policy', 'offers-money', 'offers-charges', 'final-account', 'completed', 'cleanup', 'entry', 'form', 'destination-proof', 'results', 'results-config', 'results-request', 'results-response', 'results-response-document', 'results-response-href', 'results-response-4xx', 'results-response-5xx', 'results-response-status', 'results-response-body', 'results-shape', 'property'] as const;
export const ihgPriceStatuses = ['complete', 'partial', 'signed-out', 'identity-mismatch', 'access-denied', 'rate-limited', 'challenge', 'site-changed', 'browser-required', 'permission-required', 'cancelled', 'timeout', 'network-error', 'cleanup-failed', 'query-unverified', 'pricing-unavailable', 'migration-pending'] as const;
export type IhgPricePhase = typeof ihgPricePhases[number];
export type IhgPriceStatus = typeof ihgPriceStatuses[number];
export type IhgPricePayment = 'cash' | 'points' | 'cash_points';
export type IhgPricePaymentStatus = 'available' | 'checked-unavailable' | 'unverified' | 'error' | 'not-requested';
export interface IhgPriceQuery {
    destination: string;
    checkIn: string;
    checkOut: string;
    adults: number;
    currency: 'USD';
    payments: IhgPricePayment[];
}
export interface IhgPriceRequest {
    source: 'ihg';
    profile: string;
    action: 'search-prices-v1';
    expected: AccountProof;
    query: IhgPriceQuery;
    scanLimit: 1;
    name: string | null;
    brand: string | null;
}
export interface IhgPriceCharge {
    name: string;
    kind: 'FEE' | 'TAX';
    stayAmount: number;
    includedInBase: boolean;
    rules: {
        name: string;
        description: string | null;
        frequency: string | null;
        unit: string | null;
        computation: string | null;
        values: string[];
        currency: 'USD' | null;
        paidAtHotel: boolean | null;
    }[];
}
export interface IhgPriceCashQuote {
    roomCode: string;
    roomName: string;
    description: string;
    rateCode: string;
    rateName: string;
    refundable: boolean;
    memberRate: boolean;
    cancellation: string | null;
    cancellationDeadline: string | null;
    averageNightlyBase: number;
    averageNightlyWithFees: number;
    averageNightlyWithTaxes: number;
    stayTotalWithTaxes: number;
    charges: IhgPriceCharge[];
}
export type IhgPriceRule = IhgPriceCharge['rules'][number];
// v19 Reward Night evidence. `summary` is a closed diagnostic: why reward data was
// or was not projected, without provider text. Offers carry only native reward
// fields of correlated room-only offers; the confidential reward `totalRate` is
// never read. Arithmetic is validated by the harness, not here.
export const ihgRewardStatuses = ['not-requested', 'captured', 'absent', 'uncorrelated', 'budget', 'error'] as const;
export const ihgRewardReasons = ['availability', 'package', 'room', 'period', 'occupancy', 'shape', 'text', 'limit'] as const;
export const ihgRewardBuckets = ['none', '1-9', '10-99', '100+'] as const;
export type IhgRewardBucket = typeof ihgRewardBuckets[number];
export interface IhgRewardSummary {
    status: typeof ihgRewardStatuses[number];
    rewardPlans: IhgRewardBucket;
    rewardOffers: IhgRewardBucket;
    correlated: IhgRewardBucket;
    pointsOnly: IhgRewardBucket;
    pointsCash: IhgRewardBucket;
    options: IhgRewardBucket;
    reasons: (typeof ihgRewardReasons[number])[];
    mixedDropped: boolean;
}
export interface IhgRewardPoints {
    totalPoints: number;
    averageDailyPoints: number;
    daily: {
        stayDate: string;
        points: number;
    }[];
}
export interface IhgRewardMixedOption extends IhgRewardPoints {
    depositId: string;
    currency: 'USD';
    totalCash: number;
    averageDailyCash: number;
    totalPointsPurchased: number;
    totalPointsRedeemed: number;
    consent: string;
}
// `invalid` marks a present but malformed mixed block: its pure points survive.
export interface IhgRewardMixed {
    nonRefundable: string | null;
    options: IhgRewardMixedOption[];
    invalid: boolean;
}
export interface IhgRewardOffer {
    roomCode: string;
    roomName: string;
    description: string;
    rateCode: string;
    rateName: string;
    refundable: boolean | null;
    cancellation: string | null;
    cancellationDeadline: string | null;
    pointsOnly: IhgRewardPoints | null;
    pointsCash: IhgRewardMixed | null;
}
export interface IhgPriceRewards {
    summary: IhgRewardSummary;
    offers: IhgRewardOffer[];
    fees: IhgPriceRule[];
}
export interface IhgPricedHotel {
    code: string;
    name: string;
    address: string;
    brand: string;
    availability: string;
    distanceKm: number | null;
    rating: number | null;
    roomLink: string;
    quotes: IhgPriceCashQuote[];
    rewards: IhgPriceRewards;
}
export type IhgPriceCoverage = Record<IhgPricePayment, {
    status: IhgPricePaymentStatus;
    detail: string | null;
}>;
export interface IhgPriceResult {
    kind: 'hotel-ihg-prices-v1';
    status: IhgPriceStatus;
    phase: IhgPricePhase;
    proof: AccountProof;
    query: IhgPriceQuery;
    observedAt: number;
    resolvedDestination: string | null;
    hotels: IhgPricedHotel[];
    candidateHotels: number | null;
    scannedHotels: number;
    scanLimit: 1;
    paymentCoverage: IhgPriceCoverage;
    accountStage: HotelAccountStage | null;
    // Equal to the hotel's reward summary on success; on `pricing-unavailable` it
    // may explain missing reward data, only after the final account proof.
    rewardSummary: IhgRewardSummary | null;
}
const object = (value: unknown): value is Record<string, any> => value !== null && typeof value === 'object' && !Array.isArray(value);
const exact = (value: Record<string, any>, keys: string[]) => JSON.stringify(Object.keys(value).sort()) === JSON.stringify([...keys].sort());
const text = (value: unknown, max: number, empty = false): value is string => typeof value === 'string' && (empty || value.length > 0) && value.length <= max && !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value);
const date = (value: unknown): value is string => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value + 'T00:00:00Z')) && new Date(Date.parse(value + 'T00:00:00Z')).toISOString().slice(0, 10) === value;
const money = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1e9 && Number.isSafeInteger(Math.round(value * 100)) && Math.abs(value * 100 - Math.round(value * 100)) < 1e-6;
const finite = (value: unknown, max: number): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= max;
const nullableText = (value: unknown, max: number) => value === null || text(value, max, true);
const nullableFinite = (value: unknown, max: number) => value === null || finite(value, max);
export function validIhgPriceQuery(value: unknown): value is IhgPriceQuery {
    if (!object(value) || !exact(value, ['destination', 'checkIn', 'checkOut', 'adults', 'currency', 'payments']) || !text(value.destination, 160) || !date(value.checkIn) || !date(value.checkOut) || value.checkOut <= value.checkIn || !Number.isInteger(value.adults) || value.adults < 1 || value.adults > 3 || value.currency !== 'USD' || !Array.isArray(value.payments) || value.payments.length < 1 || value.payments.length > 3)
        return false;
    return value.payments.every(payment => ['cash', 'points', 'cash_points'].includes(payment)) && new Set(value.payments).size === value.payments.length;
}
export const ihgRewardsRequested = (query: IhgPriceQuery) => query.payments.includes('points') || query.payments.includes('cash_points');
export function validIhgPriceRequest(value: unknown): value is IhgPriceRequest {
    return object(value) && exact(value, ['source', 'profile', 'action', 'expected', 'query', 'scanLimit', 'name', 'brand']) && value.source === 'ihg' && value.action === 'search-prices-v1' && typeof value.profile === 'string' && /^[a-z0-9_-]{1,32}$/.test(value.profile) && validProof(value.expected) && validIhgPriceQuery(value.query) && value.scanLimit === 1 && (value.name === null || text(value.name, 128)) && (value.brand === null || text(value.brand, 128));
}
function validRule(value: unknown): boolean {
    return object(value) && exact(value, ['name', 'description', 'frequency', 'unit', 'computation', 'values', 'currency', 'paidAtHotel']) && text(value.name, 160) && (value.description === null || text(value.description, 2048, true)) && (value.frequency === null || text(value.frequency, 80, true)) && (value.unit === null || text(value.unit, 80, true)) && (value.computation === null || text(value.computation, 80, true)) && Array.isArray(value.values) && value.values.length <= 20 && value.values.every((entry: unknown) => text(entry, 80, true)) && (value.currency === null || value.currency === 'USD') && (value.paidAtHotel === null || typeof value.paidAtHotel === 'boolean');
}
function validCharge(value: unknown): value is IhgPriceCharge {
    return object(value) && exact(value, ['name', 'kind', 'stayAmount', 'includedInBase', 'rules']) && text(value.name, 160) && ['FEE', 'TAX'].includes(value.kind) && money(value.stayAmount) && typeof value.includedInBase === 'boolean' && Array.isArray(value.rules) && value.rules.length <= 20 && value.rules.every(validRule);
}
function validQuote(value: unknown, request: IhgPriceRequest): value is IhgPriceCashQuote {
    if (!object(value) || !exact(value, ['roomCode', 'roomName', 'description', 'rateCode', 'rateName', 'refundable', 'memberRate', 'cancellation', 'cancellationDeadline', 'averageNightlyBase', 'averageNightlyWithFees', 'averageNightlyWithTaxes', 'stayTotalWithTaxes', 'charges']) || !text(value.roomCode, 32) || !text(value.roomName, 256) || !text(value.description, 4096, true) || !text(value.rateCode, 64) || !text(value.rateName, 256) || typeof value.refundable !== 'boolean' || typeof value.memberRate !== 'boolean' || !nullableText(value.cancellation, 4096) || !nullableText(value.cancellationDeadline, 64) || ![value.averageNightlyBase, value.averageNightlyWithFees, value.averageNightlyWithTaxes, value.stayTotalWithTaxes].every(money) || !Array.isArray(value.charges) || value.charges.length > 40 || !value.charges.every(validCharge))
        return false;
    if (value.averageNightlyWithFees < value.averageNightlyBase || value.averageNightlyWithTaxes < value.averageNightlyWithFees)
        return false;
    const nights = (Date.parse(request.query.checkOut) - Date.parse(request.query.checkIn)) / 86400000;
    return Number.isSafeInteger(nights) && nights >= 1 && nights <= 366 && Math.abs(value.stayTotalWithTaxes - value.averageNightlyWithTaxes * nights) <= Math.max(0.02 * nights, 0.02);
}
const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).byteLength;
const stayNights = (query: IhgPriceQuery) => (Date.parse(query.checkOut) - Date.parse(query.checkIn)) / 86400000;
const stayDate = (query: IhgPriceQuery, index: number) => new Date(Date.parse(query.checkIn + 'T00:00:00Z') + index * 86400000).toISOString().slice(0, 10);
const count = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 0;
export function validIhgRewardSummary(value: unknown): value is IhgRewardSummary {
    if (!object(value) || !exact(value, ['status', 'rewardPlans', 'rewardOffers', 'correlated', 'pointsOnly', 'pointsCash', 'options', 'reasons', 'mixedDropped']) || !ihgRewardStatuses.includes(value.status) || typeof value.mixedDropped !== 'boolean')
        return false;
    if (![value.rewardPlans, value.rewardOffers, value.correlated, value.pointsOnly, value.pointsCash, value.options].every(bucket => ihgRewardBuckets.includes(bucket)))
        return false;
    // Reasons are distinct and in the closed list's order.
    return Array.isArray(value.reasons) && value.reasons.every((reason: unknown, index: number) => ihgRewardReasons.includes(reason as never) && (index === 0 || ihgRewardReasons.indexOf(reason as never) > ihgRewardReasons.indexOf(value.reasons[index - 1])));
}
function validRewardPoints(value: unknown, query: IhgPriceQuery): value is IhgRewardPoints {
    const nights = stayNights(query);
    return object(value) && exact(value, ['totalPoints', 'averageDailyPoints', 'daily']) && count(value.totalPoints) && finite(value.averageDailyPoints, 1e9) && Array.isArray(value.daily) && value.daily.length === nights &&
        value.daily.every((day: unknown, index: number) => object(day) && exact(day, ['stayDate', 'points']) && day.stayDate === stayDate(query, index) && count(day.points));
}
function validRewardOption(value: unknown, query: IhgPriceQuery): value is IhgRewardMixedOption {
    if (!object(value))
        return false;
    const { depositId, currency, totalCash, averageDailyCash, totalPointsPurchased, totalPointsRedeemed, consent, ...points } = value;
    return exact(value, ['depositId', 'currency', 'totalPoints', 'averageDailyPoints', 'daily', 'totalCash', 'averageDailyCash', 'totalPointsPurchased', 'totalPointsRedeemed', 'consent']) && typeof depositId === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(depositId) && currency === 'USD' &&
        finite(totalCash, 1e9) && finite(averageDailyCash, 1e9) && count(totalPointsPurchased) && count(totalPointsRedeemed) && text(consent, 8192) && validRewardPoints(points, query);
}
function validRewardOffer(value: unknown, query: IhgPriceQuery, mixed: boolean): value is IhgRewardOffer {
    if (!object(value) || !exact(value, ['roomCode', 'roomName', 'description', 'rateCode', 'rateName', 'refundable', 'cancellation', 'cancellationDeadline', 'pointsOnly', 'pointsCash']) || !text(value.roomCode, 32) || !text(value.roomName, 256) || !text(value.description, 4096, true) || !text(value.rateCode, 64) || !text(value.rateName, 256) ||
        !(value.refundable === null || typeof value.refundable === 'boolean') || !nullableText(value.cancellation, 8192) || !nullableText(value.cancellationDeadline, 64) || !(value.pointsOnly === null || validRewardPoints(value.pointsOnly, query)))
        return false;
    const block = value.pointsCash;
    if (block === null)
        return true;
    if (!mixed || !object(block) || !exact(block, ['nonRefundable', 'options', 'invalid']) || typeof block.invalid !== 'boolean' || !(block.nonRefundable === null || text(block.nonRefundable, 8192)) || !Array.isArray(block.options) || block.options.length > 20)
        return false;
    return block.invalid ? block.nonRefundable === null && block.options.length === 0 : block.options.every((option: unknown) => validRewardOption(option, query));
}
// Shape, bounds and request consistency of the reward part (at most 96 KiB).
export function validIhgPriceRewards(value: unknown, request: IhgPriceRequest): value is IhgPriceRewards {
    if (!object(value) || !exact(value, ['summary', 'offers', 'fees']) || !validIhgRewardSummary(value.summary) || !Array.isArray(value.offers) || value.offers.length > 20 || !Array.isArray(value.fees) || value.fees.length > 20 || !value.fees.every(validRule))
        return false;
    const summary = value.summary, requested = ihgRewardsRequested(request.query), mixed = request.query.payments.includes('cash_points') && !summary.mixedDropped;
    if (!requested)
        return summary.status === 'not-requested' && value.offers.length === 0 && value.fees.length === 0 && !summary.mixedDropped && summary.reasons.length === 0 && [summary.rewardPlans, summary.rewardOffers, summary.correlated, summary.pointsOnly, summary.pointsCash, summary.options].every(bucket => bucket === 'none');
    if (summary.status === 'not-requested' || (summary.status === 'captured') !== (value.offers.length > 0) || summary.status !== 'captured' && value.fees.length > 0)
        return false;
    return value.offers.every((offer: unknown) => validRewardOffer(offer, request.query, mixed)) && bytes(value) <= ihgPriceRewardLimit;
}
export function validIhgPricedHotel(value: unknown, request: IhgPriceRequest): value is IhgPricedHotel {
    if (ihgPricedHotelValidationStage(value, request) !== 'valid')
        return false;
    return true;
}
export type IhgPricedHotelValidationStage = 'property-shape' | 'property-code' | 'property-name' | 'property-address' | 'property-brand' | 'property-availability' | 'property-distance' | 'property-rating' | 'property-link' | 'room-link' | 'quotes' | 'quote' | 'rewards' | 'identity' | 'valid';
export function ihgPricedHotelValidationStage(value: unknown, request: IhgPriceRequest): IhgPricedHotelValidationStage {
    if (!object(value))
        return 'property-shape';
    if (typeof value.code !== 'string' || !/^[A-Z0-9]{5}$/.test(value.code))
        return 'property-code';
    if (!text(value.name, 256))
        return 'property-name';
    if (!text(value.address, 1024, true))
        return 'property-address';
    if (!text(value.brand, 128, true))
        return 'property-brand';
    if (!text(value.availability, 80, true))
        return 'property-availability';
    if (!nullableFinite(value.distanceKm, 50000))
        return 'property-distance';
    if (!nullableFinite(value.rating, 10))
        return 'property-rating';
    if (!text(value.roomLink, 4096))
        return 'property-link';
    // Cash quotes appear only when cash was requested; a hotel needs a cash quote or
    // captured reward offers. The cash part keeps its v18 192 KiB acceptance.
    if (!Array.isArray(value.quotes) || value.quotes.length > 20 || !request.query.payments.includes('cash') && value.quotes.length > 0)
        return 'quotes';
    if (!value.quotes.every((quote: unknown) => validQuote(quote, request)))
        return 'quote';
    if (!validIhgPriceRewards(value.rewards, request))
        return 'rewards';
    if (value.quotes.length === 0 && value.rewards.summary.status !== 'captured')
        return 'quotes';
    if (!exact(value, ['code', 'name', 'address', 'brand', 'availability', 'distanceKm', 'rating', 'roomLink', 'quotes', 'rewards']))
        return 'property-shape';
    {
        const { rewards: _, ...cash } = value;
        if (bytes(cash) > ihgPriceCashLimit)
            return 'quotes';
    }
    try {
        const url = new URL(value.roomLink);
        if (url.origin !== 'https://www.ihg.com' || url.pathname !== '/hotels/us/en/find-hotels/select-roomrate' || url.searchParams.get('qSlH') !== value.code)
            return 'room-link';
    }
    catch {
        return 'room-link';
    }
    const identities = value.quotes.map((quote: IhgPriceCashQuote) => JSON.stringify([quote.roomCode, quote.rateCode, quote.refundable]));
    return new Set(identities).size === identities.length ? 'valid' : 'identity';
}
// The extension never marks points or Points & Cash available. Cash is available
// exactly when cash quotes were returned. `complete` is a cash-only request with
// cash; `partial` has cash or captured reward data for another requested payment.
function validCoverage(value: unknown, request: IhgPriceRequest, status: IhgPriceStatus, hotel: IhgPricedHotel | undefined): value is IhgPriceCoverage {
    if (!object(value) || !exact(value, ['cash', 'points', 'cash_points']))
        return false;
    for (const payment of ['cash', 'points', 'cash_points'] as const) {
        const row = value[payment];
        if (!object(row) || !exact(row, ['status', 'detail']) || !['available', 'checked-unavailable', 'unverified', 'error', 'not-requested'].includes(row.status) || !nullableText(row.detail, 512))
            return false;
        if (!request.query.payments.includes(payment) && row.status !== 'not-requested')
            return false;
        if (request.query.payments.includes(payment) && row.status === 'not-requested')
            return false;
    }
    if (value.points.status === 'available' || value.cash_points.status === 'available')
        return false;
    if (status === 'complete' || status === 'partial') {
        if (!hotel)
            return false;
        const cash = request.query.payments.includes('cash'), cashOk = cash && hotel.quotes.length > 0, rewardOk = ihgRewardsRequested(request.query) && hotel.rewards.summary.status === 'captured', cashOnly = request.query.payments.length === 1 && cash;
        if (cash && value.cash.status !== (cashOk ? 'available' : 'unverified'))
            return false;
        return status === 'complete' ? cashOnly && cashOk : !cashOnly && (cashOk || rewardOk);
    }
    return Object.values(value).every(row => row.status === 'not-requested' || row.status === 'unverified' || row.status === 'error');
}
export function ihgPriceResultMatchesRequest(value: unknown, request: IhgPriceRequest): value is IhgPriceResult {
    if (!validIhgPriceRequest(request) || !object(value) || !exact(value, ['kind', 'status', 'phase', 'proof', 'query', 'observedAt', 'resolvedDestination', 'hotels', 'candidateHotels', 'scannedHotels', 'scanLimit', 'paymentCoverage', 'accountStage', 'rewardSummary']) || value.kind !== 'hotel-ihg-prices-v1' || !ihgPriceStatuses.includes(value.status) || !ihgPricePhases.includes(value.phase) || !validProof(value.proof) || JSON.stringify(value.proof) !== JSON.stringify(request.expected) || JSON.stringify(value.query) !== JSON.stringify(request.query) || !Number.isSafeInteger(value.observedAt) || value.observedAt <= 0 || value.scanLimit !== 1 || !(value.candidateHotels === null || Number.isSafeInteger(value.candidateHotels) && value.candidateHotels >= 0 && value.candidateHotels <= 5000) || !Number.isSafeInteger(value.scannedHotels) || value.scannedHotels < 0 || value.scannedHotels > 1 || !(value.accountStage === null || hotelAccountStages.includes(value.accountStage)) || !Array.isArray(value.hotels) || value.hotels.length > 1 || !value.hotels.every((hotel: unknown) => validIhgPricedHotel(hotel, request)))
        return false;
    // At most one validated hotel; absent for failures.
    const hotel: IhgPricedHotel | undefined = value.hotels.length === 1 ? value.hotels[0] as IhgPricedHotel : undefined;
    if (!validCoverage(value.paymentCoverage, request, value.status, hotel) || !(value.rewardSummary === null || validIhgRewardSummary(value.rewardSummary)) || bytes(value) > ihgPriceResponseLimit)
        return false;
    const success = value.status === 'complete' || value.status === 'partial';
    if (success)
        return hotel !== undefined && value.phase === 'completed' && text(value.resolvedDestination, 160) && value.hotels.length === value.scannedHotels && value.accountStage === null && (value.candidateHotels === null || value.candidateHotels >= value.scannedHotels) && JSON.stringify(value.rewardSummary) === JSON.stringify(hotel.rewards.summary);
    // v23: an account check may also explain a timeout (its last pending stage) or a
    // terminal access-denied/challenge/network-error/site-changed (its current stage).
    if (value.accountStage !== null && (!['signed-out', 'identity-mismatch', 'timeout', 'access-denied', 'challenge', 'network-error', 'site-changed'].includes(value.status) || !['initial-account', 'final-account'].includes(value.phase)))
        return false;
    // A failure explains missing reward data only for an unavailable reward request.
    if (value.rewardSummary !== null && (value.status !== 'pricing-unavailable' || value.accountStage !== null || !ihgRewardsRequested(request.query) || !['absent', 'uncorrelated', 'budget', 'error'].includes(value.rewardSummary.status)))
        return false;
    return value.hotels.length === 0 && value.resolvedDestination === null && value.scannedHotels === 0;
}
export function emptyIhgPriceResult(request: IhgPriceRequest, status: IhgPriceStatus = 'migration-pending', phase: IhgPricePhase = 'initialization'): IhgPriceResult {
    const requested = (payment: IhgPricePayment): IhgPricePaymentStatus => request.query.payments.includes(payment) ? 'unverified' : 'not-requested';
    return { kind: 'hotel-ihg-prices-v1', status, phase, proof: request.expected, query: request.query, observedAt: Date.now(), resolvedDestination: null, hotels: [], candidateHotels: null, scannedHotels: 0, scanLimit: 1, paymentCoverage: { cash: { status: requested('cash'), detail: null }, points: { status: requested('points'), detail: null }, cash_points: { status: requested('cash_points'), detail: null } }, accountStage: null, rewardSummary: null };
}
// The fallback reward part when a page's reward data fails validation: cash is
// kept, rewards become a summary-only error (or not-requested).
export function fallbackIhgPriceRewards(request: IhgPriceRequest): IhgPriceRewards {
    return { summary: { status: ihgRewardsRequested(request.query) ? 'error' : 'not-requested', rewardPlans: 'none', rewardOffers: 'none', correlated: 'none', pointsOnly: 'none', pointsCash: 'none', options: 'none', reasons: [], mixedDropped: false }, offers: [], fees: [] };
}
// Credential-free IHG developer diagnostics over one request shape. The expected
// proof is the existing binding; it only scopes the context and identity match.
// - `ownership` (default, target omitted): read-only classification of the
//   durable ownership record, as saved-credential recovery would see it.
// - `recovery-preflight`: recovery's own opening path (owned tab beside any stale
//   anchor, the initial account inspection with the selected identity verified,
//   and the stale-anchor continuity check), then cleanup. It never reads
//   Keychain, never opens or clicks login and writes no marker.
export const ihgOwnershipTargets = ['ownership', 'recovery-preflight'] as const;
export type IhgOwnershipTarget = typeof ihgOwnershipTargets[number];
export interface IhgOwnershipRequest {
    source: 'ihg';
    profile: string;
    action: 'inspect-ownership';
    expected: AccountProof;
    target?: IhgOwnershipTarget;
}
// Fixed classifications. Nothing else (no tab ID, URL, salt, digest, nonce or
// generation) ever leaves the extension.
export const ihgOwnershipClasses = [
    'none', 'context-mismatch', 'record-invalid', 'generation-invalid', 'storage-unavailable',
    'current-v1', 'current-v2-root-live', 'current-v2-root-absent',
    'overflow-current', 'overflow-stale',
    'stale-v2-live', 'stale-v2-absent', 'stale-v1-live', 'stale-v1-absent',
    'probe-error', 'changed-during-read',
] as const;
export type IhgOwnershipClass = typeof ihgOwnershipClasses[number];
// Preflight outcomes. `authenticated` means the selected account was verified;
// no proof or digest is ever returned.
export const ihgPreflightOutcomes = ['authenticated', 'signed-out', 'identity-mismatch', 'challenge', 'access-denied', 'site-changed', 'permission-required', 'browser-required', 'cancelled', 'timeout', 'network-error', 'cleanup-failed'] as const;
export type IhgPreflightOutcome = typeof ihgPreflightOutcomes[number];
export type IhgOwnershipResult = {
    status: 'ownership';
    ownership: IhgOwnershipClass;
} | {
    status: 'preflight';
    outcome: IhgPreflightOutcome;
    stage?: HotelAccountStage;
} | {
    status: HotelBrowserFailure;
};
export function validIhgOwnershipRequest(value: unknown): value is IhgOwnershipRequest {
    const target = !!value && typeof value === 'object' && Object.hasOwn(value, 'target');
    return exactKeys(value, ['source', 'profile', 'action', 'expected', ...(target ? ['target'] : [])]) && value.source === 'ihg' && value.action === 'inspect-ownership' &&
        typeof value.profile === 'string' && /^[a-z0-9_-]{1,32}$/.test(value.profile) && validProof(value.expected) && (!target || ihgOwnershipTargets.includes(value.target as IhgOwnershipTarget));
}
// Bound to the request's target: an ownership class only for `ownership`, a
// preflight outcome only for `recovery-preflight`. Ordinary account results (and
// any other shape) are refused, as ordinary account validators refuse these.
export function validIhgOwnershipResult(value: unknown, request: IhgOwnershipRequest): value is IhgOwnershipResult {
    if (!validIhgOwnershipRequest(request) || !value || typeof value !== 'object' || Array.isArray(value))
        return false;
    const v = value as Record<string, unknown>, preflight = request.target === 'recovery-preflight';
    if (v.status === 'ownership')
        return !preflight && exactKeys(v, ['status', 'ownership']) && ihgOwnershipClasses.includes(v.ownership as IhgOwnershipClass);
    if (v.status === 'preflight') {
        const stage = Object.hasOwn(v, 'stage');
        return preflight && exactKeys(v, ['status', 'outcome', ...(stage ? ['stage'] : [])]) && ihgPreflightOutcomes.includes(v.outcome as IhgPreflightOutcome) && (!stage || hotelAccountStages.includes(v.stage as HotelAccountStage));
    }
    return exactKeys(v, ['status']) && hotelFailures.includes(v.status as HotelBrowserFailure);
}
