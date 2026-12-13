import assert from 'node:assert/strict';
import test from 'node:test';
import type {CredentialTicket, SubmissionReceipt} from '../../browser-extension/src/hotel/connector/pairing.js';
import type {CredentialRecovery} from '../src/connector/recovery.js';
import {ReceiptConsumer} from '../src/connector/receipts.js';
import {HotelError} from '../src/errors.js';
import {runWork} from '../src/providers/connector-run.js';
import type {AccountObservation} from '../src/connector/recovery.js';
import {humanLoginWindowMs, type LocalHotelOperation} from '../src/connector/operation.js';
import {localFixture, simulatedWindow} from './fixtures/connector-operation.js';
import {runLayer, type Section} from '../src/layers/dispatch.js';
import type {LayerReader} from '../src/layers/reader.js';
import {searchQueries} from '../src/layers/request.js';

// The real composition boundary (auth/merged.md §5 and §8.3): one flexible-date search, several
// stays for one provider/profile, each stay a fresh runWork -> runConnector -> policy instance.
// Only the command's per-provider InvocationAuth links them.

type Fixture = Awaited<ReturnType<typeof localFixture>>;
/** `session.signedIn` models the profile's Chrome session: a saved submission or a completed
 * human wait signs it in (unless the case says otherwise); a case may sign it out per stay. */
type Session = {signedIn: boolean};
type Proof = (op: LocalHotelOperation, salt: string, stay: number, session: Session) => Promise<AccountObservation> | AccountObservation;

/** A sealed-channel double with a real receipt consumer: one signed receipt per dispatch. */
function sealed(options: {modify?: (receipt: SubmissionReceipt) => unknown; onInvoke?: () => void} = {}) {
    let invokes = 0, receipt: unknown, taken = false;
    const credentials = async (): Promise<CredentialRecovery> => ({
        receipts: new ReceiptConsumer({take: async () => { if (taken) return undefined; taken = true; return receipt; }}),
        async invoke(ticket: CredentialTicket) {
            invokes++; taken = false; options.onInvoke?.();
            receipt = (options.modify ?? (r => r))({version: 1, receiptId: '8'.repeat(32), owner: ticket.owner, provider: ticket.provider, actionId: ticket.actionId, ticketId: ticket.ticket.id,
                workerKeyId: 'worker', connectorKeyId: 'connector', completedAt: Date.now(), mechanical: 'submitted', workerStatus: 'failed', signature: 'fixture-signature'});
            return 'dispatched';
        },
    });
    return {credentials, invokes: () => invokes};
}

/** A provider reader whose search drives the real connector run for each stay (a fresh driver
 * object per operation, as the provider readers create). */
function harness(f: Fixture, proof: Proof, options: {modify?: (receipt: SubmissionReceipt) => unknown; signal?: AbortSignal;
    savedSignsIn?: boolean; humanSignsIn?: boolean; event?: (event: string, stay: number) => Promise<void> | void} = {}) {
    const session: Session = {signedIn: false};
    const s = sealed({modify: options.modify, onInvoke: () => { if (options.savedSignsIn !== false) session.signedIn = true; }}), notices: string[] = [];
    let stay = 0;
    f.hooks.proof = async (op, salt) => proof(op, salt, stay, session);
    f.hooks.event = async event => { if (event === 'human.wait' && options.humanSignsIn !== false) session.signedIn = true; await options.event?.(event, stay); };
    const reader = {search: async (input: {profile: string}, context: {invocation?: import('../src/connector/recovery.js').InvocationAuth}) => {
        ++stay;
        return runWork({source: f.source, profile: input.profile, methods: ['human.wait'], driver: () => ({...f.driver}), signal: options.signal, onHumanLogin: message => notices.push(message),
            seams: {assertWorker: () => undefined, sessions: f.sessions, connect: f.connect, credentials: s.credentials}, invocation: context.invocation},
        async () => ({hotels: [], coverage: 'synthetic'}));
    }} as unknown as LayerReader;
    return {reader, invokes: s.invokes, notices, stays: () => stay, session};
}
/** One flexible-date search (three stays) for each named provider, each with its own reader. */
const searchStays = (f: Fixture, readers: Partial<Record<'ihg' | 'marriott', LayerReader>>) => runLayer({command: 'search', targets: (Object.keys(readers) as ('ihg' | 'marriott')[]).map(source => ({source, profile: 'personal'})),
    queries: searchQueries({destination: 'Miami', adults: '1', payments: 'cash', arrivalFrom: '2099-11-23', arrivalThrough: '2099-11-25', nights: 2})}, {sessions: f.sessions, readers: source => readers[source as 'ihg' | 'marriott']!});
const statuses = (sections: Section[]) => sections.flatMap(section => [...section.parts.map(() => 'success'), ...section.failure ? [section.failure.code] : [], ...section.notRun.map(() => `not-run:${section.failure!.code}`)]);
const count = (f: Fixture, name: string) => f.events.filter(event => event === name).length;

// F1: an authentication-stage network/site failure at the initial proof ends the provider's part of
// the command: later stays are not run, so no second sign-in sequence starts.
for (const source of ['ihg', 'marriott'] as const) for (const code of ['NETWORK_ERROR', 'SITE_CHANGED'] as const)
    test(`${source}: an auth-stage ${code} at the initial proof ends that provider's later stays`, async t => {
        const f = await localFixture(t, source);
        const h = harness(f, (op, salt, stay) => { if (stay === 1) throw new HotelError(code); return f.authenticated(op, salt); });
        const result = await searchStays(f, {[source]: h.reader});
        assert.deepEqual(statuses(result), [code, `not-run:${code}`, `not-run:${code}`]);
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
        const result = await searchStays(f, {[source]: h.reader});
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
        const result = await searchStays(f, {[source]: h.reader});
        assert.deepEqual(statuses(result), ['success', 'SIGNED_OUT', 'not-run:SIGNED_OUT']);
        assert.equal(h.invokes(), 0, 'entering the human layer closed the saved layer');
        assert.equal(count(f, 'human.wait'), 1);
    });

    test(`${source}: a failed recovery sequence stops every later stay with no second sequence`, async t => {
        // The sign-in is never completed: the one human phase runs to its window's actual end, in simulated time.
        const f = await localFixture(t, source), clock = simulatedWindow(t);
        let proofsBeforeWait = -1;
        const h = harness(f, () => ({status: 'signed-out'}), {savedSignsIn: false, humanSignsIn: false, event: event => {
            if (event !== 'human.wait') return;
            clock.human();
            if (proofsBeforeWait < 0) proofsBeforeWait = count(f, 'proof');
        }});
        const result = await searchStays(f, {[source]: h.reader});
        assert.deepEqual(statuses(result), ['LOGIN_TIMEOUT', 'not-run:LOGIN_TIMEOUT', 'not-run:LOGIN_TIMEOUT']);
        assert.equal(h.invokes(), 1); assert.equal(count(f, 'human.wait'), 1);
        assert.equal(proofsBeforeWait, source === 'marriott' ? 4 : 3, 'shared, exclusive and post-submit proofs; Marriott also proves at the human boundary');
        assert.ok(count(f, 'proof') > proofsBeforeWait, 'in-place proofs follow the wait until the window ends');
        assert.equal(count(f, 'admission'), 2);
    });
}

const invalidReceipts: Record<string, (receipt: SubmissionReceipt) => unknown> = {missing: () => undefined, unknown: r => ({...r, mechanical: 'unknown'})};
for (const [fault, modify] of Object.entries(invalidReceipts))
    test(`ihg: a ${fault} receipt reaches the human step once; a later sign-out has no layer left`, async t => {
        const f = await localFixture(t, 'ihg');
        let last = 0;
        const h = harness(f, (op, salt, stay, session) => { if (stay !== last) { last = stay; if (stay > 1) session.signedIn = false; } return signedOutEachStay(op, salt, stay, session); },
            {modify, savedSignsIn: false});
        const result = await searchStays(f, {ihg: h.reader});
        assert.deepEqual(statuses(result), ['success', 'SIGNED_OUT', 'not-run:SIGNED_OUT']);
        assert.equal(h.invokes(), 1, 'never resubmitted'); assert.equal(count(f, 'human.wait'), 1); assert.equal(h.notices.length, 1);
    });

// Human lifecycle failures stay terminal across stays: the latched outcome stops a later stay
// before admission even when called outside the command's own stop.
for (const [fault, code] of [['human-timeout', 'LOGIN_TIMEOUT'], ['cancel', 'LOGIN_CANCELLED'], ['cleanup', 'HOTEL_CLEANUP_FAILED']] as const)
    test(`marriott: human ${fault} stays terminal for the invocation, with no second wait`, async t => {
        const f = await localFixture(t, 'marriott'), controller = new AbortController();
        const {ConnectorError} = await import('../src/connector/client.js');
        const {InvocationAuth} = await import('../src/connector/recovery.js');
        // The window's actual expiry, in simulated time: the wait is still outstanding when its end passes.
        if (fault === 'human-timeout') simulatedWindow(t);
        const expired = () => { t.mock.timers.tick(humanLoginWindowMs); return new ConnectorError('timeout'); };
        const h = harness(f, (op, salt, _stay, session) => session.signedIn ? f.authenticated(op, salt) : {status: 'unavailable'}, {signal: controller.signal, event: (event, stay) => {
            if (stay !== 1) return;
            if (event === 'human.wait' && fault === 'human-timeout') throw expired();
            if (event === 'human.wait' && fault === 'cancel') controller.abort();
            if (event === 'settle' && fault === 'cleanup') throw new ConnectorError('cleanup-unconfirmed');
        }});
        const result = await searchStays(f, {marriott: h.reader});
        assert.deepEqual(statuses(result), [code, `not-run:${code}`, `not-run:${code}`]);
        assert.equal(count(f, 'human.wait'), 1); assert.equal(h.invokes(), 0);
        // The same latch, driven directly through two connector runs sharing one budget.
        const g = await localFixture(t, 'marriott'), direct = new AbortController(), invocation = new InvocationAuth();
        const d = harness(g, (op, salt, _stay, session) => session.signedIn ? g.authenticated(op, salt) : {status: 'unavailable'}, {signal: direct.signal, event: (event, stay) => {
            if (stay !== 1) return;
            if (event === 'human.wait' && fault === 'human-timeout') throw expired();
            if (event === 'human.wait' && fault === 'cancel') direct.abort();
            if (event === 'settle' && fault === 'cleanup') throw new ConnectorError('cleanup-unconfirmed');
        }});
        const search = (context: {invocation: InstanceType<typeof InvocationAuth>}) => d.reader.search({profile: 'personal'} as never, context);
        const first = await search({invocation}).then(() => assert.fail(), (error: unknown) => error as HotelError);
        assert.equal(first.code, code);
        const admissions = count(g, 'admission');
        const second = await search({invocation}).then(() => assert.fail(), (error: unknown) => error as HotelError);
        assert.equal(second.code, code);
        assert.equal(count(g, 'admission'), admissions, 'the latched target opens no operation'); assert.equal(count(g, 'human.wait'), 1);
    });

test('independent providers keep independent budgets in one command', async t => {
    const ihg = await localFixture(t, 'ihg'), marriott = await localFixture(t, 'marriott');
    const proof: Proof = (op, salt, stay, session) => signedOutEachStay(op, salt, stay, session);
    const a = harness(ihg, proof), b = harness(marriott, proof);
    const result = await searchStays(ihg, {ihg: a.reader, marriott: b.reader});
    assert.deepEqual(statuses(result), ['success', 'success', 'success', 'success', 'success', 'success']);
    assert.equal(a.invokes(), 1); assert.equal(b.invokes(), 1);
    assert.equal(count(ihg, 'human.wait') + count(marriott, 'human.wait'), 0);
});

