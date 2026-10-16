import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type {CredentialTicket, SubmissionReceipt} from '../../browser-extension/src/hotel/connector/pairing.js';
import {randomHex} from '../../browser-extension/src/hotel/connector/transport/wire.js';
import {authAttemptName, authAttemptState, automaticAttemptIntervalMs} from '../../hotel-state/src/auth-attempt.js';
import {ConnectorError} from '../src/connector/client.js';
import {HotelRecoveryPolicy, InitialSignedOut, type CredentialRecovery} from '../src/connector/recovery.js';
import {ReceiptConsumer, type ReceiptAccess} from '../src/connector/receipts.js';
import {HotelError} from '../src/errors.js';
import {localFixture, legacyInstallationId} from './fixtures/connector-operation.js';

// The profile-session policy (auth/merged.md §1, §3–§5, §8 cases 1–4 and 6): any signed-in
// session works; positive signed-out evidence allows one durably reserved saved attempt per
// six-hour interval; only explicit login bypasses the interval and falls back to the human
// sign-in. Provider document mechanics belong to the drivers.

const sources = ['hilton', 'ihg', 'marriott'] as const;
const forbidden: CredentialRecovery = {invoke: async () => assert.fail('no saved credential may be sent'), receipts: new ReceiptConsumer({take: async () => assert.fail('no receipt requested'), verify: async () => false, workerKeyId: 'worker', connectorKeyId: 'connector'})};
type Fixture = Awaited<ReturnType<typeof localFixture>>;
const record = (f: Fixture) => authAttemptState.readAuthAttempt(f.directory, f.source, f.profile);

/** Every private state byte under the profile directory (routes, legacy bindings/markers, attempt record). */
function stateBytes(directory: string): Record<string, string> {
    const out: Record<string, string> = {};
    const walk = (dir: string) => { for (const entry of fs.readdirSync(dir, {withFileTypes: true})) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full); else if (entry.isFile()) out[path.relative(directory, full)] = fs.readFileSync(full, 'utf8');
    } };
    walk(directory); return out;
}

/** A sealed-channel double: one dispatch, then a signed receipt with the given mechanics. */
function credentialFixture(f: Fixture, options: {modify?: (receipt: SubmissionReceipt) => unknown; outcome?: Awaited<ReturnType<CredentialRecovery['invoke']>>; prepare?: () => Promise<void>} = {}) {
    let receipt: unknown, ticket: CredentialTicket | undefined, taken = false, invokes = 0, prepared = 0;
    const reserved: (string | undefined)[] = [];
    const access: ReceiptAccess = {workerKeyId: 'worker', connectorKeyId: 'connector', verify: async () => true,
        async take() {if (taken) return undefined; taken = true; return receipt;}};
    const credentials: CredentialRecovery = {receipts: new ReceiptConsumer(access),
        async prepare() { prepared++; assert.equal(invokes, 0); reserved.push(record(f)?.attemptId); await options.prepare?.(); },
        async invoke(value) {
            invokes++; ticket = structuredClone(value); f.unlocked();
            // The record is durable before any dispatch and names exactly this ticket.
            assert.equal(record(f)?.attemptId, ticket.ticket.id);
            receipt = (options.modify ?? (r => r))({version: 1, receiptId: '8'.repeat(32), owner: ticket.owner, provider: ticket.provider, actionId: ticket.actionId, ticketId: ticket.ticket.id,
                workerKeyId: 'worker', connectorKeyId: 'connector', completedAt: Date.now(), mechanical: 'submitted', workerStatus: 'failed', signature: 'fixture-signature'});
            return options.outcome ?? 'dispatched';
        }};
    return {credentials, access, invokes: () => invokes, prepared: () => prepared, reservedAtPrepare: reserved, ticket: () => ticket!};
}
const humanWaits = (f: Fixture) => f.events.filter(event => event === 'human.wait').length;

// Case 1: any authenticated session works, whatever binding files exist.
for (const source of sources) for (const binding of ['absent', 'legacy', 'mismatching'] as const)
    test(`${source} ${binding} binding: authenticated sessions run work once with no credential, consent or state write`, async t => {
        const f = await localFixture(t, source, {bound: binding !== 'absent'});
        if (binding === 'mismatching') for (const file of fs.readdirSync(f.directory).filter(name => name.includes('account')).map(name => path.join(f.directory, name)))
            fs.writeFileSync(file, '{"version":1,"identityDigest":"' + '9'.repeat(64) + '"}');
        const before = stateBytes(f.directory), op = await f.open(); let work = 0;
        try {
            assert.equal(await new HotelRecoveryPolicy(op, f.driver, forbidden).run(async () => {work++; return 'original';}), 'original');
            assert.equal(work, 1); assert.equal(humanWaits(f), 0); assert.equal(f.events.includes('consent.request'), false);
            assert.deepEqual(f.events.filter(event => ['proof', 'settle'].includes(event)), ['proof', 'settle', 'proof', 'settle']);
            assert.deepEqual(stateBytes(f.directory), before, 'no binding, marker or attempt write');
        } finally {await op.close();}
    });

for (const source of sources) test(`${source} initial and final proofs may describe different sessions; only a signed-in final proof is required`, async t => {
    const f = await localFixture(t, source), op = await f.open(); let reads = 0, work = 0;
    // Each proof is a fresh observation: nothing about the member is compared across them.
    f.hooks.proof = async (operation, salt) => {reads++; return {...f.authenticated(operation, salt), capturedAt: Date.now()};};
    try { await new HotelRecoveryPolicy(op, f.driver, forbidden).run(async () => {work++;}); assert.equal(reads, 2); assert.equal(work, 1); }
    finally {await op.close();}
});

for (const source of sources) for (const final of ['signed-out', 'unavailable', 'context-changed'] as const)
    test(`${source} a ${final} final proof fails without recovery or a repeated search`, async t => {
        const f = await localFixture(t, source), op = await f.open(); let work = 0;
        f.hooks.proof = async (operation, salt) => work ? {status: final} : f.authenticated(operation, salt);
        try {
            await assert.rejects(new HotelRecoveryPolicy(op, f.driver, forbidden).run(async () => {work++;}), {code: final === 'signed-out' ? 'SIGNED_OUT' : 'SESSION_UNKNOWN'});
            assert.equal(work, 1); assert.equal(humanWaits(f), 0); assert.equal(record(f), undefined);
        } finally {await op.close(true);}
    });

for (const source of sources) for (const fault of ['historical', 'wrong-operation'] as const)
    test(`${source} an authenticated proof that is ${fault} is rejected`, async t => {
        const f = await localFixture(t, source), op = await f.open();
        f.hooks.proof = async (operation, salt) => {
            const value = f.authenticated(operation, salt);
            return fault === 'historical' ? {...value, capturedAt: 1} : {...value, owner: {...op.reference.owner, operationId: '9'.repeat(32)}} as never;
        };
        try { await assert.rejects(new HotelRecoveryPolicy(op, f.driver, forbidden).run(async () => assert.fail()), {code: 'UNEXPECTED_RESPONSE'}); }
        finally {await op.close(true);}
    });

// Unknown is never credential eligibility, and ordinary commands never wait for a human.
for (const source of sources) for (const first of ['unavailable', 'context-changed'] as const)
    test(`${source} an ordinary ${first} first proof stops with no password, human wait or record`, async t => {
        const f = await localFixture(t, source), op = await f.open();
        f.hooks.proof = async () => ({status: first});
        try {
            await assert.rejects(new HotelRecoveryPolicy(op, f.driver, forbidden).run(async () => assert.fail()), {code: 'SESSION_UNKNOWN'});
            assert.equal(humanWaits(f), 0); assert.equal(record(f), undefined);
        } finally {await op.close(true);}
    });

test('a shared search escalates only validated signed-out evidence, before any credential or human step', async t => {
    for (const first of ['signed-out', 'unavailable'] as const) {
        const f = await localFixture(t, 'hilton'), op = await f.open({purpose: 'search'});
        f.hooks.proof = async () => ({status: first});
        try {
            const error = await new HotelRecoveryPolicy(op, f.driver, forbidden).run(async () => assert.fail()).then(() => assert.fail(), (e: unknown) => e);
            if (first === 'signed-out') assert.ok(error instanceof InitialSignedOut); else assert.equal((error as HotelError).code, 'SESSION_UNKNOWN');
            assert.equal(f.events.includes('human-tab'), false); assert.equal(record(f), undefined);
            await assert.rejects(op.reserveAttempt({ticket: {kind: 'credential-ticket', id: randomHex()}} as CredentialTicket, false), {code: 'unauthorized-action'});
        } finally {await op.close(true);}
    }
});

// Case 2: the first eligible negative uses exactly one durably reserved attempt.
for (const source of sources) test(`${source} positive signed-out evidence makes one reserved saved attempt, then a fresh proof decides`, async t => {
    const f = await localFixture(t, source), op = await f.open(); let reads = 0, work = 0;
    f.hooks.proof = async (operation, salt) => ++reads === 1 ? {status: 'signed-out'} : f.authenticated(operation, salt);
    const c = credentialFixture(f);
    try {
        await new HotelRecoveryPolicy(op, f.driver, c.credentials).run(async () => {work++;});
        assert.equal(c.invokes(), 1); assert.equal(work, 1); assert.equal(reads, 3); assert.equal(humanWaits(f), 0);
        assert.deepEqual(c.reservedAtPrepare, [undefined], 'readiness runs before the reservation');
        assert.equal(record(f)?.attemptId, c.ticket().ticket.id, 'a successful sign-in never clears the record');
        await assert.rejects(new ReceiptConsumer(c.access).consume(c.ticket(), 1, op.deadline), {code: 'receipt-invalid'});
    } finally {await op.close();}
});

test('the reserved record survives a restart: a new process sees the closed interval and sends nothing', async t => {
    const f = await localFixture(t, 'ihg'); let op = await f.open(), reads = 0;
    f.hooks.proof = async (operation, salt) => ++reads === 1 ? {status: 'signed-out'} : f.authenticated(operation, salt);
    const c = credentialFixture(f);
    try { await new HotelRecoveryPolicy(op, f.driver, c.credentials).run(async () => {}); } finally {await op.close();}
    const reserved = record(f);
    op = await f.open(); f.hooks.proof = async () => ({status: 'signed-out'});
    try { await assert.rejects(new HotelRecoveryPolicy(op, f.driver, c.credentials).run(async () => assert.fail()), {code: 'CREDENTIAL_RECOVERY_SUPPRESSED'}); }
    finally {await op.close(true);}
    assert.equal(c.invokes(), 1); assert.deepEqual(record(f), reserved);
});

test('concurrent commands: the loser of the reservation cannot send credentials', async t => {
    const f = await localFixture(t, 'marriott'), first = await f.open(), second = await f.open();
    f.hooks.proof = async () => ({status: 'signed-out'});
    const a = credentialFixture(f), b = credentialFixture(f);
    try {
        await assert.rejects(new HotelRecoveryPolicy(first, f.driver, a.credentials).run(async () => assert.fail()), {code: 'LOGIN_UNCONFIRMED'});
        await assert.rejects(new HotelRecoveryPolicy(second, f.driver, b.credentials).run(async () => assert.fail()), {code: 'PROFILE_MISMATCH'});
        assert.equal(a.invokes() + b.invokes(), 1); assert.equal(record(f)?.attemptId, a.ticket().ticket.id);
    } finally {await first.close(true); await second.close(true);}
});

// Case 3: time is the automatic retry gate.
for (const [name, offset, open] of [['just before expiry', -1, false], ['exactly at expiry', 0, true], ['after expiry', 1, true], ['in the future', automaticAttemptIntervalMs + 60000, false]] as const)
    test(`an attempt ${name} ${open ? 'permits' : 'blocks'} the automatic attempt`, async t => {
        const f = await localFixture(t, 'hilton'), now = Date.now();
        t.mock.timers.enable({apis: ['Date'], now});
        // attemptedAt + interval relative to now: before (-1), at (0), after (+1), future.
        const attemptedAt = name === 'in the future' ? now + 60000 : now - automaticAttemptIntervalMs - offset;
        authAttemptState.reserveAuthAttempt(f.directory, 'hilton', f.profile, undefined, randomHex(), {explicitLogin: true, now: attemptedAt});
        const before = record(f), op = await f.open(); let reads = 0;
        f.hooks.proof = async (operation, salt) => ++reads === 1 ? {status: 'signed-out'} : f.authenticated(operation, salt);
        const c = credentialFixture(f);
        try {
            const run = new HotelRecoveryPolicy(op, f.driver, c.credentials).run(async () => {});
            if (open) { await run; assert.equal(c.invokes(), 1); assert.notDeepEqual(record(f), before); assert.equal(record(f)?.attemptedAt, now); }
            else { await assert.rejects(run, {code: 'CREDENTIAL_RECOVERY_SUPPRESSED'}); assert.equal(c.invokes(), 0); assert.equal(c.prepared(), 0); assert.deepEqual(record(f), before); }
        } finally {await op.close(true);}
    });

test('a clock moving backward never reopens the interval', async t => {
    const f = await localFixture(t, 'marriott'), now = Date.now();
    authAttemptState.reserveAuthAttempt(f.directory, 'marriott', f.profile, undefined, randomHex(), {explicitLogin: true, now});
    t.mock.timers.enable({apis: ['Date'], now: now - 7 * automaticAttemptIntervalMs});
    const op = await f.open(); f.hooks.proof = async () => ({status: 'signed-out'});
    try { await assert.rejects(new HotelRecoveryPolicy(op, f.driver, forbidden).run(async () => assert.fail()), {code: 'CREDENTIAL_RECOVERY_SUPPRESSED'}); }
    finally {await op.close(true);}
});

test('records are independent per provider/profile', async t => {
    const hilton = await localFixture(t, 'hilton'); await hilton.suppress();
    const ihg = await localFixture(t, 'ihg'), op = await ihg.open(); let reads = 0;
    ihg.hooks.proof = async (operation, salt) => ++reads === 1 ? {status: 'signed-out'} : ihg.authenticated(operation, salt);
    const c = credentialFixture(ihg);
    try { await new HotelRecoveryPolicy(op, ihg.driver, c.credentials).run(async () => {}); assert.equal(c.invokes(), 1); }
    finally {await op.close();}
});

test('an authenticated session is usable while the interval is closed, and changes nothing', async t => {
    const f = await localFixture(t, 'ihg'); await f.suppress();
    const before = stateBytes(f.directory), op = await f.open(); let work = 0;
    try { await new HotelRecoveryPolicy(op, f.driver, forbidden).run(async () => {work++;}); assert.equal(work, 1); assert.deepEqual(stateBytes(f.directory), before); }
    finally {await op.close();}
});

test('a corrupt attempt record is state-invalid, never absent', async t => {
    const f = await localFixture(t, 'hilton');
    fs.writeFileSync(path.join(f.directory, authAttemptName), '{"version":1}', {mode: 0o600});
    await assert.rejects(f.open(), {code: 'HOTEL_BROWSER_STATE_INVALID'});
});

// Case 6: ordinary stops after the one attempt are plain and keep the record.
const invalidReceipts: Record<string, (receipt: SubmissionReceipt) => unknown> = {
    missing: () => undefined, malformed: () => ({version: 1}), 'wrong-operation': r => ({...r, owner: {...r.owner, operationId: '9'.repeat(32)}}),
    'wrong-action': r => ({...r, actionId: '9'.repeat(32)}), 'wrong-ticket': r => ({...r, ticketId: '9'.repeat(32)}), 'wrong-provider': r => ({...r, provider: 'ihg'}),
    'changed-pin': r => ({...r, connectorKeyId: 'other'}), future: r => ({...r, completedAt: Date.now() + 60000}),
    authenticated: r => ({...r, workerStatus: 'authenticated'}), secret: r => ({...r, password: 'must-be-rejected'}),
};
for (const [fault, modify] of Object.entries(invalidReceipts)) test(`a ${fault} receipt is terminal for an ordinary command and never permits resubmission`, async t => {
    const f = await localFixture(t, 'hilton'), op = await f.open();
    f.hooks.proof = async () => ({status: 'signed-out'});
    const c = credentialFixture(f, {modify});
    try { await assert.rejects(new HotelRecoveryPolicy(op, f.driver, c.credentials).run(async () => assert.fail()), {code: 'receipt-invalid'}); }
    finally {await op.close(true);}
    const reserved = record(f); assert.equal(reserved?.attemptId, c.ticket().ticket.id);
    const next = await f.open();
    try { await assert.rejects(new HotelRecoveryPolicy(next, f.driver, c.credentials).run(async () => assert.fail()), {code: 'CREDENTIAL_RECOVERY_SUPPRESSED'}); }
    finally {await next.close(true);}
    assert.equal(c.invokes(), 1); assert.deepEqual(record(f), reserved);
});

for (const mechanical of ['submitted', 'not-submitted', 'unknown'] as const) for (const after of ['signed-out', 'unavailable'] as const)
    test(`an ordinary ${mechanical} attempt followed by ${after} stops as an unknown result, never wrong password`, async t => {
        const f = await localFixture(t, 'marriott'), op = await f.open(); let reads = 0;
        f.hooks.proof = async () => ({status: ++reads === 1 ? 'signed-out' : after});
        const c = credentialFixture(f, {modify: r => ({...r, mechanical})});
        try {
            const error = await new HotelRecoveryPolicy(op, f.driver, c.credentials).run(async () => assert.fail()).then(() => assert.fail(), (e: unknown) => e);
            assert.ok(error instanceof HotelError); assert.equal(error.code, 'LOGIN_UNCONFIRMED');
            assert.doesNotMatch(error.message, /wrong|rejected/i);
            assert.equal(humanWaits(f), 0); assert.equal(c.invokes(), 1); assert.equal(record(f)?.attemptId, c.ticket().ticket.id);
        } finally {await op.close(true);}
    });

for (const [reason, code] of [['not-enrolled', 'CREDENTIAL_SETUP_REQUIRED'], ['vault-locked', 'CREDENTIAL_LOCKED'], ['access-denied', 'CREDENTIAL_ACCESS_DENIED']] as const)
    test(`credentials ${reason} after reservation stops an ordinary command with its specific reason and keeps the record`, async t => {
        const f = await localFixture(t, 'ihg'), op = await f.open();
        f.hooks.proof = async () => ({status: 'signed-out'});
        const c = credentialFixture(f, {outcome: reason});
        try {
            await assert.rejects(new HotelRecoveryPolicy(op, f.driver, c.credentials).run(async () => assert.fail()), {code});
            assert.equal(humanWaits(f), 0); assert.equal(record(f)?.attemptId, c.ticket().ticket.id);
        } finally {await op.close(true);}
    });

test('a missing signed worker stops before any reservation', async t => {
    const f = await localFixture(t, 'hilton'), op = await f.open();
    f.hooks.proof = async () => ({status: 'signed-out'});
    const c = credentialFixture(f, {prepare: async () => {throw new HotelError('CREDENTIAL_WORKER_UPDATE_REQUIRED');}});
    try {
        await assert.rejects(new HotelRecoveryPolicy(op, f.driver, c.credentials).run(async () => assert.fail()), {code: 'CREDENTIAL_WORKER_UPDATE_REQUIRED'});
        assert.equal(c.invokes(), 0); assert.equal(record(f), undefined, 'an early failure spends no attempt');
    } finally {await op.close(true);}
});

for (const fault of ['lost-acknowledgment', 'timeout', 'cancelled'] as const) test(`accessor ${fault} preserves the reserved record and is never replayed`, async t => {
    const f = await localFixture(t, 'marriott'), op = await f.open();
    f.hooks.proof = async () => ({status: 'signed-out'});
    let calls = 0;
    const credentials: CredentialRecovery = {...forbidden, invoke: async ticket => {calls++; assert.equal(record(f)?.attemptId, ticket.ticket.id); throw new ConnectorError(fault === 'timeout' ? 'timeout' : fault === 'cancelled' ? 'cancelled' : 'effect-unknown');}};
    const policy = new HotelRecoveryPolicy(op, f.driver, credentials);
    try {
        await assert.rejects(policy.run(async () => assert.fail()));
        await assert.rejects(policy.run(async () => assert.fail()), {code: 'effect-unknown'});
        assert.equal(calls, 1); assert.ok(record(f));
    } finally {await op.close(true);}
});

for (const fault of ['timeout', 'cancelled'] as const) test(`a pending accessor ${fault} aborts without consuming a receipt; late completion changes nothing`, async t => {
    t.mock.timers.enable({apis: ['Date'], now: Date.now()});
    const f = await localFixture(t, 'hilton'); f.hooks.acceptedDuration = 100;
    const controller = new AbortController(), op = await f.open({signal: controller.signal});
    f.hooks.proof = async () => ({status: 'signed-out'});
    let release!: () => void, signal: AbortSignal | undefined;
    const credentials: CredentialRecovery = {...forbidden, invoke: async (_ticket, current) => {
        signal = current;
        const pending = new Promise<void>(resolve => {release = resolve;});
        if (fault === 'cancelled') controller.abort();
        await pending; return 'dispatched';
    }};
    try {
        await assert.rejects(new HotelRecoveryPolicy(op, f.driver, credentials).run(async () => assert.fail()), {code: fault});
        assert.equal(signal?.aborted, true);
        const reserved = record(f);
        release(); await new Promise(resolve => setImmediate(resolve));
        assert.deepEqual(record(f), reserved); assert.equal(f.events.filter(event => event === 'proof').length, 1);
    } finally {await op.close(true);}
});

// Case 4: explicit login is the sole interval exception, still one saved attempt.
for (const source of sources) test(`${source} explicit login on an authenticated session is a no-op on attempt state`, async t => {
    const f = await localFixture(t, source); await f.suppress();
    const before = stateBytes(f.directory), op = await f.open();
    try { await new HotelRecoveryPolicy(op, f.driver, forbidden, 'login').run(async () => {}); assert.equal(humanWaits(f), 0); assert.deepEqual(stateBytes(f.directory), before); }
    finally {await op.close();}
});

for (const source of sources) test(`${source} explicit login reserves one attempt inside the interval and starts a new one`, async t => {
    const f = await localFixture(t, source); await f.suppress();
    const old = record(f)!, op = await f.open(); let reads = 0;
    f.hooks.proof = async (operation, salt) => ++reads === 1 ? {status: 'signed-out'} : f.authenticated(operation, salt);
    const c = credentialFixture(f);
    try {
        await new HotelRecoveryPolicy(op, f.driver, c.credentials, 'login').run(async () => {});
        assert.equal(c.invokes(), 1); assert.equal(humanWaits(f), 0);
        assert.notEqual(record(f)!.attemptId, old.attemptId); assert.ok(record(f)!.attemptedAt >= old.attemptedAt);
    } finally {await op.close();}
});

const loginFallbacks = {
    'rejected proof': {proof: 'signed-out', modify: undefined, outcome: undefined},
    'unknown proof': {proof: 'unavailable', modify: undefined, outcome: undefined},
    'not-submitted': {proof: 'signed-out', modify: (r: SubmissionReceipt) => ({...r, mechanical: 'not-submitted'}), outcome: undefined},
    'missing receipt': {proof: 'signed-out', modify: () => undefined, outcome: undefined},
    'invalid receipt': {proof: 'signed-out', modify: (r: SubmissionReceipt) => ({...r, ticketId: '9'.repeat(32)}), outcome: undefined},
    'credentials unavailable after reservation': {proof: 'signed-out', modify: undefined, outcome: 'vault-locked'},
} as const;
for (const [name, fault] of Object.entries(loginFallbacks)) test(`explicit login after ${name} continues into the bounded human sign-in; no second saved attempt`, async t => {
    const f = await localFixture(t, 'hilton'), op = await f.open(); let reads = 0, waited = false;
    f.hooks.event = async event => {if (event === 'human.wait') waited = true;};
    f.hooks.proof = async (operation, salt) => {reads++; return waited ? f.authenticated(operation, salt) : reads === 1 ? {status: 'signed-out'} : {status: fault.proof};};
    const c = credentialFixture(f, {modify: fault.modify, outcome: fault.outcome});
    try {
        await new HotelRecoveryPolicy(op, f.driver, c.credentials, 'login').run(async () => {});
        assert.equal(c.invokes(), 1); assert.equal(humanWaits(f), 1);
        assert.equal(record(f)?.attemptId, c.ticket().ticket.id, 'the human sign-in preserves the timestamp');
    } finally {await op.close();}
});

for (const first of ['unavailable', 'context-changed'] as const) test(`explicit login with an initial ${first} proof uses the human sign-in without a saved attempt`, async t => {
    const f = await localFixture(t, 'ihg'), op = await f.open(); let reads = 0;
    f.hooks.proof = async (operation, salt) => ++reads === 1 ? {status: first} : f.authenticated(operation, salt);
    try { await new HotelRecoveryPolicy(op, f.driver, forbidden, 'login').run(async () => {}); assert.equal(humanWaits(f), 1); assert.equal(record(f), undefined); }
    finally {await op.close();}
});

test('explicit login without a signed worker uses the human sign-in with nothing reserved', async t => {
    const f = await localFixture(t, 'marriott'), op = await f.open(); let reads = 0;
    f.hooks.proof = async (operation, salt) => ++reads === 1 ? {status: 'signed-out'} : f.authenticated(operation, salt);
    const c = credentialFixture(f, {prepare: async () => {throw new HotelError('CREDENTIAL_WORKER_UPDATE_REQUIRED');}});
    try { await new HotelRecoveryPolicy(op, f.driver, c.credentials, 'login').run(async () => {}); assert.equal(c.invokes(), 0); assert.equal(humanWaits(f), 1); assert.equal(record(f), undefined); }
    finally {await op.close();}
});

for (const fault of ['human-timeout', 'cancel', 'cleanup'] as const) test(`explicit login ${fault} stays terminal and never grants another submission`, async t => {
    const f = await localFixture(t, 'ihg'), controller = new AbortController(), op = await f.open({signal: controller.signal}); let reads = 0;
    f.hooks.proof = async (operation, salt) => ++reads <= 2 ? {status: 'signed-out'} : f.authenticated(operation, salt);
    f.hooks.event = async event => {
        if (event === 'human.wait' && fault === 'human-timeout') throw new ConnectorError('timeout');
        if (event === 'human.wait' && fault === 'cancel') controller.abort();
        if (event === 'settle' && fault === 'cleanup') throw new ConnectorError('cleanup-unconfirmed');
    };
    const c = credentialFixture(f);
    try {
        await assert.rejects(new HotelRecoveryPolicy(op, f.driver, c.credentials, 'login').run(async () => assert.fail()), {code: {'human-timeout': 'timeout', cancel: 'cancelled', cleanup: 'cleanup-unconfirmed'}[fault]});
        assert.equal(c.invokes(), 1); assert.ok(record(f));
    } finally {await op.close(true);}
});

// N3: the connector refuses to present a Marriott sign-in tab that already left its page; only a
// fresh proof decides. For Hilton and IHG a refused presentation stays terminal.
for (const [after, code] of [['authenticated', undefined], ['signed-out', 'SESSION_UNKNOWN'], ['unavailable', 'SESSION_UNKNOWN']] as const)
    test(`Marriott explicit login with a refused presentation re-proves: ${after}`, async t => {
        const f = await localFixture(t, 'marriott'), op = await f.open(); let reads = 0, work = 0;
        f.hooks.proof = async (operation, salt) => ++reads === 1 ? {status: 'unavailable'} : after === 'authenticated' ? f.authenticated(operation, salt) : {status: after};
        f.hooks.event = async event => {if (event === 'human.wait') throw new ConnectorError('unauthorized-action');};
        try {
            const run = new HotelRecoveryPolicy(op, f.driver, forbidden, 'login').run(async () => {work++;});
            if (code) { await assert.rejects(run, {code}); assert.equal(work, 0); } else { await run; assert.equal(work, 1); }
        } finally {await op.close(true);}
    });
for (const source of ['hilton', 'ihg'] as const) test(`${source} explicit login with a refused presentation stays terminal`, async t => {
    const f = await localFixture(t, source), op = await f.open(); let reads = 0;
    f.hooks.proof = async (operation, salt) => ++reads === 1 ? {status: 'unavailable'} : f.authenticated(operation, salt);
    f.hooks.event = async event => {if (event === 'human.wait') throw new ConnectorError('unauthorized-action');};
    try { await assert.rejects(new HotelRecoveryPolicy(op, f.driver, forbidden, 'login').run(async () => assert.fail()), {code: 'unauthorized-action'}); assert.equal(reads, 1); }
    finally {await op.close(true);}
});

// Case 9 (supported path): the client never asks the connector for account confirmation.
for (const purpose of ['search', 'authentication'] as const) test(`consent.request fails locally with update-required under a ${purpose} operation`, async t => {
    const f = await localFixture(t, 'hilton'), op = await f.open({purpose});
    try {
        f.events.length = 0;
        await assert.rejects(op.call('consent.request', {provider: 'hilton', candidate: {kind: 'private-result', id: randomHex()}, purpose: 'new-account-binding', nonce: randomHex()}), {code: 'update-required'});
        assert.deepEqual(f.events, [], 'no connector call');
    } finally {await op.close();}
});

test('Ruling 6 synthetic upgrade -> rollback -> re-upgrade preserves installation and private state; stale operations stay unusable', async t => {
    const f = await localFixture(t, 'ihg'); await f.suppress();
    const before = stateBytes(f.directory), first = await f.open();
    assert.equal(first.installationId, legacyInstallationId);
    fs.renameSync(path.join(f.bridge, 'hotels-connector-v1.json'), path.join(f.bridge, 'hotels-connector-v1.inactive.json'));
    await assert.rejects(first.revalidate());
    await assert.rejects(f.open(), {code: 'update-required'});
    assert.deepEqual(stateBytes(f.directory), before);
    await f.writeDiscovery({...f.discovery, generation: randomHex()});
    await assert.rejects(first.revalidate(), {code: 'PROFILE_MISMATCH'});
    const second = await f.open();
    try {
        assert.equal(second.installationId, legacyInstallationId);
        await new HotelRecoveryPolicy(second, f.driver, forbidden).run(async () => {});
        assert.deepEqual(stateBytes(f.directory), before);
    } finally {await second.close(); await first.close(true).catch(() => undefined);}
});

// Case 7 (first-read wiring): the ordinary state read imports legacy marker history once,
// under the profile locks, and leaves every legacy file untouched.
const markerFiles = {
    hilton: [['.hotel-browser-bridge/recovery-suppression.json', {version: 1, source: 'hilton', profile: 'transport', extensionId: 'x', bindingFingerprint: 'f', reason: 'password-effect-unknown'}]],
    ihg: [['.ihg-recovery-suppression.json', {version: 1, source: 'ihg', profile: 'personal', connectionDigest: 'c', installationId: 'd', bindingFingerprint: 'f', reason: 'password-effect-unknown'}]],
    marriott: [['.marriott-recovery-suppression.json', {version: 1, source: 'marriott', profile: 'personal', transport: {}, bindingFingerprint: 'f', reason: 'password-effect-unknown'}],
        ['.marriott-bootstrap-suppression.json', {version: 1, source: 'marriott', profile: 'personal', transport: {}, extensionId: 'x', salt: 's', stateFingerprint: 'f', reason: 'password-effect-unknown'}]],
} as const;
for (const source of sources) for (const bound of [true, false]) test(`${source} ${bound ? 'with a legacy binding' : 'without a binding'}: the first state read imports the latest legacy marker once and leaves legacy files inert`, async t => {
    const f = await localFixture(t, source, {bound}), base = Date.now() - 1000;
    markerFiles[source].forEach(([file, marker], index) => fs.writeFileSync(path.join(f.directory, file), JSON.stringify({...marker, createdAt: base + index}) + '\n', {mode: 0o600}));
    const legacy = stateBytes(f.directory);
    const first = await f.state.snapshot();
    assert.equal(first.attempt?.attemptedAt, base + markerFiles[source].length - 1, 'the maximum legacy timestamp');
    const imported = record(f);
    assert.deepEqual((await f.state.snapshot()).attempt, imported, 'idempotent: no re-import');
    const after = stateBytes(f.directory);
    for (const [file, bytes] of Object.entries(legacy)) assert.equal(after[file], bytes, file);
    assert.deepEqual(Object.keys(after).filter(file => !(file in legacy)), [authAttemptName], 'the one new record is the only write');
    // The imported history keeps the interval closed for automatic sign-in.
    const op = await f.open(); f.hooks.proof = async () => ({status: 'signed-out'});
    try { await assert.rejects(new HotelRecoveryPolicy(op, f.driver, forbidden).run(async () => assert.fail()), {code: 'CREDENTIAL_RECOVERY_SUPPRESSED'}); }
    finally {await op.close(true);}
});
for (const source of sources) test(`${source}: no legacy marker creates no record; an existing record is authoritative over later markers`, async t => {
    const f = await localFixture(t, source);
    await f.state.snapshot();
    assert.equal(record(f), undefined, 'a binding alone creates no synthetic cooldown');
    const reserved = (await f.suppress()).attempt;
    const [file, marker] = markerFiles[source][0]!;
    fs.writeFileSync(path.join(f.directory, file), JSON.stringify({...marker, createdAt: Date.now() + 60000}) + '\n', {mode: 0o600});
    assert.deepEqual((await f.state.snapshot()).attempt, reserved);
});
test('an unrecognized but readable legacy marker counts as an attempt at first read', async t => {
    const f = await localFixture(t, 'ihg'), now = Date.now();
    fs.writeFileSync(path.join(f.directory, '.ihg-recovery-suppression.json'), '{"version": 9}\n', {mode: 0o600});
    const attempt = (await f.state.snapshot()).attempt!;
    assert.ok(attempt.attemptedAt >= now);
});

// Review cea6f21 [P1]: a challenge the driver throws, or a failed saved branch, hands explicit
// login over to the bounded human sign-in; ordinary commands keep the plain stop.
for (const phase of ['initial', 'after-submission'] as const) for (const mode of ['login', 'session-first'] as const)
    test(`a ${phase} verification error ${mode === 'login' ? 'enters the human sign-in in explicit login' : 'stops an ordinary command'}`, async t => {
        const f = await localFixture(t, 'hilton'), op = await f.open(); let proofs = 0;
        f.hooks.proof = async (operation, salt) => {
            if (phase === 'after-submission' && ++proofs === 1) return {status: 'signed-out'};
            if (!f.events.includes('human.wait')) throw new HotelError('VERIFICATION_REQUIRED');
            return f.authenticated(operation, salt);
        };
        const c = credentialFixture(f);
        try {
            const run = new HotelRecoveryPolicy(op, f.driver, c.credentials, mode).run(async () => {});
            if (mode === 'login') { await run; assert.equal(humanWaits(f), 1); }
            else { await assert.rejects(run, {code: 'VERIFICATION_REQUIRED'}); assert.equal(humanWaits(f), 0); }
            assert.equal(c.invokes(), phase === 'after-submission' ? 1 : 0);
            assert.equal(!!record(f), phase === 'after-submission');
        } finally {await op.close(true);}
    });
for (const mode of ['login', 'session-first'] as const) test(`an invoke-stage receipt-invalid ${mode === 'login' ? 'continues to the human sign-in in explicit login' : 'stops an ordinary command'}, keeping the record`, async t => {
    const f = await localFixture(t, 'hilton'), op = await f.open(); let invokes = 0;
    f.hooks.proof = async (operation, salt) => f.events.includes('human.wait') ? f.authenticated(operation, salt) : {status: 'signed-out'};
    const credentials: CredentialRecovery = {...forbidden, invoke: async () => {invokes++; throw new ConnectorError('receipt-invalid');}};
    try {
        const run = new HotelRecoveryPolicy(op, f.driver, credentials, mode).run(async () => {});
        if (mode === 'login') { await run; assert.equal(humanWaits(f), 1); } else { await assert.rejects(run, {code: 'receipt-invalid'}); assert.equal(humanWaits(f), 0); }
        assert.equal(invokes, 1); assert.ok(record(f));
    } finally {await op.close(true);}
});
test('the real sealed adapter: an accessor-invalid result in explicit login continues to the human sign-in with the record preserved', async t => {
    const {connectorCredentials} = await import('../src/credentials.js');
    const {paired} = await import('../../credential-worker/test/fixtures/hotel-channel.js');
    const {fileIdentityStore} = await import('../../credential-worker/src/hotel-credential-channel/store.js');
    const f = await localFixture(t, 'hilton'), op = await f.open(), p = await paired(f.discovery.installationId);
    const pinDirectory = path.join(f.root, 'pins'); fs.mkdirSync(pinDirectory, {mode: 0o700});
    const store = fileIdentityStore(pinDirectory); await store.writeIdentity(p.w.local); await store.writePin(p.worker.pin!);
    let invokes = 0;
    f.hooks.proof = async (operation, salt) => f.events.includes('human.wait') ? f.authenticated(operation, salt) : {status: 'signed-out'};
    const credentials = await connectorCredentials({operation: op, directory: f.directory, pinDirectory, document: async () => ({kind: 'document', id: randomHex()}), invokeAccessor: async () => {invokes++; return 'accessor-invalid';}});
    try { await new HotelRecoveryPolicy(op, f.driver, credentials, 'login').run(async () => {}); }
    finally {await op.close(true);}
    assert.equal(invokes, 1); assert.equal(humanWaits(f), 1); assert.ok(record(f));
});

// Review cea6f21 [P2]: an accepted receipt with an unknown mechanical outcome is terminal for an
// ordinary command even when the session later reads as signed in; explicit login waits for the human.
for (const mode of ['session-first', 'login'] as const) test(`an unknown signed receipt ${mode === 'login' ? 'hands explicit login to the human sign-in' : 'stops an ordinary command before any proof or work'}`, async t => {
    const f = await localFixture(t, 'hilton'), op = await f.open(); let reads = 0, work = 0;
    f.hooks.proof = async (operation, salt) => ++reads === 1 ? {status: 'signed-out'} : f.authenticated(operation, salt);
    const c = credentialFixture(f, {modify: r => ({...r, mechanical: 'unknown'})});
    try {
        const run = new HotelRecoveryPolicy(op, f.driver, c.credentials, mode).run(async () => {work++;});
        if (mode === 'session-first') { await assert.rejects(run, {code: 'LOGIN_UNCONFIRMED'}); assert.equal(work, 0); assert.equal(reads, 1); assert.equal(humanWaits(f), 0); }
        else { await run; assert.equal(work, 1); assert.equal(humanWaits(f), 1); }
        assert.equal(c.invokes(), 1); assert.equal(record(f)?.attemptId, c.ticket().ticket.id);
    } finally {await op.close(true);}
});
