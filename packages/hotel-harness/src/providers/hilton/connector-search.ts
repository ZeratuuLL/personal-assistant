import {randomBytes} from 'node:crypto';
import {errorCodes, type Method} from '../../../../browser-extension/src/hotel/connector/contract.js';
import {ConnectorError, randomHex} from '../../../../browser-extension/src/hotel/connector/transport/wire.js';
import {ScanLedger} from '../../../../browser-extension/src/hotel/distance-scan.js';
import {defaultHiltonMaxDistanceKm, emptyProfilePriceResult as emptyPriceResult, hiltonNativePriceReasons, hiltonNativeRoomReasons, hiltonNativeShopReasons, priceResponseLimit, profilePriceResultMatchesRequest as priceResultMatchesRequest, validHiltonNativePriceResult, validHiltonProfilePriceRequest as validHiltonPriceRequest, type HiltonProfilePriceRequest as HiltonPriceRequest, type HiltonProfilePriceResult as HiltonPriceResult} from '../../../../browser-extension/src/hotel/providers/hilton/protocol.js';
import type {HiltonCatalog, HiltonCatalogFailureReason} from '../../../../browser-extension/src/hotel/providers/hilton/search-page.js';
import {HotelError} from '../../errors.js';
import {validatePriceEvidence} from '../../result.js';
import {distanceScanPolicies} from '../../sources.js';
import type {HotelQuery, HotelResult, SearchCriteria} from '../../types.js';
import {hiltonCacheKey, readHiltonCache, writeHiltonCache} from './connector-cache.js';
import {delay, tabCreate, tabReady} from './connector-account.js';
import {parseCatalog} from './connector-catalog.js';
import type {HiltonOperation} from './connector-observation.js';
import {HiltonReleaseFailure, hiltonConnectorPrices, probePinnedDocument, releaseResult, type HiltonPricingTrace, type PinnedDocumentCheck} from './connector-pricing.js';
import {hiltonResult, validateHiltonEvidence} from './normalize.js';
import {hiltonBookingURL, hiltonReadDocuments, hiltonSearchURL} from './requests.js';
import {assertHiltonQuerySupported, hiltonPriceFailureStep} from './search.js';

export const hiltonSearchMethods = ['tab.create', 'tab.navigate', 'tab.state', 'tab.wait', 'tab.close', 'sdk.read', 'fetch.read', 'document.probe', 'private.release'] as const satisfies readonly Method[];
export interface HiltonSearchOptions {
    budgetMs?: number; /** Per-document cap on waiting for the rooms pricing configuration (default 15 s). */ roomsConfigurationMs?: number; /** Configuration-readiness poll pause (0.3: 750 ms). */ pause?: (ms: number, signal: AbortSignal) => Promise<void>;
    /** Receives the value-free step suffix of a booking or pricing failure, and where rooms work stood when the operation stopped. */
    diagnostic?: HiltonSearchDiagnostic;
}
/** Where booking or pricing work stood at the moment the operation's signal aborted (counts and enums only). */
export interface HiltonStopLocation {phase: 'booking' | 'pricing'; hotel: number; retries: number; reads: number; at?: 'rooms-configuration' | 'state'}
export interface HiltonSearchDiagnostic {step?: string; stopped?: HiltonStopLocation}
// `account-changed` is a session change inside one native request (its own before/after metadata), never a
// comparison across requests or with a remembered member.
const fatal: {[key: string]: HiltonPriceResult['status']} = {'session-required': 'signed-out', 'account-changed': 'site-changed', 'access-denied': 'access-denied', 'rate-limited': 'rate-limited', 'challenge': 'challenge', 'site-changed': 'site-changed', 'query-unverified': 'site-changed', 'oversized': 'site-changed', 'config-unsupported': 'site-changed', 'invalid-input': 'site-changed'};
const any = (values: readonly string[]) => '(?:' + values.join('|') + ')';
/** The closed grammar of a booking or pricing step: enums and counts only. */
export const hiltonPricingStep = new RegExp('^hilton-(?:booking|pricing)' +
    `(?:-${any(Object.keys(fatal))}-${any(['validation', 'configuration', 'session', 'shop-availability', 'room-rates', 'payment-totals', 'mixed-totals', 'completed'])}(?:-${any([...hiltonNativePriceReasons, ...hiltonNativeShopReasons, ...hiltonNativeRoomReasons])})?)?` +
    `(?:-hotel-\\d{1,3})?(?:-retry-[1-9])?(?:-reads-\\d{1,4})?(?:-at-(?:fetch-(?:availability|rooms|payment)|state|rooms-configuration)-code-${any(errorCodes)}(?:-(?:first|after)-fetch(?:-metadata-(?:ok|unusable))?)?|-at-result|-at-document-(?:absent|different))?` +
    '(?:-after-(?:loading|interactive|complete|unavailable)-(?:route|no-route))?$');

/** B2-C: the validated pricing step for rooms work that a cancellation or timeout stopped, or none. */
export function hiltonStopStep(location: HiltonStopLocation | undefined, code: 'cancelled' | 'timeout'): string | undefined {
    if (!location) return undefined;
    const step = `hilton-${location.phase}` + (location.hotel ? `-hotel-${location.hotel}` : '') + (location.retries ? `-retry-${location.retries}` : '') + `-reads-${location.reads}` + (location.at ? `-at-${location.at}-code-${code}` : '');
    return hiltonPricingStep.test(step) ? step : undefined;
}
/** B2-C: a stop that won the race against the Hilton work (a bare connector code or none) takes the work's rooms step. */
export function labelHiltonStop(error: unknown, location: HiltonStopLocation | undefined): unknown {
    if (!(error instanceof HotelError) || error.step !== undefined && !(errorCodes as readonly string[]).includes(error.step)) return error;
    const code = error.code === 'LOGIN_CANCELLED' ? 'cancelled' : error.code === 'HOTEL_SEARCH_TIMEOUT' ? 'timeout' : undefined;
    const step = code && hiltonStopStep(location, code);
    return step ? new HotelError(error.code, step) : error;
}

/** Per-hotel cap on the exact-document check after pricing. Pricing leaves exactly this much of
 * the search budget for it; the final account proof runs after this work, outside the budget. */
const hotelReadyCapMs = 15000;
/** A property starts (and a fresh-document retry runs) only with room for its exact-document check
 * plus 1.5x the slowest property this search has seen, and never less than one 20 s page step. */
const hotelMinimumMs = 20000;
/** Rooms-configuration poll pause: page-local reads only, no provider request. */
const roomsConfigurationPollMs = 250;
const catalogError = (code: string): {status: HiltonCatalog['status']; failure: HiltonCatalogFailureReason} =>
    code === 'network-error' ? {status: 'network-error', failure: 'request-failed'} : code === 'access-denied' ? {status: 'access-denied', failure: 'http-response'} : code === 'rate-limited' ? {status: 'rate-limited', failure: 'http-response'} :
    code === 'unauthorized-endpoint' ? {status: 'site-changed', failure: 'environment-contract'} : code === 'oversized' || code === 'redirect-refused' ? {status: 'site-changed', failure: 'response-contract'} :
    ['document-changed', 'stale-handle'].includes(code) ? {status: 'site-changed', failure: 'document-continuity'} : {status: 'site-changed', failure: 'driver-contract'};

/** Hilton catalog, distance selection and per-property pricing through the connector.
 * Account proofs belong to HotelRecoveryPolicy (before and after this work). */
export async function searchHiltonPrices(operation: HiltonOperation, req: HiltonPriceRequest, options: HiltonSearchOptions = {}): Promise<HiltonPriceResult> {
    // D1 diagnostics: the failing property, the reads so far, where it failed and the tab state after.
    let reads = 0, hotelNumber = 0, retries = 0, settled = '';
    const trace: HiltonPricingTrace = {};
    const op: HiltonOperation = {
        call: ((method: Method, params: never, callOptions?: {timeoutMs?: number}) => { if (method === 'sdk.read' || method === 'fetch.read') reads++; return operation.call(method, params, callOptions); }) as HiltonOperation['call'],
        remaining: () => operation.remaining(), get signal() { return operation.signal; }, get deadline() { return operation.deadline; }, reference: operation.reference,
    };
    if (!validHiltonPriceRequest(req)) return emptyPriceResult(req, 'site-changed');
    const deadline = Date.now() + Math.min(options.budgetMs ?? 240000, op.remaining()), within = () => Math.max(1, deadline - Date.now());
    let phase: HiltonPriceResult['phase'] = 'initialization', result = emptyPriceResult(req, 'site-changed');
    let tab: Awaited<ReturnType<typeof tabCreate>>['tab'] | undefined;
    const pause = options.pause ?? delay;
    // A fresh observation salt for this search's reads, never from disk; digests are unused.
    const salt = randomBytes(32).toString('hex');
    let progress: HiltonPriceResult['catalogProgress'] = null, failure: HiltonCatalogFailureReason | null = null;
    // B2-C: rooms work records where it stands; a stop freezes that location before any refusal can replace it.
    let at: HiltonStopLocation['at'];
    const stopped = () => { if (options.diagnostic && (phase === 'booking' || phase === 'pricing')) options.diagnostic.stopped = {phase, hotel: hotelNumber, retries, reads, ...at ? {at} : {}}; };
    op.signal.addEventListener('abort', stopped, {once: true});
    try {
        phase = 'catalog';
        const searchURL = hiltonSearchURL(req.query.destination);
        const created = await tabCreate(op, 'hilton.search', searchURL);
        tab = created.tab;
        const ready = await tabReady(op, tab, 'interactive');
        if (!ready.document) throw new ConnectorError('document-changed');
        // Hilton initializes __ENV after the document is ready: poll the registered configuration facts (0.3: up to 45 s).
        for (const readyEnd = Math.min(deadline - 25000, Date.now() + 45000);;) {
            const config = await op.call('sdk.read', {document: ready.document, operation: 'hilton.configuration', salt});
            const fact = (id: string) => config.facts.find(f => f.id === id)?.value;
            const present = fact('config.present') === 'true' && fact('config.own-data') === 'true';
            // B3-H: every configuration observation is released once classified, the ready one included.
            await releaseResult(op, config.result);
            if (present) break;
            if (Date.now() >= readyEnd) throw new ConnectorError('timeout');
            await pause(750, op.signal);
        }
        let catalog: HiltonCatalog;
        let catalogResult: Parameters<typeof releaseResult>[1] | undefined;
        try {
            progress = 'fetch-sent';
            const observation = await op.call('fetch.read', {document: ready.document, endpoint: 'hilton.catalog', query: hiltonReadDocuments['hilton.catalog'], input: {address: req.query.destination, language: 'en', placeId: null, queryLimit: 150}, salt});
            catalogResult = observation.result;
            progress = 'response-received';
            catalog = parseCatalog(observation, req.query.destination);
        } catch (error) {
            if (!(error instanceof ConnectorError) || ['cancelled', 'timeout'].includes(error.code)) throw error;
            const mapped = catalogError(error.code);
            catalog = {status: mapped.status, resolvedDestination: null, hotels: [], truncated: false, bounded: true, failure: mapped.failure};
        }
        // B3-H: the catalog observation is released once parsed; nothing reads it as a private input.
        if (catalogResult) await releaseResult(op, catalogResult);
        if (catalog.status !== 'ok') {
            result = emptyPriceResult(req, catalog.status as HiltonPriceResult['status'], phase);
            result.catalogProgress = progress;
            result.catalogFailure = catalog.failure ?? failure;
            if (catalog.status === 'destination-unverified') result.resolvedDestination = catalog.resolvedDestination;
        } else {
            result = {...emptyPriceResult(req, 'complete', 'completed'), resolvedDestination: catalog.resolvedDestination};
            const candidates = catalog.hotels.filter(h => (!req.name || h.name.toLowerCase().includes(req.name.toLowerCase())) && (!req.brand || h.brand.toLowerCase().includes(req.brand.toLowerCase())));
            const selected = candidates.filter(h => h.distanceKm !== null && h.distanceKm <= req.maxDistanceKm).sort((a, b) => a.distanceKm! - b.distanceKm! || a.code.localeCompare(b.code));
            result.scan.catalog = {hotels: catalog.hotels.length, matching: candidates.length, withinDistance: selected.length, distanceUnknown: candidates.filter(h => h.distanceKm === null).length, extent: 'provider-defined', stopReason: 'completed'};
            const ledger = new ScanLedger();
            let slowestHotelMs = 0;
            const roomFor = () => within() >= hotelReadyCapMs + Math.max(hotelMinimumMs, Math.ceil(slowestHotelMs * 1.5));
            for (let hotelIndex = 0; hotelIndex < selected.length; hotelIndex++) {
                const hotel = selected[hotelIndex]!;
                hotelNumber = hotelIndex + 1; retries = 0; delete trace.at; delete trace.code; delete trace.seen; settled = '';
                if (!roomFor()) { result.status = 'partial'; result.scan.attempts = ledger.coverage('time-budget'); break; }
                const hotelStarted = Date.now();
                // B3-H: valid prices are kept on exact-document evidence (a bounded ready/same probe of the
                // priced document), whatever Chrome reports about loading. A replaced document gets the one
                // existing fresh-document retry, which discards that attempt's prices.
                // Every call is capped by the time left in the search; an expired search fails closed.
                const left = (cap: number) => { const remaining = deadline - Date.now(); if (remaining <= 0) throw new ConnectorError('timeout'); return Math.min(cap, remaining); };
                type Attempt = {page: Awaited<ReturnType<typeof tabReady>> & {document: NonNullable<Awaited<ReturnType<typeof tabReady>>['document']>}; prices: Awaited<ReturnType<typeof hiltonConnectorPrices>>; check: PinnedDocumentCheck};
                const priceOnce = async (previous?: Attempt): Promise<Attempt> => {
                    phase = 'booking';
                    await op.call('tab.navigate', {tab: tab!, route: 'hilton.rooms', href: hiltonBookingURL(hotel.code, req.query), actionId: randomHex()}, {timeoutMs: left(15000)});
                    const page = await op.call('tab.wait', {tab: tab!, ready: 'interactive'}, {timeoutMs: left(30000)});
                    if (!page.document) throw new ConnectorError('document-changed');
                    phase = 'pricing';
                    // The retry prices only a genuinely new document.
                    if (previous && page.document.id === previous.page.document.id) { trace.at = 'state'; trace.code = 'document-changed'; throw new ConnectorError('document-changed'); }
                    // Hilton initializes __ENV after the document is ready: this document's pricing profile must be
                    // published before its first pricing fetch. Read-only, capped, inside the search deadline.
                    at = 'rooms-configuration';
                    try {
                        const end = Date.now() + left(options.roomsConfigurationMs ?? 15000);
                        for (;;) {
                            if (Date.now() >= end) throw new ConnectorError('timeout');
                            const config = await op.call('sdk.read', {document: page.document, operation: 'hilton.configuration', salt}, {timeoutMs: Math.max(1, Math.min(2500, end - Date.now()))});
                            const pricing = config.facts.find(f => f.id === 'config.profile-pricing')?.value === 'true';
                            await releaseResult(op, config.result);
                            if (Date.now() > end) throw new ConnectorError('timeout');
                            if (pricing) break;
                            await pause(Math.min(roomsConfigurationPollMs, end - Date.now()), op.signal);
                        }
                        left(1);
                    } catch (error) { trace.at = 'rooms-configuration'; trace.code = error instanceof ConnectorError ? error.code : 'internal-error'; throw error; }
                    at = undefined;
                    const {destination: _destination, ...query} = req.query;
                    const prices = await hiltonConnectorPrices(op, page.document, salt, {...query, ctyhocn: hotel.code, timeoutMs: left(Math.max(1, within() - hotelReadyCapMs))}, trace, {tab: tab!, pause, spent: previous?.prices.requestCount});
                    let check: PinnedDocumentCheck;
                    at = 'state';
                    try {
                        if (!fatal[prices.status]) check = await probePinnedDocument(op, tab!, page.document, Date.now() + left(hotelReadyCapMs), pause);
                        else if (prices.status === 'site-changed' && ['document-changed', 'unauthorized-origin'].includes(trace.code ?? '')) {
                            // No price to validate. A continuity or origin refusal retries only when one bounded
                            // state read of the owned tab shows a different document on the rooms route. The final
                            // classification decides: access denial, challenge, rate limiting or any other terminal
                            // outcome found after the refusal is never retried.
                            const state = await op.call('tab.state', {tab: tab!}, {timeoutMs: left(2500)});
                            check = state.document && state.document.id !== page.document.id && state.route === 'hilton.rooms' ? {ok: false, reason: 'different', state} : {ok: true, state};
                        } else check = {ok: true};
                    } catch (error) { trace.at = 'state'; trace.code = error instanceof ConnectorError ? error.code : 'internal-error'; throw error; }
                    at = undefined;
                    left(1);
                    return {page: page as Attempt['page'], prices, check};
                };
                let attempt = await priceOnce();
                // The attempt just made counts toward the room a retry needs.
                slowestHotelMs = Math.max(slowestHotelMs, Date.now() - hotelStarted);
                if (!attempt.check.ok) {
                    retries = 1;
                    // The retry needs the same budget as a new property; without it the run fails closed here.
                    if (roomFor()) { delete trace.at; delete trace.code; delete trace.seen; attempt = await priceOnce(attempt); }
                }
                const {prices, check} = attempt;
                slowestHotelMs = Math.max(slowestHotelMs, Date.now() - hotelStarted);
                if (check.state && (!check.state.document || ['document-changed', 'unauthorized-origin'].includes(trace.code ?? ''))) settled = `-after-${check.state.ready}-${check.state.route ? 'route' : 'no-route'}`;
                if (!check.ok) { trace.at = check.reason === 'different' ? 'document-different' : 'document-absent'; delete trace.code; throw new ConnectorError('document-changed'); }
                if (!validHiltonNativePriceResult(prices)) { trace.at = 'result'; delete trace.code; throw new ConnectorError('document-changed'); }
                // Live (extension d8615bf): a same-document URL rewrite during pricing is refused by the
                // pricing slot at the next pricing fetch on this document (after an earlier one returned,
                // guest metadata still usable). Like the earlier capture-rebase refusal, only this hotel is
                // unverified: the refused fetch was never sent, its prices carry no quote, and the scan goes
                // on. Every other unauthorized-endpoint stays fatal.
                const refused: HiltonPricingTrace = trace;
                const slotRefused = prices.status === 'site-changed' && refused.at?.startsWith('fetch-') === true && refused.code === 'unauthorized-endpoint' && refused.seen?.fetch === 'after-fetch' && refused.seen.metadata === 'metadata-ok' && prices.quotes.length === 0;
                if (fatal[prices.status] && !slotRefused) {
                    result = emptyPriceResult(req, fatal[prices.status]!, phase);
                    result.nativeFailure = {status: prices.status, phase: prices.phase, ...prices.reason ? {reason: prices.reason} : {}};
                    break;
                }
                const priced = {...hotel, prices};
                if (new TextEncoder().encode(JSON.stringify({...result, hotels: [...result.hotels, priced]})).byteLength > priceResponseLimit - 8192) {
                    (result.resultBudgetFailures ??= []).push({code: hotel.code, requestCount: prices.requestCount});
                    ledger.record('failed');
                    result.requestCount += prices.requestCount;
                    result.status = 'partial';
                    result.scan.attempts = ledger.coverage(ledger.attempted === selected.length ? 'completed' : 'result-budget');
                    break;
                }
                result.hotels.push(priced);
                ledger.record(prices.quotes.length ? 'priced' : ['complete', 'unavailable'].includes(prices.status) ? 'no-verified-price' : 'failed');
                result.scan.attempts = ledger.coverage('completed');
                result.requestCount += prices.requestCount;
                if (!['complete', 'unavailable'].includes(prices.status)) result.status = 'partial';
                if (prices.status === 'timeout' || prices.coverage.some(c => c.reason !== undefined)) {
                    if (hotelIndex + 1 < selected.length) { result.status = 'partial'; result.scan.attempts = ledger.coverage('provider-failure'); }
                    break;
                }
            }
            if (['complete', 'partial'].includes(result.status)) {
                phase = 'completed';
                result.phase = 'completed';
                result.observedAt = Date.now();
                if (!priceResultMatchesRequest(result, req)) throw new ConnectorError('invalid-result');
            }
        }
    } catch (error) {
        // B3-H: a failed release ends the run; an earlier fetch or read diagnostic does not describe it.
        if (error instanceof HiltonReleaseFailure) { delete trace.at; delete trace.code; delete trace.seen; settled = ''; }
        const code = error instanceof ConnectorError ? error.code : 'internal-error';
        result = emptyPriceResult(req, code === 'cancelled' ? 'cancelled' : code === 'timeout' || Date.now() >= deadline ? 'timeout' : op.signal.aborted ? 'cancelled' : 'site-changed', phase);
        if (phase === 'catalog') { result.catalogProgress = progress; result.catalogFailure = failure ?? 'driver-contract'; }
    }
    if (options.diagnostic && ['booking', 'pricing'].includes(result.phase) && !['complete', 'partial'].includes(result.status))
        options.diagnostic.step = (hotelNumber ? `-hotel-${hotelNumber}` : '') + (retries ? `-retry-${retries}` : '') + `-reads-${reads}` + (trace.at ? `-at-${trace.at}` + (trace.code ? `-code-${trace.code}` + (trace.seen && trace.at.startsWith('fetch-') && trace.code === 'unauthorized-endpoint' ? `-${trace.seen.fetch}` + (trace.seen.metadata ? `-${trace.seen.metadata}` : '') : '') : '') : '') + settled;
    op.signal.removeEventListener('abort', stopped);
    let cleanupComplete = true, refusedByStop = false;
    if (tab) cleanupComplete = await op.call('tab.close', {tab}).then(() => true, error => { refusedByStop = (op.signal.aborted || Date.now() >= op.deadline) && error instanceof ConnectorError && ['cancelled', 'timeout'].includes(error.code); return false; });
    // After a stop (the operation signal aborted, or its deadline passed, which check() refuses before the abort
    // timer fires) the operation refuses this close; its own cancellation performs and
    // reports the remote cleanup. That refusal keeps the stop result. Any other close failure, including a dispatched
    // close that times out while the operation is still active, is a cleanup failure.
    return cleanupComplete || refusedByStop && ['cancelled', 'timeout'].includes(result.status) ? result : emptyPriceResult(req, 'cleanup-failed', 'cleanup');
}

export interface HiltonSearchOperation extends HiltonOperation { readonly snapshot: {readonly connection: {readonly extensionId: string}} }
export interface HiltonSearchDependencies extends HiltonSearchOptions {
    /** Private profile directory that holds `.hotel-cache`; omitted disables the cache. */
    cacheDirectory?: string;
    refresh?: boolean;
}
const statusCodes = {'signed-out': 'SIGNED_OUT', 'access-denied': 'ACCESS_DENIED', 'rate-limited': 'ACCESS_DENIED', challenge: 'VERIFICATION_REQUIRED', 'site-changed': 'SITE_CHANGED', 'browser-required': 'HOTEL_BROWSER_CONNECTION_REQUIRED', 'permission-required': 'HOTEL_BROWSER_PERMISSION_REQUIRED', cancelled: 'LOGIN_CANCELLED', timeout: 'NETWORK_ERROR', 'network-error': 'NETWORK_ERROR', 'cleanup-failed': 'HOTEL_CLEANUP_FAILED', 'destination-unverified': 'DESTINATION_AMBIGUOUS'} as const;
export function authenticatedHiltonResult(query: HotelQuery, raw: HiltonPriceResult, criteria: SearchCriteria, cached = false): HotelResult {
    const evidence = hiltonResult(query, raw, criteria, cached);
    validatePriceEvidence(evidence, query);
    validateHiltonEvidence(evidence, query);
    // Session context only: a cached result is a historical capture of this profile, not session evidence.
    return {...evidence, version: 9, accountContext: 'session-verified', accountProvenance: {method: cached ? 'profile-historical-capture' : 'in-operation-session-proof', source: 'hilton', profile: query.profile, capturedAt: evidence.capturedAt}};
}
/** The HotelRecoveryPolicy `work` for a Hilton search. The caller has already verified
 * the profile's signed-in session; the cache is read here, after any sign-in. */
export async function searchHiltonConnector(op: HiltonSearchOperation, query: HotelQuery, criteria: SearchCriteria, deps: HiltonSearchDependencies = {}): Promise<HotelResult> {
    assertHiltonQuerySupported(query);
    if (criteria.maxDistanceKm !== undefined && criteria.maxDistanceKm > distanceScanPolicies.hilton.maxDistanceKm) throw new HotelError('INVALID_SEARCH', 'max-distance');
    const {source: _source, profile, ...q} = query;
    const request: HiltonPriceRequest = {source: 'hilton', profile, action: 'search-prices-v2', query: q, maxDistanceKm: criteria.maxDistanceKm ?? defaultHiltonMaxDistanceKm, name: criteria.name ?? null, brand: criteria.brand ?? null};
    const key = hiltonCacheKey(op.snapshot.connection.extensionId, request);
    if (deps.cacheDirectory && !deps.refresh) {
        const cached = readHiltonCache(deps.cacheDirectory, key, request);
        if (cached) return authenticatedHiltonResult(query, cached, criteria, true);
    }
    const diagnostic = deps.diagnostic ?? {};
    const raw = await searchHiltonPrices(op, request, {...deps, diagnostic});
    if (!['complete', 'partial'].includes(raw.status)) throw new HotelError(statusCodes[raw.status as keyof typeof statusCodes] ?? 'SITE_CHANGED', hiltonPriceFailureStep(raw) + (raw.phase === 'booking' || raw.phase === 'pricing' ? diagnostic.step ?? '' : ''));
    const result = authenticatedHiltonResult(query, raw, criteria);
    if (deps.cacheDirectory) writeHiltonCache(deps.cacheDirectory, key, raw);
    return result;
}
