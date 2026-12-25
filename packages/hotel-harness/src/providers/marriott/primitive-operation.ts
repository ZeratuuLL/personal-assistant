/** The Marriott flows on the browser-primitives build (requirement 0). The Marriott readers, rate
 * modes and account proof keep their logic and call shapes; each call is answered here from generic
 * primitive commands on the operation's grant, with the Marriott knowledge the extension used to hold
 * (page kinds, stay addresses, page facts, account reads, the account-auth observer) applied locally. */
import {randomBytes} from 'node:crypto';
import type {Method, Params, Results} from '../../connector/compat/legacy-contract.js';
import {PrimitiveError, type GrantCommand, type PrimitiveGrant} from '../../../../browser-extension/src/primitives/client.js';
import type {CommandParams, CommandResults, PrimitiveErrorCode, ReadRow, VisibilityState} from '../../../../browser-extension/src/primitives/wire.js';
import {ConnectorError} from '../../connector/client.js';
import {marriottAccountRead, marriottObserverFacts, marriottSignInStatus} from './account-reads.js';
import {readCoveredLoginShape, resultsState, resultsStateRead} from './page-facts.js';
import {marriottOrigin, marriottPublicCells, marriottRouteOf} from './site.js';
import {tabPlacement} from '../../../../domain_api/tab-placement.js';

/** The operation members the Marriott flows use. */
export interface MarriottOperationLike {
    check(): void;
    readonly signal?: AbortSignal;
    remaining?(): number;
    readonly primitive?: PrimitiveGrant;
    /** The operation's tabs draw hidden (focus emulation, added by its grant): none is ever shown. */
    readonly hidden?: boolean;
}
const adapters = new WeakMap<object, MarriottPrimitiveOperation>();
/** The operation the Marriott flows call: one adapter over each operation's grant. */
export function marriottOperation(op: MarriottOperationLike): MarriottPrimitiveOperation {
    let adapter = adapters.get(op);
    if (!adapter) adapters.set(op, adapter = new MarriottPrimitiveOperation(op.primitive!, op));
    return adapter;
}

/** Generic refusals as the connector codes the Marriott flows already classify. */
const connectorCode = (code: PrimitiveErrorCode): ConstructorParameters<typeof ConnectorError>[0] =>
    code === 'tab-gone' ? 'stale-handle' : code === 'epoch-lost' ? 'epoch-unknown' : code === 'replay-refused' ? 'effect-unknown'
        : (['document-changed', 'stale-handle', 'timeout', 'cancelled', 'unauthorized-origin', 'unauthorized-action', 'network-error', 'redirect-refused', 'oversized', 'effect-unknown', 'invalid-input'] as const).find(c => c === code) ?? 'internal-error';
const hex = () => randomBytes(16).toString('hex');
const loginFact = /^marriott\.login-(shape|event)\.(.+)$/;
type TabState = Results<'tab.state'>;

/** On a primitives build this is the only path (hotel connector removal, A4): every method `call`
 * answers comes from G0 commands alone, and the operation's own `call` is never reached. */
export class MarriottPrimitiveOperation {
    /** Each bound document's tab (documents bind on the tab they were read on). */
    private readonly documents = new Map<string, string>();
    /** Each bound document's Marriott page kind when first bound (never overwritten on a rebind). G0
     * keeps a document across a same-document address change; the legacy connector did not when the
     * page kind changed, and the account proof relies on that. */
    private readonly routes = new Map<string, ReturnType<typeof marriottRouteOf>>();
    /** Tabs created without a page kind. */
    private readonly unrouted = new Set<string>();
    /** The HTTP status of the site's sign-in response, as last observed (evidence only). */
    signInStatus?: number;
    constructor(readonly grant: PrimitiveGrant, private readonly inner: Pick<MarriottOperationLike, 'check' | 'signal' | 'remaining'>) {}
    get signal(): AbortSignal | undefined { return this.inner.signal; }
    remaining(): number { return this.inner.remaining?.() ?? Infinity; }
    check(): void { this.inner.check(); }
    get hidden(): boolean { return (this.inner as MarriottOperationLike).hidden === true; }

    private async prim<C extends GrantCommand>(command: C, params: CommandParams[C], timeoutMs?: number, actionId?: string): Promise<CommandResults[C]> {
        try { return await this.grant.call(command, params, {...timeoutMs ? {timeoutMs: Math.min(30_000, Math.max(1, timeoutMs))} : {}, ...actionId ? {actionId} : {}}); }
        catch (error) { if (error instanceof PrimitiveError) throw new ConnectorError(connectorCode(error.code)); throw error; }
    }
    private read = (params: CommandParams['dom.read']) => this.prim('dom.read', params);
    /** The tab's top document's own visibilityState (G0 tab.state), `unknown` when it cannot be read
     * within `ms`: the answer never waits longer, whatever the grant does with its own timeout. */
    async visibility(tab: string, ms: number): Promise<VisibilityState> {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const late = new Promise<VisibilityState>(resolve => { timer = setTimeout(() => resolve('unknown'), ms); });
        const read = this.grant.call('tab.state', {tab}, {timeoutMs: Math.max(1, Math.min(30_000, ms))}).then(state => state.visibilityState ?? 'unknown', () => 'unknown' as const);
        try { return await Promise.race([read, late]); } finally { clearTimeout(timer); }
    }
    /** Shows the owned tab to the user (G0 tab.present: the tab active, its window focused), within
     * `timeoutMs` (the caller's front turn: a show never outlives it). */
    async present(tab: string, timeoutMs: number): Promise<void> { await this.prim('tab.present', {tab}, timeoutMs); }
    /** The tab's current top document, bound and remembered. */
    private async bind(tab: string, href: string | null, timeoutMs?: number): Promise<CommandResults['document.bind']> {
        const bound = await this.prim('document.bind', {tab}, timeoutMs);
        this.documents.set(bound.document, tab);
        if (!this.routes.has(bound.document)) this.routes.set(bound.document, marriottRouteOf(href));
        return bound;
    }
    /** The document is still its tab's current one on the page kind it was first bound on
     * (`document-changed` otherwise; an unreadable or off-policy address counts as changed). */
    private async current(document: string, timeoutMs?: number): Promise<{tab: string; readyState: string; href: string | null; responseStatus: number | null}> {
        const tab = this.documents.get(document);
        if (!tab) throw new ConnectorError('stale-handle');
        const state = await this.prim('tab.state', {tab}, timeoutMs);
        if (state.pending || state.page !== 'policy' || !state.href || marriottRouteOf(state.href) !== this.routes.get(document)) throw new ConnectorError('document-changed');
        const bound = await this.bind(tab, state.href, timeoutMs);
        if (bound.document !== document) throw new ConnectorError('document-changed');
        return {tab, readyState: bound.readyState, href: state.href, responseStatus: bound.responseStatus ?? null};
    }
    private async tabState(tab: string, observeUnregistered = false, timeoutMs?: number): Promise<TabState> {
        const state = await this.prim('tab.state', {tab}, timeoutMs);
        const route = marriottRouteOf(state.href) as TabState['route'];
        const base = {tab: {kind: 'tab', id: tab}, ...state.href ? {href: state.href} : {}, owned: true} as const;
        if (state.page !== 'policy' || state.pending) {
            const settled = !state.pending && state.status === 'complete' && (state.page === 'other' || state.page === 'error');
            return (observeUnregistered && settled ? {...base, document: null, route: null, ready: 'complete', pageDisposition: 'unregistered'} : {...base, document: null, route: null, ready: state.status === 'unloaded' ? 'unavailable' : 'loading'}) as TabState;
        }
        let bound: CommandResults['document.bind'];
        try { bound = await this.bind(tab, state.href, timeoutMs); }
        catch (error) { if (error instanceof ConnectorError && ['document-changed', 'unauthorized-origin', 'stale-handle'].includes(error.code)) return {...base, document: null, route, ready: 'loading'} as TabState; throw error; }
        const ready = bound.readyState;
        if (observeUnregistered && route === null && ready !== 'loading') return {...base, document: null, route: null, ready, pageDisposition: 'unregistered'} as TabState;
        // As the legacy connector pinned: a document on a listed page kind, or on any page of a tab
        // created without a page kind (the hotel overview page); none on an unlisted page otherwise.
        if (route === null && !this.unrouted.has(tab)) return {...base, document: null, route: null, ready} as TabState;
        return {...base, document: {kind: 'document', id: bound.document}, route, ready} as TabState;
    }
    /** Rows in the legacy shape: one-line text and attribute values, null attributes left out, and
     * `visible` only beside `tag` (as the legacy read gave it). */
    private rows(rows: readonly ReadRow[], maxText = 2000) {
        const line = (value: string, max: number) => value.replace(/[\s\x00-\x1f\x7f]+/g, ' ').trim().slice(0, max);
        return rows.map(row => ({...row.tag ? {tag: row.tag.toLowerCase(), ...row.visible !== undefined ? {visible: row.visible} : {}} : {},
            ...row.text !== undefined && row.text !== null ? {text: row.redacted ? '' : line(row.text, maxText)} : {},
            ...row.attributes ? {attributes: row.attributes.filter(a => a.value !== null).map(a => ({name: a.name, value: line(a.value!, 2000)}))} : {},
            ...row.node ? {node: {kind: 'node', id: row.node}} : {}}));
    }
    /** Legacy read fields as generic ones (`visible` with `tag`; `count` alone reads only the total). */
    private fields(legacy: readonly string[]): CommandParams['dom.read']['fields'] {
        const fields = legacy.filter(f => ['text', 'attributes', 'tag', 'node'].includes(f)) as CommandParams['dom.read']['fields'];
        return fields.length ? [...fields, ...fields.includes('tag') ? ['visible' as const] : []] : ['tag'];
    }
    private async probe(params: Params<'document.probe'>, timeoutMs?: number): Promise<Results<'document.probe'>> {
        const document = params.document.id, {href, readyState, responseStatus} = await this.current(document, timeoutMs);
        const facts: {id: string; value: string | number}[] = [];
        let shape: Record<string, string> | undefined, state: string | undefined;
        for (const id of params.facts as string[]) {
            const login = loginFact.exec(id);
            if (id === 'document.same') facts.push({id, value: 'true'});
            else if (id === 'document.ready') facts.push({id, value: readyState});
            // The navigation timing status (navigation evidence only, never authentication).
            else if (id === 'navigation.response-status') facts.push({id, value: responseStatus ?? 'absent'});
            else if (id === 'marriott.results-state' || id === 'page.refusal' || id === 'page.challenge') {
                state ??= resultsState((await this.read({document, ...resultsStateRead})).rows);
                facts.push({id, value: id === 'marriott.results-state' ? state : String(id === 'page.refusal' ? state === 'denied' || state === 'rate-limited' : state === 'challenge')});
            } else if (login && login[1] === 'shape') { shape ??= await readCoveredLoginShape(this.read, document, href ?? marriottOrigin); facts.push({id, value: shape[login[2]!] ?? 'none'}); }
            // No page event recorder exists on this build: event facts are unknown, never "not seen".
            else if (login) facts.push({id, value: 'unknown'});
            else facts.push({id, value: 'false'});
        }
        return {document: params.document, facts, visitedNodes: 0, complete: true, limit: null} as unknown as Results<'document.probe'>;
    }
    async call<M extends Method>(method: M, params: Params<M>, options: {timeoutMs?: number; end?: number} = {}): Promise<Results<M>> {
        this.check();
        const t = options.timeoutMs, p = params as any;
        const done = (value: unknown) => value as Results<M>;
        switch (method) {
        case 'tab.create': {
            const created = await this.prim('tab.create', {url: p.href, placement: tabPlacement('marriott')}, t, p.intentId);
            if (!p.route) this.unrouted.add(created.tab);
            return done(await this.tabState(created.tab, false, t));
        }
        case 'tab.navigate': await this.prim('tab.navigate', {tab: p.tab.id, url: p.href}, t, p.actionId); return done(await this.tabState(p.tab.id, false, t));
        case 'tab.state': return done(await this.tabState(p.tab.id, p.observeUnregistered === true, t));
        case 'tab.close': {
            const closed = await this.prim('tab.close', {tab: p.tab.id}, t);
            for (const [document, tab] of this.documents) if (tab === p.tab.id) this.documents.delete(document);
            if (!closed.confirmed) throw new ConnectorError('cleanup-unconfirmed');
            return done({confirmed: true});
        }
        case 'dom.read': {
            const countOnly = !(p.fields as string[]).some(f => f !== 'count');
            const read = await this.prim('dom.read', {document: p.document.id, path: [{css: p.selector}], fields: this.fields(p.fields), text: 'rendered',
                ...p.attributeNames ? {attributes: p.attributeNames} : {}, limit: Math.min(p.limit ?? 200, 500), ...p.maxTextPerRow ? {maxText: p.maxTextPerRow} : {}, ...p.maxNodes ? {maxNodes: p.maxNodes} : {}}, t);
            return done({document: p.document, rows: countOnly ? [] : this.rows(read.rows, p.maxTextPerRow ?? 2000), total: read.total, visitedNodes: read.visited, complete: read.complete, limit: read.complete ? null : 'rows'});
        }
        case 'dom.click': case 'dom.scroll': {
            const action = method === 'dom.click' ? {kind: 'click' as const} : {kind: 'scroll' as const, block: p.block ?? 'center'};
            const acted = await this.prim('dom.act', {document: p.document.id, node: p.node.id, action}, t, p.actionId);
            const effect = acted.performed ? 'performed' : 'not-performed';
            return done(method === 'dom.click' ? {actionId: p.actionId, effect, document: p.document, clicked: acted.performed, documentSame: !acted.urlChanged, urlChanged: acted.urlChanged} : {actionId: p.actionId, effect, document: p.document});
        }
        case 'document.probe': return done(await this.probe(p, t));
        case 'url.observe': {
            const {href} = await this.current(p.document.id, t);
            return done({document: p.document, url: {kind: 'private-url', id: hex()}, route: marriottRouteOf(href), ...href ? {href} : {}, public: href ? marriottPublicCells(href) : [], complete: true, limit: null});
        }
        case 'document.extract': {
            // Results-page diagnostics only (page-shape.ts): the named selectors' text and nodes; no echo reads on this build.
            if ((p.fields as string[]).includes('echo')) return done({document: p.document, rows: [], visitedNodes: 0, complete: true, limit: null});
            const read = await this.prim('dom.read', {document: p.document.id, path: [{css: (p.selectors as string[]).join(',')}], fields: this.fields(p.fields), text: 'rendered', limit: 500}, t);
            return done({document: p.document, rows: this.rows(read.rows), visitedNodes: read.visited, complete: read.complete, limit: read.complete ? null : 'rows'});
        }
        case 'fetch.read': {
            await this.current(p.document.id, t);
            const read = await marriottAccountRead({send: q => this.prim('request.send', q, t), digest: q => this.prim('network.digest', q, t), classify: q => this.prim('network.classify', q, t)}, p.document.id, p.endpoint === 'marriott.identity' ? 'marriott.identity' : 'marriott.session');
            return done({result: {kind: 'private-result', id: hex()}, capturedAt: Date.now(), salt: p.salt, structure: [], public: [], identities: [], facts: read.facts, complete: read.complete, limit: null});
        }
        case 'network.observe': {
            const observed = await this.prim('network.observe', {document: p.document.id, rule: 'marriott.login-observer', ms: p.durationMs ?? 30_000}, t);
            return done({observer: {kind: 'observer', id: observed.observer}, expiresAt: observed.expiresAt});
        }
        case 'network.read': {
            const read = await this.prim('network.read', {observer: p.observer.id}, t);
            this.signInStatus = marriottSignInStatus(read.records) ?? this.signInStatus;
            return done({facts: marriottObserverFacts(read.records, read.active), result: null, complete: true, limit: null});
        }
        case 'network.stop': await this.prim('network.stop', {observer: p.observer.id}, t); return done({acknowledged: true});
        // No private results exist on this build: identity values stay sealed in the extension.
        case 'private.release': return done({acknowledged: true});
        // The human wait is the harness's own on this build (LocalHotelOperation.watchHuman with
        // the driver's `humanProof`); `human.wait`, like every other method not answered above, is refused.
        default: throw new ConnectorError('unauthorized-action');
        }
    }
}
