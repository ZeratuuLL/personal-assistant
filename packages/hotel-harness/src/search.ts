import { hotelName, projectedHotels } from './hotel-display.js';
import { HotelError } from './errors.js';
import { hotelProvider } from './providers/index.js';
import { validateCommonResult } from './result.js';
import { budgetUnverifiedLine, rankEligibleOffers, renderOffer, renderOffers } from './offers.js';
import { offerEvidenceHooks } from './provider-definitions.js';
import { occupancyLabel, validateCriteria, validateQuery } from './request.js';
import type { HotelOption, HotelQuery, HotelResult, ScanCoverage, SearchCriteria } from './types.js';
import { distanceScanSummary,scanBudgetUnverified } from './distance-scan.js';
import type {InvocationAuth} from './connector/recovery.js';
export { validateQuery } from './request.js';
export type { HotelOption, HotelQuery, HotelResult } from './types.js';
export function validateHotelResult(value: unknown, query: HotelQuery): asserts value is HotelResult {
    validateCommonResult(value, query);
    for (const hotel of value.hotels) for (const offer of hotel.offers) if (!offerEvidenceHooks[query.source].valid(offer)) throw new HotelError('SITE_CHANGED', 'normalized-offer');
    hotelProvider(query.source).validateEvidence(value, query);
}
export function hotelQuoteCapture(hotel:HotelOption,cached:boolean):string {
    return hotel.offers.length?`${cached?'Cached':'Live'} quotes ${hotel.roomsCapturedAt}`:'No verified offers captured; availability remains unverified';
}
export function renderScanCoverage(scan:ScanCoverage,source:HotelQuery['source']):string {
    return distanceScanSummary(scan,source);
}
// Apply display limits without mutating the complete result or its cache.
export function hotelJSON(result: HotelResult, filters: {
    name?: string;
    brand?: string;
    limit?: number;
    roomLimit?: number;
} = {}) {
    const hotels = projectedHotels(result, filters);
    return { ...result, totalHotelsReturned: result.hotels.length, hotels, partialFailures: result.hotels.filter(hotel => hotel.roomsError).map(hotel => ({ code: hotel.code, name: hotel.name, error: hotel.roomsError, paymentCoverage: hotel.paymentCoverage })) };
}
export function renderHotels(result: HotelResult, filters: {
    name?: string;
    brand?: string;
    limit?: number;
    roomLimit?: number;
}): string {
    const rows = projectedHotels(result, filters);
    const lines = [
        `${hotelProvider(result.query.source).label} | ${result.resolvedDestination ?? result.query.destination} | ${result.query.checkIn} → ${result.query.checkOut} | ${occupancyLabel(result.query.occupancy)}`,
        `${result.cached ? 'Cached' : 'Live'} hotel list ${result.capturedAt} | ${rows.length} shown of ${result.hotels.length} returned`
    ];
    lines.push('Scan: '+distanceScanSummary(result.scan,result.query.source));
    lines.push(...result.notes.map(note=>`${note.code}: ${note.detail}`));
    lines.push(`Profile ${result.accountProvenance.profile}; ${result.cached ? 'current session verified; historical profile capture' : result.accountProvenance.method === 'same-source-session-proof' ? 'session verified before and after retrieval' : 'session verified during retrieval'}; member-rate eligibility unverified.`);
    lines.push('Payments: ' + Object.entries(result.paymentCoverage).map(([kind, coverage]) => `${kind} ${coverage.status}${coverage.detail ? ' (' + coverage.detail + ')' : ''}`).join('; '));
    const hook = offerEvidenceHooks[result.query.source];
    for (const hotel of rows) {
        lines.push(`\n${hotelName(hotel)} (${hotel.code}) | ${hotelQuoteCapture(hotel,result.cached)}`);
        if (hook.roomTypes) lines.push(...renderRoomTypes(result, hotel, filters.roomLimit));
        else lines.push(...renderOffers(hotel.offers, '  ',hook.present));
        // Per-hotel coverage, including strategy gaps behind an overall available payment.
        const own = Object.entries(hotel.paymentCoverage).filter(([, coverage]) => coverage.status !== 'not-requested' && (coverage.status !== 'available' || coverage.detail));
        if (own.length)
            lines.push('  Payments for this hotel: ' + own.map(([kind, coverage]) => `${kind} ${coverage.status}${coverage.detail ? ' (' + coverage.detail + ')' : ''}`).join('; '));
        if (hotel.roomsCoverage)
            lines.push(hotel.roomsCoverage);
        if (hotel.roomLink)
            lines.push('Reference: ' + hotel.roomLink);
    }
    const failed = result.hotels.filter(hotel => hotel.roomsError);
    if (failed.length)
        lines.push('Partial failures: ' + failed.map(hotel => `${hotelName(hotel)}: ${hotel.roomsError}`).join('; '));
    const budgetUnverified=scanBudgetUnverified(result.scan,result.hotels,result.criteria);
    if (budgetUnverified) lines.push(budgetUnverifiedLine(budgetUnverified));
    if (!rows.length)
        lines.push('No verified offers meet the requested criteria within this scan; this is not proof of no hotel availability.');
    return lines.join('\n');
}
/** A provider listing every room type and rate: by default the cheapest stay offer per requested payment
 * (one line each) and the listing's size; with `roomLimit`, that many room types (cheapest first), each
 * with every one of its rates. */
function renderRoomTypes(result: HotelResult, hotel: ReturnType<typeof projectedHotels>[number], roomLimit: number | undefined): string[] {
    const present = offerEvidenceHooks[result.query.source].present, all = result.hotels.find(value => value.code === hotel.code)?.offers ?? hotel.offers;
    type Offer = HotelOption['offers'][number];
    const room = (offer: Offer) => offer.rooms.map(r => r.name).join(' + ') || offer.productLabel;
    // The displayed stay amount in its own payment (cash total, else the quoted cash amount; points).
    const amount = (offer: Offer) => offer.scope.unit !== 'all_rooms_stay' ? Infinity : offer.payment === 'points' ? offer.points?.amount ?? Infinity : offer.cash?.total ?? offer.cash?.amount ?? Infinity;
    const byPayment = (a: Offer, b: Offer) => result.query.payments.indexOf(a.payment) - result.query.payments.indexOf(b.payment) || amount(a) - amount(b);
    const eligible = rankEligibleOffers(all, result.query, result.criteria).sort(byPayment);
    if (roomLimit === undefined) {
        const lines: string[] = [];
        for (const payment of result.query.payments) {
            const cheapest = eligible.filter(offer => offer.payment === payment)[0];
            if (cheapest) lines.push(`  Cheapest ${payment}: ` + renderOffer(cheapest, '', true, present).split('\n')[0]);
        }
        const types = new Set(eligible.filter(offer => offer.rooms.length).map(room));
        if (eligible.length > lines.length) lines.push(`  ${eligible.length} offer(s) across ${types.size} room type(s); --room-limit N lists room types and every rate.`);
        return lines;
    }
    // Room types cheapest first, each with every rate; offers without a room (a nightly-from headline) follow.
    const order = [...new Set(eligible.filter(offer => offer.rooms.length).map(room))].slice(0, roomLimit);
    return [...order.flatMap(name => {
        const rates = eligible.filter(offer => offer.rooms.length && room(offer) === name);
        return [`  Room type: ${name} (${rates.length} rate${rates.length === 1 ? '' : 's'})`, ...renderOffers(rates, '    ', present)];
    }), ...renderOffers(eligible.filter(offer => !offer.rooms.length), '  ', present)];
}
export async function searchHotels(query: HotelQuery, options: SearchCriteria & {
    refresh?: boolean;
    signal?: AbortSignal;
    invocation?: InvocationAuth;
} = {}): Promise<HotelResult> {
    validateQuery(query);
    validateCriteria(options);
    const provider = hotelProvider(query.source);
    provider.assertQuerySupported(query);
    const { signal, refresh, invocation, ...criteria } = options;
    const result = await provider.search(query, criteria, { signal, refresh, invocation });
    validateHotelResult(result, query);
    return result;
}
