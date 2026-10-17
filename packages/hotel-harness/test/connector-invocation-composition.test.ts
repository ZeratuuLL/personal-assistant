import assert from 'node:assert/strict';
import test from 'node:test';
import type {CredentialTicket, SubmissionReceipt} from '../../browser-extension/src/hotel/connector/pairing.js';
import {compareHotels, type HotelComparisonRequest, type HotelComparisonResult} from '../src/comparison.js';
import type {CredentialRecovery} from '../src/connector/recovery.js';
import {ReceiptConsumer} from '../src/connector/receipts.js';
import {HotelError} from '../src/errors.js';
import {runWork} from '../src/providers/connector-run.js';
import type {AccountObservation} from '../src/connector/recovery.js';
import type {LocalHotelOperation} from '../src/connector/operation.js';
import type {HotelQuery} from '../src/types.js';
import {localFixture} from './fixtures/connector-operation.js';
import {resultFixture} from './fixtures/result.js';

// The real composition boundary (auth/merged.md §5 and §8.3): one top-level comparison, several
// stays for one provider/profile, each stay a fresh runWork -> runConnector -> policy instance.
// Only the comparison's per-target InvocationAuth links them.

type Fixture = Awaited<ReturnType<typeof localFixture>>;
/** `session.signedIn` models the profile's Chrome session: a saved submission or a completed
 * human wait signs it in (unless the case says otherwise); a case may sign it out per stay. */
type Session = {signedIn: boolean};
type Proof = (op: LocalHotelOperation, salt: string, stay: number, session: Session) => Promise<AccountObservation> | AccountObservation;

/** A sealed-channel double with a real receipt consumer: one signed receipt per dispatch. */
function sealed(options: {modify?: (receipt: SubmissionReceipt) => unknown; onInvoke?: () => void} = {}) {
    let invokes = 0, receipt: unknown, taken = false;
    const credentials = async (): Promise<CredentialRecovery> => ({
        receipts: new ReceiptConsumer({workerKeyId: 'worker', connectorKeyId: 'connector', verify: async () => true, take: async () => { if (taken) return undefined; taken = true; return receipt; }}),
        async invoke(ticket: CredentialTicket) {
            invokes++; taken = false; options.onInvoke?.();
            receipt = (options.modify ?? (r => r))({version: 1, receiptId: '8'.repeat(32), owner: ticket.owner, provider: ticket.provider, actionId: ticket.actionId, ticketId: ticket.ticket.id,
                workerKeyId: 'worker', connectorKeyId: 'connector', completedAt: Date.now(), mechanical: 'submitted', workerStatus: 'failed', signature: 'fixture-signature'});
            return 'dispatched';
        },
    });
    return {credentials, invokes: () => invokes};
}

/** The comparison's search seam driving the real connector run for each stay (a fresh driver
 * object per operation, as the provider adapters create). */
function harness(f: Fixture, proof: Proof, options: {work?: (query: HotelQuery, stay: number) => Promise<void>; modify?: (receipt: SubmissionReceipt) => unknown; signal?: AbortSignal;
    savedSignsIn?: boolean; humanSignsIn?: boolean; event?: (event: string, stay: number) => Promise<void> | void} = {}) {
    const session: Session = {signedIn: false};
    const s = sealed({modify: options.modify, onInvoke: () => { if (options.savedSignsIn !== false) session.signedIn = true; }}), notices: string[] = [];
    let stay = 0;
    f.hooks.proof = async (op, salt) => proof(op, salt, stay, session);
    f.hooks.event = async event => { if (event === 'human.wait' && options.humanSignsIn !== false) session.signedIn = true; await options.event?.(event, stay); };
    const search = async (query: HotelQuery, criteria: Parameters<typeof compareHotels>[1] & {invocation?: import('../src/connector/recovery.js').InvocationAuth} = {}) => {
        const index = ++stay;
        return runWork({source: query.source, profile: query.profile, action: 'search', methods: ['human.wait'], driver: () => ({...f.driver}), signal: options.signal, onHumanLogin: message => notices.push(message),
            seams: {assertWorker: () => undefined, sessions: f.sessions, connect: f.connect, credentials: s.credentials}, invocation: criteria.invocation},
        async () => { await options.work?.(query, index); return resultFixture(query); });
    };
    return {search: search as unknown as NonNullable<Parameters<typeof compareHotels>[2]>, invokes: s.invokes, notices, stays: () => stay, session};
}
const request = (source: 'ihg' | 'marriott'): HotelComparisonRequest => ({targets: [{source, profile: 'personal'}], destination: 'Miami', occupancy: [{adults: 1, childAges: []}], currency: 'USD', payments: ['cash'],
    stays: {arrivalFrom: '2099-11-23', arrivalThrough: '2099-11-25', nights: 2}});
const statuses = (result: HotelComparisonResult) => result.outcomes.map(outcome => outcome.status === 'error' ? outcome.error.code : outcome.status === 'not-run' ? `not-run:${outcome.reason.code}` : outcome.status);
const count = (f: Fixture, name: string) => f.events.filter(event => event === name).length;

// F1: an authentication-stage network/site failure at the initial proof is latched. Later stays
// for that target stop with the stored outcome before any admission: no second sign-in sequence.
for (const source of ['ihg', 'marriott'] as const) for (const code of ['NETWORK_ERROR', 'SITE_CHANGED'] as const)
    test(`${source}: an auth-stage ${code} at the initial proof stops every later stay with the same outcome`, async t => {
        const f = await localFixture(t, source);
        const h = harness(f, (op, salt, stay) => { if (stay === 1) throw new HotelError(code); return f.authenticated(op, salt); });
        const result = await compareHotels(request(source), {}, h.search);
        assert.deepEqual(statuses(result), [code, code, code]);
        assert.equal(count(f, 'proof'), 1, 'later stays run no proof');
        assert.equal(count(f, 'admission'), 1, 'later stays open no browser operation');
        assert.equal(h.invokes(), 0); assert.equal(count(f, 'human.wait'), 0); assert.deepEqual(h.notices, []);
    });

// §8.3: the budget survives composition. Each stay below is a new runWork/policy instance.
const signedOutEachStay: Proof = (op, salt, stay, session) => session.signedIn ? {status: 'authenticated', owner: op.reference.owner, capturedAt: Date.now()} : {status: 'signed-out'};

for (const source of ['ihg', 'marriott'] as const) {
    test(`${source}: a successful saved sign-in, then sign-out, uses the human layer once and never a second password`, async t => {
        const f = await localFixture(t, source);
        let last = 0;
        const h = harness(f, (op, salt, stay, session) => { if (stay !== last) { last = stay; if (stay > 1) session.signedIn = false; } return signedOutEachStay(op, salt, stay, session); });
        const result = await compareHotels(request(source), {}, h.search);
        // Stay 1: saved layer. Stay 2: signed out again, saved slot spent -> the human layer.
        // Stay 3: signed out again with no layer left -> stop with the fresh evidence.
        assert.deepEqual(statuses(result), ['success', 'success', 'SIGNED_OUT']);
        assert.equal(h.invokes(), 1, 'one saved dispatch in the whole invocation');
        assert.equal(count(f, 'human.wait'), 1); assert.equal(h.notices.length, 1);
    });

    test(`${source}: a successful human sign-in, then sign-out, closes the saved layer for the rest of the invocation`, async t => {
        const f = await localFixture(t, source);
        let last = 0;
        const h = harness(f, (op, salt, stay, session) => {
            if (stay !== last) { last = stay; session.signedIn = false; }
            if (session.signedIn) return f.authenticated(op, salt);
            return {status: stay === 1 ? 'unavailable' : 'signed-out'};
        });
        const result = await compareHotels(request(source), {}, h.search);
        assert.deepEqual(statuses(result), ['success', 'SIGNED_OUT', 'not-run:SIGNED_OUT']);
        assert.equal(h.invokes(), 0, 'entering the human layer closed the saved layer');
        assert.equal(count(f, 'human.wait'), 1);
    });

    test(`${source}: a failed recovery sequence stops every later stay with no second sequence`, async t => {
        const f = await localFixture(t, source);
        const h = harness(f, () => ({status: 'signed-out'}), {savedSignsIn: false, humanSignsIn: false});
        const result = await compareHotels(request(source), {}, h.search);
        const code = source === 'marriott' ? 'SESSION_UNKNOWN' : 'SIGNED_OUT';
        assert.deepEqual(statuses(result), [code, `not-run:${code}`, `not-run:${code}`]);
        assert.equal(h.invokes(), 1); assert.equal(count(f, 'human.wait'), 1);
        assert.equal(count(f, 'proof'), 4, 'shared proof, exclusive proof, post-submission proof, post-wait proof');
        assert.equal(count(f, 'admission'), 2);
    });

    test(`${source}: a price-work network error continues under comparison rules and keeps every spent slot`, async t => {
        const f = await localFixture(t, source);
        let last = 0;
        const h = harness(f, (op, salt, stay, session) => { if (stay !== last) { last = stay; if (stay === 3) session.signedIn = false; } return signedOutEachStay(op, salt, stay, session); },
            {work: async (_query, stay) => { if (stay === 1) throw new HotelError('NETWORK_ERROR'); }});
        const result = await compareHotels(request(source), {}, h.search);
        // Stay 1 signs in with the saved layer and its price work fails; stay 2 reuses the session;
        // stay 3 is signed out again and may only use the remaining human layer.
        assert.deepEqual(statuses(result), ['NETWORK_ERROR', 'success', 'success']);
        assert.equal(h.invokes(), 1); assert.equal(count(f, 'human.wait'), 1);
    });
}

const invalidReceipts: Record<string, (receipt: SubmissionReceipt) => unknown> = {missing: () => undefined, malformed: () => ({version: 1}), 'wrong-ticket': r => ({...r, ticketId: '9'.repeat(32)}),
    'wrong-provider': r => ({...r, provider: 'hilton'}), unknown: r => ({...r, mechanical: 'unknown'}), 'not-submitted': r => ({...r, mechanical: 'not-submitted'})};
for (const [fault, modify] of Object.entries(invalidReceipts))
    test(`ihg: a ${fault} receipt reaches the human step once; a later sign-out has no layer left`, async t => {
        const f = await localFixture(t, 'ihg');
        let last = 0;
        const h = harness(f, (op, salt, stay, session) => { if (stay !== last) { last = stay; if (stay > 1) session.signedIn = false; } return signedOutEachStay(op, salt, stay, session); },
            {modify, savedSignsIn: false});
        const result = await compareHotels(request('ihg'), {}, h.search);
        assert.deepEqual(statuses(result), ['success', 'SIGNED_OUT', 'not-run:SIGNED_OUT']);
        assert.equal(h.invokes(), 1, 'never resubmitted'); assert.equal(count(f, 'human.wait'), 1); assert.equal(h.notices.length, 1);
    });

// Human lifecycle failures stay terminal across stays: the latched outcome stops a later stay
// before admission even when called outside the comparison's own stop map.
for (const [fault, code] of [['human-timeout', 'HOTEL_SEARCH_TIMEOUT'], ['cancel', 'LOGIN_CANCELLED'], ['cleanup', 'HOTEL_CLEANUP_FAILED']] as const)
    test(`marriott: human ${fault} stays terminal for the invocation, with no second wait`, async t => {
        const f = await localFixture(t, 'marriott'), controller = new AbortController();
        const {ConnectorError} = await import('../src/connector/client.js');
        const {InvocationAuth} = await import('../src/connector/recovery.js');
        const h = harness(f, (op, salt, _stay, session) => session.signedIn ? f.authenticated(op, salt) : {status: 'unavailable'}, {signal: controller.signal, event: (event, stay) => {
            if (stay !== 1) return;
            if (event === 'human.wait' && fault === 'human-timeout') throw new ConnectorError('timeout');
            if (event === 'human.wait' && fault === 'cancel') controller.abort();
            if (event === 'settle' && fault === 'cleanup') throw new ConnectorError('cleanup-unconfirmed');
        }});
        const result = await compareHotels(request('marriott'), {}, h.search);
        assert.deepEqual(statuses(result), [code, `not-run:${code}`, `not-run:${code}`]);
        assert.equal(count(f, 'human.wait'), 1); assert.equal(h.invokes(), 0);
        // The same latch, driven directly through two connector runs sharing one budget.
        const g = await localFixture(t, 'marriott'), direct = new AbortController(), invocation = new InvocationAuth();
        const d = harness(g, (op, salt, _stay, session) => session.signedIn ? g.authenticated(op, salt) : {status: 'unavailable'}, {signal: direct.signal, event: (event, stay) => {
            if (stay !== 1) return;
            if (event === 'human.wait' && fault === 'human-timeout') throw new ConnectorError('timeout');
            if (event === 'human.wait' && fault === 'cancel') direct.abort();
            if (event === 'settle' && fault === 'cleanup') throw new ConnectorError('cleanup-unconfirmed');
        }});
        const query = {source: 'marriott', profile: 'personal', destination: 'Miami', checkIn: '2099-11-23', checkOut: '2099-11-25', occupancy: [{adults: 1, childAges: []}], currency: 'USD', payments: ['cash']} as HotelQuery;
        const search = d.search as unknown as (q: HotelQuery, o: {invocation: InstanceType<typeof InvocationAuth>}) => Promise<unknown>;
        const first = await search(query, {invocation}).then(() => assert.fail(), (error: unknown) => error as HotelError);
        assert.equal(first.code, code);
        const admissions = count(g, 'admission');
        const second = await search(query, {invocation}).then(() => assert.fail(), (error: unknown) => error as HotelError);
        assert.equal(second.code, code);
        assert.equal(count(g, 'admission'), admissions, 'the latched target opens no operation'); assert.equal(count(g, 'human.wait'), 1);
    });

test('independent targets keep independent budgets in one comparison', async t => {
    const ihg = await localFixture(t, 'ihg'), marriott = await localFixture(t, 'marriott');
    const proof: Proof = (op, salt, stay, session) => signedOutEachStay(op, salt, stay, session);
    const a = harness(ihg, proof), b = harness(marriott, proof);
    const result = await compareHotels({...request('ihg'), targets: [{source: 'ihg', profile: 'personal'}, {source: 'marriott', profile: 'personal'}]}, {},
        async (query, options) => (query.source === 'ihg' ? a.search : b.search)(query, options));
    assert.deepEqual(statuses(result), ['success', 'success', 'success', 'success', 'success', 'success']);
    assert.equal(a.invokes(), 1); assert.equal(b.invokes(), 1);
    assert.equal(count(ihg, 'human.wait') + count(marriott, 'human.wait'), 0);
});

// 2.8.1: the pre-open Hilton snapshot's admission wait is bounded by the command's own signal and
// deadline, never by a fresh default window.
test('2.8.1 a command cancelled while its pre-open Hilton snapshot waits for credential admission stops promptly', async t => {
    const {freePort, processHolder} = await import('./fixtures/credential-admission.js');
    const port = await freePort(), f = await localFixture(t, 'hilton', {port}), controller = new AbortController();
    const holder = await processHolder(port);
    try {
        assert.equal(holder.state, 'held');
        setTimeout(() => controller.abort(), 300);
        const started = Date.now();
        const run = runWork({source: 'hilton', profile: 'transport', action: 'search', methods: ['human.wait'], driver: () => ({...f.driver}), signal: controller.signal,
            seams: {assertWorker: () => undefined, sessions: f.sessions, connect: f.connect}}, async () => assert.fail('no work'));
        await assert.rejects(run);
        assert.ok(Date.now() - started < 3000, 'no fresh admission window outlives the command signal');
        assert.equal(f.events.includes('connect'), false, 'nothing opened behind the held endpoint');
    } finally {await holder.release();}
});
