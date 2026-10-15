// R-compose (map §5 row 1): the composed Hotels 1.0 worker runtime against a
// synthetic Chrome and a real fixture CLI host on loopback. The composite executor
// dispatches to N3 primitives, N5 credentials and the N2 tab adapter; the runtime
// stays inert without delivered configuration, clears the 0.3 IHG ownership record
// (D-rest-1 I1) and wakes from every caller. Rule 11: temporary roots only.
import {isolatedHome} from './fixtures/legacy-install/isolated-home.js';
import test, {type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {bundledPrimitiveInjections} from './fixtures/hotel-primitives.js';
import {allCapabilitiesHello, chromeMock, connectionRoot} from './fixtures/hotel-connector-runtime.js';
import {connectorCapabilities, methods, negotiate} from '../src/hotel/connector/contract.js';
import {sessionCapabilities, type ExecutionContext} from '../src/hotel/connector/transport/session.js';
import {randomHex} from '../src/hotel/connector/transport/wire.js';
import {ConnectorRuntime, leaseStorageKey, legacyIhgOwnershipKey, wakeAlarm} from '../src/hotel/connector/runtime/composition.js';
import {composedCapabilities, connectorHello, connectorRelease} from '../src/hotel/connector/runtime/hello.js';
import {connectorBuild} from '../src/hotel/connector/runtime/build.js';
import {transportConfigurationFile} from '../src/hotel/connector/runtime/configuration.js';
import {HotelConnectorClient} from '../../hotel-harness/src/connector/client.js';

const build = 'c'.repeat(64);
const hiltonLogin = 'https://www.hilton.com/en/hilton-honors/login/';
const pages = (url: string) => url.startsWith('https://www.hilton.com/') || url.startsWith('https://www.ihg.com/') ? '<main><h1>Hilton Honors</h1><form><label for="u">Username</label><input id="u"></form></main>' : undefined;
const packageDirectory = path.resolve(import.meta.dirname, '..');

async function runtimeFixture(t: TestContext, options: {configured?: boolean; installation?: boolean; hello?: string; beforeScript?(script: {world: string; args: unknown[]}): void; heldLoading?(url: string): boolean} = {}) {
    const root = await connectionRoot(options.hello ?? build);
    const files: Record<string, string> = options.configured === false ? {} : {[transportConfigurationFile]: root.configuration};
    const chrome = chromeMock({extensionId: root.connection.extensionId, pages, beforeScript: options.beforeScript, heldLoading: options.heldLoading});
    if (options.installation !== false) Object.assign(chrome.local, root.storage);
    const runtime = new ConnectorRuntime(chrome.api, {build, readFile: async name => files[name], socketFactory: root.socketFactory, injections: bundledPrimitiveInjections, requestIntervalMs: 0});
    const clients: HotelConnectorClient[] = [];
    t.after(async () => {
        for (const client of clients) await client.close();
        (await runtime.compose().catch(() => undefined))?.transport.stop();
        chrome.dispose(); root.cleanup();
    });
    const connect = async (admissionMs = 8000) => { const client = await HotelConnectorClient.connect({enabled: true, root: root.root, hello: allCapabilitiesHello(), admissionMs}); clients.push(client); return client; };
    return {root, chrome, runtime, files, connect};
}

test('HOME is isolated', () => { assert.ok(isolatedHome); });

test('one composed capability list: sessions plus every composed executor method plus extended capabilities, exactly N0', async t => {
    assert.deepEqual([...composedCapabilities].sort(), [...connectorCapabilities].sort());
    const f = await runtimeFixture(t);
    const composed = await f.runtime.compose();
    assert.ok(composed);
    assert.deepEqual([...composed.sessions.capabilities].sort(), [...composedCapabilities].sort());
    assert.deepEqual([...composed.executor.capabilities, ...sessionCapabilities].sort(), [...composedCapabilities].sort());
    for (const method of ['tab.wait', 'human.wait', 'consent.request', 'tab.navigate', 'credentials.submit'] as const) assert.ok(composed.executor.capabilities.includes(methods[method].capability), method);
    // The installer's hello is this hello; a client requiring every capability negotiates.
    assert.deepEqual(negotiate(allCapabilitiesHello(), connectorHello(build)), {ok: true, protocol: {major: 1, minor: 0}});
    assert.equal(connectorBuild, '0'.repeat(64), 'source keeps the zero placeholder; build-hotel.mjs substitutes D');
});

test('manifest 1.0.0, the IHG/Marriott host permissions granted with the deliberate load (D-rest-1 I2) and the 1.0 entry in the bundle', () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(packageDirectory, 'manifest.hotel.json'), 'utf8'));
    assert.equal(manifest.version, connectorRelease);
    assert.deepEqual(manifest.host_permissions, ['https://www.hilton.com/*', 'https://www.ihg.com/*', 'https://www.marriott.com/*', 'http://127.0.0.1/*']);
    assert.equal(manifest.optional_host_permissions, undefined);
    assert.deepEqual(manifest.permissions, ['alarms', 'offscreen', 'scripting', 'storage']);
    assert.equal(manifest.background.service_worker, 'worker.js'); assert.equal(manifest.background.type, undefined);
    const inventory = JSON.parse(fs.readFileSync(path.join(packageDirectory, 'hotel-bundle.json'), 'utf8'));
    assert.equal(inventory.scripts['worker.js'], 'src/hotel/connector/runtime/entry.ts');
    assert.equal(inventory.scripts['bridge-wakeup.js'], 'src/hotel/connector/runtime/wakeup-page.ts');
    const entry = fs.readFileSync(path.join(packageDirectory, inventory.scripts['worker.js']), 'utf8');
    assert.deepEqual([...entry.matchAll(/^importScripts\(([^)]*)\);/gm)].map(m => m[1]), ["'hotel-injections.js'"]);
    assert.ok(entry.indexOf("importScripts('hotel-injections.js');") < entry.indexOf('startConnectorRuntime(chrome'), 'injections load before connector initialization');
});

test('inert without delivered configuration, a stored installation ID, or its own exact hello; retries on the next wake', async t => {
    const f = await runtimeFixture(t, {configured: false});
    assert.equal(await f.runtime.wake(), false);
    assert.equal(await f.runtime.compose(), undefined);
    f.files[transportConfigurationFile] = '{"enabled":true}';
    assert.equal(await f.runtime.wake(), false, 'malformed configuration is inert');
    f.files[transportConfigurationFile] = f.root.configuration;
    assert.equal(await f.runtime.wake(), true, 'configuration delivered after start is picked up by the next wake');

    const other = await runtimeFixture(t, {hello: 'd'.repeat(64)});
    assert.equal(await other.runtime.wake(), false, 'a discovery hello naming another build never starts the transport');
    const missing = await runtimeFixture(t, {installation: false});
    assert.equal(await missing.runtime.wake(), false, 'no installation ID: nothing is generated');
    assert.deepEqual(missing.chrome.local, {});
});

test('D-rest-1 I1: the 0.3 IHG human-ownership record is cleared before the lifecycle exists', async t => {
    const f = await runtimeFixture(t);
    f.chrome.local[legacyIhgOwnershipKey] = {tabId: 7, nonce: 'legacy'};
    const composed = await f.runtime.compose();
    assert.ok(composed);
    assert.equal(Object.hasOwn(f.chrome.local, legacyIhgOwnershipKey), false);
});

test('mocked-chrome worker connects to the fixture CLI host; a client requiring every primitive runs tabs, documents, navigation and human sign-in', async t => {
    const f = await runtimeFixture(t);
    assert.equal(await f.runtime.activate(), true);
    assert.deepEqual(f.chrome.alarms.get(wakeAlarm), {periodInMinutes: 0.5});
    const client = await f.connect();
    const reference = await client.open({provider: 'hilton', purpose: 'authentication', admissionMs: 5000});
    assert.ok(f.chrome.local[leaseStorageKey], 'the site lease is journaled in chrome.storage.local');
    const created = await client.call(reference, 'tab.create', {route: 'hilton.login', href: hiltonLogin, intentId: randomHex()});
    // Like real Chrome: the navigation is still pending when tab.create returns.
    assert.equal(created.owned, true); assert.equal(created.route, null); assert.equal(created.ready, 'loading'); assert.equal(created.document, null);
    const waited = await client.call(reference, 'tab.wait', {tab: created.tab, ready: 'complete'});
    assert.deepEqual(waited.tab, created.tab); assert.equal(waited.route, 'hilton.login');
    assert.equal(waited.document?.kind, 'document', 'a complete owned tab carries its pinned document');
    const probe = await client.call(reference, 'document.probe', {document: waited.document!, facts: ['document.ready']});
    assert.equal(probe.document.id, waited.document!.id);
    await client.call(reference, 'tab.navigate', {tab: created.tab, route: 'hilton.search', href: 'https://www.hilton.com/en/search/?query=Miami', actionId: randomHex()});
    const navigated = await client.call(reference, 'tab.wait', {tab: created.tab, ready: 'complete'});
    assert.equal(navigated.route, 'hilton.search'); assert.notEqual(navigated.document?.id, waited.document?.id, 'a navigation pins a new document');
    await assert.rejects(client.call(reference, 'tab.navigate', {tab: created.tab, route: 'hilton.login', href: 'https://www.ihg.com/', actionId: randomHex()}), {code: 'unauthorized-origin'});
    await client.call(reference, 'tab.navigate', {tab: created.tab, route: 'hilton.login', href: hiltonLogin, actionId: randomHex()});
    assert.equal((await client.call(reference, 'tab.wait', {tab: created.tab, ready: 'complete'})).route, 'hilton.login');
    // Human sign-in: a settled departure from the login route completes the wait.
    const tabId = [...f.chrome.tabs.values()].find(tab => tab.url?.startsWith(hiltonLogin))!.id!;
    setTimeout(() => { void f.chrome.api.tabs.update(tabId, {url: 'https://www.hilton.com/en/hilton-honors/guest/my-account/'}); }, 700);
    assert.deepEqual(await client.call(reference, 'human.wait', {tab: created.tab, purpose: 'sign-in', durationMs: 20000}, {timeoutMs: 20000}), {ended: 'completed'});
    assert.equal(f.chrome.tabs.get(tabId)!.active, true, 'the sign-in tab was presented');
    assert.deepEqual(await client.call(reference, 'tab.close', {tab: created.tab}), {confirmed: true});
    assert.deepEqual(await client.finish(reference), {closed: true, cleanup: 'complete'});
    assert.equal(f.chrome.tabs.size, 0);
    assert.deepEqual((f.chrome.local[leaseStorageKey] as {leases: unknown[]}).leases, [], 'settled lease released');
});

test('human.wait ends closed when the human closes the tab; settle closes every remaining owned tab', async t => {
    const f = await runtimeFixture(t);
    assert.equal(await f.runtime.wake(), true);
    const client = await f.connect();
    const reference = await client.open({provider: 'hilton', purpose: 'authentication', admissionMs: 5000});
    const created = await client.call(reference, 'tab.create', {route: 'hilton.login', href: hiltonLogin, intentId: randomHex()});
    await client.call(reference, 'tab.wait', {tab: created.tab, ready: 'complete'});
    const tabId = [...f.chrome.tabs.keys()][0]!;
    setTimeout(() => { void f.chrome.close(tabId); }, 700);
    assert.deepEqual(await client.call(reference, 'human.wait', {tab: created.tab, purpose: 'sign-in'}, {timeoutMs: 20000}), {ended: 'closed'});
    await client.call(reference, 'tab.create', {route: 'hilton.login', href: hiltonLogin, intentId: randomHex()});
    assert.equal(f.chrome.tabs.size, 1);
    assert.deepEqual(await client.finish(reference), {closed: true, cleanup: 'complete'});
    assert.equal(f.chrome.tabs.size, 0, 'N2 end with the shared deadline closed the open tab');
});

test('consent.request opens connect.html, answers only that page, and returns the human decision; closing it declines', async t => {
    const f = await runtimeFixture(t);
    const composed = (await f.runtime.compose())!;
    const owner = {clientId: randomHex(), operationId: randomHex(), epoch: composed.sessions.epoch};
    const bound: unknown[] = [];
    const context: ExecutionContext = {owner, provider: 'marriott', deadline: Date.now() + 20000, signal: new AbortController().signal,
        bindHandle: binding => { bound.push(binding); }, capture() {}, retainPrivateBytes() {}, report429: async () => {}};
    const consent = (nonce: string) => composed.executor.execute({protocol: 1, requestId: randomHex(), owner, method: 'consent.request', deadline: context.deadline,
        params: {provider: 'marriott', candidate: {kind: 'private-result', id: randomHex()}, purpose: 'new-account-binding', nonce}}, context) as Promise<any>;
    const nonce = randomHex(), pending = consent(nonce);
    let tab; while (!(tab = f.chrome.pageTab('connect.html'))) await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(tab.url, `chrome-extension://${f.root.connection.extensionId}/connect.html?nonce=${nonce}`);
    assert.equal(tab.active, true);
    assert.equal(await f.chrome.message({type: 'hotel-confirmation-ready', nonce}, {...f.chrome.sender(tab), url: tab.url + '&x=1'}), undefined, 'another page URL is ignored');
    assert.deepEqual(await f.chrome.message({type: 'hotel-confirmation-ready', nonce}, f.chrome.sender(tab)), {source: 'marriott'});
    assert.equal(await f.chrome.message({type: 'hotel-confirmation-choice', nonce, choice: 'connect'}, f.chrome.sender(tab, 'other-document')), undefined, 'another document cannot choose');
    assert.deepEqual(await f.chrome.message({type: 'hotel-confirmation-choice', nonce, choice: 'connect'}, f.chrome.sender(tab)), {accepted: true});
    const confirmed = await pending;
    assert.equal(confirmed.decision, 'confirmed'); assert.equal(confirmed.nonce, nonce); assert.equal(confirmed.consent.kind, 'consent');
    assert.equal(f.chrome.pageTab('connect.html'), undefined, 'the consent page is closed afterwards');
    assert.equal(bound.length, 1);

    const second = randomHex(), declined = consent(second);
    while (!(tab = f.chrome.pageTab('connect.html'))) await new Promise(resolve => setTimeout(resolve, 10));
    await f.chrome.close(tab.id!);
    assert.equal((await declined).decision, 'declined');
});

test('wake callers: the reconnect alarm and the offscreen probe message wake the transport; other senders are ignored', async t => {
    const f = await runtimeFixture(t);
    let wakes = 0;
    const original = f.runtime.wake.bind(f.runtime);
    f.runtime.wake = async () => { wakes++; return original(); };
    for (const fn of f.chrome.listeners.alarm) fn({name: wakeAlarm});
    for (const fn of f.chrome.listeners.alarm) fn({name: 'unrelated'});
    const page = `chrome-extension://${f.root.connection.extensionId}/bridge-wakeup.html`;
    for (const fn of f.chrome.listeners.message) fn({type: 'hotel-bridge-available'}, {id: f.root.connection.extensionId, url: page}, () => {});
    for (const fn of f.chrome.listeners.message) fn({type: 'hotel-bridge-available'}, {id: f.root.connection.extensionId, url: page.replace('bridge-wakeup', 'sites')}, () => {});
    for (const fn of f.chrome.listeners.installed) fn();
    while (wakes < 3) await new Promise(resolve => setTimeout(resolve, 10));
    await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal(wakes, 3);
    const client = await f.connect();
    assert.ok(client);
});

test('a retained IHG anchor whose primitive release fails is not confirmed closed: cleanup unconfirmed, tab open, lease kept', async t => {
    let failRelease = false;
    const f = await runtimeFixture(t, {beforeScript: script => {
        const request = script.args[0] as {operation?: string} | undefined;
        if (failRelease && script.world === 'ISOLATED' && request?.operation === 'release') throw new Error('Frame with ID 0 was removed.');
    }});
    assert.equal(await f.runtime.wake(), true);
    const client = await f.connect();
    const run = async () => {
        const reference = await client.open({provider: 'ihg', purpose: 'search', admissionMs: 5000});
        const created = await client.call(reference, 'tab.create', {route: 'ihg.home', href: 'https://www.ihg.com/hotels/us/en/reservation', intentId: randomHex()});
        assert.ok((await client.call(reference, 'tab.wait', {tab: created.tab, ready: 'complete'})).document);
        await client.call(reference, 'tab.retain', {tab: created.tab, purpose: 'ihg-anchor'});
        return reference;
    };
    failRelease = true;
    const reference = await run();
    assert.deepEqual(await client.finish(reference), {closed: true, cleanup: 'unconfirmed'});
    assert.equal(f.chrome.tabs.size, 1, 'the anchor tab stays open');
    assert.equal((f.chrome.local['hotelsConnectorTabLedgerV1'] as {anchor: {state: string}}).anchor.state, 'retained');
    assert.equal((f.chrome.local[leaseStorageKey] as {leases: unknown[]}).leases.length, 1, 'the site lease is not released');
    // The unconfirmed result is not cached: once the fault is gone, the wake path retries settlement.
    failRelease = false;
    assert.equal(await f.runtime.wake(), true);
    assert.deepEqual((f.chrome.local[leaseStorageKey] as {leases: unknown[]}).leases, [], 'retried cleanup released the lease');
    assert.equal(f.chrome.tabs.size, 1, 'the retained anchor stays open by design');
    const next = await client.open({provider: 'ihg', purpose: 'search', admissionMs: 5000});
    assert.equal((await client.call(next, 'operation.state', {})).state, 'active', 'the next IHG operation is admitted');
    assert.deepEqual(await client.finish(next), {closed: true, cleanup: 'complete'});
});

test('an unconfirmed same-site cleanup is retried before the next admission, which waits for it to release', async t => {
    let failRelease = true, releases = 0;
    const f = await runtimeFixture(t, {beforeScript: script => {
        const request = script.args[0] as {operation?: string} | undefined;
        if (script.world === 'ISOLATED' && request?.operation === 'release') { releases++; if (failRelease) throw new Error('Frame with ID 0 was removed.'); }
    }});
    assert.equal(await f.runtime.wake(), true);
    const client = await f.connect();
    const first = await client.open({provider: 'ihg', purpose: 'search', admissionMs: 5000});
    const created = await client.call(first, 'tab.create', {route: 'ihg.home', href: 'https://www.ihg.com/hotels/us/en/reservation', intentId: randomHex()});
    await client.call(first, 'tab.wait', {tab: created.tab, ready: 'complete'});
    await client.call(first, 'tab.retain', {tab: created.tab, purpose: 'ihg-anchor'});
    assert.deepEqual(await client.finish(first), {closed: true, cleanup: 'unconfirmed'});
    // Still failing: the retry before admission cannot confirm, so exclusivity holds.
    await assert.rejects(client.open({provider: 'ihg', purpose: 'search', admissionMs: 1500}), {code: 'admission-timeout'});
    const attempts = releases;
    failRelease = false;
    const next = await client.open({provider: 'ihg', purpose: 'search', admissionMs: 5000});
    assert.ok(releases > attempts, 'settlement was re-run, not answered from a cached failure');
    assert.equal((await client.call(next, 'operation.state', {})).state, 'active');
    assert.equal((f.chrome.local[leaseStorageKey] as {leases: {owner: {operationId: string}}[]}).leases.length, 1, 'only the new operation holds the lease');
    assert.deepEqual(await client.finish(next), {closed: true, cleanup: 'complete'});
});

test('a retained IHG anchor with successful primitive settlement completes cleanup and releases the lease', async t => {
    const f = await runtimeFixture(t);
    assert.equal(await f.runtime.wake(), true);
    const client = await f.connect();
    const reference = await client.open({provider: 'ihg', purpose: 'search', admissionMs: 5000});
    const created = await client.call(reference, 'tab.create', {route: 'ihg.home', href: 'https://www.ihg.com/hotels/us/en/reservation', intentId: randomHex()});
    await client.call(reference, 'tab.wait', {tab: created.tab, ready: 'complete'});
    await client.call(reference, 'tab.retain', {tab: created.tab, purpose: 'ihg-anchor'});
    assert.deepEqual(await client.finish(reference), {closed: true, cleanup: 'complete'});
    assert.equal(f.chrome.tabs.size, 1, 'the retained anchor stays open by design');
    assert.deepEqual((f.chrome.local[leaseStorageKey] as {leases: unknown[]}).leases, []);
});

// L-ready: heavy provider pages commit and become interactive long before Chrome reports
// the tab complete (0.3 accepted such committed documents). Modelled like real Chrome:
// tab status stays `loading` while the committed document's readyState is `interactive`.
const ihgHome = 'https://www.ihg.com/hotels/us/en/reservation';
async function heldIhg(t: TestContext) {
    const f = await runtimeFixture(t, {heldLoading: url => url === ihgHome});
    assert.equal(await f.runtime.wake(), true);
    const client = await f.connect();
    const reference = await client.open({provider: 'ihg', purpose: 'search', admissionMs: 5000});
    const created = await client.call(reference, 'tab.create', {route: 'ihg.home', href: ihgHome, intentId: randomHex()});
    const tabId = () => [...f.chrome.tabs.values()].find(tab => tab.url === ihgHome)!.id!;
    const probe = async (document: NonNullable<typeof created.document>) => (await client.call(reference, 'document.probe', {document, facts: ['document.ready']})).facts[0]!.value;
    return {f, client, reference, tab: created.tab, tabId, probe};
}

test('a tab Chrome still reports loading gives an interactive handle once its committed document is interactive; complete keeps its meaning', async t => {
    const {f, client, reference, tab, tabId, probe} = await heldIhg(t);
    const waited = await client.call(reference, 'tab.wait', {tab, ready: 'interactive'});
    assert.equal(waited.ready, 'interactive'); assert.equal(waited.route, 'ihg.home');
    assert.equal(waited.document?.kind, 'document', 'the committed interactive document is pinned');
    assert.equal(f.chrome.tabs.get(tabId())!.status, 'loading', 'Chrome still reports loading');
    assert.equal(await probe(waited.document!), 'interactive', 'reads target the exact pinned document');
    const state = await client.call(reference, 'tab.state', {tab});
    assert.equal(state.ready, 'interactive'); assert.equal(state.document?.id, waited.document!.id, 'tab.state sees the same document while loading');
    await assert.rejects(client.call(reference, 'tab.wait', {tab, ready: 'complete'}, {timeoutMs: 400}), {code: 'timeout'}, 'complete still waits for Chrome complete');
    f.chrome.finishLoading(tabId());
    const complete = await client.call(reference, 'tab.wait', {tab, ready: 'complete'});
    assert.equal(complete.ready, 'complete');
    assert.equal(complete.document?.id, waited.document!.id, 'one document keeps one handle across loading -> complete');
    assert.equal(await probe(complete.document!), 'complete');
    assert.deepEqual(await client.finish(reference), {closed: true, cleanup: 'complete'});
});

test('a committed document still in readyState loading gives no handle; the wait returns once that document is interactive', async t => {
    const {f, client, reference, tab, tabId} = await heldIhg(t);
    while (!f.chrome.documents.has(tabId())) await new Promise(resolve => setTimeout(resolve, 5));
    f.chrome.setReady(tabId(), 'loading');
    const state = await client.call(reference, 'tab.state', {tab});
    assert.equal(state.ready, 'loading'); assert.equal(state.document, null);
    const pending = client.call(reference, 'tab.wait', {tab, ready: 'interactive', pollMs: 100});
    await new Promise(resolve => setTimeout(resolve, 200));
    const before = f.chrome.documents.get(tabId())!.id;
    f.chrome.setReady(tabId(), 'interactive');
    const waited = await pending;
    assert.equal(waited.ready, 'interactive'); assert.ok(waited.document);
    assert.equal(f.chrome.documents.get(tabId())!.id, before, 'the same Chrome document');
    assert.deepEqual(await client.finish(reference), {closed: true, cleanup: 'complete'});
});

test('a document replaced while loading is refused: the old handle fails and the new document gets its own handle only once interactive', async t => {
    const {f, client, reference, tab, tabId, probe} = await heldIhg(t);
    const first = await client.call(reference, 'tab.wait', {tab, ready: 'interactive'});
    assert.ok(first.document);
    f.chrome.replaceDocument(tabId());
    const state = await client.call(reference, 'tab.state', {tab});
    assert.equal(state.ready, 'loading'); assert.equal(state.document, null, 'the replacement is still loading: no handle');
    // Chrome itself refuses the documentIds-targeted read of a document the tab no longer
    // shows (N3 reports that refusal as internal-error); a URL change gives document-changed.
    const refused = (error: {code?: string}) => ['document-changed', 'internal-error'].includes(error.code ?? '');
    await assert.rejects(probe(first.document!), refused, 'the replaced document handle is refused');
    const pending = client.call(reference, 'tab.wait', {tab, ready: 'interactive', pollMs: 100});
    await new Promise(resolve => setTimeout(resolve, 150));
    f.chrome.setReady(tabId(), 'interactive');
    const second = await pending;
    assert.equal(second.ready, 'interactive'); assert.ok(second.document);
    assert.notEqual(second.document!.id, first.document!.id, 'a new document never inherits the old handle');
    await assert.rejects(probe(first.document!), refused);
    assert.equal(await probe(second.document!), 'interactive');
    assert.deepEqual(await client.finish(reference), {closed: true, cleanup: 'complete'});
});

test('a hidden pending navigation is refused: the outgoing document never reads as interactive while Chrome loads', async t => {
    const {f, client, reference, tab, tabId} = await heldIhg(t);
    const first = await client.call(reference, 'tab.wait', {tab, ready: 'interactive'});
    f.chrome.finishLoading(tabId());
    assert.equal((await client.call(reference, 'tab.wait', {tab, ready: 'complete'})).document?.id, first.document!.id);
    // A site-directed navigation to a destination outside the host permissions: Chrome keeps
    // the old document and its committed URL, reports loading and hides the pending URL.
    const id = tabId();
    f.chrome.navigatePending(id, 'https://foreign.example/next');
    const shown = await f.chrome.api.tabs.get(id);
    assert.equal(shown.status, 'loading'); assert.equal(shown.url, ihgHome); assert.equal(shown.pendingUrl, undefined);
    assert.ok(f.chrome.documents.has(id), 'the outgoing document is still current');
    const state = await client.call(reference, 'tab.state', {tab});
    assert.equal(state.ready, 'loading'); assert.equal(state.document, null, 'the document last seen complete is not a new commit');
    await assert.rejects(client.call(reference, 'tab.wait', {tab, ready: 'interactive', pollMs: 100}, {timeoutMs: 400}), {code: 'timeout'});
    assert.deepEqual(await client.finish(reference), {closed: true, cleanup: 'complete'});
});

test('a loading tab whose DOM is already complete is not interactive evidence (it may be navigating away unseen)', async t => {
    const {f, client, reference, tab, tabId} = await heldIhg(t);
    while (!f.chrome.documents.has(tabId())) await new Promise(resolve => setTimeout(resolve, 5));
    f.chrome.setReady(tabId(), 'complete');
    f.chrome.navigatePending(tabId(), 'https://foreign.example/next');
    const state = await client.call(reference, 'tab.state', {tab});
    assert.equal(state.ready, 'loading'); assert.equal(state.document, null);
    await assert.rejects(client.call(reference, 'tab.wait', {tab, ready: 'interactive', pollMs: 100}, {timeoutMs: 400}), {code: 'timeout'});
    assert.deepEqual(await client.finish(reference), {closed: true, cleanup: 'complete'});
});
