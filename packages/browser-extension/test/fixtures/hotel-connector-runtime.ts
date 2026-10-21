// R-compose harness: an entirely synthetic Chrome for the composed 1.0 worker
// runtime, plus a temporary connection root (v2 record and signed discovery) for
// the fixture CLI host. Provider pages are JSDOM documents; executeScript runs only
// the supplied function's serialized text in that page realm, as Chrome does.
// No Chrome, Keychain, real roots or everyday state are used.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import {generateKeyPairSync, webcrypto} from 'node:crypto';
import {JSDOM} from 'jsdom';
import {WebSocket} from 'ws';
import {extensionId as extensionIdOf, type Connection} from '../../src/install.js';
import {installationStorageKey} from '../../src/hotel/installation.js';
import type {HotelMessageListener, HotelSender, HotelTab} from '../../src/hotel/runtime.js';
import type {IngressPort} from '../../src/hotel/connector/credentials/installation-ingress.js';
import type {RuntimeApi} from '../../src/hotel/connector/runtime/api.js';
import {connectorHello, composedCapabilities} from '../../src/hotel/connector/runtime/hello.js';
import {encodeTransportConfiguration} from '../../src/hotel/connector/runtime/configuration.js';
import {randomHex, type ClientHello, type Discovery} from '../../src/hotel/connector/transport/wire.js';
import {connectorSidecarName, signConnectorDiscovery} from '../../../hotel-harness/src/connector/client-discovery.js';

export const allCapabilitiesHello = (): ClientHello => ({clientId: randomHex(), logicVersion: '1.0.0', protocols: [{major: 1, minMinor: 0, maxMinor: 0}], requiredCapabilities: [...composedCapabilities]});
export interface ScriptRecord {tabId: number; world: string; func: (...args: any[]) => unknown; text: string; frameIds?: number[]; documentIds?: string[]; args: unknown[]}

/** A provider page for a URL (JSDOM HTML), or undefined for a blank page. */
export type Pages = (url: string) => string | undefined;
/** `toRealm` re-creates every value Chrome hands the worker in the worker's own realm
 * (a vm realm evaluating the built worker.js); the default is the test realm. */
export interface ChromeMockOptions {extensionId: string; pages?: Pages; /** Navigation commit delay (default 15 ms). */ navigationMs?: number; /** Host-permitted origins (manifest host_permissions). */ hostPermitted?: string[]; toRealm?<T>(value: T): T; /** Throw to make Chrome reject an injection. */ beforeScript?(script: {world: string; args: unknown[]}): void;
    /** Heavy pages: the navigation commits and its document exists, but Chrome keeps the tab
     * status `loading` (optional resources stream) while `document.readyState` is `interactive`,
     * until `finishLoading`. */ heldLoading?(url: string): boolean;
    /** Set false to model a Chrome without runtime.getContexts (default: present). */ extensionContexts?: boolean;
    /** 2.10.1: a slow (or never-settling) renderer. The injection is recorded as attempted, then
     * waits for the returned promise before Chrome runs it; Chrome never cancels it. */ scriptDelay?(script: {world: string; func: (...args: any[]) => unknown; args: unknown[]; frameIds?: number[]; documentIds?: string[]}): Promise<void> | void;
    /** Commit every navigation synchronously, inside tabs.create/tabs.update (default: after navigationMs). */ syncCommit?: boolean}

export function chromeMock(options: ChromeMockOptions) {
    const {extensionId} = options;
    const hostPermitted = options.hostPermitted ?? ['https://www.hilton.com', 'https://www.ihg.com', 'https://www.marriott.com', 'http://127.0.0.1'];
    const realm = <T>(value: T): T => value === undefined ? value : options.toRealm ? options.toRealm(value) : value;
    const origin = 'chrome-extension://' + extensionId;
    const local: Record<string, unknown> = {}, session: Record<string, unknown> = {};
    const tabs = new Map<number, HotelTab>(), documents = new Map<number, {dom: JSDOM; id: string; implementations: Map<string, (...args: any[]) => any>; ready?: DocumentReadyState}>();
    const listeners = {message: new Set<HotelMessageListener>(), connect: new Set<(port: IngressPort) => void>(), installed: new Set<() => void>(), startup: new Set<() => void>(),
        alarm: new Set<(alarm: {name: string}) => void>(), created: new Set<(tab: HotelTab) => void>(), removed: new Set<(id: number) => void>()};
    // `scripts` records every attempted injection; `executed` only those Chrome actually ran.
    const scripts: ScriptRecord[] = [], executed: ScriptRecord[] = [], alarms = new Map<string, unknown>();
    let nextTab = 20, nextDocument = 1;
    const page = (id: number, url: string, ready?: DocumentReadyState) => {
        documents.get(id)?.dom.window.close(); documents.delete(id);
        let html: string | undefined;
        try { html = new URL(url).protocol === 'https:' ? options.pages?.(url) : undefined; } catch { html = undefined; }
        if (html === undefined) return;
        const dom = new JSDOM(html, {url, runScripts: 'outside-only', pretendToBeVisual: true});
        const win = dom.window;
        Object.defineProperty(win, 'crypto', {value: {subtle: webcrypto.subtle, getRandomValues: webcrypto.getRandomValues.bind(webcrypto), randomUUID: webcrypto.randomUUID.bind(webcrypto)}});
        Object.assign(win, {TextEncoder, TextDecoder, AbortController, ReadableStream, Response, Request, Headers});
        win.HTMLElement.prototype.getClientRects = function() { return [{x: 0, y: 0, top: 0, left: 0, bottom: 20, right: 100, width: 100, height: 20}] as any; };
        const entry: {dom: JSDOM; id: string; implementations: Map<string, (...args: any[]) => any>; ready?: DocumentReadyState} = {dom, id: 'chrome-document-' + nextDocument++, implementations: new Map(), ready};
        // A held document reports its own readyState, independent of the tab status.
        if (ready) Object.defineProperty(win.document, 'readyState', {configurable: true, get: () => entry.ready});
        documents.set(id, entry);
        for (const fn of pageListeners) fn(id, url);
    };
    const absent = (id: number) => Error(`No tab with id: ${id}.`);
    // Like real Chrome without the tabs permission: a URL is visible only for host-permitted
    // origins (extension pages are hidden), url is "" while a navigation is pending, and the
    // page (and so the route) exists only once the navigation is complete.
    const pending = new Set<number>();
    const pageListeners = new Set<(id: number, url: string) => void>();
    const visible = (url: string | undefined) => {
        try { return url !== undefined && hostPermitted.includes(new URL(url).origin) ? url : undefined; } catch { return undefined; }
    };
    // While a navigation is pending, url is the committed page's visible URL: undefined for the
    // hidden staging page, "" for a tab with no committed page yet.
    const committed = new Map<number, string>();
    const view = (tab: HotelTab): HotelTab => pending.has(tab.id!) ? {...tab, url: committed.has(tab.id!) ? visible(committed.get(tab.id!)) : '', pendingUrl: visible(tab.url), status: 'loading'} : {...tab, url: visible(tab.url)};
    // Like Chrome, the outgoing document stays current (scripts still run in it) until the
    // navigation commits; only the commit replaces it.
    const commits = new Map<number, () => void>();
    const navigate = (tab: HotelTab, hold = false) => {
        pending.add(tab.id!); tab.status = 'loading';
        const target = tab.url;
        const commit = () => {
            commits.delete(tab.id!);
            if (!tabs.has(tab.id!) || tab.url !== target) return;
            const held = options.heldLoading?.(target!) === true;
            pending.delete(tab.id!); committed.set(tab.id!, target!); tab.status = held ? 'loading' : 'complete'; page(tab.id!, target!, held ? 'interactive' : undefined);
        };
        if (hold) commits.set(tab.id!, commit);
        else if (options.syncCommit) commit();
        else setTimeout(commit, options.navigationMs ?? 15);
    };
    const windows = [{id: 1, type: 'normal'}], focused: number[] = [];
    const api = {
        storage: {
            local: {
                get: async (key: string) => realm(Object.hasOwn(local, key) ? structuredClone({[key]: local[key]}) : {}),
                set: async (value: Record<string, unknown>) => { Object.assign(local, structuredClone(value)); },
                remove: async (key: string) => { delete local[key]; },
            },
            session: {
                get: async (key: string) => realm(Object.hasOwn(session, key) ? structuredClone({[key]: session[key]}) : {}),
                set: async (value: Record<string, unknown>) => { Object.assign(session, structuredClone(value)); },
            },
        },
        permissions: {contains: async () => true},
        windows: {getAll: async () => realm(windows.map(w => ({...w}))), update: async (id: number) => { focused.push(id); return realm({}); },
            create: async (value: {url: string}): Promise<{id: number; type: string; tabs: HotelTab[]}> => {
                const window = {id: windows.length + 1, type: 'normal'}; windows.push(window);
                return realm({...window, tabs: [await api.tabs.create({windowId: window.id, url: value.url, active: true})]});
            }},
        tabs: {
            onCreated: {addListener: (fn: (tab: HotelTab) => void) => { listeners.created.add(fn); }, removeListener: (fn: (tab: HotelTab) => void) => { listeners.created.delete(fn); }},
            onRemoved: {addListener: (fn: (id: number) => void) => { listeners.removed.add(fn); }, removeListener: (fn: (id: number) => void) => { listeners.removed.delete(fn); }},
            create: async (value: {windowId: number; url: string; active: boolean}) => {
                const tab: HotelTab = {id: nextTab++, windowId: value.windowId, url: value.url, status: 'loading', active: value.active};
                tabs.set(tab.id!, tab); navigate(tab);
                for (const fn of listeners.created) fn(realm(view(tab)));
                return realm(view(tab));
            },
            update: async (id: number, value: {url?: string; active?: true}) => {
                const tab = tabs.get(id); if (!tab) throw absent(id);
                if (value.url !== undefined) { tab.url = value.url; navigate(tab); }
                if (value.active) tab.active = true;
                return realm(view(tab));
            },
            query: async () => realm([...tabs.values()].map(view)),
            get: async (id: number) => { const tab = tabs.get(id); if (!tab) throw absent(id); return realm(view(tab)); },
            remove: async (id: number) => { if (!tabs.delete(id)) throw absent(id); documents.get(id)?.dom.window.close(); documents.delete(id); for (const fn of listeners.removed) fn(id); },
        },
        scripting: {
            executeScript: async (script: {target: {tabId: number; documentIds?: string[]; frameIds?: number[]}; world: string; func: (...args: any[]) => any; args: unknown[]}) => {
                const text = Function.prototype.toString.call(script.func);
                // Real Chrome refuses arguments it cannot serialize, such as undefined.
                if ((script.args ?? []).some(arg => arg === undefined)) throw new Error('Error in invocation of scripting.executeScript: Value is unserializable.');
                options.beforeScript?.(script);
                const record: ScriptRecord = {tabId: script.target.tabId, world: script.world, func: script.func, text, frameIds: script.target.frameIds, documentIds: script.target.documentIds, args: script.args};
                scripts.push(record);
                if (options.scriptDelay) await options.scriptDelay({world: script.world, func: script.func, args: script.args, frameIds: script.target.frameIds, documentIds: script.target.documentIds});
                if (!tabs.has(script.target.tabId)) throw absent(script.target.tabId);
                const current = documents.get(script.target.tabId);
                // Real Chrome rejects a document the tab no longer shows, before running anything.
                if (script.target.documentIds && script.target.documentIds[0] !== current?.id) throw new Error(`No document with id '${script.target.documentIds[0]}' in tab with id ${script.target.tabId}.`);
                if (!current) return [];
                executed.push(record);
                let implementation = current.implementations.get(text);
                if (!implementation) { implementation = current.dom.window.eval('(' + text + ')') as (...args: any[]) => any; current.implementations.set(text, implementation); }
                const args = current.dom.window.JSON.parse(JSON.stringify(script.args));
                const result = await implementation(...args);
                return realm([{documentId: current.id, result: result === undefined ? undefined : structuredClone(result)}]);
            },
        },
        runtime: {
            id: extensionId,
            getURL: (file: string) => origin + '/' + file,
            onMessage: {addListener: (fn: HotelMessageListener) => { listeners.message.add(fn); }, removeListener: (fn: HotelMessageListener) => { listeners.message.delete(fn); }},
            onConnect: {addListener: (fn: (port: IngressPort) => void) => { listeners.connect.add(fn); }},
            onInstalled: {addListener: (fn: () => void) => { listeners.installed.add(fn); }},
            onStartup: {addListener: (fn: () => void) => { listeners.startup.add(fn); }},
            // Like Chrome (116+, no permission): the extension's own documents, here its tab pages.
            // A tab's context is its committed top document; a pending navigation keeps the
            // outgoing document, and a tab with nothing committed yet has none.
            ...options.extensionContexts === false ? {} : {getContexts: async (filter: {contextTypes?: string[]; tabIds?: number[]; documentUrls?: string[]}) => realm([...tabs.keys()]
                .filter(id => committed.get(id)?.startsWith(origin + '/') && (!filter.contextTypes || filter.contextTypes.includes('TAB')) && (!filter.tabIds || filter.tabIds.includes(id)) && (!filter.documentUrls || filter.documentUrls.includes(committed.get(id)!)))
                .map(id => ({contextType: 'TAB', tabId: id, frameId: 0, documentUrl: committed.get(id)!})))},
        },
        alarms: {
            get: async (name: string) => realm(alarms.get(name)),
            create: async (name: string, value: {periodInMinutes: number}) => { alarms.set(name, value); },
            onAlarm: {addListener: (fn: (alarm: {name: string}) => void) => { listeners.alarm.add(fn); }},
        },
    } satisfies RuntimeApi;
    /** Deliver a runtime message from an extension page (sender built from the tab), returning the reply. */
    const message = (value: unknown, sender: HotelSender): Promise<unknown> => new Promise(resolve => {
        let replied = false;
        for (const fn of listeners.message) fn(realm(value), realm(sender), reply => { replied = true; resolve(reply); });
        if (!replied) setTimeout(() => resolve(undefined), 20);
    });
    return {api, local, session, tabs, focused, documents, listeners, scripts, executed, alarms, message,
        /** Browser restart with session restore: storage.session is gone, every tab is restored
         * with the same page but a NEW document identity, optionally under a new tab ID. An
         * extension self-reload, by contrast, only clears storage.session and keeps documents. */
        restore: (remap: Record<number, number> = {}) => {
            for (const key of Object.keys(session)) delete session[key];
            const restored = [...tabs.values()].map(tab => ({tab, document: documents.get(tab.id!)}));
            tabs.clear(); documents.clear();
            for (const {tab, document} of restored) {
                const id = remap[tab.id!] ?? tab.id!;
                if (committed.has(tab.id!)) { const url = committed.get(tab.id!)!; committed.delete(tab.id!); committed.set(id, url); }
                tabs.set(id, {...tab, id});
                if (document) documents.set(id, {...document, id: 'chrome-document-' + nextDocument++, implementations: new Map()});
            }
        },
        /** Called when a navigation commits and its page document exists (fixture page scripts attach here). */
        onPage: (fn: (id: number, url: string) => void) => { pageListeners.add(fn); },
        /** The tab showing the extension page `file`, if any. */
        pageTab: (file: string) => [...tabs.values()].find(tab => tab.url?.startsWith(origin + '/' + file)),
        sender: (tab: HotelTab, documentId = 'extension-document'): HotelSender => ({id: extensionId, url: tab.url, origin, frameId: 0, documentId, tab: {id: tab.id}}),
        /** A site-directed navigation that stays pending until `commit`: the outgoing
         * document stays current; a destination outside the host permissions is hidden
         * (no pendingUrl) while the committed URL stays visible. */
        navigatePending: (id: number, url: string) => { const tab = tabs.get(id)!; tab.url = url; navigate(tab, true); },
        commit: (id: number) => commits.get(id)?.(),
        /** A held document's own readyState (the tab status is unchanged). */
        setReady: (id: number, ready: DocumentReadyState) => { documents.get(id)!.ready = ready; },
        /** A held load finishes: the same document (same documentId) reaches complete. */
        finishLoading: (id: number) => { const document = documents.get(id); if (document?.ready) document.ready = 'complete'; tabs.get(id)!.status = 'complete'; },
        /** The committed page is replaced at the same URL while the tab keeps loading:
         * a new document (new documentId) whose readyState starts at `loading`. */
        replaceDocument: (id: number) => { const tab = tabs.get(id)!; tab.status = 'loading'; page(id, committed.get(id)!, 'loading'); },
        /** Simulate the human closing a tab. */
        close: async (id: number) => { await api.tabs.remove(id); },
        dispose: () => { for (const {dom} of documents.values()) dom.window.close(); documents.clear(); },
    };
}

export async function freePorts(count = 9): Promise<number[]> {
    const servers: net.Server[] = [];
    try {
        const result: number[] = [];
        for (let i = 0; i < count; i++) {
            const server = net.createServer(); servers.push(server);
            await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
            result.push((server.address() as net.AddressInfo).port);
        }
        return result;
    } finally { await Promise.all(servers.map(s => new Promise<void>(resolve => s.close(() => resolve())))); }
}

/** A temporary connection root as the deliberate installer leaves it: the v2 record and
 * the signed discovery whose connector hello is the composed hello of `build`. */
export async function connectionRoot(build: string, installationId = randomHex(32)) {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'hotel-runtime-')));
    fs.chmodSync(root, 0o700); fs.mkdirSync(path.join(root, 'extension'), {mode: 0o700});
    const publicKey = generateKeyPairSync('rsa', {modulusLength: 2048}).publicKey.export({type: 'spki', format: 'der'}).toString('base64');
    const ports = await freePorts();
    const connection: Connection = {version: 2, port: ports[8]!, token: randomHex(32), publicKey, extensionId: extensionIdOf(publicKey), extensionDirectory: 'extension'};
    const discovery: Discovery = {version: 1, generation: randomHex(), installationId, extensionId: connection.extensionId, legacyPort: connection.port,
        ordinaryPorts: ports.slice(0, 8), credentialPort: connection.port, connector: connectorHello(build)};
    fs.writeFileSync(path.join(root, 'connection.json'), JSON.stringify(connection) + '\n', {mode: 0o600});
    fs.writeFileSync(path.join(root, connectorSidecarName), JSON.stringify(await signConnectorDiscovery(discovery, connection)), {mode: 0o600});
    return {root, connection, discovery, installationId, configuration: encodeTransportConfiguration(discovery, connection.token),
        storage: {[installationStorageKey]: installationId} as Record<string, unknown>,
        /** A socket factory as Chrome connects: exact extension Origin. */
        socketFactory: (url: string) => new WebSocket(url, {origin: 'chrome-extension://' + connection.extensionId}) as unknown as globalThis.WebSocket,
        cleanup: () => fs.rmSync(root, {recursive: true, force: true})};
}
