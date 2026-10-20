import {bounds, methods, type Handle, type Method, type Params, type Results} from '../../../../browser-extension/src/hotel/connector/contract.js';
import {randomHex} from '../../../../browser-extension/src/hotel/connector/transport/wire.js';
import {ConnectorError} from '../../connector/client.js';
import type {LocalHotelOperation} from '../../connector/operation.js';
import {currentPage, pageStepMs} from '../../connector/page-budget.js';
import {HotelError} from '../../errors.js';
import {errorClass, slowCallMs, traceMarriott} from './search-trace.js';

export type TabHandle = Handle & {kind: 'tab'};
export type DocumentHandle = Handle & {kind: 'document'};
export type NodeHandle = Handle & {kind: 'node'};
export type TabState = Results<'tab.state'>;
export type Rows = Results<'document.extract'>['rows'];

/** Every fixed wait of the 0.3 Marriott flows. Tests shrink these; the
 * production values are the original ones, except `shortShellMs`: the direct shell's window from
 * the page step's start, the 20 s page budget (live, the shell needs more than 8 s). */
export interface MarriottTiming {
    pollMs: number; settleMs: number; accountGapMs: number; prepareMs: number;
    hintPollMs: number; shortShellMs: number; ordinaryShellMs: number;
    expandMs: number; suggestionMs: number; navigationMs: number;
    cashBudgetMs: number; ratesBudgetMs: number; rewardBudgetMs: number;
    /** Search pacing (`MarriottPacer`); absent is unpaced (test timings). */
    pageGapMs?: number; hotelGapMs?: number;
}
/** Live 2026-10-20 Marriott's edge answered "Access Denied" (title/h1, "Reference #…") on hotel 7–8,
 * after about 24 page loads in one run plus several runs before it. Search page loads are therefore
 * paced: at least `marriottPageGapMs` between the starts of two of them (a tab create or navigation,
 * Find Hotels, results Next, and the room page's View Rates, taxes toggle and points Edit/Update), and
 * `marriottHotelGapMs` between two hotels' details. Reads (dom.read, tab.state) are not paced. */
export const marriottPageGapMs = 4000;
export const marriottHotelGapMs = 8000;
/** The detail phase's absolute ends from the search start: all 20 in-range hotels at the paced rate
 * (`marriottDetailEstimateMs`), inside the command's 30 min deadline (bounds.operationDefaultMs) with
 * the results read before and the final account proof after. */
export const marriottRatesBudgetMs = 25.5 * 60000;
export const marriottRewardBudgetMs = 26.5 * 60000;
export const marriottTiming: MarriottTiming = {
    pollMs: 250, settleMs: 12000, accountGapMs: 3000, prepareMs: 12000,
    hintPollMs: 1000, shortShellMs: pageStepMs, ordinaryShellMs: 30000,
    expandMs: 8000, suggestionMs: 10000, navigationMs: 8000,
    cashBudgetMs: 180000, ratesBudgetMs: marriottRatesBudgetMs, rewardBudgetMs: marriottRewardBudgetMs,
    pageGapMs: marriottPageGapMs, hotelGapMs: marriottHotelGapMs,
};
/** Paced page loads per hotel, for the duration estimate only: the card link, taxes, one mode switch
 * and about five View Rates clicks per mode. */
const loadsPerHotel = {cash: 7, points: 14} as const;
/** The expected detail time of `hotels` hotels at `timing`'s pace (0 when unpaced). */
export function marriottDetailEstimateMs(hotels: number, points: boolean, timing: MarriottTiming = marriottTiming): number {
    const gap = timing.pageGapMs ?? 0;
    return gap ? hotels * ((timing.hotelGapMs ?? 0) + loadsPerHotel[points ? 'points' : 'cash'] * gap) : 0;
}
/** One search's page-load clock, shared by its browser and every detail fork. */
export class MarriottPacer {
    private last = -Infinity;
    constructor(readonly gapMs: number) {}
    /** Time until the next page load may start. */
    left(): number { return Math.max(0, this.last + this.gapMs - Date.now()); }
    stamp(): void { this.last = Date.now(); }
}

/** The connector methods a Marriott engine run needs; callers pass these as
 * `requiredMethods` when they open the operation. */
export const marriottSearchMethods = ['dom.read', 'dom.scroll', 'dom.click', 'tab.create', 'tab.navigate', 'tab.state', 'tab.wait', 'tab.close', 'document.probe', 'document.extract', 'document.scroll',
    'public.click', 'public.fill', 'destination.observe', 'url.observe', 'url.transform', 'url.compare', 'url.navigate', 'fetch.read', 'private.release'] as const satisfies readonly Method[];
export const marriottAccountMethods = ['tab.create', 'tab.state', 'tab.wait', 'tab.close', 'fetch.read', 'document.probe', 'network.observe', 'network.read', 'network.stop', 'human.wait', 'private.release'] as const satisfies readonly Method[];

/** `complete` (Chrome's tab complete), or a read-only wait on the expected route. With
 * `other: 'complete'` a Chrome-complete document on any other route is also returned, as the
 * default returns it, so a caller that classifies where a navigation landed still can. */
export type ReadyRequirement = 'complete' | {read: NonNullable<TabState['route']>; verified?: DocumentHandle; other?: 'complete'};

/** B3-F: one operation's connector command records (`bounds.handlesPerOperation`). Provider
 * collection, the initial account proof included, stops before `ceiling`; `reserve` stays for the
 * final account proof and owned-tab settlement (`marriottCompletionRecords`). */
export const marriottCommandBudget = {records: bounds.handlesPerOperation, reserve: 512, ceiling: bounds.handlesPerOperation - 512} as const;
/** A local collection stop at the ceiling, reported as `attempts.stopReason = 'result-budget'`. It is
 * never a connector refusal, a site change or a time budget. */
export class MarriottBudgetStop extends Error { constructor() { super('result-budget'); this.name = 'MarriottBudgetStop'; } }
/** The most records the completion uses under `timing`, from the account proof's finite schedule
 * (connector-account.ts). A ready wait polls at most ceil(window / poll) + 2 times. The final proof
 * creates its home tab (1) and waits for it (tab.state and the exact-document probe each poll),
 * reads the route (1) and userDetails twice (2); it may sample the sign-in tab (create 1, a
 * complete wait of one call a poll, a shape probe 1, then a second sample 2), prove the same
 * document (1), read the session (1) and release its three captures (3). Settlement closes the
 * two account tabs; the search run's cleanup closes the at most `1 + marriottDetailTabs` tabs it
 * owns (results and the concurrent property details). Search operations submit no credential and
 * observe no network. */
export function marriottCompletionRecords(timing: MarriottTiming): number {
    const polls = Math.ceil(timing.settleMs / timing.pollMs) + 2;
    return 1 + 2 * polls + 1 + 2 + (1 + polls + 1) + 2 + 1 + 1 + 3 + 2 + 1 + marriottDetailTabs;
}

/** Property details run in waves of at most this many tabs (each its own room page). */
// One at a time: the live room page URL carries no keys (server-side session state), so two
// concurrent detail tabs could render each other's property.
export const marriottDetailTabs = 1;

export interface CallObserver { call?: (method: Method) => void; fail?: (error: unknown) => void }
type Operation = Pick<LocalHotelOperation, 'call' | 'check'> & Partial<Pick<LocalHotelOperation, 'commands'>>;

/** Thin typed access to one local operation. Tabs stay inactive (the connector
 * lifecycle creates them in the background); nothing here is presentation. */
export class MarriottBrowser {
    /** `ceiling`: a collection browser refuses, locally and before submission, every call but
     * `tab.close` once the operation's command count reaches it (`MarriottBudgetStop`). Closing
     * owned tabs is settlement and stays possible; no other exemption exists. */
    /** A search collection browser records its failed and slow calls (value-free, search-trace.ts). */
    traced = false;
    /** The end of the current results page step (connector-results.ts), which is not a PageGuard step:
     * each call then gets the time left in it, capped only by the contract's per-method maximum. */
    stepEnd: number | undefined;
    /** The search's page-load pacing (`load`); none for account proofs. */
    pacer: MarriottPacer | undefined;
    /** `op` is replaced only by a search's operation rotation (connector-search.ts), between hotels. */
    constructor(public op: Operation, readonly timing: MarriottTiming = marriottTiming, private readonly observer?: CallObserver, private readonly ceiling?: number) {}
    /** The same operation, budget and tracing with its own `stepEnd`: one per concurrent property detail. */
    fork(): MarriottBrowser { const fork = new MarriottBrowser(this.op, this.timing, this.observer, this.ceiling); fork.traced = this.traced; fork.pacer = this.pacer; return fork; }
    /** Time until the next paced page load may start (0 unpaced). */
    paceLeft(): number { return this.pacer?.left() ?? 0; }
    /** Waits until a page load may start, without claiming it: a step's window then starts after the wait. */
    async paceReady(): Promise<void> {
        const left = this.paceLeft();
        if (left > 0) { this.op.check(); await sleep(left); this.op.check(); }
    }
    /** Before a page load (navigation or a server-requesting click): waits out the gap, then claims it. */
    async load(): Promise<void> { await this.paceReady(); this.pacer?.stamp(); }
    /** Marks a page load already started (a later action of the same paced step). */
    stamp(): void { this.pacer?.stamp(); }
    /** The observer only labels: it can neither suppress nor replace the call, its result or its error.
     * Inside a page step (contract 4b) every call passes that step's shared guard. */
    call<M extends Method>(method: M, params: Params<M>, pageOptions: {navigationProbe?: boolean} = {}): Promise<Results<M>> {
        if (this.ceiling !== undefined && method !== 'tab.close' && (this.op.commands ?? 0) >= this.ceiling) return Promise.reject(new MarriottBudgetStop());
        try { this.observer?.call?.(method); } catch { /* observation never interferes */ }
        const page = currentPage();
        const left = !page && this.stepEnd !== undefined && method !== 'tab.close' ? this.stepEnd - Date.now() : undefined;
        if (left !== undefined && left < 1) return Promise.reject(new ConnectorError('timeout'));
        const result = page ? page.call(this.op, method, params, pageOptions) : left !== undefined ? this.op.call(method, params, {timeoutMs: Math.floor(Math.min(left, methods[method].maxTimeoutMs))}) : this.op.call(method, params);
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
    /** A sparse pause; inside a page step it is clamped to that step's end. */
    async pause(ms: number): Promise<void> {
        this.op.check();
        const page = currentPage();
        if (page) await page.pause(ms, sleep, never);
        else await sleep(ms);
        this.op.check();
    }
    /** A full stability gap: inside a page step it fits before the end or the step stops now. */
    async hold(ms: number): Promise<void> {
        this.op.check();
        const page = currentPage();
        if (page) await page.hold(ms, sleep, never);
        else await sleep(ms);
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
const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, Math.max(0, ms)));
const never = new AbortController().signal;
export const actionId = (): string => randomHex();
export const normalizeText = (value: string): string => value.normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();
