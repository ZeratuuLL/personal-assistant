import { loyaltyPrograms } from '../../sources.js';
import type { IhgPriceCashQuote, IhgPriceResult, IhgPriceRule, IhgRewardOffer } from '../../../../browser-extension/src/hotel/providers/ihg/protocol.js';
import { HotelError } from '../../errors.js';
import { aggregatePaymentCoverage, offerEligibility, rankHotels, validateOffer } from '../../offers.js';
import type { FeeInformation, HotelOffer, HotelOption, HotelPriceEvidence, HotelQuery, PaymentCoverage, SearchCriteria } from '../../types.js';
import { validateMixedOption, validateRewardPoints } from './quotes.js';

// Only selection state lives between native evidence and canonical offers. There
// is no second price schema to serialize, validate, or translate back into offers.
interface RoomSelection {
    code: string;
    name: string;
    refundable?: HotelOffer;
    nonrefundable?: HotelOffer;
    points?: HotelOffer;
    mixed: HotelOffer[];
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
function preferCash(candidate: HotelOffer, current?: HotelOffer): boolean {
    if (!current) return true;
    const known = (offer: HotelOffer) => !!offer.cancellation.description?.trim();
    return known(candidate) !== known(current) ? known(candidate) : candidate.cash!.amount! < current.cash!.amount!;
}
function preferPoints(candidate: HotelOffer, current?: HotelOffer): boolean {
    if (!current) return true;
    return (candidate.cancellation.refundable === true) !== (current.cancellation.refundable === true)
        ? candidate.cancellation.refundable === true : candidate.points!.amount < current.points!.amount;
}
function mixedError(room: RoomSelection, step: string): void {
    room.mixed = [];
    room.mixedCoverage = { status: 'error', detail: `IHG Points & Cash could not be verified (${step}). Use independently returned cash or pure-points rates; refresh if the provider updates its offers.` };
}
export function normalizeIhgHotel(query: HotelQuery, result: IhgPriceResult, criteria: SearchCriteria = {}, hotelIndex = 0): HotelOption {
    if (!result.hotels.length || !result.resolvedDestination || !result.hotels[hotelIndex]) throw new HotelError('SITE_CHANGED', 'ihg-price-empty');
    const native = result.hotels[hotelIndex]!, capturedAt = new Date(result.observedAt).toISOString();
    const nights = (Date.parse(query.checkOut) - Date.parse(query.checkIn)) / 86400000;
    const fullStay = query.source === 'ihg' && query.occupancy.length === 1 && query.occupancy[0]!.childAges.length === 0;
    const grouped = new Map<string, RoomSelection>();
    const roomFor = (code: string, name: string): RoomSelection => grouped.get(code) ?? { code, name, mixed: [] };
    const common = (room: RoomSelection, rate: IhgPriceCashQuote | IhgRewardOffer) => ({
        rooms: [{ code: room.code, name: room.name, quantity: 1 }], rateCode: rate.rateCode, rateName: rate.rateName,
        sourceLink: native.roomLink, capturedAt, eligibility: 'eligible' as const,
        scope: { unit: fullStay ? 'all_rooms_stay' as const : 'unverified' as const, occupancy: structuredClone(query.occupancy), checkIn: query.checkIn, checkOut: query.checkOut },
        cancellation: { refundable: rate.refundable ?? undefined, description: rate.cancellation ?? undefined, deadline: rate.cancellationDeadline ?? undefined },
    });
    for (const quote of native.quotes) {
        const room = roomFor(quote.roomCode, quote.roomName), key = quote.refundable ? 'refundable' : 'nonrefundable';
        const offer: HotelOffer = { ...common(room, quote), id: `${native.code}:${room.code}:cash:${quote.rateCode}`, payment: 'cash', productLabel: quote.rateName, cash: cashComponent(quote, nights, fullStay) };
        if (preferCash(offer, room[key])) room[key] = offer;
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
            if (preferPoints(offer, room.points)) room.points = offer;
        }
        if (!points && !mixedRequested) continue;
        grouped.set(room.code, room);
        if (!mixedRequested || room.mixedCoverage?.status === 'error') continue;
        const block = reward.pointsCash;
        if (!block || !block.invalid && Array.isArray(block.options) && block.options.length === 0) {
            room.mixedCoverage = { status: room.mixed.length ? 'available' : 'unverified', detail: 'Mixed-payment availability is unverified for at least one returned reward rate; pure-points availability does not establish Points & Cash availability.' };
            continue;
        }
        try {
            if (block.invalid || !Array.isArray(block.options) || block.options.length > 20) throw new HotelError('SITE_CHANGED', 'mixed-options');
            const incoming = block.options.map(option => {
                validateMixedOption(option, reward, query, feeInformation);
                const offer: HotelOffer = { ...common(room, reward), id: JSON.stringify([native.code, room.code, 'cash_points', reward.rateCode, option.depositId]), payment: 'cash_points', productLabel: 'Points + Cash',
                    cancellation: { description: reward.cancellation!, deadline: reward.cancellationDeadline ?? undefined },
                    points: { program: loyaltyPrograms.ihg, amount: option.totalPoints }, cash: { ...rewardCash(), amount: option.totalCash },
                    mixed: { mechanism: 'Purchase IHG One Rewards points for a Reward Night', cashRefundRules: block.nonRefundable!, pointsRefundRules: reward.cancellation!, splitCoverage: 'one-of-multiple',
                        depositId: option.depositId, purchaseConsent: option.consent, pointsPurchased: option.totalPointsPurchased, pointsRedeemed: option.totalPointsRedeemed,
                        reservationRefundable: reward.refundable ?? undefined, cashPurchaseRefundable: false } };
                return offer;
            });
            const combined = [...room.mixed, ...incoming];
            if (combined.length > 100) throw new HotelError('SITE_CHANGED', 'mixed-room-limit');
            if (new Set(combined.map(offer => offer.id)).size !== combined.length) throw new HotelError('SITE_CHANGED', 'mixed-identity');
            room.mixed = combined;
            room.mixedCoverage = { status: 'available', detail: room.mixedCoverage?.detail };
        } catch (error) { mixedError(room, error instanceof HotelError ? error.step ?? 'mixed-data' : 'mixed-data'); }
    }
    const rooms = [...grouped.values()], offers = rooms.flatMap(room => [room.refundable, room.nonrefundable, room.points, ...room.mixed])
        .filter((offer): offer is HotelOffer => !!offer && query.payments.includes(offer.payment));
    for (const offer of offers) {
        if (offer.payment === 'cash_points' && !fullStay) throw new HotelError('SITE_CHANGED', 'mixed-scope');
        validateOffer(offer, query);
        offer.eligibility = offerEligibility(offer, criteria);
    }
    const coverage = {} as PaymentCoverage;
    const summary = native.rewards.summary;
    const missing = !summary || summary.status === 'captured' || summary.status === 'not-requested' ? undefined
        : `IHG returned no usable Reward Night data for this search (${summary.status}${summary.reasons.length ? ': ' + summary.reasons.join(', ') : ''}); points are unverified, not unavailable.`;
    for (const payment of ['cash', 'points', 'cash_points'] as const) {
        const available = offers.some(offer => offer.payment === payment);
        if (!query.payments.includes(payment)) coverage[payment] = { status: 'not-requested' };
        else if (payment === 'cash_points') {
            const failed = rooms.filter(room => room.mixedCoverage?.status === 'error');
            const uncertain = rooms.some(room => !room.mixedCoverage || room.mixedCoverage.status === 'unverified' || room.mixedCoverage.status === 'available' && room.mixedCoverage.detail);
            coverage[payment] = { status: available ? 'available' : failed.length ? 'error' : 'unverified', failureCount: failed.length || undefined,
                detail: failed.length ? `${failed.length} room mixed capture(s) failed. ${failed[0]!.name}: ${failed[0]!.mixedCoverage!.detail}` : !available || uncertain ? 'Some mixed-payment availability remains unverified; pure-points availability does not establish mixed availability.' : undefined };
        } else coverage[payment] = available ? { status: 'available' } : payment === 'points' && pointsError ? { status: 'error', detail: pointsError }
            : { status: 'unverified', detail: 'No verified eligible quote returned; omitted cancellation or rate data is not proof of no availability.' };
        if (payment !== 'cash' && missing && coverage[payment].status === 'unverified') coverage[payment] = { ...coverage[payment], detail: missing };
    }
    if (!offers.length) throw new HotelError('PRICING_UNAVAILABLE', 'ihg-rewards-invalid');
    return { code: native.code, name: native.name, address: native.address, brand: native.brand, currency: 'USD', availability: native.availability, priceBasis: 'unverified',
        ...(native.distanceKm === null ? {} : { distanceKm: native.distanceKm }), ...(native.rating === null ? {} : { rating: native.rating }), roomLink: native.roomLink,
        scanned: true, roomsCapturedAt: capturedAt, roomsCached: false, pointsChecked: false, ...(pointsError ? { pointsError } : {}), offers, paymentCoverage: coverage };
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
    const hotels = rankHotels(normalized, query), nativeScan = result.scanCoverage;
    const noVerifiedPriceHotels = nativeScan.failures.find(failure => failure.reason === 'pricing-unavailable')?.count ?? 0;
    const resultBudgetOmissions = nativeScan.failures.find(failure => failure.reason === 'result-budget')?.count ?? 0;
    const providerFailures = nativeScan.failedHotels - noVerifiedPriceHotels, pricingFailures = providerFailures - resultBudgetOmissions,
        totalFailures = providerFailures + normalizationFailures.length;
    const paymentCoverage = aggregatePaymentCoverage(query, hotels);
    const unattemptedHotels = nativeScan.scanUnattemptedHotels;
    const spatialCoverage = nativeScan.extent === 'requested-radius'
        ? 'The catalog request used the requested radius.'
        : 'The provider supplied an opaque destination extent: returned rows were postfiltered to the requested boundary, but in-boundary properties outside that provider-defined extent may be omitted.';
    if (totalFailures || unattemptedHotels) for (const payment of query.payments) {
        const current = paymentCoverage[payment], native = result.paymentCoverage[payment];
        if (totalFailures) current.failureCount = (current.failureCount ?? 0) + totalFailures;
        const reasons = [...(pricingFailures ? [`${pricingFailures} hotel pricing attempt(s) failed`] : []), ...(resultBudgetOmissions ? [`${resultBudgetOmissions} verified hotel result(s) omitted by the aggregate result budget`] : []), ...(normalizationFailures.length ? [`${normalizationFailures.length} returned hotel(s) failed normalization`] : []), ...(unattemptedHotels ? [`${unattemptedHotels} selected hotel(s) were not attempted because the scan stopped for ${nativeScan.stopReason}`] : [])];
        const details = [current.detail, native.detail].filter((detail, index, rows): detail is string => Boolean(detail) && rows.indexOf(detail) === index);
        current.detail = `Partial coverage: ${reasons.join('; ')}. Available quotes cover only returned successful reads.${details.length ? ` ${details.join(' ')}` : ''}`;
    }
    const emptyMeaning = nativeScan.selectedHotels === 0 ? ' No observed matching IHG property was inside the requested distance boundary; this does not establish that no hotel is available.' : hotels.length === 0 ? ' The selected properties produced no verified price after the disclosed attempts and failures; this does not establish that rooms are unavailable.' : '';
    const coverage = `IHG catalog ${nativeScan.catalogHotels}; ${nativeScan.matchingHotels} matched name/brand; ${nativeScan.withinDistanceHotels} within ${nativeScan.maxDistanceKm} km; ${nativeScan.distanceUnknownHotels} excluded because distance was unknown; ${nativeScan.selectedHotels} selected; ${nativeScan.scannedHotels} attempted; ${hotels.length} priced; ${noVerifiedPriceHotels} returned no verified price; ${totalFailures} failed; ${unattemptedHotels} unattempted; scan stopped for ${nativeScan.stopReason}.${emptyMeaning}${resultBudgetOmissions ? ` Of the failed count, ${resultBudgetOmissions} verified hotel result(s) were omitted by the aggregate result budget.` : ''} Distance is provider straight-line distance from the resolved destination and applies only to IHG. Every observed matching property inside the boundary was selected. ${spatialCoverage} The provider's 120-row catalog cap${nativeScan.catalogHotels === 120 ? ' was reached, so additional hotels may be omitted' : ' was not reached'}. Ordinary Chrome IHG cash totals are the provider after-tax stay amount; listed hotel fees are marked included only when the base rate plus the listed charges not in the base reproduces that total, otherwise fee inclusion is unverified. Parking fees are not separately verified. Points and Points & Cash come from the same IHG offers response and are shown only after reward arithmetic validation; hotel fees on reward stays have unverified applicability.`;
    return {
        query, capturedAt: new Date(result.observedAt).toISOString(), resolvedDestination: result.resolvedDestination ?? undefined, hotels, cached: false,
        coverage,
        paymentCoverage,
        scan: { candidateHotels: nativeScan.catalogHotels, scannedHotels: nativeScan.scannedHotels, pricedHotels: hotels.length, eligibleHotels: hotels.filter(value => value.offers.some(offer => offer.eligibility === 'eligible')).length, truncated: nativeScan.truncated || nativeScan.scanUnattemptedHotels > 0,
            ranking: query.payments.includes('cash') ? 'cash total within priced set' : query.payments.length === 1 && query.payments[0] === 'points' ? 'points within one loyalty program' : 'native payment alternatives; no price ranking', budgetUnverifiedOffers: hotels.reduce((sum, value) => sum + value.offers.filter(offer => offer.eligibility === 'budget-unverified').length, 0),
            catalogHotels: nativeScan.catalogHotels, matchingHotels: nativeScan.matchingHotels, withinDistanceHotels: nativeScan.withinDistanceHotels, distanceUnknownHotels: nativeScan.distanceUnknownHotels, selectedHotels: nativeScan.selectedHotels, attemptedHotels: nativeScan.scannedHotels, noVerifiedPriceHotels, failedHotels: totalFailures, unattemptedHotels, stopReason: nativeScan.stopReason, maxDistanceKm: nativeScan.maxDistanceKm, distanceBasis: nativeScan.basis, distanceScope: 'ihg-only', distanceCatalogExtent: nativeScan.extent },
    };
}
export function validateIhgEvidence(evidence: HotelPriceEvidence, query: HotelQuery): void {
    if (evidence.cached || 'captures' in evidence.scan && evidence.scan.captures !== undefined)
        throw new HotelError('SITE_CHANGED', 'hotel-capture-counts');
    for (const hotel of evidence.hotels)
        for (const offer of hotel.offers) {
            if (offer.marriottRoomPrice || offer.marriottRoomPoints || offer.scope.unit !== 'all_rooms_stay')
                throw new HotelError('SITE_CHANGED', 'normalized-offer');
        }
}
