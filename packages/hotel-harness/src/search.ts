import { completeProjectedHotels, hotelName, hotelProjectionDisclosure, projectedHotels, summaryHotels } from './hotel-display.js';
import { HotelError } from './errors.js';
import { hotelProvider } from './providers/index.js';
import { validateCommonResult } from './result.js';
import { budgetUnverifiedLine, renderOffers, renderOffersByRoom } from './offers.js';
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
    const ihg=result.query.source === 'ihg',hotels = ihg ? completeProjectedHotels(result, filters) : projectedHotels(result, filters);
    return { ...result, totalHotelsReturned: result.hotels.length, ...(ihg?{hotelProjection:hotelProjectionDisclosure(result, filters, hotels.length)}:{}), hotels, partialFailures: result.hotels.filter(hotel => hotel.roomsError).map(hotel => ({ code: hotel.code, name: hotel.name, error: hotel.roomsError, paymentCoverage: hotel.paymentCoverage })) };
}
export function renderHotels(result: HotelResult, filters: {
    name?: string;
    brand?: string;
    limit?: number;
    roomLimit?: number;
}): string {
    const detailedIhg = result.query.source === 'ihg' && filters.roomLimit !== undefined;
    const rows = result.query.source === 'ihg' ? detailedIhg ? projectedHotels(result, filters) : summaryHotels(result, filters) : projectedHotels(result, filters);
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
        if (result.query.source === 'ihg' && !detailedIhg && hotel.totalOffersReturned > hotel.totalOffersShown)
            lines.push(`  Showing the cheapest eligible quote per requested payment (${hotel.totalOffersShown} of ${hotel.totalOffersReturned} eligible quotes). Use --json for all eligible IHG quotes in displayed hotels.`);
        lines.push(...(detailedIhg ? renderOffersByRoom(hotel.offers, '  ',offerEvidenceHooks[result.query.source].present) : renderOffers(hotel.offers, '  ',offerEvidenceHooks[result.query.source].present)));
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
