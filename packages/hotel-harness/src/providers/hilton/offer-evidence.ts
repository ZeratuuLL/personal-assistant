import type { HotelOffer, PaymentKind } from '../../types.js';
import type { OfferEvidenceHook, OfferEvidencePresentation } from '../../provider-definitions.js';
import { hiltonRateTypes } from './listing.js';

const exact = (value: object, keys: string[]) => Object.keys(value).sort().join(',') === [...keys].sort().join(',');
/** Hilton offers carry their rate type and whether their amount was payment-verified or is as listed.
 * An as-listed offer never carries a verified total. */
export function validHiltonOfferEvidence(offer: HotelOffer): boolean {
    if (offer.providerEvidence !== undefined) return false;
    const evidence = offer.rateEvidence;
    if (evidence === undefined) return true;
    if (evidence.kind !== 'hilton-rate' || !exact(evidence, ['kind', 'totals', 'rateType']) || !['verified', 'as-listed'].includes(evidence.totals) || !(hiltonRateTypes as readonly string[]).includes(evidence.rateType)) return false;
    return evidence.totals === 'verified' || offer.cash?.total === undefined && offer.cash?.mandatoryCharges !== 'verified';
}
export function presentHiltonOfferEvidence(offer: HotelOffer): OfferEvidencePresentation {
    const evidence = offer.rateEvidence;
    if (evidence?.kind !== 'hilton-rate') return { hotelLocalDeadline: false, lines: [] };
    const type = `Rate type: ${evidence.rateType}.`;
    if (evidence.totals === 'verified')
        return { hotelLocalDeadline: false, lines: [`${type} Stay amount verified with Hilton's payment-totals read (the cheapest rate of its kind at this hotel).`] };
    const amount = offer.payment === 'points'
        ? 'Points as listed in Hilton\'s room list for the stay; any cash taxes or fees for the reward stay unverified.'
        : `Amount as listed in Hilton's room list (${offer.scope.unit === 'per_room_night' ? 'per room per night, before taxes, as the verified rate\'s pre-tax stay amount showed' : offer.scope.unit === 'all_rooms_stay' ? 'for the stay, before taxes, as the verified rate\'s pre-tax stay amount showed' : 'unit not verified'}); taxes and fees per listed fields: none listed; total not verified.`;
    return { hotelLocalDeadline: false, lines: [`${type} ${amount}${offer.cancellation.refundable === undefined ? ' Cancellation terms not listed.' : ' Cancellation deadline not listed.'}`] };
}
/** The cheapest offer of each payment kind: a verified total before an as-listed amount for cash;
 * the fewest points (then the smallest cash part) otherwise. */
export function hiltonCheapestPerPayment(offers: HotelOffer[]): HotelOffer[] {
    const best = new Map<PaymentKind, HotelOffer>();
    // A verified stay amount is never compared with an as-listed (possibly nightly) amount.
    const cashKey = (o: HotelOffer): [number, number] => [o.rateEvidence?.totals === 'as-listed' ? 1 : 0, o.cash?.total ?? o.cash?.amount ?? Infinity];
    const better = (a: HotelOffer, b: HotelOffer): boolean => {
        if (a.payment === 'cash') { const [x, y] = [cashKey(a), cashKey(b)]; return x[0] - y[0] < 0 || x[0] === y[0] && x[1] < y[1]; }
        const [pa, pb] = [a.points?.amount ?? Infinity, b.points?.amount ?? Infinity];
        return pa < pb || pa === pb && (a.cash?.total ?? a.cash?.amount ?? Infinity) < (b.cash?.total ?? b.cash?.amount ?? Infinity);
    };
    for (const offer of offers) { const current = best.get(offer.payment); if (!current || better(offer, current)) best.set(offer.payment, offer); }
    return (['cash', 'points', 'cash_points'] as const).flatMap(payment => best.has(payment) ? [best.get(payment)!] : []);
}
export const hiltonOfferEvidence: OfferEvidenceHook = { valid: validHiltonOfferEvidence, present: presentHiltonOfferEvidence, summary: hiltonCheapestPerPayment };
