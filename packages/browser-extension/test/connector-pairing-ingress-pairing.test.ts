import './fixtures/legacy-install/isolated-home.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import {build, harness, memoryIdentityStore, memoryStorage, pairThrough, storedInstallationId, until, workerEndpoint} from './fixtures/connector-pairing-ingress.js';
import {installationStorageKey} from '../src/hotel/installation.js';
import {loadPinned} from '../src/hotel/connector/credentials/crypto.js';
import {pinsAgree} from '../src/hotel/connector/release/pairing-ingress.js';
import {consumedStorageKey} from '../src/hotel/connector/credentials/installation-ingress.js';

const existingId = 'c'.repeat(64);

test('first install: authenticated ingress initializes the identity once, pairs, and both pins agree before recovery', async () => {
    const h = await harness();
    await h.page();
    const result = await pairThrough(h);
    // Q11: installationId comes from the connector's pairing offer and equals the authoritative stored value.
    assert.match(result.offer.endpoint.installationId, /^[a-f0-9]{64}$/);
    assert.equal(result.offer.endpoint.installationId, storedInstallationId(h.storage));
    assert.equal(await pinsAgree(result.connectorAcceptance, result.workerAcceptance), true);
    const connector = await loadPinned(h.connector, 'connector'), worker = await loadPinned(result.worker.store, 'signed-worker');
    assert.equal(connector.pin.peer.keyId, worker.local.identity.keyId);
    assert.equal(worker.pin.peer.keyId, connector.local.identity.keyId);
    assert.equal(connector.pin.pairingTranscriptDigest, worker.pin.pairingTranscriptDigest);
    // Consumption was durably recorded before the identity was created.
    const order = h.storage.writes.map(w => Object.keys(w)[0]);
    assert.ok(order.indexOf(consumedStorageKey) < order.indexOf(installationStorageKey));
    await h.listener.close();
});

test('upgrade: existing identity is read, never generated; missing or malformed upgrade identity fails closed without effect', async () => {
    const upgrade = await harness({installation: 'upgrade'}, {}, {storage: memoryStorage({[installationStorageKey]: existingId})});
    await upgrade.page();
    const result = await pairThrough(upgrade, undefined, {expectedInstallationId: existingId});
    assert.equal(result.offer.endpoint.installationId, existingId);
    assert.equal(storedInstallationId(upgrade.storage), existingId);

    for (const initial of [{}, {[installationStorageKey]: 'C'.repeat(64)}, {[installationStorageKey]: 'c'.repeat(32)}]) {
        const h = await harness({installation: 'upgrade'}, {}, {storage: memoryStorage(initial)});
        await h.page();
        const exchange = await h.listener.accept();
        await assert.rejects(exchange.begin('1'.repeat(32)), {code: 'refused', connectorCode: 'invalid-input'});
        assert.deepEqual(h.storage.data[installationStorageKey], initial[installationStorageKey as keyof typeof initial]);
        assert.equal(h.connector.identity, undefined);
        assert.equal(h.connector.pin, undefined);
    }
});

test('identity mismatch: installer-expected upgrade identity or a mismatched worker offer fails before any pin write', async () => {
    const h = await harness({installation: 'upgrade'}, {}, {storage: memoryStorage({[installationStorageKey]: existingId})});
    await h.page();
    const exchange = await h.listener.accept();
    await assert.rejects(exchange.begin('1'.repeat(32), 'd'.repeat(64)), {code: 'identity-mismatch'});
    assert.equal(h.connector.pin, undefined);

    const other = await harness({installation: 'upgrade'}, {}, {storage: memoryStorage({[installationStorageKey]: existingId})});
    await other.page();
    const ex = await other.listener.accept();
    const offer = await ex.begin('1'.repeat(32));
    const foreign = await workerEndpoint({...offer, endpoint: {...offer.endpoint, installationId: 'e'.repeat(64)}});
    await assert.rejects(ex.sign(foreign.offer), {code: 'identity-mismatch'});
    assert.equal(other.connector.pin, undefined);

    // A connector endpoint identity bound to another installation value is refused by the connector (pin-mismatch).
    const stale = await harness({installation: 'upgrade'}, {}, {storage: memoryStorage({[installationStorageKey]: existingId})});
    const seeded = await harness({installation: 'first-install'});
    await seeded.page(); await pairThrough(seeded);
    stale.connector.identity = seeded.connector.identity;
    await stale.page();
    const staleExchange = await stale.listener.accept();
    await assert.rejects(staleExchange.begin('1'.repeat(32)), {code: 'refused', connectorCode: 'pin-mismatch'});
    assert.equal(stale.connector.pin, undefined);
});

test('first-install vs upgrade ordering: pairing precedes publication; a re-run first-install keeps the stored identity', async () => {
    const storage = memoryStorage(), connector = memoryIdentityStore(), workerStore = memoryIdentityStore();
    const first = await harness({installation: 'first-install'}, {}, {storage, connector});
    await first.page();
    const a = await pairThrough(first, workerStore);
    // The id the installer would publish in discovery is exactly the one the offer carried.
    const published = a.offer.endpoint.installationId;
    const upgrade = await harness({installation: 'upgrade'}, {}, {storage, connector});
    await upgrade.page();
    const b = await pairThrough(upgrade, workerStore, {expectedInstallationId: published});
    assert.equal(b.offer.endpoint.keyId, a.offer.endpoint.keyId);
    assert.equal(await pinsAgree(b.connectorAcceptance, b.workerAcceptance), true);
    const again = await harness({installation: 'first-install'}, {}, {storage, connector});
    await again.page();
    const c = await pairThrough(again, workerStore);
    assert.equal(c.offer.endpoint.installationId, published);
    assert.equal(storage.writes.filter(w => Object.hasOwn(w, installationStorageKey)).length, 1);
});

test('partial pin writes fail closed: no recovery until both pins agree', async () => {
    // Worker pins, connector pin write fails.
    const h = await harness();
    h.connector.failPin = true;
    await h.page();
    const exchange = await h.listener.accept();
    const offer = await exchange.begin('1'.repeat(32));
    const worker = await workerEndpoint(offer);
    const signature = await exchange.sign(worker.offer);
    const workerAcceptance = await worker.finish(signature);
    await assert.rejects(exchange.finish(worker.workerSignature), {code: 'refused', connectorCode: 'internal-error'});
    assert.equal(await pinsAgree(undefined, workerAcceptance), false);
    await assert.rejects(loadPinned(h.connector, 'connector'), {code: 'pairing-required'});

    // Connector pins, worker never finishes.
    const k = await harness();
    await k.page();
    const ex = await k.listener.accept();
    const o = await ex.begin('1'.repeat(32));
    const w = await workerEndpoint(o);
    await ex.sign(w.offer);
    const connectorAcceptance = await ex.finish(w.workerSignature);
    assert.equal(await pinsAgree(connectorAcceptance, undefined), false);
    await assert.rejects(loadPinned(w.store, 'signed-worker'), {code: 'pairing-required'});

    // Diverging acceptances never agree.
    const p = await harness(); await p.page();
    const r = await pairThrough(p);
    assert.equal(await pinsAgree(r.connectorAcceptance, {...r.workerAcceptance, transcriptDigest: 'f'.repeat(64)}), false);
});

test('implicit replacement fails closed; re-pair intent requires settled maintenance and then replaces', async () => {
    const storage = memoryStorage(), connector = memoryIdentityStore();
    const first = await harness({}, {}, {storage, connector});
    await first.page();
    await pairThrough(first);
    const pinned = structuredClone(connector.pin);

    // Ordinary deliberate pairing against a new worker identity: pin-mismatch, pin unchanged.
    const implicit = await harness({installation: 'upgrade'}, {}, {storage, connector});
    await implicit.page();
    await assert.rejects(pairThrough(implicit), {code: 'refused', connectorCode: 'pin-mismatch'});
    assert.deepEqual(connector.pin, pinned);

    // Re-pair intent without the settled-maintenance hook: refused before any effect.
    const unsettled = await harness({installation: 'upgrade', intent: 're-pair'}, {}, {storage, connector});
    await unsettled.page();
    const ex = await unsettled.listener.accept();
    await assert.rejects(ex.begin('1'.repeat(32)), {code: 'refused', connectorCode: 'unauthorized-action'});
    assert.deepEqual(connector.pin, pinned);

    // Hook answering false is also refused.
    const no = await harness({installation: 'upgrade', intent: 're-pair'}, {pinReplacementSettled: async () => false}, {storage, connector});
    await no.page();
    await assert.rejects(pairThrough(no, undefined, {replacePin: true}), {code: 'refused', connectorCode: 'unauthorized-action'});
    assert.deepEqual(connector.pin, pinned);

    const contexts: unknown[] = [];
    const yes = await harness({installation: 'upgrade', intent: 're-pair'}, {pinReplacementSettled: async context => { contexts.push(context); return true; }}, {storage, connector});
    await yes.page();
    const r = await pairThrough(yes, undefined, {replacePin: true});
    assert.notDeepEqual(connector.pin, pinned);
    assert.equal(connector.pin!.peer.keyId, r.worker.offer.endpoint.keyId);
    assert.equal(await pinsAgree(r.connectorAcceptance, r.workerAcceptance), true);
    assert.equal(contexts.length, 2);
    assert.deepEqual(Object.keys(contexts[0] as object).sort(), ['build', 'phase', 'targetArtifact', 'transactionId', 'transitionMarker']);
});

test('wrong loaded build: the listener refuses before granting authority; no identity or pin is created', async () => {
    const h = await harness({expectedBuild: 'a'.repeat(64)});
    const accepted = h.listener.accept();
    await h.page();
    await assert.rejects(accepted, {code: 'build-mismatch'});
    await until(() => !h.ingress.busy, 'ingress settled');
    assert.equal(h.connector.identity, undefined);
    assert.equal(storedInstallationId(h.storage), undefined);
    assert.equal(h.ingress.busy, false);
    assert.notEqual(build, 'a'.repeat(64));
});
