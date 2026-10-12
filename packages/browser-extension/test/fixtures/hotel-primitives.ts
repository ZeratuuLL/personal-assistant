import {JSDOM} from 'jsdom';
import {webcrypto} from 'node:crypto';
import {generate, staleFiles} from '../../generate-hotel-primitives.mjs';
import {observeBundledInjections, injectionsFrom} from './hotel-bundled-primitives.js';
import {HotelPrimitives, primitiveCapabilities} from '../../src/hotel/connector/primitives/executor.js';
import {bounds, extendedCapabilities, type CapturedObservationPolicy, type Command, type Handle, type Method, type Params, type OperationOwner} from '../../src/hotel/connector/contract.js';
import type {ExecutionContext} from '../../src/hotel/connector/transport/session.js';
import type {HotelBrowserApi, HotelScript} from '../../src/hotel/runtime.js';
import type {HotelTabLifecycle} from '../../src/hotel/tab-lifecycle.js';
import type {Provider} from '../../src/hotel/connector/policy-schema.js';
import {opaqueHandle, PrimitiveError} from '../../src/hotel/connector/primitives/common.js';
import {fixtureTracer, traceDispatch} from './hotel-injection-trace.js';

// The executor injects the generated functions (primitives/generated/). A
// focused run must not silently exercise text generated from older sources.
const stale = staleFiles(generate({verify: false}));
if (stale.length) throw new Error(`generated hotel primitives are stale (${stale.join(', ')}); run: node packages/browser-extension/generate-hotel-primitives.mjs`);
// Ruling 4: acceptance fixtures run the exact functions the production-option
// executor bundle supplies to executeScript (observed through its own dispatch),
// never separately serialized source or the generated-source functions.
const bundled = await observeBundledInjections();
export const bundledPrimitiveRecords = bundled.records;
export const bundledPrimitiveInjections = injectionsFrom(bundled.records, bundled.mapping);
// Opt-in differential trace (HOTEL_INJECTION_TRACE; off by default, then a no-op).
traceDispatch(bundled.records);
export const salt = 'a'.repeat(64);
export const searchURL = 'https://www.marriott.com/search/findHotels.mi?destinationAddress.destination=Miami&fromDate=2026-11-23&toDate=2026-11-25&numAdultsPerRoom=2&roomCount=1';
export const searchForm = `<form id="hotel-search" action="/search/findHotels.mi"><label for="destination">Destination</label><input type="text" id="destination" name="destination" value="Miami"><input type="text" role="textbox" readonly aria-label="Dates" value="2026-11-23 to 2026-11-25"><input type="text" role="textbox" readonly aria-label="Rooms &amp; Guests" value="1 Room, 2 Adults"><button type="submit">Find Hotels</button></form>`;
export const catalogHTML = searchForm + '<div class="results-summary">2 hotels sorted by distance</div><div class="property-card" data-marsha="MIAAA"><h2>Public Miami Hotel</h2><span class="price">USD 125</span></div>';
export function primitiveFixture(options: {html?: string; href?: string; provider?: Provider; extended?: boolean; navigate?: HotelTabLifecycle['navigateRegistered']} = {}) {
    const dom = new JSDOM(options.html ?? catalogHTML, {url: options.href ?? searchURL, runScripts: 'outside-only', pretendToBeVisual: true});
    return attachPrimitiveFixture(dom, {...options,preserveLayout:false});
}
/** Attach to a fresh original provider fixture without replacing its layout,
 * accessors, event listeners, node identity, or clock. */
export function attachPrimitiveFixture(dom:JSDOM,options:{provider?:Provider;extended?:boolean;navigate?:HotelTabLifecycle['navigateRegistered'];preserveLayout?:boolean}={preserveLayout:true}) {
    const win = dom.window;
    Object.defineProperty(win, 'crypto', {value: {subtle: webcrypto.subtle, getRandomValues: webcrypto.getRandomValues.bind(webcrypto), randomUUID: webcrypto.randomUUID.bind(webcrypto)}});
    for(const [key,value]of Object.entries({TextEncoder,TextDecoder,AbortController,ReadableStream,Response,Request,Headers})) {
        // Original provider fixtures may deliberately install native constructors
        // as non-writable/non-configurable own data. Preserve that exact boundary.
        const descriptor=Object.getOwnPropertyDescriptor(win,key);
        if(descriptor&&'value'in descriptor&&descriptor.value===value)continue;
        Object.assign(win,{[key]:value});
    }
    if(options.preserveLayout===false)win.HTMLElement.prototype.getClientRects = function() { return [{x: 0, y: 0, top: 0, left: 0, bottom: 20, right: 100, width: 100, height: 20}] as any; };
    const scrolls: unknown[] = []; win.scrollBy = ((value: unknown) => { scrolls.push(value); }) as typeof win.scrollBy;
    const tracer = fixtureTracer(win, bundledPrimitiveInjections as any); tracer?.window(win);
    // Chrome receives only func.toString(); evaluate exactly that text in the
    // page realm (once per distinct text, so page-realm identity is stable).
    const implementations = new Map<string, (...args: any[]) => any>();
    const owner = {clientId: '1'.repeat(32), operationId: '2'.repeat(32), epoch: '3'.repeat(32)} satisfies OperationOwner;
    const tab = opaqueHandle('tab'); let chromeDocument = 'chrome-document-one', rawPrivateBytes = 0, captureBytes = 0, injections = 0, throttles = 0;
    const tabIds = new Map([[tab.id, 5]]);
    const bindings = new Map<string, unknown>(), captures = new Map<string, CapturedObservationPolicy>();
    const controller = new AbortController();
    const context: ExecutionContext = {owner, provider: options.provider ?? 'marriott', deadline: Date.now() + 60000, signal: controller.signal,
        bindHandle: value => { bindings.set(value.handle.id, value); }, capture: value => { captures.set(value.result.id, structuredClone(value)); captureBytes += new TextEncoder().encode(JSON.stringify(value)).length; },
        retainPrivateBytes: value => { if (value + captureBytes > bounds.operationBufferedBytes) throw new PrimitiveError('buffer-exhausted'); rawPrivateBytes = value; },
        report429: async () => { throttles++; }};
    tracer?.context(context as any);
    const executeScript = async <T>(script: HotelScript<T>) => {
        injections++;
        if (script.target.documentIds && script.target.documentIds[0] !== chromeDocument) return [];
        const text = script.func.toString();
        let implementation = implementations.get(text);
        if (!implementation) {
            // tsx keepNames output (__name) would not exist in a fresh Chrome world.
            if (/\b__name\b/.test(text)) throw new Error('injected function is not self-contained: ' + script.func.name);
            implementation = win.eval('(' + text + ')') as (...args: any[]) => any; implementations.set(text, implementation);
        }
        // Chrome serializes both directions; no Node prototypes/closures survive.
        const args = win.JSON.parse(JSON.stringify(script.args));
        const result = await implementation(...args);
        return [{documentId: chromeDocument, result: structuredClone(result) as T}];
    };
    const api = {tabs: {get: async () => ({id: 5, url: win.location.href})}, scripting: {executeScript: tracer ? tracer.executeScript(executeScript) : executeScript}} as unknown as HotelBrowserApi;
    const navigate = options.navigate && tracer ? tracer.navigate(options.navigate) : options.navigate;
    const primitive = new HotelPrimitives(api, {...(navigate ? {navigateRegistered:navigate} : {}),resolve: async (o, handle) => { if (JSON.stringify(o) !== JSON.stringify(owner) || !tabIds.has(handle.id)) throw new PrimitiveError('ownership-mismatch'); return tabIds.get(handle.id)!; }}, options.extended ? [...primitiveCapabilities, ...extendedCapabilities] : primitiveCapabilities, bundledPrimitiveInjections);
    tracer?.primitive(primitive as any);
    const command = <M extends Method>(method: M, params: Params<M>, timeoutMs?: number): Command => ({protocol: 1, owner, requestId: opaqueHandle('node').id, method, params, deadline: context.deadline, ...(timeoutMs === undefined ? {} : {timeoutMs})});
    const execute = <M extends Method>(method: M, params: Params<M>, timeoutMs?: number) => primitive.execute(command(method, params, timeoutMs), context) as Promise<any>;
    return {dom, win, primitive, context, tab, api, command, execute, bindings, captures, scrolls, controller,
        setEpoch: (epoch: string) => { owner.epoch = epoch; },
        addTab: () => { const extra = opaqueHandle('tab'); tabIds.set(extra.id, 5 + tabIds.size); return extra; },
        pin: () => primitive.documentForTab(tab, context), replaceDocument: () => { chromeDocument = 'chrome-document-two'; },
        get injections() { return injections; }, get bytes() { return rawPrivateBytes + captureBytes; }, get throttles() { return throttles; }, close: () => dom.window.close()};
}
export const actionId = () => opaqueHandle('node').id;
export const nodeFrom = (result: any): Handle & {kind: 'node'} => { if (!result.rows[0]?.node) throw new Error('fixture expected authorized node: ' + JSON.stringify(result)); return result.rows[0].node; };
