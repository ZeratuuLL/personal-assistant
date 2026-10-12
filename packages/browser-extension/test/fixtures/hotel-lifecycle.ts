import type { HotelBrowserApi, HotelTab } from '../../src/hotel/runtime.js';
import { HotelTabLifecycle } from '../../src/hotel/tab-lifecycle.js';
import { LifecycleDeadline } from '../../src/hotel/tab-lifecycle-deadline.js';
import { ownedTabLedgerKey, type TabLedgerState } from '../../src/hotel/owned-tab-ledger.js';
import type { OperationOwner, Params } from '../../src/hotel/connector/contract.js';
import type { Provider } from '../../src/hotel/connector/policy-schema.js';

export const fixtureId = (n: number) => n.toString(16).padStart(32, '0');
/** Ruling 6: the ledger is bound to the stored 64-hex hotelInstallationIdV1. */
export const fixtureInstallationId = 'e9'.repeat(32);
export const within = (ms = 2000) => new LifecycleDeadline(Date.now() + ms);
export const createParams = (n = 1, provider: Provider = 'marriott'): Params<'tab.create'> => ({
    intentId: fixtureId(n), route: provider === 'marriott' ? 'marriott.search' : provider === 'ihg' ? 'ihg.home' : 'hilton.login',
    href: provider === 'marriott' ? 'https://www.marriott.com/search/findHotels.mi' : provider === 'ihg' ? 'https://www.ihg.com/hotels/us/en/reservation' : 'https://www.hilton.com/en/hilton-honors/login/',
});
/** Entirely synthetic Chrome: storage copies values, worker reload keeps session,
 * browser restart drops session, and fault hooks can crash at either side of an API. */
export function lifecycleFixture(installationId = fixtureInstallationId) {
    const local: Record<string, unknown> = {}, session: Record<string, unknown> = {};
    const tabs = new Map<number, HotelTab>();
    const created = new Set<(tab: HotelTab) => void>(), removed = new Set<(id: number) => void>();
    const calls: {name: string; id?: number; url?: string}[] = [];
    let nextId = 10;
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
        windows: {getAll: async () => [{id: 1, type: 'normal'}], update: async () => { calls.push({name: 'focus'}); return {}; }},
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
                Object.assign(tab, options); await emit('update.after', options); return {...tab};
            },
            get: async id => {
                calls.push({name: 'get', id}); await emit('get', id);
                const tab = tabs.get(id); if (!tab) throw Error(`No tab with id: ${id}.`); return {...tab};
            },
            query: async () => { calls.push({name: 'query'}); await emit('query'); return [...tabs.values()].map(t => ({...t})); },
            remove: async id => {
                calls.push({name: 'remove', id}); await emit('remove.before', id); tabs.delete(id);
                for (const fn of removed) fn(id);
                await emit('remove.after', id);
            },
        },
        scripting: {executeScript: async () => { throw Error('Lifecycle must not inject page markers'); }},
        runtime: {id: 'synthetic', getURL: path => 'chrome-extension://synthetic/' + path, onMessage: {addListener: () => {}, removeListener: () => {}}},
    };
    let lifecycle = new HotelTabLifecycle(api, installationId);
    return {
        api, local, session, tabs, calls, removed, created,
        get lifecycle() { return lifecycle; },
        get saved() { return structuredClone(local[ownedTabLedgerKey]) as TabLedgerState; },
        setHook(fn: typeof hook) { hook = fn; },
        async reload(clearSession = false, nextInstallationId = installationId) {
            lifecycle.dispose();
            if (clearSession) for (const key of Object.keys(session)) delete session[key];
            lifecycle = new HotelTabLifecycle(api, nextInstallationId); await lifecycle.ledger.ready; return lifecycle;
        },
        async operation(n = 1, provider: Provider = 'marriott'): Promise<OperationOwner> {
            await lifecycle.ledger.ready;
            const owner = {clientId: fixtureId(100), operationId: fixtureId(n), epoch: lifecycle.ledger.epoch!};
            await lifecycle.register(owner, provider, within()); return owner;
        },
    };
}
