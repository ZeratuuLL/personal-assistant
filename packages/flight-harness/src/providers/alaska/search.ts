/** One Alaska search on the browser-primitives build (requirement 0). The flow, its
 * budgets and its outcomes follow extension-runtime/alaska-search-flow.ts, which keeps
 * serving legacy installations: open the search page in an inactive tab, prove the
 * account, fill the form as a person would, and return the responses the page itself
 * received. Here every page step is local (search-page.ts), the page's responses are
 * observed through policy rules, and the results are reduced locally before parsing. */
import type {PageGrant as PrimitiveGrant} from '../../account/sign-in.js';
import type {NetworkRecord} from '../../../../browser-extension/src/primitives/wire.js';
import {alaskaAbsentFlightStep, alaskaContinueControl, alaskaFareSelectBudgetMs, alaskaNextOptionChange, alaskaNextPassengerAdjustment,
    alaskaOptionTargets, alaskaPassengerBudgetMs, alaskaPassengerTargets} from '../../page-policy/alaska-search.js';
import type {AlaskaSearchStage, AlaskaSearchFailureDiagnostic} from '../../extension-runtime/alaska-search-diagnostic.js';
import {flightTrace} from '../../flight-trace.js';
import {profiles} from '../../profile.js';
import {settleSavedLogin} from '../../account/saved-login.js';
import {AlaskaTab, primitiveFailure} from './page.js';
import {AlaskaSearchPage} from './search-page.js';
import {alaskaAccountCheck, alaskaAccountState, alaskaTraceUnrecognized, alaskaVisitorSample} from './account-page.js';
import {sampleOrUnknown, visitorOutcome} from '../visitor-sample.js';
import {alaskaResultsText, alaskaReturnsText} from './results-data.js';
import type {AlaskaAirportGuard, AlaskaDateCategory, AlaskaDateObservation, AlaskaFare, AlaskaSearchFailure, AlaskaSearchRequest, AlaskaSearchResult,
    AlaskaStepOutcome} from './protocol.js';

export const alaskaSearchUrl = 'https://www.alaskaair.com/search/';
/** The search page's first load, under the 20 s page policy (live: 1.2 to 2.2 s when it loads;
 * r5c never loaded within the former 10 s). */
export const alaskaFirstLoadMs = 20000;
const origin = 'https://www.alaskaair.com';
class SearchFailure extends Error { constructor(readonly reason: AlaskaSearchFailure) { super(reason); } }
const display = (iso: string) => `${iso.slice(5, 7)}/${iso.slice(8, 10)}/${iso.slice(0, 4)}`;
const pause = (ms: number, signal: AbortSignal) => new Promise<void>((resolve, reject) => {
    if (signal.aborted) { reject(new SearchFailure('cancelled')); return; }
    const timer = setTimeout(() => { signal.removeEventListener('abort', stop); resolve(); }, ms);
    const stop = () => { clearTimeout(timer); reject(new SearchFailure('cancelled')); };
    signal.addEventListener('abort', stop, {once: true});
});

/** Reads one recorded response body whole, chunk by chunk, up to `bodyChars`. In G0
 * `complete` means the response was captured whole (the same on every chunk), not that
 * a chunk reaches the end; a partial or truncated capture is refused. */
async function body(grant: PrimitiveGrant, observer: string, record: NetworkRecord): Promise<string> {
    if (!record.complete || record.truncated || record.chunk === null) return '';
    let text = record.chunk;
    while (text.length < record.bodyChars) {
        const {records} = await grant.call('network.read', {observer, record: record.record, offset: text.length, maxChars: 500_000});
        const next = records.find(r => r.record === record.record);
        if (!next || next.chunk === null || next.truncated || !next.chunk.length) return '';
        text += next.chunk;
    }
    return text;
}

export async function performAlaskaPrimitiveSearch(request: AlaskaSearchRequest, grant: PrimitiveGrant, signal: AbortSignal, timeout = 120000,
    onFailure?: (failure: AlaskaSearchFailureDiagnostic) => void): Promise<AlaskaSearchResult> {
    let stage: AlaskaSearchStage = 'request-validation';
    let airportGuard: AlaskaAirportGuard | undefined, dateCategory: AlaskaDateCategory | undefined, dateStage: AlaskaSearchStage = 'dates';
    let airportField: 'origin' | 'destination' | undefined;
    const controller = new AbortController(), cancel = () => controller.abort();
    signal.addEventListener('abort', cancel, {once: true}); if (signal.aborted) cancel();
    let timedOut = false; const timer = setTimeout(() => { timedOut = true; controller.abort(); }, timeout);
    let tab: AlaskaTab | undefined;
    const observers: string[] = [];
    let siteShowsSignedIn = false;
    const execute = async (): Promise<AlaskaSearchResult> => {
        stage = 'tab-open';
        tab = await AlaskaTab.open(grant, alaskaSearchUrl);
        const owned = tab, page = new AlaskaSearchPage(owned);
        const ready = (ms = 10000) => owned.ready(ms, controller.signal, pause);
        await ready(alaskaFirstLoadMs);
        stage = 'account-check';
        // Signed out (expected null, route-search.ts): one sample of the page, never a loop or a wait
        // (visitor-sample.ts); a block or challenge stops here, anything else goes on as a visitor.
        if (request.expected === null) {
            const visitor = visitorOutcome('alaska', await sampleOrUnknown(() => alaskaVisitorSample(owned)));
            if (visitor.refusal) return {status: 'account-required', account: visitor.refusal};
            siteShowsSignedIn = visitor.siteShowsSignedIn;
        }
        const account = request.expected === null ? 'match' : await alaskaAccountCheck(owned, request.expected, request.secondaryExpected, ms => pause(ms, controller.signal));
        if (account !== 'match') {
            const reading = await alaskaAccountState(owned).catch(() => undefined);
            const lastPageState = reading?.state ?? 'unobserved';
            // Unconfirmed is signed out only on a sign-in form; a login-entry page alone is not
            // evidence (signed out needs a null user on every read of the check window).
            const status = account === 'unavailable' ? (['identifier', 'password', 'credentials'].includes(lastPageState) ? 'signed-out' : 'contract-unobserved') : account;
            if (reading?.state === 'unknown') await alaskaTraceUnrecognized(owned, reading).catch(() => {});
            return {status: 'account-required', account: {status, stage: 'identity', lastPageState}};
        }
        // As every other check that proves the account (extension-runtime/account-flow.ts).
        if (request.expected !== null) settleSavedLogin(profiles.directory('alaska', request.profile));
        const {query} = request;
        type Outcome = AlaskaStepOutcome | AlaskaDateObservation | {state: 'done' | 'pending'} | {state: 'unrecognized'; guard?: AlaskaAirportGuard};
        const outcome = (result: Outcome): AlaskaStepOutcome => typeof result === 'string' ? result : result.state;
        const until = async (step: AlaskaSearchStage, act: () => Promise<Outcome>, limit = 10000, accept: readonly AlaskaStepOutcome[] = ['done']): Promise<AlaskaStepOutcome> => {
            const end = Date.now() + limit;
            for (;;) {
                stage = step; await ready(); stage = step;
                const result = await act();
                if (typeof result === 'object' && 'diagnostic' in result) { stage = dateStage = `dates-${result.diagnostic}`; if (result.state === 'unrecognized' && query.returnDate === null) dateCategory = result.category; }
                if (typeof result === 'object' && 'guard' in result) airportGuard = result.guard;
                const value = outcome(result);
                if (accept.includes(value)) return value;
                if (value !== 'pending') {
                    if (value === 'unrecognized' && airportField) {
                        if (step === 'airport') stage = `airport-${airportField}-control-refused`;
                        else if (step === 'pick-airport') stage = `pick-airport-${airportField}-ambiguous`;
                    }
                    throw new SearchFailure(value === 'unavailable' ? 'selection-unavailable' : 'page-unrecognized');
                }
                if (Date.now() >= end) {
                    if (step === 'pick-airport' && airportField) stage = `pick-airport-${airportField}-no-match`;
                    // An entry still waiting to settle at the date deadline never validated: the form is not submitted.
                    else if (step === 'dates') { stage = dateStage === 'dates-settle' ? 'dates-entry-unsettled' : dateStage; await page.endDateWait('timeout'); }
                    throw new SearchFailure('page-unrecognized');
                }
                await pause(250, controller.signal);
            }
        };
        const settle = async <F extends object, C>(step: AlaskaSearchStage, observe: () => Promise<F | 'unrecognized'>, next: (facts: F) => C | null, act: (change: C) => Promise<AlaskaStepOutcome>, limit: number) => {
            const end = Date.now() + limit;
            for (;;) {
                stage = step; await ready();
                const facts = await observe(); if (facts === 'unrecognized') throw new SearchFailure('page-unrecognized');
                const change = next(facts); if (!change) return;
                if (Date.now() >= end) throw new SearchFailure('page-unrecognized');
                const acted = await act(change);
                if (acted !== 'done' && acted !== 'stale') throw new SearchFailure('page-unrecognized');
                await pause(250, controller.signal);
            }
        };
        await until('trip', () => page.trip(query.returnDate !== null));
        for (const [field, code] of [['From', query.origin], ['To', query.destination]] as const) {
            airportField = field === 'From' ? 'origin' : 'destination';
            await until('airport', () => page.airport(field, code));
            await until('pick-airport', () => page.pickAirport(code));
        }
        airportField = undefined;
        const dates = [display(query.depart), ...query.returnDate ? [display(query.returnDate)] : []];
        await until('dates', () => page.dates(dates));
        await until('open-passengers', () => page.passengers(true));
        const passengers = alaskaPassengerTargets(query);
        await settle('passenger-counts', () => page.passengerCounts(), counts => alaskaNextPassengerAdjustment(counts, passengers),
            change => page.adjustPassenger(change.passenger, change.direction, change.from), alaskaPassengerBudgetMs);
        await until('close-passengers', () => page.passengers(false));
        const options = alaskaOptionTargets(query);
        await settle('option-state', () => page.optionState(), state => alaskaNextOptionChange(state, options), change => page.setOption(change.option, change.checked), 10000);
        // The results observer is attached before the form is submitted.
        const observe = async (rule: 'results-data' | 'return-results') => {
            const {observer} = await grant.call('network.observe', {document: owned.document!, rule, ms: 90000}, {stage: 'read', step: rule});
            observers.push(observer); return {observer, document: owned.document};
        };
        let results = await observe('results-data');
        await until('submit', () => page.submit());
        const fail = (status: number) => {
            if (status === 429) throw new SearchFailure('rate-limited');
            if (status === 403) throw new SearchFailure('forbidden');
            // The site's answer that these prices need a sign-in (alaska-search.ts reads it for the mode).
            if (status === 401) throw new SearchFailure('prices-signed-out');
            if (status === 0) throw new SearchFailure('network-error');
            throw new SearchFailure('page-unrecognized');
        };
        const capture = async (): Promise<string> => {
            const end = Date.now() + 60000; let fallbackAt = Date.now() + 5000, waitingStage: AlaskaSearchStage | undefined;
            const within = () => { if (Date.now() >= end) { stage = waitingStage ?? 'results-observer'; throw new SearchFailure('timed-out'); } };
            for (;;) {
                within(); stage = 'results-observer';
                // A full navigation replaces the document; its own observer is attached again.
                await ready(Math.max(1, Math.min(10000, end - Date.now())));
                if (owned.document !== results.document) results = await observe('results-data');
                const {records} = await grant.call('network.read', {observer: results.observer, maxChars: 1});
                const found = records.at(-1);
                if (found?.complete) {
                    if (found.status !== 200) fail(found.status);
                    const text = await body(grant, results.observer, found);
                    if (!text) throw new SearchFailure('page-unrecognized');
                    return text;
                }
                if (Date.now() >= fallbackAt) {
                    stage = 'results-fallback';
                    const href = (await grant.call('tab.state', {tab: owned.tab})).href;
                    const at = href ? new URL(href) : undefined;
                    if (at?.origin === origin && at.pathname === '/search/results') {
                        // One same-origin read of the results data the page already loaded; never retried.
                        fallbackAt = Infinity; waitingStage = undefined;
                        let record: NetworkRecord & {observer?: string};
                        try {
                            record = await grant.call('request.send', {document: owned.document!, rule: 'results-data-read', url: origin + '/search/results/__data.json' + at.search, method: 'GET'},
                                {stage: 'read', step: 'results-fallback'});
                        } catch (error) { if (primitiveFailure(error)?.code === 'network-error') throw new SearchFailure('network-error'); throw error; }
                        if (record.observer) observers.push(record.observer);
                        if (record.status !== 200) fail(record.status);
                        const text = record.observer ? await body(grant, record.observer, record) : '';
                        if (!text) throw new SearchFailure('page-unrecognized');
                        return text;
                    }
                    waitingStage = at?.origin === origin && at.pathname === '/search/' ? 'results-form' : 'results-route-other';
                    stage = waitingStage;
                }
                within(); await pause(500, controller.signal);
            }
        };
        const resultsText = alaskaResultsText(await capture());
        if (!resultsText) { stage = 'results-observer'; throw new SearchFailure('page-unrecognized'); }
        let returnsText: string | null = null;
        if (query.outboundFlight) {
            const fare = query.outboundFare as AlaskaFare;
            const returns = await observe('return-results');
            for (let expansions = 0; ; expansions++) {
                if (await until('select-fare', () => page.selectFare(query.outboundFlight!, fare), alaskaFareSelectBudgetMs, ['done', 'absent']) === 'done') break;
                const next = alaskaAbsentFlightStep(expansions);
                if (next.action === 'fail') throw new SearchFailure(next.reason);
                stage = 'show-more-results';
                const shown = await page.showMore();
                if (shown !== 'done') throw new SearchFailure(shown === 'unavailable' ? 'selection-unavailable' : 'page-unrecognized');
                await pause(500, controller.signal);
            }
            // Continue only with the requested product, at most once; never select a return.
            const end = Date.now() + 60000; let continued = false, seen: string | undefined;
            for (;;) {
                stage = 'returns-observer';
                const {records} = await grant.call('network.read', {observer: returns.observer, maxChars: 1});
                const last = records.at(-1);
                // Value-free, on a change only: how many return records the observer holds and the last one's state.
                const facts = {records: records.length, complete: last?.complete ? 1 : 0, truncated: last?.truncated ? 1 : 0};
                const cause = !last ? 'none' : last.status === 0 ? 'status-0' : `status-${Math.floor(last.status / 100)}xx`;
                if (cause + JSON.stringify(facts) !== seen) { seen = cause + JSON.stringify(facts); flightTrace('search', 'alaska-returns-record', 'point', {source: 'alaska', cause, counts: facts}); }
                if (last?.complete) {
                    if (last.status !== 200) fail(last.status === 0 ? -1 : last.status);
                    const text = alaskaReturnsText(await body(grant, returns.observer, last));
                    if (!text) throw new SearchFailure('page-unrecognized');
                    returnsText = text; break;
                }
                if (Date.now() >= end) throw new SearchFailure('timed-out');
                if (!continued) {
                    const pressed = await page.continueFare(alaskaContinueControl(fare));
                    if (pressed === 'unrecognized') throw new SearchFailure('page-unrecognized');
                    continued = pressed === 'done';
                }
                await pause(500, controller.signal);
            }
        }
        return {status: 'captured', data: {results: resultsText, returns: returnsText}, ...(siteShowsSignedIn ? {siteShowsSignedIn: true as const} : {})};
    };
    let result: AlaskaSearchResult;
    try { result = await execute(); }
    catch (error) {
        const failure = primitiveFailure(error);
        // A page that never became ready is a timeout at its step, not an unrecognized page.
        const notReady = (error as {code?: unknown} | null)?.code === 'ready-timeout';
        const reason: AlaskaSearchFailure = timedOut || notReady ? 'timed-out' : error instanceof SearchFailure ? error.reason
            : controller.signal.aborted ? 'cancelled'
            : failure?.connectionLost || failure?.code === 'tab-gone' || failure?.code === 'grant-unknown' ? 'browser-required'
            : failure?.code === 'cancelled' ? 'cancelled' : failure?.code === 'network-error' ? 'network-error' : failure?.code === 'timeout' ? 'timed-out' : 'page-unrecognized';
        if (failure) flightTrace('search', 'alaska-primitive-failure', 'point', {outcome: 'failed', cause: failure.code});
        result = {status: 'search-error', reason};
    } finally {
        clearTimeout(timer); signal.removeEventListener('abort', cancel);
        for (const observer of observers) try { await grant.call('network.stop', {observer}); } catch { /* evicted with the document */ }
        if (tab) try { await grant.call('tab.close', {tab: tab.tab}, {stage: 'cleanup', step: 'tab-close'}); } catch { /* the grant's cleanup closes it */ }
    }
    if (result.status === 'search-error') {
        const failure: AlaskaSearchFailureDiagnostic = {stage, reason: result.reason, ...airportGuard ? {guard: airportGuard} : {}, ...dateCategory ? {dateCategory} : {}};
        try { onFailure?.(failure); } catch { /* diagnostics never change the result */ }
    }
    return result;
}
