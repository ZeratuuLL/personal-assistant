import { hotelDisplayOrder, hotelName } from './hotel-display.js';
import { refuseManagedHotelBrowser } from './ordinary-only.js';
import { hotelProvider } from './providers/index.js';
import { validateHotelResult as validateCommonResult } from './result.js';
import { budgetUnverifiedLine, projectOffers, rankEligibleOffers, renderOffers } from './offers.js';
import { occupancyLabel, validateCriteria, validateQuery } from './request.js';
import type { HotelOption, HotelQuery, HotelResult, SearchCriteria } from './types.js';
export { validateQuery } from './request.js';
export type { HotelOption, HotelQuery, HotelResult } from './types.js';
export function validateHotelResult(value: unknown, query: HotelQuery): asserts value is HotelResult {
    validateCommonResult(value, query);
    hotelProvider(query.source).validateEvidence(value, query);
}
export function assertProviderQuerySupported(query: HotelQuery): void { hotelProvider(query.source).assertQuerySupported(query); }
export function filterHotels(result: HotelResult, filters: {
    name?: string;
    brand?: string;
    limit?: number;
}): HotelOption[] {
    return hotelDisplayOrder(result, filters);
}
// Apply display limits without mutating the complete result or its cache.
export function hotelJSON(result: HotelResult, filters: {
    name?: string;
    brand?: string;
    limit?: number;
    roomLimit?: number;
} = {}) {
    const hotels = filterHotels(result, { ...filters, limit: filters.limit ?? 3 }).map(hotel => projectHotel(hotel, result.query, filters.roomLimit ?? 3));
    return { ...result, totalHotelsReturned: result.hotels.length, hotels, partialFailures: result.hotels.filter(hotel => hotel.roomsError).map(hotel => ({ code: hotel.code, name: hotel.name, error: hotel.roomsError, paymentCoverage: hotel.paymentCoverage })) };
}
function projectHotel(hotel: HotelOption, query: HotelQuery, roomLimit: number): HotelOption & {
    totalRoomTypesReturned: number;
    totalOffersReturned: number;
    offers: NonNullable<HotelOption['offers']>;
} {
    const rest = hotel;
    const eligible = rankEligibleOffers(hotel.offers, query);
    return { ...rest, totalRoomTypesReturned: new Set(hotel.offers.flatMap(offer => offer.rooms.map(room => room.code))).size, totalOffersReturned: eligible.length, offers: projectOffers(eligible, query, roomLimit) };
}
export function renderHotels(result: HotelResult, filters: {
    name?: string;
    brand?: string;
    limit?: number;
    roomLimit?: number;
}): string {
    const rows = filterHotels(result, { ...filters, limit: filters.limit ?? 3 });
    const lines = [
        `${hotelProvider(result.query.source).label} | ${result.resolvedDestination ?? result.query.destination} | ${result.query.checkIn} → ${result.query.checkOut} | ${occupancyLabel(result.query.occupancy)}`,
        `${result.cached ? 'Cached' : 'Live'} hotel list ${result.capturedAt} | ${rows.length} shown of ${result.hotels.length} returned`, result.coverage
    ];
    lines.push(`Account: ${result.accountProvenance.profile}; ${result.cached ? 'previous capture verified for this account; no fresh identity check' : result.accountProvenance.method === 'same-source-identity-proof' ? 'identity verified before and after retrieval' : 'identity verified during retrieval'}; member-rate eligibility unverified.`);
    lines.push('Payments: ' + Object.entries(result.paymentCoverage).map(([kind, coverage]) => `${kind} ${coverage.status}${coverage.detail ? ' (' + coverage.detail + ')' : ''}`).join('; '));
    for (const hotel of rows) {
        lines.push(`\n${hotelName(hotel)} (${hotel.code}) | ${hotel.roomsCached ? 'Cached' : 'Live'} quotes ${hotel.roomsCapturedAt}`);
        lines.push(...renderOffers(projectHotel(hotel, result.query, filters.roomLimit ?? 3).offers, '  '));
        // Per-hotel coverage, including strategy gaps behind an overall available payment.
        const own = Object.entries(hotel.paymentCoverage).filter(([, coverage]) => coverage.status !== 'not-requested' && (coverage.status !== 'available' || coverage.detail));
        if (own.length)
            lines.push('  Payments for this hotel: ' + own.map(([kind, coverage]) => `${kind} ${coverage.status}${coverage.detail ? ' (' + coverage.detail + ')' : ''}`).join('; '));
        if (hotel.roomsCoverage)
            lines.push(hotel.roomsCoverage);
        if (hotel.roomLink)
            lines.push((result.query.source === 'marriott' ? 'Reference: ' : '') + hotel.roomLink);
    }
    const failed = result.hotels.filter(hotel => hotel.roomsError);
    if (failed.length)
        lines.push('Partial failures: ' + failed.map(hotel => `${hotelName(hotel)}: ${hotel.roomsError}`).join('; '));
    if (result.scan.budgetUnverifiedOffers)
        lines.push(budgetUnverifiedLine(result.scan.budgetUnverifiedOffers));
    if (!rows.length)
        lines.push('No verified offers meet the requested criteria within this scan; this is not proof of no hotel availability.');
    return lines.join('\n');
}
export async function searchHotels(query: HotelQuery, options: SearchCriteria & {
    headed?: boolean;
    background?: boolean;
    refresh?: boolean;
    signal?: AbortSignal;
} = {}): Promise<HotelResult> {
    if (options.headed !== undefined || options.background !== undefined)
        refuseManagedHotelBrowser('hotel-search');
    validateQuery(query);
    validateCriteria(options);
    const provider = hotelProvider(query.source);
    provider.assertQuerySupported(query);
    const { signal, headed, background, refresh, ...criteria } = options;
    const result = await provider.search(query, criteria, { signal, headed, background, refresh });
    validateHotelResult(result, query);
    return result;
}
