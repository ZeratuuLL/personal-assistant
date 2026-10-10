import { HotelError } from './errors.js';
import { validateOffer } from './offers.js';
import type { HotelPriceEvidence, HotelQuery, HotelResult, PaymentCoverage } from './types.js';
export function queryIdentity(query: HotelQuery): string {
    return JSON.stringify([
        query.source, query.profile, query.destination, query.checkIn, query.checkOut,
        query.occupancy, query.currency, [...query.payments].sort(),
    ]);
}
const fail = (step = 'hotel-result'): never => { throw new HotelError('SITE_CHANGED', step); };
function validateCoverage(coverage: PaymentCoverage): void {
    if (!coverage || Object.keys(coverage).length !== 3)
        fail();
    for (const kind of ['cash', 'points', 'cash_points'] as const) {
        const row = coverage[kind];
        if (!row ||
            !['available', 'checked-unavailable', 'unsupported', 'unverified', 'error', 'not-requested'].includes(row.status) ||
            row.detail !== undefined && typeof row.detail !== 'string' ||
            row.failureCount !== undefined && (!Number.isSafeInteger(row.failureCount) ||
            row.failureCount < 0))
            fail();
    }
}
export function validatePriceEvidence(result: HotelPriceEvidence, query: HotelQuery): void {
    if (!result || ['version', 'accountContext', 'accountProvenance', 'rateAudience'].some(key => Object.hasOwn(result, key)))
        fail('hotel-price-evidence');
    validatePriceShape(result, query);
}
function validatePriceShape(result: HotelPriceEvidence, query: HotelQuery): void {
    if (!result ||
        Object.keys(result).some(key => !['query', 'resolvedDestination', 'capturedAt', 'hotels', 'coverage', 'cached', 'scan', 'paymentCoverage', 'version', 'accountContext', 'accountProvenance', 'rateAudience'].includes(key)) ||
        !result.query ||
        !Array.isArray(result.query.payments) ||
        queryIdentity(result.query) !== queryIdentity(query) ||
        !Array.isArray(result.hotels) ||
        typeof result.capturedAt !== 'string' ||
        !Number.isFinite(Date.parse(result.capturedAt)) ||
        typeof result.coverage !== 'string' ||
        typeof result.cached !== 'boolean')
        fail();
    validateCoverage(result.paymentCoverage);
    const seen = new Set<string>();
    for (const hotel of result.hotels) {
        if (!hotel ||
            typeof hotel.code !== 'string' ||
            !hotel.code ||
            seen.has(hotel.code) ||
            typeof hotel.name !== 'string' ||
            typeof hotel.brand !== 'string' ||
            !/^(?:[A-Z]{3}|unknown)$/.test(hotel.currency) ||
            hotel.priceBasis !== 'unverified' ||
            !Array.isArray(hotel.offers) ||
            Object.hasOwn(hotel, 'rooms'))
            fail();
        seen.add(hotel.code);
        validateCoverage(hotel.paymentCoverage);
        const ids = new Set<string>();
        for (const offer of hotel.offers) {
            validateOffer(offer, query);
            if (!query.payments.includes(offer.payment) || ids.has(offer.id))
                fail();
            ids.add(offer.id);
        }
    }
    const scan = result.scan;
    if (!scan ||
        Object.hasOwn(scan, 'unavailableHotels') ||
        !['cash total within priced set', 'points within one loyalty program', 'native payment alternatives; no price ranking'].includes(scan.ranking) ||
        typeof scan.truncated !== 'boolean')
        fail('hotel-capture-counts');
    for (const key of ['candidateHotels', 'scannedHotels', 'pricedHotels', 'eligibleHotels', 'budgetUnverifiedOffers'] as const) {
        const value = scan[key];
        if (value === null && (key === 'candidateHotels' || key === 'scannedHotels'))
            continue;
        if (!Number.isSafeInteger(value) || value! < 0)
            fail('hotel-capture-counts');
    }
    const distanceCoverageKeys = ['catalogHotels', 'matchingHotels', 'withinDistanceHotels', 'distanceUnknownHotels', 'selectedHotels', 'attemptedHotels', 'noVerifiedPriceHotels', 'failedHotels', 'unattemptedHotels', 'stopReason', 'maxDistanceKm', 'distanceBasis', 'distanceScope', 'distanceCatalogExtent'] as const;
    const hasDistanceCoverage = distanceCoverageKeys.some(key => Object.hasOwn(scan, key));
    if (query.source === 'ihg' || query.source === 'hilton') {
        if (Object.hasOwn(scan, 'scanLimit') || Object.hasOwn(scan,'publicPricedHotels') || distanceCoverageKeys.some(key => !Object.hasOwn(scan, key)))
            fail('hotel-capture-counts');
        const counts = [scan.catalogHotels, scan.matchingHotels, scan.withinDistanceHotels, scan.distanceUnknownHotels, scan.selectedHotels, scan.attemptedHotels, scan.noVerifiedPriceHotels, scan.failedHotels, scan.unattemptedHotels];
        const cap = query.source === 'ihg' ? 120 : 150;
        const scope = query.source === 'ihg' ? 'ihg-only' : 'hilton-only';
        if (counts.some(value => !Number.isSafeInteger(value) || Number(value) < 0) ||
            scan.distanceBasis !== 'provider-straight-line-from-resolved-destination' || scan.distanceScope !== scope || !['requested-radius', 'provider-defined'].includes(scan.distanceCatalogExtent!) ||
            typeof scan.maxDistanceKm !== 'number' || !Number.isFinite(scan.maxDistanceKm) || scan.maxDistanceKm <= 0 || scan.maxDistanceKm > 160.9344 ||
            scan.candidateHotels !== scan.catalogHotels || scan.scannedHotels !== scan.attemptedHotels ||
            scan.catalogHotels! > cap || scan.matchingHotels! > scan.catalogHotels! || scan.distanceUnknownHotels! > scan.matchingHotels! ||
            scan.withinDistanceHotels! > scan.matchingHotels! - scan.distanceUnknownHotels! || scan.selectedHotels !== scan.withinDistanceHotels ||
            scan.attemptedHotels! > scan.selectedHotels! || scan.pricedHotels + scan.noVerifiedPriceHotels! + scan.failedHotels! !== scan.attemptedHotels ||
            scan.unattemptedHotels !== scan.withinDistanceHotels! - scan.attemptedHotels! || scan.truncated !== (scan.catalogHotels === cap || scan.distanceCatalogExtent === 'provider-defined' || scan.unattemptedHotels! > 0) ||
            !['completed', 'time-budget', 'result-budget', 'provider-failure', 'access-denied', 'rate-limited', 'network-error', 'site-changed', 'query-unverified', 'cancelled'].includes(scan.stopReason!) || (scan.unattemptedHotels === 0) !== (scan.stopReason === 'completed') ||
            scan.unattemptedHotels! > 0 && query.payments.some(payment => !result.paymentCoverage[payment].detail?.startsWith('Partial coverage:')) ||
            result.hotels.some(hotel => typeof hotel.distanceKm !== 'number' || !Number.isFinite(hotel.distanceKm) || hotel.distanceKm < 0 || hotel.distanceKm > scan.maxDistanceKm!))
            fail('hotel-capture-counts');
    }
    else if(query.source==='marriott'){
        if(Object.hasOwn(scan,'scanLimit')||distanceCoverageKeys.some(key=>!Object.hasOwn(scan,key))||!Object.hasOwn(scan,'publicPricedHotels'))fail('hotel-capture-counts');
        const counts=[scan.catalogHotels,scan.matchingHotels,scan.withinDistanceHotels,scan.distanceUnknownHotels,scan.selectedHotels,scan.attemptedHotels,scan.publicPricedHotels,scan.noVerifiedPriceHotels,scan.failedHotels,scan.unattemptedHotels];
        if(counts.some(value=>!Number.isSafeInteger(value)||Number(value)<0)||scan.distanceBasis!=='provider-straight-line-from-resolved-destination'||scan.distanceScope!=='marriott-only'||scan.distanceCatalogExtent!=='provider-pagination'||typeof scan.maxDistanceKm!=='number'||!Number.isFinite(scan.maxDistanceKm)||scan.maxDistanceKm<=0||scan.maxDistanceKm>80.4672||
            scan.candidateHotels!==scan.catalogHotels||scan.scannedHotels!==scan.attemptedHotels||scan.matchingHotels!>scan.catalogHotels!||scan.distanceUnknownHotels!>scan.matchingHotels!||scan.withinDistanceHotels!>scan.matchingHotels!-scan.distanceUnknownHotels!||scan.selectedHotels!==scan.withinDistanceHotels||scan.publicPricedHotels!>scan.selectedHotels!||scan.attemptedHotels!>scan.selectedHotels!||scan.noVerifiedPriceHotels!+scan.failedHotels!>scan.attemptedHotels!||scan.unattemptedHotels!==scan.selectedHotels!-scan.attemptedHotels!||(query.payments.includes('cash')?scan.publicPricedHotels!==result.hotels.filter(hotel=>hotel.offers.some(offer=>offer.productLabel==='Public nightly-from cash'&&offer.scope.unit==='per_room_night')).length:result.hotels.length>scan.selectedHotels!)||
            !['completed','time-budget','result-budget','access-denied','rate-limited','network-error','site-changed','query-unverified','cancelled'].includes(scan.stopReason!)||(scan.unattemptedHotels===0)!==(scan.stopReason==='completed')||scan.truncated!==(scan.stopReason!=='completed'||scan.unattemptedHotels!>0)||scan.unattemptedHotels!>0&&query.payments.some(payment=>!result.paymentCoverage[payment].detail?.startsWith('Partial coverage:'))||result.hotels.some(hotel=>typeof hotel.distanceKm!=='number'||!Number.isFinite(hotel.distanceKm)||hotel.distanceKm<0||hotel.distanceKm>scan.maxDistanceKm!))fail('hotel-capture-counts');
    }
    else if (hasDistanceCoverage || Object.hasOwn(scan,'publicPricedHotels') || Object.hasOwn(scan,'scanLimit'))
        fail('hotel-capture-counts');
    const representedHotels=hasDistanceCoverage?scan.selectedHotels:scan.scannedHotels;
    if (representedHotels !== null && representedHotels !== undefined && (representedHotels < result.hotels.length ||
        scan.candidateHotels !== null && scan.scannedHotels !== null && scan.candidateHotels < scan.scannedHotels) ||
        scan.budgetUnverifiedOffers !== result.hotels.reduce((count, hotel) => count + hotel.offers.filter(offer => offer.eligibility === 'budget-unverified').length, 0))
        fail('hotel-capture-counts');
    if (scan.pricedHotels !== result.hotels.filter(h => h.offers.length).length ||
        scan.eligibleHotels !== result.hotels.filter(h => h.offers.some(o => o.eligibility === 'eligible')).length)
        fail('hotel-capture-counts');
}
export function validateCommonResult(value: unknown, query: HotelQuery): asserts value is HotelResult {
    const result = value as HotelResult;
    if (!result || result.version !== 7 || result.accountContext !== 'identity-verified' || result.rateAudience !== 'unverified')
        fail('hotel-account-attestation');
    const proof = result.accountProvenance;
    if (!proof || proof.source !== query.source || proof.profile !== query.profile)
        fail('hotel-account-attestation');
    if (proof.method === 'same-source-identity-proof') {
        if (proof.source !== 'marriott')
            fail('hotel-account-attestation');
    }
    else if (Object.keys(proof).sort().join(',') !== 'capturedAt,method,profile,source' ||
        query.source === 'marriott' ||
        proof.capturedAt !== result.capturedAt ||
        proof.method !== (result.cached ? 'account-bound-historical-capture' : 'in-operation-identity-proof') ||
        result.cached && query.source !== 'hilton')
        fail('hotel-account-attestation');
    validatePriceShape(result, query);
}
