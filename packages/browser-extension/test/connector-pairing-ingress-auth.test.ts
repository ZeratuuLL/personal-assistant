import './fixtures/legacy-install/isolated-home.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import {WebSocket} from 'ws';
import {build, extensionId, harness, memoryIdentityStore, memoryStorage, pageSender, pageUrl, pairThrough, portPair, settle, storedInstallationId, until, zero} from './fixtures/connector-pairing-ingress.js';
import {InstallationIngress, consumedStorageKey} from '../src/hotel/connector/credentials/installation-ingress.js';
import {installationCapabilityFile, installationListenerFile, installationPortName} from '../src/hotel/connector/credentials/installation-constants.js';
import {installationMac, installationTranscript, sealFrame, type CapabilityConfig} from '../src/hotel/connector/credentials/installation-wire.js';
import {openPairingIngress, PairingIngressError} from '../src/hotel/connector/release/pairing-ingress.js';
import {prove} from '../src/hotel/connector/transport/wire.js';

const capabilityOf = (files: Readonly<Record<string, string>>) => JSON.parse(files[installationCapabilityFile]!) as CapabilityConfig;
const contextOf = (config: CapabilityConfig) => ({extensionId, listenerPort: config.listenerPort, transactionId: config.transactionId, phase: config.phase,
    installation: config.installation, intent: config.intent, targetArtifact: config.targetArtifact, transitionMarker: config.transitionMarker});

/** Drives the connector directly through a runtime port, playing the listener. */
function fakeListener(ingress: InstallationIngress, sender = pageSender()) {
    const pair = portPair(sender);
    const inbox: unknown[] = [];
    let waiting: (() => void) | undefined, disconnected = false;
    pair.page.onMessage.addListener(m => { inbox.push(JSON.parse(m as string)); waiting?.(); });
    pair.page.onDisconnect.addListener(() => { disconnected = true; waiting?.(); });
    const owned = ingress.handleConnect(pair.worker);
    return {
        owned, pair,
        get disconnected() { return disconnected; },
        send: (value: unknown) => pair.page.postMessage(typeof value === 'string' ? value : JSON.stringify(value)),
        recv: async (): Promise<unknown> => {
            await until(() => inbox.length > 0 || disconnected, 'connector frame or disconnect');
            return inbox.shift();
        },
        closed: async () => { await until(() => disconnected, 'connector disconnect'); return disconnected; },
    };
}
async function standalone(config: Partial<CapabilityConfig> = {}, now?: () => number) {
    const listener = await openPairingIngress({extensionId, expectedBuild: build, phase: 'pairing', installation: 'first-install', intent: 'pair', targetArtifact: build, transitionMarker: zero});
    const capability = {...capabilityOf(listener.files), ...config};
    const storage = memoryStorage(), connector = memoryIdentityStore();
    const ingress = new InstallationIngress({extensionId, pageUrl, build, storage, identityStore: connector, now, readConfig: async () => JSON.stringify(capability)});
    await listener.close();
    return {ingress, storage, connector, capability};
}

test('token-only and authorization-shaped callers cannot authenticate to the listener', async () => {
    const listener = await openPairingIngress({extensionId, expectedBuild: build, phase: 'pairing', installation: 'first-install', intent: 'pair', targetArtifact: build, transitionMarker: zero});
    const failed = listener.accept().catch((e: PairingIngressError) => e.code);
    const ws = new WebSocket(`ws://127.0.0.1:${listener.port}/hotels-installation-v1`, {origin: `chrome-extension://${extensionId}`});
    const hello = await new Promise<{nonce: string}>(resolve => ws.once('message', d => resolve(JSON.parse(d.toString()))));
    const token = 'd'.repeat(64), nonce = 'e'.repeat(64);
    const transcript = installationTranscript(contextOf(capabilityOf(listener.files)), build, hello.nonce, nonce);
    // A device-token holder proves with the token: the proof is wrong under the capability key and domain.
    ws.send(JSON.stringify({type: 'connector-hello', nonce, build, proof: await prove(token, 'client', transcript)}));
    assert.equal(await failed, 'access-denied');
    const second = await openPairingIngress({extensionId, expectedBuild: build, phase: 'pairing', installation: 'first-install', intent: 'pair', targetArtifact: build, transitionMarker: zero});
    const refused = second.accept().catch((e: PairingIngressError) => e.code);
    const ws2 = new WebSocket(`ws://127.0.0.1:${second.port}/hotels-installation-v1`, {origin: `chrome-extension://${extensionId}`});
    await new Promise(resolve => ws2.once('message', resolve));
    ws2.send(JSON.stringify({mode: 'trusted-deliberate-installation', installationId: 'c'.repeat(64)}));
    assert.equal(await refused, 'access-denied');
});

test('the connector refuses a forged listener that lacks the capability (token-keyed or wrong-capability proofs)', async () => {
    for (const forge of ['token', 'other-capability', 'replayed-connector-proof'] as const) {
        const {ingress, storage, connector, capability} = await standalone();
        const l = fakeListener(ingress);
        l.send({type: 'listener-hello', version: 1, nonce: 'f'.repeat(64)});
        const hello = await l.recv() as {nonce: string; proof: string};
        const transcript = installationTranscript(contextOf(capability), build, 'f'.repeat(64), hello.nonce);
        const proof = forge === 'token' ? await prove('d'.repeat(64), 'connector', transcript)
            : forge === 'other-capability' ? await installationMac('9'.repeat(64), 'listener-proof', transcript) : hello.proof;
        l.send({type: 'listener-proof', proof});
        assert.deepEqual(await l.recv(), {type: 'refused', code: 'access-denied'});
        assert.equal(await l.closed(), true);
        assert.equal(connector.identity, undefined);
        assert.equal(storedInstallationId(storage), undefined);
        assert.equal(ingress.busy, false);
    }
});

test('wrong page, origin, frame, extension or port name never reaches bootstrap or consumes the capability', async () => {
    const {ingress, storage} = await standalone();
    const good = pageSender();
    const variants = [
        {...good, url: `chrome-extension://${extensionId}/sites.html`},
        {...good, url: pageUrl + '?x=1'},
        {...good, url: 'https://www.hilton.com/en/'},
        {...good, origin: 'https://www.hilton.com'},
        {...good, origin: undefined},
        {...good, id: 'ponmlkjihgfedcbaponmlkjihgfedcba'},
        {...good, frameId: 3},
        {...good, tab: undefined},
        {id: extensionId, url: pageUrl},
    ];
    for (const sender of variants) {
        const l = fakeListener(ingress, sender);
        assert.equal(l.owned, true);
        assert.equal(await l.closed(), true, JSON.stringify(sender));
        assert.equal(ingress.busy, false);
    }
    const foreign = portPair(good, 'hotel-bridge-wake');
    assert.equal(ingress.handleConnect(foreign.worker), false);
    assert.equal(foreign.open, true);
    assert.equal(storage.data[consumedStorageKey], undefined);
    assert.deepEqual(storage.writes, []);
    assert.throws(() => new InstallationIngress({extensionId, pageUrl: `chrome-extension://${extensionId}/sites.html`, build, storage, readConfig: async () => ''}), {code: 'invalid-input'});
});

test('listener refuses non-exact Host, Origin and path upgrades', async () => {
    const listener = await openPairingIngress({extensionId, expectedBuild: build, phase: 'pairing', installation: 'first-install', intent: 'pair', targetArtifact: build, transitionMarker: zero});
    const attempt = (path: string, headers: Record<string, string>) => new Promise<string>(resolve => {
        const ws = new WebSocket(`ws://127.0.0.1:${listener.port}${path}`, {headers});
        ws.on('open', () => { ws.close(); resolve('open'); }); ws.on('error', () => resolve('refused'));
    });
    const origin = `chrome-extension://${extensionId}`;
    assert.equal(await attempt('/hotels-installation-v1', {Origin: 'https://www.hilton.com'}), 'refused');
    assert.equal(await attempt('/hotels-installation-v1', {Origin: 'chrome-extension://ponmlkjihgfedcbaponmlkjihgfedcba'}), 'refused');
    assert.equal(await attempt('/hotels-installation-v1', {}), 'refused');
    assert.equal(await attempt('/hotels-connector-v1', {Origin: origin}), 'refused');
    assert.equal(await attempt('/hotels-installation-v1?c=1', {Origin: origin}), 'refused');
    assert.equal(await attempt('/hotels-installation-v1', {Origin: origin, Host: `localhost:${listener.port}`}), 'refused');
    // Refused upgrades do not consume the single connection; the genuine page still pairs.
    const h = await harness();
    await h.page(); await pairThrough(h);
    await listener.close();
});

test('forged endpoint: a page relayed to a listener with a different capability fails closed at both ends', async () => {
    const real = await openPairingIngress({extensionId, expectedBuild: build, phase: 'pairing', installation: 'first-install', intent: 'pair', targetArtifact: build, transitionMarker: zero});
    const h = await harness({}, {readConfig: async name => real.files[name]!});
    const accepted = h.listener.accept().catch((e: PairingIngressError) => e.code);
    await h.page();
    assert.equal(await accepted, 'access-denied');
    await until(() => !h.ingress.busy, 'ingress settled');
    assert.equal(h.connector.identity, undefined);
    assert.equal(h.ingress.busy, false);
    await real.close();
});

test('concurrent attempts fail closed: a second page port or a second socket ends the exchange', async () => {
    const h = await harness();
    const accepted = h.listener.accept().catch((e: PairingIngressError) => e.code);
    const first = await h.page();
    const second = portPair();
    h.ingress.handleConnect(second.worker);
    await until(() => !second.open && !first.open && !h.ingress.busy, 'both ports closed and slot released');
    assert.equal(second.open, false);
    assert.equal(first.open, false);
    assert.equal(h.ingress.busy, false);
    await accepted;
    assert.equal(h.connector.pin, undefined);

    const k = await harness();
    const failed = k.listener.accept().then(e => e.begin('1'.repeat(32))).catch((e: PairingIngressError) => e.code);
    await k.page();
    await k.listener.accept();
    const intruder = new WebSocket(`ws://127.0.0.1:${k.listener.port}/hotels-installation-v1`, {origin: `chrome-extension://${extensionId}`});
    await new Promise(resolve => { intruder.on('error', resolve); intruder.on('close', resolve); });
    assert.equal(await failed, 'concurrent-attempt');
    assert.equal(k.connector.pin, undefined);
});

test('replay and restart: a consumed capability is refused by the same ingress and by a restarted worker instance', async () => {
    const h = await harness();
    await h.page(); await pairThrough(h);
    const pin = structuredClone(h.connector.pin);
    const again = fakeListener(h.ingress);
    assert.deepEqual(await again.recv(), {type: 'refused', code: 'access-denied'});
    // Worker restart: a fresh module-level instance over the same durable storage.
    const restarted = new InstallationIngress({extensionId, pageUrl, build, storage: h.storage, identityStore: h.connector, readConfig: async name => h.listener.files[name]!});
    const replay = fakeListener(restarted);
    assert.deepEqual(await replay.recv(), {type: 'refused', code: 'access-denied'});
    assert.deepEqual(h.connector.pin, pin);

    // Restart mid-exchange (consumed, not completed) cannot resurrect it either.
    const m = await harness();
    await m.page();
    const exchange = await m.listener.accept();
    await exchange.begin('1'.repeat(32));
    const revived = new InstallationIngress({extensionId, pageUrl, build, storage: m.storage, identityStore: m.connector, readConfig: async name => m.listener.files[name]!});
    const late = fakeListener(revived);
    assert.deepEqual(await late.recv(), {type: 'refused', code: 'access-denied'});
    exchange.abort();
    assert.equal(m.connector.pin, undefined);
});

test('frames are ordered and replay-protected: duplicated, reordered or re-labelled frames are refused', async () => {
    for (const attack of ['duplicate', 'skip', 'wrong-direction', 'tampered'] as const) {
        const {ingress, connector, capability} = await standalone();
        const l = fakeListener(ingress);
        l.send({type: 'listener-hello', version: 1, nonce: 'f'.repeat(64)});
        const hello = await l.recv() as {nonce: string};
        const transcript = installationTranscript(contextOf(capability), build, 'f'.repeat(64), hello.nonce);
        l.send({type: 'listener-proof', proof: await installationMac(capability.capability, 'listener-proof', transcript)});
        const begin = {kind: 'pairing-begin', bootstrapId: '1'.repeat(32)};
        if (attack === 'duplicate') {
            const frame = await sealFrame(capability.capability, transcript, 'listener-to-connector', 0, begin);
            l.send(frame);
            assert.equal((await l.recv() as {body: {kind: string}}).body.kind, 'pairing-offer');
            l.send(frame);
        } else if (attack === 'skip') l.send(await sealFrame(capability.capability, transcript, 'listener-to-connector', 1, begin));
        else if (attack === 'wrong-direction') l.send(await sealFrame(capability.capability, transcript, 'connector-to-listener', 0, begin));
        else l.send({...await sealFrame(capability.capability, transcript, 'listener-to-connector', 0, begin), body: {kind: 'pairing-begin', bootstrapId: '2'.repeat(32)}});
        const refusal = await l.recv() as {type: string; body?: {kind: string; code: string}};
        assert.equal(refusal.body?.kind, 'refused', attack);
        assert.equal(refusal.body?.code, 'access-denied');
        assert.equal(await l.closed(), true);
        if (attack !== 'duplicate') assert.equal(connector.identity, undefined);
        assert.equal(connector.pin, undefined);
    }
});

test('expiry: expired, over-long and timed-out capabilities fail closed and are never renewed', async () => {
    const base = Date.now();
    const expired = await standalone({expiresAt: base - 1});
    assert.deepEqual(await fakeListener(expired.ingress).recv(), {type: 'refused', code: 'timeout'});
    assert.equal(expired.storage.data[consumedStorageKey], undefined);
    const tooLong = await standalone({expiresAt: base + 61000});
    assert.deepEqual(await fakeListener(tooLong.ingress).recv(), {type: 'refused', code: 'access-denied'});
    // 80 ms of lifetime left: the exchange ends on its own even while the listener keeps talking.
    // Frozen clock: exactly 80 ms of lifetime remain however slowly the config is read under load.
    const expiresAt = Date.now() + 60000;
    const short = await standalone({expiresAt}, () => expiresAt - 80);
    const l = fakeListener(short.ingress);
    l.send({type: 'listener-hello', version: 1, nonce: 'f'.repeat(64)});
    assert.equal((await l.recv() as {type: string}).type, 'connector-hello');
    await until(() => l.disconnected && !short.ingress.busy, 'exchange expiry');
    assert.equal(l.disconnected, true);
    assert.equal(short.ingress.busy, false);
    assert.ok(Array.isArray((short.storage.data[consumedStorageKey] as {consumed: unknown[]}).consumed));
    assert.equal(short.connector.identity, undefined);
    // A malformed consumption record fails closed instead of being repaired.
    const broken = await standalone();
    broken.storage.data[consumedStorageKey] = {version: 1, consumed: 'x'};
    assert.deepEqual(await fakeListener(broken.ingress).recv(), {type: 'refused', code: 'access-denied'});
    assert.deepEqual(broken.storage.data[consumedStorageKey], {version: 1, consumed: 'x'});
});

test('no secret in URLs, wire frames or logs; installationId appears only in the authenticated offer and acceptance', async () => {
    const logged: unknown[] = [];
    const methods = ['log', 'info', 'warn', 'error', 'debug'] as const;
    const saved = methods.map(m => console[m]);
    for (const m of methods) console[m] = (...args: unknown[]) => { logged.push(args); };
    let h: Awaited<ReturnType<typeof harness>>;
    try {
        h = await harness();
        await h.page();
        await pairThrough(h);
    } finally { methods.forEach((m, i) => { console[m] = saved[i]!; }); }
    assert.deepEqual(logged, []);
    const capability = capabilityOf(h.listener.files).capability;
    const wire = h.wire.join('\n');
    assert.ok(!wire.includes(capability));
    assert.ok(!JSON.stringify(h.storage.data).includes(capability));
    assert.equal(JSON.parse(h.listener.files[installationListenerFile]!).port, h.listener.port);
    assert.deepEqual(Object.keys(JSON.parse(h.listener.files[installationListenerFile]!)).sort(), ['port', 'version']);
    const id = storedInstallationId(h.storage) as string;
    const carrying = h.wire.filter(frame => frame.includes(id)).map(frame => JSON.parse(frame.slice(4)).body?.kind);
    assert.deepEqual(carrying, ['pairing-offer', 'pairing-peer', 'pairing-complete']);
    assert.ok(!wire.includes('password') && !wire.includes('PrivateKey') && !wire.includes('token'));
});
