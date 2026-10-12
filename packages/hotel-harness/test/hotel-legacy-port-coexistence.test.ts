// N9a-1 characterization of CURRENT coexistence behaviour (map §2 L8 and part of L10).
// - 0.3 hotel host versus the 1.0 connector worker transport on the shared legacy
//   (= credential) port, and the actual bundled 0.3 worker versus the 1.0 credential
//   listener; no frame, and therefore no device token, crosses in either direction.
// - Port contention between the two listeners.
// - A downgraded (0.3-built) signed-worker manifest against the 1.0 CLI gate.
// Rule 11: HOME is replaced first; loopback sockets and temporary roots only; no
// Chrome, no native accessor, no signed worker and no real profile is touched.
import {assertIsolated, isolatedHome} from '../../browser-extension/test/fixtures/legacy-install/isolated-home.js';
import test, {type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import vm from 'node:vm';
import {webcrypto} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';
import {WebSocket as NodeSocket} from 'ws';
import {createHotelHost, HotelHostError} from '../../browser-extension/src/hotel/host.js';
import {createConnectorHost} from '../../browser-extension/src/hotel/connector/transport/host.js';
import {fixture as transportFixture, fixtureToken, hello} from '../../browser-extension/test/fixtures/hotel-connector-transport.js';
import {accessorBundle} from '../../credential-client/src/client.js';
import {connectorCredentials, hotelCredentials, requireSealedHotelWorker} from '../src/credentials.js';
import {HotelRecoveryPolicy} from '../src/connector/recovery.js';
import {profilesRoot} from '../src/session.js';
import {localFixture} from './fixtures/connector-operation.js';
import {paired} from '../../credential-worker/test/fixtures/hotel-channel.js';
import {fileIdentityStore, takeDispatch} from '../../credential-worker/src/hotel-credential-channel/store.js';
import {randomHex} from '../../browser-extension/src/hotel/connector/transport/wire.js';

const testOptions = {timeout: 30000};
const settle = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
async function transport(t: TestContext) {
    const f = await transportFixture();
    t.after(() => f.close());
    assertIsolated(f.root);
    return f;
}

test('HOME and every derived installation path are isolated before the legacy gates run', () => {
    assert.equal(process.env.HOME, isolatedHome);
    for (const value of [accessorBundle, profilesRoot]) assert.ok(value.startsWith(isolatedHome + path.sep), value);
});

test('L8 1.0 worker transport -> 0.3 host on the shared legacy port: refused before upgrade, no frame sent, 0.3 waits out as connection-required', testOptions, async t => {
    const f = await transport(t);
    assert.equal(f.discovery.credentialPort, f.connection.port);
    assert.equal(f.discovery.legacyPort, f.connection.port);
    const legacy = await createHotelHost({port: f.connection.port, token: f.connection.token, extensionId: f.connection.extensionId});
    t.after(() => legacy.close());
    const waited = legacy.wait(new AbortController().signal, 2500);
    // Ruling 6 point 2: wake() reads stored identity first (async); lease S-N9-installation-id-1.disposition.
    await f.transport.wake();
    const credential = f.sockets.find(socket => socket.url === `ws://127.0.0.1:${f.connection.port}/hotels-connector-v1`);
    assert.ok(credential, 'the 1.0 transport dials the credential slot on the legacy port');
    const events: string[] = [];
    for (const name of ['open', 'upgrade', 'unexpected-response', 'close'] as const) credential.on(name, () => events.push(name));
    credential.on('error', () => events.push('error'));
    await assert.rejects(waited, (error: unknown) => error instanceof HotelHostError && error.reason === 'connection-required');
    assert.deepEqual(events.filter(name => name !== 'error'), ['close']);
    assert.ok(!events.includes('open'));
    assert.deepEqual(f.frames, [], 'not even the 1.0 challenge is sent');
});

test('L8 control: 1.0 transport -> 1.0 credential listener authenticates without any frame carrying the token', testOptions, async t => {
    const f = await transport(t);
    const host = await createConnectorHost({discovery: f.discovery, token: fixtureToken, slot: 8, hello: hello()});
    t.after(() => host.close());
    // Ruling 6 point 2: wake() reads stored identity first (async); lease S-N9-installation-id-1.disposition.
    await f.transport.wake();
    await host.ready(Date.now() + 5000);
    assert.ok(f.frames.length >= 3);
    assert.ok(f.frames.every(frame => !frame.includes(fixtureToken) && !frame.includes('"token"')));
});

async function legacyWorker(port: number, token: string, extensionId: string) {
    const entry = fileURLToPath(new URL('../../browser-extension/src/hotel/worker.ts', import.meta.url));
    const bundle = await build({entryPoints: [entry], bundle: true, write: false, platform: 'browser', format: 'iife', target: 'chrome120', logLevel: 'silent'});
    const sockets: NodeSocket[] = [], sent: string[] = [], received: string[] = [], badges: string[] = [];
    // Chrome supplies the extension Origin itself; ws needs it explicitly.
    class LegacySocket extends NodeSocket {
        constructor(url: string) {
            super(url, {origin: 'chrome-extension://' + extensionId});
            sockets.push(this);
            this.on('message', data => received.push(data.toString()));
        }
        override send(data: unknown) { sent.push(String(data)); super.send(data as string); }
    }
    const event = {addListener() {}, removeListener() {}};
    const context = vm.createContext({structuredClone, crypto: webcrypto, URL, URLSearchParams, TextEncoder, AbortController, Date, Promise, setTimeout, clearTimeout,
        setInterval: () => 0, clearInterval() {}, WebSocket: LegacySocket, importScripts() {},
        BRIDGE: {url: `ws://127.0.0.1:${port}/browser`, token},
        chrome: {action: {setBadgeText: async ({text}: {text: string}) => { badges.push(text); }}, alarms: {get: async () => true, onAlarm: event},
            runtime: {onInstalled: event, onStartup: event, onMessage: event}}});
    vm.runInContext(bundle.outputFiles[0]!.text, context);
    for (let i = 0; i < 20 && !sockets.length; i++) await new Promise(resolve => setImmediate(resolve));
    return {sockets, sent, received, badges};
}

test('L8 actual bundled 0.3 worker -> 1.0 credential listener on the legacy port: destroyed before upgrade, the token-bearing hello is never sent', testOptions, async t => {
    const f = await transport(t);
    const host = await createConnectorHost({discovery: f.discovery, token: fixtureToken, slot: 8, hello: hello()});
    t.after(() => host.close());
    const worker = await legacyWorker(f.connection.port, f.connection.token, f.connection.extensionId);
    assert.equal(worker.sockets.length, 1, 'the 0.3 worker dials /browser on load');
    const socket = worker.sockets[0]!;
    t.after(() => socket.terminate());
    const events: string[] = [];
    socket.on('open', () => events.push('open'));
    socket.on('error', () => events.push('error'));
    await new Promise<void>(resolve => socket.once('close', () => resolve()));
    assert.ok(!events.includes('open'));
    assert.deepEqual(worker.sent, [], 'no hello frame, so the device token never leaves the 0.3 worker');
    assert.deepEqual(worker.received, []);
    assert.equal(worker.badges.at(-1), 'OFF');
    await assert.rejects(host.ready(Date.now() + 300), {code: 'admission-timeout'});
    await settle(700);
    assert.equal(worker.sockets.length, 1, 'a 0.3 worker that never became ready does not fast-reconnect');
});

test('L8 the 1.0 credential listener answers the exact 0.3 upgrade request with no bytes at all', testOptions, async t => {
    const f = await transport(t);
    const host = await createConnectorHost({discovery: f.discovery, token: fixtureToken, slot: 8, hello: hello()});
    t.after(() => host.close());
    const socket = net.connect(f.connection.port, '127.0.0.1');
    const chunks: Buffer[] = [];
    socket.on('data', chunk => chunks.push(chunk));
    await new Promise<void>(resolve => socket.once('connect', () => resolve()));
    socket.write(`GET /browser HTTP/1.1\r\nHost: 127.0.0.1:${f.connection.port}\r\nOrigin: chrome-extension://${f.connection.extensionId}\r\n` +
        'Upgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n');
    await new Promise<void>(resolve => socket.once('close', () => resolve()));
    assert.equal(Buffer.concat(chunks).length, 0);
});

test('L8 port contention: whichever listener holds the legacy port first excludes the other', testOptions, async t => {
    const f = await transport(t);
    const legacy = await createHotelHost({port: f.connection.port, token: f.connection.token, extensionId: f.connection.extensionId});
    // Observed: the 1.0 credential listener surfaces the raw bind error.
    await assert.rejects(createConnectorHost({discovery: f.discovery, token: fixtureToken, slot: 8, hello: hello()}), {code: 'EADDRINUSE'});
    await legacy.close();
    const current = await createConnectorHost({discovery: f.discovery, token: fixtureToken, slot: 8, hello: hello()});
    t.after(() => current.close());
    // Observed: the 0.3 host reports busy (its CLI maps this to PROFILE_BUSY).
    await assert.rejects(createHotelHost({port: f.connection.port, token: f.connection.token, extensionId: f.connection.extensionId}),
        (error: unknown) => error instanceof HotelHostError && error.reason === 'busy');
    // Ordinary 1.0 slots use other ports and are unaffected by a 0.3 listener.
    const ordinary = await createConnectorHost({discovery: f.discovery, token: fixtureToken, slot: 0, hello: hello()});
    await ordinary.close();
});

const downgraded = JSON.parse(fs.readFileSync(fileURLToPath(new URL('../../browser-extension/test/fixtures/legacy-install/worker-manifest-0.3.json', import.meta.url)), 'utf8')) as Record<string, unknown>;
const workerManifest = path.join(isolatedHome, 'Library', 'Application Support', 'Personal Assistant', 'PersonalAssistantWorker.app', 'Contents', 'Resources', 'worker', 'manifest.json');
function installManifest(value: Record<string, unknown>): void {
    assertIsolated(workerManifest);
    fs.mkdirSync(path.dirname(workerManifest), {recursive: true, mode: 0o700});
    fs.writeFileSync(workerManifest, JSON.stringify(value), {mode: 0o600});
}

test('L10 a 0.3-built worker manifest fails the 1.0 sealed-worker gate; the head shape passes; the gate ignores hotelProtocol', () => {
    assert.equal(Object.hasOwn(downgraded, 'hotelCredentialChannel'), false);
    installManifest(downgraded);
    assert.throws(() => requireSealedHotelWorker(workerManifest), {code: 'CREDENTIAL_WORKER_UPDATE_REQUIRED'});
    assert.throws(() => requireSealedHotelWorker(), {code: 'CREDENTIAL_WORKER_UPDATE_REQUIRED'});
    installManifest({...downgraded, hotelCredentialChannel: 1});
    requireSealedHotelWorker();
    // Observed: a 1.0-channel worker built for another 0.3 protocol still satisfies the 1.0 gate.
    installManifest({...downgraded, hotelCredentialChannel: 1, hotelProtocol: 23});
    requireSealedHotelWorker();
});

test('L10 the 0.3 client gate accepts a 0.3-built worker (blind to the channel) and rejects a protocol-mismatched one with update guidance', async () => {
    // With the head-protocol 0.3 manifest, the worker gate passes and the call proceeds to the
    // accessor install check, which fails because no accessor exists inside the isolated HOME.
    installManifest(downgraded);
    await assert.rejects(hotelCredentials('recover', 'hilton', 'personal'), {code: 'KEYCHAIN_ACCESSOR_UPDATE_REQUIRED'});
    for (const hotelProtocol of [21, 23]) {
        installManifest({...downgraded, hotelCredentialChannel: 1, hotelProtocol});
        await assert.rejects(hotelCredentials('recover', 'hilton', 'personal'), {code: 'CREDENTIAL_WORKER_UPDATE_REQUIRED'});
        // Observed: for IHG the missing-capability reason maps to recovery-unavailable, not IHG_WORKER_UPDATE_REQUIRED.
        await assert.rejects(hotelCredentials('recover', 'ihg', 'personal'), {code: 'CREDENTIAL_RECOVERY_UNAVAILABLE'});
    }
    assert.equal(fs.existsSync(accessorBundle), false);
});

test('L10 1.0 sealed recovery with a downgraded worker fails closed before any dispatch is published or the accessor runs', testOptions, async t => {
    installManifest(downgraded);
    const f = await localFixture(t, 'hilton'), op = await f.open(), p = await paired(f.discovery.installationId);
    const pinDirectory = path.join(f.root, 'pins'); fs.mkdirSync(pinDirectory, {mode: 0o700});
    const store = fileIdentityStore(pinDirectory); await store.writeIdentity(p.w.local); await store.writePin(p.worker.pin!);
    let work = 0;
    f.hooks.proof = async () => ({status: 'signed-out'});
    // No invokeAccessor: the production path, which checks the installed worker manifest first.
    const credentials = await connectorCredentials({operation: op, directory: f.directory, pinDirectory, document: async () => ({kind: 'document', id: randomHex()})});
    const before = fs.readdirSync(f.directory).sort();
    try {
        await assert.rejects(new HotelRecoveryPolicy(op, f.driver, credentials).run(async () => { work++; }), {code: 'CREDENTIAL_WORKER_UPDATE_REQUIRED'});
        assert.equal(work, 0);
        assert.throws(() => takeDispatch(f.directory, 'hilton'));
        assert.deepEqual(fs.readdirSync(f.directory).sort().filter(name => name.includes('ticket') || name.includes('dispatch')), before.filter(name => name.includes('ticket') || name.includes('dispatch')));
    } finally { await op.close(true); }
    assert.equal(fs.existsSync(accessorBundle), false);
});
