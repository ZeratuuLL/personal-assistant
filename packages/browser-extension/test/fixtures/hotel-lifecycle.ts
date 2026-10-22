import type { HotelBrowserApi, HotelTab } from '../../src/hotel/runtime.js';
import { HotelTabLifecycle } from '../../src/hotel/tab-lifecycle.js';
import { LifecycleDeadline } from '../../src/hotel/tab-lifecycle-deadline.js';
import { ownedTabLedgerKey, type TabLedgerState } from '../../src/hotel/owned-tab-ledger.js';
import type { OperationOwner, Params } from '../../src/hotel/connector/contract.js';
import type { Provider } from '../../src/hotel/connector/policy-schema.js';
import { bundledPrimitiveInjections } from './hotel-primitives.js';

/** The bundled pin probe, the same generated reference the packaged injections object holds. */
export const pinProbe = bundledPrimitiveInjections.probes.pin;

export const fixtureId = (n: number) => n.toString(16).padStart(32, '0');
/** Ruling 6: the ledger is bound to the stored 64-hex hotelInstallationIdV1. */
export const fixtureInstallationId = 'e9'.repeat(32);
export const within = (ms = 2000) => new LifecycleDeadline(Date.now() + ms);
export const createParams = (n = 1, provider: Provider = 'marriott'): Params<'tab.create'> => ({
    intentId: fixtureId(n), route: provider === 'marriott' ? 'marriott.search' : provider === 'ihg' ? 'ihg.home' : 'hilton.login',
    href: provider === 'marriott' ? 'https://www.marriott.com/search/findHotels.mi' : provider === 'ihg' ? 'https://www.ihg.com/hotels/us/en/reservation' : 'https://www.hilton.com/en/hilton-honors/login/',
});
/** Entirely synthetic Chrome: storage copies values, worker reload keeps session, an
 * extension reload drops session but keeps every tab and document, a browser restore drops
 * session and gives every tab a new document (optionally a new tab ID), and fault hooks can
 * crash at either side of an API. Each tab object has one top-level document: a navigation or
 * a different tab object under the same ID (a human tab reusing it) is a new document.
 * executeScript records every attempted target, rejects a mismatched `documentIds` target
 * before running anything, and records the functions it actually executed separately. */
export function lifecycleFixture(installationId = fixtureInstallationId) {
    const local: Record<string, unknown> = {}, session: Record<string, unknown> = {};
    const tabs = new Map<number, HotelTab>();
    const created = new Set<(tab: HotelTab) => void>(), removed = new Set<(id: number) => void>();
    const calls: {name: string; id?: number; url?: string}[] = [];
    const windows: {id: number; type: string; focused?: boolean}[] = [{id: 1, type: 'normal'}];
    let nextId = 10, nextDocument = 1, nextWindow = 2;
    const documents = new WeakMap<HotelTab, string>();
    const documentOf = (tab: HotelTab) => { let id = documents.get(tab); if (!id) documents.set(tab, id = 'document-' + nextDocument++); return id; };
    const attempted: {tabId: number; documentIds?: string[]; frameIds?: number[]; world: string}[] = [], executed: {tabId: number; documentId: string; text: string; func: unknown; args: unknown[]}[] = [];
    let hook: (point: string, value?: unknown) => void | Promise<void> = () => {};
    const emit = async (point: string, value?: unknown) => { await hook(point, value); };
    const api: HotelBrowserApi = {
        storage: {
            local: {
                get: async key => { await emit('local.get', key); return structuredClone({[key]: local[key]}); },
                set: async value => { await emit('local.set.before', value); Object.assign(local, structuredClone(value)); await emit('local.set.after', value); },
            },
            session: {
                get: async key => { await emit('session.get', key); return structuredClone({[key]: session[key]}); },
                set: async value => { await emit('session.set.before', value); Object.assign(session, structuredClone(value)); await emit('session.set.after', value); },
            },
        },
        permissions: {contains: async () => true},
        windows: {getAll: async () => windows.map(w => ({...w})), update: async () => { calls.push({name: 'focus'}); return {}; },
            // Chrome's window has its initial tab: the requested URL, active in that window.
            create: async options => {
                calls.push({name: 'window'}); const window = {id: nextWindow++, type: 'normal', focused: options.focused}; windows.push(window);
                return {...window, tabs: [await api.tabs.create({windowId: window.id, url: options.url, active: true} as never)]};
            }},
        tabs: {
            onCreated: {addListener: fn => {created.add(fn);}, removeListener: fn => {created.delete(fn);}},
            onRemoved: {addListener: fn => {removed.add(fn);}, removeListener: fn => {removed.delete(fn);}},
            create: async options => {
                await emit('create.before', options); calls.push({name: 'create', url: options.url});
                const tab: HotelTab = {id: nextId++, status: 'complete', ...options}; tabs.set(tab.id!, tab);
                for (const fn of created) fn({...tab});
                await emit('create.after', tab); return {...tab};
            },
            update: async (id, options) => {
                await emit('update.before', options); calls.push({name: 'update', id, url: options.url});
                const tab = tabs.get(id); if (!tab) throw Error(`No tab with id: ${id}.`);
                Object.assign(tab, options); if (options.url !== undefined) documents.set(tab, 'document-' + nextDocument++);
                await emit('update.after', options); return {...tab};
            },
            get: async id => {
                calls.push({name: 'get', id}); await emit('get', id);
                const tab = tabs.get(id); if (!tab) throw Error(`No tab with id: ${id}.`); return {...tab};
            },
            query: async () => { calls.push({name: 'query'}); await emit('query'); return [...tabs.values()].map(t => ({...t})); },
            remove: async id => {
                calls.push({name: 'remove', id}); await emit('remove.before', id);
                const window = windows.findIndex(w => w.id === tabs.get(id)?.windowId); tabs.delete(id);
                // Closing the last tab of an extension window (not the user's window 1) closes it.
                if (window > 0 && ![...tabs.values()].some(t => t.windowId === windows[window]!.id)) windows.splice(window, 1);
                for (const fn of removed) fn(id);
                await emit('remove.after', id);
            },
        },
        scripting: {executeScript: async script => {
            const {tabId, documentIds, frameIds} = script.target;
            attempted.push({tabId, documentIds, frameIds, world: script.world}); await emit('script', script.target);
            const tab = tabs.get(tabId); if (!tab) throw Error(`No tab with id: ${tabId}.`);
            const documentId = documentOf(tab);
            if (documentIds && documentIds[0] !== documentId) throw Error(`No document with id '${documentIds[0]}' in tab with id ${tabId}.`);
            executed.push({tabId, documentId, text: String(script.func), func: script.func, args: script.args});
            // Run the supplied function's own text against a minimal top-frame page realm.
            const page = {location: {href: tab.url ?? ''}} as {location: {href: string}; top?: unknown};
            page.top = page;
            const run = new Function('window', 'top', 'location', 'return (' + String(script.func) + ')')(page, page, page.location) as (...args: unknown[]) => unknown;
            return [{documentId, result: await run(...script.args) as never}];
        }},
        runtime: {id: 'synthetic', getURL: path => 'chrome-extension://synthetic/' + path, onMessage: {addListener: () => {}, removeListener: () => {}}},
    };
    let lifecycle = new HotelTabLifecycle(api, installationId, pinProbe);
    return {
        api, local, session, tabs, windows, calls, removed, created, attempted, executed,
        /** The top-level document of a tab, as Chrome would report it. */
        documentOf: (id: number) => documentOf(tabs.get(id)!),
        get lifecycle() { return lifecycle; },
        get saved() { return structuredClone(local[ownedTabLedgerKey]) as TabLedgerState; },
        setHook(fn: typeof hook) { hook = fn; },
        async reload(clearSession = false, nextInstallationId = installationId) {
            lifecycle.dispose();
            if (clearSession) for (const key of Object.keys(session)) delete session[key];
            lifecycle = new HotelTabLifecycle(api, nextInstallationId, pinProbe); await lifecycle.ledger.ready; return lifecycle;
        },
        /** Browser restart with session restore: the worker and storage.session are gone and
         * every restored tab shows a new document; `remap` moves tabs to new IDs. */
        async restore(remap: Record<number, number> = {}) {
            const restored = [...tabs.values()].map(tab => ({...tab, id: remap[tab.id!] ?? tab.id}));
            tabs.clear();
            for (const tab of restored) tabs.set(tab.id!, tab);
            return this.reload(true);
        },
        async operation(n = 1, provider: Provider = 'marriott'): Promise<OperationOwner> {
            await lifecycle.ledger.ready;
            const owner = {clientId: fixtureId(100), operationId: fixtureId(n), epoch: lifecycle.ledger.epoch!};
            await lifecycle.register(owner, provider, within()); return owner;
        },
    };
}
