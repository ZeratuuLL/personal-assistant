import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {connectorCredentials, requireSealedHotelWorker} from '../src/credentials.js';
import {HotelRecoveryPolicy} from '../src/connector/recovery.js';
import {localFixture} from './fixtures/connector-operation.js';
import {acquireCredentialLane, sharedLock} from '../src/connector/credential-lane.js';
import {paired} from '../../credential-worker/test/fixtures/hotel-channel.js';
import {fileIdentityStore, takeDispatch, writeSubmissionReceipt} from '../../credential-worker/src/hotel-credential-channel/store.js';
import {signReceipt} from '../../browser-extension/src/hotel/connector/credentials/crypto.js';
import {randomHex} from '../../browser-extension/src/hotel/connector/transport/wire.js';
import {authAttemptState} from '../../hotel-state/src/auth-attempt.js';

for (const source of ['hilton', 'ihg', 'marriott'] as const) for (const fault of ['none', 'lost-ack', 'cancelled'] as const)
    test(`G6 ${source} sealed N4 adapter ${fault}: the attempt reservation precedes dispatch, locks release, receipt requires fresh proof`, async t => {
        const f = await localFixture(t, source), op = await f.open(), p = await paired(f.discovery.installationId);
        const pinDirectory = path.join(f.root, 'pins'); fs.mkdirSync(pinDirectory, {mode: 0o700});
        const store = fileIdentityStore(pinDirectory); await store.writeIdentity(p.w.local); await store.writePin(p.worker.pin!);
        let invocation = 0, proofs = 0, work = 0;
        f.hooks.proof = async (operation, salt) => ++proofs === 1 || fault === 'lost-ack' && !f.events.includes('human.wait') ? {status: 'signed-out'} : f.authenticated(operation, salt);
        const credentials = await connectorCredentials({operation: op, directory: f.directory, pinDirectory,
            document: async () => ({kind: 'document', id: randomHex()}), invokeAccessor: async (provider, profile) => {
                f.unlocked(); assert.equal(provider, source); assert.equal(profile, f.profile);
                invocation++;
                const dispatch = takeDispatch(f.directory, source), ticket = dispatch.ticket;
                assert.equal(authAttemptState.readAuthAttempt(f.directory, source, f.profile)?.attemptId, ticket.ticket.id);
                assert.equal(JSON.stringify(dispatch).includes('password'), false);
                if (fault === 'lost-ack') return 'failed';
                if (fault === 'cancelled') throw Error('fixture cancellation after dispatch');
                const receipt = await signReceipt(p.w.local, {version: 1, receiptId: randomHex(), owner: ticket.owner, provider: source, actionId: ticket.actionId,
                    ticketId: ticket.ticket.id, workerKeyId: p.w.local.identity.keyId, connectorKeyId: p.c.local.identity.keyId, completedAt: Date.now(), mechanical: 'submitted', workerStatus: 'failed'});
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
                assert.equal(proofs, source === 'marriott' ? 4 : 3, 'initial, post-wait and final proofs; Marriott also proves at the human boundary');
                assert.ok(f.events.indexOf('human.wait') < f.events.lastIndexOf('proof'));
            }
            assert.equal(invocation, 1);
            assert.ok(authAttemptState.readAuthAttempt(f.directory, source, f.profile), 'no outcome clears the record');
        } finally {await op.close(true);}
    });

test('G6 an old worker without sealed-channel capability is rejected before the unchanged native ABI runs', async t => {
    const f = await localFixture(t, 'hilton'), manifest = path.join(f.root, 'manifest.json');
    for (const value of [{}, {hotelCredentialChannel: 1, accessorProtocol: {minimum: 1, maximum: 1}}, {hotelCredentialChannel: 1, accessorProtocol: {minimum: 3, maximum: 3}}]) {
        fs.writeFileSync(manifest, JSON.stringify(value));
        assert.throws(() => requireSealedHotelWorker(manifest), {code: 'CREDENTIAL_WORKER_UPDATE_REQUIRED'});
    }
    fs.writeFileSync(manifest, JSON.stringify({hotelCredentialChannel: 1, accessorProtocol: {minimum: 4, maximum: 4}}));
    requireSealedHotelWorker(manifest);
});

// 2.8.1: the real sealed adapter delivers under the operation's credential lane. Release
// follows the accessor promise (the credential client's child close), never the operation race.
async function sealedFixture(t: Parameters<typeof localFixture>[0], source: 'hilton' | 'ihg' | 'marriott', options: {durationMs?: number} = {}) {
    const f = await localFixture(t, source), op = await f.open({durationMs: options.durationMs}), p = await paired(f.discovery.installationId);
    const pinDirectory = path.join(f.root, 'pins'); fs.mkdirSync(pinDirectory, {mode: 0o700});
    const store = fileIdentityStore(pinDirectory); await store.writeIdentity(p.w.local); await store.writePin(p.worker.pin!);
    return {f, op, pinDirectory, p};
}
for (const source of ['hilton', 'ihg', 'marriott'] as const) test(`2.8.1 ${source} a lost operation race keeps the credential lane until the accessor promise settles; no human fallback or second attempt`, async t => {
    const {f, op, pinDirectory} = await sealedFixture(t, source, {durationMs: 1500});
    let finish!: (value: 'failed') => void, invokes = 0, aborted: AbortSignal | undefined;
    f.hooks.proof = async () => ({status: 'signed-out'});
    const credentials = await connectorCredentials({operation: op, directory: f.directory, pinDirectory, document: async () => ({kind: 'document', id: randomHex()}),
        invokeAccessor: (_source, _profile, signal) => {invokes++; aborted = signal; return new Promise(resolve => {finish = resolve;});}});
    try {
        await assert.rejects(new HotelRecoveryPolicy(op, f.driver, credentials).run(async () => assert.fail('no work')), {code: 'timeout'});
        assert.equal(aborted?.aborted, true, 'the accessor is told to stop');
        await assert.rejects(acquireCredentialLane(Date.now() + 100), {code: 'timeout'}, 'the lane stays held while the accessor child has not closed');
        finish('failed');
        (await acquireCredentialLane(Date.now() + 1000))();
        assert.equal(invokes, 1); assert.equal(f.events.includes('human.wait'), false);
        assert.ok(authAttemptState.readAuthAttempt(f.directory, source, f.profile), 'the reserved attempt remains spent');
    } finally {await op.close(true);}
});
/** Shortens the bounded shared-lock wait for one test. */
function shortLockWait(t: {after: (fn: () => void) => void}, waitMs: number) {
    const saved = {...sharedLock};
    Object.assign(sharedLock, {waitMs, pollMs: 50});
    t.after(() => {Object.assign(sharedLock, saved);});
}
test('2.8.1 a native profile-busy still held after the bounded wait is a terminal contention failure, not receipt-invalid leading to human fallback', async t => {
    shortLockWait(t, 400);
    const {f, op, pinDirectory} = await sealedFixture(t, 'ihg');
    f.hooks.proof = async () => ({status: 'signed-out'});
    let invokes = 0;
    const credentials = await connectorCredentials({operation: op, directory: f.directory, pinDirectory, document: async () => ({kind: 'document', id: randomHex()}),
        invokeAccessor: async () => {invokes++; return 'profile-busy';}});
    try {
        await assert.rejects(new HotelRecoveryPolicy(op, f.driver, credentials).run(async () => assert.fail('no work')), {code: 'PROFILE_BUSY'});
        assert.ok(invokes > 1, 'the busy accessor is retried within the bounded wait'); assert.equal(f.events.includes('human.wait'), false);
        assert.ok(authAttemptState.readAuthAttempt(f.directory, 'ihg', f.profile));
    } finally {await op.close(true);}
});

// Live round 3 (2026-10-18): Hilton, IHG and Marriott searched in three separate processes. Marriott's
// native delivery held the shared hotels profile lock, and IHG's accessor met it as profile-busy.
// That is cross-source contention: the same dispatch's accessor is re-run until the lock frees, and
// the one saved attempt then proceeds (never PROFILE_BUSY, never a second ticket).
test('live 3: another source\'s delivery holding the shared hotels lock is waited for; the same attempt then proceeds', async t => {
    shortLockWait(t, 5000);
    const {f, op, pinDirectory, p} = await sealedFixture(t, 'ihg');
    let proofs = 0, invokes = 0, ticketId: string | undefined;
    f.hooks.proof = async (operation, salt) => ++proofs === 1 ? {status: 'signed-out'} : f.authenticated(operation, salt);
    const credentials = await connectorCredentials({operation: op, directory: f.directory, pinDirectory, document: async () => ({kind: 'document', id: randomHex()}),
        invokeAccessor: async () => {
            // The other process's accessor holds the shared hotels lock for the first two tries.
            if (++invokes < 3) return 'profile-busy';
            const dispatch = takeDispatch(f.directory, 'ihg'), ticket = dispatch.ticket;
            ticketId = ticket.ticket.id;
            const receipt = await signReceipt(p.w.local, {version: 1, receiptId: randomHex(), owner: ticket.owner, provider: 'ihg', actionId: ticket.actionId,
                ticketId: ticket.ticket.id, workerKeyId: p.w.local.identity.keyId, connectorKeyId: p.c.local.identity.keyId, completedAt: Date.now(), mechanical: 'submitted', workerStatus: 'failed'});
            writeSubmissionReceipt(f.directory, ticket, receipt);
            return 'failed';
        }});
    try {
        assert.equal(await new HotelRecoveryPolicy(op, f.driver, credentials).run(async () => 'verified-work'), 'verified-work');
        assert.equal(invokes, 3);
        assert.equal(authAttemptState.readAuthAttempt(f.directory, 'ihg', f.profile)?.attemptId, ticketId, 'one reserved attempt, delivered once');
        assert.equal(f.events.includes('human.wait'), false);
    } finally {await op.close(true);}
});
