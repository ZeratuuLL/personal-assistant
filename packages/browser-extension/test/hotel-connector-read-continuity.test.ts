// B3-U: registered reads continue on the same Chrome document while Chrome's tab URL lags a
// reviewed presentation rewrite of the page URL. The packaged injections run through the
// production executor's normal dispatch (fixtures/hotel-read-url-lag.ts) or, for the
// comparison table, directly from their packaged text in a fresh page realm. The worker's
// `equivalentObservedUrls` is the reference: page acceptance must be a subset of it.
// Rule 11: temporary HOME, no Chrome, Keychain or real roots.
import {isolatedHome} from './fixtures/legacy-install/isolated-home.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import {webcrypto} from 'node:crypto';
import {bundledPrimitiveInjections, catalogHTML, salt, searchURL} from './fixtures/hotel-primitives.js';
import {lagFixture} from './fixtures/hotel-read-url-lag.js';
import {onRoutePath} from '../src/hotel/connector/url-policy.js';
import {routeClasses, type RouteClass} from '../src/hotel/connector/security-registry.js';
import {hilton as hiltonRegistry} from '../src/hotel/connector/registry/hilton.js';
import {ihg as ihgRegistry} from '../src/hotel/connector/registry/ihg.js';
import {marriott as marriottRegistry} from '../src/hotel/connector/registry/marriott.js';
import {hiltonDocument} from '../src/hotel/connector/primitives/document/hilton.js';
import {ihgDocument} from '../src/hotel/connector/primitives/document/ihg.js';
import {marriottDocument} from '../src/hotel/connector/primitives/document/marriott.js';
import {hiltonCapture} from '../src/hotel/connector/primitives/capture/hilton.js';
import {ihgCapture} from '../src/hotel/connector/primitives/capture/ihg.js';
import {marriottCapture} from '../src/hotel/connector/primitives/capture/marriott.js';
import type {Provider} from '../src/hotel/connector/policy-schema.js';

const rooms = 'https://www.hilton.com/en/book/reservation/rooms/?ctyhocn=TPAHHHX&arrivalDate=2026-11-04&departureDate=2026-11-06&room1NumAdults=2&displayCurrency=USD';
const results = 'https://www.ihg.com/hotels/us/en/find-hotels/hotel-search?qDest=Tampa%2C%20FL&qCiD=4&qCoD=6&qCiMy=102026&qCoMy=102026&qAdlt=2&qRms=1&qChld=0&qRtP=6CBARC';
const search = searchURL;
const reversed = (href: string) => { const [base, rest] = href.split('?'); const [query, hash] = rest!.split('#'); return base + '?' + query!.split('&').reverse().join('&') + (hash === undefined ? '' : '#' + hash); };
const set = (href: string, key: string, value: string) => { const u = new URL(href); u.searchParams.set(key, value); return u.href; };
const without = (href: string, key: string) => { const u = new URL(href); u.searchParams.delete(key); return u.href; };
const availability = {ctyhocn: 'TPAHHHX', arrivalDate: '2026-11-04', departureDate: '2026-11-06', language: 'en', displayCurrency: 'USD'};
const code = (work: Promise<unknown>) => work.then(() => 'ok', (e: any) => e?.code as string ?? 'thrown');

test('HOME is isolated', () => { assert.ok(isolatedHome); });

// ---- Provider-constant descriptors match the registry --------------------------------------
test('B3-U descriptors: each page copy names exactly its registered route, presentation and comparison rule', () => {
    const probe = (facts: string[]) => ({request: {operation: 'document.probe', params: {facts}, href: '', origin: ''}, fail: () => ({ok: false})}) as any;
    const capture = (source: string, fetch: boolean) => ({request: {source, href: '', origin: '', deadline: 0, ...(fetch ? {fetch: {}} : {})}, own: () => undefined, path: () => undefined}) as any;
    const expected = (route: RouteClass, rule: {ignore: readonly string[]; addedAfter: Readonly<Record<string, string>>}, presentation: Readonly<Record<string, string>>, registeredOnly: boolean, fragment: boolean) => {
        const u = new URL('https://x' + routeClasses[route].path.replace(/^\^|\$$/g, '').replace(/\\/g, ''));
        return {origin: ({hilton: 'https://www.hilton.com', ihg: 'https://www.ihg.com', marriott: 'https://www.marriott.com'} as const)[routeClasses[route].provider], path: u.pathname,
            query: [...routeClasses[route].query], registeredOnly, presentation: Object.entries(presentation), ignorePresentation: rule.ignore.length > 0, addedAfter: Object.entries(rule.addedAfter), numberedFragment: fragment};
    };
    const hiltonRule = expected('hilton.rooms', hiltonRegistry.url.comparisonRules['hilton.rooms-continuity'], {}, true, false);
    const ihgRule = expected('ihg.search', ihgRegistry.url.comparisonRules['ihg.search-presentation'], ihgRegistry.url.presentation['ihg.search'], false, false);
    const marriottRule = expected('marriott.search', marriottRegistry.url.comparisonRules['marriott.results-presentation'], marriottRegistry.url.presentation['marriott.search'], false, true);
    assert.deepEqual(marriottRule.ignorePresentation, true); assert.deepEqual(marriottRegistry.url.comparisonRules['marriott.results-presentation'].ignore, ['deviceType', 'view']);
    const json = (v: unknown) => JSON.parse(JSON.stringify(v));
    assert.deepEqual(json(hiltonDocument(probe(['document.ready'])).readContinuity!()), hiltonRule);
    assert.deepEqual(json(ihgDocument(probe(['document.same', 'document.ready'])).readContinuity!()), ihgRule);
    assert.deepEqual(json(marriottDocument(probe(['marriott.results-state'])).readContinuity!()), marriottRule);
    assert.deepEqual(json(hiltonCapture(capture('hilton.payment', true)).readContinuity!()), hiltonRule);
    assert.deepEqual(json(ihgCapture(capture('ihg.offers', true)).readContinuity!()), ihgRule);
    // Gates: sources/shape (captures), operation/facts/authority (documents).
    for (const [source, fetch] of [['hilton.configuration', false], ['hilton.native-metadata', false], ['hilton.availability', true], ['hilton.rooms', true], ['hilton.payment', true]] as const) assert.ok(hiltonCapture(capture(source, fetch)).readContinuity!(), source);
    for (const [source, fetch] of [['hilton.session', false], ['hilton.guest', true], ['hilton.catalog', true], ['hilton.configuration', true], ['hilton.availability', false]] as const) assert.equal(hiltonCapture(capture(source, fetch)).readContinuity!(), undefined, source);
    for (const [source, fetch] of [['ihg.configuration', false], ['ihg.destinations', true], ['ihg.catalog', true], ['ihg.offers', true]] as const) assert.ok(ihgCapture(capture(source, fetch)).readContinuity!(), source);
    for (const [source, fetch] of [['ihg.account', false], ['ihg.redirect', true], ['ihg.configuration', true], ['ihg.offers', false]] as const) assert.equal(ihgCapture(capture(source, fetch)).readContinuity!(), undefined, source);
    assert.equal(marriottCapture(capture('marriott.session', true)).readContinuity, undefined);
    const doc = (fn: typeof hiltonDocument, request: Record<string, unknown>) => fn({request: {params: {}, href: '', origin: '', ...request}, fail: () => ({ok: false})} as any).readContinuity?.();
    for (const fn of [hiltonDocument, ihgDocument]) {
        for (const facts of [[], ['document.ready', 'page.password-visible'], ['login.shape'], ['ihg.header']]) assert.equal(doc(fn, {operation: 'document.probe', params: {facts}}), undefined, JSON.stringify(facts));
        for (const operation of ['document.wait', 'document.snapshot', 'document.extract', 'url.link', 'destination.observe', 'public.click', 'pin', 'rebase', 'release']) assert.equal(doc(fn, {operation, params: {facts: ['document.ready']}}), undefined, operation);
    }
    assert.equal(doc(marriottDocument, {operation: 'document.probe', params: {facts: ['marriott.destination-hint', 'page.password-visible']}}), undefined, 'mixed facts');
    assert.equal(doc(marriottDocument, {operation: 'document.probe', params: {facts: ['document.ready']}}), undefined, 'shared facts only');
    assert.equal(doc(marriottDocument, {operation: 'document.probe', params: {facts: []}}), undefined, 'empty facts');
    for (const authority of ['marriott.catalog', 'marriott.query-echo', 'marriott.pagination', 'marriott.rate-link']) assert.ok(doc(marriottDocument, {operation: 'document.extract', authority}), authority);
    for (const authority of ['marriott.destination', 'marriott.suggestions', 'marriott.find-hotels', undefined]) assert.equal(doc(marriottDocument, {operation: 'document.extract', authority}), undefined, String(authority));
    for (const operation of ['document.wait', 'document.snapshot', 'public.click', 'document.scroll', 'url.link', 'url.navigate']) assert.equal(doc(marriottDocument, {operation, authority: 'marriott.catalog', params: {facts: ['marriott.results-state']}}), undefined, operation);
});

// ---- Comparison table: page ⊆ worker, both accept the reviewed positives --------------------
const page = (href: string) => {
    const dom = new JSDOM('<main><h1>Results</h1></main>', {url: href, runScripts: 'outside-only', pretendToBeVisual: true});
    Object.defineProperty(dom.window, 'crypto', {value: {getRandomValues: webcrypto.getRandomValues.bind(webcrypto)}});
    Object.assign(dom.window, {TextEncoder, TextDecoder, AbortController});
    dom.window.eval("window.__ENV={DX_GRAPHQL_CLIENT_URI:'/graphql/customer'}");
    return dom;
};
const origins: Record<Provider, string> = {hilton: 'https://www.hilton.com', ihg: 'https://www.ihg.com', marriott: 'https://www.marriott.com'};
const probeFacts: Record<Provider, string[]> = {hilton: ['document.ready'], ihg: ['document.same'], marriott: ['marriott.results-state']};
/** The packaged ISOLATED document entry: pinned at `after`, then an eligible probe whose binding href is `before`. */
async function documentAccepts(provider: Provider, before: string, after: string): Promise<boolean> {
    const dom = page(after);
    try {
        if (dom.window.document.readyState !== 'complete') await new Promise(resolve => dom.window.addEventListener('load', resolve));
        const run = dom.window.eval('(' + bundledPrimitiveInjections.document[provider].toString() + ')') as (request: unknown) => any;
        const base = {owner: 'o', document: {kind: 'document', id: 'd'.repeat(32)}, origin: origins[provider], deadline: Date.now() + 10000, maxNodes: 12000, maxRows: 100, maxBytes: 65536};
        const pinned = run({...base, operation: 'pin', href: dom.window.location.href, params: {}});
        if (!pinned.ok) return false;
        // The stored href is the binding's (as after a worker rebase).
        dom.window.__hotelConnectorDocumentsV1.get('o:' + 'd'.repeat(32)).href = before;
        const reply = run({...base, operation: 'document.probe', href: before, params: {facts: probeFacts[provider]}});
        return reply.ok === true;
    } finally { dom.window.close(); }
}
/** The packaged MAIN capture entry for an eligible SDK read whose binding href is `before`, on a page at `after`. */
async function captureAccepts(provider: 'hilton' | 'ihg', before: string, after: string): Promise<boolean> {
    const dom = page(after);
    try {
        const run = dom.window.eval('(' + bundledPrimitiveInjections.capture[provider].toString() + ')') as (request: unknown) => Promise<any>;
        const reply = await run({href: before, origin: origins[provider], deadline: Date.now() + 10000, source: provider + '.configuration'});
        return reply.ok === true;
    } finally { dom.window.close(); }
}

const many = '&' + Array.from({length: 130}, (_, i) => 'k' + i).join('&'), long = '&x=' + 'a'.repeat(8200);
// Same-document continuity is origin + the route's path pattern + generic bounds (length, encoding,
// controls, query entries, userinfo): query keys/values and fragments do not matter.
const tables: {provider: Provider; route: RouteClass; positives: [string, string][]; negatives: [string, string][]}[] = [
    {provider: 'hilton', route: 'hilton.rooms', positives: [
        [rooms, reversed(rooms)], [rooms, rooms.replace('ctyhocn=', 'c%74yhocn=')], [rooms, reversed(rooms.replace('USD', '%55SD'))], [rooms, rooms.replace('2026-11-04', '2026%2D11%2D04')],
        [rooms, without(rooms, 'displayCurrency')], [rooms, set(rooms, 'displayCurrency', 'EUR')], [rooms, set(rooms, 'ctyhocn', 'TPADTHF')],
        [rooms, rooms + '&flow=rooms'], [rooms, rooms + '&ctyhocn=TPAHHHX'], [rooms, rooms + '#top'], [rooms, set(rooms, 'displayCurrency', 'U'.repeat(600))],
        [rooms + '&ctyhocn=TPAHHHX', reversed(rooms + '&ctyhocn=TPAHHHX')], [set(rooms, 'displayCurrency', '<USD>'), reversed(set(rooms, 'displayCurrency', '<USD>'))], [rooms + '&flow=rooms', reversed(rooms + '&flow=rooms')],
        [set(rooms, 'displayCurrency', 'password=x'), reversed(set(rooms, 'displayCurrency', 'password=x'))],
    ], negatives: [
        [rooms, rooms.replace('/rooms/', '/payment/')], [rooms, rooms.replace('www.hilton.com', 'm.hilton.com')], [rooms, rooms.replace('USD', 'US%FF')],
        [rooms, rooms + many], [rooms, rooms + long], [rooms, rooms.replace('https://', 'https://u:p@')],
    ]},
    {provider: 'ihg', route: 'ihg.search', positives: [
        [results, reversed(results)], [results, results + '&setPMCookies=true'], [results, reversed(results) + '&setPMCookies=true'], [results, results.replace('Tampa%2C%20FL', 'Tampa%2C+FL')],
        [results + '&x=a&x=b', results.replace('?', '?x=a&x=b&')], [results + '&setPMCookies=true', reversed(results + '&setPMCookies=true')],
        [results + '&setPMCookies=true', results], [results, set(results, 'qAdlt', '1') + '&qSrt=sBR'], [results + '&qSrt=sBR', results], [results, set(results, 'qAdlt', '1')], [results, without(results, 'qRtP')], [results + '&x=a&x=b', results + '&x=b&x=a'], [results + '&x=a', results + '&x=c'],
        [results, results + '&setPMCookies=false'], [results, results + '&setPMCookies=true&setPMCookies=true'], [results, results + '&qAdlt=2'], [results, results + '#top'],
        [results + '&qAdlt=2', reversed(results + '&qAdlt=2')], [set(results, 'qDest', 'a@example.com'), reversed(set(results, 'qDest', 'a@example.com'))],
    ], negatives: [
        [results, results.replace('hotel-search', 'select-roomrate')], [results, results + '&bad=%FF'], [results, results + long], [results, results + many], [results, results.replace('www.ihg.com', 'm.ihg.com')],
    ]},
    {provider: 'marriott', route: 'marriott.search', positives: [
        [search, search + '#/0/'], [search, search + '&deviceType=desktop-web&view=list'], [search, reversed(search) + '&view=list#/3/'], [search, search.replace('Miami', '%4Diami')],
        [search + '&deviceType=desktop-web', search + '#/12/'], [search + '#/1/', search + '#/2/'],
        [search, search + '&opaque=a'], [search, set(search, 'fromDate', '2026-11-24')], [search, without(search, 'roomCount')],
        // Live: the results shell rewrites its URL in place with an unregistered fragment and fixed presentation value.
        [search, search + '&view=grid#x'], [search, search + '#/x/'], [search, search + '&view=list&view=list'], [search, search + '&deviceType=mobile'], [search + '&view=grid', reversed(search + '&view=grid')],
        [search, search + '&fromDate=2026-11-23'],
    ], negatives: [
        [search, search.replace('findHotels.mi', 'findHotels2.mi')], [search, search.replace('www.marriott.com', 'm.marriott.com')], [search, search.replace('Miami', 'Mi%FFami')],
        [search, search + many], [search, search + long],
    ]},
];
const workerAccepts = (route: RouteClass, before: string, after: string) => onRoutePath(route, before) && onRoutePath(route, after);

test('B3-U table: page acceptance is a subset of the worker route rule, and both accept every same-route rewrite', async () => {
    let checked = 0;
    for (const {provider, route, positives, negatives} of tables) {
        for (const [before, after] of positives) {
            assert.equal(workerAccepts(route, before, after), true, `worker positive ${route}: ${after.slice(0, 200)}`);
            assert.equal(await documentAccepts(provider, before, after), true, `document positive ${route}: ${after.slice(0, 200)}`);
            if (provider !== 'marriott') assert.equal(await captureAccepts(provider, before, after), true, `capture positive ${route}: ${after.slice(0, 200)}`);
            checked++;
        }
        for (const [before, after] of negatives) {
            const worker = workerAccepts(route, before, after), href = new URL(after).href;
            // Page subset: whenever a page copy accepts, the worker accepts the same pair.
            const pageDocument = await documentAccepts(provider, before, after);
            assert.ok(!pageDocument || worker, `document page accepted what the worker refuses ${route}: ${after.slice(0, 200)}`);
            if (provider !== 'marriott') { const pageCapture = await captureAccepts(provider, before, after); assert.ok(!pageCapture || worker, `capture ${route}: ${after.slice(0, 200)}`); assert.equal(pageCapture, false, `capture negative ${route}: ${after.slice(0, 200)}`); }
            // Every listed negative leaves the registered route (or is malformed) for both.
            assert.equal(worker && href === after, false, `worker negative ${route}: ${after.slice(0, 200)}`);
            assert.equal(pageDocument, false, `document negative ${route}: ${after.slice(0, 200)}`);
            checked++;
        }
    }
    assert.ok(checked >= 55, String(checked));
});

// ---- Composed URL-lag sequences through the executor's normal dispatch ----------------------
const hiltonSetup = (counter: {sent: number; during?: () => void}) => (win: any) => {
    win.eval("window.__ENV={DX_GRAPHQL_CLIENT_URI:'/graphql/customer'}");
    win.document.cookie = 'webGuestMetadata=' + encodeURIComponent(JSON.stringify({guestId: '12345678', webGuestTokenType: 'user', userRealm: 'guest'}));
    win.fetch = async () => { counter.sent++; counter.during?.(); return new Response('{}', {headers: {'content-type': 'application/json'}}); };
};
const stateHref = (f: ReturnType<typeof lagFixture>, document: {id: string}) => f.win.__hotelConnectorDocumentsV1.get([...f.win.__hotelConnectorDocumentsV1.keys()].find((k: string) => k.endsWith(':' + document.id))).href as string;
const reads = (f: ReturnType<typeof lagFixture>, from: number) => f.injections.slice(from).filter(i => i.ran && (i.kind === 'capture' || i.kind === 'document' && i.operation !== 'rebase')).map(i => i.kind === 'capture' ? i.source : i.operation);
const rebases = (f: ReturnType<typeof lagFixture>, from: number) => f.injections.slice(from).filter(i => i.kind === 'document' && i.operation === 'rebase').length;

test('B3-U lag (Hilton, symmetric rewrite): reads continue while Chrome lags in either direction on the same Chrome document; publishing recovers', async t => {
    const counter = {sent: 0};
    const f = lagFixture({provider: 'hilton', href: rooms, setup: hiltonSetup(counter)}); t.after(f.close);
    const document = await f.pin();
    const B = reversed(rooms.replace('USD', '%55SD'));
    f.rewrite(B);
    // Chrome keeps reporting A across several calls; document reads and SDK reads continue.
    for (let i = 0; i < 3; i++) assert.equal((await f.execute('document.probe', {document, facts: ['document.ready', 'document.same']})).facts[1].value, 'true');
    assert.equal(stateHref(f, document), rooms, 'a read never moves the stored href');
    // A capture succeeds; the worker's own comparison then rebases the binding to the returned href.
    const from = f.injections.length;
    await f.execute('sdk.read', {document, operation: 'hilton.configuration', salt});
    assert.equal(f.captures.size, 1); assert.equal(rebases(f, from), 1); assert.equal(stateHref(f, document), B);
    // Backward: Chrome still reports A. The worker's refresh rebases B -> A on the same Chrome
    // document (origin and path unchanged); the page follows the binding and the read continues.
    const back = f.injections.length, sent = counter.sent;
    assert.equal(await code(f.execute('fetch.read', {document, endpoint: 'hilton.availability', input: availability, salt})), 'ok');
    assert.equal(rebases(f, back) >= 1, true); assert.deepEqual(reads(f, back), ['hilton.availability']);
    assert.equal(counter.sent, sent + 1); assert.equal(f.captures.size, 2);
    assert.equal(await code(f.execute('document.probe', {document, facts: ['document.ready']})), 'ok');
    // tab.state/tab.wait reach the same pin through documentForTab: the same document while Chrome lags.
    assert.equal((await f.pin()).id, document.id);
    const pinned = f.documentId;
    // Chrome publishes B: reads continue on the same document.
    f.publish();
    await f.execute('fetch.read', {document, endpoint: 'hilton.availability', input: availability, salt});
    assert.equal(stateHref(f, document), B); assert.equal(f.win.location.href, B); assert.equal(f.chrome.url, B);
    assert.equal((await f.pin()).id, document.id, 'same handle'); assert.equal(f.documentId, pinned, 'same Chrome document');
    assert.equal(counter.sent, sent + 2);
});

test('B3-U lag (IHG, setPMCookies): forward capture accepted; the backward removal while the page lags continues on the same Chrome document', async t => {
    const f = lagFixture({provider: 'ihg', href: results}); t.after(f.close);
    const document = await f.pin();
    const B = reversed(results) + '&setPMCookies=true';
    f.rewrite(B);
    assert.equal((await f.execute('document.probe', {document, facts: ['document.ready']})).facts[0].value, 'complete');
    await f.execute('sdk.read', {document, operation: 'ihg.configuration', salt});
    assert.equal(f.captures.size, 1); assert.equal(stateHref(f, document), B);
    const back = f.injections.length;
    for (const read of [() => f.execute('sdk.read', {document, operation: 'ihg.configuration', salt}), () => f.execute('document.probe', {document, facts: ['document.ready']})])
        assert.equal(await code(read()), 'ok');
    assert.deepEqual(reads(f, back), ['ihg.configuration', 'document.probe']);
    assert.equal((await f.pin()).id, document.id);
    f.publish();
    await f.execute('sdk.read', {document, operation: 'ihg.configuration', salt});
    assert.equal(f.captures.size, 3); assert.equal(stateHref(f, document), B);
    // Symmetric IHG reorder: the backward direction also continues on the same Chrome document.
    const g = lagFixture({provider: 'ihg', href: results}); t.after(g.close);
    const other = await g.pin();
    g.rewrite(reversed(results));
    await g.execute('sdk.read', {document: other, operation: 'ihg.configuration', salt});
    const gb = g.injections.length;
    assert.equal(await code(g.execute('sdk.read', {document: other, operation: 'ihg.configuration', salt})), 'ok');
    assert.deepEqual(reads(g, gb), ['ihg.configuration']);
    assert.equal(other.kind, 'document');
});

test('B3-U lag: a rewrite between the last worker refresh and the injection, and one during an asynchronous capture', async t => {
    const counter: {sent: number; during?: () => void} = {sent: 0};
    const f = lagFixture({provider: 'hilton', href: rooms, setup: hiltonSetup(counter)}); t.after(f.close);
    const document = await f.pin();
    const B = reversed(rooms), C = rooms.replace('ctyhocn=', 'c%74yhocn=');
    // Refresh sees A (Chrome == page); the page rewrites just before the injected read runs.
    f.barriers.beforeInject = injection => { if (injection.kind === 'capture') { f.rewrite(B); f.barriers.beforeInject = undefined; } };
    await f.execute('fetch.read', {document, endpoint: 'hilton.availability', input: availability, salt});
    assert.equal(stateHref(f, document), B); assert.equal(counter.sent, 1);
    f.publish();
    // During the in-flight fetch: the reply's href is C; the worker accepts it by its own comparison.
    counter.during = () => { f.rewrite(C); counter.during = undefined; };
    await f.execute('fetch.read', {document, endpoint: 'hilton.availability', input: availability, salt});
    assert.equal(stateHref(f, document), C); assert.equal(counter.sent, 2); assert.equal(f.captures.size, 2);
    // Document read: a rewrite between refresh and injection.
    f.publish();
    f.barriers.beforeInject = injection => { if (injection.kind === 'document' && injection.operation === 'document.probe') { f.rewrite(rooms); f.barriers.beforeInject = undefined; } };
    assert.equal((await f.execute('document.probe', {document, facts: ['document.same']})).facts[0].value, 'true');
    assert.equal(stateHref(f, document), C, 'the read did not move the stored href');
});

test('B3-U lag: when Chrome never publishes, reads keep continuing on the same Chrome document', async t => {
    const f = lagFixture({provider: 'hilton', href: rooms, setup: hiltonSetup({sent: 0})}); t.after(f.close);
    const document = await f.pin();
    f.rewrite(reversed(rooms));
    await f.execute('sdk.read', {document, operation: 'hilton.configuration', salt});
    const deadline = Date.now() + 400, outcomes = new Set<string>();
    while (Date.now() < deadline) outcomes.add(await code(f.execute('document.probe', {document, facts: ['document.ready']}, deadline)));
    assert.ok(outcomes.has('ok') && !outcomes.has('document-changed'), [...outcomes].join());
    assert.equal(f.captures.size, 1);
});

test('B3-U Marriott: probes, extracts, waits and snapshots continue on the same Chrome document; effects stay exact', async t => {
    const f = lagFixture({provider: 'marriott', href: search, html: catalogHTML}); t.after(f.close);
    const scrolls: unknown[] = []; f.win.scrollBy = ((v: unknown) => { scrolls.push(v); }) as any;
    const document = await f.pin();
    f.rewrite(reversed(search) + '&deviceType=desktop-web&view=list#/0/');
    assert.equal((await f.execute('document.probe', {document, facts: ['marriott.results-state']})).complete, true);
    const rows = await f.execute('document.extract', {document, authority: 'marriott.catalog', selectors: ['.property-card'], fields: ['text', 'node']});
    assert.equal(rows.rows.length, 1);
    for (const [method, params] of [
        ['document.probe', {facts: ['marriott.destination-hint', 'page.password-visible']}], ['document.probe', {facts: ['document.ready']}],
        ['document.wait', {authority: 'marriott.catalog', selectors: ['.property-card'], state: 'present'}], ['document.snapshot', {authority: 'marriott.catalog', selectors: ['.property-card']}],
        ['document.extract', {authority: 'marriott.destination', selectors: ['input'], fields: ['node']}],
    ] as const) assert.equal(await code(f.execute(method as any, {document, ...params} as any)), 'ok', method + ' ' + JSON.stringify(params));
    // Live regression: the shell rewrites in place with an unregistered fragment and a changed
    // fixed presentation value; the path still matches marriott.search, so an eligible read continues.
    f.rewrite(search + '&view=grid#x');
    assert.equal(await code(f.execute('document.probe', {document, facts: ['marriott.results-state']})), 'ok');
    f.rewrite(reversed(search) + '&deviceType=desktop-web&view=list#/0/');
    // Last (an effect refusal latches the operation): a node from a presentation-tolerant extract confers no effect permission.
    const from = f.injections.length;
    assert.ok(['document-changed', 'effect-unknown'].includes(await code(f.execute('document.scroll', {document, node: rows.rows[0].node, authority: 'marriott.catalog', block: 'start', actionId: 'a'.repeat(32), guards: []} as any))));
    assert.ok(f.injections.slice(from).some(i => i.ran && i.operation === 'document.scroll'), 'the effect reached its own exact guards');
    assert.equal(scrolls.length, 0, 'no scroll performed');
});

test('B3-U eligibility on Hilton/IHG: unlisted capture sources and account contexts keep the exact href; document probes continue', async t => {
    const f = lagFixture({provider: 'hilton', href: rooms, setup: hiltonSetup({sent: 0})}); t.after(f.close);
    const document = await f.pin();
    f.rewrite(reversed(rooms));
    for (const [method, params] of [['sdk.read', {document, operation: 'hilton.session', salt}], ['fetch.read', {document, endpoint: 'hilton.catalog', input: {address: 'Tampa, FL', language: 'en', placeId: null, queryLimit: 150}, salt}]] as const)
        assert.ok(['unauthorized-origin', 'document-changed'].includes(await code(f.execute(method as any, params as any))), method + ' ' + JSON.stringify(params));
    // Document probes: the provider's own fact rules decide; the page never refuses the same Chrome document.
    for (const facts of [['document.ready', 'page.password-visible'], ['login.shape']] as any[]) assert.notEqual(await code(f.execute('document.probe', {document, facts})), 'document-changed', facts.join());
    assert.equal(f.captures.size, 0);
    const g = lagFixture({provider: 'ihg', href: results}); t.after(g.close);
    const other = await g.pin();
    g.rewrite(reversed(results));
    assert.equal(await code(g.execute('sdk.read', {document: other, operation: 'ihg.account', salt})), 'unauthorized-origin');
    assert.notEqual(await code(g.execute('document.probe', {document: other, facts: ['ihg.header']})), 'document-changed');
    assert.equal(g.captures.size, 0);
});

test('B3-U negatives: replacement, pending navigations, foreign path, malformed and oversized URLs, expiry', async t => {
    const probe = (f: ReturnType<typeof lagFixture>, document: any, deadline?: number) => f.execute('document.probe', {document, facts: ['document.ready']}, deadline);
    const counter = {sent: 0};
    // Same URL, new Chrome documentId: no injection reaches the replacement.
    {
        const f = lagFixture({provider: 'hilton', href: rooms, setup: hiltonSetup(counter)}); t.after(f.close);
        const document = await f.pin(); const old = f.documentId;
        f.replaceDocument();
        assert.notEqual(await code(probe(f, document)), 'ok');
        assert.notEqual(await code(f.execute('fetch.read', {document, endpoint: 'hilton.availability', input: availability, salt})), 'ok');
        assert.ok(f.injections.filter(i => i.ran).every(i => i.documentId === old || i.kind === 'pin'), 'nothing ran in the replacement');
        assert.equal(counter.sent, 0);
    }
    // Visible pending navigation: refused at refresh. Hidden foreign navigation: the old document
    // stays readable until commit, and never after.
    {
        const f = lagFixture({provider: 'ihg', href: results}); t.after(f.close);
        const document = await f.pin();
        f.rewrite(reversed(results));
        f.pending(set(results, 'qAdlt', '1'), true);
        assert.equal(await code(probe(f, document)), 'document-changed');
        f.chrome.pendingUrl = undefined; f.chrome.status = 'complete';
        const g = lagFixture({provider: 'ihg', href: results}); t.after(g.close);
        const other = await g.pin(); const old = g.documentId;
        g.rewrite(reversed(results)); g.pending('https://example.org/foreign', false);
        assert.equal(await code(probe(g, other)), 'ok');
        g.commit(results);
        assert.notEqual(await code(probe(g, other)), 'ok');
        assert.ok(g.injections.filter(i => i.ran && i.kind !== 'pin').every(i => i.documentId === old));
    }
    // URL changes off the registered route, while Chrome lags: every read refuses before a fetch or capture.
    const bad: [Provider, string, string][] = [
        ['hilton', rooms, rooms.replace('/rooms/', '/payment/')],
        ['hilton', rooms, rooms.replace('USD', 'US%FF')], ['hilton', rooms, rooms + '&x=' + 'a'.repeat(8200)],
        ['ihg', results, results.replace('hotel-search', 'select-roomrate')], ['ihg', results, results + '&' + Array.from({length: 130}, (_, i) => 'k' + i).join('&')],
    ];
    for (const [provider, A, B] of bad) {
        const sent: number = counter.sent;
        const f = lagFixture({provider, href: A, setup: hiltonSetup(counter)}); t.after(f.close);
        const document = await f.pin();
        f.rewrite(B);
        assert.equal(await code(probe(f, document)), 'document-changed', B.slice(0, 200));
        const read = provider === 'hilton' ? f.execute('fetch.read', {document, endpoint: 'hilton.availability', input: availability, salt}) : f.execute('sdk.read', {document, operation: 'ihg.configuration', salt});
        assert.ok(['unauthorized-origin', 'document-changed', 'oversized'].includes(await code(read)), B.slice(0, 200));
        assert.equal(counter.sent, sent, 'no fetch'); assert.equal(f.captures.size, 0, 'no capture');
    }
    // Expired read: the eligible read still refuses on its deadline.
    {
        const f = lagFixture({provider: 'hilton', href: rooms, setup: hiltonSetup(counter)}); t.after(f.close);
        const document = await f.pin();
        f.rewrite(reversed(rooms));
        const deadline = Date.now() + 200;
        f.barriers.beforeInject = injection => { if (injection.operation === 'document.probe') { const until = deadline + 5; while (Date.now() < until) { /* expire inside the injection */ } } };
        assert.ok(['timeout', 'document-changed'].includes(await code(probe(f, document, deadline))));
    }
});

test('B3-U A3: patched MAIN-world parsing globals cannot fool the page comparison, and a move off the route is refused by the worker on its own', async t => {
    const counter: {sent: number; during?: () => void} = {sent: 0};
    const f = lagFixture({provider: 'hilton', href: rooms, setup: hiltonSetup(counter)}); t.after(f.close);
    const document = await f.pin();
    const changed = rooms.replace('/rooms/', '/payment/');
    f.rewrite(changed);
    // The patch is visible to MAIN-world injections only (an ISOLATED world has its own globals).
    const win = f.win as any, nativeDecode = win.decodeURIComponent, NativeURL = win.URL, nativeStringify = win.JSON.stringify;
    const patch = (on: boolean) => {
        win.decodeURIComponent = on ? (v: string) => nativeDecode(v).replace('/payment/', '/rooms/') : nativeDecode;
        win.URL = on ? class extends NativeURL {} : NativeURL;
        win.JSON.stringify = on ? (v: unknown, ...rest: unknown[]) => typeof v === 'object' ? '[]' : nativeStringify(v, ...rest) : nativeStringify;
    };
    f.barriers.beforeInject = injection => patch(injection.kind === 'capture');
    // Page layer: the comparison reads no page global, so the forged parsers change nothing.
    assert.equal(await code(f.execute('fetch.read', {document, endpoint: 'hilton.availability', input: availability, salt})), 'unauthorized-origin');
    assert.equal(counter.sent, 0, 'refused before the fetch');
    // Worker layer on its own (a fresh document; the refused pricing read above latched its
    // slot): the page is exact at entry and leaves its route during the fetch, so the
    // page cannot refuse; the worker's comparison refuses the returned href.
    counter.sent = 0;
    const g = lagFixture({provider: 'hilton', href: rooms, setup: hiltonSetup(counter)}); t.after(g.close);
    await worker(g, await g.pin());
    async function worker(f: ReturnType<typeof lagFixture>, document: Awaited<ReturnType<typeof f.pin>>) {
    counter.during = () => { f.rewrite(changed); counter.during = undefined; };
    assert.equal(await code(f.execute('fetch.read', {document, endpoint: 'hilton.availability', input: availability, salt})), 'document-changed');
    assert.equal(counter.sent, 1, 'the page ran the registered read on its own document');
    assert.equal(f.captures.size, 0, 'no capture retained');
    assert.equal(stateHref(f, document), rooms, 'the binding was not moved');
    // No later read accepts the changed URL under the original binding.
    assert.equal(await code(f.execute('document.probe', {document, facts: ['document.ready']})), 'document-changed');
    assert.equal(await code(f.execute('sdk.read', {document, operation: 'hilton.configuration', salt})), 'unauthorized-origin');
    assert.equal(f.captures.size, 0);
    f.publish();
    assert.equal(await code(f.execute('document.probe', {document, facts: ['document.ready']})), 'document-changed');
    assert.equal(await code(f.pin()), 'document-changed', 'the same document off its registered route is refused against its binding (any-page channel binds only new documents)');
    assert.equal(stateHref(f, document), rooms);
    }
});

// ---- Review P1: excluded account/session sources stay exact at both layers ------------------
/** The reviewer's targeted override, generalised to both providers: a page-realm `includes`
 * that admits an excluded source whenever the receiver is a configuration allowlist. */
const forgeIncludes = (win: any) => win.eval(`(() => {
    const native = Array.prototype.includes;
    window.__nativeIncludes = native;
    Array.prototype.includes = function (value, ...rest) {
        if ((value === 'ihg.account' || value === 'hilton.session') && (this[0] === 'ihg.configuration' || this[0] === 'hilton.configuration' || this[0] === 'ihg.destinations' || this[0] === 'hilton.availability')) return true;
        return Reflect.apply(native, this, [value, ...rest]);
    };
})()`);
const restoreIncludes = (win: any) => { if (win.__nativeIncludes) win.Array.prototype.includes = win.__nativeIncludes; };
const accountPages = {
    ihg: (calls: {n: number; during?: () => void}) => (win: any) => { win.gigya = {accounts: {getAccountInfo: ({callback}: any) => { calls.n++; calls.during?.(); callback({UID: 'synthetic', isRegistered: true, errorCode: 0}); }}}; },
    hilton: (calls: {n: number; during?: () => void}) => (win: any) => { hiltonSetup({sent: 0})(win); win.authClient = {getIsLoggedIn: () => { calls.n++; calls.during?.(); return false; }}; },
};

test('B3-U P1 page layer alone: a forged includes cannot make an excluded source eligible (packaged capture entry, no worker)', async () => {
    for (const [provider, href, source] of [['ihg', results, 'ihg.account'], ['hilton', rooms, 'hilton.session']] as const) {
        const calls = {n: 0};
        const dom = page(reversed(href));
        try {
            accountPages[provider](calls)(dom.window);
            forgeIncludes(dom.window);
            assert.equal(([source] as string[]).includes('x'), false); // the test realm is untouched
            const run = dom.window.eval('(' + bundledPrimitiveInjections.capture[provider].toString() + ')') as (request: unknown) => Promise<any>;
            const reply = await run({href, origin: origins[provider], deadline: Date.now() + 10000, source});
            assert.deepEqual({...reply}, {ok: false, code: 'unauthorized-origin'}, source);
            assert.equal(calls.n, 0, 'the account SDK was never called');
            // Control: the same forged page still serves the eligible configuration read.
            assert.equal((await run({href, origin: origins[provider], deadline: Date.now() + 10000, source: provider + '.configuration'})).ok, true);
        } finally { dom.window.close(); }
    }
});

test('B3-U P1 worker layer alone: an excluded source whose reply href differs from the binding is refused and not retained', async t => {
    for (const [provider, href, source] of [['ihg', results, 'ihg.account'], ['hilton', rooms, 'hilton.session']] as const) {
        const calls: {n: number; during?: () => void} = {n: 0};
        const f = lagFixture({provider, href, setup: accountPages[provider](calls)}); t.after(f.close);
        const document = await f.pin();
        // The page layer is bypassed: the href is exact at entry and changes (equivalently)
        // during the account read itself, so only the worker sees the difference.
        calls.during = () => { f.rewrite(reversed(href)); calls.during = undefined; };
        const before = f.injections.length;
        assert.equal(await code(f.execute('sdk.read', {document, operation: source, salt})), 'document-changed', source);
        assert.equal(calls.n, 1, 'the page read ran');
        assert.equal(f.captures.size, 0, 'no capture retained');
        assert.equal(rebases(f, before), 0, 'refused before any rebase');
        assert.equal(stateHref(f, document), href, 'the binding did not move');
        // Control: an eligible source with the same in-read rewrite is retained.
        f.rewrite(href);
        const g = lagFixture({provider, href, setup: (win: any) => { accountPages[provider](calls)(win); }}); t.after(g.close);
        const other = await g.pin();
        calls.during = () => { g.rewrite(reversed(href)); calls.during = undefined; };
        if (provider === 'ihg') g.win.eval("window.__d=0");
        g.barriers.beforeInject = injection => { if (injection.kind === 'capture') { g.rewrite(reversed(href)); g.barriers.beforeInject = undefined; } };
        await g.execute('sdk.read', {document: other, operation: provider + '.configuration', salt} as any);
        assert.equal(g.captures.size, 1);
    }
});

test('B3-U-2 worker: an excluded source keeps a moved href only when one fresh Chrome read already reports it; a lag that later catches up is refused, never retried', async t => {
    for (const [provider, href, source, moved] of [['ihg', results, 'ihg.account', results + '&setPMCookies=true'], ['ihg', results, 'ihg.account', reversed(results)], ['hilton', rooms, 'hilton.session', reversed(rooms)]] as const) {
        // 4a: the page applies a reviewed change during the read and Chrome reports it too.
        const calls: {n: number; during?: () => void} = {n: 0};
        const f = lagFixture({provider, href, setup: accountPages[provider](calls)}); t.after(f.close);
        const document = await f.pin();
        let gets = 0;
        calls.during = () => { f.rewrite(moved); f.publish(); gets = f.tabsGets; calls.during = undefined; };
        assert.equal(await code(f.execute('sdk.read', {document, operation: source, salt})), 'ok', moved);
        assert.equal(f.tabsGets - gets, 1, 'one Chrome read after the reply');
        assert.equal(f.captures.size, 1);
        assert.equal(stateHref(f, document), moved, 'the binding moved by the exact page rebase');
        // Lag then catch-up: Chrome still reports the old URL at the one read, and publishes afterwards.
        const l: {n: number; during?: () => void} = {n: 0};
        const g = lagFixture({provider, href, setup: accountPages[provider](l)}); t.after(g.close);
        const other = await g.pin();
        l.during = () => { g.rewrite(moved); gets = g.tabsGets; l.during = undefined; };
        const before = g.injections.length;
        assert.equal(await code(g.execute('sdk.read', {document: other, operation: source, salt})), 'document-changed', moved);
        g.publish();
        assert.equal(g.tabsGets - gets, 1, 'one Chrome read, no retry');
        assert.equal(l.n, 1, 'the account read ran once');
        assert.equal(g.captures.size, 0, 'no capture retained');
        assert.equal(rebases(g, before), 0, 'refused before any rebase');
        assert.equal(stateHref(g, other), href, 'the binding did not move');
    }
});

test('B3-U P1 both layers: the reviewer reproduction (forged includes, excluded source, equivalent lag) is refused before the account read', async t => {
    for (const [provider, href, source] of [['ihg', results, 'ihg.account'], ['hilton', rooms, 'hilton.session']] as const) {
        const calls = {n: 0};
        const f = lagFixture({provider, href, setup: accountPages[provider](calls)}); t.after(f.close);
        const document = await f.pin();
        f.rewrite(reversed(href));
        // MAIN-world only: an ISOLATED world keeps its own intrinsics.
        f.barriers.beforeInject = injection => { if (injection.kind === 'capture') forgeIncludes(f.win); else restoreIncludes(f.win); };
        assert.equal(await code(f.execute('sdk.read', {document, operation: source, salt})), 'unauthorized-origin', source);
        assert.equal(calls.n, 0); assert.equal(f.captures.size, 0); assert.equal(stateHref(f, document), href);
    }
});

// Live 2026-10-19 (Marriott, extension 23e2ea59): document.probe refused document-changed ~20 s into
// the results shell while tab.state still resolved the same Chrome document. The page rewrote its URL
// again between Chrome's report and the page-side rebase (Chrome lags the page), and the page-side
// exact href checks refused. Same Chrome document + same origin and route path: the page continues.
test('live 2026-10-19 Marriott: same Chrome document, in-place replaceState and wiped page state; the probe continues', async t => {
    const hints = {facts: ['marriott.destination-hint', 'marriott.rate-hint'] as any};
    const f = lagFixture({provider: 'marriott', href: search, html: catalogHTML}); t.after(f.close);
    const document = await f.pin(), pinned = f.documentId;
    const B = search + '&deviceType=desktop-web&view=list#/0/', C = reversed(search) + '&view=list#/1/';
    f.rewrite(B); f.publish();
    // The page rewrites again right before the page-side rebase runs: Chrome still reports B.
    f.barriers.beforeInject = injection => { if (injection.kind === 'document' && injection.operation === 'rebase') { f.rewrite(C); f.barriers.beforeInject = undefined; } };
    assert.equal(await code(f.execute('document.probe', {document, ...hints})), 'ok');
    // Chrome publishes C, then the page goes back to B before Chrome reports it (Chrome lags).
    f.publish(); f.rewrite(B);
    for (let i = 0; i < 3; i++) assert.equal(await code(f.execute('document.probe', {document, ...hints})), 'ok');
    // The page-side state is gone (re-created isolated context): re-established, the read continues.
    f.win.__hotelConnectorDocumentsV1.clear();
    assert.equal(await code(f.execute('document.probe', {document, ...hints})), 'ok');
    assert.equal(await code(f.execute('url.observe', {document, source: 'current-document'})), 'ok');
    // tab.state resolves the same document handle throughout.
    assert.equal((await f.pin()).id, document.id); assert.equal(f.documentId, pinned);
    // An exact (non-read) operation on the rewritten page still refuses, now naming the page-side
    // check and carrying the value-free channel facts of the binding href against the page's.
    f.rewrite(search + '#/7/');
    const refused = await f.execute('destination.observe', {document}).then(() => undefined, (e: any) => e);
    assert.equal(refused?.code, 'document-changed');
    assert.equal(refused.diagnostic?.pageCheck, 'href-guard');
    assert.deepEqual([refused.diagnostic?.channel?.originSame, refused.diagnostic?.channel?.pathSame, refused.diagnostic?.channel?.routeBefore, refused.diagnostic?.channel?.fragmentAfter], [true, true, 'marriott.search', true]);
    // A genuinely different Chrome document still refuses.
    const g = lagFixture({provider: 'marriott', href: search, html: catalogHTML}); t.after(g.close);
    const other = await g.pin();
    g.replaceDocument();
    assert.notEqual(await code(g.execute('document.probe', {document: other, ...hints})), 'ok');
});
