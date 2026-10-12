import './fixtures/legacy-install/isolated-home.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import {build, extensionId, harness, memoryIdentityStore, memoryStorage, pageSender, pageUrl, pairThrough, portPair, settle, until, workerEndpoint, zero} from './fixtures/connector-pairing-ingress.js';
import {InstallationIngress, consumedCapacity, consumedStorageKey} from '../src/hotel/connector/credentials/installation-ingress.js';
import {randomHex} from '../src/hotel/connector/transport/wire.js';

/** Identity store whose readPin can be held, so finishPairing is suspended just before its pin write. */
function pausableStore() {
    const store = memoryIdentityStore();
    const read = store.readPin.bind(store);
    let release: (() => void) | undefined, reached: (() => void) | undefined;
    const paused = {hold: false, reached: new Promise<void>(r => { reached = r; })};
    store.readPin = async () => {
        if (paused.hold) { reached?.(); await new Promise<void>(r => { release = r; }); }
        return read();
    };
    return {store, paused, release: () => release?.()};
}
async function suspendAtPinWrite(intent: 'pair' | 're-pair', seed?: Awaited<ReturnType<typeof harness>>) {
    const p = pausableStore();
    if (seed) { p.store.identity = seed.connector.identity; p.store.pin = seed.connector.pin; }
    const h = await harness({installation: seed ? 'upgrade' : 'first-install', intent}, {pinReplacementSettled: async () => true},
        {storage: seed?.storage ?? memoryStorage(), connector: p.store});
    const pair = await h.page();
    const exchange = await h.listener.accept();
    const offer = await exchange.begin('1'.repeat(32));
    const worker = await workerEndpoint(offer);
    const signature = await exchange.sign(worker.offer);
    await worker.finish(signature, intent === 're-pair');
    p.paused.hold = true;
    const finishing = exchange.finish(worker.workerSignature).then(() => 'completed', e => e.code as string);
    await p.paused.reached;
    return {h, p, pair, finishing};
}

test('an exchange aborted by a concurrent connection cannot replace the pin, and the slot is held until its effects settle', async () => {
    const seed = await harness();
    await seed.page(); await pairThrough(seed);
    const before = structuredClone(seed.connector.pin);
    const {h, p, finishing} = await suspendAtPinWrite('re-pair', seed);
    const intruder = portPair();
    h.ingress.handleConnect(intruder.worker);
    await until(() => !intruder.open, 'intruder refused');
    assert.equal(intruder.open, false);
    // The aborted exchange is still draining: a further attempt is refused rather than overlapping it.
    assert.equal(h.ingress.busy, true);
    const third = portPair();
    h.ingress.handleConnect(third.worker);
    await until(() => !third.open, 'third attempt refused');
    assert.equal(third.open, false);
    p.release();
    assert.notEqual(await finishing, 'completed');
    await until(() => !h.ingress.busy, 'aborted exchange settled');
    assert.deepEqual(p.store.pin, before, 'aborted exchange must not write the pin');
    assert.equal(h.ingress.busy, false);
});

test('an exchange aborted by disconnect cannot write the first pin', async () => {
    const {h, p, pair, finishing} = await suspendAtPinWrite('pair');
    pair.page.disconnect();
    await settle(50);
    assert.equal(h.ingress.busy, true);
    p.release();
    await until(() => !h.ingress.busy, 'aborted exchange settled');
    assert.equal(p.store.pin, undefined);
    assert.equal(h.ingress.busy, false);
    // Closing the tab would also close its socket; the fake page port does not, so end the listener here.
    await h.listener.close();
    assert.notEqual(await finishing, 'completed');
    // After settlement a fresh, separately provisioned exchange works normally.
    const next = await harness({installation: 'upgrade'}, {}, {storage: h.storage, connector: p.store});
    p.paused.hold = false;
    await next.page();
    await pairThrough(next);
    assert.ok(p.store.pin);
});

test('the deadline is enforced at the pin write even if the timer has not yet fired', async () => {
    let offset = 0;
    const p = pausableStore();
    const h = await harness({}, {now: () => Date.now() + offset}, {connector: p.store});
    await h.page();
    const exchange = await h.listener.accept();
    const offer = await exchange.begin('1'.repeat(32));
    const worker = await workerEndpoint(offer);
    const signature = await exchange.sign(worker.offer);
    await worker.finish(signature);
    p.paused.hold = true;
    const finishing = exchange.finish(worker.workerSignature).then(() => 'completed', e => e.code as string);
    await p.paused.reached;
    offset = 61000;
    p.release();
    assert.notEqual(await finishing, 'completed');
    assert.equal(p.store.pin, undefined);
});

function configAt(now: number) {
    return {version: 1, transactionId: randomHex(), phase: 'pairing', installation: 'first-install', intent: 'pair', listenerPort: 40000,
        expiresAt: now + 60000, capability: randomHex(32), targetArtifact: build, transitionMarker: zero};
}
async function firstReply(ingress: InstallationIngress): Promise<unknown> {
    const pair = portPair(pageSender());
    const inbox: unknown[] = [];
    pair.page.onMessage.addListener(m => inbox.push(JSON.parse(m as string)));
    ingress.handleConnect(pair.worker);
    pair.page.postMessage(JSON.stringify({type: 'listener-hello', version: 1, nonce: 'f'.repeat(64)}));
    await until(() => inbox.length > 0, 'first connector reply');
    pair.page.disconnect();
    await settle(5);
    return inbox[0];
}

test('consumption keeps every unexpired tombstone: 65 capabilities in 60 s never permit replay of the first', async () => {
    let offset = 0;
    const now = () => Date.now() + offset;
    const storage = memoryStorage();
    const configs = Array.from({length: consumedCapacity + 1}, () => configAt(now()));
    const fresh = (config: object) => new InstallationIngress({extensionId, pageUrl, build, storage, identityStore: memoryIdentityStore(), now, readConfig: async () => JSON.stringify(config)});
    for (const config of configs.slice(0, consumedCapacity))
        assert.equal((await firstReply(fresh(config)) as {type: string}).type, 'connector-hello');
    // Capacity reached: refuse new consumption with the fixed code, never evict an unexpired tombstone.
    assert.deepEqual(await firstReply(fresh(configs[consumedCapacity]!)), {type: 'refused', code: 'rate-limited'});
    const record = storage.data[consumedStorageKey] as {version: number; consumed: {marker: string; expiresAt: number}[]};
    assert.equal(record.version, 2);
    assert.equal(record.consumed.length, consumedCapacity);
    // Replay of the first, still-unexpired capability on a fresh instance is refused.
    assert.deepEqual(await firstReply(fresh(configs[0]!)), {type: 'refused', code: 'access-denied'});
    // Once the earlier capabilities have expired their tombstones are evicted and new consumption resumes.
    offset = 60001;
    const later = configAt(now());
    assert.equal((await firstReply(fresh(later)) as {type: string}).type, 'connector-hello');
    const after = storage.data[consumedStorageKey] as {consumed: unknown[]};
    assert.equal(after.consumed.length, 1);
    // An expired capability itself is refused as expired, not consumed again.
    assert.deepEqual(await firstReply(fresh(configs[0]!)), {type: 'refused', code: 'timeout'});
    // The pre-review v1 tombstone shape is malformed and fails closed.
    const legacy = memoryStorage({[consumedStorageKey]: {version: 1, consumed: ['a'.repeat(64)]}});
    const old = new InstallationIngress({extensionId, pageUrl, build, storage: legacy, identityStore: memoryIdentityStore(), now, readConfig: async () => JSON.stringify(configAt(now()))});
    assert.deepEqual(await firstReply(old), {type: 'refused', code: 'access-denied'});
});
