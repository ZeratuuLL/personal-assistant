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
type Proof = (op: LocalHotelOperation, salt: string, stay: number) => Promise<AccountObservation> | AccountObservation;

/** A sealed-channel double with a real receipt consumer: one signed receipt per dispatch. */
function sealed(options: {modify?: (receipt: SubmissionReceipt) => unknown} = {}) {
    let invokes = 0, receipt: unknown, taken = false;
    const credentials = async (): Promise<CredentialRecovery> => ({
        receipts: new ReceiptConsumer({workerKeyId: 'worker', connectorKeyId: 'connector', verify: async () => true, take: async () => { if (taken) return undefined; taken = true; return receipt; }}),
        async invoke(ticket: CredentialTicket) {
            invokes++; taken = false;
            receipt = (options.modify ?? (r => r))({version: 1, receiptId: '8'.repeat(32), owner: ticket.owner, provider: ticket.provider, actionId: ticket.actionId, ticketId: ticket.ticket.id,
                workerKeyId: 'worker', connectorKeyId: 'connector', completedAt: Date.now(), mechanical: 'submitted', workerStatus: 'failed', signature: 'fixture-signature'});
            return 'dispatched';
        },
    });
    return {credentials, invokes: () => invokes};
}

/** The comparison's search seam driving the real connector run for each stay. */
function harness(f: Fixture, proof: Proof, options: {work?: (query: HotelQuery, stay: number) => Promise<void>; modify?: (receipt: SubmissionReceipt) => unknown; signal?: AbortSignal} = {}) {
    const s = sealed({modify: options.modify}), notices: string[] = [];
    let stay = 0;
    f.hooks.proof = async (op, salt) => proof(op, salt, stay);
    const search = async (query: HotelQuery, criteria: Parameters<typeof compareHotels>[1] & {invocation?: import('../src/connector/recovery.js').InvocationAuth} = {}) => {
        const index = ++stay;
        return runWork({source: query.source, profile: query.profile, action: 'search', methods: ['human.wait'], driver: f.driver, signal: options.signal, onHumanLogin: message => notices.push(message),
            seams: {assertWorker: () => undefined, sessions: f.sessions, connect: f.connect, credentials: s.credentials}, invocation: criteria.invocation},
        async () => { await options.work?.(query, index); return resultFixture(query); });
    };
    return {search: search as never, invokes: s.invokes, notices, stays: () => stay};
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
