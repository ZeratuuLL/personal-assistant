import {randomBytes} from 'node:crypto';
import {errorCodes, type Method} from '../../../../browser-extension/src/hotel/connector/contract.js';
import {ConnectorError, randomHex} from '../../../../browser-extension/src/hotel/connector/transport/wire.js';
import {ScanLedger} from '../../../../browser-extension/src/hotel/distance-scan.js';
import {defaultHiltonMaxDistanceKm, emptyProfilePriceResult as emptyPriceResult, hiltonNativePriceReasons, hiltonNativeRoomReasons, hiltonNativeShopReasons, priceResponseLimit, profilePriceResultMatchesRequest as priceResultMatchesRequest, validHiltonNativePriceResult, validHiltonProfilePriceRequest as validHiltonPriceRequest, type HiltonProfilePriceRequest as HiltonPriceRequest, type HiltonProfilePriceResult as HiltonPriceResult, type HiltonNativePriceResult, type HiltonNativePriceStrategy} from '../../../../browser-extension/src/hotel/providers/hilton/protocol.js';
import type {HiltonCatalog, HiltonCatalogFailureReason} from '../../../../browser-extension/src/hotel/providers/hilton/search-page.js';
import {HotelError} from '../../errors.js';
import {validatePriceEvidence} from '../../result.js';
import {distanceScanPolicies} from '../../sources.js';
import type {HotelQuery, HotelResult, SearchCriteria} from '../../types.js';
import {hiltonCacheKey, readHiltonCache, writeHiltonCache} from './connector-cache.js';
import {delay, tabCreate, tabReady} from './connector-account.js';
import {parseCatalog} from './connector-catalog.js';
import type {ConnectorOperation as HiltonOperation} from '../connector-observation.js';
import {HiltonReleaseFailure, hiltonConnectorPrices, probePinnedDocument, releaseResult, type HiltonPricingTrace, type PinnedDocumentCheck} from './connector-pricing.js';
import {hiltonResult, validateHiltonEvidence} from './normalize.js';
import {type HiltonHotelListing, type HiltonListings} from './listing.js';
import {hiltonBookingURL, hiltonReadDocuments, hiltonSearchURL} from './requests.js';
import {assertHiltonQuerySupported, hiltonPriceFailureStep} from './search.js';

export const hiltonSearchMethods = ['tab.create', 'tab.navigate', 'tab.state', 'tab.wait', 'tab.close', 'sdk.read', 'fetch.read', 'document.probe', 'private.release'] as const satisfies readonly Method[];
export interface HiltonSearchOptions {
    budgetMs?: number; /** Per-document cap on waiting for the rooms pricing configuration (default 15 s). */ roomsConfigurationMs?: number; /** Configuration-readiness poll pause (0.3: 750 ms). */ pause?: (ms: number, signal: AbortSignal) => Promise<void>;
    /** Receives the value-free step suffix of a booking or pricing failure, and where rooms work stood when the operation stopped. */
    diagnostic?: HiltonSearchDiagnostic;
    /** Hotels priced at once, each in its own owned tab (1–3, default `hiltonPricingLanes`). */
    lanes?: number;
    /** Dispatch a hotel's independent strategy chains together (default `hiltonConcurrentReads`). */
    concurrentReads?: boolean;
    /** Receives, per hotel in the result, every rate its room-rate reads listed (by hotel code). */
    listings?: HiltonListings;
}
/** The connector lets a read-only command yield its operation's turn once dispatched (session
 * contract 5a), shares a tab's fence among fetch.read/sdk.read/document.probe, and keeps only a
 * document's first, selection-establishing pricing fetch exclusive. So hotels are priced in three
 * lanes. A hotel's strategy chains stay one after another: with three lanes the in-flight cap below
 * is already full, so concurrent chains (live, bbb50f2) added no throughput, only longer per-hotel
 * spans past the pricing slot's lifetime and more page probes queued on busy pages. */
export const hiltonPricingLanes = 3, hiltonConcurrentReads = false;
/** At most this many Hilton pricing reads in flight across all lanes (user decision 2026-10-20: 5).
 * Three lanes with up to `hiltonRoomReadsInFlight` room-rate reads each can fill it; each read
 * reserves only `hiltonPricingBodyBytes` (256 KiB) plus 32 KiB, so five fit the 8 MiB operation
 * budget. The connector keeps its own >=100 ms spacing between dispatches
 * (scheduler.beforeRequest, reserved at the actual grant). */
export const hiltonReadsInFlight = 5;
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

/** The search's own budget (catalog, booking and pricing). Hotels 1.0 lists every room type's
 * rates: live 2026-10-20 (43 hotels, 3 lanes) the earlier one-pick-per-strategy pricing made about
 * 8 reads per hotel (1.8 in flight on average) in 200 s; reading every fit room type (mean 8.3 per
 * availability read, cash and award) makes up to about 23, at 3 reads in flight about 320-440 s. */
export const hiltonSearchBudgetMs = 480000;
/** One hotel's own pricing bound (the native input allows at most 240 s). */
const hiltonHotelPricingMs = 120000;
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

type Tab = Awaited<ReturnType<typeof tabCreate>>['tab'];
/** One hotel's booking and pricing work: where it stands, for its diagnostic step and stop location. */
interface HotelWork {number: number; retries: number; trace: HiltonPricingTrace; settled: string; at?: HiltonStopLocation['at']; phase?: 'booking' | 'pricing'}
type HotelOutcome = {work: HotelWork} & ({kind: 'no-room'} | {kind: 'error'; error: unknown} | {kind: 'priced'; prices: Awaited<ReturnType<typeof hiltonConnectorPrices>>; slotRefused: boolean; listing?: HiltonHotelListing});
/** At most `limit` holders at once; a stop wakes every waiter, which then refuses. */
function readGate(limit: number) {
    let active = 0;
    const waiting: (() => void)[] = [];
    return async (signal: AbortSignal): Promise<() => void> => {
        while (active >= limit) {
            if (signal.aborted) throw new ConnectorError('cancelled');
            await new Promise<void>(resolve => { waiting.push(resolve); signal.addEventListener('abort', () => resolve(), {once: true}); });
        }
        if (signal.aborted) throw new ConnectorError('cancelled');
        active++;
        let released = false;
        return () => { if (released) return; released = true; active--; waiting.shift()?.(); };
    };
}

/** Hilton catalog, distance selection and per-property pricing through the connector.
 * Account proofs belong to HotelRecoveryPolicy (before and after this work). */
export async function searchHiltonPrices(operation: HiltonOperation, req: HiltonPriceRequest, options: HiltonSearchOptions = {}): Promise<HiltonPriceResult> {
    // D1 diagnostics: the failing property, the reads so far, where it failed and the tab state after.
    let reads = 0, hotelNumber = 0, retries = 0, settled = '';
    const trace: HiltonPricingTrace = {};
    const lanes = Math.max(1, Math.min(hiltonPricingLanes, Math.floor(options.lanes ?? hiltonPricingLanes)));
    const concurrentReads = options.concurrentReads ?? hiltonConcurrentReads;
    // Only concurrent work needs the in-flight cap; sequential pricing has one read at a time.
    const gate = lanes > 1 || concurrentReads ? readGate(hiltonReadsInFlight) : undefined;
    const op: HiltonOperation = {
        call: ((method: Method, params: never, callOptions?: {timeoutMs?: number}) => {
            if (method === 'sdk.read' || method === 'fetch.read') reads++;
            if (!gate || method !== 'fetch.read') return operation.call(method, params, callOptions);
            return gate(operation.signal).then(release => operation.call(method, params, callOptions).finally(release));
        }) as HiltonOperation['call'],
        remaining: () => operation.remaining(), get signal() { return operation.signal; }, get deadline() { return operation.deadline; }, reference: operation.reference,
    };
    if (!validHiltonPriceRequest(req)) return emptyPriceResult(req, 'site-changed');
    const deadline = Date.now() + Math.min(options.budgetMs ?? hiltonSearchBudgetMs, op.remaining()), within = () => Math.max(1, deadline - Date.now());
    let phase: HiltonPriceResult['phase'] = 'initialization', result = emptyPriceResult(req, 'site-changed');
    // The catalog tab (lane 0 prices in it) and every tab this search opened, all closed at the end.
    let tab: Tab | undefined;
    const tabs: Tab[] = [];
    const pause = options.pause ?? delay;
    // A fresh observation salt for this search's reads, never from disk; digests are unused.
    const salt = randomBytes(32).toString('hex');
    let progress: HiltonPriceResult['catalogProgress'] = null, failure: HiltonCatalogFailureReason | null = null;
    // B2-C: rooms work records where it stands; a stop freezes that location before any refusal can replace it.
    // With lanes, the earliest running hotel is the one a stop reports (else the latest started).
    let at: HiltonStopLocation['at'];
    const running = new Map<number, HotelWork>();
    let latest: HotelWork | undefined;
    const stopped = () => {
        if (!options.diagnostic) return;
        const work = running.size ? running.get(Math.min(...running.keys())) : latest;
        if (work?.phase) options.diagnostic.stopped = {phase: work.phase, hotel: work.number, retries: work.retries, reads, ...work.at ? {at: work.at} : {}};
        else if (phase === 'booking' || phase === 'pricing') options.diagnostic.stopped = {phase, hotel: hotelNumber, retries, reads, ...at ? {at} : {}};
    };
    op.signal.addEventListener('abort', stopped, {once: true});
    try {
        phase = 'catalog';
        const searchURL = hiltonSearchURL(req.query.destination);
        const created = await tabCreate(op, 'hilton.search', searchURL);
        tab = created.tab;
        tabs.push(tab);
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
            // Every call is capped by the time left in the search; an expired search fails closed.
            const left = (cap: number) => { const remaining = deadline - Date.now(); if (remaining <= 0) throw new ConnectorError('timeout'); return Math.min(cap, remaining); };
            // The first hotel (in distance order) whose outcome ends the scan. A later hotel already
            // running sends nothing more and its outcome is dropped, as if it had never started.
            let haltAt = Infinity;
            const hotelOp = (index: number): HiltonOperation => ({
                call: ((method: Method, params: never, callOptions?: {timeoutMs?: number}) => index > haltAt ? Promise.reject(new ConnectorError('cancelled')) : op.call(method, params, callOptions)) as HiltonOperation['call'],
                remaining: () => op.remaining(), get signal() { return op.signal; }, get deadline() { return op.deadline; }, reference: op.reference,
            });
            type Attempt = {page: Awaited<ReturnType<typeof tabReady>> & {document: NonNullable<Awaited<ReturnType<typeof tabReady>>['document']>}; prices: Awaited<ReturnType<typeof hiltonConnectorPrices>>; check: PinnedDocumentCheck; listing?: HiltonHotelListing};
            // B3-H: valid prices are kept on exact-document evidence (a bounded ready/same probe of the
            // priced document), whatever Chrome reports about loading. A replaced document gets the one
            // existing fresh-document retry, which discards that attempt's prices.
            // A hotel whose rooms page never published its pricing configuration: no pricing call was made.
            const requested: HiltonNativePriceStrategy[] = [...req.query.payments.includes('cash') ? ['cash-refundable', 'cash-nonrefundable'] as const : [], ...req.query.payments.includes('points') ? ['points'] as const : [], ...req.query.payments.includes('cash_points') ? ['cash_points'] as const : []];
            const unconfiguredPrices = (): HiltonNativePriceResult => ({status: 'network-error', phase: 'configuration', requestCount: 0, cacheOrigin: null, quotes: [], coverage: requested.map(strategy => ({strategy, status: 'unverified' as const}))});
            const priceOnce = async (hop: HiltonOperation, work: HotelWork, lane: {tab?: Tab}, hotel: typeof selected[number], previous?: Attempt): Promise<Attempt> => {
                work.phase = 'booking';
                const href = hiltonBookingURL(hotel.code, req.query);
                // A lane's first hotel opens the lane's own tab directly on its rooms page.
                if (lane.tab) await hop.call('tab.navigate', {tab: lane.tab, route: 'hilton.rooms', href, actionId: randomHex()}, {timeoutMs: left(15000)});
                else { const opened = await hop.call('tab.create', {route: 'hilton.rooms', href, intentId: randomHex()}, {timeoutMs: left(15000)}); lane.tab = opened.tab; tabs.push(opened.tab); }
                const laneTab = lane.tab;
                const page = await hop.call('tab.wait', {tab: laneTab, ready: 'interactive'}, {timeoutMs: left(30000)});
                if (!page.document) throw new ConnectorError('document-changed');
                work.phase = 'pricing';
                // The retry prices only a genuinely new document.
                if (previous && page.document.id === previous.page.document.id) { work.trace.at = 'state'; work.trace.code = 'document-changed'; throw new ConnectorError('document-changed'); }
                // Hilton initializes __ENV after the document is ready: this document's pricing profile must be
                // published before its first pricing fetch. Read-only, capped, inside the search deadline.
                work.at = 'rooms-configuration';
                // Live (e364763, hotel 21 of 43): one busy rooms page let a configuration read miss its 2.5 s
                // reply bound, which ended the whole search. A read that timed out is no evidence and polling
                // goes on inside the window; a page whose configuration never appears within its full window
                // leaves only this hotel unverified. A window the search deadline cut short still ends the search.
                const configurationMs = options.roomsConfigurationMs ?? 15000;
                let configured = false, ownWindow = false;
                try {
                    const windowMs = left(configurationMs), end = Date.now() + windowMs;
                    ownWindow = windowMs === configurationMs;
                    for (;;) {
                        if (Date.now() >= end) throw new ConnectorError('timeout');
                        let config: Awaited<ReturnType<typeof hop.call<'sdk.read'>>>;
                        try { config = await hop.call('sdk.read', {document: page.document, operation: 'hilton.configuration', salt}, {timeoutMs: Math.max(1, Math.min(2500, end - Date.now()))}); }
                        catch (error) {
                            if (!(error instanceof ConnectorError && error.code === 'timeout') || hop.signal.aborted) throw error;
                            continue;
                        }
                        const pricing = config.facts.find(f => f.id === 'config.profile-pricing')?.value === 'true';
                        await releaseResult(hop, config.result);
                        if (Date.now() > end) throw new ConnectorError('timeout');
                        if (pricing) { configured = true; break; }
                        await pause(Math.min(roomsConfigurationPollMs, end - Date.now()), hop.signal);
                    }
                    left(1);
                } catch (error) {
                    work.trace.at = 'rooms-configuration'; work.trace.code = error instanceof ConnectorError ? error.code : 'internal-error';
                    const local = ownWindow && !configured && error instanceof ConnectorError && error.code === 'timeout' && !hop.signal.aborted && Date.now() < deadline;
                    if (!local) throw error;
                }
                work.at = undefined;
                if (!configured) return {page: page as Attempt['page'], prices: unconfiguredPrices(), check: {ok: true}};
                const {destination: _destination, ...query} = req.query;
                const listing: {value?: HiltonHotelListing} = {};
                // One hotel's pricing never outlives its document's pricing slot; its own bound stays the native default.
                const prices = await hiltonConnectorPrices(hop, page.document, salt, {...query, ctyhocn: hotel.code, timeoutMs: left(Math.max(1, Math.min(hiltonHotelPricingMs, within() - hotelReadyCapMs)))}, work.trace, {tab: laneTab, pause, spent: previous?.prices.requestCount, concurrent: concurrentReads, listing});
                let check: PinnedDocumentCheck;
                work.at = 'state';
                try {
                    if (!fatal[prices.status]) check = await probePinnedDocument(hop, laneTab, page.document, Date.now() + left(hotelReadyCapMs), pause);
                    else if (prices.status === 'site-changed' && ['document-changed', 'unauthorized-origin'].includes(work.trace.code ?? '')) {
                        // No price to validate. A continuity or origin refusal retries only when one bounded
                        // state read of the owned tab shows a different document on the rooms route. The final
                        // classification decides: access denial, challenge, rate limiting or any other terminal
                        // outcome found after the refusal is never retried.
                        const state = await hop.call('tab.state', {tab: laneTab}, {timeoutMs: left(2500)});
                        check = state.document && state.document.id !== page.document.id && state.route === 'hilton.rooms' ? {ok: false, reason: 'different', state} : {ok: true, state};
                    } else check = {ok: true};
                } catch (error) { work.trace.at = 'state'; work.trace.code = error instanceof ConnectorError ? error.code : 'internal-error'; throw error; }
                work.at = undefined;
                left(1);
                return {page: page as Attempt['page'], prices, check, ...listing.value ? {listing: listing.value} : {}};
            };
            const priceHotel = async (index: number, lane: {tab?: Tab}): Promise<HotelOutcome> => {
                const hotel = selected[index]!, work: HotelWork = {number: index + 1, retries: 0, trace: {}, settled: ''}, hop = hotelOp(index);
                if (!roomFor()) return {work, kind: 'no-room'};
                latest = work;
                running.set(index, work);
                try {
                    const hotelStarted = Date.now();
                    let attempt = await priceOnce(hop, work, lane, hotel);
                    // The attempt just made counts toward the room a retry needs.
                    slowestHotelMs = Math.max(slowestHotelMs, Date.now() - hotelStarted);
                    if (!attempt.check.ok) {
                        work.retries = 1;
                        // The retry needs the same budget as a new property; without it the run fails closed here.
                        if (roomFor()) { delete work.trace.at; delete work.trace.code; delete work.trace.seen; attempt = await priceOnce(hop, work, lane, hotel, attempt); }
                    }
                    const {prices, check} = attempt;
                    slowestHotelMs = Math.max(slowestHotelMs, Date.now() - hotelStarted);
                    if (check.state && (!check.state.document || ['document-changed', 'unauthorized-origin'].includes(work.trace.code ?? ''))) work.settled = `-after-${check.state.ready}-${check.state.route ? 'route' : 'no-route'}`;
                    if (!check.ok) { work.trace.at = check.reason === 'different' ? 'document-different' : 'document-absent'; delete work.trace.code; throw new ConnectorError('document-changed'); }
                    if (!validHiltonNativePriceResult(prices)) { work.trace.at = 'result'; delete work.trace.code; throw new ConnectorError('document-changed'); }
                    // Live (extension d8615bf): a same-document URL rewrite during pricing is refused by the
                    // pricing slot at the next pricing fetch on this document (after an earlier one returned,
                    // guest metadata still usable). Like the earlier capture-rebase refusal, only this hotel is
                    // unverified: the refused fetch was never sent, its prices carry no quote, and the scan goes
                    // on. Every other unauthorized-endpoint stays fatal.
                    const refused: HiltonPricingTrace = work.trace;
                    const slotRefused = prices.status === 'site-changed' && refused.at?.startsWith('fetch-') === true && refused.code === 'unauthorized-endpoint' && refused.seen?.fetch === 'after-fetch' && refused.seen.metadata === 'metadata-ok' && prices.quotes.length === 0;
                    return {work, kind: 'priced', prices, slotRefused, ...attempt.listing ? {listing: attempt.listing} : {}};
                } catch (error) { return {work, kind: 'error', error}; }
                finally { running.delete(index); }
            };
            // Outcomes are committed in distance order, exactly as a one-at-a-time scan would have met
            // them; the first one that ends the scan halts every later hotel.
            const outcomes: HotelOutcome[] = [];
            let committed = 0, stop = false, thrown: {error: unknown} | undefined;
            const adopt = (work: HotelWork) => {
                hotelNumber = work.number; retries = work.retries; settled = work.settled; at = work.at;
                if (work.phase) phase = work.phase;
                delete trace.at; delete trace.code; delete trace.seen;
                Object.assign(trace, work.trace);
            };
            const end = (hotelIndex: number) => { stop = true; haltAt = Math.min(haltAt, hotelIndex); };
            const commit = () => {
                while (!stop && committed < selected.length && outcomes[committed]) {
                    const hotelIndex = committed++, hotel = selected[hotelIndex]!, outcome = outcomes[hotelIndex]!;
                    adopt(outcome.work);
                    if (outcome.kind === 'no-room') { result.status = 'partial'; result.scan.attempts = ledger.coverage('time-budget'); return end(hotelIndex); }
                    if (outcome.kind === 'error') { thrown = {error: outcome.error}; return end(hotelIndex); }
                    const {prices, slotRefused} = outcome;
                    // Live (7c6e0d4): after 11 priced hotels, hotel 12's payment-totals fetch came back
                    // session-required; an immediate rerun was fine. The session ended mid-search: hotels
                    // already verified are kept, this hotel and every later one stay unattempted, and no
                    // sign-in is retried inside this search.
                    if (prices.status === 'session-required' && hotelIndex > 0) {
                        result.status = 'partial';
                        result.scan.attempts = ledger.coverage('session-lost');
                        return end(hotelIndex);
                    }
                    if (fatal[prices.status] && !slotRefused) {
                        result = emptyPriceResult(req, fatal[prices.status]!, phase);
                        result.nativeFailure = {status: prices.status, phase: prices.phase, ...prices.reason ? {reason: prices.reason} : {}};
                        return end(hotelIndex);
                    }
                    const priced = {...hotel, prices};
                    if (new TextEncoder().encode(JSON.stringify({...result, hotels: [...result.hotels, priced]})).byteLength > priceResponseLimit - 8192) {
                        (result.resultBudgetFailures ??= []).push({code: hotel.code, requestCount: prices.requestCount});
                        ledger.record('failed');
                        result.requestCount += prices.requestCount;
                        result.status = 'partial';
                        result.scan.attempts = ledger.coverage(ledger.attempted === selected.length ? 'completed' : 'result-budget');
                        return end(hotelIndex);
                    }
                    result.hotels.push(priced);
                    if (options.listings && outcome.listing) options.listings[hotel.code] = outcome.listing;
                    ledger.record(prices.quotes.length ? 'priced' : ['complete', 'unavailable'].includes(prices.status) ? 'no-verified-price' : 'failed');
                    result.scan.attempts = ledger.coverage('completed');
                    result.requestCount += prices.requestCount;
                    if (!['complete', 'unavailable'].includes(prices.status)) result.status = 'partial';
                    if (prices.status === 'timeout' || prices.coverage.some(c => c.reason !== undefined)) {
                        if (hotelIndex + 1 < selected.length) { result.status = 'partial'; result.scan.attempts = ledger.coverage('provider-failure'); }
                        return end(hotelIndex);
                    }
                }
            };
            // An outcome after which the scan prices no further hotel (the result budget is the commit's).
            const ends = (outcome: HotelOutcome) => outcome.kind !== 'priced' || !!fatal[outcome.prices.status] && !outcome.slotRefused || outcome.prices.status === 'timeout' || outcome.prices.coverage.some(c => c.reason !== undefined);
            // Lanes take hotels in distance order; lane 0 prices in the catalog tab.
            let next = 0;
            const lane = async (number: number) => {
                const state: {tab?: Tab} = number === 0 ? {tab} : {};
                while (next < selected.length && next <= haltAt) {
                    const index = next++;
                    const outcome = await priceHotel(index, state);
                    outcomes[index] = outcome;
                    if (ends(outcome)) haltAt = Math.min(haltAt, index);
                    commit();
                }
            };
            await Promise.all(Array.from({length: Math.min(lanes, selected.length)}, (_, number) => lane(number)));
            if (thrown) throw thrown.error;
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
    // After a stop (the operation signal aborted, or its deadline passed, which check() refuses before the abort
    // timer fires) the operation refuses these closes; its own cancellation performs and
    // reports the remote cleanup. That refusal keeps the stop result. Any other close failure, including a dispatched
    // close that times out while the operation is still active, is a cleanup failure.
    let cleanupComplete = true, unconfirmed = false;
    for (const owned of tabs) await op.call('tab.close', {tab: owned}).then(() => undefined, error => {
        cleanupComplete = false;
        if (!((op.signal.aborted || Date.now() >= op.deadline) && error instanceof ConnectorError && ['cancelled', 'timeout'].includes(error.code))) unconfirmed = true;
    });
    return cleanupComplete || !unconfirmed && ['cancelled', 'timeout'].includes(result.status) ? result : emptyPriceResult(req, 'cleanup-failed', 'cleanup');
}

export interface HiltonSearchOperation extends HiltonOperation { readonly snapshot: {readonly connection: {readonly extensionId: string}} }
export interface HiltonSearchDependencies extends HiltonSearchOptions {
    /** Private profile directory that holds `.hotel-cache`; omitted disables the cache. */
    cacheDirectory?: string;
    refresh?: boolean;
}
const statusCodes = {'signed-out': 'SIGNED_OUT', 'access-denied': 'ACCESS_DENIED', 'rate-limited': 'ACCESS_DENIED', challenge: 'VERIFICATION_REQUIRED', 'site-changed': 'SITE_CHANGED', 'browser-required': 'HOTEL_BROWSER_CONNECTION_REQUIRED', 'permission-required': 'HOTEL_BROWSER_PERMISSION_REQUIRED', cancelled: 'LOGIN_CANCELLED', timeout: 'NETWORK_ERROR', 'network-error': 'NETWORK_ERROR', 'cleanup-failed': 'HOTEL_CLEANUP_FAILED', 'destination-unverified': 'DESTINATION_AMBIGUOUS'} as const;
export function authenticatedHiltonResult(query: HotelQuery, raw: HiltonPriceResult, criteria: SearchCriteria, cached = false, listings: HiltonListings = {}): HotelResult {
    const evidence = hiltonResult(query, raw, criteria, cached, listings);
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
        if (cached) return authenticatedHiltonResult(query, cached.raw, criteria, true, cached.listings);
    }
    const diagnostic = deps.diagnostic ?? {};
    const listings: HiltonListings = {};
    const raw = await searchHiltonPrices(op, request, {...deps, diagnostic, listings});
    if (!['complete', 'partial'].includes(raw.status)) {
        const error=new HotelError(statusCodes[raw.status as keyof typeof statusCodes] ?? 'SITE_CHANGED', hiltonPriceFailureStep(raw) + (raw.phase === 'booking' || raw.phase === 'pricing' ? diagnostic.step ?? '' : ''));
        if(raw.status==='destination-unverified'&&raw.resolvedDestination)error.message+=' Matched location: '+raw.resolvedDestination+'.';
        throw error;
    }
    const result = authenticatedHiltonResult(query, raw, criteria, false, listings);
    // A session lost mid-search was transient live; its partial result is never reused.
    if (deps.cacheDirectory && raw.scan.attempts.stopReason !== 'session-lost') writeHiltonCache(deps.cacheDirectory, key, {raw, listings});
    return result;
}
