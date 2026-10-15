import type {Handle, Method, Params, Results} from '../../../../browser-extension/src/hotel/connector/contract.js';
import {randomHex} from '../../../../browser-extension/src/hotel/connector/transport/wire.js';
import {ConnectorError} from '../../connector/client.js';
import type {LocalHotelOperation} from '../../connector/operation.js';

export type TabHandle = Handle & {kind: 'tab'};
export type DocumentHandle = Handle & {kind: 'document'};
export type NodeHandle = Handle & {kind: 'node'};
export type TabState = Results<'tab.state'>;
export type Rows = Results<'document.extract'>['rows'];

/** Every fixed wait of the 0.3 Marriott flows. Tests shrink these; the
 * production values are the original ones. */
export interface MarriottTiming {
    pollMs: number; settleMs: number; accountGapMs: number; prepareMs: number;
    hintPollMs: number; shortShellMs: number; ordinaryShellMs: number;
    expandMs: number; suggestionMs: number; navigationMs: number;
    cashBudgetMs: number; ratesBudgetMs: number; rewardBudgetMs: number;
}
export const marriottTiming: MarriottTiming = {
    pollMs: 250, settleMs: 12000, accountGapMs: 3000, prepareMs: 12000,
    hintPollMs: 1000, shortShellMs: 8000, ordinaryShellMs: 30000,
    expandMs: 8000, suggestionMs: 10000, navigationMs: 8000,
    cashBudgetMs: 180000, ratesBudgetMs: 240000, rewardBudgetMs: 300000,
};

/** The connector methods a Marriott engine run needs; callers pass these as
 * `requiredMethods` when they open the operation. */
export const marriottSearchMethods = ['tab.create', 'tab.state', 'tab.wait', 'tab.close', 'document.probe', 'document.extract', 'document.scroll',
    'public.click', 'public.fill', 'destination.observe', 'url.observe', 'url.transform', 'url.compare', 'url.navigate', 'fetch.read'] as const satisfies readonly Method[];
export const marriottAccountMethods = ['tab.create', 'tab.state', 'tab.wait', 'tab.close', 'fetch.read', 'document.probe', 'network.observe', 'network.read', 'network.stop', 'human.wait', 'consent.request'] as const satisfies readonly Method[];

export interface CallObserver { call?: (method: Method) => void; fail?: (error: unknown) => void }
type Operation = Pick<LocalHotelOperation, 'call' | 'check'>;

/** Thin typed access to one local operation. Tabs stay inactive (the connector
 * lifecycle creates them in the background); nothing here is presentation. */
export class MarriottBrowser {
    constructor(readonly op: Operation, readonly timing: MarriottTiming = marriottTiming, private readonly observer?: CallObserver) {}
    /** The observer only labels: it can neither suppress nor replace the call, its result or its error. */
    call<M extends Method>(method: M, params: Params<M>): Promise<Results<M>> {
        try { this.observer?.call?.(method); } catch { /* observation never interferes */ }
        const result = this.op.call(method, params);
        const fail = this.observer?.fail;
        if (fail) result.then(undefined, error => { try { fail(error); } catch { /* observation never interferes */ } });
        return result;
    }
    async pause(ms: number): Promise<void> {
        this.op.check();
        await new Promise(resolve => setTimeout(resolve, Math.max(0, ms)));
        this.op.check();
    }
    async open(route: Params<'tab.create'>['route'], href: string, until: number): Promise<{tab: TabHandle; document: DocumentHandle; state: TabState}> {
        const created = await this.call('tab.create', {route, href, intentId: randomHex()});
        const state = await this.ready(created.tab, until);
        return {tab: created.tab, document: state.document!, state};
    }
    /** A complete document on the tab, read twice identically. */
    async ready(tab: TabHandle, until: number, previous?: DocumentHandle | null): Promise<TabState> {
        let candidate: string | null = null;
        while (Date.now() < until) {
            const state = await this.call('tab.state', {tab});
            const key = state.document && state.ready === 'complete' && state.document.id !== previous?.id ? JSON.stringify([state.document.id, state.route]) : null;
            if (key !== null && key === candidate) return state;
            candidate = key;
            await this.pause(Math.min(this.timing.pollMs, Math.max(1, until - Date.now())));
        }
        throw new ConnectorError('timeout');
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
export const actionId = (): string => randomHex();
export const normalizeText = (value: string): string => value.normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();
