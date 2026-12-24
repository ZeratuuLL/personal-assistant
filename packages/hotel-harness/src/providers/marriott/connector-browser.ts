import {methods, type Handle, type Method, type Params, type Results} from '../../connector/compat/legacy-contract.js';
import {randomHex} from '../../../../browser-extension/src/hotel/connector/transport/wire.js';
import {ConnectorError} from '../../connector/client.js';
import {currentPage, delay} from '../../connector/page-budget.js';
import {HotelError} from '../../errors.js';
import {marriottOperation, type MarriottOperationLike, type MarriottPrimitiveOperation} from './primitive-operation.js';
import type {VisibilityState} from '../../../../browser-extension/src/primitives/wire.js';
import {errorClass, slowCallMs, traceMarriott} from './search-trace.js';
import {traceReplacement} from './sign-in-trace.js';

export type TabHandle = Handle & {kind: 'tab'};
export type DocumentHandle = Handle & {kind: 'document'};
export type NodeHandle = Handle & {kind: 'node'};
export type TabState = Results<'tab.state'>;
export type Rows = Results<'document.extract'>['rows'];

/** Every fixed wait of the Marriott flows. Tests shrink these; `shortShellMs` is the direct shell's
 * window from the page step's start, absent in production: the command's page step at call time
 * (live, the shell needs more than 8 s). */
export interface MarriottTiming {
    pollMs: number; settleMs: number; accountGapMs: number;
    hintPollMs: number; shortShellMs?: number; ordinaryShellMs: number;
    navigationMs: number; cashBudgetMs: number;
    /** Page-load pacing (`MarriottPacer`); absent is unpaced (test timings). */
    pageGapMs?: number;
}
/** Live 2026-10-20 Marriott's edge answered "Access Denied" (title/h1, "Reference #…") after about 24
 * page loads in one run plus several runs before it. Page loads are therefore paced: at least this
 * long between the starts of two of them (a tab create or navigation, and the room page's View
 * Rates, taxes toggle and points Edit/Update). Reads (dom.read, tab.state) are not paced. */
const marriottPageGapMs = 4000;
export const marriottTiming: MarriottTiming = {
    pollMs: 250, settleMs: 12000, accountGapMs: 3000,
    hintPollMs: 1000, ordinaryShellMs: 30000,
    navigationMs: 8000, cashBudgetMs: 180000, pageGapMs: marriottPageGapMs,
};
/** One run's page-load clock. */
export class MarriottPacer {
    private last = -Infinity;
    constructor(readonly gapMs: number) {}
    /** Time until the next page load may start. */
    left(): number { return Math.max(0, this.last + this.gapMs - Date.now()); }
    stamp(): void { this.last = Date.now(); }
}

/** `complete` (Chrome's tab complete), or a read-only wait on the expected route. With
 * `other: 'complete'` a Chrome-complete document on any other route is also returned, as the
 * default returns it, so a caller that classifies where a navigation landed still can. */
export type ReadyRequirement = 'complete' | {read: NonNullable<TabState['route']>; verified?: DocumentHandle; other?: 'complete'};

export interface CallObserver { call?: (method: Method) => void; fail?: (error: unknown) => void }

/** Thin typed access to one local operation. Each tab opens at the default placement
 * (tab-placement.ts), as Hilton's does; nothing here is presentation. */
export class MarriottBrowser {
    /** A search collection browser records its failed and slow calls (value-free, search-trace.ts). */
    traced = false;
    /** The end of the current results page step (connector-results.ts), which is not a PageGuard step:
     * each call then gets the time left in it, capped only by the contract's per-method maximum. */
    stepEnd: number | undefined;
    /** The search's page-load pacing (`load`); none for account proofs. */
    pacer: MarriottPacer | undefined;
    /** The operation the calls go to, in its primitive-backed form (primitive-operation.ts). */
    op: MarriottPrimitiveOperation;
    constructor(op: MarriottOperationLike, readonly timing: MarriottTiming = marriottTiming, private readonly observer?: CallObserver) { this.op = marriottOperation(op); }
    /** Time until the next paced page load may start (0 unpaced). */
    paceLeft(): number { return this.pacer?.left() ?? 0; }
    /** Waits until a page load may start, without claiming it: a step's window then starts after the wait. */
    async paceReady(): Promise<void> {
        const left = this.paceLeft();
        if (left > 0) { this.op.check(); await delay(left); this.op.check(); }
    }
    /** Before a page load (navigation or a server-requesting click): waits out the gap, then claims it. */
    async load(): Promise<void> { await this.paceReady(); this.pacer?.stamp(); }
    /** Marks a page load already started (a later action of the same paced step). */
    stamp(): void { this.pacer?.stamp(); }
    /** The observer only labels: it can neither suppress nor replace the call, its result or its error.
     * Inside a page step (contract 4b) every call passes that step's shared guard. */
    call<M extends Method>(method: M, params: Params<M>, pageOptions: {navigationProbe?: boolean; sessionEndProbe?: boolean} = {}): Promise<Results<M>> {
        try { this.observer?.call?.(method); } catch { /* observation never interferes */ }
        const page = currentPage();
        const left = !page && this.stepEnd !== undefined && method !== 'tab.close' ? this.stepEnd - Date.now() : undefined;
        if (left !== undefined && left < 1) return Promise.reject(new ConnectorError('timeout'));
        const result = page ? page.call(this.op, method, params, pageOptions) : left !== undefined ? this.op.call(method, params, {timeoutMs: Math.floor(Math.min(left, methods[method].maxTimeoutMs))}) : this.op.call(method, params);
        // traceReplacement swallows its own errors, so this detached branch never rejects.
        if (page?.kind === 'post-submit') result.then(value => traceReplacement(page, value), () => undefined);
        const fail = this.observer?.fail;
        if (fail) result.then(undefined, error => { try { fail(error); } catch { /* observation never interferes */ } });
        if (this.traced) {
            // Context changes are the reads' ordinary loading; every other failure and a slow answer are kept.
            const started = Date.now(), ms = () => Date.now() - started;
            result.then(() => { if (ms() >= slowCallMs) traceMarriott({step: 'call-slow', method, ms: ms()}); },
                error => { const code = errorClass(error); if (!['document-changed', 'stale-handle', 'node-replaced'].includes(code)) traceMarriott({step: 'call-failed', method, code, ms: ms()}); });
        }
        return result;
    }
    /** The tab's page visibility (`unknown` when unreadable). Live 2026-10-21: Marriott rendered its lazy result and room cards
     * only in a visible page; a background page kept the first ones only, whatever was scrolled. */
    visibility(tab: TabHandle, ms: number): Promise<VisibilityState> {
        return this.op.visibility(tab.id, ms);
    }
    /** Shows the tab to the user, within `timeoutMs`. */
    async present(tab: TabHandle, timeoutMs: number): Promise<void> { await this.op.present(tab.id, timeoutMs); }
    /** A sparse pause; inside a page step it is clamped to that step's end. */
    async pause(ms: number): Promise<void> {
        this.op.check();
        const page = currentPage();
        if (page) await page.pause(ms);
        else await delay(ms);
        this.op.check();
    }
    /** A full stability gap: inside a page step it fits before the end or the step stops now. */
    async hold(ms: number): Promise<void> {
        this.op.check();
        const page = currentPage();
        if (page) await page.hold(ms);
        else await delay(ms);
        this.op.check();
    }
    /** `owned` learns the new tab before any wait, so a failed wait still leaves it to cleanup. A
     * read requirement on the created route may continue the document the creation confirmed. */
    async open(route: Params<'tab.create'>['route'], href: string, until: number, requirement: ReadyRequirement = 'complete', owned?: (tab: TabHandle) => void): Promise<{tab: TabHandle; document: DocumentHandle; state: TabState}> {
        await this.load();
        const created = await this.call('tab.create', {route, href, intentId: randomHex()}), tab = created.tab as TabHandle;
        owned?.(tab);
        const confirmed = requirement !== 'complete' && created.document && created.route === requirement.read && (created.ready === 'interactive' || created.ready === 'complete') ? created.document as DocumentHandle : undefined;
        const state = await this.ready(tab, until, undefined, confirmed && requirement !== 'complete' ? {...requirement, verified: confirmed} : requirement);
        return {tab, document: state.document!, state};
    }
    /** A document on the tab, read twice identically (same document id and route), never
     * `previous`. The default `complete` requirement needs Chrome's tab complete: credentials,
     * login-form readiness, human presentation and every unaudited caller keep it. A read
     * requirement is for read-only consumers only: it also accepts the connector-proven
     * `interactive` document, on the expected route. While Chrome reports loading and
     * `tab.state` has no document, a document already acquired in this read phase (the latest
     * one this wait positively confirmed, else `verified`) may continue only through an exact-document
     * ready/same probe; absence alone neither invalidates nor proves it. Pass `verified` only
     * when no navigation was requested since it was read: it never stands in for a new one. */
    async ready(tab: TabHandle, until: number, previous?: DocumentHandle | null, requirement: ReadyRequirement = 'complete'): Promise<TabState> {
        // `latest`: the newest document this wait positively confirmed; it outranks `verified`.
        let candidate: string | null = null, latest: DocumentHandle | undefined;
        while (Date.now() < until) {
            const state = await this.call('tab.state', {tab});
            let sample: TabState | null = null;
            if (requirement === 'complete') sample = state.document && state.ready === 'complete' ? state : null;
            else if (state.route === requirement.read) {
                if (state.document && (state.ready === 'complete' || state.ready === 'interactive')) sample = state;
                else if (!state.document && state.ready === 'loading') {
                    const prior = latest ?? requirement.verified, ready = prior && prior.id !== previous?.id ? await this.readable(prior) : null;
                    sample = ready ? {...state, document: prior!, ready} : null;
                }
            } else if (requirement.other === 'complete' && state.document && state.ready === 'complete') sample = state;
            const document = sample?.document as DocumentHandle | null | undefined;
            const key = document && document.id !== previous?.id ? JSON.stringify([document.id, sample!.route]) : null;
            if (key !== null && key === candidate) return sample!;
            candidate = key; if (key !== null) latest = document!;
            await this.pause(Math.min(this.timing.pollMs, Math.max(1, until - Date.now())));
        }
        // At the page step's own end the guard's terminal cause governs; a caller's shorter end stays a read timeout.
        currentPage()?.live();
        throw new ConnectorError('timeout');
    }
    /** The exact-document read: its DOM readiness when the pinned document is still current. A
     * replaced or stale document is simply not readable; an origin refusal of this required read is
     * the connector's authority check failing (never a 4c landing fact) and stays terminal (contract 4b). */
    private async readable(document: DocumentHandle): Promise<'interactive' | 'complete' | null> {
        try {
            const facts = (await this.call('document.probe', {document, facts: ['document.ready', 'document.same']})).facts;
            const ready = facts.find(fact => fact.id === 'document.ready')?.value;
            return ready === 'interactive' || ready === 'complete' ? ready : null;
        } catch (error) {
            if (error instanceof ConnectorError && ['document-changed', 'stale-handle'].includes(error.code)) return null;
            if (error instanceof ConnectorError && error.code === 'unauthorized-origin') throw new HotelError('SITE_CHANGED');
            throw error;
        }
    }
    async close(tab: TabHandle): Promise<boolean> {
        try { await this.call('tab.close', {tab}); return true; }
        catch (error) { if (error instanceof ConnectorError && error.code === 'cleanup-unconfirmed') return false; throw error; }
    }
    async extract(params: Params<'document.extract'>): Promise<Results<'document.extract'>> { return this.call('document.extract', params); }
    async rows(params: Params<'document.extract'>): Promise<Rows> { return (await this.extract(params)).rows; }
    async fact(document: DocumentHandle, id: Params<'document.probe'>['facts'][number], context?: Params<'document.probe'>['context']): Promise<string | number | undefined> {
        const result = await this.call('document.probe', {document, facts: [id], ...(context ? {context} : {})});
        return result.facts.find(fact => fact.id === id)?.value;
    }
}
/** Never read on any Marriott page: the header's member panel (live 2026-10-21 #member-panel-dialog, a
 * hidden dialog with the member's name and balance, and its div.mp__member-points-section /
 * span.mp__member-points), the element itself and everything inside it. Appended to every selector
 * that is not scoped to room cards. */
export const notMember = ':not(#member-panel-dialog):not(#member-panel-dialog *):not([class*="member-points" i]):not([class*="member-points" i] *)';
export const actionId = (): string => randomHex();
export const normalizeText = (value: string): string => value.normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();
