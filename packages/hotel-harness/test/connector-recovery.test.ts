import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type {CredentialTicket, SubmissionReceipt} from '../../browser-extension/src/hotel/connector/pairing.js';
import {randomHex} from '../../browser-extension/src/hotel/connector/transport/wire.js';
import {authAttemptName, authAttemptState} from '../../hotel-state/src/auth-attempt.js';
import {ConnectorError} from '../src/connector/client.js';
import {HotelRecoveryPolicy, InitialRecovery, InvocationAuth, type AccountDriver, type CredentialRecovery} from '../src/connector/recovery.js';
import {ReceiptConsumer, type ReceiptAccess} from '../src/connector/receipts.js';
import {HotelError} from '../src/errors.js';
import {humanLoginWindowMs} from '../src/connector/operation.js';
import {currentPage} from '../src/connector/page-budget.js';
import {localFixture, simulatedWindow, windowClock} from './fixtures/connector-operation.js';

// The three-layer profile-session policy (auth/merged.md §1, §3–§5, §8 cases 1–7): any signed-in
// session works; positive signed-out evidence allows one durably reserved saved attempt per
// invocation; challenge, unknown and every failed saved outcome enter one bounded human sign-in;
// terminal lifecycle failures stay terminal and are latched for the invocation. No timestamp
// imposes a hold. Provider document mechanics belong to the drivers.

const sources = ['hilton', 'ihg', 'marriott'] as const;
const forbidden: CredentialRecovery = {invoke: async () => assert.fail('no saved credential may be sent'), receipts: new ReceiptConsumer({take: async () => assert.fail('no receipt requested')})};
type Fixture = Awaited<ReturnType<typeof localFixture>>;
const record = (f: Fixture) => authAttemptState.readAuthAttempt(f.directory, f.source, f.profile);
const humanWaits = (f: Fixture) => f.events.filter(event => event === 'human.wait').length;
const rejection = (run: Promise<unknown>) => run.then(() => assert.fail('expected a rejection'), (error: unknown) => error);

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
    const access: ReceiptAccess = {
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
/** Not signed in until the human wait completes, then signed in (the human layer's success). */
const signedInAfterHuman = (f: Fixture, before: 'signed-out' | 'unavailable' | 'context-changed' = 'signed-out') =>
    async (operation: Parameters<typeof f.authenticated>[0], salt: string) => f.events.includes('human.wait') ? f.authenticated(operation, salt) : {status: before};

/** The fixture driver with the human phase's seams; every use is recorded. `presentable` answers the
 * presentation observation; the in-place proof is the fixture's own proof (it never navigates). */
function phaseDriver(f: Fixture, presentable: () => boolean = () => false) {
    const used = {inPlace: 0, presentable: 0, closed: [] as string[]};
    const driver: AccountDriver = {...f.driver,
        manualProof: async (op, salt) => { used.inPlace++; f.events.push('in-place'); return f.driver.prove(op, salt); },
        humanPresentable: async () => { used.presentable++; return presentable(); },
        humanClosed: tab => { used.closed.push(tab.id); },
    };
    return {driver, used};
}
/** The fixture connector with scripted `human.wait` endings ('completed' once the script is empty);
 * every wait's tab and request deadline (the window's end it carries) is recorded. */
function scriptedWaits(f: Fixture, endings: ('completed' | 'closed')[]) {
    const waits: {tab: string; deadline: number}[] = [];
    const connect: typeof f.connect = async options => {
        const client = await f.connect(options), call = client.call.bind(client) as (...args: unknown[]) => Promise<unknown>;
        const scripted = async (reference: {deadline: number}, method: string, params: {tab?: {id: string}}, callOptions?: unknown) => {
            const result = await call(reference, method, params, callOptions);
            if (method !== 'human.wait') return result;
            waits.push({tab: params.tab!.id, deadline: reference.deadline});
            return {ended: endings.shift() ?? 'completed'};
        };
        return {...client, call: scripted as unknown as typeof client.call};
    };
    return {connect, waits};
}

/** After an invocation's human layer was used, a later stay on the same budget never recovers. */
async function noLayerLeft(f: Fixture, invocation: InvocationAuth, c: ReturnType<typeof credentialFixture>) {
    const invokes = c.invokes(), waits = humanWaits(f), next = await f.open();
    f.hooks.proof = async () => ({status: 'signed-out'});
    try { await assert.rejects(new HotelRecoveryPolicy(next, f.driver, c.credentials, invocation).run(async () => assert.fail()), {code: 'SIGNED_OUT'}); }
    finally { await next.close(true); }
    assert.equal(c.invokes(), invokes, 'never resubmitted'); assert.equal(humanWaits(f), waits, 'never a second wait');
}

// Case 1: any authenticated session works.
for (const source of sources)
    test(`${source}: authenticated sessions run work once with no credential, consent or state write`, async t => {
        const f = await localFixture(t, source);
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

// A negative final proof never enters the (now universal) human layer, never repeats the work,
// and is latched: a later stay on the same budget stops with the same error.
for (const source of sources) for (const final of ['signed-out', 'unavailable', 'context-changed'] as const)
    test(`${source} a ${final} final proof fails without recovery or a repeated search`, async t => {
        const f = await localFixture(t, source), invocation = new InvocationAuth(), op = await f.open(); let work = 0;
        f.hooks.proof = async (operation, salt) => work ? {status: final} : f.authenticated(operation, salt);
        let failure: unknown;
        try {
            failure = await rejection(new HotelRecoveryPolicy(op, f.driver, forbidden, invocation).run(async () => {work++;}));
            assert.equal((failure as HotelError).code, final === 'signed-out' ? 'SIGNED_OUT' : 'SESSION_UNKNOWN');
            assert.equal(work, 1); assert.equal(humanWaits(f), 0); assert.equal(f.events.includes('human-tab'), false); assert.equal(record(f), undefined);
        } finally {await op.close(true);}
        const next = await f.open();
        try { await assert.rejects(new HotelRecoveryPolicy(next, f.driver, forbidden, invocation).run(async () => assert.fail()), error => error === failure); }
        finally {await next.close(true);}
        assert.equal(work, 1); assert.equal(humanWaits(f), 0);
    });

// Unknown is never credential eligibility: every command enters the human layer once instead.
for (const source of sources) for (const first of ['unavailable', 'context-changed'] as const)
    test(`${source} an ordinary ${first} first proof enters the human layer once, with no password or record`, async t => {
        const f = await localFixture(t, source), op = await f.open(); let work = 0;
        f.hooks.proof = signedInAfterHuman(f, first);
        try { await new HotelRecoveryPolicy(op, f.driver, forbidden).run(async () => {work++;}); }
        finally {await op.close();}
        assert.equal(work, 1); assert.equal(humanWaits(f), 1); assert.equal(record(f), undefined);
        assert.ok(f.events.indexOf('human-tab') < f.events.indexOf('human.wait'));
    });

test('a shared search escalates every non-authenticated initial proof, before any credential or human step', async t => {
    for (const first of ['signed-out', 'unavailable', 'context-changed', 'challenge'] as const) {
        const f = await localFixture(t, 'hilton'), op = await f.open({purpose: 'search'});
        f.hooks.proof = async () => { if (first === 'challenge') throw new HotelError('VERIFICATION_REQUIRED'); return {status: first}; };
        try {
            const error = await rejection(new HotelRecoveryPolicy(op, f.driver, forbidden).run(async () => assert.fail()));
            assert.ok(error instanceof InitialRecovery, first);
            assert.equal(f.events.includes('human-tab'), false); assert.equal(humanWaits(f), 0); assert.equal(record(f), undefined);
            await assert.rejects(op.reserveAttempt({ticket: {kind: 'credential-ticket', id: randomHex()}} as CredentialTicket), {code: 'unauthorized-action'});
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

// §8.4: a reserved record never blocks a later independently requested invocation, and its old
// ticket is never replayed: the new invocation reserves a new ticket after fresh evidence.
for (const source of sources) test(`${source}: a reserved record survives a restart; a new invocation reserves a new ticket and never replays the old one`, async t => {
    const f = await localFixture(t, source); let op = await f.open(), reads = 0;
    f.hooks.proof = async (operation, salt) => ++reads === 1 ? {status: 'signed-out'} : f.authenticated(operation, salt);
    const first = credentialFixture(f);
    try { await new HotelRecoveryPolicy(op, f.driver, first.credentials).run(async () => {}); } finally {await op.close();}
    const reserved = record(f)!;
    op = await f.open(); reads = 0;
    const second = credentialFixture(f);
    try { await new HotelRecoveryPolicy(op, f.driver, second.credentials).run(async () => {}); } finally {await op.close();}
    assert.equal(first.invokes(), 1); assert.equal(second.invokes(), 1); assert.equal(humanWaits(f), 0);
    assert.notEqual(second.ticket().ticket.id, first.ticket().ticket.id);
    assert.equal(record(f)?.attemptId, second.ticket().ticket.id); assert.ok(record(f)!.attemptedAt >= reserved.attemptedAt);
    await assert.rejects(new ReceiptConsumer(first.access).consume(first.ticket(), 1, Date.now() + 60000), {code: 'receipt-invalid'}, 'the old receipt stays consumed');
});

test('concurrent commands: the loser of the reservation cannot send credentials', async t => {
    const f = await localFixture(t, 'marriott'); windowClock(t, f);
    const first = await f.open(), second = await f.open();
    f.hooks.proof = async () => ({status: 'signed-out'});
    const a = credentialFixture(f), b = credentialFixture(f);
    try {
        // The winner's saved attempt does not sign in; its one human phase does not either and ends at the window's end.
        await assert.rejects(new HotelRecoveryPolicy(first, f.driver, a.credentials).run(async () => assert.fail()), {code: 'LOGIN_TIMEOUT'});
        await assert.rejects(new HotelRecoveryPolicy(second, f.driver, b.credentials).run(async () => assert.fail()), {code: 'PROFILE_MISMATCH'});
        assert.equal(a.invokes() + b.invokes(), 1); assert.equal(record(f)?.attemptId, a.ticket().ticket.id);
        assert.equal(humanWaits(f), 1, 'the lost race is terminal, never a human wait');
    } finally {await first.close(true); await second.close(true);}
});

// Case 3: no timestamp is an eligibility gate, whatever the clock says.
for (const [name, offset] of [['six hours minus a millisecond ago', 6 * 3600000 - 1], ['a moment ago', 0], ['in the future', -60000], ['seven intervals ahead of a clock moved backward', -7 * 6 * 3600000]] as const)
    test(`an attempt recorded ${name} never blocks a new saved attempt`, async t => {
        const f = await localFixture(t, 'hilton'), now = Date.now();
        t.mock.timers.enable({apis: ['Date'], now});
        authAttemptState.reserveAuthAttempt(f.directory, 'hilton', f.profile, undefined, randomHex(), {now: now - offset});
        const before = record(f), op = await f.open(); let reads = 0;
        f.hooks.proof = async (operation, salt) => ++reads === 1 ? {status: 'signed-out'} : f.authenticated(operation, salt);
        const c = credentialFixture(f);
        try {
            await new HotelRecoveryPolicy(op, f.driver, c.credentials).run(async () => {});
            assert.equal(c.invokes(), 1); assert.notDeepEqual(record(f), before); assert.equal(record(f)?.attemptedAt, now); assert.equal(humanWaits(f), 0);
        } finally {await op.close(true);}
    });

test('records are independent per provider/profile', async t => {
    const hilton = await localFixture(t, 'hilton'); await hilton.suppress();
    const ihg = await localFixture(t, 'ihg'), op = await ihg.open(); let reads = 0;
    ihg.hooks.proof = async (operation, salt) => ++reads === 1 ? {status: 'signed-out'} : ihg.authenticated(operation, salt);
    const c = credentialFixture(ihg);
    try { await new HotelRecoveryPolicy(op, ihg.driver, c.credentials).run(async () => {}); assert.equal(c.invokes(), 1); }
    finally {await op.close();}
});

test('an authenticated session with an existing record is usable and changes nothing', async t => {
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

// Case 6: after the one saved attempt every failed outcome enters the human layer once; nothing
// is resubmitted and the record is kept.
const invalidReceipts: Record<string, (receipt: SubmissionReceipt) => unknown> = {missing: () => undefined, malformed: () => ({version: 1})};
for (const [fault, modify] of Object.entries(invalidReceipts)) test(`a ${fault} receipt enters the human layer once and never permits resubmission`, async t => {
    const f = await localFixture(t, 'hilton'), invocation = new InvocationAuth(), op = await f.open(); let reads = 0;
    f.hooks.proof = async (operation, salt) => {reads++; return f.events.includes('human.wait') ? f.authenticated(operation, salt) : {status: 'signed-out'};};
    const c = credentialFixture(f, {modify});
    try { await new HotelRecoveryPolicy(op, f.driver, c.credentials, invocation).run(async () => {}); }
    finally {await op.close();}
    assert.equal(c.invokes(), 1); assert.equal(humanWaits(f), 1);
    assert.equal(reads, 3, 'initial, post-wait and final proofs: none between the rejected receipt and the human layer');
    const reserved = record(f); assert.equal(reserved?.attemptId, c.ticket().ticket.id);
    await noLayerLeft(f, invocation, c);
    assert.deepEqual(record(f), reserved);
});

for (const mechanical of ['submitted', 'not-submitted', 'unknown'] as const) for (const after of ['signed-out', 'unavailable'] as const)
    test(`a ${mechanical} attempt followed by ${after} enters the human layer once and is never called a wrong password`, async t => {
        const f = await localFixture(t, 'marriott'); windowClock(t, f);
        const op = await f.open(); let reads = 0, readsAtWait = 0;
        f.hooks.proof = async () => ({status: ++reads === 1 ? 'signed-out' : after});
        const previous = f.hooks.event;
        f.hooks.event = async (event, params) => { if (event === 'human.wait') readsAtWait = reads; await previous?.(event, params); };
        const c = credentialFixture(f, {modify: r => ({...r, mechanical})});
        try {
            const error = await rejection(new HotelRecoveryPolicy(op, f.driver, c.credentials).run(async () => assert.fail()));
            // A negative post-wait proof is no outcome: the phase continues and ends only at the window's actual end, never SIGNED_OUT.
            assert.ok(error instanceof HotelError); assert.equal(error.code, 'LOGIN_TIMEOUT');
            assert.doesNotMatch(error.message, /wrong|rejected/i);
            assert.equal(humanWaits(f), 1); assert.equal(c.invokes(), 1); assert.equal(record(f)?.attemptId, c.ticket().ticket.id);
            assert.equal(readsAtWait, mechanical === 'submitted' ? 3 : 2, 'initial and human-boundary proofs before the wait; submitted also has its post-submit proof');
            assert.ok(reads > readsAtWait, 'post-wait proofs follow');
        } finally {await op.close(true);}
    });

for (const reason of ['not-enrolled', 'vault-locked', 'access-denied'] as const)
    test(`credentials ${reason} after reservation enter the human layer once and keep the record`, async t => {
        const f = await localFixture(t, 'ihg'), invocation = new InvocationAuth(), op = await f.open();
        f.hooks.proof = signedInAfterHuman(f);
        const c = credentialFixture(f, {outcome: reason});
        try { await new HotelRecoveryPolicy(op, f.driver, c.credentials, invocation).run(async () => {}); }
        finally {await op.close();}
        assert.equal(humanWaits(f), 1); assert.equal(c.invokes(), 1); assert.equal(record(f)?.attemptId, c.ticket().ticket.id);
        await noLayerLeft(f, invocation, c);
    });

test('a missing signed worker enters the human layer before any reservation', async t => {
    const f = await localFixture(t, 'hilton'), op = await f.open();
    f.hooks.proof = signedInAfterHuman(f);
    const c = credentialFixture(f, {prepare: async () => {throw new HotelError('CREDENTIAL_WORKER_UPDATE_REQUIRED');}});
    try { await new HotelRecoveryPolicy(op, f.driver, c.credentials).run(async () => {}); }
    finally {await op.close();}
    assert.equal(c.invokes(), 0); assert.equal(humanWaits(f), 1); assert.equal(record(f), undefined, 'an early unavailability spends no attempt');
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
        assert.equal(calls, 1); assert.ok(record(f)); assert.equal(humanWaits(f), 0, 'an uncertain dispatch is terminal, not a sign-in need');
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
        assert.deepEqual(record(f), reserved); assert.equal(f.events.filter(event => event === 'proof').length, 1); assert.equal(humanWaits(f), 0);
    } finally {await op.close(true);}
});

// Case 4: every failed saved branch continues into the bounded human sign-in, for every command.
const humanFallbacks = {
    'rejected proof': {proof: 'signed-out', modify: undefined, outcome: undefined},
    'unknown proof': {proof: 'unavailable', modify: undefined, outcome: undefined},
    'not-submitted': {proof: 'signed-out', modify: (r: SubmissionReceipt) => ({...r, mechanical: 'not-submitted'}), outcome: undefined},
    'missing receipt': {proof: 'signed-out', modify: () => undefined, outcome: undefined},
    'invalid receipt': {proof: 'signed-out', modify: (r: SubmissionReceipt) => ({...r, ticketId: '9'.repeat(32)}), outcome: undefined},
    'credentials unavailable after reservation': {proof: 'signed-out', modify: undefined, outcome: 'vault-locked'},
} as const;
for (const [name, fault] of Object.entries(humanFallbacks)) test(`after ${name} the command continues into the bounded human sign-in; no second saved attempt`, async t => {
    const f = await localFixture(t, 'hilton'), invocation = new InvocationAuth(), op = await f.open(); let reads = 0, work = 0;
    f.hooks.proof = async (operation, salt) => {reads++; return humanWaits(f) ? f.authenticated(operation, salt) : reads === 1 ? {status: 'signed-out'} : {status: fault.proof};};
    const c = credentialFixture(f, {modify: fault.modify, outcome: fault.outcome});
    try { await new HotelRecoveryPolicy(op, f.driver, c.credentials, invocation).run(async () => {work++;}); }
    finally {await op.close();}
    assert.equal(c.invokes(), 1); assert.equal(humanWaits(f), 1); assert.equal(work, 1);
    assert.equal(record(f)?.attemptId, c.ticket().ticket.id, 'the human sign-in preserves the record');
    await noLayerLeft(f, invocation, c);
});

// Case 5: human lifecycle failures stay terminal and are latched for the invocation.
for (const fault of ['human-timeout', 'cancel', 'cleanup'] as const) test(`human ${fault} stays terminal and never grants another submission or wait`, async t => {
    const f = await localFixture(t, 'ihg'), invocation = new InvocationAuth(), controller = new AbortController();
    // The window's actual expiry, in simulated time: the wait is still outstanding when its end passes.
    if (fault === 'human-timeout') simulatedWindow(t);
    const op = await f.open({signal: controller.signal}); let reads = 0;
    f.hooks.proof = async (operation, salt) => ++reads <= 2 ? {status: 'signed-out'} : f.authenticated(operation, salt);
    f.hooks.event = async event => {
        if (event === 'human.wait' && fault === 'human-timeout') { t.mock.timers.tick(humanLoginWindowMs); throw new ConnectorError('timeout'); }
        if (event === 'human.wait' && fault === 'cancel') controller.abort();
        if (event === 'settle' && fault === 'cleanup') throw new ConnectorError('cleanup-unconfirmed');
    };
    const c = credentialFixture(f);
    let failure: unknown;
    try {
        failure = await rejection(new HotelRecoveryPolicy(op, f.driver, c.credentials, invocation).run(async () => assert.fail()));
        assert.equal((failure as ConnectorError).code, {'human-timeout': 'LOGIN_TIMEOUT', cancel: 'cancelled', cleanup: 'cleanup-unconfirmed'}[fault]);
        assert.equal(c.invokes(), 1); assert.equal(humanWaits(f), 1); assert.ok(record(f));
    } finally {await op.close(true);}
    f.hooks.event = undefined;
    const next = await f.open();
    try { await assert.rejects(new HotelRecoveryPolicy(next, f.driver, c.credentials, invocation).run(async () => assert.fail()), error => error === failure); }
    finally {await next.close(true);}
    assert.equal(c.invokes(), 1); assert.equal(humanWaits(f), 1);
});

// A connector refusal of the presentation is a truthful operation failure for every provider: never
// presentation ineligibility, a disappearance, a replacement or permission for another proof or wait.
for (const source of sources) test(`${source} with a refused presentation stays terminal, creating and forgetting nothing`, async t => {
    const f = await localFixture(t, source), op = await f.open(), {driver, used} = phaseDriver(f, () => true); let reads = 0, work = 0;
    f.hooks.proof = async (operation, salt) => { reads++; return f.events.includes('human.wait') ? f.authenticated(operation, salt) : {status: 'unavailable'}; };
    f.hooks.event = async event => {if (event === 'human.wait') throw new ConnectorError('unauthorized-action');};
    try {
        await assert.rejects(new HotelRecoveryPolicy(op, driver, forbidden).run(async () => {work++;}), {code: 'unauthorized-action'});
        assert.equal(work, 0); assert.equal(humanWaits(f), 1);
        assert.equal(reads, source === 'marriott' ? 2 : 1, 'the initial proof (and Marriott\'s human-boundary proof) only');
        assert.equal(f.events.filter(event => event === 'human-tab').length, 1, 'no replacement tab');
        assert.deepEqual([used.inPlace, used.presentable, used.closed], [0, 0, []]);
    } finally {await op.close(true);}
});

// Review cea6f21 [P1]: a challenge the driver throws, or a failed saved branch, hands every command
// over to the bounded human sign-in.
for (const phase of ['initial', 'after-submission'] as const)
    test(`a ${phase} verification error enters the human sign-in`, async t => {
        const f = await localFixture(t, 'hilton'), op = await f.open(); let proofs = 0;
        f.hooks.proof = async (operation, salt) => {
            if (phase === 'after-submission' && ++proofs === 1) return {status: 'signed-out'};
            if (!f.events.includes('human.wait')) throw new HotelError('VERIFICATION_REQUIRED');
            return f.authenticated(operation, salt);
        };
        const c = credentialFixture(f);
        try {
            await new HotelRecoveryPolicy(op, f.driver, c.credentials).run(async () => {});
            assert.equal(humanWaits(f), 1);
            assert.equal(c.invokes(), phase === 'after-submission' ? 1 : 0, 'a challenge is never saved eligibility');
            assert.equal(!!record(f), phase === 'after-submission');
        } finally {await op.close(true);}
    });
test('an invoke-stage receipt-invalid continues to the human sign-in, keeping the record', async t => {
    const f = await localFixture(t, 'hilton'), op = await f.open(); let invokes = 0;
    f.hooks.proof = signedInAfterHuman(f);
    const credentials: CredentialRecovery = {...forbidden, invoke: async () => {invokes++; throw new ConnectorError('receipt-invalid');}};
    try { await new HotelRecoveryPolicy(op, f.driver, credentials).run(async () => {}); assert.equal(humanWaits(f), 1); assert.equal(invokes, 1); assert.ok(record(f)); }
    finally {await op.close(true);}
});
test('the real sealed adapter: an accessor-invalid result continues to the human sign-in with the record preserved', async t => {
    const {connectorCredentials} = await import('../src/credentials.js');
    const {paired} = await import('../../credential-worker/test/fixtures/hotel-channel.js');
    const {fileIdentityStore} = await import('../../credential-worker/src/hotel-credential-channel/store.js');
    const f = await localFixture(t, 'hilton'), op = await f.open(), p = await paired(f.discovery.installationId);
    const pinDirectory = path.join(f.root, 'pins'); fs.mkdirSync(pinDirectory, {mode: 0o700});
    const store = fileIdentityStore(pinDirectory); await store.writeIdentity(p.w.local); await store.writePin(p.worker.pin!);
    let invokes = 0;
    f.hooks.proof = signedInAfterHuman(f);
    const credentials = await connectorCredentials({operation: op, directory: f.directory, pinDirectory, document: async () => ({kind: 'document', id: randomHex()}), invokeAccessor: async () => {invokes++; return 'accessor-invalid';}});
    try { await new HotelRecoveryPolicy(op, f.driver, credentials).run(async () => {}); }
    finally {await op.close(true);}
    assert.equal(invokes, 1); assert.equal(humanWaits(f), 1); assert.ok(record(f));
});

// Review cea6f21 [P2]: an accepted receipt with an unknown mechanical outcome goes directly to the
// human sign-in; no automatic observation in between can erase that boundary.
test('an unknown signed receipt goes directly to the human sign-in, never a proof first', async t => {
    const f = await localFixture(t, 'hilton'), op = await f.open(); let reads = 0, work = 0;
    f.hooks.proof = async (operation, salt) => ++reads === 1 ? {status: 'signed-out'} : f.authenticated(operation, salt);
    const c = credentialFixture(f, {modify: r => ({...r, mechanical: 'unknown'})});
    try {
        await new HotelRecoveryPolicy(op, f.driver, c.credentials).run(async () => {work++;});
        assert.equal(work, 1); assert.equal(humanWaits(f), 1); assert.equal(reads, 3, 'initial, post-wait and final proofs only');
        assert.ok(f.events.indexOf('human.wait') < f.events.lastIndexOf('proof'));
        assert.equal(c.invokes(), 1); assert.equal(record(f)?.attemptId, c.ticket().ticket.id);
    } finally {await op.close(true);}
});

test('terminal provider refusal is not converted into human fallback', async t => {
    const f = await localFixture(t, 'ihg'), op = await f.open();
    f.hooks.proof = async () => { throw new HotelError('ACCESS_DENIED'); };
    try { await assert.rejects(new HotelRecoveryPolicy(op, f.driver, undefined).run(async () => assert.fail()), {code: 'ACCESS_DENIED'}); }
    finally { await op.close(true); }
    assert.equal(humanWaits(f), 0);
});

test('a failed auth sequence is latched for later stays in the same invocation', async t => {
    const f = await localFixture(t, 'hilton'); windowClock(t, f);
    const invocation = new InvocationAuth(), first = await f.open();
    f.hooks.proof = async () => ({status: 'unavailable'});
    let failure: unknown;
    try { failure = await new HotelRecoveryPolicy(first, f.driver, undefined, invocation).run(async () => assert.fail()).catch(error => error); }
    finally { await first.close(true); }
    assert.ok(failure instanceof HotelError || failure instanceof ConnectorError); assert.equal(humanWaits(f), 1);
    const second = await f.open();
    try { await assert.rejects(new HotelRecoveryPolicy(second, f.driver, undefined, invocation).run(async () => assert.fail()), error => error === failure); }
    finally { await second.close(true); }
    assert.equal(humanWaits(f), 1);
});

// F1: an auth-stage network or site error at the initial proof is latched like any other
// failed sequence, under a shared search and under exclusive authentication alike.
for (const purpose of ['search', 'authentication'] as const) for (const code of ['NETWORK_ERROR', 'SITE_CHANGED'] as const)
    test(`an initial-proof ${code} under ${purpose} is latched: the next stay stops with the same error and no proof`, async t => {
        const f = await localFixture(t, 'ihg'), invocation = new InvocationAuth(), first = await f.open({purpose});
        let proofs = 0;
        f.hooks.proof = async (operation, salt) => ++proofs === 1 ? (() => { throw new HotelError(code); })() : f.authenticated(operation, salt);
        let failure: unknown;
        try { failure = await new HotelRecoveryPolicy(first, f.driver, undefined, invocation).run(async () => assert.fail()).catch(error => error); }
        finally { await first.close(true); }
        assert.ok(failure instanceof HotelError); assert.equal(failure.code, code);
        const second = await f.open();
        try { await assert.rejects(new HotelRecoveryPolicy(second, f.driver, undefined, invocation).run(async () => assert.fail()), error => error === failure); }
        finally { await second.close(true); }
        assert.equal(proofs, 1); assert.equal(humanWaits(f), 0); assert.equal(record(f), undefined);
    });

// F5: once the one human fallback is spent no layer remains; the target stops with the fixed
// outcome of the fresh evidence that needed recovery, never a malformed-response class.
for (const [evidence, code] of [['signed-out', 'SIGNED_OUT'], ['unavailable', 'SESSION_UNKNOWN'], ['challenge', 'VERIFICATION_REQUIRED']] as const)
    test(`a spent human slot stops a later ${evidence} stay with ${code}, and that outcome is latched`, async t => {
        const f = await localFixture(t, 'ihg'), invocation = new InvocationAuth(), first = await f.open(); let stay = 1;
        f.hooks.proof = async (operation, salt) => {
            if (stay === 1) return f.events.includes('human.wait') ? f.authenticated(operation, salt) : {status: 'unavailable'};
            if (evidence === 'challenge') throw new HotelError('VERIFICATION_REQUIRED');
            return {status: evidence};
        };
        try { await new HotelRecoveryPolicy(first, f.driver, undefined, invocation).run(async () => undefined); }
        finally { await first.close(); }
        assert.equal(humanWaits(f), 1);
        stay = 2;
        const saved = credentialFixture(f), second = await f.open();
        let failure: unknown;
        try { failure = await new HotelRecoveryPolicy(second, f.driver, saved.credentials, invocation).run(async () => assert.fail()).catch(error => error); }
        finally { await second.close(true); }
        assert.ok(failure instanceof HotelError); assert.equal(failure.code, code);
        assert.equal(saved.invokes(), 0, 'entering the human layer closed the saved layer'); assert.equal(saved.prepared(), 0, 'no worker check or credential document');
        assert.equal(humanWaits(f), 1); assert.equal(record(f), undefined);
        const third = await f.open();
        try { await assert.rejects(new HotelRecoveryPolicy(third, f.driver, saved.credentials, invocation).run(async () => assert.fail()), error => error === failure); }
        finally { await third.close(true); }
    });

// N1: the one human phase. Fixtures support the implementation only; they prove no live sign-in.
test('the human phase keeps one fixed window across waits, a disappearance, its replacement and the proofs, with one notice, slot, saved attempt and work', async t => {
    const f = await localFixture(t, 'hilton'); windowClock(t, f);
    const {driver, used} = phaseDriver(f, () => true), s = scriptedWaits(f, ['completed', 'closed', 'completed']);
    const invocation = new InvocationAuth(), op = await f.open({connect: s.connect}), c = credentialFixture(f, {outcome: 'vault-locked'});
    let notices = 0, work = 0, deadlineBefore = 0;
    // The fixture's waits and proofs settle within microtasks, so no simulated time would pass in the
    // phase; each wait stands for 5 s of the person's time (well inside every page and window bound).
    const clock = f.hooks.event, personMs = 5000;
    f.hooks.event = async (event, params) => {
        if (event === 'human-tab' && !deadlineBefore) deadlineBefore = op.deadline;
        if (event === 'human.wait') t.mock.timers.tick(personMs);
        await clock?.(event, params);
    };
    // Signed out until the second in-place proof (after the replacement's wait), then signed in.
    f.hooks.proof = async (operation, salt) => !f.events.includes('human.wait') || used.inPlace === 1 ? {status: 'signed-out'} : f.authenticated(operation, salt);
    try {
        await new HotelRecoveryPolicy(op, driver, c.credentials, invocation, () => notices++).run(async () => {work++;});
        assert.deepEqual([notices, work, c.invokes(), humanWaits(f)], [1, 1, 1, 3], 'one notice, one work run, one saved attempt; three waits in the one phase');
        const [a, b] = [s.waits[0]!.tab, s.waits[2]!.tab];
        assert.deepEqual(s.waits.map(wait => wait.tab), [a, a, b]); assert.notEqual(a, b);
        assert.deepEqual(new Set(s.waits.map(wait => wait.deadline)), new Set([op.humanWindowEnd]), 'every wait carries the one fixed end');
        assert.deepEqual(used.closed, [a], 'only the disappeared handle is forgotten');
        assert.equal(f.events.filter(event => event === 'human-tab').length, 2, 'the replacement comes from the existing preparation');
        assert.deepEqual([used.inPlace, used.presentable], [2, 1], 'in-place proofs only; presentation observed once, after the signed-out proof');
        assert.ok(op.humanMs >= 3 * personMs, 'the person\'s time in all three waits counts as human time');
        assert.equal(op.deadline, deadlineBefore + op.humanMs, 'the working clock stood still for the whole phase');
    } finally {await op.close();}
    await noLayerLeft(f, invocation, c);
});

for (const late of [false, true]) test(`a sign-in that never ${late ? 'authenticates in time' : 'authenticates'} ends as LOGIN_TIMEOUT at the window's actual end`, async t => {
    const f = await localFixture(t, 'hilton'); windowClock(t, f);
    const {driver, used} = phaseDriver(f), op = await f.open(), proofsAt: number[] = [];
    let work = 0, notices = 0;
    f.hooks.proof = async (operation, salt) => {
        if (!f.events.includes('human.wait')) return {status: 'signed-out'};
        proofsAt.push(Date.now());
        if (!late) return {status: 'signed-out'};
        // The positive result arrives only after the window's end: never accepted.
        t.mock.timers.tick(op.humanWindowEnd! - Date.now() + 1);
        return f.authenticated(operation, salt);
    };
    try {
        await assert.rejects(new HotelRecoveryPolicy(op, driver, undefined, new InvocationAuth(), () => notices++).run(async () => {work++;}), {code: 'LOGIN_TIMEOUT'});
        const end = op.humanWindowEnd!;
        assert.ok(Date.now() >= end, 'never before the end');
        assert.deepEqual([work, notices, humanWaits(f)], [0, 1, 1]);
        assert.ok(proofsAt.every(at => at < end), 'no proof starts after the end');
        if (late) assert.equal(used.inPlace, 1);
        else assert.ok(proofsAt.at(-1)! > end - 30000 && used.inPlace > 1, 'in-place proofs continued until the end, never an early stop');
    } finally {await op.close(true);}
});

test('a full stability gap that no longer fits the window retires its proof; LOGIN_TIMEOUT comes only at the actual end', async t => {
    const f = await localFixture(t, 'hilton'); windowClock(t, f);
    const {driver} = phaseDriver(f), op = await f.open(), gapMs = 6000;
    let holds = 0, stoppedAt = 0;
    const loginTimeout = op.loginTimeout.bind(op);
    op.loginTimeout = () => { stoppedAt = Date.now(); return loginTimeout(); };
    f.hooks.proof = async () => {
        const end = op.humanWindowEnd;
        if (f.events.includes('human.wait') && end !== undefined && end - Date.now() <= gapMs) {
            holds++;
            // The provider's full identity gap, as its proofs take it: never shortened.
            await currentPage()!.hold(gapMs, (ms, signal) => new Promise<void>(resolve => { const timer = setTimeout(resolve, ms); signal.addEventListener('abort', () => clearTimeout(timer), {once: true}); }), op.signal);
        }
        return {status: 'signed-out'};
    };
    try {
        await assert.rejects(new HotelRecoveryPolicy(op, driver, undefined, new InvocationAuth()).run(async () => assert.fail()), {code: 'LOGIN_TIMEOUT'});
        assert.ok(holds >= 1, 'a proof needed a full gap longer than the window had left');
        assert.ok(stoppedAt >= op.humanWindowEnd!, 'stopped at the window\'s actual end, never a gap early');
        assert.equal(humanWaits(f), 1);
    } finally {await op.close(true);}
});

test('a caller abort while a step retired at the window\'s end unwinds keeps its own outcome, never LOGIN_TIMEOUT', async t => {
    const f = await localFixture(t, 'hilton'); windowClock(t, f);
    const controller = new AbortController(), {driver} = phaseDriver(f), op = await f.open({signal: controller.signal});
    // The person takes most of the window: the in-place proof starts with 15 s left, so the window's end
    // (not the step's own 20 s) governs that step.
    const clock = f.hooks.event;
    f.hooks.event = async (event, params) => { if (event === 'human.wait') t.mock.timers.tick(humanLoginWindowMs - 15000); await clock?.(event, params); };
    f.hooks.proof = async () => {
        if (!f.events.includes('human.wait')) return {status: 'signed-out'};
        // The proof is still pending when the window's end retires its step; the caller aborts during
        // that unwind, before the phase reaches its expiry handling with the window already elapsed.
        setImmediate(() => controller.abort());
        t.mock.timers.tick(op.humanWindowEnd! - Date.now());
        return new Promise<never>(() => {});
    };
    try {
        const error = await rejection(new HotelRecoveryPolicy(op, driver, undefined).run(async () => assert.fail()));
        assert.equal((error as {code?: string}).code, 'cancelled', String(error));
        assert.equal(humanWaits(f), 1);
    } finally {await op.close(true);}
});

test('only the in-place proof\'s own pending page end is "no answer yet": another page timeout ends the phase with its own outcome', async t => {
    const f = await localFixture(t, 'hilton'); windowClock(t, f);
    const {driver, used} = phaseDriver(f), op = await f.open();
    f.hooks.proof = async () => {
        if (!f.events.includes('human.wait')) return {status: 'signed-out'};
        throw new HotelError('HOTEL_PAGE_TIMEOUT', 'page-search-load-timeout');
    };
    try {
        const error = await rejection(new HotelRecoveryPolicy(op, driver, undefined).run(async () => assert.fail()));
        assert.ok(error instanceof HotelError); assert.deepEqual([error.code, error.step], ['HOTEL_PAGE_TIMEOUT', 'page-search-load-timeout']);
        assert.ok(Date.now() < op.humanWindowEnd!, 'the phase ended at once, not at the window\'s end');
        assert.deepEqual([humanWaits(f), used.inPlace], [1, 1], 'no further proof or wait');
    } finally {await op.close(true);}
});

for (const fault of ['abort', 'ACCESS_DENIED', 'ownership-mismatch', 'cleanup-unconfirmed'] as const)
    test(`a ${fault} inside the human phase ends it with its own outcome, never a timeout or a retry`, async t => {
        const f = await localFixture(t, 'ihg'), controller = new AbortController(), op = await f.open({signal: controller.signal});
        const {driver, used} = phaseDriver(f, () => true);
        let work = 0;
        f.hooks.proof = async () => {
            if (!f.events.includes('human.wait')) return {status: 'signed-out'};
            if (fault === 'abort') { controller.abort(); return {status: 'signed-out'}; }
            throw fault === 'ACCESS_DENIED' ? new HotelError('ACCESS_DENIED') : new ConnectorError(fault);
        };
        try {
            const error = await rejection(new HotelRecoveryPolicy(op, driver, undefined).run(async () => {work++;}));
            assert.equal((error as {code?: string}).code, fault === 'abort' ? 'cancelled' : fault);
            assert.deepEqual([work, humanWaits(f), used.inPlace, used.closed.length], [0, 1, 1, 0], 'no further wait, proof or replacement');
        } finally {await op.close(true);}
    });
