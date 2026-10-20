import { hotelName, projectedHotels } from './hotel-display.js';
import { HotelError } from './errors.js';
import { hotelProvider } from './providers/index.js';
import { validateCommonResult } from './result.js';
import { budgetUnverifiedLine, renderOffers } from './offers.js';
import { offerEvidenceHooks,type OfferEvidenceHook } from './provider-definitions.js';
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
    allRates?: boolean;
} = {}) {
    const hotels = projectedHotels(result, filters);
    return { ...result, totalHotelsReturned: result.hotels.length, hotels, partialFailures: result.hotels.filter(hotel => hotel.roomsError).map(hotel => ({ code: hotel.code, name: hotel.name, error: hotel.roomsError, paymentCoverage: hotel.paymentCoverage })) };
}
export function renderHotels(result: HotelResult, filters: {
    name?: string;
    brand?: string;
    limit?: number;
    roomLimit?: number;
    /** List every eligible rate, grouped by room type, instead of the default summary. */
    allRates?: boolean;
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
    for (const hotel of rows) {
        lines.push(`\n${hotelName(hotel)} (${hotel.code}) | ${hotelQuoteCapture(hotel,result.cached)}`);
        if (filters.allRates)
            for (const code of [...new Set(hotel.offers.map(offer => offer.rooms[0]?.code ?? ''))]) {
                const group = hotel.offers.filter(offer => (offer.rooms[0]?.code ?? '') === code);
                lines.push(`  ${group[0]!.rooms[0]?.name ?? group[0]!.productLabel}: ${group.length} rate(s)`);
                lines.push(...renderOffers(group, '    ',offerEvidenceHooks[result.query.source].present));
            }
        else {
            lines.push(...renderOffers(hotel.offers, '  ',offerEvidenceHooks[result.query.source].present));
            if ((offerEvidenceHooks[result.query.source] as OfferEvidenceHook).summary && hotel.totalOffersReturned > hotel.offers.length)
                lines.push(`  ${hotel.totalOffersReturned - hotel.offers.length} more rate(s) across ${hotel.totalRoomTypesReturned} room type(s); --all-rates lists every room type and rate.`);
        }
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
