// B3-U URL-lag fixture: one provider tab whose page `location.href`, Chrome `tab.url`,
// tab status, visible `pendingUrl` and Chrome documentId are separate, independently
// controlled values. The page rewrites its own URL with history.replaceState; Chrome
// keeps reporting its own URL until `publish()`. The executor is the production
// HotelPrimitives with the packaged injections (normal dispatch); every injected
// function runs from its serialized text in the page realm (a fresh JSDOM realm per
// Chrome document). Barriers run immediately before Chrome reads the tab and before an
// injected function runs. Rule 11: no Chrome, Keychain or real roots.
import {JSDOM} from 'jsdom';
import {webcrypto} from 'node:crypto';
import {bundledPrimitiveInjections} from './hotel-primitives.js';
import {HotelPrimitives, primitiveCapabilities} from '../../src/hotel/connector/primitives/executor.js';
import {bounds, type CapturedObservationPolicy, type Command, type Method, type Params, type OperationOwner} from '../../src/hotel/connector/contract.js';
import type {ExecutionContext} from '../../src/hotel/connector/transport/session.js';
import type {HotelBrowserApi, HotelScript} from '../../src/hotel/runtime.js';
import type {Provider} from '../../src/hotel/connector/policy-schema.js';
import {opaqueHandle, PrimitiveError} from '../../src/hotel/connector/primitives/common.js';

export type InjectedKind = 'document' | 'capture' | 'pin' | 'href' | 'same' | 'other';
export interface Injection {kind: InjectedKind; operation?: string; source?: string; documentId: string; ran: boolean}

export function lagFixture(options: {provider: Provider; href: string; html?: string; setup?: (win: JSDOM['window']) => void}) {
    const {provider} = options;
    let documentCount = 0;
    const realm = (url: string) => {
        const dom = new JSDOM(options.html ?? '<main><h1>Results</h1></main>', {url, runScripts: 'outside-only', pretendToBeVisual: true});
        const win = dom.window;
        Object.defineProperty(win, 'crypto', {value: {subtle: webcrypto.subtle, getRandomValues: webcrypto.getRandomValues.bind(webcrypto), randomUUID: webcrypto.randomUUID.bind(webcrypto)}});
        Object.assign(win, {TextEncoder, TextDecoder, AbortController, ReadableStream, Response, Request, Headers});
        win.HTMLElement.prototype.getClientRects = function() { return [{x: 0, y: 0, top: 0, left: 0, bottom: 20, right: 100, width: 100, height: 20}] as any; };
        options.setup?.(win);
        return {dom, id: 'chrome-document-' + ++documentCount, implementations: new Map<string, (...args: any[]) => any>()};
    };
    let page = realm(options.href);
    /** Chrome's own view of the tab; never derived from the page. */
    const chrome = {url: options.href as string | undefined, status: 'complete' as 'complete' | 'loading', pendingUrl: undefined as string | undefined};
    const barriers: {beforeTabsGet?: () => void; beforeInject?: (injection: Injection) => void} = {};
    const injections: Injection[] = [];
    let tabsGets = 0;
    const kindOf = (func: unknown): InjectedKind => {
        const i = bundledPrimitiveInjections;
        if (func === i.document[provider]) return 'document';
        if (func === i.capture[provider]) return 'capture';
        if (func === i.probes.pin) return 'pin';
        if (func === i.probes.href) return 'href';
        if (func === i.probes.same) return 'same';
        return 'other';
    };
    const executeScript = async <T>(script: HotelScript<T>) => {
        const request = (script.args?.[0] ?? {}) as {operation?: string; source?: string};
        const injection: Injection = {kind: kindOf(script.func), operation: typeof request === 'object' ? request.operation : undefined, source: typeof request === 'object' ? request.source : undefined, documentId: script.target.documentIds?.[0] ?? page.id, ran: false};
        injections.push(injection);
        // Real Chrome rejects a document the tab no longer shows, before running anything.
        if (script.target.documentIds && script.target.documentIds[0] !== page.id) throw new Error(`No document with id '${script.target.documentIds[0]}' in tab with id 5.`);
        barriers.beforeInject?.(injection);
        const current = page;
        const text = script.func.toString();
        let implementation = current.implementations.get(text);
        if (!implementation) { implementation = current.dom.window.eval('(' + text + ')') as (...args: any[]) => any; current.implementations.set(text, implementation); }
        injection.ran = true;
        const result = await implementation(...current.dom.window.JSON.parse(JSON.stringify(script.args)));
        return [{documentId: current.id, result: structuredClone(result) as T}];
    };
    const api = {tabs: {get: async () => { tabsGets++; barriers.beforeTabsGet?.(); return {id: 5, url: chrome.url, status: chrome.status, ...(chrome.pendingUrl ? {pendingUrl: chrome.pendingUrl} : {})}; }}, scripting: {executeScript}} as unknown as HotelBrowserApi;
    const owner = {clientId: '1'.repeat(32), operationId: '2'.repeat(32), epoch: '3'.repeat(32)} satisfies OperationOwner;
    const tab = opaqueHandle('tab');
    const captures = new Map<string, CapturedObservationPolicy>(), released: string[] = [];
    let captureBytes = 0;
    const context: ExecutionContext = {owner, provider, deadline: Date.now() + 60000, signal: new AbortController().signal,
        bindHandle: () => {}, capture: value => { captures.set(value.result.id, structuredClone(value)); captureBytes += new TextEncoder().encode(JSON.stringify(value)).length; },
        retainPrivateBytes: value => { if (value + captureBytes > bounds.operationBufferedBytes) throw new PrimitiveError('buffer-exhausted'); },
        releaseCaptures: ids => { released.push(...ids); }, report429: async () => {}};
    const primitive = new HotelPrimitives(api, {resolve: async (o, handle) => { if (JSON.stringify(o) !== JSON.stringify(owner) || handle.id !== tab.id) throw new PrimitiveError('ownership-mismatch'); return 5; }}, primitiveCapabilities, bundledPrimitiveInjections);
    const command = <M extends Method>(method: M, params: Params<M>, deadline = context.deadline): Command => ({protocol: 1, owner, requestId: opaqueHandle('node').id, method, params, deadline});
    return {
        primitive, context, tab, injections, captures, released, chrome, barriers,
        get win() { return page.dom.window; },
        get documentId() { return page.id; },
        get tabsGets() { return tabsGets; },
        execute: <M extends Method>(method: M, params: Params<M>, deadline?: number) => primitive.execute(command(method, params, deadline), {...context, ...(deadline ? {deadline} : {})}) as Promise<any>,
        /** The pin through documentForTab, which tab.state/tab.wait use (a refusal there is "no document"). */
        pin: () => primitive.documentForTab(tab, context),
        /** The page's own history.replaceState: Chrome's tab URL is unchanged. */
        rewrite: (next: string) => { page.dom.window.history.replaceState(null, '', next); },
        /** Chrome publishes the page's current URL. */
        publish: () => { chrome.url = page.dom.window.location.href; },
        /** A site navigation Chrome reports as pending (visible) or hides (foreign destination). */
        pending: (url: string, visible: boolean) => { chrome.status = 'loading'; chrome.pendingUrl = visible ? url : undefined; },
        /** The navigation commits: a new Chrome document (new realm) at `url`. */
        commit: (url: string) => { page.dom.window.close(); page = realm(url); chrome.url = url; chrome.pendingUrl = undefined; chrome.status = 'complete'; },
        /** The same URL, a new Chrome document. */
        replaceDocument: () => { const url = page.dom.window.location.href; page.dom.window.close(); page = realm(url); },
        close: () => page.dom.window.close(),
    };
}
