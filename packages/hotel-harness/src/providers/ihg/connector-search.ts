import {randomBytes} from 'node:crypto';
import {errorCodes, methods, refusalDiagnostic, type ErrorCode, type Handle, type Method, type Results} from '../../../../browser-extension/src/hotel/connector/contract.js';
import {ConnectorError, randomHex} from '../../../../browser-extension/src/hotel/connector/transport/wire.js';
import {ScanLedger} from '../../distance-core.js';
import {defaultIhgMaxDistanceKm} from '../../request.js';
import {HotelError} from '../../errors.js';
import {boundaryStep} from '../../connector/diagnostics.js';
import {inPlaceRefusal, refusalChannelText, reloadResultsOnce} from '../../connector/reload.js';
import {validatePriceEvidence} from '../../result.js';
import type {HotelQuery, HotelResult, SearchCriteria} from '../../types.js';
import {delay, tabCreate, tabNavigate, tabReady, type IhgAccountDriver, type IhgAccountOperation} from './connector-account.js';
import {catalogRadiusMiles, consumed, ihgCatalogQuery, parseIhgCatalog, readConfiguration, readFailure, searchPairsMatch, selectResultsDestination, selectRootDestination, type IhgFailure} from './connector-catalog.js';
import {projectIhgOffers} from './connector-offers.js';
import {factOf, rebuildTree, truncated, type ConnectorOperation as IhgOperation, type Observation} from '../connector-observation.js';
import {projectIhgPriceResult, validateIhgEvidence} from './normalize.js';
import {IhgRetrievalError} from './errors.js';
import {validateIhgOrdinarySearch} from './search.js';
import {emptyIhgProfilePriceResult as emptyIhgPriceResult, fallbackIhgPriceRewards, ihgCatalogHotelLimit, ihgProfilePriceResultMatchesRequest as ihgPriceResultMatchesRequest, validIhgProfilePriceRequest as validIhgPriceRequest, validIhgPriceRewards, type IhgPriceCoverage, type IhgProfilePriceRequest as IhgPriceRequest, type IhgProfilePriceResult as IhgPriceResult, type IhgPriceScanCoverage, type IhgPricedHotel, type IhgRewardSummary, type IhgScanStopReason} from './protocol.js';
import {validIhgOffersPageResult, type IhgOffersPageResult} from './search-page.js';

export const ihgSearchMethods = ['tab.create', 'tab.navigate', 'tab.state', 'tab.wait', 'tab.close', 'sdk.read', 'fetch.read', 'url.observe', 'url.navigate', 'url.compare', 'document.probe', 'private.release'] as const satisfies readonly Method[];
export interface IhgSearchOptions {
    budgetMs?: number;
    /** Configuration polls; tests inject shorter ones. */
    pause?: (ms: number, signal: AbortSignal) => Promise<void>;
    /** Bounded wait for the page configuration (0.3: ihgCatalogConfigWaitMs). */
    configWaitMs?: number;
    /** Bounded wait for the results page after the redirect navigation (0.3: 30 s). */
    navigationWaitMs?: number;
    /** Receives the value-free step suffix of a failure: the connector code, and the method in flight. */
    diagnostic?: {step?: string; suggestions?: string[]};
    /** Operation rotation: the account driver lends its proved tab and the command reopens its
     * operation. Without it (or without a proved tab) the search keeps one operation and its own tab. */
    rotation?: IhgRotation;
}
export interface IhgRotation {
    driver: Pick<IhgAccountDriver, 'lend' | 'releaseLent' | 'replaceLent'>;
    /** After the driver has confirmed release of its tab, ends the current operation with ordinary
     * confirmed cleanup and opens the next one under the original absolute deadline. */
    reopen(): Promise<IhgAccountOperation>;
}
/** Offers fetches per operation before a planned rotation. Live 2026-10-20 the connector kept
 * every command's bytes until the operation ended (31 offers reads exhausted 8 MiB after 27), so
 * batches were 12. The connector now refunds a command's bytes when it settles and drops the raw
 * offers body after projection: an operation holds only fixed per-command records, so the catalog
 * maximum (ihgCatalogRows, 120) fits one operation and no planned rotation happens. A hotel whose
 * own read still reports buffer-exhausted keeps the one retry in a fresh operation. */
export const ihgOffersPerOperation = 120;
type Phase = IhgPriceResult['phase'];
type TabHandle = Handle & {kind: 'tab'};
type DocumentHandle = Handle & {kind: 'document'};
type UrlObservation = Results<'url.observe'>;

// The final proof (35 s window) and a small framing margin stay outside the sequential offers scan.
const finalProofReserveMs = 50000;
const configurationWaitMs = 10000;
// The optional document-changed classification (ihg-rewrite-1) never eats into cleanup.
const cleanupReserveMs = methods['tab.close'].defaultTimeoutMs, diagnosticBudgetMs = 2000, diagnosticMinMs = 100;
// Request up to 70 s per hotel, bounded by the generic fetch capability and,
// at the call site, the enclosing page/operation deadline.
const offersReadMs = Math.min(70000, methods['fetch.read'].maxTimeoutMs);
/** fetch.read reserves the requested body allowance plus 32 KiB against the operation's
 * fixed 8 MiB budget. Live offers bodies (2026-10-20, the full fieldset): 31 hotels all below
 * 2 MiB, none refused as oversized at a 3 MiB allowance; the minimal request (offersInput) only
 * shrinks them. A 10-night New York stay (2026-10-20) refused 9 of 71 hotels as oversized at
 * 2 MiB, so offers ask for the protocol maximum, 4 MiB; reads run one at a time. */
export const ihgFetchBodyBytes = {
    destinations: 128 * 1024,
    redirect: 128 * 1024,
    catalog: 2 * 1024 * 1024,
    offers: 4 * 1024 * 1024,
} as const;
const connectorCode = (error: unknown): ErrorCode => error instanceof ConnectorError && (errorCodes as readonly string[]).includes(error.code) ? error.code as ErrorCode : 'internal-error';
/** 2.7.1: the value-free class suffix of an original `document-changed` refusal, from that
 * error's own closed diagnostic only (never a later comparison): empty without a class. An
 * absent fact is `unknown`; `not-established` means only that the complete registered-same
 * predicate failed, not that a stay value changed. */
export function ihgRefusalSuffix(error: unknown): string {
    const diagnostic = error instanceof ConnectorError ? refusalDiagnostic(error.code, error.diagnostic) : undefined;
    if (!diagnostic?.refusalClass) return '';
    const fact = <T extends string>(value: boolean | undefined, yes: T, no: T) => value === undefined ? 'unknown' : value ? yes : no;
    return '-class-' + diagnostic.refusalClass + '-added-only-' + fact(diagnostic.addedUnregisteredOnly, 'yes', 'no') + '-registered-' + fact(diagnostic.registeredSame, 'same', 'not-established');
}
const month = (date: string) => String(Number(date.slice(5, 7)) - 1).padStart(2, '0') + date.slice(0, 4);
const day = (date: string) => String(Number(date.slice(8)));
/** The registered results URL of this stay (registered keys only, which routeAllowed admits). */
function registeredResultsHref(resolved: string, query: IhgPriceRequest['query']): string {
    const href = new URL('https://www.ihg.com/hotels/us/en/find-hotels/hotel-search');
    for (const [key, value] of Object.entries({qDest: resolved, qCiD: day(query.checkIn), qCoD: day(query.checkOut), qCiMy: month(query.checkIn), qCoMy: month(query.checkOut), qAdlt: String(query.adults), qRms: '1', qChld: '0', qRtP: '6CBARC'})) href.searchParams.set(key, value);
    return href.href;
}

/** A fixed, provider-text-free explanation of the reward capture state. */
export function ihgRewardDetail(summary: IhgRewardSummary): string {
    if (summary.status === 'captured') return 'IHG Reward Night data was captured; points are shown only after validation.';
    return `IHG Reward Night data was not captured (${summary.status}${summary.reasons.length ? ': ' + summary.reasons.join(', ') : ''}).`;
}
// A page reward part that fails validation is replaced by a summary-only error,
// so it can never discard otherwise valid cash.
function sanitizeRewards(value: IhgOffersPageResult, request: IhgPriceRequest): IhgOffersPageResult {
    if (value.status !== 'ready' || !value.hotel || validIhgPriceRewards(value.hotel.rewards, request)) return value;
    const rewards = fallbackIhgPriceRewards(request);
    return {...value, hotel: {...value.hotel, rewards}, rewardSummary: rewards.summary};
}
/** The minimal offers request: only what projectIhgOffers reads. Rate details and policies always;
 * tax details for the fee/tax subtotals and definitions behind the totals; additional plan
 * descriptions for longRateName (rate name and type). Package details, bonus rates and upsells are
 * never read. Alternate payments (Reward Night points and Points & Cash) only when requested. */
export const ihgOffersInput = (request: IhgPriceRequest, code: string) => ({products: [{productCode: 'SR' as const, guestCounts: [{otaCode: 'AQC10' as const, count: request.query.adults}, {otaCode: 'AQC8' as const, count: 0 as const}] as never, startDate: request.query.checkIn, endDate: request.query.checkOut, quantity: 1 as const}], startDate: request.query.checkIn, endDate: request.query.checkOut, hotelMnemonics: [code], rates: {ratePlanCodes: [{internal: 'IVANI' as const}]},
    options: {disabilityMode: 'ACCESSIBLE_AND_NON_ACCESSIBLE' as const, returnAdditionalRatePlanDescriptions: true, includePackageDetails: false, includeTaxDetails: true},
    fieldset: ['rateDetails', 'rateDetails.policies', ...request.query.payments.some(payment => payment !== 'cash') ? ['alternatePayments'] : []] as ('rateDetails' | 'rateDetails.policies' | 'alternatePayments')[]});
const redirectInput = (request: IhgPriceRequest, resolved: string, config: {brand: string; language: string; country: string}) => {
    const q = request.query, core = config.brand.toLowerCase() === '6c';
    return {path: 'hotelsearchresults' as const, destination: resolved, localeCode: config.language, regionCode: config.country, brandCode: config.brand, checkInDate: day(q.checkIn), checkInMonthYear: month(q.checkIn), checkOutDate: day(q.checkOut), checkOutMonthYear: month(q.checkOut), numberOfAdults: String(q.adults) as '1', numberOfChildren: '0' as const, numberOfRooms: '1' as const, rateCode: '6CBARC' as const, qRtP: '6CBARC' as const, corporateNumber: '' as const, _pmid: '' as const, radius: '30', brands: core ? 'ic.ki.vn.in.cp.hi.ex.rs.cv.sb.cw.ul.6c.rc.tc.ma.va.vx.re.sp.ct.nd.ii' : '', sortOrder: core ? '' as const : 'BRAND' as const};
};

/** Offers response gates (HTTP status, JSON, size) that the page helper checked before
 * projecting; the registered facts replace the page-side reads. */
function offersGate(observation: Observation): IhgOffersPageResult | undefined {
    const status = factOf(observation, 'http.status'), fail = (state: IhgOffersPageResult['status'], phase: IhgOffersPageResult['phase']): IhgOffersPageResult => ({status: state, phase, hotel: null, rewardSummary: null});
    if (status === 403) return fail('access-denied', 'offers-response-document');
    if (status === 429) return fail('rate-limited', 'offers-response-document');
    if (typeof status === 'number' && (status < 200 || status >= 300)) return fail('site-changed', status < 500 ? 'offers-response-4xx' : status < 600 ? 'offers-response-5xx' : 'offers-response-status');
    if (factOf(observation, 'response.json') !== 'true') return fail('site-changed', 'offers-response-json');
    if (truncated(observation)) return fail('site-changed', 'offers-response-size-lt4m');
    return undefined;
}
const offersError = (error: unknown): IhgOffersPageResult | 'timeout' => {
    const code = error instanceof ConnectorError ? error.code : 'internal-error';
    if (code === 'cancelled') throw error;
    if (code === 'timeout') return 'timeout';
    const fail = (status: IhgOffersPageResult['status'], phase: IhgOffersPageResult['phase']): IhgOffersPageResult => ({status, phase, hotel: null, rewardSummary: null});
    return code === 'access-denied' ? fail('access-denied', 'offers-response-document') : code === 'rate-limited' ? fail('rate-limited', 'offers-response-document') : code === 'network-error' ? fail('network-error', 'offers-fetch') :
        code === 'oversized' ? fail('site-changed', 'offers-response-size-lt4m') : ['document-changed', 'stale-handle'].includes(code) ? fail('site-changed', 'offers-response-document') : fail('site-changed', 'offers-fetch');
};

/** Silent distance-bounded IHG catalog and offers search through the connector. Account
 * proofs belong to HotelRecoveryPolicy (before and after this work). Resolves a result
 * for every outcome; only cancellation and operation timeout throw. */
export async function searchIhgPrices(operation: IhgOperation, request: IhgPriceRequest, options: IhgSearchOptions = {}): Promise<IhgPriceResult> {
    // Value-free diagnostics: the connector method in flight when an error escapes.
    let thrown: {method: Method; error: unknown} | undefined, suffix = '';
    // The current operation: rotation replaces it between offers batches.
    let current = operation;
    const op: IhgOperation = {
        call: (async (method: Method, params: never, callOptions?: {timeoutMs?: number}) => { try { return await current.call(method, params, callOptions); } catch (error) { thrown = {method, error}; throw error; } }) as IhgOperation['call'],
        remaining: () => current.remaining(), get signal() { return current.signal; }, get deadline() { return current.deadline; }, get reference() { return current.reference; },
    };
    // The proved account tab, lent to this search. Rotation explicitly closes it and creates a
    // fresh direct results tab; final successful settlement closes the last one.
    const lent = options.rotation?.driver.lend(), rotation = lent ? options.rotation : undefined;
    // The pinned results document and its observed URL, once acquired: a document-changed refusal
    // of a results read is then classified (value-free) before cleanup.
    // `refusal` is the error the step's code came from: its own diagnostic is the class suffix (2.7.1).
    let pinned: {document: DocumentHandle; url: UrlObservation['url']} | undefined, classify = false, refusal: unknown;
    const readFailed = (error: unknown, at: Phase): IhgFailure => { const failure = readFailure(error, at); suffix = '-code-' + connectorCode(error); refusal = error; if (pinned && connectorCode(error) === 'document-changed') classify = true; return failure; };
    const failed = (status: IhgPriceResult['status'], phase: Phase) => { const result = emptyIhgPriceResult(request, status, phase); return ihgPriceResultMatchesRequest(result, request) ? result : emptyIhgPriceResult(request, 'site-changed', phase); };
    if (!validIhgPriceRequest(request)) return failed('site-changed', 'initialization');
    const deadline = Date.now() + Math.min(options.budgetMs ?? 240000, op.remaining()), within = () => deadline - Date.now();
    const pause = (ms: number) => (options.pause ?? delay)(ms, op.signal);
    // A fresh observation salt for this search's reads, never from disk; digests are unused.
    const salt = randomBytes(32).toString('hex'), query = request.query;
    const release = async (result: Observation['result']) => { if (!op.signal.aborted) await op.call('private.release', {result}); };
    // The upcoming read's allowance: the per-hotel offers allowance, inside the final-proof reserve.
    const allowance = () => Math.min(offersReadMs, within() - finalProofReserveMs);
    let phase: Phase = 'destination-clarify', result = failed('site-changed', phase), tab: TabHandle | undefined;
    /** Results acquisition (B3-I), inside the results-navigation window: an ihg.search document
     * other than the root (the first interactive sample), its current-document URL observation
     * carrying the requested stay, then a second sample at least one 250 ms poll later on that
     * exact document: url.compare `equal` to the first observation (the same document, which a
     * documentId-targeted read proves, and the same route). Chrome `complete` is never required.
     * A permitted (equivalent) rewrite is 0.3's tolerated drift: the drifted URL is observed again
     * on the same document, which requires the page and Chrome to agree on it, and that
     * observation (stay checked again) is the settled one, so continuous equivalent drift cannot
     * hold acquisition off. A different document or a non-equivalent URL is refused. A read-only document-changed is a pending sample while
     * tab.state shows no document or the same one (A1). Every nested call and pause is clamped to
     * the window, no call starts once it has run out, and a reply that arrives after it (an equal
     * comparison included) is refused; expiry and cancellation end it. Each refusal names its
     * exit, value-free: `exit` below. Without a root (rotation) the tab's current results document
     * is acquired the same way. */
    type Acquired = {document: DocumentHandle; here: UrlObservation};
    const settledResults = async (root: DocumentHandle | undefined, resolved: string, windowMs = options.navigationWaitMs ?? 30000): Promise<Acquired | {exit: string}> => {
        const end = Date.now() + Math.min(windowMs, within()), left = () => end - Date.now();
        const clamp = (method: Method) => ({timeoutMs: Math.max(1, Math.min(methods[method].defaultTimeoutMs, left()))});
        // The latest sample, value-free: what the window ended on.
        let last = 'none';
        const observe = async (document: DocumentHandle): Promise<Acquired | {exit: string}> => {
            const here = await op.call('url.observe', {document, source: 'current-document'}, clamp('url.observe'));
            if (left() <= 0) return {exit: 'late'};
            if (here.route !== 'ihg.search') return {exit: 'observe-route'};
            return searchPairsMatch(here.public, resolved, query) ? {document, here} : {exit: 'observe-stay'};
        };
        let seen: DocumentHandle | undefined, candidate: Acquired | undefined;
        while (left() > 0) {
            try {
                if (!seen) {
                    const state = await op.call('tab.wait', {tab: tab!, ready: 'interactive'}, {timeoutMs: Math.max(1, left())});
                    if (left() <= 0) break;
                    if (state.route === 'ihg.search' && state.document && state.document.id !== root?.id) seen = state.document;
                    else last = !state.document ? 'absent' : state.document.id === root?.id ? 'root' : 'route';
                }
                if (seen && !candidate) {
                    if (left() <= 0) break;
                    const observed = await observe(seen);
                    if ('exit' in observed) return observed;
                    candidate = observed;
                    last = 'observed';
                } else if (candidate) {
                    const {relation} = await op.call('url.compare', {document: candidate.document, url: candidate.here.url, recipe: 'ihg.search-presentation'}, clamp('url.compare'));
                    if (left() <= 0) return {exit: 'late'};
                    if (relation === 'equal') return candidate;
                    if (relation === 'different') return {exit: 'compare-different'};
                    return await observe(candidate.document);
                }
            } catch (error) {
                const code = connectorCode(error);
                if (code !== 'document-changed' && (code !== 'timeout' || op.signal.aborted || op.remaining() <= 0)) throw error;
                last = code;
                if (code === 'document-changed' && seen && left() > 0) {
                    const state = await op.call('tab.state', {tab: tab!}, clamp('tab.state'));
                    if (state.document && state.document.id !== seen.id) return {exit: 'replaced'};
                    last += state.document ? '-same' : '-absent';
                }
            }
            if (left() <= 0) break;
            await pause(Math.min(250, left()));
        }
        // The window ended: before any results document, before its first observation, or between samples.
        return {exit: (!seen ? 'no-results-document-' : !candidate ? 'unobserved-' : 'unsettled-') + last};
    };
    const fail = (failure: IhgFailure) => { if (failure.phase !== phase) suffix = ''; phase = failure.phase; if(failure.suggestions?.length&&options.diagnostic)options.diagnostic.suggestions=[...failure.suggestions]; result = failed(failure.status === 'destination-ambiguous' ? 'query-unverified' : failure.status as IhgPriceResult['status'], failure.phase); };
    try {
        if (lent) await tabNavigate(op, tab = lent, 'ihg.public-root', 'https://www.ihg.com/');
        else tab = (await tabCreate(op, 'ihg.public-root', 'https://www.ihg.com/')).tab;
        const root = (await tabReady(op, tab, 'interactive')).document;
        if (!root) throw new ConnectorError('document-changed');
        // Public home: destination lookup and the redirect request (ihgDestinationRedirectPage).
        phase = 'input-config';
        const home = await readConfiguration(op, root, salt, options.configWaitMs ?? configurationWaitMs, pause, {invalid: 'input-config', timeout: 'input-config', lexical: 'input-config'});
        if ('status' in home) return fail(home), finish();
        phase = 'destination-request';
        let rootRows: Observation;
        try { rootRows = await op.call('fetch.read', {document: root, endpoint: 'ihg.destinations', input: {destination: query.destination, chainCode: home.config.brand}, salt, maxBodyBytes: ihgFetchBodyBytes.destinations}); } catch (error) { return fail(readFailed(error, phase)), finish(); }
        // Root destinations: released once the destination is selected.
        const selected = await consumed(op, rootRows.result, () => selectRootDestination(rootRows, query.destination));
        if ('status' in selected) return fail(selected), finish();
        const resolved = selected.label;
        phase = 'redirect-request';
        let redirect: Observation;
        try { redirect = await op.call('fetch.read', {document: root, endpoint: 'ihg.redirect', input: redirectInput(request, resolved, home.config), salt, maxBodyBytes: ihgFetchBodyBytes.redirect}); } catch (error) { return fail(readFailed(error, phase)), finish(); }
        const refused = factOf(redirect, 'http.status');
        if (refused !== 200 || truncated(redirect) || factOf(redirect, 'response.json') !== 'true') return fail({status: refused === 403 ? 'access-denied' : refused === 429 ? 'rate-limited' : 'site-changed', phase: typeof refused === 'number' && refused >= 400 && refused < 500 ? 'redirect-response-4xx' : typeof refused === 'number' && refused >= 500 ? 'redirect-response-5xx' : 'redirect-response-body'}), finish();
        phase = 'redirect-proof';
        const target = await op.call('url.observe', {document: root, source: 'ihg.redirect', result: redirect.result});
        if (!searchPairsMatch(target.public, resolved, query)) return fail({status: 'query-unverified', phase}), finish();
        phase = 'redirect';
        await op.call('url.navigate', {document: root, url: target.url, tab, recipe: 'ihg.redirect-results', actionId: randomHex()});
        phase = 'results-navigation';
        // The site-directed navigation commits asynchronously; the results app may still rewrite
        // its own URL (0.3: a stable pin, two equal samples 250 ms apart, 30 s).
        const acquired = await settledResults(root, resolved);
        // The redirect result backed the url.observe proof of the navigated URL; kept until the navigation settled.
        await release(redirect.result);
        if ('exit' in acquired) { suffix = '-exit-' + acquired.exit; return fail({status: 'site-changed', phase}), finish(); }
        // `let`: one reload after a registered-same refusal of the catalog read re-pins both (below).
        let results = acquired.document, here = acquired.here;
        pinned = {document: results, url: here.url};
        // After acquisition the pinned results document and its observed URL are the reference;
        // Chrome `complete` is not required to keep reading it. Before each next fetch an exact
        // ready/same read of that document (it passes the worker's refresh against Chrome's URL,
        // which a capture's rebase can briefly run ahead of) is polled within the enclosing
        // allowance, then its URL must stay equivalent to the observed one (A1): a read-only
        // document-changed is pending while tab.state shows no document or the pinned one. A
        // different document, a non-equivalent URL, any other refusal or the end of the allowance
        // stops. Polling never repeats a fetch, action or navigation.
        // The value-free reason of the latest continuity refusal (live round 4: the step named only
        // the stage). `ended-<last>` is the allowance ending on that sample; `document-changed-absent`
        // means the tab showed no document for the pinned one, the signature of a same-document URL
        // change the connector does not rebase.
        let continuity = '';
        const stable = async (allowanceMs = allowance()): Promise<boolean> => {
            const end = Date.now() + Math.max(1000, allowanceMs), left = () => end - Date.now();
            const clamp = (method: Method) => ({timeoutMs: Math.max(1, Math.min(methods[method].defaultTimeoutMs, left()))});
            let last = 'none';
            const stop = (why: string) => { continuity = '-exit-continuity-' + why; return false; };
            for (;;) {
                if (left() <= 0) return stop('ended-' + last);
                try {
                    const probe = await op.call('document.probe', {document: results, facts: ['document.same', 'document.ready']}, clamp('document.probe'));
                    const fact = (id: string) => probe.facts.find(f => f.id === id)?.value;
                    if (left() <= 0) return stop('ended-' + last);
                    if (probe.complete && fact('document.same') === 'true' && ['interactive', 'complete'].includes(String(fact('document.ready')))) {
                        const {relation} = await op.call('url.compare', {document: results, url: here.url, recipe: 'ihg.search-presentation'}, clamp('url.compare'));
                        // A comparison that arrives after the allowance is refused, even an equal one.
                        if (left() <= 0) return stop('late');
                        return relation !== 'different' || stop('compare-different');
                    }
                    last = 'not-ready';
                } catch (error) {
                    const code = connectorCode(error);
                    // A probe clamped to the allowance that runs out is the allowance's end, not an operation timeout.
                    if (code === 'timeout' && !op.signal.aborted && op.remaining() > 0) return stop('timeout');
                    if (code !== 'document-changed') throw error;
                    if (left() <= 0) return stop('ended-document-changed');
                    const state = await op.call('tab.state', {tab: tab!}, clamp('tab.state'));
                    if (state.document && state.document.id !== results.id) return stop('replaced');
                    last = 'document-changed-' + (state.document ? 'same' : 'absent');
                    if (left() <= 0) return stop('ended-' + last);
                }
                if (left() <= 0) return stop('ended-' + last);
                await pause(Math.min(250, left()));
                if (left() <= 0) return stop('ended-' + last);
            }
        };
        // A page-pin origin refusal or a read-only document-changed of a configuration poll is
        // pending inside its 10 s window while the tab shows no document or the same results
        // document (B3-I; U handles allowed injection-time drift).
        const sameResults = async (leftMs: number) => {
            let state: Results<'tab.state'>;
            try { state = await op.call('tab.state', {tab: tab!}, {timeoutMs: Math.max(1, Math.min(methods['tab.state'].defaultTimeoutMs, leftMs))}); }
            catch (error) { if (connectorCode(error) === 'timeout' && !op.signal.aborted && op.remaining() > 0) return false; throw error; }
            return !state.document || state.document.id === results.id && state.route === 'ihg.search';
        };

        // Results page: configuration, destination continuation and the catalog (ihgCatalogPage).
        // Undefined: the failure is recorded (fail) and the search finishes.
        const catalogRead = async (): Promise<{list: Observation; coordinates: boolean} | undefined> => {
            phase = 'property-projection';
            const page = await readConfiguration(op, results, salt, options.configWaitMs ?? configurationWaitMs, pause, {invalid: 'catalog-config-invalid-page', timeout: 'catalog-config-timeout-page', lexical: 'catalog-config-lexical'}, sameResults);
            if ('status' in page) { fail(page); return undefined; }
            phase = 'catalog-destination-request';
            if (!await stable()) { fail({status: 'site-changed', phase}); suffix = continuity; return undefined; }
            let again: Observation;
            try { again = await op.call('fetch.read', {document: results, endpoint: 'ihg.destinations', input: {destination: query.destination, chainCode: page.config.brand, 'ihg-language': page.config.locale}, salt, maxBodyBytes: ihgFetchBodyBytes.destinations, continuation: 'ihg.destinations-catalog'}); } catch (error) { fail(readFailed(error, phase)); return undefined; }
            const row = selectResultsDestination(again, resolved);
            if ('status' in row) { fail(row); return undefined; }
            phase = 'destination-proof';
            // Coordinates are the only request shape with an explicit radius; prefer them over the opaque search context.
            const radius = catalogRadiusMiles(request.maxDistanceKm), coordinates = row.latitude !== null && row.longitude !== null;
            const context = !coordinates && again.structure.some(entry => entry.path.length === 2 && entry.path[0] === row.index && entry.path[1] === 'searchContext' && entry.kind === 'object');
            if (!coordinates && !context) { fail({status: 'site-changed', phase}); return undefined; }
            const detailsInput = {rebrandStartDate: query.checkIn, ...coordinates ? {geoLocation: {lat: row.latitude!, lon: row.longitude!, radius}, fallbackSearch: {minHotels: ihgCatalogHotelLimit, maxRadius: radius, incrementRadiusBy: radius}} : {}, geoLocationDistance: {distanceType: 'STRAIGHT_LINE' as const, distanceUnit: 'MI' as const}, size: ihgCatalogHotelLimit, sortBy: 'DISTANCE' as const};
            phase = 'results-request';
            if (!await stable()) { fail({status: 'site-changed', phase}); suffix = continuity; return undefined; }
            // Results destinations: released once the catalog's configuration continuation and
            // optional private search-context input have settled (sent or refused).
            const listed = await consumed(op, again.result, async (): Promise<{list: Observation} | {failure: IhgFailure}> => {
                try { return {list: await op.call('fetch.read', {document: results, endpoint: 'ihg.catalog', query: ihgCatalogQuery, input: {detailsInput}, salt, maxBodyBytes: ihgFetchBodyBytes.catalog, configurationSource: again.result, ...context ? {privateInputs: [{pair: 'ihg.search-context' as const, result: again.result, indices: [row.index]}]} : {}})}; } catch (error) { return {failure: readFailed(error, phase)}; }
            });
            if ('failure' in listed) { fail(listed.failure); return undefined; }
            return {list: listed.list, coordinates};
        };
        let listed = await catalogRead();
        // Live (IHG, extension fdf842a): the catalog read was refused document-changed because the
        // results app rewrote an unregistered presentation value on the pinned document while every
        // registered stay key stayed the same (the refusal's own registeredSame fact). The worker
        // never rebases that document again (attachDocument re-runs the same rebase, so tab.state
        // shows no document for it), so it cannot be re-acquired; a new one can. Once: tab.navigate
        // reloads the tab at the registered results URL of this stay (registered keys only, which
        // routeAllowed admits), the same acquisition as after the redirect pins the new document and
        // verifies the stay from its own URL, and the results page is read again. Without that
        // verified acquisition the original failure stands, exactly as before (connector/reload.ts).
        if (!listed && (phase as Phase) === 'results-request' && suffix === '-code-document-changed' && inPlaceRefusal(refusal) && refusalDiagnostic(refusal.code, refusal.diagnostic)?.registeredSame === true && !op.signal.aborted) {
            const original = {suffix, refusal, classify, result};
            const old = results;
            const reloaded = await reloadResultsOnce(() => op.call('tab.navigate', {tab: tab!, route: 'ihg.search', href: registeredResultsHref(resolved, query), actionId: randomHex()}),
                async windowMs => { const acquired = await settledResults(old, resolved, Math.min(windowMs, options.navigationWaitMs ?? windowMs)); return 'exit' in acquired ? null : acquired; }, within() - finalProofReserveMs);
            if (!reloaded) { ({suffix, refusal, classify, result} = original); phase = 'results-request'; return finish(); }
            results = reloaded.document; here = reloaded.here;
            pinned = {document: results, url: here.url}; classify = false; suffix = ''; refusal = undefined;
            listed = await catalogRead();
        }
        if (!listed) return finish();
        const {list, coordinates} = listed;
        // Catalog: released after its continuity check and parsing.
        const catalog = await consumed(op, list.result, async (): Promise<IhgFailure | ReturnType<typeof parseIhgCatalog>> => {
            if (!await stable()) return {status: 'site-changed', phase: 'results-response-document'};
            return parseIhgCatalog(list, {query, resolved, name: request.name, brand: request.brand, maxDistanceKm: request.maxDistanceKm, extent: coordinates ? 'requested-radius' : 'provider-defined'});
        });
        if ('status' in catalog) {
            fail(catalog);
            if (catalog.phase === 'results-response-document') suffix = continuity;
            return finish();
        }

        // Offers: one proven one-mnemonic request per selected hotel, in catalog order.
        const properties = catalog.properties, priced: IhgPricedHotel[] = [], ledger = new ScanLedger();
        let terminalStatus: IhgPriceResult['status'] | null = null, terminalPhase: Phase = 'offers', stoppedAfterVerifiedPrefix = false, stopReason: IhgScanStopReason = 'completed';
        // 2.7.1: the previous hotel's offers read refused document-changed. When the next
        // continuity check then ends the scan, the step keeps that original refusal and its class.
        let offersRefusal: unknown;
        // Rotation: offers fetches in the current operation; a hotel whose own offers read reported
        // buffer-exhausted goes back to the front of the queue once and forces the next operation.
        const queue = [...properties], retried = new Set<string>();
        let fetched = 0, exhausted = false;
        /** One operation boundary: explicitly close the lent results tab, require ordinary confirmed
         * operation cleanup, open the replacement operation, then create one fresh tab directly at
         * the registered results URL. Fresh document and URL handles are re-established read-only by
         * the same acquisition as after the redirect. No destination, redirect or catalog request
         * repeats, and no receiver opens after either release uncertainty. */
        const rotate = async (): Promise<boolean> => {
            phase = 'offers-rotation';
            await rotation!.driver.releaseLent(current as IhgAccountOperation, tab!);
            pinned = undefined;
            current = await rotation!.reopen();
            tab = (await tabCreate(op, 'ihg.search', registeredResultsHref(resolved, query))).tab;
            rotation!.driver.replaceLent(tab);
            const acquired = await settledResults(undefined, resolved, Math.min(options.navigationWaitMs ?? 30000, within() - finalProofReserveMs));
            if ('exit' in acquired) { fail({status: 'site-changed', phase}); suffix = '-exit-' + acquired.exit; return false; }
            results = acquired.document; here = acquired.here;
            pinned = {document: results, url: here.url};
            fetched = 0; exhausted = false;
            return true;
        };
        scan: while (queue.length) {
            if (within() <= finalProofReserveMs) { stopReason = 'time-budget'; break; }
            if (rotation && (exhausted || fetched >= ihgOffersPerOperation) && !await rotate()) return finish();
            const property = queue.shift()!;
            phase = 'offers';
            if (!await stable()) {
                terminalStatus = 'site-changed'; terminalPhase = 'offers-response-document'; stopReason = 'site-changed';
                // Only an original class changes the step; without one it stays exactly as before.
                if (ihgRefusalSuffix(offersRefusal)) { suffix = '-code-document-changed'; refusal = offersRefusal; }
                break;
            }
            offersRefusal = undefined;
            let page: IhgOffersPageResult, read: Observation | undefined;
            fetched++;
            try {
                read = await op.call('fetch.read', {document: results, endpoint: 'ihg.offers', input: ihgOffersInput(request, property.code), salt, maxBodyBytes: ihgFetchBodyBytes.offers}, {timeoutMs: Math.max(1000, Math.min(offersReadMs, within() - finalProofReserveMs))});
                page = offersGate(read) ?? projectIhgOffers(rebuildTree(read), query, property);
            } catch (error) {
                const bufferExhausted = connectorCode(error) === 'buffer-exhausted';
                // Deferred without an attempt, then retried once in the next operation. A second
                // exhaustion records this hotel failed and poisons the operation so a later hotel
                // starts only after another confirmed rotation.
                if (rotation && bufferExhausted && !retried.has(property.code)) {
                    retried.add(property.code); queue.unshift(property); exhausted = true;
                    continue;
                }
                if (rotation && bufferExhausted) exhausted = true;
                const mapped = offersError(error);
                if (connectorCode(error) === 'document-changed') offersRefusal = error;
                // The offers-only deadline is earlier than the operation deadline: record the attempted
                // hotel's timeout, then stop cleanly so verified hotels still get the final account proof.
                if (mapped === 'timeout') {
                    if (op.remaining() <= 0 || op.signal.aborted) throw error;
                    ledger.record('failed'); stopReason = 'time-budget'; break scan;
                }
                page = mapped;
            }
            // Offers: released after this hotel's gate and projection, rejections included. A
            // failed release is outside the per-hotel mapping above: it stops the scan.
            if (read) await release(read.result);
            read = undefined;
            phase = 'offers-execution';
            if (page.status !== 'ready') {
                // Per-hotel gates (currency, definitions) and envelope gates both count as one attempted hotel.
                ledger.record(page.status === 'unavailable' ? 'no-verified-price' : 'failed');
                if (page.status === 'access-denied' || page.status === 'rate-limited') {
                    stopReason = page.status;
                    if (priced.length === 0) { terminalStatus = page.status; terminalPhase = page.phase; } else stoppedAfterVerifiedPrefix = true;
                    break;
                }
                // Projection-envelope and fee-definition gates are terminal and
                // retain their value-free phase in the user-visible diagnostic
                // instead of becoming anonymous per-hotel failures.
                if (page.status === 'site-changed' && ['offers-projection-result-limit','offers-projection-fee-definitions-type','offers-projection-fee-definitions-limit'].includes(page.phase)) {
                    terminalStatus = 'site-changed'; terminalPhase = page.phase; stopReason = 'site-changed'; break;
                }
                if (page.status === 'site-changed' && page.phase === 'offers-response-4xx' && priced.length === 0) { terminalStatus = 'site-changed'; terminalPhase = page.phase; stopReason = 'site-changed'; break; }
                continue;
            }
            const checked = sanitizeRewards(page, request);
            const usable = checked.hotel && checked.hotel.quotes.length === 0 && checked !== page ? {status: 'unavailable' as const, phase: 'offers-definitions' as const, hotel: null, rewardSummary: fallbackIhgPriceRewards(request).summary} : checked;
            if (!validIhgOffersPageResult(usable, query, resolved, property)) { ledger.record('failed'); continue; }
            if (usable.status === 'ready') {
                priced.push(usable.hotel!);
                ledger.record('priced');
            } else ledger.record(usable.status === 'unavailable' ? 'no-verified-price' : 'failed');
        }
        phase = 'completed';
        const requested = (payment: 'cash' | 'points' | 'cash_points') => query.payments.includes(payment);
        const unattempted = properties.length - ledger.attempted;
        const attempts = ledger.coverage(unattempted === 0 ? 'completed' : stopReason) as IhgPriceScanCoverage['attempts'];
        const scanCoverage: IhgPriceScanCoverage = {catalog: catalog.coverage, attempts, maxDistanceKm: request.maxDistanceKm};
        const cashOk = requested('cash') && priced.some(hotel => hotel.quotes.length > 0), captured = priced.find(hotel => hotel.rewards.summary.status === 'captured')?.rewards.summary, reward = captured ? ihgRewardDetail(captured) : 'IHG Reward Night data was not captured for any priced property.';
        const partialDetail = unattempted ? `${unattempted} selected hotel(s) were not attempted because the scan stopped for ${scanCoverage.attempts.stopReason}.` : null;
        const paymentCoverage: IhgPriceCoverage = {
            cash: {status: requested('cash') ? (cashOk ? 'available' : 'unverified') : 'not-requested', detail: requested('cash') ? partialDetail ?? (!cashOk ? 'IHG returned no verified room-only cash quote for the attempted properties.' : null) : null},
            points: {status: requested('points') ? 'unverified' : 'not-requested', detail: requested('points') ? [partialDetail, reward].filter(Boolean).join(' ') : null},
            cash_points: {status: requested('cash_points') ? 'unverified' : 'not-requested', detail: requested('cash_points') ? [partialDetail, reward].filter(Boolean).join(' ') : null},
        };
        const cashOnly = query.payments.length === 1 && requested('cash');
        const status: IhgPriceResult['status'] = terminalStatus ?? (properties.length === 0 ? 'complete' : priced.length && cashOnly && unattempted === 0 && !stoppedAfterVerifiedPrefix ? 'complete' : 'partial');
        const assembled: IhgPriceResult = {kind: 'hotel-ihg-prices-v1', status, phase: terminalStatus ? terminalPhase : 'completed', query, observedAt: Date.now(), resolvedDestination: resolved, hotels: [...priced], maxDistanceKm: request.maxDistanceKm, scanCoverage, paymentCoverage, accountStage: null};
        result = ihgPriceResultMatchesRequest(assembled, request) ? assembled : failed('site-changed', 'property');
    } catch (error) {
        const code = error instanceof ConnectorError ? error.code : 'internal-error';
        const escaped = thrown as {method: Method; error: unknown} | undefined;
        suffix = (escaped && escaped.error === error ? '-at-' + escaped.method.replace('.', '-') : '') + '-code-' + connectorCode(error);
        refusal = error;
        if (pinned && connectorCode(error) === 'document-changed') classify = true;
        // A rotation tab release or operation close that was not confirmed is cleanup failure.
        if (escaped?.method === 'tab.close' || boundaryStep(error, connectorCode(error))?.startsWith('connector-cleanup-')) { phase = 'cleanup'; result = failed('cleanup-failed', phase); }
        else result = failed(op.signal.aborted || code === 'cancelled' ? 'cancelled' : Date.now() >= deadline || code === 'timeout' ? 'timeout' : code === 'network-error' ? 'network-error' : 'site-changed', phase);
    }
    return await finish();
    async function finish(): Promise<IhgPriceResult> {
        // ihg-rewrite-1 (option C): a results read refused document-changed. Two existing,
        // value-free reads tell its cause apart: url.compare of the page's own URL against the
        // pinned observation (equal: the page did not rewrite, Chrome's side moved; equivalent;
        // different: the page rewrote non-equivalently), and tab.state's document (same, absent,
        // other). They are optional: they share at most 2 s of what is left after tab.close's
        // reserve, are skipped when that is not available, and any failure (an expired operation
        // included) leaves the step and the cleanup exactly as they were.
        // 2.7.1: the original refusal's own class follows those samples, or directly follows
        // -code-document-changed when they were skipped. It costs no read.
        const channel = refusalChannelText(refusal), original = suffix.endsWith('-code-document-changed') ? ihgRefusalSuffix(refusal) + (channel ? '-channel-' + channel : '') : '';
        if (classify && pinned && tab && suffix.endsWith('-code-document-changed') && !op.signal.aborted) {
            try {
                const end = Date.now() + Math.min(diagnosticBudgetMs, op.remaining() - cleanupReserveMs), left = () => end - Date.now();
                if (left() >= diagnosticMinMs) {
                    const {relation} = await op.call('url.compare', {document: pinned.document, url: pinned.url, recipe: 'ihg.search-presentation'}, {timeoutMs: left()});
                    if (left() >= diagnosticMinMs) {
                        const state = await op.call('tab.state', {tab}, {timeoutMs: left()});
                        if (left() > 0) suffix += '-url-' + relation + '-tab-' + (state.document?.id === pinned.document.id ? 'same' : state.document ? 'other' : 'absent');
                    }
                }
            } catch { /* unclassified */ }
        }
        suffix += original;
        let cleanupComplete = true;
        // A lent (or replacing) tab stays the account driver's: the final proof navigates it home
        // and successful settlement releases it.
        if (tab && !lent) cleanupComplete = await op.call('tab.close', {tab}).then(() => true, () => false);
        tab = undefined;
        if (!cleanupComplete) suffix = '';
        if (options.diagnostic && !['complete', 'partial'].includes(result.status)) options.diagnostic.step = suffix;
        return cleanupComplete ? result : failed('cleanup-failed', 'cleanup');
    }
}

export type IhgSearchOperation = IhgOperation;
const statusCodes = {'signed-out': 'SIGNED_OUT', 'access-denied': 'ACCESS_DENIED', 'rate-limited': 'ACCESS_DENIED', challenge: 'VERIFICATION_REQUIRED', 'site-changed': 'SITE_CHANGED', 'browser-required': 'HOTEL_BROWSER_CONNECTION_REQUIRED', 'permission-required': 'HOTEL_BROWSER_PERMISSION_REQUIRED', cancelled: 'HOTEL_SEARCH_CANCELLED', timeout: 'HOTEL_SEARCH_TIMEOUT', 'network-error': 'NETWORK_ERROR', 'cleanup-failed': 'HOTEL_CLEANUP_FAILED', 'pricing-unavailable': 'PRICING_UNAVAILABLE', 'migration-pending': 'HOTEL_BROWSER_UPDATE_REQUIRED'} as const;
const destinationPhases: readonly string[] = ['destination-clarify', 'destination-selection', 'catalog-destination-shape', 'catalog-destination-match', 'redirect', 'destination-proof'];
/** The HotelRecoveryPolicy `work` for an IHG search. The caller has already verified the
 * profile's signed-in session (and will verify it again); everything here is the silent price search. */
export async function searchIhgConnector(op: IhgSearchOperation, query: HotelQuery, criteria: SearchCriteria = {}, options: IhgSearchOptions = {}): Promise<HotelResult> {
    validateIhgOrdinarySearch(query, criteria);
    const request: IhgPriceRequest = {source: 'ihg', profile: query.profile, action: 'search-prices-v2', query: {destination: query.destination, checkIn: query.checkIn, checkOut: query.checkOut, adults: query.occupancy[0]!.adults, currency: 'USD', payments: [...query.payments]}, maxDistanceKm: criteria.maxDistanceKm ?? defaultIhgMaxDistanceKm, name: criteria.name ?? null, brand: criteria.brand ?? null};
    const diagnostic: {step?: string; suggestions?: string[]} = {};
    const raw = await searchIhgPrices(op, request, {...options, diagnostic});
    if (!['complete', 'partial'].includes(raw.status)) {
        const destinationFailure = raw.status === 'query-unverified' && destinationPhases.includes(raw.phase);
        const code = raw.status === 'query-unverified' ? (destinationFailure ? 'DESTINATION_AMBIGUOUS' : 'SITE_CHANGED') : statusCodes[raw.status as keyof typeof statusCodes] ?? 'SITE_CHANGED';
        const step = 'ihg-' + raw.phase + (raw.accountStage ? '-' + raw.accountStage : '') + (diagnostic.step ?? '');
        const error=new (raw.status === 'signed-out' && raw.phase !== 'initial-account' ? IhgRetrievalError : HotelError)(code, step);
        if(destinationFailure&&diagnostic.suggestions?.length)error.message+=' Offered choices: '+diagnostic.suggestions.join(' | ')+'.';
        throw error;
    }
    const evidence = projectIhgPriceResult(query, raw, criteria);
    validatePriceEvidence(evidence, query);
    validateIhgEvidence(evidence, query);
    return {...evidence, version: 9, accountContext: 'session-verified', accountProvenance: {method: 'in-operation-session-proof', source: 'ihg', profile: query.profile, capturedAt: evidence.capturedAt}};
}
