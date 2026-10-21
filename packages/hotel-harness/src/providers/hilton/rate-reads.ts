import type {Handle} from '../../../../browser-extension/src/hotel/connector/contract.js';
import {ConnectorError} from '../../../../browser-extension/src/hotel/connector/transport/wire.js';
import {HotelError} from '../../errors.js';
import {at, factOf, identityOf, rebuildTree, rootKind, truncated, type ConnectorOperation, type Observation} from '../connector-observation.js';
import {releaseResult} from './connector-pricing.js';
import {hiltonReadDocuments} from './requests.js';

/** The layered selected-rate reads (plan step 4.3), lifted from `hiltonConnectorPrices`: one room
 * type's rates (`hilton.rooms`), one rate's payment totals (`hilton.payment`), and the payment
 * response's checks (`normalize`) and award preparation (`prepare`). They run on a rooms-route
 * document whose pricing configuration is published; the connector binds guest id, cache id and
 * request metadata. */
export interface HiltonStay {code: string; checkIn: string; checkOut: string; adults: number; currency: string}
type Document = Handle & {kind: 'document'};
type Tree = Record<string, any>;
/** A selected rate's preparation fields, kept on the saved rate beside its codes. `pamIncrementIndex`
 * and `expectedPoints` are never stored: `prepare` derives them from this invocation's payment response. */
export interface HiltonSelection {
    payment: 'cash' | 'points'; roomTypeCode: string; ratePlanCode: string;
    rateAmount: number | null; candidateRefundable: boolean | null; redemptionType: string | null; awardPoints: number | null;
    retailCodes: string[]; retailOverflow: boolean;
}
type Prepared = HiltonSelection & {pamIncrementIndex: number | null; expectedPoints: number | null};
/** A payment read that passed every identity, amount, currency and occupancy check. */
export interface HiltonQuote {strategy: 'cash' | 'points' | 'cash_points'; totalMinor: number; exponent: number; currency: string; points: number; taxes: number | null; serviceCharges: number | null; cancellation: string[]; refundable: boolean | null}

const obj = (v: unknown): Tree | null => v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Tree : null;
const int = (v: unknown, min = 0): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= min;
const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;
export const hiltonCode = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9_-]{1,32}$/.test(v) && !/[0-9]{8,}/.test(v);
export const publicText = (v: unknown, max = 512): string | null => {
    if (typeof v !== 'string') return null;
    const s = v.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
    return !s || s.length > max || /[\u0000-\u001f\u007f]/.test(s) || /[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}/.test(s) || /\b\d{8,}\b/.test(s) ? null : s;
};
export const refundable = (g: unknown): boolean | null => {
    const v = obj(g);
    if (!v) return null;
    if (v.nonRefundable === true || v.isAfterCxlDeadline === true) return false;
    return v.nonRefundable === false && v.isAfterCxlDeadline !== true ? true : null;
};
const exponentOf = (currency: string): number => new Intl.NumberFormat('en', {style: 'currency', currency}).resolvedOptions().maximumFractionDigits!;
const fail = (code: 'ACCESS_DENIED' | 'SIGNED_OUT' | 'SITE_CHANGED' | 'NETWORK_ERROR', step: string): never => { throw new HotelError(code, step); };

/** The page's own refusal or challenge headings, read once a pricing read failed. */
async function refused(op: ConnectorOperation, document: Document, salt: string): Promise<void> {
    let read: Observation;
    try { read = await op.call('sdk.read', {document, operation: 'hilton.native-metadata', salt}); } catch { return; }
    const value = (id: string) => read.facts.find(f => f.id === id)?.value;
    await releaseResult(op, read.result);
    if (value('page.refusal') === 'true') fail('ACCESS_DENIED', 'hilton-rates-refusal');
    if (value('page.challenge') === 'true') throw new HotelError('VERIFICATION_REQUIRED');
}
/** One pricing read and its envelope checks (`interpret` of the 1.0 engine); returns `data.hotel`. */
async function read(op: ConnectorOperation, document: Document, salt: string, stay: HiltonStay, kind: 'rooms' | 'payment', input: Tree): Promise<Tree> {
    let observation: Observation;
    try { observation = await op.call('fetch.read', {document, endpoint: `hilton.${kind}`, query: hiltonReadDocuments[`hilton.${kind}`], input, salt, maxBodyBytes: 262144} as never); }
    catch (error) {
        if (error instanceof ConnectorError && ['cancelled', 'timeout'].includes(error.code)) throw error;
        await refused(op, document, salt);
        if (error instanceof ConnectorError && ['access-denied', 'rate-limited'].includes(error.code)) fail('ACCESS_DENIED', `hilton-${kind}-${error.code}`);
        const code = error instanceof ConnectorError ? error.code : 'internal-error';
        return fail(code === 'network-error' ? 'NETWORK_ERROR' : 'SITE_CHANGED', `hilton-${kind}-${code}`);
    }
    try {
        const status = factOf(observation, 'http.status');
        if (status === 401 || factOf(observation, 'graphql.error-status') === 401) fail('SIGNED_OUT', `hilton-${kind}-session`);
        if ([403, 429].includes(status as number) || [403, 429].includes(factOf(observation, 'graphql.error-status') as number)) fail('ACCESS_DENIED', `hilton-${kind}-http`);
        if (status !== 200) fail('NETWORK_ERROR', `hilton-${kind}-http`);
        const meta = identityOf(observation, 'hilton.metadata');
        if (factOf(observation, 'metadata.before-after-equal') === 'different' || factOf(observation, 'metadata.user-token') === 'false' || factOf(observation, 'metadata.non-corporate') === 'false' || meta?.shape === 'conflict' || meta?.shape === 'invalid') fail('SITE_CHANGED', `hilton-${kind}-account-changed`);
        if (truncated(observation) || factOf(observation, 'response.complete') === 'false' || factOf(observation, 'response.json') !== 'true' || rootKind(observation) !== 'object' || factOf(observation, 'graphql.errors') === 'true') fail('SITE_CHANGED', `hilton-${kind}-response`);
        const hotel = obj(at(rebuildTree(observation), ['data', 'hotel']));
        if (!hotel || hotel.ctyhocn !== stay.code) fail('SITE_CHANGED', `hilton-${kind}-property-echo`);
        return hotel!;
    } finally { await releaseResult(op, observation.result); }
}
const shop = (stay: HiltonStay, award: boolean) => ({arrivalDate: stay.checkIn, departureDate: stay.checkOut, ctyhocn: stay.code, language: 'en', numAdults: stay.adults, numChildren: 0, numRooms: 1, displayCurrency: stay.currency, specialRates: {hhonors: award}, knownGuest: true, modifyingReservation: false, childAges: null, adjoiningRoomStay: false});

/** One room type's rates: cash rates (`award` false) or its reward rate (`award` true), as read. */
export async function hiltonRoomRates(op: ConnectorOperation, document: Document, salt: string, stay: HiltonStay, roomTypeCode: string, award: boolean): Promise<Tree | undefined> {
    const hotel = await read(op, document, salt, stay, 'rooms', {...shop(stay, award), selectedRoomTypeCode: roomTypeCode, ratePlanDescEnhance: true});
    const avail = obj(hotel.shopAvail);
    if (!avail || avail.currencyCode !== undefined && avail.currencyCode !== null && avail.currencyCode !== stay.currency || !Array.isArray(avail.roomTypes)) return fail('SITE_CHANGED', 'hilton-rooms-shape');
    if (!avail.roomTypes.length) return undefined;
    const room = obj(avail.roomTypes[0]);
    if (avail.roomTypes.length !== 1 || room?.roomTypeCode !== roomTypeCode || !Array.isArray(award ? room.redemptionRoomRates : room.roomOnlyRates)) return fail('SITE_CHANGED', 'hilton-rooms-shape');
    return room!;
}
/** The rate plans of every retail cash rate of a read room (award preparation needs them for Points & Money). */
export function retailProvenance(room: Tree | undefined, roomTypeCode: string): {retailCodes: string[]; retailOverflow: boolean} {
    const codes = new Set<string>();
    for (const value of room?.roomOnlyRates ?? []) for (const r of [obj(value), obj(obj(value)?.hhonorsDiscountRate)]) {
        const plan = obj(r?.ratePlan);
        if (!r || !plan || !hiltonCode(r.ratePlanCode) || plan.ratePlanCode !== r.ratePlanCode || r.roomTypeCode !== roomTypeCode || plan.confidentialRates !== false || ![null, undefined, ''].includes(plan.specialRateType)) continue;
        if (!codes.has(r.ratePlanCode) && codes.size === 128) return {retailCodes: [], retailOverflow: true};
        codes.add(r.ratePlanCode);
    }
    return {retailCodes: [...codes].sort(), retailOverflow: false};
}
/** One selected rate's payment-totals read. */
export const hiltonPayment = (op: ConnectorOperation, document: Document, salt: string, stay: HiltonStay, selection: HiltonSelection & Partial<Prepared>, award: boolean): Promise<Tree> =>
    read(op, document, salt, stay, 'payment', {arrivalDate: stay.checkIn, departureDate: stay.checkOut, ctyhocn: stay.code, language: 'en', specialRates: {hhonors: award},
        selectedRoomRateCodes: [{numAdults: stay.adults, numChildren: 0, ratePlanCode: selection.ratePlanCode, roomTypeCode: selection.roomTypeCode, adjoiningRoom: false, addOns: null, pamIncrementIndex: selection.pamIncrementIndex ?? null, childAges: null}],
        numAdults: stay.adults, numRooms: 1, isAddOnsQtySelectorEnabled: false, displayInCurrencyCode: stay.currency});

/** The payment response's totals checks shared by `normalize` and `prepare`: a reason, or none. */
function totalsProblem(hotel: Tree, stay: HiltonStay): string | undefined {
    const options = obj(hotel.shopPaymentOptions), totals = obj(options?.totals), rows = totals?.roomRates;
    if (!options || !totals || !Array.isArray(rows)) return 'totals-shape';
    if (rows.length !== 1) return 'room-count';
    if (totals.currencyCode !== stay.currency) return 'currency';
    if (!int(totals.totalAmountAfterTaxInMinorUnits) || !num(totals.totalAmountAfterTax)) return 'cash-total';
    if (Math.abs(totals.totalAmountAfterTax * 10 ** exponentOf(stay.currency) - totals.totalAmountAfterTaxInMinorUnits) > 1.000001) return 'cash-reconciliation';
    if (!int(totals.totalCostPoints)) return 'points-total';
    if (!num(totals.totalAddOnsAmount) || totals.totalAddOnsAmount !== 0) return 'add-ons';
    return undefined;
}
/** `normalize` on the selection path: identity, amount, currency and occupancy checks; the retail-only
 * and requested-refundability predicates are dropped and the actual cancellation terms are reported. */
export function hiltonQuote(hotel: Tree, selection: HiltonSelection & Partial<Prepared>, strategy: HiltonQuote['strategy'], stay: HiltonStay): HiltonQuote | {rejected: string} {
    const problem = totalsProblem(hotel, stay);
    if (problem) return {rejected: problem};
    const options = obj(hotel.shopPaymentOptions)!, totals = obj(options.totals)!, r = obj(totals.roomRates[0]);
    if (!r || r.roomTypeCode !== selection.roomTypeCode || r.ratePlanCode !== selection.ratePlanCode || obj(r.roomType)?.roomTypeCode !== selection.roomTypeCode || obj(r.ratePlan)?.ratePlanCode !== selection.ratePlanCode) return {rejected: 'room-selection'};
    if (!int(obj(r.roomType)?.roomOccupancy, stay.adults)) return {rejected: 'occupancy'};
    if (r.ratePlan.confidentialRates !== false && !(strategy === 'points' && totals.totalAmountAfterTaxInMinorUnits === 0)) return {rejected: 'confidential-cash'};
    if (strategy === 'cash' && totals.totalCostPoints !== 0) return {rejected: 'payment-amounts'};
    if (strategy === 'points' && totals.totalCostPoints <= 0 || strategy === 'cash_points' && (totals.totalCostPoints <= 0 || totals.totalAmountAfterTaxInMinorUnits <= 0)) return {rejected: 'payment-amounts'};
    if (strategy !== 'cash' && (!selection.redemptionType || publicText(r.ratePlan.redemptionType, 96) !== selection.redemptionType || !int(r.totalCostPoints, 1) || selection.expectedPoints != null && r.totalCostPoints !== selection.expectedPoints || r.totalCostPoints !== totals.totalCostPoints)) return {rejected: 'points-total'};
    const cancellation = [...new Set([options.bookGuarantee?.cxlPolicyDesc, options.bookGuarantee?.guarPolicyDesc, r.guarantee?.cxlPolicyDesc, r.guarantee?.guarPolicyDesc].map(v => publicText(v)).filter((v): v is string => !!v))];
    return {strategy, totalMinor: totals.totalAmountAfterTaxInMinorUnits, exponent: exponentOf(stay.currency), currency: stay.currency, points: totals.totalCostPoints, taxes: num(totals.totalTaxes) ? totals.totalTaxes : null, serviceCharges: num(totals.totalServiceCharges) ? totals.totalServiceCharges : null, cancellation, refundable: refundable(options.bookGuarantee)};
}
/** `prepare`: the award selection a points or Points & Money payment read needs, from this invocation's
 * payment response (native modules orient the redemption row and its linked cash counterpart; the
 * increments belong to the nested row). Undefined when the response offers none. */
export function hiltonPrepare(hotel: Tree, selection: HiltonSelection, strategy: 'points' | 'cash_points', stay: HiltonStay): Prepared | undefined {
    if (totalsProblem(hotel, stay)) return undefined;
    const row = obj(obj(obj(hotel.shopPaymentOptions)!.totals)!.roomRates[0]), counterpart = obj(row?.pamEligibleRoomRate), plan = obj(row?.ratePlan);
    const noRedemption = (v: unknown) => v === undefined || v === null || v === '';
    if (!row || !plan || !hiltonCode(row.roomTypeCode) || !hiltonCode(row.ratePlanCode) || obj(row.roomType)?.roomTypeCode !== row.roomTypeCode || plan.ratePlanCode !== row.ratePlanCode || row.roomTypeCode !== selection.roomTypeCode || !int(obj(row.roomType)?.roomOccupancy, stay.adults)) return undefined;
    // A row that is not linked to the selection (the 1.0 engine also matched known retail cash rows
    // here) has no redemption counterpart, so it never yields an award selection.
    const linked = row.ratePlanCode === selection.ratePlanCode || noRedemption(plan.redemptionType) && counterpart?.ratePlanCode === selection.ratePlanCode;
    if (!linked || strategy === 'cash_points' && selection.retailOverflow) return undefined;
    const isPAM = !noRedemption(plan.redemptionType), cash = isPAM ? counterpart : row, pam = isPAM ? row : counterpart;
    if (!selection.redemptionType || !pam || !hiltonCode(pam.ratePlanCode) || pam.ratePlanCode !== selection.ratePlanCode || publicText(obj(pam.ratePlan)?.redemptionType, 96) !== selection.redemptionType || cash && (!hiltonCode(cash.ratePlanCode) || cash.ratePlanCode === pam.ratePlanCode)) return undefined;
    if (!int(row.totalCostPoints) || row.totalCostPoints !== obj(obj(hotel.shopPaymentOptions)!.totals)!.totalCostPoints) return undefined;
    const increments = counterpart?.pamIncrements;
    if (!Array.isArray(increments) || !increments.length || increments.some(p => !num(obj(p)?.amountBeforeTax) || !int(obj(p)?.totalCostPoints))) return undefined;
    const maximum = Math.max(...increments.map(p => p.totalCostPoints));
    const index = increments.findIndex(p => strategy === 'points' ? p.amountBeforeTax === 0 && p.totalCostPoints > 0 && p.totalCostPoints === maximum && p.totalCostPoints === selection.awardPoints : p.amountBeforeTax > 0 && p.totalCostPoints > 0);
    return index < 0 ? undefined : {...selection, ratePlanCode: pam.ratePlanCode, pamIncrementIndex: index, expectedPoints: increments[index].totalCostPoints};
}
