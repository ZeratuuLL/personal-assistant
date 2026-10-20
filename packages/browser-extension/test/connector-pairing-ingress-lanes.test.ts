import './fixtures/legacy-install/isolated-home.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {build as esbuild} from 'esbuild';
import {build, extensionId, harness, memoryIdentityStore, memoryStorage, pageUrl, pairThrough, portPair, settle, storedInstallationId, until, zero} from './fixtures/connector-pairing-ingress.js';
import {installationStorageKey} from '../src/hotel/installation.js';
import {InstallationIngress, registerInstallationIngress, type IngressPort} from '../src/hotel/connector/credentials/installation-ingress.js';
import {installationMac, installationTranscript, sealFrame, validCapabilityConfig} from '../src/hotel/connector/credentials/installation-wire.js';
import {openPairingIngress, PairingIngressError} from '../src/hotel/connector/release/pairing-ingress.js';
import {runInstallationPage} from '../src/hotel/connector/credentials/installation-page.js';
import {methods} from '../src/hotel/connector/contract.js';

const root = fileURLToPath(new URL('..', import.meta.url));
async function bundle(entry: string) {
    const result = await esbuild({entryPoints: [path.join(root, entry)], bundle: true, write: false, metafile: true, platform: 'browser', format: 'iife', target: 'chrome120', logLevel: 'silent', external: ['ws', 'node:*']});
    return {text: result.outputFiles[0]!.text, inputs: Object.keys(result.metafile!.inputs).map(file => path.relative(root, path.resolve(process.cwd(), file)).split(path.sep).join('/'))};
}
const inputs = async (entry: string) => (await bundle(entry)).inputs;

test('page bundle structure: the installation page imports only page-safe constants and never storage, identity or credential code', async () => {
    const files = await inputs('src/hotel/connector/credentials/installation-page.ts');
    assert.deepEqual(files.sort(), ['src/hotel/connector/credentials/installation-constants.ts', 'src/hotel/connector/credentials/installation-page.ts']);
    // The shipped page code (as built for install.js) contains no storage, identity or capability access.
    const {text} = await bundle('src/hotel/connector/credentials/installation-page.ts');
    for (const needle of ['storage', 'hotelInstallationIdV1', 'installation-capability', 'hotel-credential', 'subtle', 'importScripts'])
        assert.ok(!text.includes(needle), needle);
    assert.ok(text.includes('installation-listener.json') && text.includes('hotels-installation-v1'));
    const constants = fs.readFileSync(path.join(root, 'src/hotel/connector/credentials/installation-constants.ts'), 'utf8');
    assert.ok(!/^\s*import\b/m.test(constants));
});

test('ordinary and credential lanes cannot reach bootstrap or the ingress: import graph and method registry', async () => {
    const forbidden = ['credentials/bootstrap.ts', 'credentials/installation-ingress.ts', 'credentials/installation-wire.ts', 'release/pairing-ingress.ts'];
    for (const entry of ['src/hotel/connector/transport/worker.ts', 'src/hotel/connector/transport/session.ts', 'src/hotel/connector/transport/scheduler.ts',
        'src/hotel/connector/credentials/channel.ts', 'src/hotel/connector/credentials/submission.ts', 'src/hotel/connector/primitives/executor.ts']) {
        const files = await inputs(entry);
        for (const bad of forbidden) assert.ok(!files.some(f => f.endsWith(bad)), `${entry} reaches ${bad}`);
    }
    for (const name of Object.keys(methods)) assert.doesNotMatch(name, /pair|bootstrap|install|maintenance|fence|quiesc|activation|abort/i);
    // The connector only owns its fixed port name; other runtime ports are untouched.
    const listeners: ((port: IngressPort) => void)[] = [];
    const ingress = registerInstallationIngress({runtime: {id: extensionId, getURL: p => `chrome-extension://${extensionId}/${p}`, onConnect: {addListener: l => { listeners.push(l); }}}},
        {build, storage: memoryStorage(), readConfig: async () => { throw new Error('never read'); }});
    assert.equal(listeners.length, 1);
    const other = portPair(undefined, 'hotels-connector-v1');
    listeners[0]!(other.worker);
    await settle();
    assert.equal(other.open, true);
    assert.equal(ingress.busy, false);
});

test('concurrent first-install ingress over one storage creates exactly one identity (one module-level chain)', async () => {
    const storage = memoryStorage(), connector = memoryIdentityStore();
    const [a, b] = await Promise.all([harness({}, {}, {storage, connector}), harness({}, {}, {storage, connector})]);
    await Promise.all([a.page(), b.page()]);
    const results = await Promise.allSettled([pairThrough(a), pairThrough(b)]);
    const ids = new Set(results.filter(r => r.status === 'fulfilled').map(r => (r as PromiseFulfilledResult<Awaited<ReturnType<typeof pairThrough>>>).value.offer.endpoint.installationId));
    assert.ok(ids.size <= 1);
    assert.equal(storage.writes.filter(w => Object.hasOwn(w, installationStorageKey)).length, 1);
    assert.ok(ids.size === 0 || ids.has(storedInstallationId(storage) as string));
    // Many simultaneous first-install exchanges, each with its own ingress instance (duplicate composition).
    const s2 = memoryStorage();
    const many = await Promise.all(Array.from({length: 4}, () => harness({}, {}, {storage: s2})));
    await Promise.all(many.map(h => h.page()));
    const offers = await Promise.all(many.map(async h => (await h.listener.accept()).begin('1'.repeat(32))));
    assert.equal(new Set(offers.map(o => o.endpoint.installationId)).size, 1);
    assert.equal(s2.writes.filter(w => Object.hasOwn(w, installationStorageKey)).length, 1);
    for (const h of many) await h.listener.close();
});

test('maintenance is not a namespace: maintenance-* capabilities and control frames are refused as unknown', async () => {
    const base = {version: 1, transactionId: '1'.repeat(32), installation: 'upgrade', listenerPort: 4000, expiresAt: Date.now() + 1000, capability: 'a'.repeat(64), targetArtifact: zero, transitionMarker: zero};
    assert.equal(validCapabilityConfig({...base, phase: 'pairing', intent: 'pair'}), true);
    assert.equal(validCapabilityConfig({...base, phase: 'pairing', intent: 're-pair'}), true);
    for (const phase of ['maintenance-fence', 'maintenance-quiescence', 'maintenance-settled-proof', 'maintenance-abort', 'maintenance-activation'])
        for (const intent of ['maintenance', 'pair', 're-pair']) assert.equal(validCapabilityConfig({...base, phase, intent}), false, `${phase}/${intent}`);
    assert.equal(validCapabilityConfig({...base, phase: 'pairing', intent: 'maintenance'}), false);
    assert.equal(validCapabilityConfig({...base, phase: 'pairing', intent: 'pair', extra: 1}), false);
    // The installer-side listener cannot be opened for an invalid phase or intent: it rejects with a fixed error and leaves no open listener.
    for (const options of [{phase: 'maintenance-fence', intent: 'maintenance'}, {phase: 'maintenance-abort', intent: 'pair'}, {phase: 'pairing', intent: 'maintenance'}]) {
        const probe = net.createServer();
        await new Promise<void>(resolve => probe.listen(0, '127.0.0.1', () => resolve()));
        const port = (probe.address() as net.AddressInfo).port;
        await new Promise<void>(resolve => probe.close(() => resolve()));
        await assert.rejects(openPairingIngress({extensionId, expectedBuild: build, installation: 'upgrade', targetArtifact: build, transitionMarker: zero, port, ...options} as never),
            (error: unknown) => error instanceof PairingIngressError && error.code === 'invalid-input');
        const again = net.createServer();
        await new Promise<void>((resolve, reject) => { again.once('error', reject); again.listen(port, '127.0.0.1', () => resolve()); });
        await new Promise<void>(resolve => again.close(() => resolve()));
    }
    // A forged maintenance-* capability file (as a former installer would write it) is refused before any frame or effect.
    const listener = await openPairingIngress({extensionId, expectedBuild: build, phase: 'pairing', installation: 'upgrade', intent: 'pair', targetArtifact: build, transitionMarker: zero});
    const genuine = JSON.parse(listener.files['installation-capability.json']!);
    const failed = listener.accept().catch((e: PairingIngressError) => e.code);
    const storage = memoryStorage({[installationStorageKey]: 'c'.repeat(64)}), connector = memoryIdentityStore();
    const forged = new InstallationIngress({extensionId, pageUrl, build, storage, identityStore: connector,
        readConfig: async () => JSON.stringify({...genuine, phase: 'maintenance-fence', intent: 'maintenance'})});
    const forgedPort = portPair(), inbox: unknown[] = [];
    forgedPort.page.onMessage.addListener(m => inbox.push(m));
    forged.handleConnect(forgedPort.worker);
    await until(() => !forged.busy && !forgedPort.open, 'maintenance capability refused');
    assert.deepEqual(inbox, [JSON.stringify({type: 'refused', code: 'access-denied'})]);
    assert.equal(storage.writes.length, 0);
    assert.equal(connector.identity, undefined);
    await listener.close();
    assert.equal(await failed, 'closed');
    // A maintenance control frame on an authenticated pairing exchange is not a pairing body and is refused.
    const live = await openPairingIngress({extensionId, expectedBuild: build, phase: 'pairing', installation: 'upgrade', intent: 'pair', targetArtifact: build, transitionMarker: zero});
    const capability = JSON.parse(live.files['installation-capability.json']!);
    const ingress = new InstallationIngress({extensionId, pageUrl, build, storage: memoryStorage({[installationStorageKey]: 'c'.repeat(64)}), readConfig: async () => JSON.stringify(capability)});
    const pair = portPair(), frames: unknown[] = [];
    pair.page.onMessage.addListener(m => frames.push(JSON.parse(m as string)));
    ingress.handleConnect(pair.worker);
    pair.page.postMessage(JSON.stringify({type: 'listener-hello', version: 1, nonce: 'f'.repeat(64)}));
    await until(() => frames.length > 0, 'connector hello');
    const hello = frames.shift() as {nonce: string};
    const context = {extensionId, listenerPort: capability.listenerPort, transactionId: capability.transactionId, phase: capability.phase, installation: capability.installation,
        intent: capability.intent, targetArtifact: capability.targetArtifact, transitionMarker: capability.transitionMarker};
    const transcript = installationTranscript(context, build, 'f'.repeat(64), hello.nonce);
    pair.page.postMessage(JSON.stringify({type: 'listener-proof', proof: await installationMac(capability.capability, 'listener-proof', transcript)}));
    pair.page.postMessage(JSON.stringify(await sealFrame(capability.capability, transcript, 'listener-to-connector', 0, {kind: 'maintenance-control', name: 'quiescence', fields: {}})));
    await until(() => frames.length > 0, 'connector refusal');
    assert.equal((frames[0] as {body: {code: string}}).body.code, 'access-denied');
    await live.close();
});

test('page refusal paths: the page relays only bounded strings', async () => {
    // Page refusal paths: framed, malformed listener file, oversize frames.
    const statuses: string[] = [];
    const env = (text: string, topLevel = true) => ({runtime: {getURL: (p: string) => p, connect: () => { throw new Error('must not connect'); }},
        fetch: async () => ({ok: true, text: async () => text}), openSocket: () => { throw new Error('must not open'); }, topLevel, status: (s: string) => { statuses.push(s); }});
    assert.equal(await runInstallationPage(env('{"version":1,"port":4000}', false) as never), 'refused');
    for (const text of ['{"version":1,"port":80}', '{"version":2,"port":4000}', '{"version":1,"port":4000,"capability":"x"}', 'not json', 'x'.repeat(300)])
        assert.equal(await runInstallationPage(env(text) as never), 'refused', text);
    assert.ok(statuses.every(s => s === 'Installation step failed. Return to the installer.'));
    const listener = await openPairingIngress({extensionId, expectedBuild: build, phase: 'pairing', installation: 'first-install', intent: 'pair', targetArtifact: build, transitionMarker: zero});
    const failed = listener.accept().catch((e: PairingIngressError) => e.code);
    // Storage slower than the 50 ms the original assertion slept (the root-1 load failure): the refusal must still arrive.
    const fast = memoryStorage();
    const slow = {get: async (k: string) => { await settle(60); return fast.get(k); }, set: async (i: Record<string, unknown>) => { await settle(60); return fast.set(i); }};
    const big = new InstallationIngress({extensionId, pageUrl, build, storage: slow, readConfig: async n => listener.files[n]!});
    const pair = portPair(), relayed: unknown[] = [];
    let pageDisconnected = false;
    pair.page.onMessage.addListener(m => relayed.push(m));
    // Like Chrome, the fixture delivers frames posted before a disconnect ahead of the page's onDisconnect.
    pair.page.onDisconnect.addListener(() => { pageDisconnected = true; });
    big.handleConnect(pair.worker);
    pair.page.postMessage('x'.repeat(20000));
    // The connector reads and durably consumes the capability before it parses any frame; wait for that, bounded.
    await until(() => pageDisconnected && !big.busy, 'oversized frame refused');
    assert.equal(pair.open, false);
    // Nothing unbounded is relayed back: only the fixed, unauthenticated refusal.
    assert.deepEqual(relayed, [JSON.stringify({type: 'refused', code: 'invalid-input'})]);
    await listener.close();
    assert.equal(await failed, 'closed');
});
