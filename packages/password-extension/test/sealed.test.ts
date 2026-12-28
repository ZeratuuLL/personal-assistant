/** The delivery against the signed worker's own functions, with fixed made-up keys. */
import assert from 'node:assert/strict';
import test from 'node:test';
import {preparedHello, sealPrepared, verifyPreparedAck, type PreparedTicket} from '../../browser-extension/src/hotel/connector/credentials/prepared.js';
import type {EndpointPin} from '../../browser-extension/src/hotel/connector/pairing.js';
import {SealedChannel, type Ack, type Fill, type FillRequest} from '../src/sealed.js';
import {memoryArea, passwordStore} from '../src/store.js';

const installationId = 'aa'.repeat(32), pkcs8 = (kind: string, seed: string) => `302e020100300506032b65${kind}04220420` + seed.repeat(32);
const connector = {role: 'connector' as const, installationId, signingPublicKey: 'd04ab232742bb4ab3a1368bd4615e4e6d0224ab71a016baf8520a332c9778737',
    sealingPublicKey: '052a50773ac8d91773f2dc9662e12f0defe915e415b8a1c8e20a5a3d6ab2b843', keyId: '286ea0292b1c5df6959628327fbf36ac7d1b7dd13e5aa7709a78d2616369fb4c'};
const worker = {role: 'signed-worker' as const, installationId, signingPublicKey: '884b8857f4eaa1613c61504db34d4beaf346517a0e31de3cddd4d9b4201d9d0b',
    sealingPublicKey: '0faa684ed28867b97f4a6a2dee5df8ce974e76b7018e3f22a1c4cf2678570f20', keyId: '1360e20419c0c1617e116acead094d3ebbb08de74ac6c49b2e0b08b2dd865bb2'};
const pairingTranscriptDigest = 'cc'.repeat(32);
const workerLocal = {identity: worker, signingPrivateKey: pkcs8('70', '21'), sealingPrivateKey: pkcs8('6e', '22')};
const workerPin: EndpointPin = {version: 1, local: worker, peer: connector, pairingTranscriptDigest};
const ticket = (id: string, actionId: string, step: PreparedTicket['step'] = 'password'): PreparedTicket => ({version: 1, kind: 'prepared-fill', id: id.repeat(32), source: 'delta', profile: 'main',
    operation: 'search', attempt: 'attempt-1', actionId, step, grant: 'b'.repeat(32), document: 'c'.repeat(32), targets: 'd'.repeat(32), factsDigest: 'ee'.repeat(32), expiresAt: 4102444800000});

async function paired() {
    const area = memoryArea(), store = passwordStore(area);
    await store.writeIdentity({identity: connector, signingPrivateKey: pkcs8('70', '11')});
    await store.writePin({version: 1, local: connector, peer: worker, pairingTranscriptDigest});
    const fills: FillRequest[] = [];
    const fill: Fill = async request => { fills.push(structuredClone(request)); return {filled: true, submitted: 'dispatched', stage: 'done'}; };
    // A new channel over the same storage is what a restarted service worker has.
    return {fills, site: {source: 'delta', fill}, start: () => new SealedChannel(passwordStore(area), () => 1800000000000)};
}

test('a password sealed by the worker is filled once and the worker accepts the signed result', async () => {
    const {fills, site, start} = await paired(), channel = start();
    const hello = await preparedHello(workerLocal, workerPin, ticket('1', 'action-1'));
    const envelope = await sealPrepared(workerLocal, workerPin, hello, await channel.handle(hello, site), {password: 'made-up'});
    const ack = await channel.handle(envelope, site) as Ack;
    assert.deepEqual(fills, [{grant: 'b'.repeat(32), document: 'c'.repeat(32), targets: 'd'.repeat(32), factsDigest: 'ee'.repeat(32), actionId: 'action-1', expiresAt: 4102444800000, secret: {password: 'made-up'}}]);
    assert.deepEqual(await verifyPreparedAck(workerPin, hello.ticket, ack), {filled: true, submitted: 'dispatched', stage: 'done'});
    // The installed worker is updated separately, so the signed bytes must not move with the source.
    assert.equal(ack.signature, '310715b2c964e6bd2c6a88d7f785e447b86372e65e8fabab648fc562a1600461c1e0f1e2ac36d7ca9a614d5a72d65b44240d94209bf1670fde20c5ee7c632300');

    await assert.rejects(channel.handle(envelope, site), {code: 'effect-unknown'});
    for (const again of [ticket('1', 'action-2'), ticket('2', 'action-1')])
        await assert.rejects(channel.handle(await preparedHello(workerLocal, workerPin, again), site), {code: 'effect-unknown'});
    assert.equal(fills.length, 1);
});

test('a service worker stopped after its key offer fills nothing for that ticket any more', async () => {
    const {fills, site, start} = await paired();
    const hello = await preparedHello(workerLocal, workerPin, ticket('1', 'action-1', 'credentials'));
    const envelope = await sealPrepared(workerLocal, workerPin, hello, await start().handle(hello, site), {username: 'someone', password: 'made-up'});
    const restarted = start();
    await assert.rejects(restarted.handle(envelope, site), {code: 'effect-unknown'});
    await assert.rejects(restarted.handle(hello, site), {code: 'effect-unknown'});
    assert.equal(fills.length, 0);
});

test('only the pinned worker is answered, and only on the site its ticket names', async () => {
    const {site, start} = await paired(), channel = start();
    const hello = await preparedHello(workerLocal, workerPin, ticket('1', 'action-1'));
    await assert.rejects(channel.handle(hello, {...site, source: 'united'}), {code: 'ownership-mismatch'});
    const other = await preparedHello({...workerLocal, signingPrivateKey: pkcs8('70', '31')}, workerPin, ticket('1', 'action-1'));
    await assert.rejects(channel.handle(other, site), {code: 'pin-mismatch'});
    // Neither refusal used the ticket up.
    assert.equal((await channel.handle(hello, site)).type, 'prepared-key');
});
