/** The first pairing against the functions the signed worker's pairing mode runs. */
import assert from 'node:assert/strict';
import test from 'node:test';
import {beginPairing, finishPairing, pairingSignature} from '../../browser-extension/src/hotel/connector/credentials/bootstrap.js';
import type {IdentityStore} from '../../browser-extension/src/hotel/connector/credentials/crypto.js';
import {pairedWith, Pairing, pairingCodeDigest, pairingProof, type PairingAuthority, type PairingReply} from '../src/pairing.js';
import {memoryArea, passwordStore, type PasswordStore} from '../src/store.js';

const extensionId = 'a'.repeat(32), build = 'bb'.repeat(32), code = 'cd'.repeat(32), bootstrapId = 'e'.repeat(32), proofKey = 'dc'.repeat(32), now = 1800000000000;
const granted = async (value = code): Promise<PairingAuthority> => ({version: 1, codeDigest: await pairingCodeDigest(value), proofKey, extensionId, build, expiresAt: now + 1000});
const pairing = (store: PasswordStore, authority: PairingAuthority, time = Date.now, running = {extensionId, build}) => new Pairing({store, ...running, authority: async () => authority, now: time});
const workerStore = (): IdentityStore => {
    let identity: unknown, pin: unknown;
    return {readIdentity: async () => identity, readPin: async () => pin, writeIdentity: async v => { identity = v; }, writePin: async v => { pin = v; }};
};
const reply = <K extends PairingReply['kind']>(value: PairingReply, kind: K) => { assert.equal(value.kind, kind); return value as Extract<PairingReply, {kind: K}>; };

test('the installer code pairs once, with the worker, and the pin is never replaced', async () => {
    const store = passwordStore(memoryArea()), theirs = workerStore(), live = async (value: string) => ({...await granted(value), expiresAt: Date.now() + 60000});
    const run = async (value: string) => {
        const ours = pairing(store, await live(value)), {offer, proof} = reply(await ours.handle({kind: 'pairing-begin', bootstrapId}), 'pairing-offer');
        assert.equal(proof, await pairingProof(proofKey, 'offer', offer));
        const authorization = {mode: 'trusted-deliberate-installation' as const, installationId: offer.endpoint.installationId};
        const session = await beginPairing(theirs, 'signed-worker', authorization, bootstrapId);
        return {ours, offer, authorization, session, peer: {kind: 'pairing-peer', offer: session.offer, code: value, proof: await pairingProof(proofKey, 'peer', [offer, session.offer])}};
    };
    // A run that breaks off has used its code, and the next run's code completes the pairing.
    const broken = await run(code), repeated = await run(code);
    reply(await broken.ours.handle(broken.peer), 'pairing-signature');
    await assert.rejects(repeated.ours.handle(repeated.peer), {code: 'unauthorized-action'});

    const {ours, offer, authorization, session, peer} = await run('ce'.repeat(32));
    const {signature} = reply(await ours.handle(peer), 'pairing-signature');
    const workerSignature = await pairingSignature(session, offer);
    const accepted = await finishPairing(theirs, session, offer, signature, workerSignature, authorization);
    assert.equal(await pairedWith(store), undefined);
    const {acceptance} = reply(await ours.handle({kind: 'pairing-finish', workerSignature}), 'pairing-complete');
    assert.deepEqual(acceptance, accepted);
    const pin = await pairedWith(store);
    assert.deepEqual(await theirs.readPin(), {version: 1, local: pin!.peer, peer: pin!.local, pairingTranscriptDigest: pin!.pairingTranscriptDigest});

    await assert.rejects(pairing(store, await live(code)).handle({kind: 'pairing-begin', bootstrapId}), {code: 'already-paired'});
});

test('late or for another build nothing is offered or stored, and a worker offer without proof or code is refused', async () => {
    const store = passwordStore(memoryArea()), authority = await granted(), request = {kind: 'pairing-begin', bootstrapId};
    await assert.rejects(pairing(store, authority, () => now, {extensionId, build: 'bc'.repeat(32)}).handle(request), {code: 'unauthorized-action'});
    await assert.rejects(pairing(store, authority, () => now, {extensionId: 'b'.repeat(32), build}).handle(request), {code: 'unauthorized-action'});
    await assert.rejects(pairing(store, authority, () => now + 1000).handle(request), {code: 'timeout'});
    assert.equal(await store.readIdentity(), undefined);
    assert.equal(reply(await pairing(store, authority, () => now).handle(request), 'pairing-offer').offer.expiresAt, now + 1000);

    const session = await beginPairing(workerStore(), 'signed-worker', {mode: 'trusted-deliberate-installation', installationId: 'f'.repeat(64)}, bootstrapId);
    for (const wrong of [{proofKey: 'ff'.repeat(32), code}, {proofKey, code: 'ff'.repeat(32)}]) {
        const ours = pairing(store, authority, () => now), {offer} = reply(await ours.handle(request), 'pairing-offer');
        const proof = await pairingProof(wrong.proofKey, 'peer', [offer, session.offer]);
        await assert.rejects(ours.handle({kind: 'pairing-peer', offer: session.offer, code: wrong.code, proof}), {code: 'unauthorized-action'});
    }
});
