import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {connectorCredentials, requireSealedHotelWorker} from '../src/credentials.js';
import {HotelRecoveryPolicy} from '../src/connector/recovery.js';
import {localFixture} from './fixtures/connector-operation.js';
import {endpointFree, freePort} from './fixtures/credential-admission.js';
import {paired} from '../../credential-worker/test/fixtures/hotel-channel.js';
import {fileIdentityStore, takeDispatch, writeSubmissionReceipt} from '../../credential-worker/src/hotel-credential-channel/store.js';
import {signReceipt} from '../../browser-extension/src/hotel/connector/credentials/crypto.js';
import {randomHex} from '../../browser-extension/src/hotel/connector/transport/wire.js';
import {authAttemptState} from '../../hotel-state/src/auth-attempt.js';

for (const source of ['hilton', 'ihg', 'marriott'] as const) for (const fault of ['none', 'lost-ack', 'malformed', 'authenticated-status', 'cancelled'] as const)
    test(`G6 ${source} sealed N4 adapter ${fault}: the attempt reservation precedes dispatch, locks release, receipt requires fresh proof`, async t => {
        const f = await localFixture(t, source), op = await f.open(), p = await paired(f.discovery.installationId);
        const pinDirectory = path.join(f.root, 'pins'); fs.mkdirSync(pinDirectory, {mode: 0o700});
        const store = fileIdentityStore(pinDirectory); await store.writeIdentity(p.w.local); await store.writePin(p.worker.pin!);
        let invocation = 0, proofs = 0, work = 0;
        f.hooks.proof = async (operation, salt) => ++proofs === 1 ? {status: 'signed-out'} : f.authenticated(operation, salt);
        const credentials = await connectorCredentials({operation: op, directory: f.directory, pinDirectory,
            document: async () => ({kind: 'document', id: randomHex()}), invokeAccessor: async (provider, profile) => {
                f.unlocked(); assert.equal(provider, source); assert.equal(profile, f.profile);
                invocation++;
                const dispatch = takeDispatch(f.directory, source), ticket = dispatch.ticket;
                assert.equal(authAttemptState.readAuthAttempt(f.directory, source, f.profile)?.attemptId, ticket.ticket.id);
                assert.equal(JSON.stringify(dispatch).includes('password'), false);
                if (fault === 'authenticated-status') return 'authenticated';
                if (fault === 'lost-ack') return 'failed';
                if (fault === 'cancelled') throw Error('fixture cancellation after dispatch');
                const receipt = await signReceipt(p.w.local, {version: 1, receiptId: randomHex(), owner: ticket.owner, provider: source, actionId: ticket.actionId,
                    ticketId: ticket.ticket.id, workerKeyId: p.w.local.identity.keyId, connectorKeyId: p.c.local.identity.keyId, completedAt: Date.now(), mechanical: 'submitted', workerStatus: 'failed'});
                if (fault === 'malformed') receipt.signature = '0'.repeat(128);
                writeSubmissionReceipt(f.directory, ticket, receipt);
                assert.equal(proofs, 1);
                return 'failed';
            }});
        try {
            const run = new HotelRecoveryPolicy(op, f.driver, credentials).run(async () => {work++; return 'verified-work';});
            const waits = () => f.events.filter(event => event === 'human.wait').length;
            if (fault === 'cancelled') {await assert.rejects(run); assert.equal(work, 0); assert.equal(proofs, 1); assert.equal(waits(), 0, 'an uncertain dispatch is terminal');}
            else if (fault === 'none') {assert.equal(await run, 'verified-work'); assert.equal(proofs, 3); assert.equal(work, 1); assert.equal(waits(), 0, 'an accepted receipt needs only the fresh proof');}
            else {
                // A rejected receipt never authenticates: the human layer runs once, then its fresh proof decides.
                assert.equal(await run, 'verified-work'); assert.equal(work, 1); assert.equal(waits(), 1);
                assert.equal(proofs, 3, 'initial, post-wait and final proofs; no automatic proof after the rejected receipt');
                assert.ok(f.events.indexOf('human.wait') < f.events.lastIndexOf('proof'));
            }
            assert.equal(invocation, 1);
            assert.ok(authAttemptState.readAuthAttempt(f.directory, source, f.profile), 'no outcome clears the record');
            assert.equal(f.events.includes('consent.request'), false);
        } finally {await op.close(true);}
    });

test('G6 an old worker without sealed-channel capability is rejected before the unchanged native ABI runs', async t => {
    const f = await localFixture(t, 'hilton'), manifest = path.join(f.root, 'manifest.json');
    for (const value of [{}, {hotelCredentialChannel: 1, accessorProtocol: {minimum: 1, maximum: 1}}]) {
        fs.writeFileSync(manifest, JSON.stringify(value));
        assert.throws(() => requireSealedHotelWorker(manifest), {code: 'CREDENTIAL_WORKER_UPDATE_REQUIRED'});
    }
    fs.writeFileSync(manifest, JSON.stringify({hotelCredentialChannel: 1, accessorProtocol: {minimum: 3, maximum: 3}}));
    requireSealedHotelWorker(manifest);
});

test('an unbound Marriott profile signs in with one reserved attempt and writes no binding', async t => {
    const f = await localFixture(t, 'marriott', {bound: false}), op = await f.open(), p = await paired(f.discovery.installationId);
    const pinDirectory = path.join(f.root, 'pins'); fs.mkdirSync(pinDirectory, {mode: 0o700});
    const store = fileIdentityStore(pinDirectory); await store.writeIdentity(p.w.local); await store.writePin(p.worker.pin!);
    let reads = 0, writes = 0;
    f.hooks.proof = async (operation, salt) => ++reads === 1 ? {status: 'signed-out'} : f.authenticated(operation, salt);
    const recovery = await connectorCredentials({operation: op, directory: f.directory, pinDirectory, document: async () => ({kind: 'document', id: randomHex()}),
        invokeAccessor: async () => {
            const {ticket} = takeDispatch(f.directory, 'marriott'); writes++;
            writeSubmissionReceipt(f.directory, ticket, await signReceipt(p.w.local, {version: 1, receiptId: randomHex(), owner: ticket.owner,
                provider: 'marriott', actionId: ticket.actionId, ticketId: ticket.ticket.id, workerKeyId: p.w.local.identity.keyId,
                connectorKeyId: p.c.local.identity.keyId, completedAt: Date.now(), mechanical: 'submitted', workerStatus: 'failed'}));
            return 'failed';
        }});
    try {
        await new HotelRecoveryPolicy(op, f.driver, recovery).run(async () => {});
        assert.equal(writes, 1); assert.equal(reads, 3);
        assert.equal(fs.existsSync(path.join(f.directory, '.marriott-account-binding.json')), false);
    } finally {await op.close(true);}
});

// 2.8.1: the real sealed adapter delivers under the operation's credential admission. Release
// follows the accessor promise (the credential client's child close), never the operation race.
async function sealedFixture(t: Parameters<typeof localFixture>[0], source: 'hilton' | 'ihg' | 'marriott', options: {durationMs?: number} = {}) {
    const port = await freePort(), f = await localFixture(t, source, {port}), op = await f.open({durationMs: options.durationMs}), p = await paired(f.discovery.installationId);
    const pinDirectory = path.join(f.root, 'pins'); fs.mkdirSync(pinDirectory, {mode: 0o700});
    const store = fileIdentityStore(pinDirectory); await store.writeIdentity(p.w.local); await store.writePin(p.worker.pin!);
    return {f, op, port, pinDirectory};
}
for (const source of ['hilton', 'ihg', 'marriott'] as const) test(`2.8.1 ${source} a lost operation race keeps the permit until the accessor promise settles; no human fallback or second attempt`, async t => {
    const {f, op, port, pinDirectory} = await sealedFixture(t, source, {durationMs: 1500});
    let finish!: (value: 'failed') => void, invokes = 0, aborted: AbortSignal | undefined;
    f.hooks.proof = async () => ({status: 'signed-out'});
    const credentials = await connectorCredentials({operation: op, directory: f.directory, pinDirectory, document: async () => ({kind: 'document', id: randomHex()}),
        invokeAccessor: (_source, _profile, signal) => {invokes++; aborted = signal; return new Promise(resolve => {finish = resolve;});}});
    try {
        await assert.rejects(new HotelRecoveryPolicy(op, f.driver, credentials).run(async () => assert.fail('no work')), {code: 'timeout'});
        assert.equal(aborted?.aborted, true, 'the accessor is told to stop');
        assert.equal(await endpointFree(port), false, 'the permit stays held while the accessor child has not closed');
        finish('failed');
        for (let i = 0; i < 100 && !await endpointFree(port); i++) await new Promise(resolve => setTimeout(resolve, 10));
        assert.equal(await endpointFree(port), true, 'released once the accessor promise settled');
        assert.equal(invokes, 1); assert.equal(f.events.includes('human.wait'), false);
        assert.ok(authAttemptState.readAuthAttempt(f.directory, source, f.profile), 'the reserved attempt remains spent');
    } finally {await op.close(true);}
});
for (const source of ['hilton', 'ihg'] as const) test(`2.8.1 ${source} no state transaction runs under the owning permit while the accessor holds its native locks`, async t => {
    const {f, op, pinDirectory} = await sealedFixture(t, source);
    f.hooks.proof = async () => ({status: 'signed-out'});
    let refusal: unknown;
    const credentials = await connectorCredentials({operation: op, directory: f.directory, pinDirectory, document: async () => ({kind: 'document', id: randomHex()}),
        invokeAccessor: async () => {refusal = await op.revalidate().then(() => 'ran', error => error); return 'failed';}});
    try {
        await new HotelRecoveryPolicy(op, f.driver, credentials).run(async () => undefined).catch(() => undefined);
        assert.equal((refusal as {code?: string})?.code, 'effect-unknown');
    } finally {await op.close(true);}
});
test('2.8.1 a native profile-busy is a terminal contention failure, not receipt-invalid leading to human fallback', async t => {
    const {f, op, pinDirectory} = await sealedFixture(t, 'ihg');
    f.hooks.proof = async () => ({status: 'signed-out'});
    let invokes = 0;
    const credentials = await connectorCredentials({operation: op, directory: f.directory, pinDirectory, document: async () => ({kind: 'document', id: randomHex()}),
        invokeAccessor: async () => {invokes++; return 'profile-busy';}});
    try {
        await assert.rejects(new HotelRecoveryPolicy(op, f.driver, credentials).run(async () => assert.fail('no work')), {code: 'PROFILE_BUSY'});
        assert.equal(invokes, 1); assert.equal(f.events.includes('human.wait'), false);
        assert.ok(authAttemptState.readAuthAttempt(f.directory, 'ihg', f.profile));
    } finally {await op.close(true);}
});
test('2.8.1 an IHG transaction of the owning operation is refused before its target-lock attempt while the native accessor really holds that lock', async t => {
    const port = await freePort(), f = await localFixture(t, 'ihg', {port, realLocks: true}), op = await f.open(), p = await paired(f.discovery.installationId);
    const pinDirectory = path.join(f.root, 'pins'); fs.mkdirSync(pinDirectory, {mode: 0o700});
    const store = fileIdentityStore(pinDirectory); await store.writeIdentity(p.w.local); await store.writePin(p.worker.pin!);
    f.hooks.proof = async () => ({status: 'signed-out'});
    let refusal: unknown;
    // The stand-in native accessor holds the real IHG target lock for its lifetime.
    const credentials = await connectorCredentials({operation: op, directory: f.directory, pinDirectory, document: async () => ({kind: 'document', id: randomHex()}),
        invokeAccessor: () => f.sessions.locked('ihg', 'personal', async () => {refusal = await op.revalidate().then(() => 'ran', error => error); return 'failed' as const;})});
    try {
        await new HotelRecoveryPolicy(op, f.driver, credentials).run(async () => undefined).catch(() => undefined);
        assert.equal((refusal as {code?: string})?.code, 'effect-unknown', 'never PROFILE_BUSY from racing the native lock');
    } finally {await op.close(true);}
});
