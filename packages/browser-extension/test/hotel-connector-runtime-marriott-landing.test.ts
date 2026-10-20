// N3 review 1: Marriott's account landing only ends a human sign-in wait. Through the composed
// runtime it is no route: no route-bound tab.create/tab.navigate target and no route-specific
// authority; the any-page channel binds only a route-null document. Rule 11: temporary roots only.
import {isolatedHome} from './fixtures/legacy-install/isolated-home.js';
import test, {type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {bundledPrimitiveInjections} from './fixtures/hotel-primitives.js';
import {allCapabilitiesHello, chromeMock, connectionRoot} from './fixtures/hotel-connector-runtime.js';
import {randomHex} from '../src/hotel/connector/transport/wire.js';
import {ConnectorRuntime} from '../src/hotel/connector/runtime/composition.js';
import {transportConfigurationFile} from '../src/hotel/connector/runtime/configuration.js';
import {HotelConnectorClient} from '../../hotel-harness/src/connector/client.js';

const build = 'c'.repeat(64);
const login = 'https://www.marriott.com/sign-in.mi', landing = 'https://www.marriott.com/loyalty/myAccount/default.mi';
const pages = (url: string) => url.startsWith('https://www.marriott.com/') ? '<main><h1>Marriott Bonvoy</h1><form><label for="u">Email</label><input id="u"><input type="password"></form></main>' : undefined;

async function runtimeFixture(t: TestContext) {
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
    assert.equal(await runtime.activate(), true);
    const client = await HotelConnectorClient.connect({enabled: true, root: root.root, hello: allCapabilitiesHello(), admissionMs: 8000});
    clients.push(client);
    return {chrome, client};
}

test('HOME is isolated', () => { assert.ok(isolatedHome); });

test('the Marriott account landing grants no navigation or document authority, yet ends a sign-in wait', async t => {
    const {chrome, client} = await runtimeFixture(t);
    const reference = await client.open({provider: 'marriott', purpose: 'authentication', admissionMs: 5000});
    // Not a creation or navigation target.
    await assert.rejects(client.call(reference, 'tab.create', {route: 'marriott.account' as never, href: landing, intentId: randomHex()}), {code: 'invalid-input'});
    await assert.rejects(client.call(reference, 'tab.create', {route: 'marriott.login', href: landing, intentId: randomHex()}), {code: 'unauthorized-origin'});
    const created = await client.call(reference, 'tab.create', {route: 'marriott.login', href: login, intentId: randomHex()});
    const signIn = await client.call(reference, 'tab.wait', {tab: created.tab, ready: 'complete'});
    assert.equal(signIn.route, 'marriott.login'); assert.equal(signIn.document?.kind, 'document');
    await assert.rejects(client.call(reference, 'tab.navigate', {tab: created.tab, route: 'marriott.login', href: landing, actionId: randomHex()}), {code: 'unauthorized-origin'});
    // The site redirects the owned tab to the landing: complete, no route; the any-page channel
    // reports its URL and binds a route-null document that carries no route-specific authority.
    const tabId = [...chrome.tabs.values()].find(tab => tab.url === login)!.id!;
    await chrome.api.tabs.update(tabId, {url: landing});
    const landed = await client.call(reference, 'tab.wait', {tab: created.tab, ready: 'complete'});
    assert.equal(landed.route, null); assert.equal(landed.href, landing); assert.equal(landed.document?.kind, 'document');
    await assert.rejects(client.call(reference, 'fetch.read', {document: landed.document!, endpoint: 'marriott.identity', input: {}, salt: 'b'.repeat(64)}));
    await assert.rejects(client.call(reference, 'url.navigate', {document: landed.document!, url: {kind: 'private-url', id: 'a'.repeat(32)}, tab: created.tab, recipe: 'marriott.requested-results', actionId: randomHex()}));
    // The old sign-in document is gone: nothing can be probed or fetched on the landing through it.
    await assert.rejects(client.call(reference, 'document.probe', {document: signIn.document!, facts: ['document.ready']}));
    await assert.rejects(client.call(reference, 'fetch.read', {document: signIn.document!, endpoint: 'marriott.identity', input: {}, salt: 'b'.repeat(64)}));
    // Wait completion: a fresh sign-in tab settling on the landing completes human.wait.
    const second = await client.call(reference, 'tab.create', {route: 'marriott.login', href: login, intentId: randomHex()});
    await client.call(reference, 'tab.wait', {tab: second.tab, ready: 'complete'});
    const secondId = [...chrome.tabs.values()].find(tab => tab.url === login)!.id!;
    setTimeout(() => { void chrome.api.tabs.update(secondId, {url: landing}); }, 700);
    assert.deepEqual(await client.call(reference, 'human.wait', {tab: second.tab, purpose: 'sign-in', durationMs: 20000}, {timeoutMs: 20000}), {ended: 'completed'});
    for (const tab of [created.tab, second.tab]) await client.call(reference, 'tab.close', {tab});
    await client.finish(reference);
});
