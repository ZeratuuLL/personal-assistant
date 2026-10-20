import { type AccountProof } from '../../../../browser-extension/src/account-protocol.js';
import { hotelAccountStages, type HotelAccountStage } from '../../../../browser-extension/src/hotel/protocol.js';
import { detailedPricedHotels, distanceScanPolicies, validDistanceScanFacts, type AttemptCoverage, type CatalogCoverage } from '../../distance-core.js';
/** One accepted IHG offers response is bounded at 4 MiB by fetch.read. Projection
 * repeats bounded room/plan labels beside their native rows, so allow twice the
 * source body instead of applying smaller lossy cash/reward sub-budgets. */
export const ihgOffersBodyLimit = 4 * 1024 * 1024;
export const ihgPriceHotelLimit = ihgOffersBodyLimit * 2;
export const ihgPriceCashLimit = ihgPriceHotelLimit;
export const ihgPriceRewardLimit = ihgPriceHotelLimit;
export const ihgDefinitionListLimit = 512;
export const ihgOfferListLimit = 4096;
export const ihgMixedOptionLimit = 512;
export const ihgCatalogHotelLimit = 120;
/** The raw aggregate never crosses the connector wire. Every one of the 120
 * catalog hotels may retain one maximally sized projected offers result. */
export const ihgPriceResponseLimit = ihgCatalogHotelLimit * (ihgPriceHotelLimit + 32) + 16 * 1024;
export const ihgMaxDistanceKm:number = distanceScanPolicies.ihg.maxDistanceKm;
export const ihgCatalogExtents = distanceScanPolicies.ihg.extents;
export type IhgCatalogExtent = typeof ihgCatalogExtents[number];
// The offers page reports one of these value-free phases. The `offers-projection-*` entries name the
// first structural gate that rejected the selected hotel's response, never any response value.
export const ihgOffersPagePhases = ['offers-input-query', 'offers-input-document', 'offers-input-property', 'offers-correlation', 'offers-config', 'offers-fetch', 'offers-response-document', 'offers-response-href', 'offers-response-4xx', 'offers-response-5xx', 'offers-response-status', 'offers-response-length', 'offers-response-body', 'offers-response-size-lt4m', 'offers-response-size-ge4m', 'offers-response-html', 'offers-response-json', 'offers-shape', 'offers-projection', 'offers-projection-currency-absent', 'offers-projection-currency-unsupported', 'offers-projection-fee-definitions-type', 'offers-projection-fee-definitions-limit', 'offers-projection-products-absent', 'offers-projection-products-type', 'offers-projection-products-limit', 'offers-projection-rate-plans-absent', 'offers-projection-rate-plans-type', 'offers-projection-rate-plans-limit', 'offers-projection-offers-absent', 'offers-projection-offers-type', 'offers-projection-offers-limit', 'offers-projection-result-limit', 'offers-definitions', 'offers-room', 'offers-occupancy', 'offers-policy', 'offers-money', 'offers-charges'] as const;
export const ihgPricePhases = ['initialization', 'initial-account', 'destination-clarify', 'destination-injection', 'destination-injection-repin', 'destination-injection-repin-origin', 'destination-injection-repin-document', 'destination-injection-retry', 'destination-injection-rejected', 'destination-injection-replaced', 'destination-injection-moved', 'catalog-input-query', 'catalog-input-document', 'catalog-input-config', 'catalog-config-timeout-absent', 'catalog-config-timeout-page', 'catalog-config-timeout-endpoint', 'catalog-config-timeout-key', 'catalog-config-lexical', 'catalog-config-invalid-page', 'catalog-config-invalid-endpoint', 'catalog-config-invalid-key', 'catalog-config-threw', 'catalog-config-accessor', 'catalog-config-document', 'catalog-destination-request', 'catalog-destination-response-document', 'catalog-destination-response-4xx', 'catalog-destination-response-5xx', 'catalog-destination-response-status', 'catalog-destination-response-body', 'catalog-destination-shape', 'catalog-destination-match', 'input-query', 'input-document', 'input-config', 'destination-request', 'destination-response-document', 'destination-response-4xx', 'destination-response-5xx', 'destination-response-status', 'destination-response-length', 'destination-response-body', 'destination-response-json', 'destination-shape', 'destination-selection', 'redirect-config', 'redirect-request', 'redirect-response-document', 'redirect-response-4xx', 'redirect-response-5xx', 'redirect-response-status', 'redirect-response-length', 'redirect-response-body', 'redirect-response-json', 'redirect-shape', 'redirect-proof', 'redirect', 'results-navigation', 'property-projection', 'property-projection-input-contract', 'property-projection-input-document', 'property-projection-input-query', 'property-projection-dom-limit', 'property-projection-anchor-limit', 'property-projection-card-limit', 'property-projection-property-conflict', 'property-projection-document-changed', 'property-projection-exception', 'property-projection-no-correlated-anchor', 'property-projection-no-projectable-property', 'property-projection-filter-miss', 'offers', 'offers-rotation', 'offers-execution', 'offers-validation', 'offers-validation-hotel', 'offers-validation-envelope', 'offers-validation-property', 'offers-validation-property-shape', 'offers-validation-property-code', 'offers-validation-property-name', 'offers-validation-property-address', 'offers-validation-property-brand', 'offers-validation-property-availability', 'offers-validation-property-distance', 'offers-validation-property-rating', 'offers-validation-property-link', 'offers-validation-room-link', 'offers-validation-quotes', 'offers-validation-rewards', 'offers-validation-quote', 'offers-validation-identity', ...ihgOffersPagePhases, 'final-account', 'completed', 'cleanup', 'entry', 'form', 'destination-proof', 'results', 'results-config', 'results-request', 'results-response', 'results-response-document', 'results-response-href', 'results-response-4xx', 'results-response-5xx', 'results-response-status', 'results-response-body', 'results-shape', 'property'] as const;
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
/** The current harness's profile-based request has no account expectation. */
export type IhgProfilePriceRequest = Omit<IhgPriceRequest, 'expected'>;
/** The current harness's profile-based result has no account proof. */
export type IhgProfilePriceResult = Omit<IhgPriceResult, 'proof'>;
/** Legacy 0.3 envelope: the profile request plus the bound account expectation. */
export interface IhgPriceRequest {
    source: 'ihg';
    profile: string;
    action: 'search-prices-v2';
    expected: AccountProof;
    query: IhgPriceQuery;
    maxDistanceKm: number;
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
    sourceOfferIndex: number;
    roomCode: string;
    roomName: string;
    description: string;
    rateCode: string;
    rateName: string;
    rateType: string;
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
    sourceOptionIndex: number;
    depositId: string;
    currency: 'USD';
    totalCash: number;
    averageDailyCash: number;
    totalPointsPurchased: number;
    totalPointsRedeemed: number;
    consent: string;
}
// `invalid` marks a malformed whole mixed block. `invalidOptions` counts
// independently malformed source options that were omitted while valid siblings
// survived; pure-points evidence is independent of both.
export interface IhgRewardMixed {
    nonRefundable: string | null;
    options: IhgRewardMixedOption[];
    invalid: boolean;
    invalidOptions: number;
}
export interface IhgRewardOffer {
    sourceOfferIndex: number;
    roomCode: string;
    roomName: string;
    description: string;
    rateCode: string;
    rateName: string;
    rateType: string;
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
    maxDistanceKm: number;
    scanCoverage: IhgPriceScanCoverage | null;
    paymentCoverage: IhgPriceCoverage;
    accountStage: HotelAccountStage | null;
}
export interface IhgCatalogCoverage extends Omit<CatalogCoverage, 'extent'> {
    // Rows returned by the provider, not a total beyond its 120-row response cap.
    extent: IhgCatalogExtent;
}
export const ihgScanStopReasons = distanceScanPolicies.ihg.attemptStopReasons;
export type IhgScanStopReason = typeof ihgScanStopReasons[number];
export interface IhgPriceScanCoverage {
    catalog: IhgCatalogCoverage;
    attempts: Omit<AttemptCoverage, 'stopReason'> & { stopReason: IhgScanStopReason };
    maxDistanceKm: number;
}
const object = (value: unknown): value is Record<string, any> => value !== null && typeof value === 'object' && !Array.isArray(value);
const exact = (value: Record<string, any>, keys: string[]) => JSON.stringify(Object.keys(value).sort()) === JSON.stringify([...keys].sort());
const text = (value: unknown, max: number, empty = false): value is string => typeof value === 'string' && (empty || value.length > 0) && value.length <= max && !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value);
const closedText = (value: unknown, max: number, empty = false): value is string => text(value, max, empty) && !/[<>]|[\w.+-]+@[\w.-]+\.[a-z]{2,}|bearer\s|(?:api[_-]?key|access[_-]?token|refresh[_-]?token|secret|authorization|password|passcode|credential|username)\s*[:=]/i.test(value);
const date = (value: unknown): value is string => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value + 'T00:00:00Z')) && new Date(Date.parse(value + 'T00:00:00Z')).toISOString().slice(0, 10) === value;
const money = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1e9 && Number.isSafeInteger(Math.round(value * 100)) && Math.abs(value * 100 - Math.round(value * 100)) < 1e-6;
const finite = (value: unknown, max: number): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= max;
const nullableText = (value: unknown, max: number) => value === null || closedText(value, max, true);
const nullableFinite = (value: unknown, max: number) => value === null || finite(value, max);
export function validIhgPriceQuery(value: unknown): value is IhgPriceQuery {
    if (!object(value) || !exact(value, ['destination', 'checkIn', 'checkOut', 'adults', 'currency', 'payments']) || !closedText(value.destination, 160) || !date(value.checkIn) || !date(value.checkOut) || value.checkOut <= value.checkIn || !Number.isInteger(value.adults) || value.adults < 1 || value.adults > 3 || value.currency !== 'USD' || !Array.isArray(value.payments) || value.payments.length < 1 || value.payments.length > 3)
        return false;
    return value.payments.every(payment => ['cash', 'points', 'cash_points'].includes(payment)) && new Set(value.payments).size === value.payments.length;
}
export const ihgRewardsRequested = (query: IhgPriceQuery) => query.payments.includes('points') || query.payments.includes('cash_points');
export function validIhgProfilePriceRequest(value: unknown): value is IhgProfilePriceRequest {
    return object(value) && exact(value, ['source', 'profile', 'action', 'query', 'maxDistanceKm', 'name', 'brand']) && value.source === 'ihg' && value.action === 'search-prices-v2' && typeof value.profile === 'string' && /^[a-z0-9_-]{1,32}$/.test(value.profile) && validIhgPriceQuery(value.query) && typeof value.maxDistanceKm === 'number' && Number.isFinite(value.maxDistanceKm) && value.maxDistanceKm > 0 && value.maxDistanceKm <= ihgMaxDistanceKm && (value.name === null || closedText(value.name, 128)) && (value.brand === null || closedText(value.brand, 128));
}
function validRule(value: unknown): boolean {
    return object(value) && exact(value, ['name', 'description', 'frequency', 'unit', 'computation', 'values', 'currency', 'paidAtHotel']) && closedText(value.name, 160) && (value.description === null || closedText(value.description, 2048, true)) && (value.frequency === null || closedText(value.frequency, 80, true)) && (value.unit === null || closedText(value.unit, 80, true)) && (value.computation === null || closedText(value.computation, 80, true)) && Array.isArray(value.values) && value.values.length <= 20 && value.values.every((entry: unknown) => closedText(entry, 80, true)) && (value.currency === null || value.currency === 'USD') && (value.paidAtHotel === null || typeof value.paidAtHotel === 'boolean');
}
function validCharge(value: unknown): value is IhgPriceCharge {
    return object(value) && exact(value, ['name', 'kind', 'stayAmount', 'includedInBase', 'rules']) && closedText(value.name, 160) && ['FEE', 'TAX'].includes(value.kind) && money(value.stayAmount) && typeof value.includedInBase === 'boolean' && Array.isArray(value.rules) && value.rules.length <= 20 && value.rules.every(validRule);
}
function validQuote(value: unknown, request: IhgProfilePriceRequest): value is IhgPriceCashQuote {
    if (!object(value) || !exact(value, ['sourceOfferIndex', 'roomCode', 'roomName', 'description', 'rateCode', 'rateName', 'rateType', 'refundable', 'memberRate', 'cancellation', 'cancellationDeadline', 'averageNightlyBase', 'averageNightlyWithFees', 'averageNightlyWithTaxes', 'stayTotalWithTaxes', 'charges']) || !Number.isSafeInteger(value.sourceOfferIndex) || value.sourceOfferIndex < 0 || value.sourceOfferIndex >= ihgOfferListLimit || !closedText(value.roomCode, 32) || !closedText(value.roomName, 256) || !closedText(value.description, 4096, true) || !closedText(value.rateCode, 64) || !closedText(value.rateName, 256) || !closedText(value.rateType, 80) || typeof value.refundable !== 'boolean' || typeof value.memberRate !== 'boolean' || !nullableText(value.cancellation, 4096) || !nullableText(value.cancellationDeadline, 64) || ![value.averageNightlyBase, value.averageNightlyWithFees, value.averageNightlyWithTaxes, value.stayTotalWithTaxes].every(money) || !Array.isArray(value.charges) || value.charges.length > 40 || !value.charges.every(validCharge))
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
    const { sourceOptionIndex, depositId, currency, totalCash, averageDailyCash, totalPointsPurchased, totalPointsRedeemed, consent, ...points } = value;
    return exact(value, ['sourceOptionIndex', 'depositId', 'currency', 'totalPoints', 'averageDailyPoints', 'daily', 'totalCash', 'averageDailyCash', 'totalPointsPurchased', 'totalPointsRedeemed', 'consent']) && Number.isSafeInteger(sourceOptionIndex) && sourceOptionIndex >= 0 && sourceOptionIndex < ihgMixedOptionLimit && typeof depositId === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(depositId) && currency === 'USD' &&
        finite(totalCash, 1e9) && finite(averageDailyCash, 1e9) && count(totalPointsPurchased) && count(totalPointsRedeemed) && closedText(consent, 8192) && validRewardPoints(points, query);
}
function validRewardOffer(value: unknown, query: IhgPriceQuery, mixed: boolean): value is IhgRewardOffer {
    if (!object(value) || !exact(value, ['sourceOfferIndex', 'roomCode', 'roomName', 'description', 'rateCode', 'rateName', 'rateType', 'refundable', 'cancellation', 'cancellationDeadline', 'pointsOnly', 'pointsCash']) || !Number.isSafeInteger(value.sourceOfferIndex) || value.sourceOfferIndex < 0 || value.sourceOfferIndex >= ihgOfferListLimit || !closedText(value.roomCode, 32) || !closedText(value.roomName, 256) || !closedText(value.description, 4096, true) || !closedText(value.rateCode, 64) || !closedText(value.rateName, 256) || !closedText(value.rateType, 80) ||
        !(value.refundable === null || typeof value.refundable === 'boolean') || !nullableText(value.cancellation, 8192) || !nullableText(value.cancellationDeadline, 64) || !(value.pointsOnly === null || validRewardPoints(value.pointsOnly, query)))
        return false;
    const block = value.pointsCash;
    if (block === null)
        return true;
    if (!mixed || !object(block) || !exact(block, ['nonRefundable', 'options', 'invalid', 'invalidOptions']) || typeof block.invalid !== 'boolean' || !count(block.invalidOptions) || !(block.nonRefundable === null || closedText(block.nonRefundable, 8192)) || !Array.isArray(block.options) || block.options.length + block.invalidOptions > ihgMixedOptionLimit)
        return false;
    return block.invalid ? block.nonRefundable === null && block.options.length === 0 && block.invalidOptions === 0
        : block.options.every((option: unknown) => validRewardOption(option, query)) && new Set(block.options.map((option:IhgRewardMixedOption)=>option.sourceOptionIndex)).size === block.options.length;
}
// Shape, bounds and request consistency of the reward part. The byte bound is
// large enough to preserve every reward row from one accepted 4 MiB response.
export function validIhgPriceRewards(value: unknown, request: IhgProfilePriceRequest): value is IhgPriceRewards {
    if (!object(value) || !exact(value, ['summary', 'offers', 'fees']) || !validIhgRewardSummary(value.summary) || !Array.isArray(value.offers) || value.offers.length > ihgOfferListLimit || !Array.isArray(value.fees) || value.fees.length > ihgDefinitionListLimit || !value.fees.every(validRule))
        return false;
    const summary = value.summary, requested = ihgRewardsRequested(request.query), mixed = request.query.payments.includes('cash_points') && !summary.mixedDropped;
    if (!requested)
        return summary.status === 'not-requested' && value.offers.length === 0 && value.fees.length === 0 && !summary.mixedDropped && summary.reasons.length === 0 && [summary.rewardPlans, summary.rewardOffers, summary.correlated, summary.pointsOnly, summary.pointsCash, summary.options].every(bucket => bucket === 'none');
    if (summary.status === 'not-requested' || (summary.status === 'captured') !== (value.offers.length > 0) || summary.status !== 'captured' && value.fees.length > 0)
        return false;
    if (!value.offers.every((offer: unknown) => validRewardOffer(offer, request.query, mixed)) || new Set(value.offers.map((offer: IhgRewardOffer) => offer.sourceOfferIndex)).size !== value.offers.length)
        return false;
    return bytes(value) <= ihgPriceRewardLimit;
}
export function validIhgPricedHotel(value: unknown, request: IhgProfilePriceRequest): value is IhgPricedHotel {
    if (ihgPricedHotelValidationStage(value, request) !== 'valid')
        return false;
    return true;
}
export type IhgPricedHotelValidationStage = 'property-shape' | 'property-code' | 'property-name' | 'property-address' | 'property-brand' | 'property-availability' | 'property-distance' | 'property-rating' | 'property-link' | 'room-link' | 'quotes' | 'quote' | 'rewards' | 'identity' | 'valid';
export function ihgPricedHotelValidationStage(value: unknown, request: IhgProfilePriceRequest): IhgPricedHotelValidationStage {
    if (!object(value))
        return 'property-shape';
    if (typeof value.code !== 'string' || !/^[A-Z0-9]{5}$/.test(value.code))
        return 'property-code';
    if (!closedText(value.name, 256))
        return 'property-name';
    if (!closedText(value.address, 1024, true))
        return 'property-address';
    if (!closedText(value.brand, 128, true))
        return 'property-brand';
    if (!closedText(value.availability, 80, true))
        return 'property-availability';
    if (!nullableFinite(value.distanceKm, 50000))
        return 'property-distance';
    if (!nullableFinite(value.rating, 10))
        return 'property-rating';
    if (!text(value.roomLink, 4096))
        return 'property-link';
    // Cash quotes appear only when cash was requested; a hotel needs a cash quote or
    // captured reward offers. The complete projected hotel has one explicit byte bound.
    if (!Array.isArray(value.quotes) || value.quotes.length > ihgOfferListLimit || !request.query.payments.includes('cash') && value.quotes.length > 0)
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
        if (bytes(cash) > ihgPriceCashLimit || bytes(value) > ihgPriceHotelLimit)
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
    const identities = value.quotes.map((quote: IhgPriceCashQuote) => quote.sourceOfferIndex);
    return new Set(identities).size === identities.length ? 'valid' : 'identity';
}
// The raw provider result never marks points or Points & Cash available. Cash is available
// exactly when cash quotes were returned. `complete` is a cash-only request with
// cash; `partial` has cash or captured reward data for another requested payment.
function validCoverage(value: unknown, request: IhgProfilePriceRequest, status: IhgPriceStatus, hotels: IhgPricedHotel[]): value is IhgPriceCoverage {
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
    if (hotels.length > 0) {
        const cash = request.query.payments.includes('cash'), cashOk = cash && hotels.some(hotel => hotel.quotes.length > 0), rewardOk = ihgRewardsRequested(request.query) && hotels.some(hotel => hotel.rewards.summary.status === 'captured'), cashOnly = request.query.payments.length === 1 && cash;
        if (cash && value.cash.status !== (cashOk ? 'available' : 'unverified'))
            return false;
        if (status === 'complete' || status === 'partial')
            return status === 'complete' ? cashOnly && cashOk : cashOk || rewardOk;
        return cashOk || rewardOk;
    }
    return Object.values(value).every(row => row.status === 'not-requested' || row.status === 'unverified' || row.status === 'error');
}
export function validIhgCatalogCoverage(value: unknown, request: IhgProfilePriceRequest): value is IhgCatalogCoverage {
    if (!object(value) || !exact(value, ['hotels', 'matching', 'withinDistance', 'distanceUnknown', 'extent', 'stopReason']) || ![value.hotels, value.matching, value.withinDistance, value.distanceUnknown].every(count) || !ihgCatalogExtents.includes(value.extent) || value.stopReason !== 'completed')
        return false;
    return value.hotels <= ihgCatalogHotelLimit && value.matching <= value.hotels && value.distanceUnknown <= value.matching && value.withinDistance <= value.matching - value.distanceUnknown && request.maxDistanceKm > 0;
}
export function validIhgPriceScanCoverage(value: unknown, request: IhgProfilePriceRequest, hotels: IhgPricedHotel[]): value is IhgPriceScanCoverage {
    if (!object(value) || !exact(value, ['catalog', 'attempts', 'maxDistanceKm']) || !validIhgCatalogCoverage(value.catalog, request) || !object(value.attempts) || !exact(value.attempts, ['attempted', 'noVerifiedPrice', 'failed', 'stopReason']) || !(ihgScanStopReasons as readonly unknown[]).includes(value.attempts.stopReason) || value.maxDistanceKm !== request.maxDistanceKm)
        return false;
    const scan = value as unknown as IhgPriceScanCoverage;
    return validDistanceScanFacts(scan, distanceScanPolicies.ihg) && detailedPricedHotels(scan) === hotels.length;
}
/** The shared result validation for the current profile envelope (and, through the legacy
 * wrapper above, the 0.3 one). */
export function ihgProfilePriceResultMatchesRequest(value: unknown, request: IhgProfilePriceRequest): value is IhgProfilePriceResult {
    if (!validIhgProfilePriceRequest(request) || !object(value) || !exact(value, ['kind', 'status', 'phase', 'query', 'observedAt', 'resolvedDestination', 'hotels', 'maxDistanceKm', 'scanCoverage', 'paymentCoverage', 'accountStage']) || value.kind !== 'hotel-ihg-prices-v1' || !ihgPriceStatuses.includes(value.status) || !ihgPricePhases.includes(value.phase) || JSON.stringify(value.query) !== JSON.stringify(request.query) || !Number.isSafeInteger(value.observedAt) || value.observedAt <= 0 || value.maxDistanceKm !== request.maxDistanceKm || !(value.accountStage === null || hotelAccountStages.includes(value.accountStage)) || !Array.isArray(value.hotels) || value.hotels.length > ihgCatalogHotelLimit || !value.hotels.every((hotel: unknown) => validIhgPricedHotel(hotel, request)))
        return false;
    const hotels = value.hotels as IhgPricedHotel[];
    const codes = new Set<string>();
    for (const hotel of hotels) {
        if (codes.has(hotel.code) || typeof hotel.distanceKm !== 'number' || !Number.isFinite(hotel.distanceKm) || hotel.distanceKm < 0 || hotel.distanceKm > request.maxDistanceKm)
            return false;
        codes.add(hotel.code);
    }
    if (!validCoverage(value.paymentCoverage, request, value.status, hotels) || !(value.scanCoverage === null || validIhgPriceScanCoverage(value.scanCoverage, request, hotels)) || bytes(value) > ihgPriceResponseLimit)
        return false;
    if (value.scanCoverage && value.scanCoverage.attempts.attempted < value.scanCoverage.catalog.withinDistance && (value.status === 'complete' || request.query.payments.some(payment => value.paymentCoverage[payment].detail === null)))
        return false;
    const success = value.status === 'complete' || value.status === 'partial';
    if (success) {
        if (value.phase !== 'completed' || !closedText(value.resolvedDestination, 160) || value.scanCoverage === null || value.accountStage !== null)
            return false;
        if (value.status === 'complete')
            return value.scanCoverage.attempts.attempted === value.scanCoverage.catalog.withinDistance && (hotels.length > 0 || value.scanCoverage.catalog.withinDistance === 0);
        return value.scanCoverage.catalog.withinDistance > 0;
    }
    // v23: an account check may also explain a timeout (its last pending stage) or a
    // terminal access-denied/challenge/network-error/site-changed (its current stage).
    if (value.accountStage !== null && (!['signed-out', 'identity-mismatch', 'timeout', 'access-denied', 'challenge', 'network-error', 'site-changed'].includes(value.status) || !['initial-account', 'final-account'].includes(value.phase)))
        return false;
    if (value.scanCoverage !== null) {
        if (value.accountStage !== null || !closedText(value.resolvedDestination, 160))
            return false;
        if (value.status === 'pricing-unavailable')
            return hotels.length === 0 && detailedPricedHotels(value.scanCoverage) === 0;
        return ['access-denied', 'rate-limited', 'cancelled', 'timeout', 'network-error', 'site-changed', 'query-unverified'].includes(value.status) && value.phase !== 'completed';
    }
    if (hotels.length > 0)
        return false;
    return value.resolvedDestination === null;
}
export function emptyIhgProfilePriceResult(request: IhgProfilePriceRequest, status: IhgPriceStatus = 'migration-pending', phase: IhgPricePhase = 'initialization'): IhgProfilePriceResult {
    const requested = (payment: IhgPricePayment): IhgPricePaymentStatus => request.query.payments.includes(payment) ? 'unverified' : 'not-requested';
    return { kind: 'hotel-ihg-prices-v1', status, phase, query: request.query, observedAt: Date.now(), resolvedDestination: null, hotels: [], maxDistanceKm: request.maxDistanceKm, scanCoverage: null, paymentCoverage: { cash: { status: requested('cash'), detail: null }, points: { status: requested('points'), detail: null }, cash_points: { status: requested('cash_points'), detail: null } }, accountStage: null };
}
// The fallback reward part when a page's reward data fails validation: cash is
// kept, rewards become a summary-only error (or not-requested).
export function fallbackIhgPriceRewards(request: IhgProfilePriceRequest): IhgPriceRewards {
    return { summary: { status: ihgRewardsRequested(request.query) ? 'error' : 'not-requested', rewardPlans: 'none', rewardOffers: 'none', correlated: 'none', pointsOnly: 'none', pointsCash: 'none', options: 'none', reasons: [], mixedDropped: false }, offers: [], fees: [] };
}
