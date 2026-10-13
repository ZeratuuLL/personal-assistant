import test, {type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {paired, identityStore, ticket} from './fixtures/hotel-channel.js';
import {beginPairing, finishPairing, pairingSignature} from '../../browser-extension/src/hotel/connector/credentials/bootstrap.js';
import {canonical, digest, ephemeral, generateIdentity, hex, loadPinned, validIdentity, seal, sign, signReceipt, unseal, unsigned, verify, type CredentialHello, type CredentialKeyOffer} from '../../browser-extension/src/hotel/connector/credentials/crypto.js';
import {randomHex} from '../../browser-extension/src/hotel/connector/transport/wire.js';
import {fileIdentityStore, publishDispatch, takeDispatch, receiptAccess, writeSubmissionReceipt} from '../src/hotel-credential-channel/store.js';
import {ReceiptConsumer} from '../../hotel-harness/src/connector/receipts.js';

const scratch = (t: TestContext) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hotel-n5-')); fs.chmodSync(dir, 0o700); t.after(() => fs.rmSync(dir, {recursive: true, force: true})); return dir;
};
async function exchange() {
    const p = await paired(), t = ticket();
    const body = {type: 'credential-hello' as const, ticket: t, document: {kind: 'document' as const, id: randomHex()}, workerKeyId: p.w.local.identity.keyId, connectorKeyId: p.c.local.identity.keyId, nonce: randomHex(32)};
    const hello: CredentialHello = {...body, signature: await sign(p.w.local, 'hello', body)};
    const pair = await ephemeral(), offerBody = {type: 'credential-key' as const, hello, ephemeralPublicKey: pair.publicKey, nonce: randomHex(32)};
    const offer: CredentialKeyOffer = {...offerBody, signature: await sign(p.c.local, 'key-offer', offerBody)};
    return {...p, t, hello, pair, offer};
}

test('G3 credential-free bootstrap persists identities and pins; ordinary recovery cannot create or replace trust', async t => {
    const empty = identityStore();
    await assert.rejects(loadPinned(empty, 'signed-worker'), {code: 'pairing-required'});
    assert.equal(empty.identity, undefined);
    await assert.rejects(beginPairing(empty, 'signed-worker', {mode: 'ordinary-cli', installationId: randomHex()} as never, randomHex()), {code: 'unauthorized-action'});
    const p = await paired(), dir = scratch(t), store = fileIdentityStore(dir);
    await store.writeIdentity(p.w.local); await store.writePin(p.worker.pin!);
    assert.deepEqual(await loadPinned(fileIdentityStore(dir), 'signed-worker'), {local: p.w.local, pin: p.worker.pin});
    assert.equal(fs.statSync(path.join(dir, 'identity.json')).mode & 0o777, 0o600);
    const restored = await beginPairing(store, 'signed-worker', p.authorization, randomHex());
    assert.deepEqual(restored.local, p.w.local);
    assert.ok(!canonical([p.c.offer, p.w.offer]).includes('password'));
    await assert.rejects(finishPairing(p.connector, p.c, p.w.offer, p.cs, p.ws, p.authorization), {code: 'unauthorized-action'});
    p.worker.pin!.peer = (await paired(p.authorization.installationId)).c.local.identity;
    // Peer pin changes cannot impersonate the old connector in an active session.
    assert.notEqual(p.worker.pin!.peer.keyId, p.c.local.identity.keyId);
    p.worker.pin!.local.keyId = '0'.repeat(64);
    await assert.rejects(loadPinned(p.worker, 'signed-worker'), {code: 'pin-mismatch'});
    p.worker.pin = undefined;
    await assert.rejects(loadPinned(p.worker, 'signed-worker'), {code: 'pairing-required'});
});

test('G3 pinned per-ticket ephemeral keys seal secrets; impersonation and routing/ciphertext tampering fail closed', async () => {
    const p = await exchange(), secret = {username: 'fixture-private-user', password: 'fixture-private-password'};
    const envelope = await seal(p.w.local, p.worker.pin!, p.offer, secret);
    assert.deepEqual(await unseal(p.c.local, p.connector.pin!, p.offer, p.pair.privateKey, envelope), secret);
    const wire = canonical([p.hello, p.offer, envelope]);
    assert.ok(!wire.includes(secret.username) && !wire.includes(secret.password));
    assert.equal(await verify(p.worker.pin!.peer, 'key-offer', unsigned(p.offer), p.offer.signature), true);
    for (const change of [
        {signature: '0'.repeat(128)}, {recipientKeyId: randomHex(32)}, {senderKeyId: randomHex(32)},
        {ciphertext: (parseInt(envelope.ciphertext.slice(0, 2), 16) ^ 0xff).toString(16).padStart(2, '0') + envelope.ciphertext.slice(2)}, {nonce: randomHex(12)}, {ephemeralPublicKey: randomHex(32)},
        {ticket: {...p.t, correlationId: randomHex()}}, {ticket: {...p.t, owner: {...p.t.owner, operationId: randomHex()}}},
    ]) await assert.rejects(unseal(p.c.local, p.connector.pin!, p.offer, p.pair.privateKey, {...envelope, ...change}));
    const imposter = await paired(p.authorization.installationId);
    await assert.rejects(seal(p.w.local, p.worker.pin!, {...p.offer, signature: await sign(imposter.c.local, 'key-offer', unsigned(p.offer))}, secret), {code: 'pin-mismatch'});
    const foreign = await seal(imposter.w.local, imposter.worker.pin!, (await (async () => {
        const body = {...unsigned(p.offer), hello: {...p.hello, workerKeyId: imposter.w.local.identity.keyId, connectorKeyId: imposter.c.local.identity.keyId}};
        return {...body, signature: await sign(imposter.c.local, 'key-offer', body)};
    })()), secret);
    await assert.rejects(unseal(p.c.local, p.connector.pin!, p.offer, p.pair.privateKey, foreign));
    const renewed = await ephemeral();
    assert.notEqual(renewed.publicKey, p.pair.publicKey);
});

test('G6 correlation dispatch and atomic receipts survive reload, consume once, reject malformed and wrong-operation evidence', async t => {
    const p = await paired(), dir = scratch(t), pins = scratch(t), store = fileIdentityStore(pins), expected = ticket();
    await store.writeIdentity(p.w.local); await store.writePin(p.worker.pin!);
    const dispatch = {version: 1 as const, ticket: expected, document: {kind: 'document' as const, id: randomHex()}};
    publishDispatch(dir, dispatch);
    assert.deepEqual(takeDispatch(dir, 'hilton'), dispatch);
    assert.throws(() => publishDispatch(dir, dispatch));
    assert.throws(() => takeDispatch(dir, 'hilton'));
    const completedAt = Date.now();
    const receipt = await signReceipt(p.w.local, {version: 1, receiptId: randomHex(), owner: expected.owner, provider: expected.provider, actionId: expected.actionId,
        ticketId: expected.ticket.id, workerKeyId: p.w.local.identity.keyId, connectorKeyId: p.c.local.identity.keyId, completedAt, mechanical: 'submitted', workerStatus: 'failed'});
    writeSubmissionReceipt(dir, expected, receipt);
    const data = fs.readdirSync(dir).map(n => fs.readFileSync(path.join(dir, n), 'utf8')).join('');
    assert.ok(!data.includes('authenticated') && !data.includes('password') && !data.includes('PrivateKey'));
    assert.equal(await new ReceiptConsumer(await receiptAccess(dir, pins)).consume(expected, completedAt, expected.expiresAt), 'submitted');
    await assert.rejects(new ReceiptConsumer(await receiptAccess(dir, pins)).consume(expected, completedAt, expected.expiresAt), {code: 'receipt-invalid'});
    for (const mode of ['missing', 'malformed', 'wrong-operation', 'bad-signature', 'authenticated'] as const) {
        const next = ticket();
        if (mode !== 'missing') fs.writeFileSync(path.join(dir, '.hotel-receipt-' + next.ticket.id + '.json'), JSON.stringify(mode === 'malformed' ? {} : {
            ...receipt, ticketId: next.ticket.id, owner: mode === 'wrong-operation' ? expected.owner : next.owner, actionId: next.actionId,
            signature: mode === 'bad-signature' ? '0'.repeat(128) : receipt.signature, workerStatus: mode === 'authenticated' ? 'authenticated' : 'failed',
        }), {mode: 0o600});
        await assert.rejects(new ReceiptConsumer(await receiptAccess(dir, pins)).consume(next, completedAt, next.expiresAt), {code: 'receipt-invalid'});
        await assert.rejects(new ReceiptConsumer(await receiptAccess(dir, pins)).consume(next, completedAt, next.expiresAt), {code: 'receipt-invalid'});
    }
});

test('G3 changed pins and replayed bootstrap signatures require deliberate re-pairing', async () => {
    const p = await paired(), foreign = await paired(p.authorization.installationId);
    p.connector.pin!.peer = foreign.w.local.identity;
    async function offers() {
        const bootstrapId = randomHex(), c = await beginPairing(p.connector, 'connector', p.authorization, bootstrapId), w = await beginPairing(p.worker, 'signed-worker', p.authorization, bootstrapId);
        const {pairingSignature} = await import('../../browser-extension/src/hotel/connector/credentials/bootstrap.js');
        return {c, w, cs: await pairingSignature(c, w.offer), ws: await pairingSignature(w, c.offer)};
    }
    const changed = await offers();
    await assert.rejects(finishPairing(p.connector, changed.c, changed.w.offer, changed.cs, changed.ws, p.authorization), {code: 'pin-mismatch'});
    const replay = await offers();
    await assert.rejects(finishPairing(p.connector, replay.c, replay.w.offer, p.cs, p.ws, p.authorization, true), {code: 'pin-mismatch'});
    const fresh = await offers();
    await finishPairing(p.connector, fresh.c, fresh.w.offer, fresh.cs, fresh.ws, p.authorization, true);
    assert.deepEqual((await loadPinned(p.connector, 'connector')).pin.peer, p.w.local.identity);
});

/** A pre-Ruling-6 development record: structurally valid keys and keyId, but a 32-hex installationId. */
async function developmentIdentity(role: 'connector' | 'signed-worker', installationId = randomHex()) {
    const signing = await crypto.subtle.generateKey('Ed25519', true, ['sign', 'verify']) as CryptoKeyPair;
    const sealing = await crypto.subtle.generateKey('X25519', true, ['deriveBits']) as CryptoKeyPair;
    const identity = {role, installationId, signingPublicKey: hex(await crypto.subtle.exportKey('raw', signing.publicKey)), sealingPublicKey: hex(await crypto.subtle.exportKey('raw', sealing.publicKey))};
    return {identity: {...identity, keyId: await digest(identity)}, signingPrivateKey: hex(await crypto.subtle.exportKey('pkcs8', signing.privateKey)), sealingPrivateKey: hex(await crypto.subtle.exportKey('pkcs8', sealing.privateKey))};
}

test('Ruling 6 a stored 0.3 64-hex installation value pairs, pins and seals unchanged; malformed IDs never generate identities', async () => {
    const stored = randomHex(32), p = await paired(stored);
    for (const store of [p.connector, p.worker]) assert.equal((await store.readIdentity() as {identity: {installationId: string}}).identity.installationId, stored);
    assert.equal(p.c.local.identity.installationId, stored); assert.equal(p.w.local.identity.installationId, stored);
    assert.deepEqual((await loadPinned(p.connector, 'connector')).pin.peer, p.w.local.identity);
    const x = await exchange(), envelope = await seal(x.w.local, x.worker.pin!, x.offer, {username: 'u', password: 'p'});
    assert.deepEqual(await unseal(x.c.local, x.connector.pin!, x.offer, x.pair.privateKey, envelope), {username: 'u', password: 'p'});
    for (const bad of [stored.slice(0, 32), stored.toUpperCase(), stored + '0', stored.slice(1), ' ' + stored.slice(1), 7, null]) {
        const empty = identityStore();
        await assert.rejects(beginPairing(empty, 'connector', {mode: 'trusted-deliberate-installation', installationId: bad} as never, randomHex()), {code: 'unauthorized-action'});
        await assert.rejects(generateIdentity('connector', bad as never), {code: 'invalid-input'});
        assert.equal(empty.identity, undefined); assert.equal(empty.pin, undefined);
    }
});

test('Ruling 6 changing the installation value invalidates keyId, both pairing signatures and the pin check', async () => {
    const p = await paired(), other = randomHex(32);
    const moved = {...p.c.local.identity, installationId: other};
    assert.equal(await validIdentity(p.c.local.identity), true); assert.equal(await validIdentity(moved), false);
    // A peer offer from another installation cannot be signed or accepted.
    const foreign = await paired(other), session = await beginPairing(identityStore(), 'connector', p.authorization, foreign.w.offer.bootstrapId);
    await assert.rejects(pairingSignature(session, foreign.w.offer), {code: 'access-denied'});
    const c = await beginPairing(identityStore(), 'connector', p.authorization, randomHex()), w = await beginPairing(identityStore(), 'signed-worker', p.authorization, c.offer.bootstrapId);
    const cs = await pairingSignature(c, w.offer), ws = await pairingSignature(w, c.offer);
    const rewritten = {...w.offer, endpoint: {...w.offer.endpoint, installationId: other}};
    await assert.rejects(finishPairing(identityStore(), c, rewritten, cs, ws, p.authorization), {code: 'access-denied'});
    const pinStore = identityStore(); pinStore.identity = structuredClone(p.connector.identity); pinStore.pin = structuredClone(p.connector.pin);
    pinStore.pin!.peer = {...pinStore.pin!.peer, installationId: other};
    await assert.rejects(loadPinned(pinStore, 'connector'), {code: 'pin-mismatch'});
});

test('Ruling 6 existing 32-hex development identity/pin records fail closed and are never padded, rewritten or regenerated', async t => {
    const authorization = {mode: 'trusted-deliberate-installation' as const, installationId: randomHex(32)};
    for (const role of ['connector', 'signed-worker'] as const) {
        const store = identityStore(), old = await developmentIdentity(role, authorization.installationId.slice(0, 32));
        store.identity = structuredClone(old);
        const before = canonical(store.identity);
        await assert.rejects(beginPairing(store, role, authorization, randomHex()), {code: 'pin-mismatch'});
        // Re-pair intent cannot replace an identity either: beginPairing refuses first.
        await assert.rejects(beginPairing(store, role, {...authorization, installationId: old.identity.installationId} as never, randomHex()), {code: 'unauthorized-action'});
        assert.equal(canonical(store.identity), before); assert.equal(store.pin, undefined);
        // Missing records retain their existing error; both present but incompatible -> pin-mismatch.
        await assert.rejects(loadPinned(store, role), {code: 'pairing-required'});
        const peer = await developmentIdentity(role === 'connector' ? 'signed-worker' : 'connector', old.identity.installationId);
        store.pin = {version: 1, local: old.identity, peer: peer.identity, pairingTranscriptDigest: randomHex(32)};
        const pinBefore = canonical(store.pin);
        await assert.rejects(loadPinned(store, role), {code: 'pin-mismatch'});
        assert.equal(canonical(store.identity), before); assert.equal(canonical(store.pin), pinBefore);
    }
    // Worker file store: write-once identity.json is never replaced or treated as absent.
    const dir = scratch(t), files = fileIdentityStore(dir), old = await developmentIdentity('signed-worker');
    fs.writeFileSync(path.join(dir, 'identity.json'), JSON.stringify(old) + '\n', {mode: 0o600});
    const bytes = fs.readFileSync(path.join(dir, 'identity.json'), 'utf8');
    await assert.rejects(beginPairing(files, 'signed-worker', authorization, randomHex()), {code: 'pin-mismatch'});
    await assert.rejects(loadPinned(files, 'signed-worker'), {code: 'pairing-required'});
    assert.equal(fs.readFileSync(path.join(dir, 'identity.json'), 'utf8'), bytes); assert.deepEqual(fs.readdirSync(dir), ['identity.json']);
});
