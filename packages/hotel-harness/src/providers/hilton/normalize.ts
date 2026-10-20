import type { HiltonNativePriceQuote, HiltonNativePriceResult, HiltonNativePriceStrategy } from '../../../../browser-extension/src/hotel/providers/hilton/protocol.js';
import { validHiltonNativePriceResult } from '../../../../browser-extension/src/hotel/providers/hilton/protocol.js';
import { hiltonBookingURL } from './requests.js';
import type { HiltonProfilePriceResult as HiltonPriceResult } from '../../../../browser-extension/src/hotel/providers/hilton/protocol.js';
import { HotelError } from '../../errors.js';
import { aggregatePaymentCoverage, validateOffer } from '../../offers.js';
import { validateOccupancy } from '../../request.js';
import { loyaltyPrograms } from '../../sources.js';
import type { Charge, FeeInformation, HotelOffer, HotelOption, HotelPriceEvidence, HotelQuery, PaymentCoverage, PaymentKind, SearchCriteria } from '../../types.js';
import { retainedCriteria } from '../../request.js';
import { distanceScanProjection, scanUnattempted } from '../../distance-scan.js';
import { validHiltonListing, type HiltonHotelListing, type HiltonListedRate, type HiltonListings } from './listing.js';
import { validHiltonOfferEvidence } from './offer-evidence.js';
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
export function normalizeHiltonNativeOffers(query: HotelQuery, hotel: HotelOption, result: HiltonNativePriceResult, criteria: SearchCriteria = {}, listing?: HiltonHotelListing): HotelOffer[] {
    if (listing !== undefined && !validHiltonListing(listing))
        fail('hilton-listed-rates');
    const listedOf = (payment: PaymentKind, roomTypeCode: string, ratePlanCode: string) => listing?.rates.find(r => r.payment === payment && r.roomTypeCode === roomTypeCode && r.ratePlanCode === ratePlanCode);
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
            sourceLink: hotel.roomLink, capturedAt: hotel.roomsCapturedAt!, cash: nativeCash(quote),
            rateEvidence: { kind: 'hilton-rate', totals: 'verified', rateType: listedOf(quote.payment, room.roomTypeCode, room.ratePlanCode)?.rateType ?? (quote.payment === 'cash' ? 'retail' : 'member') } };
        if (quote.payment !== 'cash')
            offer.points = { program: loyaltyPrograms.hilton, amount: quote.points };
        if (quote.mixed)
            offer.mixed = { mechanism: 'Hilton Points & Money', splitCoverage: 'one-of-multiple', reservationRefundable: quote.cancellation.refundable ?? undefined,
                cashRefundRules: 'Separate cash-component refund terms unverified.', pointsRefundRules: 'Separate points-component refund terms unverified.' };
        validateOffer(offer, query);
        offers.push(offer);
    }
    // Every other listed rate, as listed (Hotels 1.0): room types in native order, then their rates.
    const verified = new Set(offers.map(offer => JSON.stringify([offer.payment, offer.rooms[0]!.code, offer.rateCode])));
    const listed = (listing?.rates ?? []).filter(rate => query.payments.includes(rate.payment) && !verified.has(JSON.stringify([rate.payment, rate.roomTypeCode, rate.ratePlanCode])));
    for (const roomTypeCode of [...new Set(listed.map(rate => rate.roomTypeCode))])
        for (const rate of listed.filter(rate => rate.roomTypeCode === roomTypeCode)) {
            const offer = listedOffer(query, hotel, rate, listing!.cashUnit);
            validateOffer(offer, query);
            offers.push(offer);
        }
    return offers;
}
function listedOffer(query: HotelQuery, hotel: HotelOption, rate: HiltonListedRate, cashUnit: HiltonHotelListing['cashUnit']): HotelOffer {
    const cash = rate.payment === 'cash';
    return { id: JSON.stringify([hotel.code, 'listed', rate.payment, rate.roomTypeCode, rate.ratePlanCode]), payment: rate.payment, rateCode: rate.ratePlanCode, rateName: rate.ratePlanName, productLabel: rate.ratePlanName,
        rooms: [{ code: rate.roomTypeCode, name: rate.roomTypeName, quantity: 1 }],
        scope: { unit: !cash || cashUnit === 'stay' ? 'all_rooms_stay' : cashUnit === 'night' ? 'per_room_night' : 'unverified', checkIn: query.checkIn, checkOut: query.checkOut, occupancy: structuredClone(query.occupancy) },
        cancellation: { refundable: rate.refundable ?? undefined }, sourceLink: hotel.roomLink, capturedAt: hotel.roomsCapturedAt!,
        ...cash ? { cash: { currency: query.currency, amount: rate.amount, taxesIncluded: 'unverified' as const, feesIncluded: 'unverified' as const, mandatoryCharges: 'unverified' as const, charges: [], feeInformation: [] } } : { points: { program: loyaltyPrograms.hilton, amount: rate.amount } },
        rateEvidence: { kind: 'hilton-rate', totals: 'as-listed', rateType: rate.rateType } };
}
/** Room types read, per payment kind, as one coverage sentence. */
function listingCoverage(listing: HiltonHotelListing | undefined): string {
    if (!listing) return 'No listed rates were kept for this hotel.';
    const kinds = (['cash', 'points'] as const).flatMap(kind => listing.roomTypes[kind] ? [`${kind}: ${listing.roomTypes[kind]!.read} of ${listing.roomTypes[kind]!.fit} fit room type(s) read${listing.roomTypes[kind]!.unusable ? ` (${listing.roomTypes[kind]!.unusable} returned an unusable response; unverified)` : ''}`] : []);
    const unread = (['cash', 'points'] as const).some(kind => listing.roomTypes[kind] && listing.roomTypes[kind]!.read + (listing.roomTypes[kind]!.unusable ?? 0) < listing.roomTypes[kind]!.fit);
    return `${listing.rates.length} listed rate(s); ${kinds.join('; ') || 'no room types read'}.${unread ? ' Room types not read within the page\'s pricing window are unverified, not unavailable.' : ''}`;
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
        const detail = [payment === 'cash_points' && quoted ? `One native Points & Money allocation was quoted (${allocationDescription}); other allocations and splits were not checked.` : 'Verified totals for the cheapest rate per strategy across the read fit room types; other rates are as listed.',
            rows.map(row => `${row.strategy}: ${row.status === 'quoted' && !result.quotes.some(quote => quote.strategy === row.strategy) ? 'unverified' : row.status === 'unavailable' ? 'none in examined room types' : row.status}${row.validationReason ? ` (${row.validationReason})` : ''}`).join('; '),
            contractReason ? `The ${payment === 'points' ? 'points' : 'mixed-payment'} totals request could not be verified (${contractReason}); earlier verified quotes were retained.` : undefined,
            failed ? `Native read ended with ${result.status}; coverage is incomplete.` : partial ? 'Other rate availability remains unverified.' : undefined].filter(Boolean).join(' ');
        coverage[payment] = { status, detail, failureCount: failed || contractReason ? 1 : undefined };
    }
    return coverage;
}
export function hiltonResult(query: HotelQuery, raw: HiltonPriceResult, criteria: SearchCriteria, cached = false, listings: HiltonListings = {}): HotelPriceEvidence {
    const hotels: HotelOption[] = raw.hotels.map(h => {
        const hotel: HotelOption = { code: h.code, name: h.name, brand: h.brand, address: h.address, ...(h.distanceKm === null ? {} : { distanceKm: h.distanceKm }), currency: query.currency, offers: [], paymentCoverage: hiltonNativePaymentCoverage(query, h.prices),
            roomLink: hiltonBookingURL(h.code, raw.query), roomsCapturedAt: new Date(raw.observedAt).toISOString(),
            roomsCoverage: `Every rate of every read fit room type, as listed in Hilton's room list; the cheapest rate per strategy (refundable cash, non-refundable cash, points, Points & Money) has a payment-verified total. ${listingCoverage(listings[h.code])} Points & Money appears only as verified (its amounts exist only in payment reads); other mixed-payment allocations and splits were not checked.` };
        hotel.offers = normalizeHiltonNativeOffers(query, hotel, h.prices, criteria, listings[h.code]);
        if (!h.prices.quotes.length && !['complete', 'unavailable'].includes(h.prices.status))
            hotel.roomsError = h.prices.status === 'network-error' && h.prices.phase === 'configuration' && h.prices.requestCount === 0 ? 'rooms page not ready (its pricing configuration did not appear in time); hotel unverified' : h.prices.status + ' at ' + h.prices.phase;
        return hotel;
    });
    const resultBudgetFailures = raw.resultBudgetFailures?.length ?? 0;
    const unattempted = scanUnattempted(raw.scan);
    const paymentCoverage = aggregatePaymentCoverage(query, hotels);
    if (resultBudgetFailures)
        for (const payment of query.payments)
            paymentCoverage[payment].detail = `Partial coverage: ${resultBudgetFailures} attempted hotel result${resultBudgetFailures === 1 ? ' was' : 's were'} omitted because the aggregate result budget was reached. ${paymentCoverage[payment].detail ?? ''}`.trim();
    if (unattempted)
        for (const payment of query.payments)
            paymentCoverage[payment].detail = `Partial coverage: ${unattempted} distance-selected hotel${unattempted === 1 ? ' was' : 's were'} not attempted because the scan stopped for ${raw.scan.attempts.stopReason}. ${paymentCoverage[payment].detail ?? ''}`.trim();
    return { query, criteria:retainedCriteria(criteria), resolvedDestination: raw.resolvedDestination ?? undefined, capturedAt: new Date(raw.observedAt).toISOString(), hotels, cached,
        notes: [
            { code: 'hilton-room-coverage', detail: 'Every rate of every read fit room type is listed. Only the cheapest rate per strategy per hotel has a payment-verified total; every other rate is as listed in Hilton\'s room list (taxes per listed fields; none are listed), never a verified total.' },
            { code: 'price-volatility', detail: 'Prices may change before booking.' },
            ...raw.scan.attempts.stopReason === 'session-lost' ? [{ code: 'hilton-session-lost', detail: `The Hilton session ended mid-search after ${raw.scan.attempts.attempted} attempted hotel${raw.scan.attempts.attempted === 1 ? '' : 's'}. Cash and points prices verified before that point are kept; no cash, points or member prices are claimed after that point (${unattempted} remaining hotel${unattempted === 1 ? '' : 's'} not attempted). You may repeat the search as a new request.` }] : [],
        ],
        paymentCoverage,
        scan: distanceScanProjection('hilton',raw.scan) };
}
export function validateHiltonEvidence(evidence: HotelPriceEvidence, query: HotelQuery): void {
    if (evidence.scan.catalog.extent !== 'provider-defined' || evidence.scan.catalog.hotels < evidence.scan.catalog.withinDistance)
        throw new HotelError('SITE_CHANGED', 'hotel-capture-counts');
    for (const hotel of evidence.hotels)
        for (const offer of hotel.offers) {
            // Only an as-listed rate may lack the stay scope; a verified total always covers the stay.
            if (!validHiltonOfferEvidence(offer) || offer.rateEvidence?.totals !== 'as-listed' && offer.scope.unit !== 'all_rooms_stay')
                throw new HotelError('SITE_CHANGED', 'normalized-offer');
        }
}
