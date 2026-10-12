import './fixtures/legacy-install/isolated-home.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {build as esbuild} from 'esbuild';
import {build, extensionId, harness, memoryIdentityStore, memoryStorage, pageUrl, pairThrough, portPair, settle, storedInstallationId, until, zero} from './fixtures/connector-pairing-ingress.js';
import {installationStorageKey} from '../src/hotel/installation.js';
import {InstallationIngress, registerInstallationIngress, type IngressPort} from '../src/hotel/connector/credentials/installation-ingress.js';
import {installationMac, installationTranscript, maintenanceControls, sealFrame, validCapabilityConfig, validControlRequest, validControlResult} from '../src/hotel/connector/credentials/installation-wire.js';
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

const requests = {fence: {maintenanceDeadline: Date.now() + 600000}, quiescence: {}, 'settled-proof': {}, abort: {}, activation: {}} as const;
const results = {fence: {status: 'fenced'}, quiescence: {status: 'settled', admittedOperations: 0, pendingInjections: 0, pendingCleanups: 0},
    'settled-proof': {status: 'settled', currentEpochRecords: 3, unresolvedRecords: 0, quarantinedRecords: 1}, abort: {status: 'aborted'}, activation: {status: 'activating'}} as const;

test('maintenance namespace: one fixed control per capability on the same ingress and authentication', async () => {
    const seen: unknown[] = [];
    const handlers = Object.fromEntries(maintenanceControls.map(name => [name, async (fields: Record<string, unknown>, context: unknown, assertLive: () => void) => {
        assertLive(); seen.push({name, fields, context}); return results[name]; }]));
    for (const name of maintenanceControls) {
        const h = await harness({phase: `maintenance-${name}`, intent: 'maintenance', installation: 'upgrade', targetArtifact: 'a'.repeat(64), transitionMarker: 'c'.repeat(64)}, {maintenance: handlers});
        await h.page();
        const exchange = await h.listener.accept();
        assert.deepEqual(await exchange.control(name, requests[name]), results[name]);
        assert.deepEqual(seen.at(-1), {name, fields: requests[name],
            context: {transactionId: h.listener.transactionId, phase: `maintenance-${name}`, build, targetArtifact: 'a'.repeat(64), transitionMarker: 'c'.repeat(64)}});
        assert.equal(h.connector.identity, undefined);
    }
    // Maintenance authorization alone cannot invoke pairing.
    const m = await harness({phase: 'maintenance-fence', intent: 'maintenance', installation: 'upgrade'}, {maintenance: handlers}, {storage: memoryStorage({[installationStorageKey]: 'c'.repeat(64)})});
    await m.page();
    const mx = await m.listener.accept();
    await assert.rejects(mx.begin('1'.repeat(32)), {code: 'protocol'});
    const m2 = await harness({phase: 'maintenance-fence', intent: 'maintenance', installation: 'upgrade'}, {maintenance: handlers});
    await m2.page();
    await assert.rejects((await m2.listener.accept()).control('activation', {}), {code: 'invalid-input'});
    // Pairing authorization cannot invoke a maintenance control, and missing handlers are refused.
    const p = await harness();
    await p.page();
    await assert.rejects((await p.listener.accept()).control('fence', requests.fence), {code: 'protocol'});
    const absent = await harness({phase: 'maintenance-abort', intent: 'maintenance', installation: 'upgrade'});
    await absent.page();
    await assert.rejects((await absent.listener.accept()).control('abort', {}), {code: 'refused', connectorCode: 'unauthorized-action'});
    // Capability configuration: intent must match the phase.
    const base = {version: 1, transactionId: '1'.repeat(32), installation: 'upgrade', listenerPort: 4000, expiresAt: Date.now() + 1000, capability: 'a'.repeat(64), targetArtifact: zero, transitionMarker: zero};
    assert.equal(validCapabilityConfig({...base, phase: 'pairing', intent: 'maintenance'}), false);
    assert.equal(validCapabilityConfig({...base, phase: 'maintenance-fence', intent: 'pair'}), false);
    assert.equal(validCapabilityConfig({...base, phase: 'maintenance-fence', intent: 're-pair'}), false);
    assert.equal(validCapabilityConfig({...base, phase: 'maintenance-fence', intent: 'maintenance'}), true);
    assert.equal(validCapabilityConfig({...base, phase: 'pairing', intent: 'pair', extra: 1}), false);
});

test('maintenance fields are an exact registry: unregistered, secret-shaped or generic payloads are refused in both directions', async () => {
    // Registry shape: every control has exactly these request and result keys.
    assert.deepEqual(Object.fromEntries(maintenanceControls.map(n => [n, Object.keys(requests[n]).sort()])),
        {fence: ['maintenanceDeadline'], quiescence: [], 'settled-proof': [], abort: [], activation: []});
    for (const name of maintenanceControls) {
        assert.equal(validControlRequest(name, requests[name]), true);
        assert.equal(validControlResult(name, results[name]), true);
        assert.equal(validControlRequest(name, {...requests[name], unregisteredField: 123}), false, name);
        assert.equal(validControlResult(name, {...results[name], password: 'a'.repeat(64)}), false, name);
    }
    for (const bad of [{status: 'settled', admittedOperations: 'a'.repeat(64), pendingInjections: 0, pendingCleanups: 0}, {status: 'settled', admittedOperations: 1e9, pendingInjections: 0, pendingCleanups: 0},
        {status: 'done', admittedOperations: 0, pendingInjections: 0, pendingCleanups: 0}, {status: 'settled', admittedOperations: 0, pendingInjections: 0}])
        assert.equal(validControlResult('quiescence', bad), false, JSON.stringify(bad));
    // Reviewer reproducer: an authenticated listener sends an unregistered field and a handler returns {password, unregisteredField}.
    const leaky = async () => ({password: 'a'.repeat(64), unregisteredField: 123});
    const h = await harness({phase: 'maintenance-quiescence', intent: 'maintenance', installation: 'upgrade'}, {maintenance: {quiescence: leaky as never}});
    await h.page();
    await assert.rejects((await h.listener.accept()).control('quiescence', {unregisteredField: 123} as never), {code: 'invalid-input'});
    const k = await harness({phase: 'maintenance-quiescence', intent: 'maintenance', installation: 'upgrade'}, {maintenance: {quiescence: leaky as never}});
    await k.page();
    await assert.rejects((await k.listener.accept()).control('quiescence', {}), {code: 'refused', connectorCode: 'invalid-input'});
    assert.ok(!k.wire.join('\n').includes('unregisteredField') && !k.wire.join('\n').includes('password'));
    // A forged authenticated request carrying unregistered fields is refused by the connector before the handler runs.
    let called = false;
    const {ingress, capability} = await (async () => {
        const listener = await openPairingIngress({extensionId, expectedBuild: build, phase: 'maintenance-quiescence', installation: 'upgrade', intent: 'maintenance', targetArtifact: build, transitionMarker: zero});
        const capability = JSON.parse(listener.files['installation-capability.json']!);
        await listener.close();
        return {capability, ingress: new InstallationIngress({extensionId, pageUrl, build, storage: memoryStorage(), readConfig: async () => JSON.stringify(capability),
            maintenance: {quiescence: async () => { called = true; return results.quiescence; }}})};
    })();
    const pair = portPair(), inbox: unknown[] = [];
    pair.page.onMessage.addListener(m => inbox.push(JSON.parse(m as string)));
    ingress.handleConnect(pair.worker);
    pair.page.postMessage(JSON.stringify({type: 'listener-hello', version: 1, nonce: 'f'.repeat(64)}));
    await until(() => inbox.length > 0, 'connector hello');
    const hello = inbox.shift() as {nonce: string};
    const context = {extensionId, listenerPort: capability.listenerPort, transactionId: capability.transactionId, phase: capability.phase, installation: capability.installation,
        intent: capability.intent, targetArtifact: capability.targetArtifact, transitionMarker: capability.transitionMarker};
    const transcript = installationTranscript(context, build, 'f'.repeat(64), hello.nonce);
    pair.page.postMessage(JSON.stringify({type: 'listener-proof', proof: await installationMac(capability.capability, 'listener-proof', transcript)}));
    pair.page.postMessage(JSON.stringify(await sealFrame(capability.capability, transcript, 'listener-to-connector', 0, {kind: 'maintenance-control', name: 'quiescence', fields: {unregisteredField: 123}})));
    await until(() => inbox.length > 0, 'connector refusal');
    assert.equal((inbox[0] as {body: {code: string}}).body.code, 'invalid-input');
    assert.equal(called, false);
});

test('a maintenance handler result with unregistered fields is refused; the page relays only bounded strings', async () => {
    const h = await harness({phase: 'maintenance-settled-proof', intent: 'maintenance', installation: 'upgrade'},
        {maintenance: {'settled-proof': async () => ({detail: 'free text with a token'}) as never}});
    await h.page();
    await assert.rejects((await h.listener.accept()).control('settled-proof', {}), {code: 'refused', connectorCode: 'invalid-input'});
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
