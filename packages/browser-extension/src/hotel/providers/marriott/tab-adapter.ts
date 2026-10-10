import { OwnedHotelTabs } from '../../owned-tabs.js';
import { buildMarriottDirectResultsUrl } from './query.js';
import { classifyMarriottPriceUrlChange, marriottPublicPriceUrlsEquivalent, type MarriottPriceUrlChange } from './query.js';
import { buildMarriottRequestedUrl, matchesMarriottRequestedUrl, type MarriottPublicQuery } from './query.js';
import { marriottPaginationNext, marriottPrepareResultsPage, marriottPublicPricePage, type MarriottLazyRenderResult, type MarriottPaginationActionResult } from './results-page.js';
import { marriottRateLinkHref } from './rate-link-page.js';
import { marriottPublicStaticShellCandidate, validMarriottPublicSelection, validMarriottPublicPricePage, validMarriottPriceHints, type MarriottPublicSelection, type MarriottPublicPricePage, type MarriottPriceReadDiagnostic, type MarriottPricePageRead, type MarriottPriceInitialRead, type MarriottPriceExecutionPart, type MarriottInjectionObservation } from './protocol.js';
import { validMarriottNativeSearchPageResult, type MarriottNativeSearchPageResult } from './protocol.js';
import { marriottDestinationPage } from './destination-page.js';
import { type MarriottDestinationDiagnosticReason } from './protocol.js';
import { HotelFlowError, MarriottDestinationFlowError, MarriottPriceInjectionFlowError, hotelBounded, type HotelBrowserApi, type HotelActivationPin, type MarriottDestinationDocumentObservation } from '../../runtime.js';
/** Provider search operations use only tabs owned by the current request. */
export class MarriottTabAdapter {
    readonly entrySource = 'marriott' as const;
    constructor(readonly api: HotelBrowserApi, readonly signal: AbortSignal, private readonly lifecycle = new OwnedHotelTabs(api, signal, 'https://www.marriott.com/*')) { }
    check() { this.lifecycle.check(); }
    private marriottTarget(id: number) { return this.lifecycle.owns(id); }
    private get closing() { return this.lifecycle.closing; }
    private get windowId() { return this.lifecycle.windowId; }
    private openOwnedBlank() { return this.lifecycle.openBlank(); }
    initialize() { return this.lifecycle.initialize(); }
    show(id: number) { return this.lifecycle.show(id); }
    close(timeoutMs = 10000) { return this.lifecycle.close(timeoutMs); }
    open(kind: 'home') { return this.openMarriottHome(); }
    marriottUpdateRevision(id: number) { return this.lifecycle.revision(id); }
    waitForMarriottUpdate(id: number, after: number, ms: number) { return this.lifecycle.waitForUpdate(id, after, ms); }
    async openMarriottHome(): Promise<number> {
        this.check();
        if (this.entrySource !== 'marriott')
            throw new HotelFlowError('site-changed');
        return this.openOwnedMarriott('https://www.marriott.com/');
    }
    async openMarriottLogin(): Promise<number> {
        this.check();
        if (this.entrySource !== 'marriott')
            throw new HotelFlowError('site-changed');
        return this.openOwnedMarriott('https://www.marriott.com/sign-in.mi');
    }
    private async openOwnedMarriott(href: string): Promise<number> {
        this.check();
        if (this.entrySource !== 'marriott' || this.windowId === undefined)
            throw new HotelFlowError('site-changed');
        let url: URL;
        try {
            url = new URL(href);
        }
        catch {
            throw new HotelFlowError('site-changed');
        }
        if (url.origin !== 'https://www.marriott.com' || !(href === 'https://www.marriott.com/' || url.pathname === '/search/findHotels.mi' || url.pathname === '/sign-in.mi'))
            throw new HotelFlowError('site-changed');
        // Register ownership while the tab is still blank, then perform exactly one
        // fixed provider navigation. This matches the extension's ordinary owned-tab
        // lifecycle and keeps descendants and cleanup attributable to this request.
        const id = await this.openOwnedBlank();
        await hotelBounded(this.api.tabs.update(id, { url: href }), 5000, this.signal);
        this.check();
        return id;
    }
    async openMarriottResults(query: MarriottPublicQuery): Promise<number> {
        this.check();
        const href = buildMarriottDirectResultsUrl(query);
        if (this.entrySource !== 'marriott' || !href)
            throw new HotelFlowError('site-changed');
        return this.openOwnedMarriott(href);
    }
    async marriottDestinationDocument(id: number, expected?: HotelActivationPin, {
        stage = 'initial-pin', observe, sameUrl = (expected, current) => expected === current, deadline, readiness = 'interactive',
    }: {
        stage?: 'initial-pin' | 'pre-fill-pin' | 'final-pin';
        observe?: (state: MarriottDestinationDocumentObservation) => void;
        sameUrl?: (expected: string, current: string | undefined) => boolean;
        deadline?: number;
        readiness?: 'interactive' | 'complete';
    } = {}): Promise<HotelActivationPin | null> {
        const failure = (reason: MarriottDestinationDiagnosticReason, urlChange: MarriottPriceUrlChange | null = null) => {
            if (reason === 'document-unavailable' || reason === 'script-failed')
                observe?.('tab-unavailable');
            return new MarriottDestinationFlowError({ stage, reason }, urlChange);
        };
        const check = () => {
            this.check();
            if (deadline !== undefined && Date.now() >= deadline)
                throw new HotelFlowError('timeout');
        };
        const budget = (ms: number) => {
            this.check();
            if (deadline === undefined)
                return ms;
            const remaining = deadline - Date.now();
            if (remaining <= 0)
                throw new HotelFlowError('timeout');
            return Math.min(ms, remaining);
        };
        try {
            check();
            if (!this.marriottTarget(id))
                throw failure('document-unavailable');
            const beforeBudget = budget(2000), tab = await hotelBounded(this.api.tabs.get(id), beforeBudget, this.signal);
            check();
            if (tab.pendingUrl || tab.url === 'about:blank' || !tab.url && tab.status !== 'complete') {
                observe?.('pending-navigation');
                if (expected)
                    throw failure('document-not-ready');
                return null;
            }
            if (tab.url?.startsWith('chrome-error:'))
                throw new HotelFlowError('network-error');
            let url: URL;
            try {
                url = new URL(tab.url ?? '');
            }
            catch {
                throw failure('origin-mismatch');
            }
            if (url.origin !== 'https://www.marriott.com' || url.username || url.password)
                throw failure('origin-mismatch');
            if (expected && !sameUrl(expected.href, tab.url))
                throw failure('url-changed', classifyMarriottPriceUrlChange(expected.href, tab.url));
            let reads: {
                result?: string;
                documentId?: string;
            }[];
            try {
                const scriptBudget = budget(2500);
                reads = await this.lifecycle.inject({ target: { tabId: id, ...(expected ? { documentIds: [expected.documentId] } : {}) }, injectImmediately: true, world: 'ISOLATED', func: hotelEntryDocument, args: ['marriott', readiness] }, scriptBudget);
            }
            catch (error) {
                if (error instanceof HotelFlowError)
                    throw error;
                throw failure('script-failed');
            }
            check();
            const read = reads.length === 1 ? reads[0] : undefined;
            if (!read?.documentId)
                throw failure('document-unavailable');
            if (expected && read.documentId !== expected.documentId)
                throw failure('document-changed');
            if (read.result === 'untrusted')
                throw failure('origin-mismatch');
            if (!['ready', 'loading'].includes(read.result ?? ''))
                throw failure('document-unavailable');
            if (read.result === 'loading' && readiness === 'interactive') {
                observe?.('document-loading');
                if (expected)
                    throw failure('document-not-ready');
                return null;
            }
            const afterBudget = budget(2000), after = await hotelBounded(this.api.tabs.get(id), afterBudget, this.signal);
            check();
            if (after.pendingUrl || !sameUrl(tab.url!, after.url)) {
                if (after.pendingUrl || after.url === 'about:blank' || !after.url)
                    observe?.('pending-navigation');
                else {
                    try {
                        const next = new URL(after.url);
                        if (next.origin === 'https://www.marriott.com' && !next.username && !next.password && ['/', '/default.mi', '/search/findHotels.mi'].includes(next.pathname))
                            observe?.('awaiting-stability');
                    }
                    catch { }
                }
                if (expected)
                    throw failure(after.pendingUrl ? 'document-not-ready' : 'url-changed', after.pendingUrl ? null : classifyMarriottPriceUrlChange(expected.href, after.url));
                return null;
            }
            if (read.result === 'loading') {
                observe?.('document-loading');
                return null;
            }
            return { documentId: read.documentId, href: tab.url! };
        }
        catch (error) {
            if (error instanceof HotelFlowError)
                throw error;
            throw failure('document-unavailable');
        }
    }
    async marriottNativePage(id: number, pin: {
        documentId: string;
        href: string;
    }, destination: string, label: string, deadline: number): Promise<MarriottNativeSearchPageResult | null> {
        this.check();
        if (!this.marriottTarget(id))
            throw new HotelFlowError('site-changed');
        let reads: {
            result?: MarriottNativeSearchPageResult;
            documentId?: string;
        }[];
        try {
            reads = await this.lifecycle.inject({ target: { tabId: id, documentIds: [pin.documentId] }, injectImmediately: true, world: 'ISOLATED', func: marriottDestinationPage, args: [destination, pin.href, deadline, 'submit', label] }, Math.min(8000, deadline - Date.now()));
        }
        catch (error) {
            if (error instanceof HotelFlowError && error.reason === 'cancelled')
                throw error;
            return null;
        }
        this.check();
        // A missing acknowledgement says zero or one click, never that navigation
        // happened or that a second click is safe. Malformed replies fail strictly.
        if (reads.length === 0 || reads.length === 1 && reads[0]?.result === undefined)
            return null;
        if (reads.length !== 1 || reads[0]?.documentId !== pin.documentId || !validMarriottNativeSearchPageResult(reads[0]?.result, 'submit'))
            throw new MarriottDestinationFlowError({ stage: 'result-validation', reason: 'page-result-invalid' });
        return reads[0]!.result!;
    }
    async marriottPublicSelect(id: number, pin: HotelActivationPin, destination: string, deadline: number): Promise<MarriottPublicSelection> {
        this.check();
        if (!this.marriottTarget(id))
            throw new HotelFlowError('site-changed');
        await this.marriottDestinationDocument(id, pin, { stage: 'pre-fill-pin' });
        const reads = await this.lifecycle.inject({ target: { tabId: id, documentIds: [pin.documentId] }, injectImmediately: true, world: 'ISOLATED', func: marriottDestinationPage, args: [destination, pin.href, deadline, 'public-select'] }, Math.min(24000, deadline - Date.now()));
        this.check();
        if (reads.length !== 1 || reads[0]?.documentId !== pin.documentId || !validMarriottPublicSelection(reads[0].result))
            throw new HotelFlowError('site-changed');
        await this.marriottDestinationDocument(id, pin, { stage: 'final-pin' });
        return reads[0].result;
    }
    async marriottRequestedNavigation(id: number, pin: HotelActivationPin, label: string, q: MarriottPublicQuery, deadline: number): Promise<string> {
        this.check();
        if (!this.marriottTarget(id))
            throw new HotelFlowError('site-changed');
        const href = buildMarriottRequestedUrl(pin.href, label, q);
        if (!href)
            throw new HotelFlowError('site-changed');
        await this.marriottDestinationDocument(id, pin, { stage: 'final-pin' });
        if (Date.now() >= deadline)
            throw new HotelFlowError('timeout');
        await hotelBounded(this.api.tabs.update(id, { url: href }), Math.min(5000, deadline - Date.now()), this.signal);
        this.check();
        return href;
    }
    // Ordinary navigation of the owned, inactive Marriott tab to exactly the rate link the
    // site displays on the pinned cash document (never constructed or altered here).
    async marriottRateNavigation(id: number, pin: HotelActivationPin, href: string, deadline: number): Promise<void> {
        this.check();
        if (!this.marriottTarget(id) || !marriottRateLinkHref(href))
            throw new HotelFlowError('site-changed');
        await this.marriottDestinationDocument(id, pin, { stage: 'final-pin', sameUrl: marriottPublicPriceUrlsEquivalent, deadline });
        if (Date.now() >= deadline)
            throw new HotelFlowError('timeout');
        await hotelBounded(this.api.tabs.update(id, { url: href }), Math.min(5000, deadline - Date.now()), this.signal);
        this.check();
    }
    async marriottPublicPrices(id: number, pin: HotelActivationPin, label: string, q: MarriottPublicQuery, maxDistanceKm: number, name: string | null, brand: string | null, deadline: number, observe?: (phase: MarriottPriceReadDiagnostic['phase'], pageRead?: MarriottPricePageRead | null, executionPart?: MarriottPriceExecutionPart | null, initialRead?: MarriottPriceInitialRead | null, documentRead?: 'replacement') => void, allowReplacement = false, stopAtPage?: number): Promise<{
        page: MarriottPublicPricePage;
        pin: HotelActivationPin;
    }> {
        let initialRead: MarriottPriceInitialRead | null = null, replacementRead = false, replacementEligible = false;
        const notify = (phase: MarriottPriceReadDiagnostic['phase'], part: MarriottPriceExecutionPart | null = null, pageRead: MarriottPricePageRead | null = null) => {
            try {
                observe?.(phase, pageRead, part, initialRead, replacementRead ? 'replacement' : undefined);
            }
            catch { }
        };
        const check = (end: number) => {
            this.check();
            if (Date.now() >= end)
                throw new HotelFlowError('timeout');
        };
        // The returned pin is the final verified capture document with its current
        // (presentation-equivalent) href, never the stale input after an adopted replacement.
        const verified = (current: HotelActivationPin | null): HotelActivationPin => {
            if (!current || current.documentId !== pin.documentId || !marriottPublicPriceUrlsEquivalent(pin.href, current.href))
                throw new HotelFlowError('site-changed');
            return { documentId: current.documentId, href: current.href };
        };
        const projection = (page: MarriottPublicPricePage): MarriottPricePageRead => ({ status: page.status, ratesParsed: page.ratesParsed, candidateCount: page.candidateCount, propertyCount: page.propertyCount, readiness: { ...page.readiness }, ...(Object.hasOwn(page, 'initialResponseStatus') ? { initialResponseStatus: page.initialResponseStatus } : {}), ...(page.documentRead ? { documentRead: page.documentRead } : {}) });
        notify('pre-pin');
        this.check();
        if (!this.marriottTarget(id) || !matchesMarriottRequestedUrl(pin.href, label, q))
            throw new HotelFlowError('site-changed');
        await this.marriottDestinationDocument(id, pin, { stage: 'final-pin', sameUrl: marriottPublicPriceUrlsEquivalent, deadline });
        check(deadline);
        const initialSnapshotMs = 32000, finalSnapshotMs = 8000, minimumSnapshotMs = 4000, captureEnd = deadline - 8500;
        const read = async (part: MarriottPriceExecutionPart, readEnd = captureEnd, freshNavigationStatus = part === 'initial-snapshot') => {
            this.check();
            if (part === 'hints' && Date.now() >= readEnd)
                return null;
            notify('execution', part);
            if (part !== 'hints')
                check(readEnd);
            const mode = part === 'hints' ? 'hints' : 'snapshot', readStarted = Date.now(), readBudget = Math.min(part === 'hints' ? 2500 : part === 'initial-snapshot' ? initialSnapshotMs : finalSnapshotMs, readEnd - readStarted);
            if (part === 'hints' ? readBudget <= 0 : readBudget < minimumSnapshotMs) {
                if (part === 'hints')
                    return null;
                throw new HotelFlowError('timeout');
            }
            let reads: Awaited<ReturnType<HotelBrowserApi['scripting']['executeScript']>>;
            try {
                reads = await this.lifecycle.inject({ target: { tabId: id, documentIds: [pin.documentId] }, injectImmediately: true, world: 'ISOLATED', func: marriottPublicPricePage, args: [pin.href, q, label, maxDistanceKm, name, brand, mode, freshNavigationStatus] }, readBudget);
            }
            catch (error) {
                if (error instanceof HotelFlowError)
                    throw error;
                if (replacementRead)
                    throw new MarriottPriceInjectionFlowError('unavailable');
                let replacementPin: HotelActivationPin | undefined;
                const canRecover = allowReplacement && replacementEligible && !replacementRead && part === 'hints';
                const observation = await this.marriottInjectionObservation(id, pin, label, q, canRecover || replacementRead ? Math.min(deadline, captureEnd) : deadline, canRecover ? candidate => { replacementPin = candidate; } : undefined);
                throw new MarriottPriceInjectionFlowError(observation, replacementPin);
            }
            check(Math.min(readEnd, readStarted + readBudget));
            notify('page-invalid', part);
            if (reads.length !== 1 || reads[0]?.documentId !== pin.documentId)
                throw new HotelFlowError('site-changed');
            const value = reads[0].result;
            if (mode === 'hints' ? !validMarriottPriceHints(value) : !validMarriottPublicPricePage(value) || Object.hasOwn(value, 'documentRead'))
                throw new HotelFlowError('site-changed');
            return value!;
        };
        const prepare = async (until: number) => {
            while (Date.now() < until) {
                const revision = this.marriottUpdateRevision(id), rows = await this.lifecycle.inject({ target: { tabId: id, documentIds: [pin.documentId] }, injectImmediately: true, world: 'ISOLATED', func: marriottPrepareResultsPage, args: [pin.href] }, Math.min(2500, until - Date.now()));
                const value = rows.length === 1 && rows[0]?.documentId === pin.documentId ? rows[0].result as MarriottLazyRenderResult : undefined;
                if (!value || !['ready', 'pending', 'context-changed'].includes(value.outcome) || !Number.isSafeInteger(value.observed) || value.observed < 0 || !Number.isSafeInteger(value.expected) || value.expected < 0 || value.outcome === 'context-changed')
                    throw new HotelFlowError('site-changed');
                if (value.outcome === 'ready') return;
                await this.waitForMarriottUpdate(id, revision, Math.min(1000, until - Date.now()));
            }
            throw new HotelFlowError('timeout');
        };
        await prepare(Math.min(captureEnd, Date.now() + 12000));
        let page = await read('initial-snapshot') as MarriottPublicPricePage;
        const metadata = Object.hasOwn(page, 'initialResponseStatus') ? { initialResponseStatus: page.initialResponseStatus } : {};
        const waiting = Date.now(), eligible = page.status === 'query-unverified' && page.destinationProof === 'missing' && ['absent', 'visible-empty'].includes(page.readiness.destination) || page.status === 'pricing-unavailable' && page.ratesParsed && page.candidateCount === 0;
        replacementEligible = page.status === 'query-unverified' && page.destinationProof === 'missing' && ['absent', 'visible-empty'].includes(page.readiness.destination) && !page.ratesParsed && page.candidateCount === 0 && page.propertyCount === 0 && page.readiness.wait === 'not-needed' && page.readiness.passes === 1 && typeof page.initialResponseStatus === 'number' && page.initialResponseStatus >= 200 && page.initialResponseStatus < 300;
        if (eligible) {
            initialRead = { ...projection(page), destinationProof: page.destinationProof };
            // A successful static shell has remained unchanged for 120 seconds in the
            // bounded lifecycle diagnostic, while working Marriott results are dense at
            // their first sample. Give that exact sparse HTTP-success shape eight seconds
            // for hints, then return closed evidence instead of a 30-second lottery.
            const ordinaryCutoff = Math.min(waiting + 30000, captureEnd - finalSnapshotMs), shortShellWindow = allowReplacement && marriottPublicStaticShellCandidate(page);
            let cutoff = shortShellWindow ? Math.min(waiting + 8000, ordinaryCutoff) : ordinaryCutoff, windowRestored = false;
            if (waiting >= cutoff) {
                page = { ...page, readiness: { ...page.readiness, wait: 'budget-exhausted' } };
            }
            else {
                let destinationHint: boolean | null = null, rateHint: boolean | null = null, ready = false;
                try {
                    for (let count = 0; count < 30 && Date.now() < cutoff; count++) {
                        notify('execution', 'hints');
                        this.check();
                        const pauseBudget = cutoff - Date.now();
                        if (pauseBudget <= 0)
                            break;
                        let pauseTimer: ReturnType<typeof setTimeout> | undefined;
                        const requestedPause = Math.min(1000, pauseBudget);
                        try {
                            await hotelBounded(new Promise<void>(resolve => { pauseTimer = setTimeout(resolve, requestedPause); }), pauseBudget, this.signal);
                        }
                        catch (error) {
                            if (error instanceof HotelFlowError && error.reason === 'timeout') {
                                this.check();
                                break;
                            }
                            throw error;
                        }
                        finally {
                            clearTimeout(pauseTimer);
                        }
                        this.check();
                        if (Date.now() >= cutoff)
                            break;
                        if (cutoff - Date.now() < 250)
                            break;
                        const hints = await read('hints', cutoff);
                        if (hints === null)
                            break;
                        if (!validMarriottPriceHints(hints) || hints.state === 'context-changed')
                            throw new HotelFlowError('site-changed');
                        destinationHint = hints.destinationHint;
                        rateHint = hints.rateHint;
                        if (shortShellWindow && (destinationHint || rateHint)) {
                            windowRestored = true;
                            cutoff = ordinaryCutoff;
                        }
                        if (destinationHint && rateHint) {
                            ready = true;
                            break;
                        }
                    }
                }
                catch (error) {
                    if (!allowReplacement || !replacementEligible || replacementRead || !(error instanceof MarriottPriceInjectionFlowError) || error.observation !== 'replaced' || !error.replacementPin)
                        throw error;
                    // Adopt only the exact ready replacement observed after the rejected hints
                    // injection. All old-document evidence is discarded; no action is replayed.
                    pin = { ...error.replacementPin };
                    initialRead = null;
                    replacementRead = true;
                    replacementEligible = false;
                    notify('pre-pin');
                    check(captureEnd);
                    for (let sample = 0; sample < 2; sample++) {
                        await this.marriottDestinationDocument(id, pin, { stage: 'final-pin', sameUrl: marriottPublicPriceUrlsEquivalent, deadline: captureEnd });
                        check(captureEnd);
                    }
                    page = { ...await read('final-snapshot', captureEnd, true) as MarriottPublicPricePage, documentRead: 'replacement' };
                    if (!validMarriottPublicPricePage(page))
                        throw new HotelFlowError('site-changed');
                    notify('post-pin', null, projection(page));
                    const final = verified(await this.marriottDestinationDocument(id, pin, { stage: 'final-pin', sameUrl: marriottPublicPriceUrlsEquivalent, deadline: captureEnd }));
                    check(captureEnd);
                    return { page, pin: final };
                }
                const waitMs = Math.min(120000, Math.max(0, Date.now() - waiting));
                page = await read('final-snapshot') as MarriottPublicPricePage;
                page = { ...page, ...metadata, readiness: { ...page.readiness, destinationHint, rateHint, wait: ready ? 'hints-ready' : 'expired', waitMs, passes: 2, window: shortShellWindow && !windowRestored ? 'short' : 'ordinary' } };
            }
        }
        notify('post-pin', null, projection(page));
        let final = verified(await this.marriottDestinationDocument(id, pin, { stage: 'final-pin', sameUrl: marriottPublicPriceUrlsEquivalent, deadline }));
        if (page.status === 'ready' && page.coverage.stopReason !== 'completed') {
            const pages = [page];
            while (Date.now() + 10000 < deadline && pages[pages.length - 1]!.coverage.stopReason !== 'completed' && (stopAtPage === undefined || pages[pages.length - 1]!.pagination.page < stopAtPage)) {
                const previous = pages[pages.length - 1]!, revision = this.marriottUpdateRevision(id);
                const actions = await this.lifecycle.inject({ target: { tabId: id, documentIds: [final.documentId] }, injectImmediately: true, world: 'ISOLATED', func: marriottPaginationNext, args: [final.href, previous.pagination.page] }, Math.min(3000, deadline - Date.now()));
                const action = actions.length === 1 && actions[0]?.documentId === final.documentId ? actions[0].result as MarriottPaginationActionResult : undefined;
                if (!action || !['issued', 'terminal'].includes(action.outcome) || action.page !== previous.pagination.page)
                    throw new HotelFlowError('site-changed');
                if (action.outcome === 'terminal')
                    break;
                await this.waitForMarriottUpdate(id, revision, Math.min(8000, deadline - Date.now()));
                let next: MarriottPublicPricePage | null = null;
                const until = Math.min(deadline - 8500, Date.now() + 8000);
                await prepare(until);
                while (Date.now() < until) {
                    const candidate = await read('final-snapshot', until, false) as MarriottPublicPricePage;
                    if (candidate.pagination.page === previous.pagination.page + 1 && candidate.pagination.from === previous.pagination.to + 1 && candidate.pagination.total === previous.pagination.total) { next = candidate; break; }
                    await hotelBounded(new Promise<void>(resolve => setTimeout(resolve, Math.min(250, until - Date.now()))), Math.max(1, until - Date.now()), this.signal);
                }
                if (!next)
                    break;
                if (previous.pagination.lastDistanceKm !== null && next.pagination.firstDistanceKm !== null && next.pagination.firstDistanceKm < previous.pagination.lastDistanceKm)
                    throw new HotelFlowError('site-changed');
                pages.push(next);
                final = verified(await this.marriottDestinationDocument(id, pin, { stage: 'final-pin', sameUrl: marriottPublicPriceUrlsEquivalent, deadline }));
            }
            if (pages.length > 1) {
                const properties = pages.flatMap(value => value.properties), failures = new Map<string, number>();
                for (const value of pages) for (const failure of value.failures) failures.set(failure.reason, (failures.get(failure.reason) ?? 0) + failure.count);
                const last = pages[pages.length - 1]!, stopReason = last.coverage.stopReason === 'completed' ? 'completed' : 'time-budget';
                page = { ...last, properties, failures: [...failures].map(([reason, count]) => ({ reason: reason as MarriottPublicPricePage['failures'][number]['reason'], count })), candidateCount: pages.reduce((sum, value) => sum + value.candidateCount, 0), propertyCount: pages.reduce((sum, value) => sum + value.propertyCount, 0), coverage: { ...last.coverage, matchingHotels: pages.reduce((sum, value) => sum + value.coverage.matchingHotels, 0), withinDistanceHotels: properties.length, distanceUnknownHotels: pages.reduce((sum, value) => sum + value.coverage.distanceUnknownHotels, 0), selectedHotels: properties.length, publicPricedHotels: properties.filter(property => property.amount !== null).length, attemptedHotels: 0, noVerifiedPriceHotels: 0, failedHotels: 0, unattemptedHotels: properties.length, stopReason } };
                if (!validMarriottPublicPricePage(page))
                    throw new HotelFlowError('site-changed');
            }
        }
        return { page, pin: final };
    }
    private async marriottInjectionObservation(id: number, pin: HotelActivationPin, label: string, q: MarriottPublicQuery, deadline: number, observeReplacement?: (pin: HotelActivationPin) => void): Promise<MarriottInjectionObservation> {
        this.check();
        if (!this.marriottTarget(id))
            return 'unavailable';
        const started = Date.now();
        if (deadline - started < 4000)
            return 'budget-unavailable';
        const end = started + 4000;
        const check = () => {
            this.check();
            if (Date.now() >= end || Date.now() >= deadline)
                throw new HotelFlowError('timeout');
        };
        const read = async <T>(operation: () => Promise<T>): Promise<T> => {
            check();
            const budget = Math.min(end, deadline) - Date.now();
            if (budget <= 0)
                throw new HotelFlowError('timeout');
            const value = await hotelBounded(operation(), budget, this.signal);
            check();
            return value;
        };
        let stage: 'tab' | 'probe' = 'tab';
        try {
            const before = await read(() => this.api.tabs.get(id));
            if (!before || before.id !== id)
                return 'tab-unavailable';
            if (before.pendingUrl)
                return 'navigation-pending';
            if (typeof before.url !== 'string' || !matchesMarriottRequestedUrl(before.url, label, q) || !marriottPublicPriceUrlsEquivalent(pin.href, before.url))
                return 'untrusted-or-query-changed';
            stage = 'probe';
            const rows = await read(() => this.api.scripting.executeScript({ target: { tabId: id }, injectImmediately: true, world: 'ISOLATED', func: hotelEntryDocument, args: ['marriott'] }));
            stage = 'tab';
            const after = await read(() => this.api.tabs.get(id));
            if (!after || after.id !== id)
                return 'tab-unavailable';
            if (after.pendingUrl || after.url !== before.url)
                return 'context-changed';
            const row = Array.isArray(rows) && rows.length === 1 ? rows[0] : undefined;
            if (typeof row?.documentId !== 'string' || row.documentId.length === 0 || !['ready', 'loading'].includes(String(row.result)))
                return 'unavailable';
            if (row.documentId !== pin.documentId && row.result === 'ready')
                observeReplacement?.({ documentId: row.documentId, href: before.url });
            return row.documentId === pin.documentId ? 'same' : 'replaced';
        }
        catch (error) {
            if (this.signal.aborted || this.closing || error instanceof HotelFlowError && error.reason === 'cancelled')
                throw new HotelFlowError('cancelled');
            if (error instanceof HotelFlowError && error.reason === 'timeout' || Date.now() >= end || Date.now() >= deadline)
                return 'timeout';
            return stage === 'tab' ? 'tab-unavailable' : 'probe-failed';
        }
    }
}
export function hotelEntryDocument(source: 'marriott', readiness: 'interactive' | 'complete' = 'interactive'): 'ready' | 'loading' | 'untrusted' {
    const origin = source === 'marriott' ? 'https://www.marriott.com' : null;
    if (!origin || location.origin !== origin)
        return 'untrusted';
    return document.readyState === 'complete' || readiness === 'interactive' && document.readyState === 'interactive' ? 'ready' : 'loading';
}
