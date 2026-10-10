import { hotelDisplayOrder, hotelName, projectedHotels } from './hotel-display.js';
import { HotelError } from './errors.js';
import { refuseManagedHotelBrowser } from './ordinary-only.js';
import { hotelProvider } from './providers/index.js';
import { validateCommonResult } from './result.js';
import { budgetUnverifiedLine, renderOffers } from './offers.js';
import { occupancyLabel, validateCriteria, validateQuery } from './request.js';
import type { HotelOption, HotelQuery, HotelResult, ScanCoverage, SearchCriteria } from './types.js';
export { validateQuery } from './request.js';
export type { HotelOption, HotelQuery, HotelResult } from './types.js';
export function validateHotelResult(value: unknown, query: HotelQuery): asserts value is HotelResult {
    validateCommonResult(value, query);
    hotelProvider(query.source).validateEvidence(value, query);
}
export function filterHotels(result: HotelResult, filters: {
    name?: string;
    brand?: string;
    limit?: number;
}): HotelOption[] {
    return hotelDisplayOrder(result, filters);
}
export function renderScanCoverage(scan:ScanCoverage):string {
    if(scan.catalogHotels===undefined)return `${scan.candidateHotels??'unknown'} candidates / ${scan.scannedHotels??'unknown'} scanned / ${scan.pricedHotels} priced${scan.truncated?' / scan truncated':''}`;
    const provider=scan.distanceScope==='marriott-only'?'Marriott':scan.distanceScope==='hilton-only'?'Hilton':'IHG';
    const extent=scan.distanceCatalogExtent==='requested-radius'?'Catalog request used the requested radius.':scan.distanceCatalogExtent==='provider-pagination'?'Provider Distance order and contiguous pagination were validated; scanning stopped only after the boundary was crossed on a complete page or terminal pagination was proven.':'Provider supplied an opaque destination extent; returned rows were postfiltered, but other in-boundary properties may be omitted.';
    const cap=scan.distanceScope==='ihg-only'?120:scan.distanceScope==='hilton-only'?150:null;
    const capText=cap===null?'':` Provider ${cap}-row catalog cap${scan.catalogHotels===cap?' reached; additional hotels may be omitted':' not reached'}.`;
    return `Catalog ${scan.catalogHotels}; matching ${scan.matchingHotels}; within boundary ${scan.withinDistanceHotels}; distance unknown ${scan.distanceUnknownHotels}; selected ${scan.selectedHotels}; attempted ${scan.attemptedHotels}; priced ${scan.pricedHotels}; no verified price ${scan.noVerifiedPriceHotels}; failed ${scan.failedHotels}; unattempted ${scan.unattemptedHotels}; scan stop ${scan.stopReason}. Boundary ${scan.maxDistanceKm} km; provider straight-line distance from resolved destination; ${provider} only. Every observed matching property inside the boundary was selected. ${extent}${capText}`;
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
        `${result.cached ? 'Cached' : 'Live'} hotel list ${result.capturedAt} | ${rows.length} shown of ${result.hotels.length} returned`, result.coverage
    ];
    lines.push('Scan: '+renderScanCoverage(result.scan));
    lines.push(`Account: ${result.accountProvenance.profile}; ${result.cached ? 'previous capture verified for this account; no fresh identity check' : result.accountProvenance.method === 'same-source-identity-proof' ? 'identity verified before and after retrieval' : 'identity verified during retrieval'}; member-rate eligibility unverified.`);
    lines.push('Payments: ' + Object.entries(result.paymentCoverage).map(([kind, coverage]) => `${kind} ${coverage.status}${coverage.detail ? ' (' + coverage.detail + ')' : ''}`).join('; '));
    for (const hotel of rows) {
        lines.push(`\n${hotelName(hotel)} (${hotel.code}) | ${hotel.roomsCached ? 'Cached' : 'Live'} quotes ${hotel.roomsCapturedAt}`);
        lines.push(...renderOffers(hotel.offers, '  '));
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
    if(options.scanLimit!==undefined)throw new HotelError('INVALID_SEARCH','scan-limit-unsupported');
    const provider = hotelProvider(query.source);
    provider.assertQuerySupported(query);
    const { signal, headed, background, refresh, ...criteria } = options;
    const result = await provider.search(query, criteria, { signal, refresh });
    validateHotelResult(result, query);
    return result;
}
