/** The shared Chrome event hub of one extension context (service worker or page).
 *
 * Flight and hotel code in one context all listen to the same Chrome
 * events. `sharedChrome` returns a view of the Chrome API in which every event is a hub
 * event: subscribers keep calling `addListener`/`removeListener` exactly as on Chrome,
 * while Chrome sees at most one listener per event at any time. The native listener is
 * added synchronously inside the first subscriber's `addListener` call, so a subscriber
 * registered at worker start is registered with Chrome at worker start; it is removed
 * when the last subscriber leaves (a `tabs.onUpdated` observer that ends no longer wakes
 * the worker). Every other call is delegated unchanged to the same Chrome namespace.
 *
 * Subscribers are isolated: a throwing subscriber is reported and the event still
 * reaches every other subscriber; removing one subscriber never affects another.
 * `runtime.onMessage` keeps its reply channel open when any subscriber returns `true`. */
import type {ChromeApi, ChromeEvent} from './api.js';

const views = new WeakMap<ChromeApi, ChromeApi>();
const sharedViews = new WeakSet<ChromeApi>();

function report(error: unknown): void {
    const global = globalThis as {reportError?: (error: unknown) => void};
    if (typeof global.reportError === 'function') global.reportError(error);
    else console.error(error);
}

function hubEvent<L extends (...args: any[]) => unknown>(source: () => ChromeEvent<L>): ChromeEvent<L> {
    const listeners = new Set<L>();
    const dispatch = ((...args: unknown[]) => {
        let keepOpen = false;
        for (const listener of [...listeners]) {
            // A subscriber removed by an earlier one in this dispatch is not called.
            if (!listeners.has(listener)) continue;
            try { if (listener(...args) === true) keepOpen = true; } catch (error) { report(error); }
        }
        return keepOpen ? true : undefined;
    }) as unknown as L;
    return {
        addListener(listener) {
            if (listeners.has(listener)) return;
            if (!listeners.size) source().addListener(dispatch);
            listeners.add(listener);
        },
        removeListener(listener) {
            if (!listeners.delete(listener)) return;
            if (!listeners.size) source().removeListener(dispatch);
        },
    };
}

/** The context's shared view of `api`; the same view for every call with the same `api`
 * (or with a view this function returned). */
export function sharedChrome(api: ChromeApi): ChromeApi {
    if (sharedViews.has(api)) return api;
    const existing = views.get(api);
    if (existing) return existing;
    const view: ChromeApi = {
        tabs: {
            create: options => api.tabs.create(options),
            update: (id, options) => api.tabs.update(id, options),
            get: id => api.tabs.get(id),
            query: options => api.tabs.query(options),
            remove: id => api.tabs.remove(id),
            getCurrent: () => api.tabs.getCurrent(),
            onCreated: hubEvent(() => api.tabs.onCreated),
            onUpdated: hubEvent(() => api.tabs.onUpdated),
            onRemoved: hubEvent(() => api.tabs.onRemoved),
            onActivated: hubEvent(() => api.tabs.onActivated),
            // Shared like the others: tab scopes move claims on it and executors rebind on it.
            onReplaced: hubEvent(() => api.tabs.onReplaced),
        },
        windows: {
            getAll: options => api.windows.getAll(options),
            getLastFocused: options => api.windows.getLastFocused(options),
            update: (id, options) => api.windows.update(id, options),
            create: options => api.windows.create(options),
        },
        scripting: {executeScript: options => api.scripting.executeScript(options)},
        debugger: {
            attach: (target, version) => api.debugger.attach(target, version),
            sendCommand: (target, method, params) => api.debugger.sendCommand(target, method, params),
            detach: target => api.debugger.detach(target),
            onDetach: hubEvent(() => api.debugger.onDetach),
        },
        permissions: {
            contains: options => api.permissions.contains(options),
            request: options => api.permissions.request(options),
        },
        storage: {
            local: {get: key => api.storage.local.get(key), set: items => api.storage.local.set(items), remove: key => api.storage.local.remove(key)},
            session: {get: key => api.storage.session.get(key), set: items => api.storage.session.set(items), remove: key => api.storage.session.remove(key)},
        },
        alarms: {
            get: name => api.alarms.get(name),
            create: (name, options) => api.alarms.create(name, options),
            clear: name => api.alarms.clear(name),
            onAlarm: hubEvent(() => api.alarms.onAlarm),
        },
        offscreen: {createDocument: options => api.offscreen.createDocument(options)},
        action: {
            setBadgeText: details => api.action.setBadgeText(details),
        },
        runtime: {
            get id() { return api.runtime.id; },
            getURL: path => api.runtime.getURL(path),
            getManifest: () => api.runtime.getManifest(),
            sendMessage: message => api.runtime.sendMessage(message),
            reload: () => api.runtime.reload(),
            getContexts: filter => api.runtime.getContexts(filter),
            onInstalled: hubEvent(() => api.runtime.onInstalled),
            onStartup: hubEvent(() => api.runtime.onStartup),
            onMessage: hubEvent(() => api.runtime.onMessage),
            onConnect: hubEvent(() => api.runtime.onConnect),
        },
    };
    views.set(api, view);
    sharedViews.add(view);
    return view;
}
