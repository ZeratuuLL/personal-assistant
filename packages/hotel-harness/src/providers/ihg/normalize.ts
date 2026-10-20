import { loyaltyPrograms } from '../../sources.js';
import type { IhgPriceCashQuote, IhgProfilePriceResult as IhgPriceResult, IhgPriceRule, IhgRewardOffer } from './protocol.js';
import { HotelError } from '../../errors.js';
import { aggregatePaymentCoverage, validateOffer } from '../../offers.js';
import type { FeeInformation, HotelOffer, HotelOption, HotelPriceEvidence, HotelQuery, HotelResult, PaymentCoverage, SearchCriteria } from '../../types.js';
import { retainedCriteria } from '../../request.js';
import { mixedTerms, validateMixedOption, validateRewardPoints } from './quotes.js';
import { distanceScanProjection, scanUnattempted } from '../../distance-scan.js';

// Only selection state lives between native evidence and canonical offers. There
// is no second price schema to serialize, validate, or translate back into offers.
interface RoomSelection {
    code: string;
    name: string;
    mixedFailures: number;
    mixedAvailable: boolean;
    mixedUncertain: boolean;
    mixedCoverage?: { status: 'available' | 'unverified' | 'error'; detail?: string };
}
function ruleInformation(rule: IhgPriceRule, reward = false): FeeInformation {
    return { name: rule.name,
        ...(rule.description === null || reward && rule.description.trim() === '' ? {} : { description: rule.description }),
        ...(rule.frequency === null ? {} : { frequency: rule.frequency }), ...(rule.unit === null ? {} : { unit: rule.unit }),
        ...(rule.computation === null ? {} : { computation: rule.computation }), values: [...rule.values],
        ...(rule.currency === null ? {} : { currency: rule.currency }), ...(rule.paidAtHotel === null ? {} : { paidAtHotel: rule.paidAtHotel }) };
}
function cashComponent(quote: IhgPriceCashQuote, nights: number, fullStay: boolean): NonNullable<HotelOffer['cash']> {
    const excluded = quote.charges.reduce((sum, charge) => charge.includedInBase ? sum : sum + charge.stayAmount, 0);
    const proven = Number.isSafeInteger(nights) && nights >= 1 && Math.abs(quote.averageNightlyBase * nights + excluded - quote.stayTotalWithTaxes) <= 0.02 * nights + 0.01;
    // Native totals include taxes. Listed fees are trusted only when their
    // arithmetic reproduces that total; an unknown fee is never added again.
    const charges = quote.charges.map(charge => ({ name: charge.name, kind: charge.kind, stayAmount: charge.stayAmount, includedInBase: charge.includedInBase, includedInStayTotal: proven ? true : 'unverified' as const, rules: charge.rules.map(rule => ruleInformation(rule)) }));
    return { currency: 'USD', amount: quote.stayTotalWithTaxes, total: proven && fullStay ? Math.round(quote.stayTotalWithTaxes * 100) / 100 : undefined,
        taxesIncluded: 'included', feesIncluded: proven ? 'included' : 'unverified', mandatoryCharges: proven && fullStay ? 'verified' : 'unverified',
        charges, feeInformation: charges.flatMap(charge => charge.rules) };
}
function mixedError(room: RoomSelection, step: string): void {
    room.mixedFailures++;
    room.mixedCoverage = { status: room.mixedAvailable ? 'available' : 'error', detail: `IHG Points & Cash could not be verified (${step}). Valid independently returned splits remain usable; refresh if the provider updates its offers.` };
}
export function normalizeIhgHotel(query: HotelQuery, result: IhgPriceResult, criteria: SearchCriteria = {}, hotelIndex = 0): HotelOption {
    if (!result.hotels.length || !result.resolvedDestination || !result.hotels[hotelIndex]) throw new HotelError('SITE_CHANGED', 'ihg-price-empty');
    const native = result.hotels[hotelIndex]!, capturedAt = new Date(result.observedAt).toISOString();
    const nights = (Date.parse(query.checkOut) - Date.parse(query.checkIn)) / 86400000;
    const fullStay = query.source === 'ihg' && query.occupancy.length === 1 && query.occupancy[0]!.childAges.length === 0;
    const grouped = new Map<string, RoomSelection>(), offers: HotelOffer[] = [];
    const roomFor = (code: string, name: string): RoomSelection => grouped.get(code) ?? { code, name, mixedFailures: 0, mixedAvailable: false, mixedUncertain: false };
    const common = (room: RoomSelection, rate: IhgPriceCashQuote | IhgRewardOffer) => ({
        rooms: [{ code: room.code, name: room.name, quantity: 1 }], rateCode: rate.rateCode,
        rateName: rate.rateName === rate.rateType ? rate.rateName : `${rate.rateName} [${rate.rateType}]`,
        sourceLink: native.roomLink, capturedAt,
        scope: { unit: fullStay ? 'all_rooms_stay' as const : 'unverified' as const, occupancy: structuredClone(query.occupancy), checkIn: query.checkIn, checkOut: query.checkOut },
        cancellation: { refundable: rate.refundable ?? undefined, description: rate.cancellation ?? undefined, deadline: rate.refundable === false ? undefined : rate.cancellationDeadline ?? undefined },
    });
    for (const quote of native.quotes) {
        const room = roomFor(quote.roomCode, quote.roomName);
        const offer: HotelOffer = { ...common(room, quote), id: JSON.stringify([native.code, 'cash', quote.sourceOfferIndex]), payment: 'cash', productLabel: quote.rateType, cash: cashComponent(quote, nights, fullStay) };
        offers.push(offer);
        grouped.set(room.code, room);
    }
    const feeInformation = native.rewards.fees.map(rule => ruleInformation(rule, true));
    const rewardCash = (): NonNullable<HotelOffer['cash']> => ({ currency: query.currency, taxesIncluded: 'unverified', feesIncluded: 'unverified', mandatoryCharges: 'unverified', charges: [], feeInformation });
    const mixedRequested = query.payments.includes('cash_points');
    let pointsError: string | undefined;
    for (const reward of native.rewards.offers) {
        const room = roomFor(reward.roomCode, reward.roomName), points = reward.pointsOnly;
        if (points) {
            try { validateRewardPoints(points, query); }
            catch (error) {
                if (!(error instanceof HotelError)) throw error;
                pointsError = `IHG returned Reward Night data that failed validation (${error.step ?? 'reward-points'}); no points are shown for that rate.`;
                if (mixedRequested) { mixedError(room, 'pure-points-prerequisite'); grouped.set(room.code, room); }
                continue;
            }
            const offer: HotelOffer = { ...common(room, reward), id: `${native.code}:${room.code}:points:${reward.rateCode}`, payment: 'points', productLabel: reward.rateName,
                points: { program: loyaltyPrograms.ihg, amount: points.totalPoints }, cash: rewardCash() };
            offer.id = JSON.stringify([native.code, 'points', reward.sourceOfferIndex]);
            offer.productLabel = reward.rateType;
            if (query.payments.includes('points')) offers.push(offer);
        }
        if (!points && !mixedRequested) continue;
        grouped.set(room.code, room);
        if (!mixedRequested) continue;
        const block = reward.pointsCash;
        if (!block || !block.invalid && Array.isArray(block.options) && block.options.length === 0 && block.invalidOptions === 0) {
            room.mixedUncertain = true;
            room.mixedCoverage = { status: room.mixedAvailable ? 'available' : 'unverified', detail: 'Mixed-payment availability is unverified for at least one returned reward rate; pure-points availability does not establish Points & Cash availability.' };
            continue;
        }
        if (block.invalid || !Array.isArray(block.options)) {
            mixedError(room, 'mixed-options');
            continue;
        }
        if (!mixedTerms(block.nonRefundable) || !mixedTerms(reward.cancellation)) {
            mixedError(room, 'mixed-terms');
            continue;
        }
        for (let index = 0; index < block.invalidOptions; index++) mixedError(room, 'mixed-option');
        for (const option of block.options) {
            try {
                validateMixedOption(option, reward, query, feeInformation);
                const offer: HotelOffer = { ...common(room, reward), id: JSON.stringify([native.code, 'cash_points', reward.sourceOfferIndex, option.sourceOptionIndex, option.depositId]), payment: 'cash_points', productLabel: `${reward.rateType} Points + Cash`,
                    cancellation: { description: reward.cancellation!, deadline: reward.refundable === false ? undefined : reward.cancellationDeadline ?? undefined },
                    points: { program: loyaltyPrograms.ihg, amount: option.totalPoints }, cash: { ...rewardCash(), amount: option.totalCash },
                    mixed: { mechanism: 'Purchase IHG One Rewards points for a Reward Night', cashRefundRules: block.nonRefundable!, pointsRefundRules: reward.cancellation!, splitCoverage: 'one-of-multiple',
                        depositId: option.depositId, purchaseConsent: option.consent, pointsPurchased: option.totalPointsPurchased, pointsRedeemed: option.totalPointsRedeemed,
                        reservationRefundable: reward.refundable ?? undefined, cashPurchaseRefundable: false } };
                offers.push(offer);
                room.mixedAvailable = true;
                room.mixedCoverage = { status: 'available', detail: room.mixedCoverage?.detail };
            } catch (error) { mixedError(room, error instanceof HotelError ? error.step ?? 'mixed-data' : 'mixed-data'); }
        }
    }
    const rooms = [...grouped.values()];
    for (const offer of offers) {
        if (offer.payment === 'cash_points' && !fullStay) throw new HotelError('SITE_CHANGED', 'mixed-scope');
        validateOffer(offer, query);
    }
    const coverage = {} as PaymentCoverage;
    const summary = native.rewards.summary;
    const missing = !summary || summary.status === 'captured' || summary.status === 'not-requested' ? undefined
        : `IHG returned no usable Reward Night data for this search (${summary.status}${summary.reasons.length ? ': ' + summary.reasons.join(', ') : ''}); points are unverified, not unavailable.`;
    for (const payment of ['cash', 'points', 'cash_points'] as const) {
        const available = offers.some(offer => offer.payment === payment);
        if (!query.payments.includes(payment)) coverage[payment] = { status: 'not-requested' };
        else if (payment === 'cash_points') {
            const failed = rooms.filter(room => room.mixedFailures > 0), failureCount = failed.reduce((sum, room) => sum + room.mixedFailures, 0);
            const uncertain = rooms.some(room => room.mixedUncertain || !room.mixedCoverage || room.mixedCoverage.status === 'unverified' || room.mixedCoverage.status === 'available' && room.mixedCoverage.detail);
            coverage[payment] = { status: available ? 'available' : failureCount ? 'error' : 'unverified', failureCount: failureCount || undefined,
                detail: failureCount ? `${failureCount} mixed option capture(s) failed. ${failed[0]!.name}: ${failed[0]!.mixedCoverage!.detail}` : !available || uncertain ? 'Some mixed-payment availability remains unverified; pure-points availability does not establish mixed availability.' : undefined };
        } else coverage[payment] = available ? { status: 'available' } : payment === 'points' && pointsError ? { status: 'error', detail: pointsError }
            : { status: 'unverified', detail: 'No verified eligible quote returned; omitted cancellation or rate data is not proof of no availability.' };
        if (payment !== 'cash' && missing && coverage[payment].status === 'unverified') coverage[payment] = { ...coverage[payment], detail: missing };
    }
    if (!offers.length) throw new HotelError('PRICING_UNAVAILABLE', 'ihg-rewards-invalid');
    return { code: native.code, name: native.name, address: native.address, brand: native.brand, currency: 'USD',
        ...(native.distanceKm === null ? {} : { distanceKm: native.distanceKm }), ...(native.rating === null ? {} : { rating: native.rating }), roomLink: native.roomLink,
        roomsCapturedAt: capturedAt, offers, paymentCoverage: coverage };
}
export function projectIhgPriceResult(query: HotelQuery, result: IhgPriceResult, criteria: SearchCriteria = {}): HotelPriceEvidence {
    if (!result.scanCoverage) throw new HotelError('SITE_CHANGED', 'ihg-scan-coverage');
    const normalizationFailures: string[] = [], normalized: HotelOption[] = [];
    for (let index = 0; index < result.hotels.length; index++) {
        try { normalized.push(normalizeIhgHotel(query, result, criteria, index)); }
        catch (error) {
            if (!(error instanceof HotelError)) throw error;
            normalizationFailures.push(error.step ?? 'normalized-hotel');
        }
    }
    const hotels = normalized, nativeScan = result.scanCoverage;
    const totalFailures = nativeScan.attempts.failed + normalizationFailures.length;
    const paymentCoverage = aggregatePaymentCoverage(query, hotels);
    const unattemptedHotels = scanUnattempted(nativeScan);
    if (totalFailures || unattemptedHotels) for (const payment of query.payments) {
        const current = paymentCoverage[payment], native = result.paymentCoverage[payment];
        if (totalFailures) current.failureCount = (current.failureCount ?? 0) + totalFailures;
        const reasons = [...(nativeScan.attempts.failed ? [`${nativeScan.attempts.failed} hotel pricing attempt(s) failed`] : []), ...(normalizationFailures.length ? [`${normalizationFailures.length} returned hotel(s) failed normalization`] : []), ...(unattemptedHotels ? [`${unattemptedHotels} selected hotel(s) were not attempted because the scan stopped for ${nativeScan.attempts.stopReason}`] : [])];
        const details = [current.detail, native.detail].filter((detail, index, rows): detail is string => Boolean(detail) && rows.indexOf(detail) === index);
        current.detail = `Partial coverage: ${reasons.join('; ')}. Available quotes cover only returned successful reads.${details.length ? ` ${details.join(' ')}` : ''}`;
    }
    const scan = distanceScanProjection('ihg', { ...nativeScan, attempts: { ...nativeScan.attempts, failed: totalFailures } });
    return {
        query, criteria:retainedCriteria(criteria), capturedAt: new Date(result.observedAt).toISOString(), resolvedDestination: result.resolvedDestination ?? undefined, hotels, cached: false,
        notes: [
            { code: 'ihg-cash-totals', detail: 'Ordinary Chrome IHG cash totals are provider after-tax stay amounts. Listed hotel fees are marked included only when base-rate arithmetic reproduces that total; parking fees are not separately verified.' },
            { code: 'ihg-reward-evidence', detail: 'Points and Points & Cash come from the same IHG offers response and are shown only after reward arithmetic validation; hotel fees on reward stays have unverified applicability.' },
        ],
        paymentCoverage,
        scan,
    };
}
/** Live (2026-10-20): the initial proof was authenticated, the scan priced hotels, and the final
 * proof found the profile signed out. Every offers response of the returned scan came back inside
 * that authenticated session (a refused read ends the scan instead), so cash, points and Points &
 * Cash prices are kept as retrieved; eligibility at booking is unverified. Never cached. */
export function ihgSessionEndedResult(result: HotelResult): HotelResult | undefined {
    if (!result.hotels.length) return undefined;
    const detail = `The IHG session was signed in when the search began and was found signed out at the final check, after retrieval. The ${result.hotels.length} hotel${result.hotels.length === 1 ? '' : 's'} priced during the signed-in session are kept: cash prices as retrieved; points and member-only rates came from offers responses returned while signed in, but member and points eligibility at booking is unverified. No sign-in was retried; sign in again and repeat the search as a new request to confirm.`;
    return { ...result, cached: false, notes: [...result.notes, { code: 'ihg-session-ended', detail }],
        accountProvenance: { method: 'session-proof-before-loss', source: 'ihg', profile: result.query.profile, capturedAt: result.capturedAt } };
}
export function validateIhgEvidence(evidence: HotelPriceEvidence, query: HotelQuery): void {
    if (evidence.cached || 'captures' in evidence.scan && evidence.scan.captures !== undefined)
        throw new HotelError('SITE_CHANGED', 'hotel-capture-counts');
    for (const hotel of evidence.hotels)
        for (const offer of hotel.offers) {
            if (offer.providerEvidence || offer.scope.unit !== 'all_rooms_stay')
                throw new HotelError('SITE_CHANGED', 'normalized-offer');
        }
}
