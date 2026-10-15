// B2-P Stage 1: provider refusal attribution on the composed runtime (ConnectorRuntime over a
// Chrome-shaped mock, packaged injections). The page rewrites its own URL with
// history.replaceState; `chromeSees` controls whether Chrome's tab URL already shows it.
// Synthetic classes here are controls, not live observations. Rule 11: temporary roots only.
import {isolatedHome} from './fixtures/legacy-install/isolated-home.js';
import test, {type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {bundledPrimitiveInjections, salt} from './fixtures/hotel-primitives.js';
import {allCapabilitiesHello, chromeMock, connectionRoot} from './fixtures/hotel-connector-runtime.js';
import {randomHex} from '../src/hotel/connector/transport/wire.js';
import {ConnectorRuntime} from '../src/hotel/connector/runtime/composition.js';
import {transportConfigurationFile} from '../src/hotel/connector/runtime/configuration.js';
import {HotelConnectorClient} from '../../hotel-harness/src/connector/client.js';

const build = 'c'.repeat(64);
const rooms = 'https://www.hilton.com/en/book/reservation/rooms/?ctyhocn=TPAHHHX&arrivalDate=2026-11-04&departureDate=2026-11-06&room1NumAdults=2&displayCurrency=USD';
const results = 'https://www.ihg.com/hotels/us/en/find-hotels/hotel-search?qDest=Tampa%2C%20FL&qCiD=4&qCoD=6&qCiMy=102026&qCoMy=102026&qAdlt=2&qRms=1&qChld=0&qRtP=6CBARC';
const reversed = (href: string) => href.split('?')[0] + '?' + href.split('?')[1]!.split('&').reverse().join('&');
const pages = (url: string) => /^https:\/\/www\.(hilton|ihg)\.com\//.test(url) ? '<main><h1>Results</h1></main>' : undefined;
const availability = {arrivalDate: '2026-11-04', departureDate: '2026-11-06', ctyhocn: 'TPAHHHX', language: 'en', numAdults: 2, numChildren: 0, numRooms: 1, displayCurrency: 'USD', specialRates: {hhonors: false}, knownGuest: true, modifyingReservation: false, childAges: null, adjoiningRoomStay: false};
const catalog = {address: 'Tampa, FL', language: 'en', placeId: null, queryLimit: 150};

test('HOME is isolated', () => { assert.ok(isolatedHome); });

async function runtimeFixture(t: TestContext) {
    const root = await connectionRoot(build);
    const chrome = chromeMock({extensionId: root.connection.extensionId, pages});
    Object.assign(chrome.local, root.storage);
    const runtime = new ConnectorRuntime(chrome.api, {build, readFile: async name => name === transportConfigurationFile ? root.configuration : undefined, socketFactory: root.socketFactory, injections: bundledPrimitiveInjections, requestIntervalMs: 0});
    const references = new Map<string, Awaited<ReturnType<HotelConnectorClient['open']>>>();
    let client: HotelConnectorClient | undefined;
    t.after(async () => {
        for (const reference of references.values()) await client?.finish(reference).catch(() => {});
        await client?.close();
        (await runtime.compose().catch(() => undefined))?.transport.stop();
        chrome.dispose(); root.cleanup();
    });
    assert.equal(await runtime.activate(), true);
    client = await HotelConnectorClient.connect({enabled: true, root: root.root, hello: allCapabilitiesHello(), admissionMs: 8000});
    const open = async (provider: 'hilton' | 'ihg', route: 'hilton.rooms' | 'ihg.search', href: string) => {
        if (!references.has(provider)) references.set(provider, await client!.open({provider, purpose: 'search', admissionMs: 5000}));
        const reference = references.get(provider)!;
        const created = await client!.call(reference, 'tab.create', {route, href, intentId: randomHex()}) as any;
        const ready = await client!.call(reference, 'tab.wait', {tab: created.tab, ready: 'complete'}) as any;
        const tabId = Math.max(...[...chrome.tabs.values()].map((tab: any) => tab.id));
        const win = () => chrome.documents.get(tabId)!.dom.window;
        const rewrite = (next: string, chromeSees: boolean) => { win().history.replaceState(null, '', next); if (chromeSees) chrome.tabs.get(tabId)!.url = next; };
        const call = (method: string, params: Record<string, unknown>) => client!.call(reference, method as never, {document: ready.document, ...params} as never);
        const code = (work: Promise<unknown>) => work.then(() => 'ok', (e: any) => e.code as string);
        return {call, code, rewrite, win, replace: () => chrome.replaceDocument(tabId)};
    };
    return {chrome, open};
}

test('B2-P H-e: a Hilton pricing fetch refused by the page before any cache selection reports the page code and stays latched', async t => {
    const {open} = await runtimeFixture(t);
    const page = await open('hilton', 'hilton.rooms', rooms);
    // Control: a non-pricing endpoint on the same disagreement already reported the page code.
    const other = await open('hilton', 'hilton.rooms', rooms);
    other.rewrite(reversed(rooms), false);
    assert.equal(await other.code(other.call('fetch.read', {endpoint: 'hilton.catalog', input: catalog, salt})), 'unauthorized-origin');
    page.rewrite(reversed(rooms), false);
    assert.equal(await page.code(page.call('fetch.read', {endpoint: 'hilton.availability', input: availability, salt})), 'unauthorized-origin');
    // Chrome and the page agree again; the slot's pending reservation still refuses (fail closed).
    page.rewrite(rooms, true); page.win().history.replaceState(null, '', rooms);
    assert.equal(await page.code(page.call('fetch.read', {endpoint: 'hilton.availability', input: availability, salt})), 'unauthorized-endpoint');
});
