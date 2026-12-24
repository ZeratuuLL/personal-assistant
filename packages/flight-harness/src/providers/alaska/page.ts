/** Local access to one Alaska tab through browser-primitives (g0-contract.md). Every
 * selector, name rule and success test is local; the extension only reads, acts and
 * reports. Provider code receives a grant from the transport owner and never sees a
 * transport or policy: grant types come from the shared sign-in interfaces. */
import type {BoundPage, PageGrant} from '../../account/sign-in.js';
import {tabPlacement} from '../../../../domain_api/tab-placement.js';
import {flightTrace} from '../../flight-trace.js';
import {primitiveLimits, type CommandResults, type Action, type BatchResult, type BatchStep, type PropName, type ReadField, type ReadRow, type SelectorPath, type TextMode} from '../../../../browser-extension/src/primitives/wire.js';

/** A primitive failure as local code sees it: the client's `PrimitiveError` shape. */
export interface PrimitiveFailure {code: string; effect: 'none' | 'unknown'; connectionLost: boolean}
export function primitiveFailure(error: unknown): PrimitiveFailure | undefined {
    const e = error as Partial<PrimitiveFailure> | null;
    return e && typeof e === 'object' && typeof e.code === 'string' && (e.effect === 'none' || e.effect === 'unknown') ? e as PrimitiveFailure : undefined;
}
export const css = (selector: string) => ({css: selector});
/** The root node itself: css steps search descendants only (querySelectorAll), and
 * `closest` starts at the node. */
export const selfPath: SelectorPath = [{closest: '*'}];
/** CSS identifier escaping for an id attribute value (no DOM in the harness). */
export const cssIdent = (value: string) => value.replace(/[^A-Za-z0-9_-]/g, c => '\\' + c.codePointAt(0)!.toString(16) + ' ');
export const clean = (value: string | null | undefined) => (value ?? '').replace(/\s+/g, ' ').trim();
export const attribute = (row: ReadRow, name: string) => row.attributes?.find(a => a.name === name)?.value ?? null;

/** The routes the Alaska flows use and live runs showed; any other address is `other`. */
export const alaskaRoutes = ['none', 'home', 'search', 'results', 'account', 'login', 'other'] as const;
export type AlaskaRoute = typeof alaskaRoutes[number];
/** The page's route as a closed class for traces: no part of the address itself is ever written. */
export function routeClass(href: string | null): AlaskaRoute {
    if (!href) return 'none';
    let url: URL;
    try { url = new URL(href); } catch { return 'other'; }
    const parts = url.pathname.split('/').filter(Boolean);
    if (url.origin === 'https://www.alaskaair.com') {
        if (!parts.length) return 'home';
        if (parts[0] === 'search' && parts.length === 1) return 'search';
        if (parts[0] === 'search' && parts.length === 2 && parts[1] === 'results') return 'results';
        if (parts[0] === 'account') return 'account';
    }
    if (url.origin === 'https://auth0.alaskaair.com' && parts[0] === 'u' && parts[1] === 'login') return 'login';
    return 'other';
}
type TabState = CommandResults['tab.state'];
/** One tab.state as value-free trace facts: status, page class and host class as the cause; the
 * flags, the visibility and the route class as counts. */
function tabWaitFacts(state: TabState, documentLoading: boolean): {cause: string; counts: Record<string, number>} {
    let host = 'none';
    if (state.href) try { const name = new URL(state.href).hostname; host = name === 'www.alaskaair.com' ? 'www' : name === 'auth0.alaskaair.com' ? 'auth0' : 'other'; } catch { host = 'invalid'; }
    return {cause: `${state.status}.${state.page}.${host}`, counts: {pending: state.pending ? 1 : 0, frozen: state.frozen ? 1 : 0, discarded: state.discarded ? 1 : 0,
        [`visibility-${state.visibilityState ?? 'unknown'}`]: 1, [`route-${routeClass(state.href)}`]: 1, ...documentLoading ? {'document-loading': 1} : {}}};
}

export interface ReadOptions {root?: string; attributes?: string[]; props?: PropName[]; text?: TextMode; limit?: number; maxText?: number}
/** Expectations a guarded action re-checks in the same injection, immediately before it. */
export type Expectation = Omit<Extract<BatchStep, {op: 'expect'}>, 'op' | 'reg'>;

/** The owned tab and its current top document. */
export class AlaskaTab {
    document: string | undefined;
    origin: string | undefined;
    constructor(readonly grant: PageGrant, readonly tab: string) {}
    /** A page the account orchestration already bound. */
    static fromPage(page: BoundPage): AlaskaTab {
        const tab = new AlaskaTab(page.grant, page.tab);
        tab.document = page.document; tab.origin = page.origin;
        return tab;
    }
    static async open(grant: PageGrant, url: string): Promise<AlaskaTab> {
        const {tab} = await grant.call('tab.create', {url, placement: tabPlacement('alaska')}, {stage: 'search', step: 'tab-open'});
        return new AlaskaTab(grant, tab);
    }
    async navigate(url: string): Promise<void> {
        this.document = undefined;
        await this.grant.call('tab.navigate', {tab: this.tab, url}, {stage: 'search', step: 'tab-navigate'});
    }
    /** Waits until the tab has finished loading without a pending navigation, then binds the
     * top document. Policy-document origins only: anything else stays unbound. */
    async ready(timeoutMs: number, signal: AbortSignal, pause: (ms: number, signal: AbortSignal) => Promise<void>): Promise<string> {
        const started = Date.now(), end = started + timeoutMs;
        // A wait that is not ready at once is traced value-free (live r5c: ten seconds of
        // tab.state polls left no fact): its first facts, each change, and how it ended.
        let traced: string | undefined, polls = 0;
        for (;;) {
            const state = await this.grant.call('tab.state', {tab: this.tab}); polls++;
            let documentLoading = false;
            // Readiness that arrives after the deadline is not readiness: a late state is not
            // bound, and a bind that completes late is not accepted.
            if (state.status === 'complete' && !state.pending && state.page === 'policy' && Date.now() <= end) {
                const bound = await this.grant.call('document.bind', {tab: this.tab});
                this.document = bound.document; this.origin = bound.origin;
                if (bound.readyState !== 'loading' && Date.now() <= end) {
                    if (traced !== undefined) flightTrace('read', 'alaska-tab-wait', 'end', {source: 'alaska', outcome: 'completed', counts: {polls, ms: Date.now() - started}});
                    return bound.document;
                }
                documentLoading = true;
            }
            const facts = tabWaitFacts(state, documentLoading), key = JSON.stringify(facts);
            if (key !== traced) { flightTrace('read', 'alaska-tab-wait', traced === undefined ? 'start' : 'point', {source: 'alaska', cause: facts.cause, counts: facts.counts}); traced = key; }
            if (Date.now() >= end) {
                flightTrace('read', 'alaska-tab-wait', 'end', {source: 'alaska', outcome: 'failed', cause: facts.cause, counts: {polls, ms: Date.now() - started}});
                throw Object.assign(new Error('ready-timeout'), {code: 'ready-timeout'});
            }
            await pause(250, signal);
        }
    }
    private bound(): string {
        if (!this.document) throw Object.assign(new Error('document-changed'), {code: 'document-changed', effect: 'none', connectionLost: false});
        return this.document;
    }
    /** G0 reads at most `primitiveLimits.attributeNames` attributes per read: a longer list
     * is read in parts over the same path and joined by node. */
    async read(path: SelectorPath, fields: ReadField[], options: ReadOptions = {}): Promise<ReadRow[]> {
        const {attributes, ...rest} = options;
        const size = primitiveLimits.attributeNames;
        const once = (f: ReadField[], names: string[] | undefined, o: Omit<ReadOptions, 'attributes'>) =>
            this.grant.call('dom.read', {document: this.bound(), path, fields: f, ...o, ...names ? {attributes: names} : {}}).then(result => result.rows);
        if (!attributes || attributes.length <= size) return once(fields, attributes, rest);
        const rows = await once(fields.includes('node') ? fields : [...fields, 'node'], attributes.slice(0, size), rest);
        const byNode = new Map(rows.map(row => [row.node, row]));
        for (let at = size; at < attributes.length; at += size) {
            const more = await once(['node', 'attributes'], attributes.slice(at, at + size), {...rest.root ? {root: rest.root} : {}, ...rest.limit ? {limit: rest.limit} : {}});
            for (const row of more) { const base = byNode.get(row.node); if (base) base.attributes = [...base.attributes ?? [], ...row.attributes ?? []]; }
        }
        return rows;
    }
    batch(steps: BatchStep[]): Promise<BatchResult> {
        return this.grant.call('dom.batch', {document: this.bound(), steps});
    }
    /** One guarded action on a node local code chose: in one injection the node is taken as
     * the batch target, every expectation is checked, and only then is the action
     * performed. A failed expectation acts on nothing and returns its label. */
    async act(node: string, action: Action, expectations: (Expectation & {label: string})[] = []): Promise<{performed: boolean; stoppedAt: string | null}> {
        const result = await this.batch([
            {op: 'find', path: selfPath, root: node, into: 'target', limit: 1},
            {op: 'expect', reg: 'target', label: 'target', count: 1},
            ...expectations.map(e => ({op: 'expect' as const, reg: 'target', ...e})),
            {op: 'act', reg: 'target', action},
        ]);
        const last = result.results.at(-1);
        return {performed: result.stoppedAt === null && last?.op === 'act' && last.performed, stoppedAt: result.label};
    }
}
