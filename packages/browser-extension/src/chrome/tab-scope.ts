/** Tab scopes: which tabs each flight operation of one extension context may control.
 *
 * A flight scope (one per operation) is a view of the Chrome API whose tab, window and
 * script calls reach only the tabs that scope created itself; refusals reject with
 * `ChromeScopeError` before any Chrome call. Read-only events and every other namespace
 * are the context's shared view (`sharedChrome`), unchanged. A created tab stays claimed
 * for the rest of the context (Chrome does not reuse tab IDs within a browser session).
 * Navigation targets are limited to the flight origins and about:blank.
 *
 * Primitive executors get their tab placement here too (`placement`), outside the scopes. */
import {flightTabSources, sourceOrigins} from '../primitives/source-origins.js';
import type {ChromeApi, ChromeTab, ChromeWindow} from './api.js';
import {sharedChrome} from './events.js';
import {TemporaryTabActivation} from './temporary-tab.js';
import {browsingWindow, inactiveTabWindow} from './browsing-window.js';
import type {Placement} from '../primitives/wire.js';
import type {TabPlacement} from '../../../domain_api/request-trace.js';

/** A primitive tab as the executor's `openTab` returns it. `active`: Chrome's own flag on the
 * tab it just created in an existing window. */
export type PlacedTab = {tabId: number; windowId?: number; ownWindow: boolean; active?: boolean};
/** One value-free placement fact for a lane (the trace's `TabPlacement`). */
export type PlacementRecord = {lane: string} & TabPlacement;

export class ChromeScopeError extends Error {
    constructor(readonly reason: 'unauthorized-tab' | 'unauthorized-url' | 'unauthorized-window') {
        super(reason);
        this.name = 'ChromeScopeError';
    }
}
/** The origins a flight scope may navigate to: the flight lanes' document origins (permission data). */
export const flightOrigins: ReadonlySet<string> = new Set<string>(flightTabSources.flatMap(source => sourceOrigins[source].documents));
function webUrl(href: string, allowed: ReadonlySet<string>): boolean {
    try {
        const url = new URL(href);
        return url.protocol === 'https:' && !url.username && !url.password && allowed.has(url.origin);
    } catch { return false; }
}
const tabId = (tab: ChromeTab | undefined): number | undefined =>
    typeof tab?.id === 'number' && Number.isSafeInteger(tab.id) && tab.id >= 0 ? tab.id : undefined;

const contexts = new WeakMap<ChromeApi, ChromeTabScopes>();
/** The context's tab scopes; the same instance for the same Chrome API or its shared view. */
export function tabScopes(api: ChromeApi): ChromeTabScopes {
    const shared = sharedChrome(api);
    let scopes = contexts.get(shared);
    if (!scopes) contexts.set(shared, scopes = new ChromeTabScopes(shared));
    return scopes;
}

export class ChromeTabScopes {
    /** Tabs created in this context, by domain. */
    private readonly claims = new Map<number, 'flight'>();
    private readonly flightActivations = new WeakMap<ChromeApi, TemporaryTabActivation>();
    /** Each source lane's own unfocused window and the tabs it opened there. */
    private readonly ownWindows = new Map<string, {id: number; tabs: Set<number>}>();
    /** Per lane only: one lane's own-window creation never waits on another lane's. */
    private readonly placing = new Map<string, Promise<unknown>>();
    private readonly ownTabRemoved = (id: number) => {
        for (const [lane, owned] of this.ownWindows) {
            // Chrome closes a window with its last tab; a window still holding someone else's tab stays theirs.
            if (owned.tabs.delete(id) && !owned.tabs.size) this.ownWindows.delete(lane);
        }
        if (!this.ownWindows.size) this.api.tabs.onRemoved.removeListener(this.ownTabRemoved);
    };
    /** Each scope's created set, so a replaced tab moves with the scope that made it. */
    private readonly scopes: {domain: 'flight'; created: WeakRef<Set<number>>}[] = [];
    /** Use `tabScopes`: a context needs exactly one instance. */
    constructor(readonly api: ChromeApi) {
        // Registered before any executor's listener, so the claim has moved when they rebind.
        api.tabs.onReplaced.addListener((added, removed) => this.replaced(added, removed));
    }
    /** Chrome swapped a prerendered or cached page into a tab under a new ID. Only a tab a
     * scope created moves, claim and all; any other replacement is left alone. */
    private replaced(added: number, removed: number): void {
        for (const owned of this.ownWindows.values()) if (owned.tabs.delete(removed)) owned.tabs.add(added);
        const domain = this.claims.get(removed);
        if (!domain || this.claims.has(added)) return;
        let moved = false;
        for (let i = this.scopes.length - 1; i >= 0; i--) {
            const scope = this.scopes[i]!, created = scope.created.deref();
            if (!created) { this.scopes.splice(i, 1); continue; }
            if (scope.domain === domain && created.delete(removed)) { created.add(added); moved = true; }
        }
        if (!moved) return;
        this.claims.delete(removed); this.claims.set(added, domain);
    }
    /** A new scope for one flight operation: it controls only the tabs it creates. */
    flight(): ChromeApi {
        const created = new Set<number>();
        const activation = new TemporaryTabActivation(this.api, id => created.has(id) && this.claims.get(id) === 'flight');
        const scoped = this.owned('flight', created, id => created.has(id), href => href === 'about:blank' || webUrl(href, flightOrigins), activation);
        this.flightActivations.set(scoped, activation);
        return scoped;
    }
    /** Activation/restoration only; no foreign metadata or arbitrary update authority. */
    flightActivation(scoped: ChromeApi): TemporaryTabActivation {
        const owner = this.flightActivations.get(scoped);
        if (!owner) throw new ChromeScopeError('unauthorized-tab');
        return owner;
    }
    /** Metadata-only browsing-window choice for an existing flight scope. */
    flightWindow(scoped: ChromeApi, check: () => void): Promise<ChromeWindow | undefined> {
        if (!this.flightActivations.has(scoped)) throw new ChromeScopeError('unauthorized-tab');
        return browsingWindow(this.api, id => this.claims.has(id), check);
    }
    /** The primitive executor's `openTab` for one source lane. Placement is mechanical: no
     * source knowledge, and neither placement focuses a window or activates the user's tab.
     * - `inactive-tab`: an inactive tab in an existing user window (`inactiveTabWindow`). With
     *   no normal window at all, the tab opens in the lane's own window instead, unless
     *   `existingOnly`: then nothing is created and the result is undefined.
     * - `own-window`: the lane's one unfocused window, created for its first tab and reused by
     *   its later tabs; Chrome closes it with the lane's last tab. Lanes never share a window,
     *   and only this lane's own-window openings wait for each other (one window per lane).
     * `observe` receives one value-free record per placed tab, after Chrome returned it, naming
     * the placement the tab actually got. */
    placement(lane: string, observe?: (record: PlacementRecord) => void): (placement: Placement, url: string, existingOnly?: boolean) => Promise<PlacedTab | undefined> {
        const record = (placed: TabPlacement) => { try { observe?.({lane, ...placed}); } catch { /* Observation never changes placement. */ } };
        return async (placement, url, existingOnly) => {
            if (placement === 'inactive-tab') {
                const windowId = await inactiveTabWindow(this.api, id => [...this.ownWindows.values()].some(owned => owned.id === id));
                if (windowId !== undefined) {
                    const tab = await this.api.tabs.create({windowId, url, active: false}), id = tabId(tab);
                    if (id === undefined) throw new Error('tab-unavailable');
                    record({placement: 'inactive-tab', window: 'existing'});
                    return {tabId: id, windowId, ownWindow: false, ...typeof tab.active === 'boolean' ? {active: tab.active} : {}};
                }
                if (existingOnly) return undefined;
            }
            const run = (this.placing.get(lane) ?? Promise.resolve()).then(() => this.openOwnWindow(lane, url, window => record({placement: 'own-window', window})));
            this.placing.set(lane, run.catch(() => {}));
            return run;
        };
    }
    private async openOwnWindow(lane: string, url: string, record: (window: 'reused' | 'created') => void): Promise<PlacedTab> {
        const owned = this.ownWindows.get(lane);
        if (owned) {
            const id = tabId(await this.api.tabs.create({windowId: owned.id, url, active: false}));
            if (id === undefined) throw new Error('tab-unavailable');
            owned.tabs.add(id); record('reused');
            return {tabId: id, windowId: owned.id, ownWindow: true};
        }
        const window = await this.api.windows.create({type: 'normal', focused: false, incognito: false, url});
        const id = tabId(window?.tabs?.length === 1 ? window.tabs[0] : undefined);
        if (!Number.isSafeInteger(window?.id) || id === undefined) throw new Error('window-unavailable');
        if (!this.ownWindows.size) this.api.tabs.onRemoved.addListener(this.ownTabRemoved);
        this.ownWindows.set(lane, {id: window.id!, tabs: new Set([id])}); record('created');
        return {tabId: id, windowId: window.id!, ownWindow: true};
    }
    private owned(domain: 'flight', created: Set<number>, access: (id: number) => boolean, urlAllowed: (href: string) => boolean, activation: TemporaryTabActivation): ChromeApi {
        const api = this.api, windows = new Set<number>();
        this.scopes.push({domain, created: new WeakRef(created)});
        const tab = (id: number) => { if (!access(id)) throw new ChromeScopeError('unauthorized-tab'); };
        const url = (href: string | undefined) => { if (href === undefined || !urlAllowed(href)) throw new ChromeScopeError('unauthorized-url'); };
        const observe = <T extends ChromeTab | ChromeWindow>(value: T): T => {
            const id = (value as ChromeTab | undefined)?.windowId;
            if (typeof id === 'number' && Number.isSafeInteger(id)) windows.add(id);
            return value;
        };
        // Chrome's create result is the ownership proof; an ID another domain already holds is never taken over.
        const adopt = (value: ChromeTab | undefined) => {
            const id = tabId(value);
            if (id === undefined || (this.claims.has(id) && this.claims.get(id) !== domain)) return;
            this.claims.set(id, domain);
            created.add(id);
            observe(value!);
        };
        const foreign = (value: ChromeTab) => {
            const id = tabId(value), claim = id === undefined ? undefined : this.claims.get(id);
            return claim !== undefined && claim !== domain;
        };
        const scoped: ChromeApi = {
            ...api,
            tabs: {
                onCreated: api.tabs.onCreated,
                onUpdated: api.tabs.onUpdated,
                onRemoved: api.tabs.onRemoved,
                onActivated: api.tabs.onActivated,
                onReplaced: api.tabs.onReplaced,
                getCurrent: () => api.tabs.getCurrent(),
                create: async options => {
                    url(options.url);
                    const register = activation.beforeCreate(options.windowId);
                    const value = await api.tabs.create(options);
                    adopt(value); register(value);
                    return value;
                },
                update: async (id, options) => {
                    tab(id);
                    if (options.url !== undefined) url(options.url);
                    return observe(await api.tabs.update(id, options));
                },
                get: async id => { tab(id); return observe(await api.tabs.get(id)); },
                remove: async id => { tab(id); await api.tabs.remove(id); },
                query: async options => (await api.tabs.query(options)).filter(value => !foreign(value)),
            },
            windows: {
                getAll: options => api.windows.getAll(options),
                getLastFocused: options => api.windows.getLastFocused(options),
                update: async (id, options) => {
                    if (!windows.has(id)) throw new ChromeScopeError('unauthorized-window');
                    return api.windows.update(id, options);
                },
                create: async () => { throw new ChromeScopeError('unauthorized-window'); },
            },
            scripting: {
                executeScript: async options => { tab(options.target.tabId); return api.scripting.executeScript(options); },
            },
        };
        return scoped;
    }
}

