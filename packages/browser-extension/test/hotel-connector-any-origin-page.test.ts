// Hotels 1.0 any-page channel: an owned tab on any https page of the provider's registered origin
// reports its URL and binds a route-null document; generic reads (dom.read, url.observe,
// document.probe) work there; tab.create/tab.navigate may target any such URL. Off-origin pages
// stay refused, route-specific authorities stay route-bound, and secret control values never leave.
// Live 2026-10-19: Marriott's rateListMenu.mi redirects to an unregistered www.marriott.com path.
// Rule 11: temporary roots only.
import {isolatedHome} from './fixtures/legacy-install/isolated-home.js';
import test, {type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {bundledPrimitiveInjections} from './fixtures/hotel-primitives.js';
import {allCapabilitiesHello, chromeMock, connectionRoot} from './fixtures/hotel-connector-runtime.js';
import {randomHex} from '../src/hotel/connector/transport/wire.js';
import {ConnectorRuntime} from '../src/hotel/connector/runtime/composition.js';
import {transportConfigurationFile} from '../src/hotel/connector/runtime/configuration.js';
import {HotelConnectorClient} from '../../hotel-harness/src/connector/client.js';
import {originHref} from '../src/hotel/connector/url-policy.js';

const build = 'c'.repeat(64);
const secret = 'PASSWORD-CANARY-91f2', card = '4111111111111111';
const search = 'https://www.marriott.com/search/findHotels.mi?destinationAddress.destination=Miami';
const landing = 'https://www.marriott.com/reservation/availabilitySearch.mi?propertyCode=MIAXX&fromDate=11%2F23%2F2026&isRateCalendar=true';
const pages = (url: string) => url.startsWith('https://www.marriott.com/')
    ? `<main><h1>Deluxe King</h1><p class="rate">USD 289</p><a href="/reservation/rateListMenu.mi?propertyCode=MIAXX">Rates</a>
       <form><input type="password" value="${secret}"><input name="cardNumber" value="${card}"><input id="email" value="guest@example.com"></form></main>` : undefined;
const settle = (ms = 10) => new Promise(resolve => setTimeout(resolve, ms));

async function fixture(t: TestContext) {
    const root = await connectionRoot(build);
    const chrome = chromeMock({extensionId: root.connection.extensionId, pages});
    Object.assign(chrome.local, root.storage);
    const runtime = new ConnectorRuntime(chrome.api, {build, readFile: async name => name === transportConfigurationFile ? root.configuration : undefined, socketFactory: root.socketFactory, injections: bundledPrimitiveInjections, requestIntervalMs: 0});
    const clients: HotelConnectorClient[] = [];
    t.after(async () => {
        for (const client of clients) await client.close();
        (await runtime.compose().catch(() => undefined))?.transport.stop();
        chrome.dispose(); root.cleanup();
    });
    assert.equal(await runtime.wake(), true);
    const client = await HotelConnectorClient.connect({enabled: true, root: root.root, hello: allCapabilitiesHello(), admissionMs: 8000});
    clients.push(client);
    const reference = await client.open({provider: 'marriott', purpose: 'search', admissionMs: 5000});
    return {chrome, client, reference};
}

test('HOME is isolated', () => { assert.ok(isolatedHome); });

test('a site redirect to an unregistered same-origin path reports its URL and binds a route-null document that generic reads use', async t => {
    const {chrome, client, reference} = await fixture(t);
    const created = await client.call(reference, 'tab.create', {route: 'marriott.search', href: search, intentId: randomHex()});
    const first = await client.call(reference, 'tab.wait', {tab: created.tab, ready: 'complete'});
    assert.equal(first.route, 'marriott.search'); assert.equal(first.href, search);
    const id = [...chrome.tabs.values()].find(tab => tab.url === search)!.id!;
    await chrome.api.tabs.update(id, {url: landing});
    while (chrome.documents.get(id)?.dom.window.location.href !== landing) await settle();
    const state = await client.call(reference, 'tab.wait', {tab: created.tab, ready: 'complete'});
    assert.deepEqual([state.route, state.href, state.ready, state.document?.kind, state.pageDisposition], [null, landing, 'complete', 'document', undefined]);
    assert.deepEqual((await client.call(reference, 'tab.state', {tab: created.tab})).document, state.document, 'the same document handle');
    const document = state.document!;
    // dom.read: text and attributes; secret controls never export their value.
    const heading = await client.call(reference, 'dom.read', {document, selector: 'h1, .rate', fields: ['text']});
    assert.deepEqual(heading.rows.map(row => row.text), ['Deluxe King', 'USD 289']);
    const inputs = await client.call(reference, 'dom.read', {document, selector: 'input', fields: ['text', 'attributes'], attributeNames: ['value', 'type', 'name']});
    assert.equal(inputs.total, 3);
    const text = JSON.stringify(inputs);
    assert.ok(!text.includes(secret) && !text.includes(card), text);
    assert.ok(text.includes('guest@example.com'), 'an ordinary control keeps its public attribute');
    // url.observe: the full URL with every query key and value.
    const url = await client.call(reference, 'url.observe', {document, source: 'current-document'});
    assert.equal(url.route, null); assert.equal(url.href, landing);
    assert.deepEqual(url.public, [{key: 'propertyCode', value: 'MIAXX'}, {key: 'fromDate', value: '11/23/2026'}, {key: 'isRateCalendar', value: 'true'}]);
    // Generic document facts.
    const probe = await client.call(reference, 'document.probe', {document, facts: ['document.ready', 'document.same', 'page.password-visible']});
    assert.deepEqual(probe.facts.map(f => [f.id, f.value]), [['document.ready', 'complete'], ['document.same', 'true'], ['page.password-visible', 'true']]);
    // Route-specific authority stays route-bound: no registered extraction or recipe on this page.
    await assert.rejects(client.call(reference, 'document.extract', {document, authority: 'marriott.room-rates', selectors: ['main'], fields: ['text']}), {code: 'unauthorized-origin'});
    await assert.rejects(client.call(reference, 'url.transform', {document, url: url.url, recipe: 'marriott.requested-stay', input: {destination: 'Miami', checkIn: '2026-11-23', checkOut: '2026-11-25', adults: 2}}));
    // A dom.click keeps the channel invariants: a same-origin link is clicked in place.
    const link = await client.call(reference, 'dom.read', {document, selector: 'a', fields: ['node']});
    const clicked = await client.call(reference, 'dom.click', {document, node: link.rows[0]!.node!, actionId: randomHex()});
    assert.equal(clicked.clicked, true);
    await client.call(reference, 'tab.close', {tab: created.tab});
    await client.finish(reference);
});

test('tab.create and tab.navigate accept any https URL of the provider origin without a route; off-origin and route-mismatched targets stay refused', async t => {
    const {chrome, client, reference} = await fixture(t);
    for (const href of ['https://foreign.example/reservation/rateListMenu.mi', 'http://www.marriott.com/reservation/rateListMenu.mi', 'https://user:pw@www.marriott.com/x', 'https://www.hilton.com/en/']) {
        await assert.rejects(client.call(reference, 'tab.create', {href, intentId: randomHex()}), {code: 'unauthorized-origin'}, href);
    }
    // A registered route still requires its own URL.
    await assert.rejects(client.call(reference, 'tab.create', {route: 'marriott.search', href: landing, intentId: randomHex()}), {code: 'unauthorized-origin'});
    const created = await client.call(reference, 'tab.create', {href: landing, intentId: randomHex()});
    const opened = await client.call(reference, 'tab.wait', {tab: created.tab, ready: 'complete'});
    assert.deepEqual([opened.route, opened.href, opened.document?.kind], [null, landing, 'document']);
    const other = 'https://www.marriott.com/reservation/rateListMenu.mi?propertyCode=MIAXX&roomCount=1&numAdultsPerRoom=2';
    await client.call(reference, 'tab.navigate', {tab: created.tab, href: other, actionId: randomHex()});
    const id = [...chrome.tabs.values()].find(tab => tab.url === other)!.id!;
    while (chrome.documents.get(id)?.dom.window.location.href !== other) await settle();
    const moved = await client.call(reference, 'tab.wait', {tab: created.tab, ready: 'complete'});
    assert.deepEqual([moved.route, moved.href], ['marriott.rooms', other], 'a registered path keeps its route');
    await assert.rejects(client.call(reference, 'tab.navigate', {tab: created.tab, href: 'https://foreign.example/', actionId: randomHex()}), {code: 'unauthorized-origin'});
    // The site sends the tab off-origin: the existing origin-left refusal, never a URL or document.
    await chrome.api.tabs.update(id, {url: 'https://foreign.example/elsewhere'});
    while (chrome.tabs.get(id)!.url !== 'https://foreign.example/elsewhere' || chrome.tabs.get(id)!.status !== 'complete') await settle();
    await assert.rejects(client.call(reference, 'tab.state', {tab: created.tab}), {code: 'ownership-mismatch'});
    await client.finish(reference);
});

test('originHref: exact https provider origin, generic bounds, no userinfo', () => {
    assert.equal(originHref('https://www.marriott.com/any/path?x=1#y', 'marriott'), true);
    for (const href of ['http://www.marriott.com/', 'https://marriott.com/', 'https://www.marriott.com.evil.example/', 'https://a:b@www.marriott.com/', 'https://www.marriott.com/%E0%A4%A', 'https://www.marriott.com/ x', 'https://www.marriott.com/?' + 'a=1&'.repeat(200), 42])
        assert.equal(originHref(href, 'marriott'), false, String(href));
    assert.equal(originHref('https://www.marriott.com/', 'hilton'), false);
});
