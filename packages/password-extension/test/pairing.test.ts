/** The first pairing against the functions the signed worker's pairing mode runs. */
import assert from 'node:assert/strict';
import test from 'node:test';
import {beginPairing, finishPairing, pairingSignature} from '../../browser-extension/src/hotel/connector/credentials/bootstrap.js';
import type {IdentityStore} from '../../browser-extension/src/hotel/connector/credentials/crypto.js';
import {pairedWith, Pairing, pairingCodeDigest, type PairingAuthority, type PairingReply} from '../src/pairing.js';
import {memoryArea, passwordStore, type PasswordStore} from '../src/store.js';

const extensionId = 'a'.repeat(32), build = 'bb'.repeat(32), code = 'cd'.repeat(32), bootstrapId = 'e'.repeat(32), now = 1800000000000;
const granted = async (value = code): Promise<PairingAuthority> => ({version: 1, codeDigest: await pairingCodeDigest(value), extensionId, build, expiresAt: now + 1000});
const pairing = (store: PasswordStore, authority: PairingAuthority, time = Date.now, running = {extensionId, build}) => new Pairing({store, ...running, authority: async () => authority, now: time});
const workerStore = (): IdentityStore => {
    let identity: unknown, pin: unknown;
    return {readIdentity: async () => identity, readPin: async () => pin, writeIdentity: async v => { identity = v; }, writePin: async v => { pin = v; }};
};
const reply = <K extends PairingReply['kind']>(value: PairingReply, kind: K) => { assert.equal(value.kind, kind); return value as Extract<PairingReply, {kind: K}>; };

test('the installer code pairs once, with the worker, and the pin is never replaced', async () => {
    const store = passwordStore(memoryArea()), theirs = workerStore(), live = async (value: string) => ({...await granted(value), expiresAt: Date.now() + 60000});
    // A run that breaks off has used its code, and the next run's code completes the pairing.
    reply(await pairing(store, await live(code)).handle({kind: 'pairing-begin', bootstrapId, code}), 'pairing-offer');
    await assert.rejects(pairing(store, await live(code)).handle({kind: 'pairing-begin', bootstrapId, code}), {code: 'unauthorized-action'});

    const next = 'ce'.repeat(32), ours = pairing(store, await live(next));
    const {offer} = reply(await ours.handle({kind: 'pairing-begin', bootstrapId, code: next}), 'pairing-offer');
    const authorization = {mode: 'trusted-deliberate-installation' as const, installationId: offer.endpoint.installationId};
    const session = await beginPairing(theirs, 'signed-worker', authorization, bootstrapId);
    const {signature} = reply(await ours.handle({kind: 'pairing-peer', offer: session.offer}), 'pairing-signature');
    const workerSignature = await pairingSignature(session, offer);
    const accepted = await finishPairing(theirs, session, offer, signature, workerSignature, authorization);
    assert.equal(await pairedWith(store), undefined);
    const {acceptance} = reply(await ours.handle({kind: 'pairing-finish', workerSignature}), 'pairing-complete');
    assert.deepEqual(acceptance, accepted);
    const pin = await pairedWith(store);
    assert.deepEqual(await theirs.readPin(), {version: 1, local: pin!.peer, peer: pin!.local, pairingTranscriptDigest: pin!.pairingTranscriptDigest});

    await assert.rejects(pairing(store, await live(code)).handle({kind: 'pairing-begin', bootstrapId, code}), {code: 'already-paired'});
});

test('without the right code, in time and for this build, nothing is offered or stored', async () => {
    const store = passwordStore(memoryArea()), authority = await granted(), request = {kind: 'pairing-begin', bootstrapId, code};
    await assert.rejects(pairing(store, authority, () => now).handle({...request, code: 'ff'.repeat(32)}), {code: 'unauthorized-action'});
    await assert.rejects(pairing(store, authority, () => now, {extensionId, build: 'bc'.repeat(32)}).handle(request), {code: 'unauthorized-action'});
    await assert.rejects(pairing(store, authority, () => now, {extensionId: 'b'.repeat(32), build}).handle(request), {code: 'unauthorized-action'});
    await assert.rejects(pairing(store, authority, () => now + 1000).handle(request), {code: 'timeout'});
    assert.equal(await store.readIdentity(), undefined);
    assert.equal(reply(await pairing(store, authority, () => now).handle(request), 'pairing-offer').offer.expiresAt, now + 1000);
});
