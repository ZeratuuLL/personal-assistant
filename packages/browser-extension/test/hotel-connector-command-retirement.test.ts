// 2.10.1d (contract 5a, clause 6; absorbs EXEC-RACE): a command's logical lifetime is
// separate from Chrome's physical execution. Composed through the real path: fixture CLI
// host -> worker sessions -> composed executor -> synthetic Chrome. A barrier holds chosen
// injections' replies indefinitely (Chrome runs them at once and never cancels them); every
// progress assertion is made while the barrier is still closed, and only then is the held
// reply delivered, as late success or late rejection. Synthetic Chrome, loopback host and
// temporary roots only.
import {isolatedHome} from './fixtures/legacy-install/isolated-home.js';
import test, {type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {bundledPrimitiveInjections, searchForm, salt} from './fixtures/hotel-primitives.js';
import {allCapabilitiesHello, chromeMock, connectionRoot} from './fixtures/hotel-connector-runtime.js';
import {bounded, pause} from '../src/hotel/connector/primitives/common.js';
import {randomHex} from '../src/hotel/connector/transport/wire.js';
import {ConnectorRuntime, leaseStorageKey} from '../src/hotel/connector/runtime/composition.js';
import {transportConfigurationFile} from '../src/hotel/connector/runtime/configuration.js';
import {HotelConnectorClient} from '../../hotel-harness/src/connector/client.js';
import type {Handle} from '../src/hotel/connector/contract.js';
import {seal, sign} from '../src/hotel/connector/credentials/crypto.js';
import {paired} from '../../credential-worker/test/fixtures/hotel-channel.js';

const build = 'c'.repeat(64);
const marriottHome = 'https://www.marriott.com/';
const ihgHome = 'https://www.ihg.com/hotels/us/en/reservation';
const marriottRooms = 'https://www.marriott.com/reservation/rateListMenu.mi?propertyCode=MIAAA&fromDate=2026-11-23&toDate=2026-11-25&numAdultsPerRoom=2&roomCount=1';
const roomPage = '<header class="search-header"><input type="text" role="textbox" readonly aria-label="Dates" value="2026-11-23 to 2026-11-25"><input type="text" role="textbox" readonly aria-label="Rooms &amp; Guests" value="1 Room, 2 Adults"></header><h1 id="hotel-heading" data-marsha="MIAAA">Public Hotel</h1><section class="room-card"><h2>King Room</h2><span class="price">USD 100 cash</span><button type="button" data-testid="rate-button" aria-expanded="false">View Rates</button></section>';
const pages = (url: string) => url.startsWith(marriottRooms) ? roomPage : url.startsWith(marriottHome) ? '<main><h1>Marriott</h1>' + searchForm + '</main>' : url.startsWith('https://www.ihg.com/') ? '<main><h1>IHG</h1></main>' : undefined;
const settle = (ms = 50) => new Promise(resolve => setTimeout(resolve, ms));
type Script = {target: {tabId: number; documentIds?: string[]; frameIds?: number[]}; world: string; func: unknown; args: unknown[]};
const operation = (script: Script) => (script.args[0] as {operation?: string} | undefined)?.operation;
const isCapture = (script: Script) => script.func === bundledPrimitiveInjections.capture.marriott;
const isProbe = (script: Script) => (script.func === bundledPrimitiveInjections.document.marriott || script.func === bundledPrimitiveInjections.document.ihg) && operation(script) === 'document.probe';
const isClick = (script: Script) => script.func === bundledPrimitiveInjections.document.marriott && operation(script) === 'public.click';

/** A barrier on chosen injections: Chrome runs the script at once, but its reply is withheld
 * until `deliver` (late success: the real reply) or `fail` (late rejection). */
function barrier() {
    let settleWith!: (mode: 'deliver' | 'fail') => void;
    const opened = new Promise<'deliver' | 'fail'>(resolve => { settleWith = resolve; });
    return {opened, deliver: () => settleWith('deliver'), fail: () => settleWith('fail')};
}

async function fixture(t: TestContext) {
    const root = await connectionRoot(build);
    const files: Record<string, string> = {[transportConfigurationFile]: root.configuration};
    const chrome = chromeMock({extensionId: root.connection.extensionId, pages});
    Object.assign(chrome.local, root.storage);
    // Provider page behaviour: the identity endpoint answers at once; a submit never navigates.
    const clicks = new Map<number, number>();
    chrome.onPage((id, url) => {
        const win = chrome.documents.get(id)!.dom.window as any;
        if (!url.startsWith(marriottHome)) return;
        win.fetch = async () => new win.Response('{}', {headers: {'content-type': 'application/json'}});
        win.document.addEventListener('submit', (event: Event) => event.preventDefault());
        win.document.addEventListener('click', () => { clicks.set(id, (clicks.get(id) ?? 0) + 1); });
    });
    const held: {script: Script; gate: ReturnType<typeof barrier>}[] = [];
    let hold: ((script: Script) => boolean) | undefined;
    let gate = barrier();
    const scripting = chrome.api.scripting as {executeScript: (script: Script) => Promise<unknown>};
    const execute = scripting.executeScript.bind(scripting);
    scripting.executeScript = (script: Script) => {
        const reply = execute(script);
        if (!hold?.(script)) return reply;
        void reply.catch(() => {});
        const own = gate; held.push({script, gate: own});
        return own.opened.then(mode => mode === 'fail' ? Promise.reject(new Error('Frame with ID 0 was removed.')) : reply);
    };
    const runtime = new ConnectorRuntime(chrome.api, {build, readFile: async name => files[name], socketFactory: root.socketFactory, injections: bundledPrimitiveInjections, requestIntervalMs: 0});
    const clients: HotelConnectorClient[] = [];
    // Every rejection is observed: a late result after retirement must never surface unhandled.
    const unhandled: unknown[] = [];
    const record = (error: unknown) => { unhandled.push(error); };
    process.on('unhandledRejection', record);
    t.after(async () => {
        process.removeListener('unhandledRejection', record);
        gate.deliver();
        for (const client of clients) await client.close().catch(() => {});
        (await runtime.compose().catch(() => undefined))?.transport.stop();
        chrome.dispose(); root.cleanup();
    });
    assert.equal(await runtime.wake(), true);
    const connect = async () => { const client = await HotelConnectorClient.connect({enabled: true, root: root.root, hello: allCapabilitiesHello(), admissionMs: 8000}); clients.push(client); return client; };
    const client = await connect();
    const leases = () => (chrome.local[leaseStorageKey] as {leases: unknown[]}).leases.length;
    const sessionOperation = async (operationId: string) => {
        const composed = (await runtime.compose())!;
        return [...((composed.sessions as any).operations as Map<string, any>).values()].find(op => op.owner.operationId === operationId);
    };
    /** Open a Marriott search operation with two owned, complete tabs and their documents. */
    const twoTabs = async (durationMs?: number) => {
        const reference = await client.open({provider: 'marriott', purpose: 'search', admissionMs: 5000, ...(durationMs ? {durationMs} : {})});
        const tabs: {tab: Handle; document: Handle & {kind: 'document'}; chromeDocument: string}[] = [];
        for (let i = 0; i < 2; i++) {
            const created = await client.call(reference, 'tab.create', {route: 'marriott.home', href: marriottHome, intentId: randomHex()});
            const waited = await client.call(reference, 'tab.wait', {tab: created.tab, ready: 'complete'});
            assert.ok(waited.document);
            const id = [...chrome.tabs.keys()].at(-1)!;
            tabs.push({tab: created.tab, document: waited.document as Handle & {kind: 'document'}, chromeDocument: chrome.documents.get(id)!.id});
        }
        return {reference, a: tabs[0]!, b: tabs[1]!};
    };
    const on = (chromeDocument: string) => (script: Script) => script.target.documentIds?.[0] === chromeDocument;
    return {root, chrome, runtime, client, connect, leases, sessionOperation, twoTabs, held, clicks, unhandled, on,
        hold: (match: ((script: Script) => boolean) | undefined) => { hold = match; },
        get gate() { return gate; }, regate: () => { gate = barrier(); }};
}
type Fixture = Awaited<ReturnType<typeof fixture>>;

type DocumentHandle = Handle & {kind: 'document'};
const identity = (document: DocumentHandle) => ({document, endpoint: 'marriott.identity' as const, input: {}, salt});
const probe = (document: DocumentHandle) => ({document, facts: ['document.ready' as const]});
const elapsed = async <T>(work: Promise<T>) => { const started = Date.now(); const value = await work; return {value, ms: Date.now() - started}; };

/** While a capture on tab A is held and its request retired, everything independent progresses. */
async function progressWhileHeld(f: Fixture, reference: Awaited<ReturnType<Fixture['twoTabs']>>['reference'], a: {document: DocumentHandle; chromeDocument: string}, b: {document: DocumentHandle}, earlier: Handle & {kind: 'private-result'}) {
    // Local release of an earlier capture: no injection, no wait for the held renderer work.
    const scripts = f.chrome.scripts.length;
    const released = await elapsed(f.client.call(reference, 'private.release', {result: earlier}));
    assert.deepEqual(released.value, {acknowledged: true}); assert.ok(released.ms < 500, `release is immediate (${released.ms} ms)`);
    assert.equal(f.chrome.scripts.length, scripts, 'release injects nothing');
    assert.equal((await f.client.call(reference, 'operation.state', {})).state, 'active');
    // A same-tab exclusive command (dom.read; fetch.read, sdk.read and document.probe share the
    // fence with the held read) waits for the fence; it never starts a second injection on A, and
    // while it waits, a read on the independent tab B is not blocked behind it.
    const onA = () => f.chrome.scripts.filter(script => script.documentIds?.[0] === a.chromeDocument).length;
    const beforeA = onA();
    const queued = elapsed(f.client.call(reference, 'dom.read', {document: a.document, selector: 'title', fields: ['count']}, {timeoutMs: 1500}).then(() => 'answered', (error: {code?: string}) => error.code));
    await settle(50);
    const independent = await elapsed(f.client.call(reference, 'document.probe', probe(b.document)));
    assert.equal(independent.value.document.id, b.document.id); assert.ok(independent.ms < 1000, `the independent tab progressed (${independent.ms} ms)`);
    const expired = await queued;
    assert.equal(expired.value, 'timeout'); assert.ok(expired.ms < 2500, `the queued same-tab caller expired at its own deadline (${expired.ms} ms)`);
    assert.equal(onA(), beforeA, 'no second injection on the held tab');
}

/** After confirmed closure, the old operation's accounting stays empty and nothing is published. */
async function inertAfterClose(f: Fixture, operationId: string) {
    const scripts = f.chrome.scripts.length;
    await settle(100);
    const op = await f.sessionOperation(operationId);
    if (op) assert.deepEqual([op.state, op.handles.size, op.captures.size, op.privateBytes, op.captureBytes], ['closed', 0, 0, 0, 0], 'no binding, capture or resurrected byte balance');
    assert.equal(f.chrome.scripts.length, scripts, 'no next injection from a retired continuation');
    assert.deepEqual(f.unhandled, [], 'no unhandled rejection');
}

test('HOME is isolated', () => { assert.ok(isolatedHome); });

test('5a retirement by command deadline: release, independent tab, state and guarded closure progress while the injection is held; late success is inert', async t => {
    const f = await fixture(t);
    const {reference, a, b} = await f.twoTabs();
    const earlier = (await f.client.call(reference, 'fetch.read', identity(a.document))).result;
    f.hold(script => isCapture(script) && f.on(a.chromeDocument)(script));
    const retired = await elapsed(f.client.call(reference, 'fetch.read', identity(a.document), {timeoutMs: 400}).then(() => 'answered', (error: {code?: string}) => error.code));
    assert.equal(retired.value, 'timeout'); assert.ok(retired.ms < 1500, `retired at its own deadline (${retired.ms} ms)`);
    assert.equal(f.held.length, 1, 'the injection is still held');
    await progressWhileHeld(f, reference, a, b, earlier);
    // Guarded owned-tab closure while the raw promise is still pending.
    const closed = await elapsed(f.client.call(reference, 'operation.close', {}, {timeoutMs: 3000}));
    assert.deepEqual(closed.value, {closed: true, cleanup: 'complete'}); assert.ok(closed.ms < 3000);
    assert.equal(f.chrome.tabs.size, 0); assert.equal(f.leases(), 0);
    // Permitted later same-site admission while the old JavaScript promise is still held.
    const next = await f.client.open({provider: 'marriott', purpose: 'search', admissionMs: 3000});
    assert.equal((await f.client.call(next, 'operation.state', {})).state, 'active');
    assert.deepEqual(await f.client.finish(next), {closed: true, cleanup: 'complete'});
    f.gate.deliver();
    await inertAfterClose(f, reference.owner.operationId);
});

test('5a retirement by the page-end deadline the harness sends: the same progress; late rejection after retirement is inert', async t => {
    const f = await fixture(t);
    const {reference, a, b} = await f.twoTabs();
    const earlier = (await f.client.call(reference, 'fetch.read', identity(a.document))).result;
    f.hold(script => isCapture(script) && f.on(a.chromeDocument)(script));
    const pageEnd = Date.now() + 400;
    const retired = await elapsed(f.client.call({owner: reference.owner, deadline: pageEnd}, 'fetch.read', identity(a.document)).then(() => 'answered', (error: {code?: string}) => error.code));
    assert.equal(retired.value, 'timeout'); assert.ok(Date.now() - pageEnd < 1000, 'retired at the page end');
    await progressWhileHeld(f, reference, a, b, earlier);
    // Late rejection while the operation is still open: no result, no unhandled rejection.
    f.gate.fail(); await settle(100);
    assert.deepEqual(f.unhandled, []);
    // The fence was discharged by actual settlement: tab A reads again, with the operation intact.
    assert.equal((await f.client.call(reference, 'document.probe', probe(a.document))).document.id, a.document.id);
    const op = await f.sessionOperation(reference.owner.operationId);
    assert.equal(op.captures.size, 0, 'the earlier capture stays released; the late one was never published');
    assert.deepEqual(await f.client.finish(reference), {closed: true, cleanup: 'complete'});
});

test('5a retirement by whole-operation cancellation: the held request ends cancelled, cleanup closes its tabs, later admission succeeds; late success is inert', async t => {
    const f = await fixture(t);
    const {reference, a} = await f.twoTabs();
    f.hold(script => isCapture(script) && f.on(a.chromeDocument)(script));
    const pending = f.client.call(reference, 'fetch.read', identity(a.document), {timeoutMs: 8000}).then(() => 'answered', (error: {code?: string}) => error.code);
    while (!f.held.length) await settle(5);
    assert.equal((await f.client.call(reference, 'operation.state', {})).state, 'active', 'operation state bypasses the held request');
    const cancelled = await elapsed(f.client.call(reference, 'operation.cancel', {}, {timeoutMs: 3000}));
    assert.deepEqual(cancelled.value, {cancelled: true, effects: 'none', cleanup: 'complete'}); assert.ok(cancelled.ms < 3000, `${cancelled.ms} ms`);
    assert.equal(await pending, 'cancelled');
    assert.equal(f.chrome.tabs.size, 0); assert.equal(f.leases(), 0);
    const next = await f.client.open({provider: 'marriott', purpose: 'search', admissionMs: 3000});
    assert.deepEqual(await f.client.finish(next), {closed: true, cleanup: 'complete'});
    f.gate.deliver();
    await inertAfterClose(f, reference.owner.operationId);
});

test('5a closure refused while held: cleanup-unconfirmed keeps the durable site fence; a later cleanup attempt makes progress', async t => {
    const f = await fixture(t);
    const {reference, a} = await f.twoTabs();
    f.hold(script => isCapture(script) && f.on(a.chromeDocument)(script));
    await assert.rejects(f.client.call(reference, 'fetch.read', identity(a.document), {timeoutMs: 300}), {code: 'timeout'});
    const tabs = f.chrome.api.tabs as {remove: (id: number) => Promise<void>};
    const remove = tabs.remove.bind(tabs);
    let refuse = true;
    tabs.remove = async (id: number) => { if (refuse) throw new Error('Tabs cannot be edited right now.'); return remove(id); };
    assert.deepEqual(await f.client.call(reference, 'operation.close', {}, {timeoutMs: 2000}), {closed: true, cleanup: 'unconfirmed'});
    assert.equal(f.leases(), 1, 'the site lease stays fenced');
    await assert.rejects(f.client.open({provider: 'marriott', purpose: 'search', admissionMs: 800}), {code: 'admission-timeout'});
    // A fresh attempt (wake) is not joined to an expired one: once closure works it confirms,
    // still while the injection is held.
    refuse = false;
    assert.equal(await f.runtime.wake(), true);
    assert.equal(f.leases(), 0); assert.equal(f.chrome.tabs.size, 0);
    const next = await f.client.open({provider: 'marriott', purpose: 'search', admissionMs: 3000});
    assert.deepEqual(await f.client.finish(next), {closed: true, cleanup: 'complete'});
    f.gate.deliver();
    await inertAfterClose(f, reference.owner.operationId);
});

test('5a a retained IHG anchor with a held injection is not discharged by closure: unconfirmed, anchor open, lease kept until real settlement', async t => {
    const f = await fixture(t);
    const reference = await f.client.open({provider: 'ihg', purpose: 'search', admissionMs: 5000});
    const created = await f.client.call(reference, 'tab.create', {route: 'ihg.home', href: ihgHome, intentId: randomHex()});
    const {document} = await f.client.call(reference, 'tab.wait', {tab: created.tab, ready: 'complete'});
    assert.ok(document);
    await f.client.call(reference, 'tab.retain', {tab: created.tab, purpose: 'ihg-anchor'});
    f.hold(script => isProbe(script));
    await assert.rejects(f.client.call(reference, 'document.probe', probe(document), {timeoutMs: 300}), {code: 'timeout'});
    assert.deepEqual(await f.client.call(reference, 'operation.close', {}, {timeoutMs: 1500}), {closed: true, cleanup: 'unconfirmed'});
    assert.equal(f.chrome.tabs.size, 1, 'the retained anchor stays open'); assert.equal(f.leases(), 1);
    f.gate.deliver(); await settle(50);
    assert.equal(await f.runtime.wake(), true);
    assert.equal(f.leases(), 0, 'actual settlement discharged the fence'); assert.equal(f.chrome.tabs.size, 1);
    assert.deepEqual(f.unhandled, []);
});

test('5a an uncertain public effect stays effect-unknown: closure cannot erase it, no later effectful work, the late acknowledgment is never replayed', async t => {
    const f = await fixture(t);
    const {reference, a, b} = await f.twoTabs();
    const node = (await f.client.call(reference, 'document.extract', {document: a.document, authority: 'marriott.find-hotels', selectors: ['button'], fields: ['node']})).rows[0]!.node!;
    f.hold(script => isClick(script));
    const actionId = randomHex();
    await assert.rejects(f.client.call(reference, 'public.click', {document: a.document, node, authority: 'marriott.find-hotels', actionId, guards: []}, {timeoutMs: 400}), {code: 'effect-unknown'});
    const tabA = [...f.chrome.tabs.keys()][0]!;
    assert.equal(f.clicks.get(tabA), 1, 'dispatched once');
    // The action's identity is consumed and the operation stays poisoned for further work.
    await assert.rejects(f.client.call(reference, 'public.click', {document: a.document, node, authority: 'marriott.find-hotels', actionId, guards: []}, {timeoutMs: 400}), {code: 'effect-unknown'});
    // A later read waits for the click's actual settlement (the operation fence) within its own
    // deadline: while the click is held it times out, and nothing runs beside the click.
    const scripts = f.chrome.scripts.length;
    await assert.rejects(f.client.call(reference, 'document.probe', probe(b.document), {timeoutMs: 300}), {code: 'timeout'});
    assert.equal(f.chrome.scripts.length, scripts, 'nothing ran beside the held click');
    assert.deepEqual(await f.client.call(reference, 'operation.cancel', {}, {timeoutMs: 3000}), {cancelled: true, effects: 'unknown', cleanup: 'complete'});
    f.gate.deliver();
    await inertAfterClose(f, reference.owner.operationId);
    assert.equal(f.chrome.scripts.filter(script => isClick(script as unknown as Script)).length, 1, 'no action replay');
});

test('5a socket loss alone keeps ownership: the held operation stays fenced until its own expiry cleanup closes its tabs', async t => {
    const f = await fixture(t);
    const {reference, a} = await f.twoTabs(2500);
    f.hold(script => isCapture(script) && f.on(a.chromeDocument)(script));
    const pending = f.client.call(reference, 'fetch.read', identity(a.document)).catch(() => {});
    while (!f.held.length) await settle(5);
    await f.client.close(); void pending;
    assert.equal(f.leases(), 1, 'socket loss transfers or releases nothing');
    const end = reference.deadline + 6000;
    while ((f.leases() || f.chrome.tabs.size) && Date.now() < end) await settle(50);
    assert.equal(f.leases(), 0, 'the operation timer cleanup released the lease'); assert.equal(f.chrome.tabs.size, 0);
    const client = await f.connect();
    const next = await client.open({provider: 'marriott', purpose: 'search', admissionMs: 3000});
    assert.deepEqual(await client.finish(next), {closed: true, cleanup: 'complete'});
    f.gate.deliver();
    await inertAfterClose(f, reference.owner.operationId);
});

test('5a a reply that arrives after the deadline while timer callbacks are delayed is retired, not accepted', async t => {
    const f = await fixture(t);
    const {reference, a} = await f.twoTabs();
    f.hold(script => isProbe(script) && f.on(a.chromeDocument)(script));
    const deadline = Date.now() + 400;
    // Deliver the real reply from a timer that fires shortly before the deadline and then blocks
    // the event loop past it: the reply wins the race, but every deadline timer is late.
    setTimeout(() => { while (Date.now() < deadline + 30) { /* delayed timers */ } f.gate.deliver(); }, 350);
    await assert.rejects(f.client.call({owner: reference.owner, deadline}, 'document.probe', probe(a.document)), {code: 'timeout'});
    assert.deepEqual(await f.client.finish(reference), {closed: true, cleanup: 'complete'});
    assert.deepEqual(f.unhandled, []);
});

// EXEC-RACE (H-wait verdict-8): bounded() subscribes before any deadline or abort check.
test('EXEC-RACE bounded(): an expired deadline or aborted signal refuses without leaving the started work unhandled', async () => {
    const unhandled: unknown[] = [];
    const record = (error: unknown) => { unhandled.push(error); };
    process.on('unhandledRejection', record);
    try {
        // The window-end read: its execution has already rejected, and the window has ended.
        const rejected = Promise.reject(new Error('already rejected'));
        await assert.rejects(bounded(rejected, Date.now() - 1), {code: 'timeout'});
        // A later rejection of work refused at once is still handled.
        let reject!: (error: unknown) => void;
        const later = new Promise((_, b) => { reject = b; });
        const controller = new AbortController(); controller.abort();
        await assert.rejects(bounded(later, Date.now() + 1000, controller.signal), {code: 'cancelled'});
        reject(new Error('late rejection'));
        await assert.rejects(pause(10, Date.now() - 1), {code: 'timeout'});
        await settle(20);
        assert.deepEqual(unhandled, []);
    } finally { process.removeListener('unhandledRejection', record); }
});

test('EXEC-RACE bounded(): success after the deadline with the timer callback delayed is a timeout', async () => {
    const deadline = Date.now() + 40;
    let resolve!: (value: string) => void;
    const work = new Promise<string>(a => { resolve = a; });
    const result = bounded(work, deadline);
    setTimeout(() => { while (Date.now() < deadline + 10) { /* the deadline timer is now late */ } resolve('late'); }, 20);
    await assert.rejects(result, {code: 'timeout'});
    assert.equal(await bounded(Promise.resolve('in time'), Date.now() + 1000), 'in time');
});

// Review findings (command-retirement-r verdict): each is a regression through the composed path.

test('5a a credential submission still held in Chrome is not discharged by owned-tab closure: cleanup-unconfirmed, lease kept until it actually settles', async t => {
    const f = await fixture(t);
    const p = await paired();
    f.chrome.local['hotel-credential-identity-v1'] = p.connector.identity; f.chrome.local['hotel-credential-pin-v1'] = p.connector.pin;
    const reference = await f.client.open({provider: 'ihg', purpose: 'authentication', admissionMs: 5000});
    const created = await f.client.call(reference, 'tab.create', {route: 'ihg.home', href: ihgHome, intentId: randomHex()});
    const {document} = await f.client.call(reference, 'tab.wait', {tab: created.tab, ready: 'complete'});
    assert.ok(document);
    const composed = (await f.runtime.compose())!;
    const peer = {id: randomHex(), clientId: reference.owner.clientId, lane: 'credential' as const};
    const ticket = {version: 1 as const, owner: reference.owner, ticket: {kind: 'credential-ticket' as const, id: randomHex()}, provider: 'ihg' as const, actionId: randomHex(), correlationId: randomHex(), expiresAt: Date.now() + 20000};
    const body = {type: 'credential-hello' as const, ticket, document, workerKeyId: p.w.local.identity.keyId, connectorKeyId: p.c.local.identity.keyId, nonce: randomHex(32)};
    const offer = await composed.executor.channel.handle(composed.sessions, peer, {...body, signature: await sign(p.w.local, 'hello', body)});
    const envelope = await seal(p.w.local, p.worker.pin!, offer as never, {username: 'fixture-user', password: 'fixture-password'});
    f.hold(script => script.world === 'MAIN' && script.args[1] === 'fill-submit');
    const submission = composed.executor.channel.handle(composed.sessions, peer, envelope).then(() => 'acknowledged', (error: {code?: string}) => error.code);
    while (!f.held.length) await settle(5);
    const cancelled = await f.client.call(reference, 'operation.cancel', {}, {timeoutMs: 1500});
    assert.deepEqual(cancelled, {cancelled: true, effects: 'unknown', cleanup: 'unconfirmed'});
    assert.equal(await submission, 'effect-unknown');
    assert.equal(f.chrome.tabs.size, 0, 'the owned tab closure itself was confirmed');
    assert.equal(f.leases(), 1, 'closure does not discharge the pending credential delivery');
    f.gate.deliver(); await settle(100);
    assert.equal(await f.runtime.wake(), true);
    assert.equal(f.leases(), 0, 'actual settlement of the submission discharges it');
    assert.deepEqual(f.unhandled, []);
});

test('5a an uncertain click keeps the operation fence on every effect path: a navigation of another tab is refused while the click is held', async t => {
    const f = await fixture(t);
    const {reference, a, b} = await f.twoTabs();
    const node = (await f.client.call(reference, 'document.extract', {document: a.document, authority: 'marriott.find-hotels', selectors: ['button'], fields: ['node']})).rows[0]!.node!;
    f.hold(script => isClick(script));
    await assert.rejects(f.client.call(reference, 'public.click', {document: a.document, node, authority: 'marriott.find-hotels', actionId: randomHex(), guards: []}, {timeoutMs: 200}), {code: 'effect-unknown'});
    assert.equal(f.held.length, 1, 'the click is still held');
    const tabB = [...f.chrome.tabs.keys()][1]!;
    await assert.rejects(f.client.call(reference, 'tab.navigate', {tab: b.tab as Handle & {kind: 'tab'}, route: 'marriott.home', href: marriottHome, actionId: randomHex()}, {timeoutMs: 1000}), {code: 'effect-unknown'});
    await settle(100);
    assert.equal(f.chrome.documents.get(tabB)!.id, b.chromeDocument, "B's document is unchanged");
    // Local release/state stay available; after the click settles effects stay refused (no replay).
    assert.equal((await f.client.call(reference, 'operation.state', {})).state, 'active');
    f.gate.deliver(); await settle(50);
    await assert.rejects(f.client.call(reference, 'tab.navigate', {tab: b.tab as Handle & {kind: 'tab'}, route: 'marriott.home', href: marriottHome, actionId: randomHex()}, {timeoutMs: 1000}), {code: 'effect-unknown'});
    assert.equal(f.chrome.documents.get(tabB)!.id, b.chromeDocument);
    assert.deepEqual(await f.client.call(reference, 'operation.cancel', {}, {timeoutMs: 3000}), {cancelled: true, effects: 'unknown', cleanup: 'complete'});
    assert.deepEqual(f.unhandled, []);
});

test('5a an action queued behind a retired read yields the dispatch tail; never dispatched, it is refused at its deadline with nothing uncertain and its identity unconsumed', async t => {
    const f = await fixture(t);
    const {reference, a, b} = await f.twoTabs();
    const earlier = (await f.client.call(reference, 'fetch.read', identity(a.document))).result;
    const node = (await f.client.call(reference, 'document.extract', {document: a.document, authority: 'marriott.find-hotels', selectors: ['button'], fields: ['node']})).rows[0]!.node!;
    f.hold(script => isCapture(script) && f.on(a.chromeDocument)(script));
    await assert.rejects(f.client.call(reference, 'fetch.read', identity(a.document), {timeoutMs: 150}), {code: 'timeout'});
    const actionId = randomHex();
    const click = {document: a.document, node, authority: 'marriott.find-hotels' as const, actionId, guards: []};
    const queued = elapsed(f.client.call(reference, 'public.click', click, {timeoutMs: 1200}).then(() => 'answered', (error: {code?: string}) => error.code));
    await settle(50);
    const independent = await elapsed(f.client.call(reference, 'document.probe', probe(b.document), {timeoutMs: 400}));
    assert.equal(independent.value.document.id, b.document.id); assert.ok(independent.ms < 400, `the independent read progressed (${independent.ms} ms)`);
    assert.deepEqual(await f.client.call(reference, 'private.release', {result: earlier}, {timeoutMs: 400}), {acknowledged: true});
    // The CLI host's own timer conservatively reports an unanswered effect as effect-unknown; the
    // connector refused it before dispatch: nothing uncertain, the action identity not consumed.
    const expired = await queued;
    assert.equal(expired.value, 'effect-unknown'); assert.ok(expired.ms < 2000);
    await settle(50);
    const op = await f.sessionOperation(reference.owner.operationId);
    assert.deepEqual([op.unknown, op.effects, op.actions.has(actionId)], [false, false, false]);
    assert.equal(f.chrome.scripts.filter(script => isClick(script as unknown as Script)).length, 0, 'zero click injections');
    // Once the held read settles, the same action identity dispatches exactly once.
    f.gate.deliver(); await settle(50);
    assert.equal((await f.client.call(reference, 'public.click', click)).effect, 'performed');
    assert.equal(f.chrome.scripts.filter(script => isClick(script as unknown as Script)).length, 1);
    assert.deepEqual(await f.client.call(reference, 'operation.close', {}, {timeoutMs: 3000}), {closed: true, cleanup: 'complete'});
    assert.deepEqual(f.unhandled, []);
});

test('5a a held action observation keeps its byte reservation charged after the logical timeout until Chrome settles', async t => {
    const f = await fixture(t);
    const reference = await f.client.open({provider: 'marriott', purpose: 'search', admissionMs: 5000});
    const created = await f.client.call(reference, 'tab.create', {route: 'marriott.rooms', href: marriottRooms, intentId: randomHex()});
    const {document} = await f.client.call(reference, 'tab.wait', {tab: created.tab, ready: 'complete'});
    assert.ok(document);
    const root = (await f.client.call(reference, 'document.extract', {document, authority: 'marriott.room-rates', selectors: ['.room-card'], fields: ['text', 'node']})).rows[0]!.node!;
    const node = (await f.client.call(reference, 'document.extract', {document, authority: 'marriott.rate-expand', selectors: ['button'], fields: ['node']})).rows[0]!.node!;
    const before = (await f.sessionOperation(reference.owner.operationId)).privateBytes as number;
    f.hold(script => script.func === bundledPrimitiveInjections.document.marriott && operation(script) === 'public.click');
    await assert.rejects(f.client.call(reference, 'public.click', {document, node, authority: 'marriott.rate-expand', actionId: randomHex(), guards: [{kind: 'text-equals', value: 'View Rates'}],
        observe: {root, authority: 'marriott.room-rates', selectors: ['.room-card'], maxBytes: 500000, waitMs: 1500}}, {timeoutMs: 500}), {code: 'effect-unknown'});
    await settle(50);
    assert.equal(f.held.length, 1, 'the click reply is still held');
    const held = (await f.sessionOperation(reference.owner.operationId)).privateBytes as number;
    assert.ok(held - before >= 1000000, `the pending observation stays charged (${held - before} bytes)`);
    f.gate.deliver(); await settle(100);
    const settled = (await f.sessionOperation(reference.owner.operationId)).privateBytes as number;
    assert.ok(held - settled >= 1000000, `refunded only at actual settlement (${held - settled} bytes)`);
    assert.deepEqual(await f.client.call(reference, 'operation.cancel', {}, {timeoutMs: 3000}), {cancelled: true, effects: 'unknown', cleanup: 'complete'});
    assert.deepEqual(f.unhandled, []);
});

test('5a private.prove is local: it neither waits for site pacing nor fails on a cooldown', async t => {
    const f = await fixture(t);
    const {reference, a} = await f.twoTabs();
    const captured = (await f.client.call(reference, 'fetch.read', identity(a.document))).result;
    const composed = (await f.runtime.compose())!;
    await composed.sessions.scheduler.report429('marriott', 2000);
    // The CLI validates a proof against the capture policy it was handed with the capture.
    const policy = structuredClone((await f.sessionOperation(reference.owner.operationId)).captures.get(captured.id));
    const proof = await elapsed(f.client.call(reference, 'private.prove', {result: captured}, {timeoutMs: 200, capture: policy}));
    assert.equal(proof.value.result.id, captured.id); assert.ok(proof.ms < 200, `${proof.ms} ms`);
    assert.deepEqual(await f.client.call(reference, 'private.release', {result: captured}, {timeoutMs: 200}), {acknowledged: true});
    assert.deepEqual(await f.client.call(reference, 'operation.close', {}, {timeoutMs: 3000}), {closed: true, cleanup: 'complete'});
});

/** An owned IHG tab with its pinned document. */
async function ihgTab(f: Fixture) {
    const reference = await f.client.open({provider: 'ihg', purpose: 'search', admissionMs: 5000});
    const created = await f.client.call(reference, 'tab.create', {route: 'ihg.home', href: ihgHome, intentId: randomHex()});
    const {document} = await f.client.call(reference, 'tab.wait', {tab: created.tab, ready: 'complete'});
    assert.ok(document);
    return {reference, tab: created.tab as Handle & {kind: 'tab'}, document: document as DocumentHandle};
}
const isPin = (script: Script) => script.func === bundledPrimitiveInjections.probes.pin;

test('5a tab.retain runs inside the per-tab fence: no provenance pin starts beside a held, retired read on that tab', async t => {
    const f = await fixture(t);
    const {reference, tab, document} = await ihgTab(f);
    f.hold(script => isProbe(script));
    await assert.rejects(f.client.call(reference, 'document.probe', probe(document), {timeoutMs: 150}), {code: 'timeout'});
    const pins = f.chrome.scripts.filter(script => isPin(script as unknown as Script)).length;
    // The fixed request end is the worker's retirement point as well as the host's: once the host
    // has reported it, the worker can no longer admit the retired attempt when the barrier opens.
    await assert.rejects(f.client.call({owner: reference.owner, deadline: Date.now() + 400}, 'tab.retain', {tab, purpose: 'ihg-anchor'}), {code: 'timeout'});
    assert.equal(f.chrome.scripts.filter(script => isPin(script as unknown as Script)).length, pins, 'no pin injection while the read is held');
    f.gate.deliver(); await settle(50);
    assert.equal((await f.client.call(reference, 'tab.retain', {tab, purpose: 'ihg-anchor'})).resource.kind, 'retained-resource');
    assert.equal(f.chrome.scripts.filter(script => isPin(script as unknown as Script)).length, pins + 1);
    assert.deepEqual(f.unhandled, []);
});

test('5a a held tab.retain provenance pin fences the tab: no later injection starts on it until Chrome settles the pin', async t => {
    const f = await fixture(t);
    const {reference, tab, document} = await ihgTab(f);
    f.hold(script => isPin(script));
    await assert.rejects(f.client.call(reference, 'tab.retain', {tab, purpose: 'ihg-anchor'}, {timeoutMs: 300}));
    assert.equal(f.held.length, 1, 'the provenance pin is still held');
    const scripts = f.chrome.scripts.length;
    await assert.rejects(f.client.call(reference, 'document.probe', probe(document), {timeoutMs: 300}), {code: 'timeout'});
    assert.equal(f.chrome.scripts.length, scripts, 'no injection beside the held pin');
    f.hold(undefined); f.gate.deliver(); await settle(50);
    assert.equal((await f.client.call(reference, 'document.probe', probe(document))).document.id, document.id);
    assert.deepEqual(f.unhandled, []);
});

// Re-review findings (command-retirement-r verdict-2): per-command lifecycle records.

/** A sealed IHG credential exchange through the real channel, bound to `document`, expiring at `expiresAt`. */
async function credentialExchange(f: Fixture, reference: Awaited<ReturnType<Fixture['client']['open']>>, document: DocumentHandle, expiresAt: number) {
    const p = await paired();
    f.chrome.local['hotel-credential-identity-v1'] = p.connector.identity; f.chrome.local['hotel-credential-pin-v1'] = p.connector.pin;
    const composed = (await f.runtime.compose())!;
    const peer = {id: randomHex(), clientId: reference.owner.clientId, lane: 'credential' as const};
    const ticket = {version: 1 as const, owner: reference.owner, ticket: {kind: 'credential-ticket' as const, id: randomHex()}, provider: 'ihg' as const, actionId: randomHex(), correlationId: randomHex(), expiresAt};
    const body = {type: 'credential-hello' as const, ticket, document, workerKeyId: p.w.local.identity.keyId, connectorKeyId: p.c.local.identity.keyId, nonce: randomHex(32)};
    const offer = await composed.executor.channel.handle(composed.sessions, peer, {...body, signature: await sign(p.w.local, 'hello', body)});
    const envelope = await seal(p.w.local, p.worker.pin!, offer as never, {username: 'fixture-user', password: 'fixture-password'});
    return {ticket, submit: () => composed.executor.channel.handle(composed.sessions, peer, envelope).then(() => 'acknowledged', (error: {code?: string}) => error.code)};
}

test('5a (r2-1) cross-epoch anchor recovery: a second recovery never overlaps the held probe, and closure does not release the lease before the probe settles', async t => {
    const f = await fixture(t);
    const {reference, tab} = await ihgTab(f);
    const {resource} = await f.client.call(reference, 'tab.retain', {tab, purpose: 'ihg-anchor'});
    assert.deepEqual(await f.client.finish(reference), {closed: true, cleanup: 'complete'});
    assert.equal(f.chrome.tabs.size, 1, 'the anchor stays open');
    // A new ledger epoch with the anchor's document preserved: the anchor is recoverable by provenance.
    await (await f.runtime.compose())!.lifecycle.ledger.startup();
    const next = await f.client.open({provider: 'ihg', purpose: 'search', admissionMs: 5000});
    // Only the exact-document recovery pin is held.
    f.hold(script => isPin(script) && !!script.target.documentIds);
    const first = await elapsed(f.client.call(next, 'tab.adopt', {resource, purpose: 'ihg-anchor'}, {timeoutMs: 250}).then(() => 'adopted', (error: {code?: string}) => error.code));
    assert.ok(['timeout', 'retained-resource-unresolved'].includes(first.value!), first.value); assert.ok(first.ms < 1000);
    assert.equal(f.held.length, 1, 'one recovery probe is held');
    const second = await elapsed(f.client.call(next, 'tab.adopt', {resource, purpose: 'ihg-anchor'}, {timeoutMs: 250}).then(() => 'adopted', (error: {code?: string}) => error.code));
    assert.equal(second.value, 'retained-resource-unresolved'); assert.ok(second.ms < 200, `refused without waiting (${second.ms} ms)`);
    assert.equal(f.held.length, 1, 'no second injection into the exact document while the first is pending');
    // The recovering operation owns the settlement of its probe: closure of its (no) own tabs cannot discharge it.
    assert.deepEqual(await f.client.call(next, 'operation.close', {}, {timeoutMs: 1500}), {closed: true, cleanup: 'unconfirmed'});
    assert.equal(f.leases(), 1, 'the site lease stays fenced'); assert.equal(f.chrome.tabs.size, 1, 'the unproved anchor is neither adopted nor closed');
    f.gate.deliver(); await settle(50);
    assert.equal(await f.runtime.wake(), true);
    assert.equal(f.leases(), 0, 'actual settlement of the probe discharges the fence'); assert.equal(f.chrome.tabs.size, 1);
    assert.deepEqual(f.unhandled, []);
});

test('5a (r2-2) a navigation already dispatched stays dispatched while its optional attachment waits behind a retired read: cancellation reports the known effect and keeps the action identity', async t => {
    const f = await fixture(t);
    const {reference, a} = await f.twoTabs();
    f.hold(script => isCapture(script) && f.on(a.chromeDocument)(script));
    await assert.rejects(f.client.call(reference, 'fetch.read', identity(a.document), {timeoutMs: 150}), {code: 'timeout'});
    const tabA = [...f.chrome.tabs.keys()][0]!, actionId = randomHex();
    const navigation = f.client.call(reference, 'tab.navigate', {tab: a.tab as Handle & {kind: 'tab'}, route: 'marriott.home', href: marriottHome, actionId}, {timeoutMs: 4000}).then(() => 'navigated', (error: {code?: string}) => error.code);
    await settle(150);
    assert.notEqual(f.chrome.documents.get(tabA)!.id, a.chromeDocument, 'Chrome navigated: the effect was dispatched');
    const cancelled = await f.client.call(reference, 'operation.cancel', {}, {timeoutMs: 3000});
    assert.equal(await navigation, 'effect-unknown', 'a dispatched effect interrupted before its result is uncertain, never cancelled-as-never-dispatched');
    assert.deepEqual(cancelled, {cancelled: true, effects: 'unknown', cleanup: 'complete'});
    const op = await f.sessionOperation(reference.owner.operationId);
    assert.deepEqual([op.unknown, op.effects, op.actions.has(actionId)], [true, true, true], 'the dispatch record is monotonic');
    f.gate.deliver();
    await inertAfterClose(f, reference.owner.operationId);
});

test('5a (r2-3) local proof and release are never blocked: a read waiting for an uncertain action does not hold the dispatch order', async t => {
    const f = await fixture(t);
    const {reference, a, b} = await f.twoTabs();
    const captured = (await f.client.call(reference, 'fetch.read', identity(a.document))).result;
    const policy = structuredClone((await f.sessionOperation(reference.owner.operationId)).captures.get(captured.id));
    const node = (await f.client.call(reference, 'document.extract', {document: a.document, authority: 'marriott.find-hotels', selectors: ['button'], fields: ['node']})).rows[0]!.node!;
    f.hold(script => isClick(script));
    await assert.rejects(f.client.call(reference, 'public.click', {document: a.document, node, authority: 'marriott.find-hotels', actionId: randomHex(), guards: []}, {timeoutMs: 200}), {code: 'effect-unknown'});
    // A non-local read on the other tab waits for the click's settlement within its own deadline...
    const waiting = elapsed(f.client.call(reference, 'tab.state', {tab: b.tab as Handle & {kind: 'tab'}}, {timeoutMs: 1600}).then(() => 'answered', (error: {code?: string}) => error.code));
    await settle(50);
    // ...while local proof and release behind it are immediate.
    const proof = await elapsed(f.client.call(reference, 'private.prove', {result: captured}, {timeoutMs: 250, capture: policy}));
    assert.equal(proof.value.result.id, captured.id); assert.ok(proof.ms < 250, `proof is immediate (${proof.ms} ms)`);
    const released = await elapsed(f.client.call(reference, 'private.release', {result: captured}, {timeoutMs: 250}));
    assert.deepEqual(released.value, {acknowledged: true}); assert.ok(released.ms < 250, `release is immediate (${released.ms} ms)`);
    const expired = await waiting;
    assert.equal(expired.value, 'timeout'); assert.ok(expired.ms >= 1400 && expired.ms < 2600, `the read waited for the fence until its own deadline (${expired.ms} ms)`);
    assert.deepEqual(await f.client.call(reference, 'operation.cancel', {}, {timeoutMs: 3000}), {cancelled: true, effects: 'unknown', cleanup: 'complete'});
    f.gate.deliver();
    await inertAfterClose(f, reference.owner.operationId);
});

test('5a (r2-4) a credential submission waiting for a fenced tab yields the dispatch order and, never dispatched, expires with nothing uncertain and no pending delivery', async t => {
    const f = await fixture(t);
    const reference = await f.client.open({provider: 'ihg', purpose: 'authentication', admissionMs: 5000});
    const tabs: {document: DocumentHandle; chromeDocument: string}[] = [];
    for (let i = 0; i < 2; i++) {
        const created = await f.client.call(reference, 'tab.create', {route: 'ihg.home', href: ihgHome, intentId: randomHex()});
        const {document} = await f.client.call(reference, 'tab.wait', {tab: created.tab, ready: 'complete'});
        assert.ok(document);
        tabs.push({document: document as DocumentHandle, chromeDocument: f.chrome.documents.get([...f.chrome.tabs.keys()].at(-1)!)!.id});
    }
    const [a, b] = tabs as [typeof tabs[0], typeof tabs[0]];
    const exchange = await credentialExchange(f, reference, a.document, Date.now() + 1500);
    f.hold(script => isProbe(script) && f.on(a.chromeDocument)(script));
    await assert.rejects(f.client.call(reference, 'document.probe', probe(a.document), {timeoutMs: 150}), {code: 'timeout'});
    const submission = exchange.submit();
    await settle(50);
    // Independent work on B is not blocked behind the queued submission.
    const independent = await elapsed(f.client.call(reference, 'document.probe', probe(b.document), {timeoutMs: 250}));
    assert.equal(independent.value.document.id, b.document.id); assert.ok(independent.ms < 250, `the independent read progressed (${independent.ms} ms)`);
    // The ticket expires while the submission still waits for A's fence: it is retired undispatched.
    assert.equal(await submission, 'effect-unknown', 'the channel grants no receipt for an unanswered submission');
    await settle(50);
    assert.equal(f.held.length, 1, 'only the retired probe is held'); assert.equal(f.chrome.scripts.filter(script => script.world === 'MAIN').length, 0, 'zero credential injections');
    const op = await f.sessionOperation(reference.owner.operationId);
    assert.deepEqual([op.unknown, op.effects, op.actions.has(exchange.ticket.actionId)], [false, false, false], 'nothing uncertain, the action identity not consumed');
    assert.equal([...op.commands].some((command: {method: string}) => command.method === 'credentials.submit'), false, 'no credential task remains pending');
    assert.deepEqual(await f.client.call(reference, 'operation.cancel', {}, {timeoutMs: 3000}), {cancelled: true, effects: 'none', cleanup: 'complete'});
    assert.equal(f.leases(), 0);
    f.gate.deliver();
    await inertAfterClose(f, reference.owner.operationId);
});

test('5a (r2-5) retiring a never-dispatched action keeps the known effects another command recorded meanwhile', async t => {
    const f = await fixture(t);
    const {reference, a, b} = await f.twoTabs();
    const node = (await f.client.call(reference, 'document.extract', {document: a.document, authority: 'marriott.find-hotels', selectors: ['button'], fields: ['node']})).rows[0]!.node!;
    f.hold(script => isCapture(script) && f.on(a.chromeDocument)(script));
    await assert.rejects(f.client.call(reference, 'fetch.read', identity(a.document), {timeoutMs: 150}), {code: 'timeout'});
    const queued = f.client.call(reference, 'public.click', {document: a.document, node, authority: 'marriott.find-hotels', actionId: randomHex(), guards: []}, {timeoutMs: 1000}).then(() => 'answered', (error: {code?: string}) => error.code);
    await settle(50);
    const navigated = await f.client.call(reference, 'tab.navigate', {tab: b.tab as Handle & {kind: 'tab'}, route: 'marriott.home', href: marriottHome, actionId: randomHex()}, {timeoutMs: 2000});
    assert.deepEqual([navigated.tab.id, navigated.owned], [b.tab.id, true], 'B navigated while the click waits');
    const op = await f.sessionOperation(reference.owner.operationId);
    assert.equal(op.effects, true, 'the navigation is a known effect');
    assert.equal(await queued, 'effect-unknown', 'the host timer reports the unanswered click conservatively');
    await settle(50);
    assert.deepEqual([op.effects, op.unknown], [true, false], 'the retired click erases nothing');
    assert.equal(f.chrome.scripts.filter(script => isClick(script as unknown as Script)).length, 0, 'zero click injections');
    assert.deepEqual(await f.client.call(reference, 'operation.cancel', {}, {timeoutMs: 3000}), {cancelled: true, effects: 'known', cleanup: 'complete'});
    f.gate.deliver();
    await inertAfterClose(f, reference.owner.operationId);
});

test('5a (r2-6) a read queued behind an uncertain action proceeds once the action really settles; further effects stay refused', async t => {
    const f = await fixture(t);
    const {reference, a, b} = await f.twoTabs();
    const node = (await f.client.call(reference, 'document.extract', {document: a.document, authority: 'marriott.find-hotels', selectors: ['button'], fields: ['node']})).rows[0]!.node!;
    f.hold(script => isClick(script));
    await assert.rejects(f.client.call(reference, 'public.click', {document: a.document, node, authority: 'marriott.find-hotels', actionId: randomHex(), guards: []}, {timeoutMs: 200}), {code: 'effect-unknown'});
    const queued = elapsed(f.client.call(reference, 'document.probe', probe(b.document), {timeoutMs: 1000}));
    await settle(50);
    f.gate.deliver();
    const read = await queued;
    assert.equal(read.value.document.id, b.document.id, 'the read ran after the click settled'); assert.ok(read.ms < 1000, `within its deadline (${read.ms} ms)`);
    assert.equal((await f.client.call(reference, 'document.probe', probe(a.document))).document.id, a.document.id, 'the uncertain action\'s own tab reads again');
    await assert.rejects(f.client.call(reference, 'public.click', {document: a.document, node, authority: 'marriott.find-hotels', actionId: randomHex(), guards: []}, {timeoutMs: 400}), {code: 'effect-unknown'});
    assert.equal(f.chrome.scripts.filter(script => isClick(script as unknown as Script)).length, 1, 'no further effect');
    assert.deepEqual(await f.client.call(reference, 'operation.cancel', {}, {timeoutMs: 3000}), {cancelled: true, effects: 'unknown', cleanup: 'complete'});
    assert.deepEqual(f.unhandled, []);
});

// Re-review findings (command-retirement-r verdict-3): uncertainty at the dispatch boundary; value-free records.

test('5a (r3-1) an effect waiting for pacing is refused at its dispatch once a yielded action became uncertain meanwhile: nothing reaches Chrome beside the pending action', async t => {
    const f = await fixture(t);
    const {reference, a, b} = await f.twoTabs();
    const node = (await f.client.call(reference, 'document.extract', {document: a.document, authority: 'marriott.find-hotels', selectors: ['button'], fields: ['node']})).rows[0]!.node!;
    f.hold(script => isCapture(script) && f.on(a.chromeDocument)(script));
    await assert.rejects(f.client.call(reference, 'fetch.read', identity(a.document), {timeoutMs: 150}), {code: 'timeout'});
    const fetchGate = f.held[0]!.gate;
    f.regate(); f.hold(script => isClick(script));
    // A click with a fixed end, queued behind the held read: it yields the dispatch order while fenced.
    const click = f.client.call({owner: reference.owner, deadline: Date.now() + 1000}, 'public.click', {document: a.document, node, authority: 'marriott.find-hotels', actionId: randomHex(), guards: []}).then(() => 'answered', (error: {code?: string}) => error.code);
    const op = await f.sessionOperation(reference.owner.operationId);
    while (![...op.commands].some((command: {method: string; phase: string}) => command.method === 'public.click' && command.phase === 'fenced')) await settle(5);
    // An outstanding pacing reservation: the navigation passes the first uncertainty check, then waits for the grant.
    await (await f.runtime.compose())!.sessions.scheduler.report429('marriott', 1600);
    const tabB = [...f.chrome.tabs.keys()][1]!, actionId = randomHex();
    const navigation = elapsed(f.client.call(reference, 'tab.navigate', {tab: b.tab as Handle & {kind: 'tab'}, route: 'marriott.home', href: marriottHome, actionId}, {timeoutMs: 3000}).then(() => 'navigated', (error: {code?: string}) => error.code));
    await settle(100);
    // The old read settles: the click dispatches (its reply held) and is uncertain at its end, before the grant.
    fetchGate.deliver();
    assert.equal(await click, 'effect-unknown');
    await settle(50);
    assert.equal(op.unknown, true); assert.equal(f.chrome.documents.get(tabB)!.id, b.chromeDocument);
    const refused = await navigation;
    assert.equal(refused.value, 'effect-unknown', 'refused at its dispatch after the pacing grant');
    assert.ok(refused.ms >= 1200, `the refusal came after the pacing grant, not from the check before it (${refused.ms} ms)`);
    await settle(100);
    assert.equal(f.chrome.documents.get(tabB)!.id, b.chromeDocument, 'B keeps its document while the click is still pending');
    assert.equal(op.actions.has(actionId), false, 'the navigation identity is not consumed');
    assert.equal([...op.commands].filter((command: {uncertain: boolean}) => command.uncertain).length, 1, 'only the click is uncertain');
    f.gate.deliver();
    assert.deepEqual(await f.client.call(reference, 'operation.cancel', {}, {timeoutMs: 3000}), {cancelled: true, effects: 'unknown', cleanup: 'complete'});
    await inertAfterClose(f, reference.owner.operationId);
});

test('5a (r3-2) a polling command\'s record keeps settlement tokens only: completed raw replies are never retained outside the byte budget', async t => {
    const f = await fixture(t);
    const {reference, a} = await f.twoTabs();
    let polls = 0;
    f.hold(script => script.func === bundledPrimitiveInjections.document.marriott && operation(script) === 'document.wait' && ++polls === 6);
    const op = await f.sessionOperation(reference.owner.operationId);
    // Never satisfied (the button stays present), so every poll is a fresh raw injection until the sixth is held.
    const waited = f.client.call(reference, 'document.wait', {document: a.document, authority: 'marriott.find-hotels', selectors: ['button'], state: 'absent', pollMs: 100}, {timeoutMs: 1500}).then(() => 'answered', (error: {code?: string}) => error.code);
    while (!f.held.length) await settle(5);
    assert.equal(polls, 6);
    const record = [...op.commands].find((command: {method: string}) => command.method === 'document.wait');
    assert.ok(record, 'the command is recorded until its raw work settles');
    assert.equal(record.pending.size, 1, 'five completed replies left nothing behind; only the held injection is tracked');
    assert.ok(['answered', 'timeout'].includes((await waited)!), 'the wait ends at its own deadline');
    await settle(50);
    assert.equal(record.done, true); assert.equal(await record.task, undefined, 'the task token carries no result');
    assert.equal(record.pending.size, 1, 'the held reply stays tracked until Chrome settles it');
    const [token] = [...record.pending];
    f.gate.deliver();
    assert.equal(await token, undefined, 'a settled token carries no reply');
    await settle(50);
    assert.equal(op.commands.has(record), false, 'the record is dropped on real settlement');
    assert.deepEqual(await f.client.call(reference, 'operation.close', {}, {timeoutMs: 3000}), {closed: true, cleanup: 'complete'});
    assert.deepEqual(f.unhandled, []);
});


// Re-review finding (command-retirement-r verdict-4): uncertainty is revalidated at the real effect, after asynchronous preflight.

/** B's button node is taken first. Then a retired held read on A; a click on A with a fixed end that yields while
 * fenced, dispatches once the read settles and is held in Chrome; finally every synthetic `tabs.get` of B (B's
 * preflight reads) is held until the test releases it, so a command on B outlives A's click becoming uncertain. */
async function uncertainDuringPreflight(f: Fixture) {
    const {reference, a, b} = await f.twoTabs();
    const nodeOf = async (document: DocumentHandle) => (await f.client.call(reference, 'document.extract', {document, authority: 'marriott.find-hotels', selectors: ['button'], fields: ['node']})).rows[0]!.node!;
    const nodeA = await nodeOf(a.document), nodeB = await nodeOf(b.document);
    f.hold(script => isCapture(script) && f.on(a.chromeDocument)(script));
    await assert.rejects(f.client.call(reference, 'fetch.read', identity(a.document), {timeoutMs: 150}), {code: 'timeout'});
    const fetchGate = f.held[0]!.gate;
    f.regate(); f.hold(script => isClick(script) && f.on(a.chromeDocument)(script));
    const click = f.client.call({owner: reference.owner, deadline: Date.now() + 1400}, 'public.click', {document: a.document, node: nodeA, authority: 'marriott.find-hotels', actionId: randomHex(), guards: []}).then(() => 'answered', (error: {code?: string}) => error.code);
    const op = await f.sessionOperation(reference.owner.operationId);
    while (![...op.commands].some((command: {method: string; phase: string}) => command.method === 'public.click' && command.phase === 'fenced')) await settle(5);
    fetchGate.deliver();
    while (!f.held.some(entry => isClick(entry.script))) await settle(5);
    const tabB = [...f.chrome.tabs.keys()][1]!;
    const tabs = f.chrome.api.tabs as {get: (id: number) => Promise<unknown>};
    const get = tabs.get.bind(tabs);
    let release!: () => void; const held = new Promise<void>(resolve => { release = resolve; }); let holding = true;
    tabs.get = async (id: number) => { if (id === tabB && holding) await held; return get(id); };
    const uncertain = () => [...op.commands].filter((command: {uncertain: boolean}) => command.uncertain).length;
    /** Once A's click is uncertain: the operation and B are as expected before B's preflight is released. */
    const uncertainBeforeRelease = async () => {
        assert.equal(await click, 'effect-unknown');
        await settle(50);
        assert.deepEqual([op.unknown, uncertain()], [true, 1], "A's click is uncertain and physically pending");
        assert.equal(f.chrome.documents.get(tabB)!.id, b.chromeDocument, 'B is unchanged while its preflight read is held');
        assert.equal(f.clicks.get(tabB), undefined, 'no click on B yet');
    };
    const finish = async () => {
        assert.equal(uncertain(), 1, 'nothing new is uncertain');
        f.gate.deliver();
        assert.deepEqual(await f.client.call(reference, 'operation.cancel', {}, {timeoutMs: 3000}), {cancelled: true, effects: 'unknown', cleanup: 'complete'});
        await inertAfterClose(f, reference.owner.operationId);
    };
    return {reference, b, nodeB, op, tabB, uncertainBeforeRelease, releaseB: () => { holding = false; release(); }, finish};
}

test('5a (r4-1) a navigation whose preflight outlives a newly uncertain action is refused at its real effect: tabs.update never runs beside the pending action', async t => {
    const f = await fixture(t);
    const {reference, b, op, tabB, uncertainBeforeRelease, releaseB, finish} = await uncertainDuringPreflight(f);
    const actionId = randomHex();
    const navigation = f.client.call(reference, 'tab.navigate', {tab: b.tab as Handle & {kind: 'tab'}, route: 'marriott.home', href: marriottHome, actionId}, {timeoutMs: 3000}).then(() => 'navigated', (error: {code?: string}) => error.code);
    await uncertainBeforeRelease();
    releaseB();
    assert.equal(await navigation, 'effect-unknown', 'refused at its real effect, after the preflight');
    await settle(100);
    assert.equal(f.chrome.documents.get(tabB)!.id, b.chromeDocument, 'tabs.update never ran');
    assert.equal(op.actions.has(actionId), false, 'the navigation identity is not consumed');
    await finish();
});

test('5a (r4-2) a public action whose preflight outlives a newly uncertain action is refused at its real effect: no click injection beside the pending action', async t => {
    const f = await fixture(t);
    const {reference, b, nodeB, op, tabB, uncertainBeforeRelease, releaseB, finish} = await uncertainDuringPreflight(f);
    const actionId = randomHex();
    const action = f.client.call(reference, 'public.click', {document: b.document, node: nodeB, authority: 'marriott.find-hotels', actionId, guards: []}, {timeoutMs: 3000}).then(() => 'clicked', (error: {code?: string}) => error.code);
    await uncertainBeforeRelease();
    releaseB();
    assert.equal(await action, 'effect-unknown', 'refused at its real effect, after the preflight');
    await settle(100);
    assert.equal(f.clicks.get(tabB), undefined, 'B was never clicked');
    assert.equal(f.chrome.scripts.filter(script => isClick(script as unknown as Script) && script.documentIds?.[0] === b.chromeDocument).length, 0, 'no click injection into B');
    assert.equal(op.actions.has(actionId), false, 'the action identity is not consumed');
    await finish();
});

// Re-review findings (command-retirement-r verdict-5): retirement before the dispatch boundary; the lifecycle effect's raw work.

test('5a (r5-1) an action retired during its read-only preflight is never dispatched: identity returned, nothing uncertain, later effects on both paths proceed', async t => {
    const f = await fixture(t);
    const {reference, a, b} = await f.twoTabs();
    const nodeOf = async (document: DocumentHandle) => (await f.client.call(reference, 'document.extract', {document, authority: 'marriott.find-hotels', selectors: ['button'], fields: ['node']})).rows[0]!.node!;
    const nodeA = await nodeOf(a.document), nodeB = await nodeOf(b.document);
    // A's preflight tab read is held past the click's fixed end; no fence precedes it.
    const tabA = [...f.chrome.tabs.keys()][0]!;
    const tabs = f.chrome.api.tabs as {get: (id: number) => Promise<unknown>};
    const get = tabs.get.bind(tabs);
    let release!: () => void; const held = new Promise<void>(resolve => { release = resolve; }); let holding = true;
    tabs.get = async (id: number) => { if (id === tabA && holding) await held; return get(id); };
    const actionId = randomHex();
    const click = f.client.call({owner: reference.owner, deadline: Date.now() + 350}, 'public.click', {document: a.document, node: nodeA, authority: 'marriott.find-hotels', actionId, guards: []}).then(() => 'clicked', (error: {code?: string}) => error.code);
    const op = await f.sessionOperation(reference.owner.operationId);
    // The per-tab fence admits it at once into its read-only preflight (phase admitted, never fenced), where the held read keeps it.
    let record: {phase: string} | undefined;
    while ((record = [...op.commands].find((command: {method: string}) => command.method === 'public.click'))?.phase !== 'admitted') await settle(5);
    assert.equal(record!.phase, 'admitted');
    assert.ok(['timeout', 'effect-unknown'].includes((await click)!), 'the host reports its own end conservatively; the worker state decides');
    await settle(50);
    assert.deepEqual([op.unknown, op.effects, op.actions.has(actionId)], [false, false, false], 'never dispatched: nothing uncertain, the identity returned');
    assert.equal(f.chrome.scripts.filter(script => isClick(script as unknown as Script)).length, 0, 'zero click injections');
    holding = false; release();
    await settle(100);
    assert.equal(op.commands.has(record), false, 'the retired command settled without raw work');
    // Neither N1 nor N3 is poisoned: a public action and a navigation both proceed afterwards.
    assert.equal((await f.client.call(reference, 'public.click', {document: b.document, node: nodeB, authority: 'marriott.find-hotels', actionId: randomHex(), guards: []})).effect, 'performed');
    const navigated = await f.client.call(reference, 'tab.navigate', {tab: b.tab as Handle & {kind: 'tab'}, route: 'marriott.home', href: marriottHome, actionId: randomHex()}, {timeoutMs: 3000});
    assert.deepEqual([navigated.tab.id, navigated.owned], [b.tab.id, true]);
    assert.deepEqual(await f.client.call(reference, 'operation.close', {}, {timeoutMs: 3000}), {closed: true, cleanup: 'complete'});
    assert.deepEqual(f.unhandled, []);
});

test('5a (r5-2) an uncertain tab.navigate keeps its operation fence while its raw tabs.update is still pending: a read waits, then proceeds after real settlement', async t => {
    const f = await fixture(t);
    const {reference, a, b} = await f.twoTabs();
    // Chrome performs A's navigation but its returned promise is withheld.
    const tabA = [...f.chrome.tabs.keys()][0]!;
    const tabs = f.chrome.api.tabs as {update: (id: number, value: {url?: string}) => Promise<unknown>};
    const update = tabs.update.bind(tabs);
    let release!: () => void; const held = new Promise<void>(resolve => { release = resolve; }); let holding = true;
    tabs.update = async (id: number, value: {url?: string}) => { const result = await update(id, value); if (id === tabA && holding) await held; return result; };
    const actionId = randomHex();
    await assert.rejects(f.client.call({owner: reference.owner, deadline: Date.now() + 350}, 'tab.navigate', {tab: a.tab as Handle & {kind: 'tab'}, route: 'marriott.home', href: marriottHome, actionId}), {code: 'effect-unknown'});
    await settle(50);
    const op = await f.sessionOperation(reference.owner.operationId);
    assert.deepEqual([op.unknown, op.actions.has(actionId)], [true, true]);
    assert.notEqual(f.chrome.documents.get(tabA)!.id, a.chromeDocument, 'the navigation was performed');
    assert.equal([...op.commands].filter((command: {uncertain: boolean; pending: Set<unknown>}) => command.uncertain && command.pending.size === 1).length, 1, 'the uncertain navigation still owns its pending raw update');
    // The operation fence holds: a read on the other tab waits until its own end.
    const scripts = f.chrome.scripts.length;
    await assert.rejects(f.client.call({owner: reference.owner, deadline: Date.now() + 500}, 'document.probe', probe(b.document)), {code: 'timeout'});
    assert.equal(f.chrome.scripts.length, scripts, 'nothing ran beside the pending update');
    holding = false; release();
    await settle(50);
    assert.equal((await f.client.call(reference, 'document.probe', probe(b.document))).document.id, b.document.id, 'reads proceed after real settlement');
    assert.equal([...op.commands].some((command: {uncertain: boolean}) => command.uncertain), false, 'the settled record is dropped');
    await assert.rejects(f.client.call(reference, 'tab.navigate', {tab: b.tab as Handle & {kind: 'tab'}, route: 'marriott.home', href: marriottHome, actionId: randomHex()}, {timeoutMs: 1000}), {code: 'effect-unknown'});
    assert.deepEqual(await f.client.call(reference, 'operation.cancel', {}, {timeoutMs: 3000}), {cancelled: true, effects: 'unknown', cleanup: 'complete'});
    assert.deepEqual(f.unhandled, []);
});
