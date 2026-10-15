// B2-C: a Hilton search stopped (cancelled or timed out) during rooms work keeps its stop class and its
// validated rooms label through LocalHotelOperation, the recovery policy and the adapter. Synthetic pages only.
import {isolatedHome} from '../../browser-extension/test/fixtures/legacy-install/isolated-home.js';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test, {type TestContext} from 'node:test';
import {hotelAccountProof} from '../../browser-extension/src/hotel/proof.js';
import {ConnectorRuntime} from '../../browser-extension/src/hotel/connector/runtime/composition.js';
import {transportConfigurationFile} from '../../browser-extension/src/hotel/connector/runtime/configuration.js';
import {randomHex} from '../../browser-extension/src/hotel/connector/transport/wire.js';
import {bundledPrimitiveInjections} from '../../browser-extension/test/fixtures/hotel-primitives.js';
import {chromeMock, connectionRoot} from '../../browser-extension/test/fixtures/hotel-connector-runtime.js';
import {hiltonState} from '../../hotel-state/src/hilton.js';
import {hotelConnectionRoot} from '../src/browser-connection.js';
import {connectorSidecarName} from '../src/connector/client-discovery.js';
import {Sessions} from '../src/session.js';
import type {ConnectorSeams} from '../src/providers/connector-run.js';
import {ConnectorError, HotelConnectorClient} from '../src/connector/client.js';
import {HotelError} from '../src/errors.js';
import {searchHilton} from '../src/providers/hilton/adapter.js';
import {hiltonAccountErrorDisplay} from '../src/providers/hilton/account-errors.js';
import {hiltonPricingStep, hiltonStopStep, labelHiltonStop, searchHiltonPrices, type HiltonSearchDiagnostic, type HiltonStopLocation} from '../src/providers/hilton/connector-search.js';
import {clock, hiltonEntry, hiltonQuery, noGate} from './fixtures/account-diagnostics.js';
import {configure as configureHilton, FixtureOperation, member, salt, type Scenario, type SentRequest} from './fixtures/hilton-connector.js';

const roomsCall = (h: {pages: {calls: {method: string; params: any}[]}}) => h.pages.calls.some(call => call.method === 'tab.navigate' && call.params.route === 'hilton.rooms');
const isRoomsConfiguration = (h: Parameters<typeof roomsCall>[0], method: string, params: any) => method === 'sdk.read' && params.operation === 'hilton.configuration' && roomsCall(h);
const failure = (promise: Promise<unknown>) => promise.then(() => assert.fail('the search succeeded'), error => error as HotelError);

/** A Hilton search whose rooms configuration never appears; `stop` runs at the first rooms configuration read. */
async function stoppedInRooms(t: TestContext, stop: (controller: AbortController) => void, scenario: Scenario = {}) {
    const controller = new AbortController();
    let armed = false;
    const h = await hiltonEntry(t, {roomsEnvDelayMs: Infinity, ...scenario}, (method, params) => {
        if (!armed && isRoomsConfiguration(h, method, params)) { armed = true; stop(controller); }
    });
    const markers = await h.markers();
    const error = await failure(searchHilton(hiltonQuery, {refresh: true, signal: controller.signal, connector: h.connector}));
    assert.equal(armed, true, 'stopped during the rooms configuration wait');
    return {h, error, markers};
}

test('a cancellation during the rooms configuration keeps LOGIN_CANCELLED and the rooms step, with no pricing fetch or account attribution', async t => {
    const {h, error, markers} = await stoppedInRooms(t, controller => setTimeout(() => controller.abort(), 20));
    assert.equal(error.code, 'LOGIN_CANCELLED');
    assert.match(error.step ?? '', /^hilton-pricing-hotel-1-reads-\d+-at-rooms-configuration-code-cancelled$/);
    assert.equal(hiltonPricingStep.test(error.step!), true);
    assert.deepEqual(hiltonAccountErrorDisplay(error.step), [], 'not an account step');
    assert.equal(h.pages.requests.length, 0, 'no pricing fetch');
    assert.equal(h.sent.calls.invoked, 0, 'no credential dispatch');
    assert.deepEqual(await h.markers(), markers, 'suppression unchanged');
});

test('a cancellation while the rooms read never settles returns at once with the same step; the browser promise is not awaited', async t => {
    const controller = new AbortController();
    let armed = false;
    const h = await hiltonEntry(t, {roomsEnvDelayMs: Infinity}, async (method, params) => {
        if (!armed && isRoomsConfiguration(h, method, params)) { armed = true; setTimeout(() => controller.abort(), 20); await new Promise(() => {}); }
    });
    const started = Date.now();
    const error = await failure(searchHilton(hiltonQuery, {refresh: true, signal: controller.signal, connector: h.connector}));
    assert.ok(Date.now() - started < 10000);
    assert.equal(error.code, 'LOGIN_CANCELLED');
    assert.match(error.step ?? '', /^hilton-pricing-hotel-1-reads-\d+-at-rooms-configuration-code-cancelled$/);
    assert.equal(h.pages.requests.length, 0);
});

test('an operation timeout during the rooms configuration keeps HOTEL_SEARCH_TIMEOUT and the rooms step', async t => {
    const c = clock(t);
    let deadline = 0, armed = false;
    const h = await hiltonEntry(t, {roomsEnvDelayMs: Infinity}, async (method, params) => {
        // The rooms tab is ready; the operation's own deadline is now 300 ms away and the next read never answers.
        if (method === 'tab.wait' && roomsCall(h) && !armed) { armed = true; c.skip(deadline - Date.now() - 300); return; }
        if (armed && isRoomsConfiguration(h, method, params)) await new Promise(() => {});
    });
    // A connector-admitted deadline shorter than the engine's own budget: the operation's deadline is the one that ends.
    const connect = h.connector.connect!;
    h.connector.connect = async options => { const client = await connect(options); const open = client.open.bind(client); client.open = async params => { const reference = await open(params); deadline = reference.deadline = Math.min(reference.deadline, Date.now() + 200000); return reference; }; return client; };
    const markers = await h.markers();
    const error = await failure(searchHilton(hiltonQuery, {refresh: true, connector: h.connector}));
    assert.equal(armed, true);
    assert.equal(error.code, 'HOTEL_SEARCH_TIMEOUT');
    assert.match(error.step ?? '', /^hilton-pricing-hotel-1-reads-\d+-at-rooms-configuration-code-timeout$/);
    assert.equal(h.pages.requests.length, 0); assert.equal(h.sent.calls.invoked, 0);
    assert.deepEqual(await h.markers(), markers);
});

test('a cancellation before provider work keeps the initial account label; one during the final proof keeps the final label', async t => {
    for (const proof of [1, 2]) {
        const controller = new AbortController();
        let homes = 0;
        const h = await hiltonEntry(t, {}, (method, params) => { if (method === 'tab.create' && params.route === 'hilton.home' && ++homes === proof) controller.abort(); });
        const error = await failure(searchHilton(hiltonQuery, {refresh: true, signal: controller.signal, connector: h.connector}));
        assert.equal(error.code, 'LOGIN_CANCELLED');
        assert.match(error.step ?? '', proof === 1 ? /^hilton-account-initial-/ : /^hilton-account-final-/);
        assert.equal(h.pages.catalogRequests.length, proof === 1 ? 0 : 1);
        assert.equal(h.sent.calls.invoked, 0);
    }
});

test('a cancellation racing the closing revalidation keeps the work failure and its step', async t => {
    const controller = new AbortController();
    let closing = false, transactions = 0;
    const h = await hiltonEntry(t, {}, method => {
        if (method === 'tab.wait' && roomsCall(h)) throw new ConnectorError('network-error');
        if (method === 'tab.close' && roomsCall(h)) closing = true;
    });
    // After the search tab's close: its own closing transaction, then the work's closing revalidation.
    const sessions = h.f.sessions, locked = sessions.locked.bind(sessions);
    sessions.locked = (async (...args: Parameters<typeof locked>) => { if (closing && ++transactions === 2) controller.abort(); return locked(...args); }) as typeof sessions.locked;
    const error = await failure(searchHilton(hiltonQuery, {refresh: true, signal: controller.signal, connector: h.connector}));
    assert.equal(controller.signal.aborted, true);
    assert.equal(error.code, 'SITE_CHANGED');
    assert.match(error.step ?? '', /^hilton-booking-hotel-1-reads-\d+$/);
});

test('an unconfirmed remote cleanup after the stop is not reported as success and keeps the stop class and step', async t => {
    const cancels: string[] = [];
    const controller = new AbortController();
    let armed = false;
    const h = await hiltonEntry(t, {roomsEnvDelayMs: Infinity}, (method, params) => { if (!armed && isRoomsConfiguration(h, method, params)) { armed = true; setTimeout(() => controller.abort(), 20); } });
    const connect = h.connector.connect!;
    h.connector.connect = async options => {
        const client = await connect(options);
        client.cancel = async () => { cancels.push('cancel'); return {cancelled: true, effects: 'unknown', cleanup: 'unconfirmed'} as never; };
        client.finish = async () => { cancels.push('finish'); return {closed: true, cleanup: 'complete'}; };
        return client;
    };
    const unconfirmed = await failure(searchHilton(hiltonQuery, {refresh: true, signal: controller.signal, connector: h.connector}));
    assert.equal(unconfirmed.code, 'LOGIN_CANCELLED');
    assert.match(unconfirmed.step ?? '', /-at-rooms-configuration-code-cancelled$/);
    assert.deepEqual(cancels, ['cancel'], 'the operation was cancelled, never finished as complete');
});

test('the stop step is built only from its closed grammar; tampered locations and foreign steps are left alone', () => {
    const location: HiltonStopLocation = {phase: 'pricing', hotel: 2, retries: 1, reads: 7, at: 'state'};
    assert.equal(hiltonStopStep(location, 'timeout'), 'hilton-pricing-hotel-2-retry-1-reads-7-at-state-code-timeout');
    assert.equal(hiltonStopStep({phase: 'booking', hotel: 1, retries: 0, reads: 2}, 'cancelled'), 'hilton-booking-hotel-1-reads-2');
    for (const tampered of [{...location, phase: 'catalog'}, {...location, at: 'https://www.hilton.com/en/?id=8675309'}, {...location, reads: 876543219876}, {...location, hotel: 'Tampa'}, {...location, retries: 12}, {...location, at: 'state\nInjected: x'}] as unknown as HiltonStopLocation[])
        assert.equal(hiltonStopStep(tampered, 'cancelled'), undefined, JSON.stringify(tampered));
    const bare = new HotelError('LOGIN_CANCELLED', 'cancelled');
    assert.equal((labelHiltonStop(bare, location) as HotelError).step, 'hilton-pricing-hotel-2-retry-1-reads-7-at-state-code-cancelled');
    assert.equal((labelHiltonStop(new HotelError('HOTEL_SEARCH_TIMEOUT'), location) as HotelError).step, 'hilton-pricing-hotel-2-retry-1-reads-7-at-state-code-timeout');
    for (const kept of [new HotelError('SITE_CHANGED', 'cancelled'), new HotelError('LOGIN_CANCELLED', 'hilton-account-initial-session-read'), new HotelError('LOGIN_CANCELLED', 'hilton-pricing-hotel-1-reads-3-at-fetch-rooms-code-cancelled'), new HotelError('HOTEL_CLEANUP_FAILED', 'hilton-cleanup')])
        assert.equal(labelHiltonStop(kept, location), kept);
    assert.equal(labelHiltonStop(bare, undefined), bare, 'no stop during rooms work');
    assert.equal(labelHiltonStop(bare, {...location, at: 'https:' as never}), bare);
});

test('composed runtime: a cancellation during the rooms configuration keeps the stop class and rooms step, and the owned tabs close', async t => {
    // The real N1 client, the composed 1.0 worker runtime with packaged injections, and synthetic Chrome pages.
    const root = await connectionRoot('c'.repeat(64), randomHex(32));
    const sessions = new Sessions(fs.mkdtempSync(path.join(isolatedHome, 'profiles-'))), hilton = sessions.ensure('hilton', 'transport'), bridge = hotelConnectionRoot(hilton);
    fs.mkdirSync(path.join(bridge, 'extension'), {recursive: true, mode: 0o700});
    for (const name of ['connection.json', connectorSidecarName]) { fs.copyFileSync(path.join(root.root, name), path.join(bridge, name)); fs.chmodSync(path.join(bridge, name), 0o600); }
    hiltonState.writeHotelBrowserSettings(hilton, {version: 2, source: 'hilton', profile: 'transport'});
    hiltonState.establishHotelBrowserBinding(hilton, {version: 1, source: 'hilton', profile: 'transport', extensionId: root.connection.extensionId, establishedAt: 1, ...await hotelAccountProof('a'.repeat(64), member)});
    const log: {requests: SentRequest[]; guest: SentRequest[]; catalogs: SentRequest[]} = {requests: [], guest: [], catalogs: []};
    const controller = new AbortController();
    let rooms = 0;
    const chrome = chromeMock({extensionId: root.connection.extensionId, pages: () => '<main></main>'});
    Object.assign(chrome.local, root.storage);
    chrome.onPage((id, url) => {
        const dom = chrome.documents.get(id)?.dom;
        if (!dom || new URL(url).hostname !== 'www.hilton.com') return;
        configureHilton({win: dom.window, dom}, url, {roomsEnvDelayMs: Infinity}, log);
        if (new URL(url).pathname === '/en/book/reservation/rooms/') rooms++;
    });
    const runtime = new ConnectorRuntime(chrome.api, {build: 'c'.repeat(64), readFile: async name => name === transportConfigurationFile ? root.configuration : undefined, socketFactory: root.socketFactory, injections: bundledPrimitiveInjections, requestIntervalMs: 0});
    assert.equal(await runtime.activate(), true);
    t.after(async () => { (await runtime.compose().catch(() => undefined))?.transport.stop(); chrome.dispose(); root.cleanup(); });
    // The real N1 client, observed only: the stop arrives while the first rooms configuration read is in flight.
    let navigated = false;
    const connect: NonNullable<ConnectorSeams['connect']> = async options => {
        const client = await HotelConnectorClient.connect(options), call = client.call.bind(client);
        client.call = (async (reference, method, params, callOptions) => {
            if (method === 'tab.navigate' && (params as {route?: string}).route === 'hilton.rooms') navigated = true;
            if (navigated && method === 'sdk.read' && !controller.signal.aborted) setTimeout(() => controller.abort(), 20);
            return call(reference, method, params, callOptions);
        }) as typeof client.call;
        return client;
    };
    const error = await failure(searchHilton(hiltonQuery, {refresh: true, signal: controller.signal, connector: {sessions, assertWorker: noGate, connect}}));
    assert.equal(rooms, 1);
    assert.equal(error.code, 'LOGIN_CANCELLED');
    assert.match(error.step ?? '', /^hilton-pricing-hotel-1-reads-\d+-at-rooms-configuration-code-cancelled$/);
    assert.equal(log.requests.length, 0, 'no pricing fetch');
    for (const end = Date.now() + 5000; chrome.tabs.size && Date.now() < end;) await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(chrome.tabs.size, 0, 'the operation cancellation closed the owned tabs');
});

/** The engine over the page model, operated like LocalHotelOperation: once stopped, every call (tab.close included) is refused with the stop code. */
async function engineStopped(stop: 'cancelled' | 'timeout', close: (stopped: boolean) => ConnectorError | undefined = stopped => stopped ? new ConnectorError(stop) : undefined) {
    const op = new FixtureOperation({rows: [{ctyhocn: 'MIABVHX', miles: 2.5}], roomsEnvDelayMs: Infinity}), controller = new AbortController();
    Object.defineProperty(op, 'signal', {value: controller.signal});
    const real = op.call.bind(op) as (method: string, params: unknown, options: unknown) => Promise<unknown>;
    let stopped = false;
    (op as any).call = async (method: string, params: any, options: any) => {
        if (method === 'tab.close') { const refused = close(stopped); if (refused) throw refused; return real(method, params, options); }
        if (stopped) throw new ConnectorError(stop);
        if (method === 'sdk.read' && params.operation === 'hilton.configuration' && op.calls.some(call => call.method === 'tab.navigate')) { stopped = true; controller.abort(); throw new ConnectorError(stop); }
        return real(method, params, options);
    };
    const {source: _source, profile, ...q} = hiltonQuery, diagnostic: HiltonSearchDiagnostic = {};
    try { return {raw: await searchHiltonPrices(op, {source: 'hilton', profile, action: 'search-prices-v2', expected: {salt, identityDigest: 'c'.repeat(64)}, query: q, maxDistanceKm: 48.28032, name: null, brand: null}, {diagnostic}), diagnostic, op}; } finally { op.close(); }
}

test('the engine: a tab.close refused because the operation stopped keeps the stop result, phase and step', async () => {
    for (const stop of ['cancelled', 'timeout'] as const) {
        const {raw, diagnostic, op} = await engineStopped(stop);
        assert.equal(raw.status, stop, 'an operation timeout (which also aborts the signal) stays a timeout');
        assert.equal(raw.phase, 'pricing');
        assert.equal(diagnostic.step, `-hotel-1-reads-3-at-rooms-configuration-code-${stop}`);
        assert.deepEqual(diagnostic.stopped, {phase: 'pricing', hotel: 1, retries: 0, reads: 3, at: 'rooms-configuration'});
        assert.equal(op.requests.length, 0);
    }
});

test('the engine: any other close failure, with or without a stop, is a cleanup failure', async t => {
    const stopped = await engineStopped('cancelled', () => new ConnectorError('network-error'));
    assert.equal(stopped.raw.status, 'cleanup-failed'); assert.equal(stopped.raw.phase, 'cleanup');
    const h = await hiltonEntry(t, {}, method => { if (method === 'tab.close' && h.pages.requests.length) throw new ConnectorError('network-error'); });
    const error = await failure(searchHilton(hiltonQuery, {refresh: true, connector: h.connector}));
    assert.equal(error.code, 'HOTEL_CLEANUP_FAILED');
    assert.equal(error.step, 'hilton-cleanup');
    assert.ok(h.pages.requests.length > 0, 'the search priced before its close failed');
});

test('the engine: on an active operation, a rooms read timeout followed by a dispatched close timeout is a cleanup failure', async t => {
    let closes = 0;
    const h = await hiltonEntry(t, {}, (method, params) => {
        if (isRoomsConfiguration(h, method, params)) throw new ConnectorError('timeout');
        if (method === 'tab.close' && roomsCall(h)) { closes++; throw new ConnectorError('timeout'); }
    });
    const controller = new AbortController();
    const error = await failure(searchHilton(hiltonQuery, {refresh: true, signal: controller.signal, connector: h.connector}));
    assert.equal(closes, 1, 'the close was dispatched');
    assert.equal(controller.signal.aborted, false);
    assert.equal(error.code, 'HOTEL_CLEANUP_FAILED');
    assert.equal(error.step, 'hilton-cleanup');
    assert.equal(h.pages.requests.length, 0);
});

test('the engine: a close refused because the deadline passed before its abort timer fired keeps the rooms timeout', async t => {
    const c = clock(t);
    let failedRooms = false, deadline = 0, closes = 0, operationSignal: AbortSignal | undefined;
    const h = await hiltonEntry(t, {}, (method, params) => {
        if (isRoomsConfiguration(h, method, params)) { failedRooms = true; throw new ConnectorError('timeout'); }
        if (method === 'tab.close' && roomsCall(h)) closes++;
    });
    const connect = h.connector.connect!;
    h.connector.connect = async options => {
        operationSignal = options.signal;
        const client = await connect(options), open = client.open.bind(client);
        client.open = async params => { const reference = await open(params); deadline = reference.deadline; return reference; };
        return client;
    };
    // The deadline passes inside the rooms read's closing revalidation; check() then refuses the close locally.
    const sessions = h.f.sessions, locked = sessions.locked.bind(sessions);
    sessions.locked = (async (...args: Parameters<typeof locked>) => {
        const value = await locked(...args);
        if (failedRooms) { failedRooms = false; c.skip(deadline - Date.now() + 1); }
        return value;
    }) as typeof sessions.locked;
    const error = await failure(searchHilton(hiltonQuery, {refresh: true, connector: h.connector}));
    assert.equal(closes, 0, 'the expired operation refused the close before dispatch');
    assert.equal(operationSignal?.aborted, false, 'the deadline check won before the abort timer');
    assert.equal(error.code, 'NETWORK_ERROR', 'the existing engine-local timeout mapping');
    assert.match(error.step ?? '', /^hilton-pricing-hotel-1-reads-\d+-at-rooms-configuration-code-timeout$/);
});
