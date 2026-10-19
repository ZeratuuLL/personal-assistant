// B4: the reviewed URL transformation table (batch1/url-transformations.md) for same-document
// rewrites of the IHG results and Hilton rooms pages. Policy cases, then the composed runtime
// (ConnectorRuntime over a Chrome-shaped mock, packaged injections): the page rewrites its own
// URL with history.replaceState and Chrome reports the new tab URL. Exact Chrome document
// identity is checked first; equivalence is an additional guard. Rule 11: temporary roots only.
import {isolatedHome} from './fixtures/legacy-install/isolated-home.js';
import test, {type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {bundledPrimitiveInjections, primitiveFixture, salt, searchURL} from './fixtures/hotel-primitives.js';
import {allCapabilitiesHello, chromeMock, connectionRoot} from './fixtures/hotel-connector-runtime.js';
import {randomHex} from '../src/hotel/connector/transport/wire.js';
import {ConnectorRuntime} from '../src/hotel/connector/runtime/composition.js';
import {transportConfigurationFile} from '../src/hotel/connector/runtime/configuration.js';
import {equivalentObservedUrls, parseObservedUrl, urlComparisonRecipes, urlRefusalClass, urlRefusalClasses, urlRefusalFactRoutes, urlRefusalFacts} from '../src/hotel/connector/url-policy.js';
import {routeAllowed} from '../src/hotel/connector/security-registry.js';
import {HotelConnectorClient} from '../../hotel-harness/src/connector/client.js';
import {refusalDiagnosticMinor} from '../src/hotel/connector/contract.js';
import {refusalChannelText} from '../../hotel-harness/src/connector/reload.js';

const rooms = 'https://www.hilton.com/en/book/reservation/rooms/?ctyhocn=TPAHHHX&arrivalDate=2026-11-04&departureDate=2026-11-06&room1NumAdults=2&displayCurrency=USD';
const results = 'https://www.ihg.com/hotels/us/en/find-hotels/hotel-search?qDest=Tampa%2C%20FL&qCiD=4&qCoD=6&qCiMy=102026&qCoMy=102026&qAdlt=2&qRms=1&qChld=0&qRtP=6CBARC';
const reversed = (href: string) => href.split('?')[0] + '?' + href.split('?')[1]!.split('&').reverse().join('&');
const set = (href: string, key: string, value: string) => { const u = new URL(href); u.searchParams.set(key, value); return u.href; };

test('HOME is isolated', () => { assert.ok(isolatedHome); });

test('B4 table: Hilton rooms accepts only reorder and encoding of equal values', () => {
    const r = 'hilton.rooms';
    assert.ok(Object.hasOwn(urlComparisonRecipes, 'hilton.rooms-continuity'));
    for (const accepted of [reversed(rooms), rooms.replace('ctyhocn=', 'c%74yhocn='), reversed(rooms.replace('USD', '%55SD'))])
        assert.equal(equivalentObservedUrls(rooms, accepted, r), true, accepted);
    const removed = (key: string) => { const u = new URL(rooms); u.searchParams.delete(key); return u.href; };
    const rejected = [
        // No added key is evidenced: flow=rooms (legacy synthetic example) is refused like any other.
        rooms + '&flow=rooms', reversed(rooms) + '&flow=rooms', rooms + '&fl%6Fw=rooms', rooms + '&flow=book',
        rooms + '&placeId=private-canary', rooms + '&numRooms=1', rooms + '&qSrt=sBR',
        set(rooms, 'ctyhocn', 'TPADTHF'), set(rooms, 'arrivalDate', '2026-11-05'), set(rooms, 'departureDate', '2026-11-07'), set(rooms, 'room1NumAdults', '1'), set(rooms, 'displayCurrency', 'EUR'),
        ...['ctyhocn', 'arrivalDate', 'departureDate', 'room1NumAdults', 'displayCurrency'].map(removed), rooms + '&ctyhocn=TPAHHHX', rooms + '&room2NumAdults=1',
        rooms.replace('/rooms/', '/rooms/x/'), rooms.replace('www.hilton.com', 'www.hilton.com.example'), rooms + '#rooms', rooms + '&bad=%FF', rooms + '&long=' + 'a'.repeat(8192), rooms + '&nul=%00',
    ];
    for (const bad of rejected) assert.equal(equivalentObservedUrls(rooms, bad, r), false, bad);
    // Construction, fetch and observation stay strict: no unregistered key parses on this route.
    for (const extra of ['&flow=rooms', '&placeId=x']) { assert.equal(routeAllowed(r, rooms + extra), false); assert.equal(parseObservedUrl(r, rooms + extra), null); }
});

test('B4 table: IHG results keep the reviewed presentation rule and (2.7.2) accept added unregistered keys only', () => {
    const r = 'ihg.search', opaque = results + '&x=a&x=b';
    for (const [from, to] of [[results, reversed(results)], [results, results.replace('Tampa%2C%20FL', 'Tampa,+FL')], [results, results + '&setPMCookies=true'], [opaque, reversed(results) + '&setPMCookies=true&x=a&x=b'],
        [results, results + '&qSrt=sBR'], [results, reversed(results) + '&setPMCookies=true&qSrt=sBR'], [opaque, opaque + '&y=1&y=2']])
        assert.equal(equivalentObservedUrls(from!, to!, r), true, to);
    // ihg.rooms shares the IHG rule; other providers' routes keep the strict rule.
    const roomrate = results.replace('hotel-search', 'select-roomrate'), marriott = 'https://www.marriott.com/search/findHotels.mi?destinationAddress.destination=Miami&fromDate=2026-11-23';
    assert.equal(equivalentObservedUrls(roomrate, roomrate + '&qSrt=sBR', 'ihg.rooms'), true);
    assert.equal(equivalentObservedUrls(roomrate, set(roomrate, 'qAdlt', '1') + '&qSrt=sBR', 'ihg.rooms'), false);
    assert.equal(equivalentObservedUrls(rooms, rooms + '&qSrt=sBR', 'hilton.rooms'), false);
    assert.equal(equivalentObservedUrls(marriott, marriott + '&qSrt=sBR', 'marriott.search'), false);
    // Explicit (before, after) pairs: each comparison under test must be false on its own.
    const rejected: [string, string][] = [
        [results, set(results, 'qAdlt', '1') + '&qSrt=sBR'], [results, set(results, 'qCiD', '5') + '&qSrt=sBR'], [results, results.replace('&qChld=0', '') + '&qSrt=sBR'], [results + '&qSrt=sBR', results],
        [results, results.replace('hotel-search', 'select-roomrate') + '&qSrt=sBR'], [results, results.replace('www.ihg.com', 'm.ihg.com') + '&qSrt=sBR'], [results, results + '&qSrt=%FF'], [results, results + '&' + Array.from({length: 130}, (_, i) => 'k' + i).join('&')],
        [results, results + '&setPMCookies=false'], [results, results + '&setPMCookies=true&setPMCookies=true'],
        [results, set(results, 'qAdlt', '1')], [results, set(results, 'qDest', 'Miami')], [results, results + '&qDest=Tampa'],
        [opaque, opaque.replace('x=a&x=b', 'x=b&x=a')], [opaque, opaque.replace('x=a', 'x=c')], [opaque, opaque.replace('&x=b', '')], [opaque, opaque + '&x=c'],
        [results, results.replace('hotel-search', 'select-roomrate')], [results, results + '#top'], [results + '&setPMCookies=true', results],
    ];
    for (const [before, after] of rejected) assert.equal(equivalentObservedUrls(before, after, r), false, before + ' -> ' + after);
});

test('B4 cache order: slot guards first, then the pinned document page href, then route equivalence; all before dispatch', async t => {
    const input = {ctyhocn: 'TPAHHHX', arrivalDate: '2026-11-04', departureDate: '2026-11-06', language: 'en', displayCurrency: 'USD'};
    const setup = () => {
        const f = primitiveFixture({provider: 'hilton', href: rooms, html: ''}); t.after(f.close);
        f.win.eval("window.__ENV={DX_GRAPHQL_CLIENT_URI:'/graphql/customer'}");
        f.win.document.cookie = 'webGuestMetadata=' + encodeURIComponent(JSON.stringify({guestId: '12345678', webGuestTokenType: 'user', userRealm: 'guest'}));
        const sent: string[] = [];
        f.win.fetch = async (_url: unknown, init?: RequestInit) => { sent.push(JSON.parse(String(init?.body)).variables.cacheId); return new Response('{}', {headers: {'content-type': 'application/json'}}); };
        // Count the fixed, documentIds-targeted page-href probe.
        const original = f.api.scripting.executeScript.bind(f.api.scripting); let probes = 0;
        f.api.scripting.executeScript = (async (script: any) => { if (script.func === bundledPrimitiveInjections.probes.href) probes++; return original(script); }) as typeof original;
        return {f, sent, probes: () => probes};
    };
    const read = (f: ReturnType<typeof primitiveFixture>, document: any, change = {}) => f.execute('fetch.read', {document, endpoint: 'hilton.availability', input: {...input, ...change}, salt});
    // Accepted: the slot survives a reorder after one page-href probe of the pinned document.
    {
        const {f, sent, probes} = setup(); const document = await f.pin();
        await read(f, document); f.win.history.replaceState(null, '', reversed(rooms));
        const before = probes(); await read(f, document);
        assert.equal(probes() - before, 1); assert.equal(sent.length, 2); assert.equal(new Set(sent).size, 1);
    }
    // A scope change after a rewrite fails on the slot guard, before the probe or the equivalence.
    {
        const {f, sent, probes} = setup(); const document = await f.pin();
        await read(f, document); f.win.history.replaceState(null, '', reversed(rooms));
        const before = probes();
        await assert.rejects(read(f, document, {displayCurrency: 'EUR'}), (e: any) => e.code === 'unauthorized-endpoint');
        assert.equal(probes(), before); assert.equal(sent.length, 1);
    }
    // A replaced Chrome document is never served from the old slot, and no slot is minted for it.
    {
        const {f, sent} = setup(); const document = await f.pin();
        await read(f, document); f.replaceDocument();
        await assert.rejects(read(f, document));
        assert.equal(sent.length, 1);
    }
});

test('B4-labels: the pure refusal classifier returns one closed, value-free class or null', () => {
    const opaque = results + '&x=a&x=b', marriott = 'https://www.marriott.com/search/findHotels.mi?destinationAddress.destination=Miami&fromDate=2026-11-23';
    const cases: [string, string, string, string | null][] = [
        // Accepted by the reviewed recipes: no class.
        [results, reversed(results), 'ihg.search', null], [results, results + '&setPMCookies=true', 'ihg.search', null], [rooms, reversed(rooms), 'hilton.rooms', null],
        [marriott, marriott + '#/2/', 'marriott.search', null],
        // One class per refusal.
        [results, results + '&qSrt=sBR', 'ihg.search', null], [results, set(results, 'qAdlt', '1') + '&qSrt=sBR', 'ihg.search', 'added-key'], [rooms, rooms + '&flow=rooms', 'hilton.rooms', 'added-key'], [results, results + '&setPMCookies=false', 'ihg.search', 'added-key'],
        [results + '&setPMCookies=true', results, 'ihg.search', 'removed-key'], [rooms, rooms.replace('&displayCurrency=USD', ''), 'hilton.rooms', 'removed-key'],
        [results, set(results, 'qAdlt', '1'), 'ihg.search', 'changed-value'], [opaque, opaque.replace('x=a', 'x=c'), 'ihg.search', 'changed-value'], [results, results + '&qRms=1', 'ihg.search', 'changed-value'],
        [opaque, opaque.replace('x=a&x=b', 'x=b&x=a'), 'ihg.search', 'reordered-duplicate'],
        [results, results.replace('hotel-search', 'select-roomrate'), 'ihg.search', 'path'], [rooms, rooms.replace('www.hilton.com', 'm.hilton.com'), 'hilton.rooms', 'origin'],
        [results, results + '#top', 'ihg.search', 'fragment'], [marriott + '#/1/', marriott.replace('Miami', 'Boston') + '#/2/', 'marriott.search', 'changed-value'],
        [results, results + '&bad=%FF', 'ihg.search', 'malformed'], [results, results + '&long=' + 'a'.repeat(8192), 'ihg.search', 'malformed'], [results, 'not a url', 'ihg.search', 'malformed'],
        [results, results + '&nul=%00', 'ihg.search', null], [results, results + '&' + Array.from({length: 130}, (_, i) => 'k' + i).join('&'), 'ihg.search', 'malformed'],
    ];
    for (const [before, after, route, expected] of cases) assert.equal(urlRefusalClass(before, after, route as never), expected, before + ' -> ' + after.slice(0, 200));
    // Tamper: whatever the input, the result is null or one closed class; it never carries a key, value or URL, and never throws.
    const canary = 'private-canary';
    for (const after of [results + '&' + canary + '=1', results + '&qDest=' + canary, results.replace('hotel-search', canary), 'https://' + canary + '.example/', results + '#' + canary, results + '&a=%E0%A4%A', '', 'x'.repeat(9000)]) {
        for (const route of ['ihg.search', 'hilton.rooms', 'marriott.search', 'ihg.home'] as const) {
            const value = urlRefusalClass(results, after, route);
            assert.ok(value === null || (urlRefusalClasses as readonly string[]).includes(value), String(value));
            assert.doesNotMatch(String(value), /canary|https?:|qDest|=/);
        }
    }
    assert.equal(urlRefusalClass(undefined as never, null as never, 'ihg.search'), 'malformed');
    assert.equal(new Set(urlRefusalClasses).size, 10);
});

test('2.7.1: the two pair facts of a rejected IHG results pair; unknown outside ihg.search', () => {
    // x, y are synthetic unregistered names, not claimed live parameters.
    const opaque = results + '&x=a&x=b', pm = results + '&setPMCookies=true', missing = results.replace('&qChld=0', '');
    const rows: [string, string, string | null, boolean, boolean][] = [
        // before, after, existing class, addedUnregisteredOnly, registeredSame
        [results, set(results, 'qAdlt', '1') + '&y=1', 'added-key', false, false], // added plus changed stay
        [opaque, opaque.replace('&x=a&x=b', '') + '&y=1', 'added-key', false, true], // added plus removed opaque key
        [opaque, opaque.replace('x=a&x=b', 'x=a') + '&y=1', 'added-key', false, true], // added plus a value removed from a present key
        [opaque, opaque + '&x=c', 'changed-value', false, true], // a value added to an already-present key
        [opaque, opaque.replace('x=a&x=b', 'x=b&x=a'), 'reordered-duplicate', false, true], // reordered opaque duplicates
        [opaque, opaque.replace('x=a&x=b', 'x=b&x=a') + '&y=1', 'added-key', false, true],
        [results, results + '&qRms=1', 'changed-value', false, false], // a duplicated registered key
        [results, results + '&qRms=1&y=1', 'added-key', false, false],
        [results, results + '&y=1&setPMCookies=false', 'added-key', false, false], // invalid presentation
        [results, results + '&setPMCookies=false', 'added-key', false, false],
        [pm, results, 'removed-key', false, true], // removal of setPMCookies=true alone: not an opaque-only failure
        [pm, results + '&y=1', 'added-key', false, true], // its removal plus an opaque addition: not opaque-only either
        [results, results.replace('&qChld=0', '') + '&y=1', 'added-key', false, false],
        [results, results + '&y=%FF', 'malformed', false, false], [results, results + '&y=' + 'a'.repeat(8192), 'malformed', false, false], [results, 'not a url', 'malformed', false, false],
        [results, results.replace('hotel-search', 'select-roomrate') + '&y=1', 'path', false, false], [results, results + '#top', 'fragment', false, false],
    ];
    for (const [before, after, refusalClass, addedUnregisteredOnly, registeredSame] of rows) {
        const label = before.slice(100) + ' -> ' + after.slice(100, 260);
        assert.equal(equivalentObservedUrls(before, after, 'ihg.search'), false, label);
        assert.equal(urlRefusalClass(before, after, 'ihg.search'), refusalClass, label);
        assert.deepEqual(urlRefusalFacts(before, after, 'ihg.search'), {addedUnregisteredOnly, registeredSame}, label);
        // addedUnregisteredOnly implies registeredSame.
        assert.ok(!addedUnregisteredOnly || registeredSame, label);
    }
    // 2.7.2: an addition of unregistered keys alone is now equivalent: no class; the pure facts still describe it.
    for (const [before, after] of [[results, results + '&y=1'], [results, results + '&y=1&y=2'], [results, results + '&y=1&z='], [opaque, opaque + '&y=1'],
        [results, results + '&y=1&setPMCookies=true'], [results, reversed(results) + '&y=1'], [missing, missing + '&y=1']]) {
        assert.equal(equivalentObservedUrls(before!, after!, 'ihg.search'), true, after);
        assert.equal(urlRefusalClass(before!, after!, 'ihg.search'), null, after);
    }
    // The provider-owned table (registry/ihg.ts) registers IHG results only.
    assert.deepEqual(urlRefusalFactRoutes, ['ihg.search']);
    // Another provider's route, or ihg.rooms, carries no facts (unknown, not false).
    assert.equal(urlRefusalFacts(rooms, rooms + '&flow=rooms', 'hilton.rooms'), undefined);
    assert.equal(urlRefusalFacts(results, results + '&y=1', 'ihg.rooms'), undefined);
    // Never throws, never carries a key, value or URL.
    for (const after of [undefined, null, 42, '', 'x'.repeat(9000)] as never[]) assert.deepEqual(urlRefusalFacts(results, after, 'ihg.search'), {addedUnregisteredOnly: false, registeredSame: false});
});

const build = 'c'.repeat(64);
const pages = (url: string) => /^https:\/\/www\.(hilton|ihg|marriott)\.com\//.test(url) ? '<main><h1>Results</h1></main>' : undefined;

async function runtimeFixture(t: TestContext, hello: ReturnType<typeof allCapabilitiesHello> = allCapabilitiesHello()) {
    const root = await connectionRoot(build);
    const chrome = chromeMock({extensionId: root.connection.extensionId, pages});
    Object.assign(chrome.local, root.storage);
    const runtime = new ConnectorRuntime(chrome.api, {build, readFile: async name => name === transportConfigurationFile ? root.configuration : undefined, socketFactory: root.socketFactory, injections: bundledPrimitiveInjections, requestIntervalMs: 0});
    const clients: HotelConnectorClient[] = [];
    const references = new Map<string, Awaited<ReturnType<HotelConnectorClient['open']>>>();
    t.after(async () => {
        for (const client of clients) for (const reference of references.values()) await client.finish(reference).catch(() => {});
        for (const client of clients) await client.close();
        (await runtime.compose().catch(() => undefined))?.transport.stop();
        chrome.dispose(); root.cleanup();
    });
    assert.equal(await runtime.activate(), true);
    const client = await HotelConnectorClient.connect({enabled: true, root: root.root, hello, admissionMs: 8000});
    clients.push(client);
    /** One owned, pinned provider page. `rewrite` is the page's own history.replaceState, which Chrome reports as the tab URL. */
    const open = async (provider: 'hilton' | 'ihg' | 'marriott', route: 'hilton.rooms' | 'ihg.search' | 'marriott.search', href: string) => {
        if (!references.has(provider)) references.set(provider, await client.open({provider, purpose: 'search', admissionMs: 5000}));
        const reference = references.get(provider)!;
        const created = await client.call(reference, 'tab.create', {route, href, intentId: randomHex()});
        const ready = await client.call(reference, 'tab.wait', {tab: created.tab, ready: 'complete'});
        assert.equal(ready.route, route); assert.ok(ready.document);
        const tabId = [...chrome.tabs.values()].find(tab => tab.url === href)!.id!;
        const rewrite = (next: string) => { chrome.documents.get(tabId)!.dom.window.history.replaceState(null, '', next); chrome.tabs.get(tabId)!.url = next; };
        const probe = () => client.call(reference, 'document.probe', {document: ready.document!, facts: ['document.ready']});
        const executedIn = () => chrome.executed.filter(s => s.tabId === tabId).map(s => s.documentIds?.[0]).filter(Boolean);
        const close = () => client.call(reference, 'tab.close', {tab: created.tab}).catch(() => undefined);
        return {reference, tab: created.tab, document: ready.document!, tabId, rewrite, probe, executedIn, close};
    };
    return {chrome, client, open};
}

test('B4 composed: a Hilton rooms page that rewrites its query in place keeps its document; leaving the route is refused', async t => {
    const {client, open} = await runtimeFixture(t);
    const page = await open('hilton', 'hilton.rooms', rooms);
    const here = await client.call(page.reference, 'url.observe', {document: page.document, source: 'current-document'});
    page.rewrite(reversed(rooms.replace('USD', '%55SD')));
    assert.equal((await page.probe()).facts[0]!.value, 'complete');
    assert.equal((await client.call(page.reference, 'url.compare', {document: page.document, url: here.url, recipe: 'hilton.rooms-continuity'})).relation, 'equivalent');
    const after = await client.call(page.reference, 'url.observe', {document: page.document, source: 'current-document'});
    assert.deepEqual(after.public.map(v => v.key).sort(), ['arrivalDate', 'ctyhocn', 'departureDate', 'displayCurrency', 'room1NumAdults']);
    // Every injection so far targeted the one pinned Chrome document.
    assert.equal(new Set(page.executedIn()).size, 1);
    // An accepted rewrite grants no construction or navigation authority.
    await assert.rejects(client.call(page.reference, 'tab.navigate', {tab: page.tab, route: 'hilton.rooms', href: rooms + '&flow=rooms', actionId: randomHex()}), {code: 'unauthorized-origin'});
    await assert.rejects(client.call(page.reference, 'tab.create', {route: 'hilton.rooms', href: rooms + '&flow=rooms', intentId: randomHex()}), {code: 'unauthorized-origin'});
    page.rewrite(set(rooms, 'displayCurrency', 'EUR'));
    assert.equal((await page.probe()).facts[0]!.value, 'complete', 'a changed stay value on the same route keeps the document');
    // Query keys/values and fragments no longer matter for continuity; only the path (or origin/bounds) does.
    for (const ok of [reversed(rooms) + '&flow=rooms', reversed(rooms) + '&placeId=private-canary', rooms + '&ctyhocn=TPAHHHX', rooms + '#top']) {
        const fresh = await open('hilton', 'hilton.rooms', rooms);
        fresh.rewrite(ok);
        assert.equal((await fresh.probe()).facts[0]!.value, 'complete', ok);
        await fresh.close();
    }
    for (const bad of [rooms.replace('/rooms/', '/payment/'), rooms.replace('USD', 'US%FF')]) {
        const fresh = await open('hilton', 'hilton.rooms', rooms);
        fresh.rewrite(reversed(rooms));
        await fresh.probe();
        fresh.rewrite(bad);
        await assert.rejects(fresh.probe(), (e: any) => ['document-changed', 'unauthorized-origin'].includes(e.code) && !/canary|https?:/.test(JSON.stringify(e)), bad);
        await fresh.close();
    }
    await page.close();
});

test('B4 composed: IHG results accept in-place rewrites on the route (setPMCookies, reorder, qSrt=sBR, a changed stay); another path and a replaced document are refused', async t => {
    const {chrome, client, open} = await runtimeFixture(t);
    const page = await open('ihg', 'ihg.search', results);
    const here = await client.call(page.reference, 'url.observe', {document: page.document, source: 'current-document'});
    page.rewrite(reversed(results) + '&setPMCookies=true');
    await page.probe();
    assert.equal((await client.call(page.reference, 'url.compare', {document: page.document, url: here.url, recipe: 'ihg.search-presentation'})).relation, 'equivalent');
    page.rewrite(reversed(results) + '&setPMCookies=true&qSrt=sBR');
    await page.probe();
    assert.equal((await client.call(page.reference, 'url.compare', {document: page.document, url: here.url, recipe: 'ihg.search-presentation'})).relation, 'equivalent');
    page.rewrite(set(results, 'qAdlt', '1') + '&setPMCookies=true&qSrt=sBR');
    // The harness verifies the stay; the channel keeps the document and reports the same route as equivalent.
    assert.equal((await client.call(page.reference, 'url.compare', {document: page.document, url: here.url, recipe: 'ihg.search-presentation'})).relation, 'equivalent');
    await page.probe();
    // A foreign path on the same origin.
    const other = await open('ihg', 'ihg.search', results);
    other.rewrite(results.replace('/hotel-search?', '/hotel-search-other?'));
    await assert.rejects(other.probe(), (e: any) => ['document-changed', 'unauthorized-origin'].includes(e.code));
    // A different Chrome document at the identical URL: the old handle never reaches it.
    const replaced = await open('ihg', 'ihg.search', results);
    const before = replaced.executedIn().at(-1);
    chrome.replaceDocument(replaced.tabId);
    await assert.rejects(replaced.probe());
    assert.ok(replaced.executedIn().every(id => id === before), 'no injection reached the replacement');
    for (const p of [page, other, replaced]) await p.close();
});

test('live regression: IHG results and a Marriott results shell rewrite their own URL in place; the binding rebases and later reads and tab.state continue', async t => {
    const {client, open} = await runtimeFixture(t);
    // IHG (aa6b9b5 live): the page first adds qSrt=sBR, then changes an unregistered key's value; stay keys unchanged.
    const ihg = await open('ihg', 'ihg.search', results);
    for (const next of [results + '&qSrt=sBR', results + '&qSrt=sBR&qWch=0', results + '&qSrt=sDD&qWch=1']) {
        ihg.rewrite(next);
        assert.equal((await ihg.probe()).facts[0]!.value, 'complete', next);
        const state = await client.call(ihg.reference, 'tab.state', {tab: ihg.tab});
        assert.equal(state.document?.id, ihg.document.id, 'tab.state keeps the same document handle');
        const here = await client.call(ihg.reference, 'url.observe', {document: ihg.document, source: 'current-document'});
        assert.equal(here.public.find(v => v.key === 'qAdlt')?.value, '2', 'the observed stay is reported for the harness to verify');
    }
    // Marriott (live): the direct results URL loads a shell that rewrites its URL in place.
    const marriott = await open('marriott', 'marriott.search', searchURL);
    const shell = reversed(set(searchURL, 'fromDate', '11/23/2026')) + '&isSearch=true&deviceType=desktop-web&view=list';
    marriott.rewrite(shell);
    assert.equal((await marriott.probe()).facts[0]!.value, 'complete');
    assert.equal((await client.call(marriott.reference, 'tab.state', {tab: marriott.tab})).document?.id, marriott.document.id);
    // Leaving the registered route still refuses.
    marriott.rewrite(searchURL.replace('findHotels.mi', 'findHotels2.mi'));
    await assert.rejects(marriott.probe(), (e: any) => ['document-changed', 'unauthorized-origin'].includes(e.code));
    for (const p of [ihg, marriott]) await p.close();
});

test('live regression: a Marriott results shell rewrite that adds a fragment and changes a fixed presentation value keeps the document; leaving the path refuses with value-free channel facts', async t => {
    const {client, open} = await runtimeFixture(t, {...allCapabilitiesHello(), protocols: [{major: 1, minMinor: 0, maxMinor: refusalDiagnosticMinor}]});
    const marriott = await open('marriott', 'marriott.search', searchURL);
    const here = await client.call(marriott.reference, 'url.observe', {document: marriott.document, source: 'current-document'});
    // Neither URL passes parseObservedUrl (unregistered fragment, view=grid is not the registered view=list).
    const shell = searchURL + '&view=grid&opaque=1#results';
    assert.equal(parseObservedUrl('marriott.search', shell), null);
    marriott.rewrite(shell);
    assert.equal((await marriott.probe()).facts[0]!.value, 'complete');
    assert.equal((await client.call(marriott.reference, 'tab.state', {tab: marriott.tab})).document?.id, marriott.document.id);
    assert.equal((await client.call(marriott.reference, 'url.compare', {document: marriott.document, url: here.url, recipe: 'marriott.results-presentation'})).relation, 'equivalent');
    marriott.rewrite(searchURL + '&view=grid#/x/');
    assert.equal((await marriott.probe()).facts[0]!.value, 'complete', 'a second in-place rewrite from an unparsed href also continues');
    // Navigation authority is unchanged: the rewritten URL is not a constructible target.
    await assert.rejects(client.call(marriott.reference, 'tab.navigate', {tab: marriott.tab, route: 'marriott.search', href: shell, actionId: randomHex()}), {code: 'unauthorized-origin'});
    marriott.rewrite(searchURL.replace('findHotels.mi', 'findHotels2.mi') + '&secret=private-canary');
    const error = await marriott.probe().then(() => assert.fail('expected a refusal'), (e: any) => e);
    assert.equal(error.code, 'document-changed');
    assert.deepEqual(error.diagnostic?.channel, {originSame: true, pathSame: false, routeBefore: 'marriott.search', routeAfter: 'none', fragmentBefore: true, fragmentAfter: false,
        keysAdded: ['secret'], keysRemoved: ['view'], keysAddedCount: 1, keysRemovedCount: 1});
    assert.doesNotMatch(JSON.stringify(error.diagnostic), /private-canary|https?:|Miami/);
    assert.equal(refusalChannelText(error), 'origin-same-yes_path-same-no_route-marriott.search>none_fragment-yes>no_added-secret-n1_removed-view-n1');
    await marriott.close();
});

test('B4 composed: a visible pending navigation is refused; a hidden foreign destination cannot carry an injection across', async t => {
    const {chrome, client, open} = await runtimeFixture(t);
    const visible = await open('hilton', 'hilton.rooms', rooms);
    chrome.navigatePending(visible.tabId, set(rooms, 'ctyhocn', 'TPADTHF'));
    await assert.rejects(visible.probe(), {code: 'document-changed'});
    chrome.commit(visible.tabId);
    await assert.rejects(visible.probe());
    const hidden = await open('hilton', 'hilton.rooms', rooms);
    const pinned = hidden.executedIn().at(-1);
    chrome.navigatePending(hidden.tabId, 'https://example.org/foreign');
    // The outgoing document is still current: the read runs there, and only there.
    await hidden.probe();
    chrome.commit(hidden.tabId);
    await assert.rejects(hidden.probe());
    assert.ok(hidden.executedIn().every(id => id === pinned), 'every injection targeted the pinned document');
    for (const p of [visible, hidden]) await p.close();
});
