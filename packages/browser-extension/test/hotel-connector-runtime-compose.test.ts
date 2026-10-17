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
import {allCapabilitiesHello, chromeMock, connectionRoot, type ChromeMockOptions} from './fixtures/hotel-connector-runtime.js';
import {setAttachmentSink, type RefusalRecord} from '../src/hotel/connector/primitives/refusal-diagnostics.js';
import {connectorCapabilities, methods, negotiate, tabObservationBudget} from '../src/hotel/connector/contract.js';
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

async function runtimeFixture(t: TestContext, options: {configured?: boolean; installation?: boolean; hello?: string; beforeScript?(script: {world: string; args: unknown[]}): void; heldLoading?(url: string): boolean;
    scriptDelay?: ChromeMockOptions['scriptDelay']; syncCommit?: boolean} = {}) {
    const root = await connectionRoot(options.hello ?? build);
    const files: Record<string, string> = options.configured === false ? {} : {[transportConfigurationFile]: root.configuration};
    const chrome = chromeMock({extensionId: root.connection.extensionId, pages, beforeScript: options.beforeScript, heldLoading: options.heldLoading, scriptDelay: options.scriptDelay, syncCommit: options.syncCommit});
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

// 2.10.1: generic tab observation and bounded attachment, through the real host/session
// deadline path (fixture CLI host -> worker sessions -> composed executor -> synthetic Chrome).
// A gate holds chosen injections like a slow renderer; Chrome never cancels them.
function gate() {
    let open!: () => void; let closed = true;
    const opened = new Promise<void>(resolve => { open = () => { closed = false; resolve(); }; });
    return {get closed() { return closed; }, wait: () => opened, open};
}
const isPin = (script: {func: unknown; frameIds?: number[]}) => script.func === bundledPrimitiveInjections.probes.pin && !!script.frameIds;
const isReady = (script: {func: unknown}) => script.func === bundledPrimitiveInjections.probes.ready;
const isKernelPin = (script: {func: unknown; args: unknown[]}) => script.func === bundledPrimitiveInjections.document.ihg && (script.args[0] as {operation?: string} | undefined)?.operation === 'pin';
const settle = (ms = 50) => new Promise(resolve => setTimeout(resolve, ms));

type Script = Parameters<NonNullable<ChromeMockOptions['scriptDelay']>>[0];
async function observedIhg(t: TestContext, options: {hold?: (script: Script) => boolean; delay?: (script: Script) => Promise<void> | undefined; heldLoading?: boolean; syncCommit?: boolean} = {}) {
    const held = gate();
    const f = await runtimeFixture(t, {heldLoading: options.heldLoading ? url => url === ihgHome : undefined, syncCommit: options.syncCommit,
        scriptDelay: script => options.delay ? options.delay(script) : held.closed && options.hold?.(script) ? held.wait() : undefined});
    assert.equal(await f.runtime.wake(), true);
    const client = await f.connect();
    const reference = await client.open({provider: 'ihg', purpose: 'search', admissionMs: 5000});
    const tabId = () => [...f.chrome.tabs.values()].find(tab => tab.url === ihgHome)?.id;
    const count = (match: (script: {func: unknown; args: unknown[]; frameIds?: number[]}) => boolean) => f.chrome.scripts.filter(match).length;
    return {f, client, reference, tabId, count, held};
}

test('2.10.1 slow initial pin: tab.state (omitted-timeout 2.5 s default) returns the acquired lifecycle state without a document; no overlapping retry, no late binding', async t => {
    let holding = false;
    const {f, client, reference, tabId, count, held} = await observedIhg(t, {hold: script => holding && isPin(script)});
    const created = await client.call(reference, 'tab.create', {route: 'ihg.home', href: ihgHome, intentId: randomHex()});
    while (f.chrome.tabs.get(tabId() ?? -1)?.status !== 'complete') await settle(5);
    const records: RefusalRecord[] = [];
    setAttachmentSink(record => { records.push(record); }); t.after(() => setAttachmentSink(record => console.info('hotel-connector-attachment ' + JSON.stringify(record))));
    holding = true;
    const started = Date.now();
    const state = await client.call(reference, 'tab.state', {tab: created.tab});
    assert.ok(Date.now() - started < methods['tab.state'].defaultTimeoutMs, 'answered inside the legacy default budget');
    assert.deepEqual({...state, tab: undefined}, {tab: undefined, document: null, route: 'ihg.home', ready: 'complete', owned: true}, 'the acquired lifecycle state, no synthesized document');
    assert.equal(count(isPin), 1); assert.equal(count(isKernelPin), 0);
    const timing = records.at(-1)!;
    assert.deepEqual([timing.kind, timing.method, timing.provider, timing.lifecycle, timing.attachment, timing.identity], ['attachment-timing', 'tab.state', 'ihg', 'completed', 'timeout', 'timeout']);
    assert.equal('initialization' in timing || 'readiness' in timing, false, 'phases that never ran are omitted');
    // The pin is still in flight: a later observation neither overlaps it nor reports a document.
    const again = await client.call(reference, 'tab.state', {tab: created.tab}, {timeoutMs: 600});
    assert.equal(again.document, null); assert.equal(count(isPin), 1, 'no overlapping identity pin while the first is unsettled');
    // The late pin result binds nothing and initializes no document state.
    held.open(); await settle(100);
    assert.equal(count(isKernelPin), 0, 'a late identity result never continues into binding');
    const fresh = await client.call(reference, 'tab.state', {tab: created.tab});
    assert.equal(fresh.ready, 'complete'); assert.equal(fresh.document?.kind, 'document', 'the next observation pins normally');
    assert.equal(count(isKernelPin), 1);
    assert.deepEqual(await client.finish(reference), {closed: true, cleanup: 'complete'});
});

test('2.10.1 slow existing-document readiness: no stale interactive answer, then the generic probe of the same binding; the kernel pin never re-runs', async t => {
    let holding = false;
    const {f, client, reference, tabId, count, held} = await observedIhg(t, {heldLoading: true, hold: script => holding && isReady(script)});
    const created = await client.call(reference, 'tab.create', {route: 'ihg.home', href: ihgHome, intentId: randomHex()});
    const first = await client.call(reference, 'tab.wait', {tab: created.tab, ready: 'interactive'});
    assert.equal(first.ready, 'interactive'); assert.ok(first.document);
    assert.equal(count(isKernelPin), 1);
    holding = true;
    const slow = await client.call(reference, 'tab.state', {tab: created.tab}, {timeoutMs: 800});
    assert.deepEqual([slow.ready, slow.document], ['loading', null], 'the earlier interactive answer is not reused as a fresh observation');
    held.open(); holding = false; await settle(50);
    for (let i = 0; i < 3; i++) {
        const state = await client.call(reference, 'tab.state', {tab: created.tab});
        assert.equal(state.ready, 'interactive'); assert.equal(state.document?.id, first.document!.id, 'the previously interactive binding');
    }
    assert.equal(count(isKernelPin), 1, 'repeated observations never reinitialize document state (nodes, actions)');
    // Every generic readiness read targeted the exact current Chrome document with its href.
    const document = f.chrome.documents.get(tabId()!)!.id;
    for (const script of f.chrome.scripts.filter(isReady)) { assert.deepEqual(script.documentIds, [document]); assert.deepEqual(script.args, [ihgHome]); assert.equal(script.world, 'ISOLATED'); }
    assert.ok(count(isReady) >= 4);
    assert.deepEqual(await client.finish(reference), {closed: true, cleanup: 'complete'});
});

test('2.10.1 a document pinned at DOM loading uses the kernel pin reply, then becomes interactive on a later attachment through the generic probe only', async t => {
    const {f, client, reference, tabId, count} = await observedIhg(t, {heldLoading: true});
    const created = await client.call(reference, 'tab.create', {route: 'ihg.home', href: ihgHome, intentId: randomHex()});
    while (!f.chrome.documents.has(tabId() ?? -1)) await settle(5);
    f.chrome.setReady(tabId()!, 'loading');
    const loading = await client.call(reference, 'tab.state', {tab: created.tab});
    assert.deepEqual([loading.ready, loading.document], ['loading', null]);
    assert.deepEqual([count(isKernelPin), count(isReady)], [1, 0], 'a newly bound document uses its kernel pin reply, no second readiness injection');
    f.chrome.setReady(tabId()!, 'interactive');
    const interactive = await client.call(reference, 'tab.state', {tab: created.tab});
    assert.equal(interactive.ready, 'interactive'); assert.ok(interactive.document);
    assert.deepEqual([count(isKernelPin), count(isReady)], [1, 1], 'the existing binding is asked by the generic probe, never re-pinned');
    // DOM complete under a loading tab is still insufficient (it may be navigating away).
    f.chrome.setReady(tabId()!, 'complete');
    const complete = await client.call(reference, 'tab.state', {tab: created.tab});
    assert.deepEqual([complete.ready, complete.document], ['loading', null]);
    assert.deepEqual(await client.finish(reference), {closed: true, cleanup: 'complete'});
});

test('2.10.1 a complete wait polls lifecycle only, then attaches once', async t => {
    const {f, client, reference, tabId, count} = await observedIhg(t, {heldLoading: true});
    const created = await client.call(reference, 'tab.create', {route: 'ihg.home', href: ihgHome, intentId: randomHex()});
    while (!f.chrome.documents.has(tabId() ?? -1)) await settle(5);
    await settle(50);
    const before = f.chrome.scripts.length;
    const waiting = client.call(reference, 'tab.wait', {tab: created.tab, ready: 'complete', pollMs: 100});
    await settle(600);
    assert.equal(f.chrome.scripts.length, before, 'no injection while Chrome reports loading');
    f.chrome.finishLoading(tabId()!);
    const waited = await waiting;
    assert.equal(waited.ready, 'complete'); assert.ok(waited.document);
    assert.deepEqual(f.chrome.scripts.slice(before).map(script => isPin(script) ? 'pin' : isKernelPin(script) ? 'kernel-pin' : 'other'), ['pin', 'kernel-pin'], 'one attachment, no readiness probe');
    assert.equal(count(isReady), 0);
    assert.deepEqual(await client.finish(reference), {closed: true, cleanup: 'complete'});
});

test('2.10.1 a never-settling injection: observations stay inconclusive without overlap; cleanup waits, then closes the owned tab', async t => {
    let holding = false;
    const {f, client, reference, tabId, count} = await observedIhg(t, {hold: script => holding && isPin(script)});
    const created = await client.call(reference, 'tab.create', {route: 'ihg.home', href: ihgHome, intentId: randomHex()});
    while (f.chrome.tabs.get(tabId() ?? -1)?.status !== 'complete') await settle(5);
    holding = true;
    for (let i = 0; i < 3; i++) assert.equal((await client.call(reference, 'tab.state', {tab: created.tab}, {timeoutMs: 500})).document, null);
    await assert.rejects(client.call(reference, 'tab.wait', {tab: created.tab, ready: 'interactive', pollMs: 100}, {timeoutMs: 500}).then(state => { if (!state.document) throw Object.assign(new Error('no document'), {code: 'no-document'}); return state; }), {code: 'no-document'});
    assert.equal(count(isPin), 1, 'one injection in flight, never retried');
    assert.equal(count(isKernelPin), 0);
    // Cleanup does not claim quiescence for the unsettled injection; N2 confirms the tab closed.
    assert.deepEqual(await client.call(reference, 'operation.close', {}, {timeoutMs: 3000}), {closed: true, cleanup: 'complete'});
    assert.equal(f.chrome.tabs.size, 0, 'the owned tab was closed');
    assert.deepEqual((f.chrome.local[leaseStorageKey] as {leases: unknown[]}).leases, []);
});

test('2.10.1 optional attachment after create, navigate and adopt: a completed lifecycle transition returns without a document, never effect-unknown', async t => {
    let holding = false;
    const first = gate(); let current = first;
    const {f, client, reference, tabId} = await observedIhg(t, {syncCommit: true, delay: script => holding && isPin(script) ? current.wait() : undefined});
    holding = true;
    const created = await client.call(reference, 'tab.create', {route: 'ihg.home', href: ihgHome, intentId: randomHex()}, {timeoutMs: 1500});
    assert.deepEqual([created.ready, created.route, created.document, created.owned], ['complete', 'ihg.home', null, true], 'create: the authoritative tab result');
    const navigated = await client.call(reference, 'tab.navigate', {tab: created.tab, route: 'ihg.home', href: ihgHome, actionId: randomHex()}, {timeoutMs: 1500});
    assert.deepEqual([navigated.ready, navigated.document], ['complete', null], 'navigate: completed, not effect-unknown');
    first.open(); holding = false; await settle(50);
    const state = await client.call(reference, 'tab.state', {tab: created.tab});
    assert.ok(state.document, 'the harness obtains readiness separately');
    const {resource} = await client.call(reference, 'tab.retain', {tab: created.tab, purpose: 'ihg-anchor'});
    assert.deepEqual(await client.call(reference, 'operation.cancel', {}), {cancelled: true, effects: 'known', cleanup: 'complete'}, 'no uncertain effect was recorded');
    const next = await client.open({provider: 'ihg', purpose: 'search', admissionMs: 5000});
    const regate = gate();
    holding = true; current = regate;
    const adopted = await client.call(next, 'tab.adopt', {resource, purpose: 'ihg-anchor'}, {timeoutMs: 1500});
    assert.deepEqual([adopted.ready, adopted.document, adopted.owned], ['complete', null, true], 'adopt: the transferred tab without a document');
    assert.equal((await client.call(next, 'operation.state', {})).state, 'active');
    regate.open(); holding = false; await settle(50);
    assert.ok((await client.call(next, 'tab.state', {tab: adopted.tab})).document, 'the adopted tab attaches once the renderer answers');
    void tabId;
    assert.deepEqual(await client.call(next, 'operation.close', {}, {timeoutMs: 3000}), {closed: true, cleanup: 'complete'});
});

test('2.10.1 cancellation and operation expiry stay terminal: no lifecycle state is returned for them', async t => {
    let holding = false;
    const {f, client, reference, tabId, count} = await observedIhg(t, {hold: script => holding && isPin(script)});
    const created = await client.call(reference, 'tab.create', {route: 'ihg.home', href: ihgHome, intentId: randomHex()});
    while (f.chrome.tabs.get(tabId() ?? -1)?.status !== 'complete') await settle(5);
    holding = true;
    const pending = client.call(reference, 'tab.state', {tab: created.tab}, {timeoutMs: 8000});
    await settle(200);
    const cancelled = client.cancel(reference);
    await assert.rejects(pending, {code: 'cancelled'});
    await cancelled;
    assert.equal(count(isKernelPin), 0, 'the cancelled attachment binds nothing');

    // Operation expiry: a negotiated budget above the legacy tab.wait maximum is accepted but
    // never outlives the original operation deadline on an indefinitely loading tab.
    const held = await observedIhg(t, {heldLoading: true});
    assert.deepEqual(await held.client.finish(held.reference), {closed: true, cleanup: 'complete'});
    const expiring = await held.client.open({provider: 'ihg', purpose: 'search', admissionMs: 5000, durationMs: 2500});
    const tab = (await held.client.call(expiring, 'tab.create', {route: 'ihg.home', href: ihgHome, intentId: randomHex()})).tab;
    assert.ok(allCapabilitiesHello().requiredCapabilities.includes(tabObservationBudget.capability));
    const started = Date.now();
    await assert.rejects(held.client.call(expiring, 'tab.wait', {tab, ready: 'complete'}, {timeoutMs: methods['tab.wait'].maxTimeoutMs * 2}), (error: {code?: string}) => ['timeout', 'cancelled'].includes(error.code ?? ''));
    assert.ok(Date.now() - started < 5000, 'bounded by the original operation deadline');
});

test('2.10.1 a successful interactive wait records its lifecycle phase with the attachment that answered it (delayed lifecycle reads)', async t => {
    const {f, client, reference, tabId} = await observedIhg(t, {heldLoading: true});
    const created = await client.call(reference, 'tab.create', {route: 'ihg.home', href: ihgHome, intentId: randomHex()});
    while (!f.chrome.documents.has(tabId() ?? -1)) await settle(5);
    f.chrome.setReady(tabId()!, 'loading');
    const get = f.chrome.api.tabs.get;
    f.chrome.api.tabs.get = (async (id: number) => { await settle(80); return get(id); }) as typeof get;
    const records: RefusalRecord[] = [];
    setAttachmentSink(record => { records.push(record); }); t.after(() => setAttachmentSink(record => console.info('hotel-connector-attachment ' + JSON.stringify(record))));
    setTimeout(() => f.chrome.setReady(tabId()!, 'interactive'), 400);
    const waited = await client.call(reference, 'tab.wait', {tab: created.tab, ready: 'interactive', pollMs: 100});
    assert.equal(waited.ready, 'interactive'); assert.ok(waited.document);
    const waits = records.filter(record => record.method === 'tab.wait');
    const final = waits.at(-1)!;
    assert.equal(final.lifecycle, 'completed', 'the lifecycle phase that ran is recorded');
    assert.ok(typeof final.lifecycleMs === 'number' && final.lifecycleMs >= 300, 'it spans the whole wait, delayed reads included');
    assert.equal(final.attachment, 'completed'); assert.equal(final.readiness, 'completed');
    assert.equal(waits.filter(record => 'lifecycle' in record).length, 1, 'one record carries the wait\'s lifecycle phase');
    assert.ok(waits.slice(0, -1).every(record => !('lifecycle' in record) && record.attachment !== undefined), 'earlier polls record only their own attachment');
    assert.deepEqual(await client.finish(reference), {closed: true, cleanup: 'complete'});
});
