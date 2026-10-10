import type { HiltonNativePriceQuote, HiltonNativePriceResult, HiltonNativePriceStrategy } from '../../../../browser-extension/src/hotel/providers/hilton/protocol.js';
import { validHiltonNativePriceResult } from '../../../../browser-extension/src/hotel/providers/hilton/protocol.js';
import { hiltonBookingURL } from '../../../../browser-extension/src/hotel/providers/hilton/search.js';
import type { HiltonPriceResult } from '../../../../browser-extension/src/hotel/providers/hilton/protocol.js';
import { HotelError } from '../../errors.js';
import { aggregatePaymentCoverage, offerEligibility, validateOffer } from '../../offers.js';
import { validateOccupancy } from '../../request.js';
import { loyaltyPrograms } from '../../sources.js';
import type { Charge, FeeInformation, HotelOffer, HotelOption, HotelPriceEvidence, HotelQuery, PaymentCoverage, PaymentKind, SearchCriteria } from '../../types.js';
import { distanceScanProjection } from '../../distance-scan.js';
const strategies: HiltonNativePriceStrategy[] = ['cash-refundable', 'cash-nonrefundable', 'points', 'cash_points'];
const fail = (step = 'hilton-native-offer'): never => { throw new HotelError('SITE_CHANGED', step); };
const text = (value: unknown, max = 512): value is string => typeof value === 'string' && value.trim().length > 0 && value.length <= max && !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value);
const paymentFor = (strategy: HiltonNativePriceStrategy): PaymentKind => strategy.startsWith('cash-') ? 'cash' : strategy as 'points' | 'cash_points';
const allocationDescription = '1 room Points & Money';
function validateResult(query: HotelQuery, result: HiltonNativePriceResult, hotelCode?: string): void {
    if (query.source !== 'hilton' || !validHiltonNativePriceResult(result))
        fail('hilton-native-result');
    try {
        validateOccupancy(query.occupancy);
    }
    catch {
        fail('hilton-native-query');
    }
    const ctyhocn = hotelCode ?? result.quotes[0]?.ctyhocn;
    if (ctyhocn && !validHiltonNativePriceResult(result, { ctyhocn, checkIn: query.checkIn, checkOut: query.checkOut, occupancy: query.occupancy, currency: query.currency, payments: query.payments }))
        fail('hilton-native-query');
}
function nativeCash(quote: HiltonNativePriceQuote): NonNullable<HotelOffer['cash']> {
    const native = quote.cash, charges: Charge[] = [];
    if (native.taxes !== null)
        charges.push({ name: 'Taxes', kind: 'TAX', stayAmount: native.taxes, amountScope: 'all_rooms_stay', includedInStayTotal: true, rules: [] });
    // Inclusion comes only from the provider's explicit rate-plan flag. Without it the
    // charge is reported beside the quoted amount, neither added nor assumed inside.
    if (native.serviceCharges !== null)
        charges.push({ name: 'Service charges', kind: 'FEE', stayAmount: native.serviceCharges, amountScope: 'all_rooms_stay', includedInStayTotal: native.serviceChargesIncluded === 'included' ? true : 'unverified', rules: [] });
    // Period details have no proven nightly/stay basis. Preserve their numeric
    // values as fee information; even a coincidentally matching sum proves no scope.
    const feeInformation: FeeInformation[] = native.serviceChargeDetails.map(detail => ({ name: detail.description, values: [String(detail.amount)], currency: native.currency }));
    feeInformation.push({ name: 'Parking', description: 'Not returned by Hilton native pricing; availability, cost and inclusion unknown', values: [] });
    const value = native.totalMinor / 10 ** native.currencyExponent;
    return { currency: native.currency, amount: value, total: native.mandatoryFees === 'verified' ? value : undefined,
        taxesIncluded: native.taxes === null ? 'unverified' : 'included', feesIncluded: native.mandatoryFees === 'verified' ? 'included' : 'unverified', mandatoryCharges: native.mandatoryFees, charges, feeInformation };
}
/** Normalize only final, explicitly matched native selections. The caller owns
 * bound-account verification before and after the complete browser operation. */
export function normalizeHiltonNativeOffers(query: HotelQuery, hotel: HotelOption, result: HiltonNativePriceResult, criteria: SearchCriteria = {}): HotelOffer[] {
    validateResult(query, result, hotel.code);
    if (hotel.currency !== query.currency || !text(hotel.code, 32) || !hotel.roomsCapturedAt || !Number.isFinite(Date.parse(hotel.roomsCapturedAt)))
        fail('hilton-native-hotel');
    const offers: HotelOffer[] = [];
    for (const quote of result.quotes) {
        if (quote.ctyhocn !== hotel.code)
            fail('hilton-native-hotel');
        if (!query.payments.includes(quote.payment))
            continue;
        const room = quote.rooms[0]!, rooms: HotelOffer['rooms'] = [{ code: room.roomTypeCode, name: room.roomTypeName, quantity: 1 }];
        const rateCode = room.ratePlanCode, rateName = room.ratePlanName;
        const offer: HotelOffer = { id: JSON.stringify([hotel.code, quote.strategy, [[room.roomTypeCode, room.ratePlanCode, room.adults, room.childAges]], quote.cash.currency, quote.cash.totalMinor, quote.points]),
            payment: quote.payment, rateCode, rateName, productLabel: quote.payment === 'cash_points' ? `Points & Money (${allocationDescription}; one allocation checked, others untested)` : rateName, rooms,
            scope: { unit: 'all_rooms_stay', checkIn: quote.checkIn, checkOut: quote.checkOut, occupancy: structuredClone(query.occupancy) },
            cancellation: { refundable: quote.cancellation.refundable ?? undefined, description: quote.cancellation.descriptions.length ? quote.cancellation.descriptions.join('\n') : undefined },
            sourceLink: hotel.roomLink, capturedAt: hotel.roomsCapturedAt!, cash: nativeCash(quote), eligibility: 'eligible' };
        if (quote.payment !== 'cash')
            offer.points = { program: loyaltyPrograms.hilton, amount: quote.points };
        if (quote.mixed)
            offer.mixed = { mechanism: 'Hilton Points & Money', splitCoverage: 'one-of-multiple', reservationRefundable: quote.cancellation.refundable ?? undefined,
                cashRefundRules: 'Separate cash-component refund terms unverified.', pointsRefundRules: 'Separate points-component refund terms unverified.' };
        validateOffer(offer, query);
        offer.eligibility = offerEligibility(offer, criteria);
        offers.push(offer);
    }
    return offers;
}
export function hiltonNativePaymentCoverage(query: HotelQuery, result: HiltonNativePriceResult): PaymentCoverage {
    validateResult(query, result);
    const coverage = {} as PaymentCoverage;
    for (const payment of ['cash', 'points', 'cash_points'] as const) {
        if (!query.payments.includes(payment)) {
            coverage[payment] = { status: 'not-requested' };
            continue;
        }
        const selected = strategies.filter(strategy => paymentFor(strategy) === payment);
        const rows = selected.map(strategy => ({ strategy, status: 'unverified', ...result.coverage.find(row => row.strategy === strategy) }));
        const quoted = result.quotes.some(quote => quote.payment === payment);
        const failed = !['complete', 'partial', 'unavailable', 'unsupported'].includes(result.status);
        // Native reads examine a bounded set of room types and rates, so an empty
        // strategy is never hotel-wide proof that this payment is unavailable.
        const status = quoted ? 'available' : failed ? 'error' : rows.every(row => row.status === 'unsupported') ? 'unsupported' : 'unverified';
        const contractReason = rows.find(row => row.reason)?.reason;
        const partial = rows.some(row => row.status !== 'quoted');
        const detail = [payment === 'cash_points' && quoted ? `One native Points & Money allocation was quoted (${allocationDescription}); other allocations and splits were not checked.` : 'Bounded native check: one quote per strategy from up to three fit room types for one room, or the first fit type per room otherwise.',
            rows.map(row => `${row.strategy}: ${row.status === 'quoted' && !result.quotes.some(quote => quote.strategy === row.strategy) ? 'unverified' : row.status === 'unavailable' ? 'none in examined room types' : row.status}${row.validationReason ? ` (${row.validationReason})` : ''}`).join('; '),
            contractReason ? `The ${payment === 'points' ? 'points' : 'mixed-payment'} totals request could not be verified (${contractReason}); earlier verified quotes were retained.` : undefined,
            failed ? `Native read ended with ${result.status}; coverage is incomplete.` : partial ? 'Other rate availability remains unverified.' : undefined].filter(Boolean).join(' ');
        coverage[payment] = { status, detail, failureCount: failed || contractReason ? 1 : undefined };
    }
    return coverage;
}
export function hiltonResult(query: HotelQuery, raw: HiltonPriceResult, criteria: SearchCriteria, cached = false): HotelPriceEvidence {
    const hotels: HotelOption[] = raw.hotels.map(h => {
        const hotel: HotelOption = { code: h.code, name: h.name, brand: h.brand, address: h.address, ...(h.distanceKm === null ? {} : { distanceKm: h.distanceKm }), currency: query.currency, availability: h.prices.quotes.length ? 'OPEN' : 'UNVERIFIED', priceBasis: 'unverified', offers: [], paymentCoverage: hiltonNativePaymentCoverage(query, h.prices),
            roomLink: hiltonBookingURL(h.code, raw.query), scanned: true, roomsCapturedAt: new Date(raw.observedAt).toISOString(), roomsCached: cached,
            roomsCoverage: 'One quoted native room selection per attempted rate strategy (one room: up to three fit room types tried in provider order; several rooms: the first fit type per room); returned selections cover the requested rooms and nights. Other room types, rates, mixed-payment room allocations and splits were not exhaustively checked.' };
        hotel.offers = normalizeHiltonNativeOffers(query, hotel, h.prices, criteria);
        if (!h.prices.quotes.length && !['complete', 'unavailable'].includes(h.prices.status))
            hotel.roomsError = h.prices.status + ' at ' + h.prices.phase;
        return hotel;
    });
    const priced = hotels.filter(h => h.offers?.length).length;
    const resultBudgetFailures = raw.resultBudgetFailures?.length ?? 0;
    const returnedFailures = hotels.filter(h => h.roomsError).length;
    const failed = returnedFailures + resultBudgetFailures;
    const noVerifiedPrice = hotels.length - priced - returnedFailures;
    const attempted = hotels.length + resultBudgetFailures;
    const unattempted = raw.plannedHotels - attempted;
    const paymentCoverage = aggregatePaymentCoverage(query, hotels);
    if (resultBudgetFailures)
        for (const payment of query.payments)
            paymentCoverage[payment].detail = `Partial coverage: ${resultBudgetFailures} attempted hotel result${resultBudgetFailures === 1 ? ' was' : 's were'} omitted because the aggregate result budget was reached. ${paymentCoverage[payment].detail ?? ''}`.trim();
    if (unattempted)
        for (const payment of query.payments)
            paymentCoverage[payment].detail = `Partial coverage: ${unattempted} distance-selected hotel${unattempted === 1 ? ' was' : 's were'} not attempted because the scan stopped for ${raw.stopReason}. ${paymentCoverage[payment].detail ?? ''}`.trim();
    return { query, resolvedDestination: raw.resolvedDestination ?? undefined, capturedAt: new Date(raw.observedAt).toISOString(), hotels, cached,
        coverage: `Hilton catalog ${raw.catalogCount}; ${raw.matchingHotels} matched name/brand; ${raw.plannedHotels} within ${raw.maxDistanceKm} km; ${raw.distanceUnknownHotels} excluded because distance was unknown; ${attempted} attempted; ${priced} priced; ${noVerifiedPrice} returned no verified price; ${failed} failed; ${unattempted} unattempted; scan stopped for ${raw.stopReason}. Every observed matching property inside the boundary was selected. Provider straight-line distances were postfiltered from Hilton's provider-defined destination extent. The provider's 150-row catalog cap${raw.catalogTruncated ? ' was reached, so additional hotels may be omitted' : ' was not reached'}. Room choices are not exhaustive. Prices may change before booking.`,
        paymentCoverage,
        scan: distanceScanProjection('hilton',{ candidateHotels: raw.catalogCount, scannedHotels: attempted, pricedHotels: priced, eligibleHotels: hotels.filter(h => h.offers?.some(o => o.eligibility === 'eligible')).length,
            ranking: query.payments.includes('cash') ? 'cash total within priced set' : query.payments.length === 1 && query.payments[0] === 'points' ? 'points within one loyalty program' : 'native payment alternatives; no price ranking', budgetUnverifiedOffers: hotels.reduce((sum, h) => sum + (h.offers ?? []).filter(o => o.eligibility === 'budget-unverified').length, 0)},
            {catalogHotels: raw.catalogCount, matchingHotels: raw.matchingHotels, withinDistanceHotels: raw.plannedHotels, distanceUnknownHotels: raw.distanceUnknownHotels, selectedHotels: raw.plannedHotels, attemptedHotels: attempted, noVerifiedPriceHotels: noVerifiedPrice, failedHotels: failed, unattemptedHotels: unattempted, stopReason: raw.stopReason, maxDistanceKm: raw.maxDistanceKm, distanceCatalogExtent: 'provider-defined'}) };
}
export function validateHiltonEvidence(evidence: HotelPriceEvidence, query: HotelQuery): void {
    if (evidence.scan.candidateHotels === null || evidence.scan.scannedHotels === null || 'captures' in evidence.scan && evidence.scan.captures !== undefined)
        throw new HotelError('SITE_CHANGED', 'hotel-capture-counts');
    for (const hotel of evidence.hotels)
        for (const offer of hotel.offers) {
            if (offer.marriottRoomPrice || offer.marriottRoomPoints || offer.scope.unit !== 'all_rooms_stay')
                throw new HotelError('SITE_CHANGED', 'normalized-offer');
        }
}
