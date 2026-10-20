/** Hotels 1.0 Hilton (2026-10-20, "list all these options"): every rate plan Hilton's room-rates
 * read returns for every read fit room type, as listed. Only the cheapest rate per strategy is
 * verified with a payment-totals read (the native quotes); every other rate keeps the amount the
 * room list gives and is labelled as listed, never as a verified total.
 *
 * What the registered `hilton.rooms` document returns per rate (extension registry, fixed): cash
 * rates carry `rateAmount` only (no before/after-tax amounts, no taxes, no cancellation deadline,
 * only the refund flags); points come from `redemptionRoomRates(first: 1)`, so one reward rate
 * per room type, whose `totalCostPoints` is the stay's points (live: it equals the payment read's
 * maximum Points & Money increment). Points & Money amounts exist only in payment reads. */

export const hiltonRateTypes = ['retail', 'member', 'special', 'package'] as const;
export type HiltonRateType = typeof hiltonRateTypes[number];
export interface HiltonListedRate {
    payment: 'cash' | 'points';
    roomTypeCode: string;
    roomTypeName: string;
    ratePlanCode: string;
    ratePlanName: string;
    rateType: HiltonRateType;
    /** Cash: the listed `rateAmount` in the requested currency; points: the listed stay points. */
    amount: number;
    refundable: boolean | null;
}
/** `read`: room types whose rates were read; `unusable`: read room types whose response was unusable. */
export interface HiltonRoomTypeCoverage {fit: number; read: number; unusable?: number}
export interface HiltonHotelListing {
    rates: HiltonListedRate[];
    /** Occupancy-fit room types in the availability response and how many had their rates read. */
    roomTypes: {cash?: HiltonRoomTypeCoverage; points?: HiltonRoomTypeCoverage};
    /** Unit of the listed cash amounts: from the verified cash rate, whose listed `rateAmount` was
     * compared with its payment read's pre-tax stay amount (`night`: amount × nights; `stay`: equal). */
    cashUnit: 'night' | 'stay' | 'unverified';
}
export type HiltonListings = Record<string, HiltonHotelListing>;
/** Per hotel: at most this many listed rates (observed: <= 17 room types, <= 5 cash rates each). */
export const hiltonListedRateCap = 400;

const code = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9_-]{1,32}$/.test(v) && !/[0-9]{8,}/.test(v);
const text = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0 && v.length <= 180 && !/[\u0000-\u001f\u007f]/.test(v);
const exact = (v: object, keys: string[]) => Object.keys(v).sort().join(',') === [...keys].sort().join(',');
const coverage = (v: unknown): boolean => {
    if (!v || typeof v !== 'object' || !(exact(v, ['fit', 'read']) || exact(v, ['fit', 'read', 'unusable']))) return false;
    const {fit, read, unusable = 0} = v as HiltonRoomTypeCoverage;
    return Number.isSafeInteger(fit) && Number.isSafeInteger(read) && Number.isSafeInteger(unusable) && read >= 0 && unusable >= 0 && read + unusable <= fit && fit <= 150 && ((v as HiltonRoomTypeCoverage).unusable === undefined || unusable > 0);
};
export function validHiltonListing(v: unknown): v is HiltonHotelListing {
    if (!v || typeof v !== 'object' || Array.isArray(v) || !exact(v, ['rates', 'roomTypes', 'cashUnit'])) return false;
    const l = v as HiltonHotelListing;
    if (!['night', 'stay', 'unverified'].includes(l.cashUnit) || !l.roomTypes || typeof l.roomTypes !== 'object' || Object.keys(l.roomTypes).some(k => !['cash', 'points'].includes(k)) || Object.values(l.roomTypes).some(c => !coverage(c))) return false;
    if (!Array.isArray(l.rates) || l.rates.length > hiltonListedRateCap) return false;
    const seen = new Set<string>();
    for (const r of l.rates) {
        if (!r || typeof r !== 'object' || !exact(r, ['payment', 'roomTypeCode', 'roomTypeName', 'ratePlanCode', 'ratePlanName', 'rateType', 'amount', 'refundable']) || !['cash', 'points'].includes(r.payment) || !code(r.roomTypeCode) || !code(r.ratePlanCode) || !text(r.roomTypeName) || !text(r.ratePlanName) || !hiltonRateTypes.includes(r.rateType) || ![true, false, null].includes(r.refundable)) return false;
        if (r.payment === 'cash' ? !(typeof r.amount === 'number' && Number.isFinite(r.amount) && r.amount > 0) : !(Number.isSafeInteger(r.amount) && r.amount > 0)) return false;
        const key = JSON.stringify([r.payment, r.roomTypeCode, r.ratePlanCode]);
        if (seen.has(key)) return false;
        seen.add(key);
    }
    return true;
}
export function validHiltonListings(v: unknown, codes: string[]): v is HiltonListings {
    return !!v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).every(k => codes.includes(k)) && Object.values(v).every(validHiltonListing);
}
/** The rate type from the rate plan's own fields: a special-rate type is `special`; a plan named
 * as a package (or one that includes an extra) is `package`; a Honors discount child, a plan that
 * requires membership, or a reward redemption is `member`; anything else is `retail`. */
export function hiltonRateType(plan: Record<string, unknown> | null | undefined, options: {honorsChild?: boolean; redemption?: boolean} = {}): HiltonRateType {
    const special = plan?.specialRateType;
    if (special !== undefined && special !== null && special !== '') return 'special';
    if (typeof plan?.ratePlanName === 'string' && /\bpackage\b|\binclud(?:es|ed|ing)\b|\bbreakfast\b|\bparking\b|\bcredit\b/i.test(plan.ratePlanName)) return 'package';
    if (options.honorsChild || options.redemption || plan?.hhonorsMembershipRequired === true) return 'member';
    return 'retail';
}
