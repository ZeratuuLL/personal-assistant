/** Delta search on the primitive build: the same flow as the legacy `performDeltaDomSearch`
 * (account check, form, outbound and optional return capture, account recheck), with every
 * page rule local and the page driven through a primitive grant. The account check and the
 * final identity comparison are injected by the shared account flow (M-account); this file
 * never signs in. Selected only for installations with the primitive capability; the legacy
 * path is unchanged. */
import {matchesCaptureLeg, matchesCaptureTier, type CaptureScope} from '../../capture-scope.js';
import type {AccountCheck} from '../../../../flight-transport/src/account-protocol.js';
import {deltaFormActOutcome, deltaFormBudgetMs, deltaFormPauseMs, deltaFormSubmit, nextDeltaFormStep} from '../../page-policy/delta-form.js';
import {deltaCurrencyIdentities} from './currency-proof.js';
import {deltaResponseSegments} from './response-segments.js';
import {deltaCaptureMatches, deltaSearchUrl, validDeltaCapture, type DeltaSearchQuery} from './search-protocol.js';
import {deltaCabinProducts, deltaDomCabins, deltaDomNativeCatalog, deltaDomProducts, deltaExecutionCauses, deltaFamilyTiers, deltaProductTiers, validDeltaDomSearchRequest,
    type DeltaCabinFamily, type DeltaCellNotRead, type DeltaCurrencyDiagnostic, type DeltaDomFare, type DeltaDomCabin, type DeltaDomOption, type DeltaDomPageAction, type DeltaDomPageInput, type DeltaDomPageResult, type DeltaDomProduct, type DeltaDomRow,
    type DeltaDomSearchFailure, type DeltaDomSearchRequest, type DeltaDomSearchResult, type DeltaExecutionFailure, type DeltaFarePanelDiagnostic, type deltaExecutionStages,
    type DeltaEmptyCells, type DeltaLayoutDiagnostic, type DeltaListDiagnostic, type DeltaQueryDiagnostic} from './dom-protocol.js';
import {DomLimitError, primitiveFailure, type DeltaDom, type PrimitiveGrantLike} from './dom.js';
import {cellOutcome, nothingRead, PanelClock, panelPassedOver, refusedSelection} from './fare-panels.js';
import {deltaFormStep, deltaSearchFormDiagnostic, DeltaFormMarks, type DeltaFormActResult, type DeltaFormState} from './form.js';
import {deltaHomeUrl} from './account.js';
import {deltaHandsOver, deltaObserverFor, deltaOffersContext, type DeltaObservation, type DeltaOffersObserver} from './observer.js';
import {deltaResultsPage, deltaRowsMatchProof} from './results-page.js';
import {flightTrace} from '../../flight-trace.js';
import {DeltaTab, DeltaTabError, pause} from './session.js';
import type {VisitorOutcome} from '../visitor-sample.js';
import {frontTurns, type FrontTurn} from '../../../../domain_api/front-turn.js';

class SearchFailure extends Error { constructor(readonly reason: DeltaDomSearchFailure, readonly currency?: DeltaCurrencyDiagnostic, readonly list?: DeltaListDiagnostic, readonly query?: DeltaQueryDiagnostic, readonly layout?: DeltaLayoutDiagnostic) { super(reason); } }
type Refusal = Exclude<AccountCheck, {status: 'authenticated'}>;
/** The shared account flow's checks, run on this search's own tab. */
export interface DeltaAccountChecks {
    /** Before searching: the session is the expected account, recovering it if the flow does. */
    before(tab: DeltaTab, signal: AbortSignal): Promise<AccountCheck>;
    /** After capture, on the home page: still the expected account. */
    after(tab: DeltaTab, signal: AbortSignal): Promise<AccountCheck>;
    /** Signed out (route-search.ts): the one page sample, in place of both checks. */
    visitor?(tab: DeltaTab): Promise<VisitorOutcome>;
}
const cabinAsked = (scope: CaptureScope | undefined, cabin: DeltaDomCabin, phase: 'outbound' | 'return', mixed?: DeltaCabinFamily[]): boolean => {
    const native = deltaDomNativeCatalog[cabin];
    return native.product === null ? deltaFamilyTiers(native.family, mixed).every(tier => matchesCaptureTier(scope, tier)) :
        deltaCabinProducts(cabin, phase).some(product => deltaProductTiers(product, mixed).every(tier => matchesCaptureTier(scope, tier)));
};
/** The columns of a one-way search outside the cabins it asked for: not read (a mixed cell only adds tiers,
 * so it stays outside too), as an empty cell there says nothing about the fares the search is for. */
export const deltaOutsideCabins = (scope?: CaptureScope): DeltaDomCabin[] => deltaDomCabins.filter(cabin => !cabinAsked(scope, cabin, 'outbound'));
/** The chosen outbound fare in what was read of its flight. */
export function chosenFare(option: Pick<DeltaDomOption, 'fares' | 'faresNotRead'>, product: DeltaDomProduct): 'offered' | 'not-read' | 'not-offered' {
    const fare = option.fares.find(f => f.product === product);
    return fare?.available ? 'offered' : !fare && option.faresNotRead?.some(cell => cell.products.includes(product)) ? 'not-read' : 'not-offered';
}
/** Empty fare cells: how long the hidden tab may take to fill them before the tab is shown, and the time
 * kept for reading it shown. */
const emptyCellsHiddenMs = 3000, emptyCellsShownMs = 8000;
/** Waiting polls back off from the incumbent's 150 ms to at most 1 s while the page shows the
 * same state, and return to 150 ms when it changes. Budgets are unchanged. */
export const deltaPollDelays = [150, 300, 600, 1000] as const;
const pollDelay = (unchanged: number) => deltaPollDelays[Math.min(unchanged, deltaPollDelays.length - 1)]!;
// Delta paints the result header before mounting its currency tabs. Missing controls can
// settle during initial navigation; a present non-USD or ambiguous selection is never a
// loading state. This does not resubmit the search.
const pendingResults = (reason: DeltaDomSearchFailure) => ['query-mismatch', 'page-unrecognized', 'fare-currency-widget-absent', 'fare-currency-widget-hidden', 'fare-currency-tabs-absent', 'fare-currency-selection-absent'].includes(reason);
/** A results wait, in either phase (outbound or return), that ended with the page never showing its
 * results (the page it left, an unrecognised one, or a results page without one row):
 * `results-not-loaded`, traced with the last pending reason. Other failures stay. */
const resultsUnloaded = (last: SearchFailure): SearchFailure => {
    if (last.reason !== 'query-mismatch' && last.reason !== 'page-unrecognized' && last.currency?.flightRows !== 0) return last;
    flightTrace('search', 'delta-results-unloaded', 'point', {source: 'delta', cause: last.reason});
    return new SearchFailure('results-not-loaded');
};

/** Delta's booking form, one observation and at most one guarded act per pass. */
export async function submitDeltaForm(ready: () => Promise<DeltaDom>, marks: DeltaFormMarks, query: DeltaSearchQuery, signal: AbortSignal, now = Date.now): Promise<void> {
    const end = now() + deltaFormBudgetMs;
    let outcome: 'submitted' | 'provider-error' | 'expired' = 'expired';
    while (now() < end) {
        const dom = await ready();
        const state = await deltaFormStep(dom, marks, {step: 'state'}, query);
        if (typeof state === 'string') throw new SearchFailure('invalid-response');
        const decision = nextDeltaFormStep(state as DeltaFormState);
        if (decision.kind === 'provider-error') { outcome = 'provider-error'; break; }
        if (decision.kind === 'act') {
            const result = await deltaFormStep(dom, marks, decision.command, query);
            if (typeof result !== 'string') throw new SearchFailure('invalid-response');
            const next = deltaFormActOutcome(result as DeltaFormActResult);
            if (next !== 'continue') { outcome = next; break; }
        }
        await pause(deltaFormPauseMs, signal);
    }
    if (outcome === 'submitted') return;
    if (outcome === 'provider-error') throw new SearchFailure('provider-error');
    const dom = await ready();
    const diagnostic = await deltaSearchFormDiagnostic(dom, marks, query);
    if (diagnostic !== 'form-ready') throw new SearchFailure(diagnostic);
    // Preparation may have committed the final airport just as the loop expired. This is the
    // first submission, revalidated in the same current document; never replayed.
    const final = await deltaFormStep(dom, marks, deltaFormSubmit(), query);
    if (final !== 'submitted') throw new SearchFailure(final === 'provider-error' ? 'provider-error' : 'form-submit');
}

export async function performDeltaPrimitiveSearch(request: DeltaDomSearchRequest, grant: PrimitiveGrantLike, account: DeltaAccountChecks, signal: AbortSignal, timeout = 120000): Promise<DeltaDomSearchResult> {
    if (!validDeltaDomSearchRequest(request)) return {status: 'search-error', reason: 'query-mismatch'};
    const scope = request.captureFilters;
    const allowedCabin = (cabin: DeltaDomCabin, phase: 'outbound' | 'return', row: DeltaDomRow) => cabinAsked(scope, cabin, phase, row.mixedCabins?.[cabin]);
    const outsideCabins = request.query.returnDate === null ? deltaOutsideCabins(scope) : [];
    const controller = new AbortController(), cancel = () => controller.abort(); signal.addEventListener('abort', cancel, {once: true}); if (signal.aborted) cancel();
    let timedOut = false; const timer = setTimeout(() => { timedOut = true; controller.abort(); }, timeout);
    let farePanel: DeltaFarePanelDiagnostic | undefined, panelKey: string | undefined; const panelRows = new Map<string, {rowIndex: number; rowCount: number}>();
    let tab: DeltaTab | undefined; let executionStage: typeof deltaExecutionStages[number] = 'account-before';
    const formQuery: DeltaSearchQuery = {origin: request.query.origin, destination: request.query.destination, depart: request.query.depart, returnDate: request.query.returnDate, adults: 1};
    // The offers observer belongs to one document and phase, as the page-world observer did.
    let observer: {document: string; phase: 0 | 1; watch: DeltaOffersObserver} | undefined, observerPhase: 0 | 1 = 0;
    const observe = async (dom: DeltaDom) => {
        if (observer?.document === dom.document && observer.phase === observerPhase) return;
        // Same document, next phase: keep the observer (and its pre-install coverage) and restart
        // its store, as the legacy remove-and-install did for the page-world observer.
        if (observer?.document === dom.document) { await observer.watch.reset(deltaOffersContext(formQuery, observerPhase)); observer.phase = observerPhase; return; }
        // A new handle. Within a phase that began in the previous one (live r34: G0 retires handles on
        // Delta's same-document URL change to the return results), the previous observer hands its
        // count over to the new one (observer.ts `deltaObserverFor`).
        const previous = observer;
        const watch = await deltaObserverFor(grant, dom.document, deltaOffersContext(formQuery, observerPhase), tab!.tab, previous && {samePhase: previous.phase === observerPhase, watch: previous.watch});
        observer = {document: dom.document, phase: observerPhase, watch};
    };
    const ready = async (until?: number) => { const dom = await tab!.ready(until); await observe(dom); return dom; };
    const observed = async (): Promise<DeltaObservation> => observer ? observer.watch.read() : {state: 'watching'};
    const refusal = (check: Refusal): DeltaDomSearchResult => ({status: 'account-required', account: {status: check.status, stage: check.stage, lastPageState: check.lastPageState} as Refusal});
    try {
        tab = await DeltaTab.open(grant, deltaHomeUrl, controller.signal); const owned = tab;
        // Signed out: one sample of the home page instead of both checks, never a loop or a wait
        // (visitor-sample.ts); a block or challenge stops here, anything else goes on as a visitor.
        const visitor = account.visitor ? await account.visitor(owned) : undefined;
        if (visitor?.refusal) return refusal(visitor.refusal);
        const check = visitor ? {status: 'authenticated' as const} : await account.before(owned, controller.signal);
        if (check.status !== 'authenticated') return refusal(check);
        executionStage = 'open-search'; await owned.navigate(deltaSearchUrl(formQuery)); executionStage = 'form';
        await submitDeltaForm(ready, new DeltaFormMarks(), formQuery, controller.signal);
        let lastCall = '';
        const summaryGuards = new Map<'outbound' | 'return', Pick<DeltaDomPageInput, 'expectedSummaryKeys' | 'cabinSummaryKeys'>>();
        const once = async (action: DeltaDomPageAction, input: DeltaDomPageInput, at: {page: boolean}, until?: number): Promise<DeltaDomPageResult> => {
            executionStage = action;
            input = {...input, ...summaryGuards.get(input.phase), ...(outsideCabins.length ? {outsideCabins} : {})};
            // Row reads and drawer actions target the row's recorded index (key checked every poll).
            const recorded = input.key !== undefined && ['open-details', 'read-details', 'close-details', 'open-fares', 'read-fares'].includes(action) ? panelRows.get(input.phase + ':' + input.key) : undefined;
            if (recorded) input = {...input, rowIndex: recorded.rowIndex};
            if (action === 'open-fares') { const row = panelRows.get(input.phase + ':' + input.key); panelKey = input.phase + ':' + input.key + ':' + input.cabin; farePanel = row && input.cabin ? {phase: input.phase, ...row, cabin: input.cabin, open: null, last: null, pollAttempts: 0, elapsedMs: 0} : undefined; }
            const dom = await ready(until);
            const seen = await observed();
            const currencyKeys = seen.state === 'captured' ? deltaCurrencyIdentities(seen.data, formQuery, input.phase) : undefined;
            // The page is the currency proof (results-page.ts); a response is never required, but one
            // for this query and phase that quotes another currency refuses.
            const responseNotUsd = seen.state === 'captured' && validDeltaCapture(seen.data) && deltaCaptureMatches(seen.data, formQuery, input.phase === 'outbound' ? 0 : 1) && seen.data.currencyCodes.some(code => code !== 'USD');
            // A retry carries its poll's deadline: a stop or rebind that crossed it never dispatches.
            if (until !== undefined && Date.now() >= until) throw new SearchFailure('timed-out');
            at.page = true;
            // ...and the page's own reads may cross it too, so the dispatch itself checks it last.
            const page: DeltaDom = until === undefined ? dom : {document: dom.document, page: () => dom.page(), query: (selector, root, facts) => dom.query(selector, root, facts),
                queryMany: (selectors, root) => dom.queryMany(selectors, root), queryAcross: queries => dom.queryAcross(queries), scan: (selector, maxText) => dom.scan(selector, maxText),
                act: async (el, act) => { if (Date.now() >= until) throw new SearchFailure('timed-out'); return dom.act(el, act); }};
            const result = await deltaResultsPage(page, action, {...input, ...(responseNotUsd ? {responseNotUsd: true as const} : {})});
            // Value-free page-call timeline, one point per change: the action, its outcome, the
            // offers observation and how much response currency proof the call carried.
            const callKey = [action, result.state, 'reason' in result ? result.reason ?? '' : '', seen.state, currencyKeys?.length ?? -1].join(':');
            if (callKey !== lastCall) {
                lastCall = callKey;
                flightTrace('search', 'delta-results-call', 'point', {source: 'delta', cause: `${action}.${result.state}${'reason' in result && result.reason ? '.' + result.reason : ''}.${seen.state}`,
                    ...(currencyKeys ? {counts: {'proof-keys': currencyKeys.length}} : {})});
            }
            // The page's rows matched this read's response proof: the observer may settle its
            // pre-install coverage for this document and phase (it checks that read's coverage).
            if (result.state === 'rows' && seen.state === 'captured' && currencyKeys && deltaRowsMatchProof(result.rows, currencyKeys, input.phase === 'outbound' ? formQuery.depart : formQuery.returnDate!)) observer?.watch.settle();
            if (action === 'open-fares' && farePanel && result.state === 'acted' && result.fareOpen) farePanel.open = result.fareOpen;
            if (action === 'read-fares' && farePanel && result.state === 'waiting' && result.farePanel) farePanel.last = result.farePanel;
            return result;
        };
        // Rows shown before "See More Results" (0: not used), then what the empty cells hold (labels, tags, classes).
        let firstRows = 0;
        const noteEmptyCells = (e: DeltaEmptyCells) => {
            flightTrace('search', 'delta-fare-cell-empty', 'point', {source: 'delta', cause: `${e.code.toLowerCase()}.text-${e.text}`,
                counts: {row: e.row, rows: e.rows, 'first-rows': firstRows, asked: e.asked, empty: e.empty, cells: e.cells, headers: e.headers, 'hidden-fields': e.hiddenFields}});
            e.children.forEach((cause, at) => flightTrace('search', 'delta-fare-cell-child', 'point', {source: 'delta', cause, counts: {at}}));
        };
        // Observed live (r3f): Delta's results navigation committed between a document bind and
        // the observer's read, which G0 refused as document-changed. In a polling read before its
        // deadline that one refusal is retried once, only where nothing was dispatched: while
        // binding or observing, or inside a read-only page action. The old observer, its capture
        // and settlement are discarded; the retry binds the new document and reinstalls the
        // observer. Only an observer that would hand over (`deltaHandsOver`) is kept for `observe`
        // to hand over on the new handle: the same URL change (r34) may land between a bind and
        // that read. The retry keeps the poll's original deadline for
        // its rebind and fails rather than dispatch once that deadline has passed. Every other
        // failure, a second document-changed, and act() stay fatal.
        const readOnly: readonly DeltaDomPageAction[] = ['state', 'read-details', 'read-fares'];
        let documentChanges = 0;
        const call = async (action: DeltaDomPageAction, input: DeltaDomPageInput, pollingUntil?: number): Promise<DeltaDomPageResult> => {
            const at = {page: false};
            try {
                return await once(action, input, at);
            } catch (error) {
                if (pollingUntil === undefined || Date.now() >= pollingUntil || primitiveFailure(error)?.code !== 'document-changed' || at.page && !readOnly.includes(action)) throw error;
                documentChanges++;
                flightTrace('search', 'delta-document-changed', 'point', {source: 'delta', cause: `${action}.${at.page ? 'page' : 'bind'}`, counts: {changes: documentChanges}});
                const old = observer;
                if (!deltaHandsOver(old && {samePhase: old.phase === observerPhase, watch: old.watch})) { observer = undefined; await old?.watch.stop(); }
                return await once(action, input, {page: false}, pollingUntil);
            }
        };
        const read = async (action: DeltaDomPageAction, input: DeltaDomPageInput, expected: 'rows' | 'details' | 'fares', loading = false): Promise<DeltaDomPageResult> => {
            const started = Date.now(); let end = started + (loading || expected === 'fares' ? 20000 : 5000), last = new SearchFailure('timed-out');
            // Fare cells without a known field or a "Not offered" label: the page's own time to fill them, then once with
            // the tab in front and the cell scrolled into view, all within the results page's 20 s.
            let emptySince = 0, emptyKey = '', turn: FrontTurn | undefined;
            const paginationCounts = new Set<number>(); let previousPageCount = 0, previousState = '', unchanged = 0;
            if (action === 'read-fares') {
                end = panels.start(started);
                const key = input.phase + ':' + input.key + ':' + input.cabin, row = panelRows.get(input.phase + ':' + input.key);
                const open = key === panelKey ? farePanel?.open ?? null : null; panelKey = key;
                farePanel = row && input.cabin ? {phase: input.phase, ...row, cabin: input.cabin, open, last: null, pollAttempts: 0, elapsedMs: 0} : undefined;
            }
            try {
                while (Date.now() < end) {
                    if (action === 'read-fares' && farePanel) farePanel.pollAttempts++;
                    const result = await call(action, input, end);
                    if ('emptyCells' in result && result.emptyCells) {
                        const key = JSON.stringify(result.emptyCells);
                        if (key !== emptyKey) { emptyKey = key; noteEmptyCells(result.emptyCells); }
                    }
                    if (result.state === expected) {
                        if (emptySince) flightTrace('search', 'delta-fare-cells-filled', 'point', {source: 'delta', cause: turn?.got ? 'shown' : 'waited', counts: {ms: Date.now() - emptySince}});
                        return result;
                    }
                    if (result.state === 'waiting' && result.reason === 'fare-cell-missing') {
                        if (!emptySince) { emptySince = Date.now(); end = started + 20000; }
                        else if (!turn && Date.now() - emptySince >= emptyCellsHiddenMs) {
                            turn = await frontTurns.take({source: 'delta', operation: 'search', stage: 'read'}, {waitMs: Math.max(0, end - Date.now() - emptyCellsShownMs), signal: controller.signal});
                            if (turn.got) await grant.call('tab.present', {tab: tab!.tab}, {step: 'delta.tab.present'});
                        }
                        const {reveal: _reveal, ...rest} = input; input = turn?.held() ? {...rest, reveal: true} : rest;
                    }
                    const state = result.state + ':' + ('reason' in result ? result.reason ?? '' : '');
                    unchanged = state === previousState ? unchanged + 1 : 0; previousState = state;
                    if (result.state === 'error') {
                        last = new SearchFailure(result.reason, result.currency, undefined, result.query, result.layout);
                        if (!loading || !pendingResults(result.reason)) throw last;
                    } else if (result.state !== 'waiting') throw new SearchFailure('invalid-response');
                    else if (result.reason) {
                        last = new SearchFailure(result.reason, undefined, result.list);
                        if (action === 'read-fares' && panelPassedOver(result.reason) && panels.settled(JSON.stringify([result.reason, result.farePanel]), Date.now())) break;
                        const list = result.list;
                        if (loading && action === 'state' && expected === 'rows' && result.reason === 'row-count-mismatch' && list && !list.truncated && list.visibleGrids > previousPageCount && list.visibleGrids < list.total &&
                            list.allGrids === list.visibleGrids && list.indexedGrids === list.visibleGrids && list.otherGrids === 0 && list.indices.length === list.visibleGrids && list.indices.every((n, i) => n === i) &&
                            list.controls.filter(c => c.label === 'see-more').length === 1 && list.controls.some(c => c.label === 'see-more' && c.enabled) && paginationCounts.size < 2 && !paginationCounts.has(list.visibleGrids)) {
                            paginationCounts.add(list.visibleGrids); previousPageCount = firstRows = list.visibleGrids; // Mark before acting; never replay a lost click.
                            const more = await call('show-more-results', {...input, expectedRows: list.visibleGrids});
                            if (more.state !== 'acted') throw new SearchFailure(more.state === 'error' ? more.reason : more.state === 'waiting' && more.reason ? more.reason : 'invalid-response', more.state === 'error' ? more.currency : undefined, more.state === 'waiting' ? more.list : undefined, more.state === 'error' ? more.query : undefined, more.state === 'error' ? more.layout : undefined);
                        }
                    }
                    await pause(pollDelay(unchanged), controller.signal);
                }
                throw loading ? resultsUnloaded(last) : last;
            } finally { await turn?.release(); if (action === 'read-fares' && farePanel) farePanel.elapsedMs = Math.max(0, Date.now() - started); }
        };
        const act = async (action: DeltaDomPageAction, input: DeltaDomPageInput) => {
            const result = await call(action, input);
            if (result.state !== 'acted') throw new SearchFailure(result.state === 'error' ? result.reason : 'invalid-response', result.state === 'error' ? result.currency : undefined, undefined, result.state === 'error' ? result.query : undefined, result.state === 'error' ? result.layout : undefined);
        };
        // One cell's fares. A panel that did not become readable costs its cell, not the search: the cards
        // that name this cabin's fares are taken, the cell is labelled, and `unreadCell` keeps why.
        const panels = new PanelClock(); let unreadCell: {reason: DeltaDomSearchFailure; panel?: DeltaFarePanelDiagnostic} | undefined;
        const readCell = async (input: DeltaDomPageInput & {cabin: DeltaDomCabin}): Promise<{fares: DeltaDomFare[]; notRead?: DeltaCellNotRead}> => {
            try {
                const result = await read('read-fares', input, 'fares');
                const cell = cellOutcome(result, input.cabin, input.phase);
                if ('failure' in cell) throw new SearchFailure(cell.failure);
                if (!cell.notRead) return cell;
                // A fare without a readable amount, in a cell that is otherwise read.
                unreadCell = {reason: 'results-not-loaded'};
                flightTrace('search', 'delta-fares-unread', 'point', {source: 'delta', cause: `amount.${input.cabin.toLowerCase()}`, counts: {read: cell.fares.length}});
                return cell;
            } catch (error) {
                if (!(error instanceof SearchFailure) || !panelPassedOver(error.reason)) throw error;
                panels.unread(Date.now()); unreadCell = {reason: error.reason, ...(farePanel ? {panel: farePanel} : {})};
                const look = await call('read-fares', {...input, partial: true}), cell = cellOutcome(look, input.cabin, input.phase), panel = unreadCell.panel;
                if ('failure' in cell) throw look.state === 'error' ? new SearchFailure(look.reason, look.currency, undefined, look.query, look.layout) : new SearchFailure(cell.failure);
                flightTrace('search', 'delta-fares-unread', 'point', {source: 'delta', cause: `${error.reason}.${input.cabin.toLowerCase()}`, counts: {read: cell.fares.length,
                    ...(panel ? {row: panel.rowIndex, rows: panel.rowCount, ms: panel.elapsedMs, ...(panel.last ? {cards: panel.last.cards, matching: panel.last.matchingCards, items: panel.last.listItems, skeletons: panel.last.skeletons} : {})} : {})}});
                return cell;
            }
        };
        const cellFailure = (): SearchFailure => { if (unreadCell?.panel) farePanel = unreadCell.panel; return new SearchFailure(unreadCell?.reason ?? 'results-not-loaded'); };
        let selectedOutbound: DeltaDomOption | null = null;
        const rows = async (phase: 'outbound' | 'return', loading = false, summaryOnly = false): Promise<DeltaDomRow[]> => {
            const r = await read('state', {query: request.query, phase, ...(summaryOnly ? {summaryOnly: true as const} : {}), ...(selectedOutbound ? {selected: selectedOutbound} : {})}, 'rows', loading);
            if (r.state !== 'rows') throw new SearchFailure('invalid-response'); return r.rows;
        };
        const capture = async (phase: 'outbound' | 'return'): Promise<DeltaDomOption[]> => {
            summaryGuards.delete(phase);
            const filterInput = {query: request.query, phase, ...(selectedOutbound ? {selected: selectedOutbound} : {})};
            // Open the source's filter panel to obtain its explicit unfiltered count.
            const end = Date.now() + 20000; let last = new SearchFailure('timed-out'), previousState = '', unchanged = 0;
            for (;;) {
                const r = await call('open-filter', filterInput, end); if (r.state === 'acted') break;
                if (r.state === 'error') { last = new SearchFailure(r.reason, r.currency, undefined, r.query, r.layout); if (!pendingResults(r.reason)) throw last; }
                const state = r.state + ':' + ('reason' in r ? r.reason ?? '' : '');
                unchanged = state === previousState ? unchanged + 1 : 0; previousState = state;
                // This phase's results never showed (live so-fl1: the outbound form stayed): its own failure, never a catch-all.
                if (Date.now() >= end) throw resultsUnloaded(last); await pause(pollDelay(unchanged), controller.signal);
            }
            const summaries = await rows(phase, true, true), options: DeltaDomOption[] = [];
            const control = phase === 'outbound' && !!request.query.outboundFlight;
            const relevant = (list: DeltaDomRow[]) => {
                const chosen = list.filter(row => control ? row.flightNumbers.join(',') === request.query.outboundFlight : matchesCaptureLeg(scope, phase, row));
                if (control && chosen.length !== 1) throw new SearchFailure('selection-unavailable'); return chosen;
            };
            summaryGuards.set(phase, {expectedSummaryKeys: summaries.map(row => row.key), cabinSummaryKeys: relevant(summaries).map(row => row.key)});
            const initial = await rows(phase), relevantKeys = new Set(relevant(initial).map(row => row.key));
            initial.forEach((row, rowIndex) => panelRows.set(phase + ':' + row.key, {rowIndex, rowCount: initial.length}));
            // Inventory every required cabin before any secondary reads.
            const requiredCabins = new Map<string, DeltaDomCabin[]>();
            const retainedRows = initial.filter(row => {
                if (!relevantKeys.has(row.key)) return false;
                const required = row.cabins.filter(cabin => control ? deltaCabinProducts(cabin, 'outbound').includes(request.query.outboundFare!) : allowedCabin(cabin, phase, row));
                if (required.some(cabin => deltaDomNativeCatalog[cabin].product === null)) throw new SearchFailure('unsupported-products');
                requiredCabins.set(row.key, required); return control || required.length > 0;
            });
            const seen = await observed();
            let responseRefusal: DeltaDomSearchFailure = 'details-response-unavailable'; const responseRefusals = new Map<string, DeltaDomSearchFailure>();
            const responseSegments = seen.state === 'captured' ? deltaResponseSegments(seen.data, formQuery, phase, retainedRows, (reason, rowKey) => { if (rowKey) responseRefusals.set(rowKey, reason); else responseRefusal = reason; }) : undefined;
            let detailsReadable = true, faresAsked = 0, faresRead = 0;
            for (const row of retainedRows) {
                const input = {query: request.query, phase, key: row.key, ...(selectedOutbound ? {selected: selectedOutbound} : {})};
                let segments = responseSegments?.get(row.key);
                if (!segments && detailsReadable) {
                    try {
                        await act('open-details', input); const details = await read('read-details', input, 'details');
                        if (details.state !== 'details') throw new SearchFailure('invalid-response');
                        segments = details.segments; await act('close-details', input);
                    } catch (error) {
                        // Seen live without the response: a dialog of another kind, with no flight segments. The
                        // row and its fares are still read; this flight and the rest say their details were not,
                        // and no dialog is opened over the one left there.
                        if (!(error instanceof SearchFailure)) throw error;
                        detailsReadable = false;
                        flightTrace('search', 'delta-details-unread', 'point', {source: 'delta', cause: `${error.reason}.${responseRefusals.get(row.key) ?? responseRefusal}`});
                    }
                }
                // A selected summary is control data only after its details confirm identity.
                if (segments && segments.map(s => s.flightNumber).join(',') !== row.flightNumbers.join(',')) throw new SearchFailure('row-flight-numbers');
                const fares: DeltaDomOption['fares'] = [], notRead: DeltaCellNotRead[] = [];
                for (const cabin of requiredCabins.get(row.key)!) {
                    if (phase === 'outbound') await act('open-fares', {...input, cabin});
                    const cell = await readCell({...input, cabin}); fares.push(...cell.fares); if (cell.notRead) notRead.push(cell.notRead); faresAsked++; faresRead += cell.fares.length;
                }
                const retained = control ? fares : fares.filter(f => deltaProductTiers(f.product, f.mixedCabins).every(tier => matchesCaptureTier(scope, tier)));
                if (retained.length || notRead.length) options.push({...row, ...(segments ? {segments} : {segments: [], detailsNotRead: true as const}), fares: retained, ...(notRead.length ? {faresNotRead: notRead} : {})});
            }
            // Rows without one readable fare are a page that did not load or was not understood, not an absence of flights.
            if (nothingRead(faresAsked, faresRead, unreadCell?.reason)) throw cellFailure();
            if (JSON.stringify(await rows(phase)) !== JSON.stringify(initial)) throw new SearchFailure('results-changed');
            return options;
        };
        const outbound = await capture('outbound'); let options = outbound;
        if (request.query.outboundFlight) {
            const candidates = outbound.filter(o => o.flightNumbers.join(',') === request.query.outboundFlight);
            if (candidates.length !== 1) throw new SearchFailure('selection-unavailable'); selectedOutbound = candidates[0]!;
            const product = request.query.outboundFare! as DeltaDomProduct;
            // A fare that was not read is not one that is no longer offered: now, and when its panel is read again.
            const requireOffered = (option: Pick<DeltaDomOption, 'fares' | 'faresNotRead'>) => { const chosen = chosenFare(option, product); if (chosen !== 'offered') throw chosen === 'not-read' ? cellFailure() : new SearchFailure('selection-unavailable'); };
            requireOffered(selectedOutbound);
            if (!matchesCaptureLeg(scope, 'outbound', selectedOutbound)) options = []; else {
                const family = deltaDomProducts[product].slice(1);
                const cabin = selectedOutbound.cabins.find(c => c.endsWith(family)); if (!cabin) throw new SearchFailure('selection-unavailable');
                let input = {query: request.query, phase: 'outbound' as const, key: selectedOutbound.key, cabin, product,
                    ...(selectedOutbound.faresNotRead?.length ? {partial: true as const} : {})};
                await act('open-fares', input);
                const reopened = await readCell(input);
                requireOffered({fares: reopened.fares, ...(reopened.notRead ? {faresNotRead: [reopened.notRead]} : {})});
                if (reopened.notRead) input = {...input, partial: true as const};
                // At most one acknowledgement, then one selection.
                observerPhase = 1; await ready();
                const refused = (result: DeltaDomPageResult) => new SearchFailure(refusedSelection(result), undefined, undefined, result.state === 'error' ? result.query : undefined, result.state === 'error' ? result.layout : undefined);
                if (product.endsWith(' Basic')) {
                    const acknowledged = await call('acknowledge-basic', input);
                    if (acknowledged.state === 'acted') await pause(150, controller.signal); else if (acknowledged.state !== 'waiting') throw refused(acknowledged);
                }
                const selection = await call('select', input);
                if (selection.state !== 'acted') throw refused(selection);
                options = await capture('return');
            }
        }
        if (!options.length && !scope) throw new SearchFailure('no-results');
        const data = {phase: selectedOutbound ? 'return' as const : 'outbound' as const, options, selectedOutbound, ...(scope ? {captureFilters: scope} : {})};
        // Signed out there is no account to re-read: the home page is not opened again.
        if (visitor) return {status: 'captured', data, ...(visitor.siteShowsSignedIn ? {siteShowsSignedIn: true as const} : {})};
        executionStage = 'account-after'; await owned.navigate(deltaHomeUrl);
        const final = await account.after(owned, controller.signal);
        if (final.status !== 'authenticated') return refusal(final);
        return {status: 'captured', data};
    } catch (error) {
        // A genuine zero-result response is a successful routed search, released only after
        // the account is rechecked, just as for a nonempty capture.
        if (error instanceof SearchFailure && error.reason === 'no-results' && tab && !controller.signal.aborted && !account.visitor) {
            await tab.navigate(deltaHomeUrl);
            const final = await account.after(tab, controller.signal);
            if (final.status !== 'authenticated') return refusal(final);
        }
        if (error instanceof SearchFailure && error.currency && tab && !controller.signal.aborted) {
            let response: DeltaCurrencyDiagnostic['response'] = 'unavailable';
            try {
                const observation = await observed();
                if (observation.state !== 'captured') response = observation.state;
                else if (!validDeltaCapture(observation.data)) response = 'invalid-response';
                else if (!deltaCaptureMatches(observation.data, formQuery, observerPhase)) response = 'query-mismatch';
                else { const codes = [...new Set(observation.data.currencyCodes)]; response = !codes.length ? 'empty' : codes.length > 1 ? 'mixed' : codes[0] === 'USD' ? 'usd' : 'non-usd'; }
            } catch { /* diagnostic only */ }
            error.currency.response = response;
        }
        const primitive = primitiveFailure(error);
        const reason = timedOut ? 'timed-out' : error instanceof SearchFailure ? error.reason : error instanceof DeltaTabError ? error.reason : primitive?.code === 'effect-unknown' ? 'injection-failed' :
            // G0's per-document handle budget or a read past its row limit: a named, fail-safe cause.
            error instanceof DomLimitError || primitive?.code === 'limit' ? 'dom-limit' : 'page-unrecognized';
        const failure = deltaExecutionCauses.includes(reason as typeof deltaExecutionCauses[number]) ? `execution-${executionStage}-${reason}` as DeltaExecutionFailure : reason as DeltaDomSearchFailure;
        return {status: 'search-error', ...(error instanceof SearchFailure && error.layout ? {layout: error.layout} : {}), ...(failure === 'query-mismatch' && error instanceof SearchFailure && error.query ? {query: error.query} : {}),
            ...(failure === 'row-count-mismatch' && error instanceof SearchFailure && error.list ? {list: error.list} : {}), ...(error instanceof SearchFailure && error.currency ? {currency: error.currency} : {}),
            ...(farePanel && String(failure).startsWith('fare-panel-') ? {farePanel} : {}), reason: failure};
    } finally { clearTimeout(timer); signal.removeEventListener('abort', cancel); await observer?.watch.stop(); await tab?.close(); }
}
