import { hotelCapabilities } from '../../sources.js';
import { createHotelHost,HotelHostError,type HotelHost } from '../../../../browser-extension/src/hotel/host.js';
import { marriottPublicPricesMatch,marriottPublicStaticShell,type MarriottPublicPriceRequest,type MarriottPublicPriceResult } from '../../../../browser-extension/src/hotel/providers/marriott/protocol.js';
import { hotelBrowserError } from '../../browser-connection.js';
import { HotelError } from '../../errors.js';
import { validateCriteria } from '../../request.js';
import { defaultMarriottMaxDistanceKm,marriottMaxDistanceKm } from '../../request.js';
import type { HotelPriceEvidence,HotelQuery,HotelResult,SearchCriteria } from '../../types.js';
import type { HotelProvider } from '../provider.js';
import { marriottAccount,withVerifiedMarriottAccount } from './account.js';
import { attestHotelResult,validateMarriottEvidence } from './evidence.js';
import { assertMarriottPublicQuery,normalizeMarriottPublicPrices } from './normalize.js';
// Raw readers consume the connection already locked and verified by the account
// connector. They never acquire locks or substitute another browser profile.
async function readMarriottPrices(query: HotelQuery, criteria: SearchCriteria, dependencies: {
    connection: Parameters<typeof createHotelHost>[0];
    signal: AbortSignal;
    hostFactory?: typeof createHotelHost;
}): Promise<HotelPriceEvidence> {
    const { connection, signal } = dependencies;
    if (signal.aborted)
        throw new HotelError('HOTEL_SEARCH_CANCELLED');
    try {
        // Either path reaches the first verified hotel's own rate page after proven cash.
        // Read the room page's own points mode only when points are requested.
        let request: MarriottPublicPriceRequest = { source: 'marriott', profile: query.profile, action: 'search-public-prices-direct-v1', query: { destination: query.destination, checkIn: query.checkIn, checkOut: query.checkOut, adults: query.occupancy[0]!.adults }, maxDistanceKm:criteria.maxDistanceKm??defaultMarriottMaxDistanceKm,name:criteria.name??null,brand:criteria.brand??null, rates: true, ...(query.payments.includes('points') ? { roomPoints: true as const } : {}) };
        let host: HotelHost | undefined, response: MarriottPublicPriceResult, directStaticShell: MarriottPublicPriceResult | undefined;
        let directRetry: 'ready' | 'static-shell' | MarriottPublicPriceResult['status'] | undefined;
        try {
            host = await (dependencies.hostFactory ?? createHotelHost)(connection);
            await host.wait(signal);
            response = await host.marriottPublicPrices(request, signal);
            if (!marriottPublicPricesMatch(response, request))
                throw new HotelError('UNEXPECTED_RESPONSE');
            if (response.status !== 'ready' && response.page !== null && marriottPublicStaticShell(response.page)) {
                if (signal.aborted)
                    throw new HotelError('HOTEL_SEARCH_CANCELLED');
                response = await host.marriottPublicPrices(request, signal);
                if (!marriottPublicPricesMatch(response, request))
                    throw new HotelError('UNEXPECTED_RESPONSE');
                directRetry = response.status === 'ready' ? 'ready' : response.page !== null && marriottPublicStaticShell(response.page) ? 'static-shell' : response.status;
            }
            if (directRetry === 'static-shell') {
                directStaticShell = response;
                // The home-form fallback keeps `rates`/`roomPoints`: they run on its own verified cash
                // document.
                request = { ...request, action: 'search-public-prices-v1' };
                response = await host.marriottPublicPrices(request, signal);
            }
        }
        finally {
            await host?.close();
        }
        if (!marriottPublicPricesMatch(response!, request))
            throw new HotelError('UNEXPECTED_RESPONSE');
        if (response!.status !== 'ready') {
            const fallback = directStaticShell ? response! : undefined;
            const retainDirectShell = directStaticShell !== undefined && ['site-changed', 'selection-unverified', 'timeout', 'network-error'].includes(response!.status);
            const reported = retainDirectShell ? directStaticShell! : response!;
            if (reported.status === 'ready')
                throw new HotelError('UNEXPECTED_RESPONSE');
            const codes = { 'destination-ambiguous': 'DESTINATION_AMBIGUOUS', 'selection-unverified': 'SITE_CHANGED', 'query-unverified': 'SITE_CHANGED', 'pricing-unavailable': 'PRICING_UNAVAILABLE', 'access-denied': 'ACCESS_DENIED', 'rate-limited': 'ACCESS_DENIED', challenge: 'VERIFICATION_REQUIRED', 'site-changed': 'SITE_CHANGED', 'browser-required': 'HOTEL_BROWSER_CONNECTION_REQUIRED', 'permission-required': 'MARRIOTT_PUBLIC_PERMISSION_REQUIRED', cancelled: 'HOTEL_SEARCH_CANCELLED', timeout: 'HOTEL_SEARCH_TIMEOUT', 'network-error': 'NETWORK_ERROR', 'cleanup-failed': 'HOTEL_CLEANUP_FAILED' } as const;
            const staticShell = reported.page !== null && marriottPublicStaticShell(reported.page), code = staticShell ? 'SITE_CHANGED' : codes[reported.status];
            const d = reported.diagnostic, fd = fallback?.diagnostic;
            const fallbackStep = retainDirectShell && fallback ? '|fallback:' + (fd?.stage ?? fallback.status) + (fd?.selection ? `:${fd.selection.stage}:${fd.selection.reason}` : '') : '';
            const directStep = directStaticShell && !retainDirectShell ? '|direct:static-shell' : '';
            const retryStep = directRetry === undefined ? '' : `|direct-retry:${directRetry}`;
            const step = staticShell ? 'marriott-public-static-shell' + retryStep + fallbackStep : 'marriott-public-' + reported.status + (d ? `:stage=${d.stage}` : '') + retryStep + directStep;
            const error = new HotelError(code, step), page = reported.page;
            if (reported.choices.length)
                error.message += ' Offered choices: ' + reported.choices.join(' | ') + '.';
            if (staticShell)
                error.message += ' Marriott returned an HTTP-success document without the verified destination control or rate structures after bounded background observation. No prices or availability are claimed; repeat the search later using the connected Chrome profile.';
            if (page) {
                const r = page.readiness;
                error.message += ` Proof: destination ${page.destinationProof}; readiness ${r.destination}; wait ${r.wait}; waitMs ${r.waitMs}; passes ${r.passes}; window ${r.window ?? 'not-set'}; destinationHint ${r.destinationHint}; rateHint ${r.rateHint}.`;
                if (page.failures.length)
                    error.message += ' Card failures: ' + page.failures.map(f => `${f.reason} ${f.count}`).join('; ') + '.';
            }
            if (page?.documentRead === 'replacement' || d?.priceRead?.documentRead === 'replacement')
                error.message += ' Read attempt: replacement results document; previous document evidence discarded.';
            throw error;
        }
        const result = normalizeMarriottPublicPrices(response!, query, criteria);
        return result;
    }
    catch (error) {
        if (error instanceof HotelHostError && (error.reason === 'timeout' || error.reason === 'cancelled'))
            throw new HotelError(error.reason === 'timeout' ? 'HOTEL_SEARCH_TIMEOUT' : 'HOTEL_SEARCH_CANCELLED', 'marriott-public-transport-' + error.reason);
        throw hotelBrowserError(error);
    }
}
export async function searchMarriottOrdinary(query: HotelQuery, criteria: SearchCriteria = {}, dependencies: NonNullable<Parameters<typeof withVerifiedMarriottAccount>[2]> = {}): Promise<HotelResult> {
    assertMarriottPublicQuery(query);
    validateCriteria(criteria);
    if(criteria.scanLimit!==undefined)throw new HotelError('INVALID_SEARCH','scan-limit-unsupported');
    if((criteria.maxDistanceKm??defaultMarriottMaxDistanceKm)>marriottMaxDistanceKm)throw new HotelError('INVALID_SEARCH','max-distance');
    query = structuredClone(query);
    criteria = structuredClone(criteria);
    try {
        const verified = await withVerifiedMarriottAccount(query.profile, (context, signal) => readMarriottPrices(query, criteria, { connection: context.connection, signal, hostFactory: dependencies.hostFactory }), { ...dependencies, onHumanLogin: dependencies.onHumanLogin ?? (message => console.error(message)) });
        return attestHotelResult(verified.value, verified.provenance);
    }
    catch (error) {
        if (error instanceof HotelError && error.code === 'LOGIN_CANCELLED')
            throw new HotelError('HOTEL_SEARCH_CANCELLED');
        throw error;
    }
}

export const marriottProvider:HotelProvider={
 source:'marriott',label:'Marriott',capabilities:hotelCapabilities.marriott,
 assertQuerySupported:assertMarriottPublicQuery,
 search(query,criteria,context){
  return searchMarriottOrdinary(query,criteria,{signal:context.signal});
 },
 validateEvidence:validateMarriottEvidence,
 account:marriottAccount,
};
