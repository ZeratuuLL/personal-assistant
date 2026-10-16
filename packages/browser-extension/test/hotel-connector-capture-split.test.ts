// C1b-4 (map 3.3/3.4, disposition C1b-3-1): the capture primitive is split into
// capture-core.ts and capture/{hilton,ihg,marriott}.ts and injected as one
// generated all-provider dispatcher; the Hilton login observer moved verbatim
// into capture/hilton.ts behind the network-page.ts facade.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {JSDOM} from 'jsdom';
import {generate, manifest, packageDirectory} from '../generate-hotel-primitives.mjs';
import {serializeHotelPage} from './fixtures/hotel-page.js';
import {hotelNetworkObservation as facadeObserver} from '../src/hotel/connector/primitives/network-page.js';
import {hotelNetworkObservation as laneObserver, hiltonCapture} from '../src/hotel/connector/primitives/capture/hilton.js';
import {ihgCapture} from '../src/hotel/connector/primitives/capture/ihg.js';
import {marriottCapture} from '../src/hotel/connector/primitives/capture/marriott.js';
import type {CaptureContext} from '../src/hotel/connector/primitives/capture-core.js';
import {origins, providers, type Provider} from '../src/hotel/connector/policy-schema.js';

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
const generated = generate({verify: true});
const captureText = generated.entries.captureHotelRead!.text;
type Dispatch = {core: {source: string; export: string}; dispatch: {select: string; providers: Record<Provider, {origin: string; part: {source: string; export: string}}>}};
const spec = manifest.capture.entries.captureHotelRead as unknown as Dispatch;
const hookKeys = ['afterFetch', 'headerFacts', 'negativeForm', 'prepareFetch', 'readContinuity', 'renderedSelector', 'responseFacts', 'rootCheck', 'sdk', 'statusOnlyCompleteness'];

/** A page realm at `href` that runs a capture entry text exactly as the fixture does (window.eval of the text). */
function page(href: string, html = '<p>public</p>') {
    const dom = new JSDOM(`<!doctype html><html><head><title>t</title></head><body>${html}</body></html>`, {url: href, runScripts: 'outside-only'});
    Object.assign(dom.window, {TextEncoder, TextDecoder});
    dom.window.HTMLElement.prototype.getClientRects = function () { return [{width: 1, height: 1}] as unknown as DOMRectList; };
    return {dom, win: dom.window as unknown as Window & typeof globalThis & Record<string, any>, run: (text: string, request: Record<string, unknown>) => (dom.window.eval('(' + text + ')') as (r: unknown) => Promise<any>)(request)};
}
const request = (href: string, origin: string, source: string) => ({href, origin, source, deadline: Date.now() + 5000});

/** The real dispatcher regenerated with each provider function recording its own invocation (verify off: test-only global). */
function tracked(): string {
    const overrides: Record<string, string> = {};
    for (const provider of providers) {
        const {source, export: name} = spec.dispatch.providers[provider].part, text = fs.readFileSync(path.join(packageDirectory, source), 'utf8');
        const head = `export function ${name}(ctx: CaptureContext): CaptureHooks {`;
        assert.equal(text.split(head).length, 2, name);
        overrides[source] = text.replace(head, `${head} ((globalThis as any).__providerCalls ??= []).push(${JSON.stringify(provider)});`);
    }
    const text = generate({kinds: {capture: manifest.capture} as any, verify: false, overrides}).entries.captureHotelRead!.text;
    assert.notEqual(text, captureText);
    return text;
}

test('the capture dispatcher embeds one core and the three lanes, and selects exactly one by exact registered origin', () => {
    assert.equal(spec.dispatch.select, 'request.origin');
    assert.deepEqual(Object.keys(spec.dispatch.providers), [...providers]);
    for (const provider of providers) assert.equal(spec.dispatch.providers[provider].origin, origins[provider], provider);
    assert.equal(spec.core.source, 'src/hotel/connector/primitives/capture-core.ts');
    for (const provider of providers) {
        assert.equal(spec.dispatch.providers[provider].part.source, `src/hotel/connector/primitives/capture/${provider}.ts`);
        assert.equal(captureText.split(`const ${provider} = (function ${provider}Capture(ctx) {`).length, 2, `${provider} lane embedded once`);
    }
    assert.equal(captureText.split('const core = (async function captureHotelCore(').length, 2, 'core embedded once');
    // Only the final call reaches any provider part, and only the one whose origin matches exactly.
    assert.match(captureText, /\n {4}return core\(request, request\.origin === "https:\/\/www\.hilton\.com" \? hilton : request\.origin === "https:\/\/www\.ihg\.com" \? ihg : request\.origin === "https:\/\/www\.marriott\.com" \? marriott : null, captureHotelRead\);\n {2}\}$/);
    // The core's no-provider hooks name every hook key as an own property.
    const none = /const none = \{([^}]*)\};/.exec(captureText)![1]!;
    assert.deepEqual(none.split(',').map(entry => entry.trim().split(':')[0]).sort(), hookKeys);
});

test('per invocation only the selected provider function runs; cross-provider sources, foreign and unknown origins are refused', async t => {
    const text = tracked();
    const sources: Record<Provider, string> = {hilton: 'hilton.configuration', ihg: 'ihg.configuration', marriott: 'marriott.session'};
    const pages: Record<Provider, string> = {hilton: 'https://www.hilton.com/en/', ihg: 'https://www.ihg.com/hotels/us/en/reservation', marriott: 'https://www.marriott.com/'};
    for (const provider of providers) for (const other of providers) {
        const p = page(pages[provider]); t.after(() => p.dom.window.close());
        const reply = await p.run(text, request(pages[provider], origins[provider], sources[other]));
        assert.deepEqual([...(p.win.__providerCalls ?? [])], [provider], `${provider} page, ${other} source: exactly the selected provider ran`);
        if (other !== provider || provider === 'marriott') assert.deepEqual({...reply}, {ok: false, code: 'unauthorized-endpoint'}, `${provider} page, ${other} source`);
        else assert.equal(reply.ok, true, provider);
    }
    // A request origin that differs from the page is refused by the pin check, as before the split.
    const foreign = page(pages.hilton); t.after(() => foreign.dom.window.close());
    assert.deepEqual({...await foreign.run(text, request(pages.hilton, origins.ihg, 'ihg.configuration'))}, {ok: false, code: 'unauthorized-origin'});
    // Unknown or near-miss origins select no provider: no provider function runs.
    for (const [href, origin] of [['https://www.example.com/', 'https://www.example.com'], ['https://www.hilton.com/en/', 'https://www.hilton.com/'], ['https://www.hilton.com/en/', 'http://www.hilton.com'], ['https://www.hilton.com/en/', 'https://WWW.hilton.com']] as const) {
        const p = page(href); t.after(() => p.dom.window.close());
        assert.deepEqual({...await p.run(text, request(href, origin, 'hilton.configuration'))}, {ok: false, code: 'unauthorized-origin'}, origin);
        assert.equal(p.win.__providerCalls, undefined, `${origin}: no provider ran`);
    }
    // Even a page whose own origin is unregistered and equals the request origin is refused.
    const unknown = page('https://www.example.com/');
    t.after(() => unknown.dom.window.close());
    assert.deepEqual({...await unknown.run(captureText, request('https://www.example.com/', 'https://www.example.com', 'hilton.configuration'))}, {ok: false, code: 'unauthorized-origin'});
});

test('provider hooks are own properties: page-realm Object.prototype hooks never run in the MAIN-world dispatcher', async t => {
    const stub = {request: request('https://www.hilton.com/', origins.hilton, 'hilton.configuration')} as unknown as CaptureContext;
    for (const [name, provider] of [['hilton', hiltonCapture], ['ihg', ihgCapture], ['marriott', marriottCapture]] as const) {
        const hooks = provider({...stub, own: () => undefined, path: () => undefined} as unknown as CaptureContext);
        assert.deepEqual(Object.keys(hooks).sort(), hookKeys, name);
    }
    const polluted = (p: ReturnType<typeof page>) => p.win.eval(`for (const key of ${JSON.stringify(hookKeys)}) Object.defineProperty(Object.prototype, key, {configurable: true, get() { (globalThis.__polluted ??= []).push(key); return () => ({run() { globalThis.__ran = true; }, after: undefined}); }});`);
    const cases: [string, string, string, unknown][] = [
        ['https://www.marriott.com/', origins.marriott, 'hilton.configuration', {ok: false, code: 'unauthorized-endpoint'}],
        ['https://www.marriott.com/', origins.marriott, 'ihg.account', {ok: false, code: 'unauthorized-endpoint'}],
        ['https://www.hilton.com/en/', origins.hilton, 'hilton.native-metadata', true],
        ['https://www.ihg.com/hotels/us/en/reservation', origins.ihg, 'ihg.account', true],
    ];
    for (const [href, origin, source, expected] of cases) {
        const p = page(href, '<header><a class="login-signin" href="/x">Sign In</a></header>'); t.after(() => p.dom.window.close());
        if (source === 'ihg.account') p.win.gigya = {accounts: {getAccountInfo: (options: {callback: (raw: unknown) => void}) => options.callback({UID: 'u', isRegistered: true, errorCode: 0})}};
        polluted(p);
        const reply = await p.run(captureText, request(href, origin, source));
        if (expected === true) assert.equal(reply.ok, true, `${origin} ${source}`); else assert.deepEqual({...reply}, expected, `${origin} ${source}`);
        assert.equal(p.win.__polluted, undefined, `${origin} ${source}: no hook read through the page prototype`);
        assert.equal(p.win.__ran, undefined);
    }
});

test('the document, capture and network facades serialize alone to the injected texts and run in a fresh realm', async t => {
    const capture = serializeHotelPage(new URL('../src/hotel/connector/primitives/capture-page.ts', import.meta.url), 'captureHotelRead');
    assert.equal(capture, captureText, 'capture-page.ts exports the generated dispatcher itself');
    const network = serializeHotelPage(new URL('../src/hotel/connector/primitives/network-page.ts', import.meta.url), 'hotelNetworkObservation');
    assert.equal(network, generated.entries.hotelNetworkObservation!.text);
    const href = 'https://www.hilton.com/en/', p = page(href); t.after(() => p.dom.window.close());
    const reply = await p.run(capture, request(href, origins.hilton, 'hilton.configuration'));
    assert.equal(reply.ok, true);
    assert.deepEqual({...await p.run(capture, request(href, origins.hilton, 'ihg.configuration'))}, {ok: false, code: 'unauthorized-endpoint'});
    const observed = (p.dom.window.eval('(' + network + ')') as (r: unknown) => any)({action: 'read', key: 'missing', href, expiresAt: Date.now() + 1000});
    assert.deepEqual({...observed}, {ok: false, code: 'stale-handle'});
    // Document (C1b-3 facade, same fix): the generated dispatcher, runnable alone.
    const document = serializeHotelPage(new URL('../src/hotel/connector/primitives/document-page.ts', import.meta.url), 'hotelDocumentPrimitive');
    assert.equal(document, generated.entries.hotelDocumentPrimitive!.text, 'document-page.ts exports the generated dispatcher itself');
    const base = {owner: 'o', document: {kind: 'document', id: 'd'}, href, deadline: Date.now() + 1000, params: {}, maxNodes: 10, maxRows: 10, maxBytes: 1000};
    const run = p.dom.window.eval('(' + document + ')') as (r: unknown) => any;
    assert.deepEqual(JSON.parse(JSON.stringify(run({...base, operation: 'release', origin: origins.hilton}))), {ok: true, result: {}, handles: []});
    assert.deepEqual({...run({...base, operation: 'release', origin: 'https://www.example.com'})}, {ok: false, code: 'unauthorized-origin'});
});

test('the Hilton observer moved verbatim: the facade re-exports the lane function and the emitted text keeps digest a3de5088', () => {
    assert.equal(facadeObserver, laneObserver);
    const network = generated.entries.hotelNetworkObservation!;
    assert.equal(network.digest, 'a3de50889cddd4c16dda425578eac38fa5a7ef6346b0201539acb6444d7cf2f4'); assert.equal(network.bytes, 10740);
    assert.equal(sha256(network.text), network.digest);
    assert.equal((manifest.network.entries.hotelNetworkObservation as {source: string}).source, 'src/hotel/connector/primitives/capture/hilton.ts');
    for (const file of ['network-page.ts', 'capture/hilton.ts']) assert.equal(serializeHotelPage(new URL(`../src/hotel/connector/primitives/${file}`, import.meta.url), 'hotelNetworkObservation'), network.text, file);
    // Hilton and IHG slots carry this observer, which refuses off-Hilton documents; Marriott N1d packages its own.
    for (const provider of providers) assert.equal(manifest.network.providers[provider], provider === 'marriott' ? 'marriottLoginObservation' : 'hotelNetworkObservation');
    assert.ok(network.text.includes('location.origin !== "https://www.hilton.com"'));
});
