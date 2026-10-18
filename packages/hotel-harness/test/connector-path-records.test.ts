// Live 2026-10-18 (Tampa run): the failure diagnostic and stderr never said why each provider's
// sign-in took its path (IHG went from its initial proofs straight to human with no credential
// preparation; Hilton's saved attempt went to human with no post-submit proof). The policy now
// records value-free path classes. Synthetic pages and isolated state only: no Chrome or Keychain.
import assert from 'node:assert/strict';
import test from 'node:test';
import type {CredentialTicket, SubmissionReceipt} from '../../browser-extension/src/hotel/connector/pairing.js';
import {ConnectorError, randomHex} from '../../browser-extension/src/hotel/connector/transport/wire.js';
import {currentPage} from '../src/connector/page-budget.js';
import {pathLines, pathRecords, recordPath, type PathRecord} from '../src/connector/path-records.js';
import {HotelRecoveryPolicy, InvocationAuth, type CredentialRecovery} from '../src/connector/recovery.js';
import {ReceiptConsumer, type ReceiptAccess} from '../src/connector/receipts.js';
import {localFixture} from './fixtures/connector-operation.js';

type Fixture = Awaited<ReturnType<typeof localFixture>>;
const strip = (records: PathRecord[]) => records.map(({provider: _p, ...rest}) => rest);

/** A sealed-channel double: one dispatch, then a signed receipt with `mechanical` and `stage`. */
function sealed(mechanical: SubmissionReceipt['mechanical'], stage?: string) {
    let receipt: unknown, taken = false, invokes = 0;
    const access: ReceiptAccess = {async take() { if (taken) return undefined; taken = true; return receipt; }};
    const receipts = new ReceiptConsumer(access);
    let last: string | undefined;
    const credentials: CredentialRecovery = {
        receipts: {consume: async (...args: Parameters<ReceiptConsumer['consume']>) => { const value = await receipts.consumeReceipt(...args); last = value.stage; return value.mechanical; }} as unknown as ReceiptConsumer,
        lastStage: () => last as never,
        async invoke(ticket: CredentialTicket) {
            invokes++;
            receipt = {version: 1, receiptId: '8'.repeat(32), owner: ticket.owner, provider: ticket.provider, actionId: ticket.actionId, ticketId: ticket.ticket.id,
                workerKeyId: 'worker', connectorKeyId: 'connector', completedAt: Date.now(), mechanical, ...stage ? {stage} : {}, workerStatus: 'failed', signature: 'fixture-signature'};
            return 'dispatched';
        }};
    return {credentials, invokes: () => invokes};
}
function session(f: Fixture) {
    let signedIn = false;
    return {signIn: () => { signedIn = true; }, prove: async (op: Parameters<typeof f.authenticated>[0], s: string) => signedIn ? f.authenticated(op, s) : {status: 'signed-out' as const}};
}

test('path records: a not-submitted saved receipt names its stage before the human layer', async t => {
    const f = await localFixture(t, 'hilton'), c = sealed('not-submitted', 'inspect-path'), s = session(f);
    f.hooks.proof = async (op, salt) => s.prove(op, salt);
    f.hooks.event = async name => { if (name === 'human.wait') s.signIn(); };
    const before = pathRecords().length, op = await f.open();
    try { assert.equal(await new HotelRecoveryPolicy(op, f.driver, c.credentials).run(async () => 'work'), 'work'); } finally { await op.close(); }
    assert.equal(c.invokes(), 1);
    assert.deepEqual(strip(pathRecords().slice(before)), [
        {purpose: 'authentication', step: 'proof', kind: 'initial-proof', verdict: 'signed-out', reason: 'saved-eligible'},
        {purpose: 'authentication', step: 'saved', outcome: 'not-submitted', stage: 'inspect-path'},
        {purpose: 'authentication', step: 'human', reason: 'LOGIN_UNCONFIRMED'},
        {purpose: 'authentication', step: 'proof', kind: 'post-human', verdict: 'authenticated', reason: 'session'},
        {purpose: 'authentication', step: 'proof', kind: 'final-proof', verdict: 'authenticated', reason: 'session'},
    ]);
    assert.ok(pathLines().some(line => line.startsWith('hotel-auth-path hilton: ') && line.includes('saved not-submitted (stage inspect-path); human LOGIN_UNCONFIRMED')));
});

test('Hilton (live 2026-10-18): an unknown receipt at stage observe (the click ran, the page left) gets the post-submit proof, which reads the sign-in as authenticated', async t => {
    const f = await localFixture(t, 'hilton'), c = sealed('unknown', 'observe'), s = session(f);
    let dispatched = false;
    f.hooks.proof = async (op, salt) => { if (dispatched) s.signIn(); return s.prove(op, salt); };
    const invoke = c.credentials.invoke.bind(c.credentials);
    c.credentials.invoke = async (...args) => { const value = await invoke(...args); dispatched = true; return value; };
    const before = pathRecords().length, op = await f.open();
    try { assert.equal(await new HotelRecoveryPolicy(op, f.driver, c.credentials).run(async () => 'work'), 'work'); } finally { await op.close(); }
    assert.equal(f.events.filter(event => event === 'human.wait').length, 0, 'no human fallback after a successful saved sign-in');
    assert.deepEqual(strip(pathRecords().slice(before)).map(r => r.step === 'proof' ? r.kind + ':' + r.verdict : r.step === 'saved' ? 'saved:' + r.outcome + ':' + r.stage : r.step),
        ['initial-proof:signed-out', 'saved:receipt-unknown:observe', 'post-submit:authenticated', 'final-proof:authenticated']);
});
test('path records: a restriction in the shared initial proof is the recorded veto cause; the exclusive negative then skips the saved layer', async t => {
    const f = await localFixture(t, 'ihg'), invocation = new InvocationAuth(), c = sealed('submitted'), s = session(f);
    let proofs = 0;
    f.hooks.proof = async (op, salt) => {
        if (++proofs === 1) {
            // A refused evidence read the provider itself treats as pending.
            const rejecting = {call: async () => { throw new ConnectorError('internal-error'); }} as never;
            await currentPage()!.call(rejecting, 'sdk.read', {} as never).catch(() => undefined);
        }
        return s.prove(op, salt);
    };
    f.hooks.event = async name => { if (name === 'human.wait') s.signIn(); };
    const before = pathRecords().length;
    const shared = await f.open({purpose: 'search'});
    try { await new HotelRecoveryPolicy(shared, f.driver, undefined, invocation).run(async () => assert.fail()).catch(() => undefined); } finally { await shared.close(true); }
    const exclusive = await f.open();
    try { assert.equal(await new HotelRecoveryPolicy(exclusive, f.driver, c.credentials, invocation).run(async () => 'work'), 'work'); } finally { await exclusive.close(); }
    assert.equal(c.invokes(), 0);
    assert.deepEqual(strip(pathRecords().slice(before)).slice(0, 5), [
        {purpose: 'search', step: 'veto', cause: 'evidence-read-refused', kind: 'initial-proof'},
        {purpose: 'search', step: 'proof', kind: 'initial-proof', verdict: 'signed-out', reason: 'saved-eligible'},
        {purpose: 'authentication', step: 'proof', kind: 'initial-proof', verdict: 'signed-out', reason: 'saved-eligible'},
        {purpose: 'authentication', step: 'saved', outcome: 'skipped-vetoed'},
        {purpose: 'authentication', step: 'human', reason: 'SIGNED_OUT'},
    ]);
});

test('path records: only closed classes are kept; extra fields and values never reach the diagnostic', () => {
    const before = pathRecords().length, canary = randomHex();
    recordPath({provider: 'marriott', purpose: 'authentication', step: 'proof', kind: 'initial-proof', verdict: 'unknown', reason: canary} as never);
    recordPath({provider: 'marriott', purpose: 'authentication', step: 'human', reason: 'SESSION_UNKNOWN', extra: canary} as never);
    const kept = pathRecords().slice(before);
    assert.deepEqual(kept, [{provider: 'marriott', purpose: 'authentication', step: 'human', reason: 'SESSION_UNKNOWN'}]);
    assert.equal(JSON.stringify(pathRecords()).includes(canary), false);
    assert.equal(pathLines().join('\n').includes(canary), false);
});
