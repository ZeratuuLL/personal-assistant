import test from 'node:test';
import assert from 'node:assert/strict';
import type {CredentialTicket, SubmissionReceipt} from '../../browser-extension/src/hotel/connector/pairing.js';
import {authAttemptState} from '../../hotel-state/src/auth-attempt.js';
import {ConnectorError} from '../src/connector/client.js';
import {HotelRecoveryPolicy, InitialRecovery, InvocationAuth, type CredentialRecovery} from '../src/connector/recovery.js';
import {ReceiptConsumer, type ReceiptAccess} from '../src/connector/receipts.js';
import {HotelError} from '../src/errors.js';
import {localFixture} from './fixtures/connector-operation.js';

type Fixture = Awaited<ReturnType<typeof localFixture>>;
const record = (f: Fixture) => authAttemptState.readAuthAttempt(f.directory, f.source, f.profile);
const humanWaits = (f: Fixture) => f.events.filter(event => event === 'human.wait').length;

function credentials(f: Fixture, mechanical: SubmissionReceipt['mechanical'] = 'submitted') {
  let invokes = 0, receipt: SubmissionReceipt | undefined;
  const access: ReceiptAccess = {workerKeyId: 'worker', connectorKeyId: 'connector', verify: async () => true, take: async () => receipt};
  const value: CredentialRecovery = {receipts: new ReceiptConsumer(access), prepare: async () => undefined, async invoke(ticket: CredentialTicket) {
    invokes++;
    assert.equal(record(f)?.attemptId, ticket.ticket.id, 'the exact ticket is reserved before delivery');
    receipt = {version: 1, receiptId: '8'.repeat(32), owner: ticket.owner, provider: ticket.provider, actionId: ticket.actionId, ticketId: ticket.ticket.id,
      workerKeyId: 'worker', connectorKeyId: 'connector', completedAt: Date.now(), mechanical, workerStatus: 'failed', signature: 'fixture-signature'};
    return 'dispatched';
  }};
  return {value, invokes: () => invokes};
}

for (const source of ['hilton', 'ihg', 'marriott'] as const) test(`${source}: an authenticated session runs work without saved or human recovery`, async t => {
  const f = await localFixture(t, source), op = await f.open(); let work = 0;
  try { await new HotelRecoveryPolicy(op, f.driver, undefined).run(async () => work++); }
  finally { await op.close(); }
  assert.equal(work, 1); assert.equal(record(f), undefined); assert.equal(humanWaits(f), 0);
});

for (const status of ['signed-out', 'unavailable', 'context-changed'] as const) test(`shared ${status} proof requests exclusive recovery without an effect`, async t => {
  const f = await localFixture(t, 'hilton'), op = await f.open({purpose: 'search'});
  f.hooks.proof = async () => ({status});
  try { await assert.rejects(new HotelRecoveryPolicy(op, f.driver, undefined).run(async () => assert.fail()), error => error instanceof InitialRecovery); }
  finally { await op.close(true); }
  assert.equal(record(f), undefined); assert.equal(humanWaits(f), 0);
});

test('fresh exclusive signed-out proof uses one sealed saved attempt and fresh proof', async t => {
  const f = await localFixture(t, 'ihg'), op = await f.open(); let reads = 0, work = 0;
  f.hooks.proof = async (operation, salt) => ++reads === 1 ? {status: 'signed-out'} : f.authenticated(operation, salt);
  const saved = credentials(f);
  try { await new HotelRecoveryPolicy(op, f.driver, saved.value).run(async () => work++); }
  finally { await op.close(); }
  assert.equal(saved.invokes(), 1); assert.equal(work, 1); assert.equal(reads, 3); assert.equal(humanWaits(f), 0);
});

for (const attemptedAt of [1, Date.now(), Date.now() + 60_000]) test(`attempt timestamp ${attemptedAt} never blocks a new invocation`, async t => {
  const f = await localFixture(t, 'hilton');
  authAttemptState.reserveAuthAttempt(f.directory, 'hilton', f.profile, undefined, 'a'.repeat(32), {now: attemptedAt});
  const op = await f.open(); let reads = 0; f.hooks.proof = async (operation, salt) => ++reads === 1 ? {status: 'signed-out'} : f.authenticated(operation, salt);
  const saved = credentials(f);
  try { await new HotelRecoveryPolicy(op, f.driver, saved.value).run(async () => undefined); }
  finally { await op.close(); }
  assert.equal(saved.invokes(), 1); assert.notEqual(record(f)?.attemptId, 'a'.repeat(32));
});

for (const status of ['unavailable', 'context-changed'] as const) test(`exclusive ${status} proof enters one human fallback`, async t => {
  const f = await localFixture(t, 'marriott'), op = await f.open(); let reads = 0;
  f.hooks.proof = async (operation, salt) => ++reads === 1 ? {status} : f.authenticated(operation, salt);
  try { await new HotelRecoveryPolicy(op, f.driver, undefined).run(async () => undefined); }
  finally { await op.close(); }
  assert.equal(humanWaits(f), 1); assert.equal(record(f), undefined);
});

for (const mechanical of ['not-submitted', 'unknown'] as const) test(`${mechanical} saved outcome goes directly to one human fallback`, async t => {
  const f = await localFixture(t, 'hilton'), op = await f.open(); let reads = 0;
  f.hooks.proof = async (operation, salt) => ++reads === 1 ? {status: 'signed-out'} : f.authenticated(operation, salt);
  const saved = credentials(f, mechanical);
  try { await new HotelRecoveryPolicy(op, f.driver, saved.value).run(async () => undefined); }
  finally { await op.close(); }
  assert.equal(saved.invokes(), 1); assert.equal(humanWaits(f), 1);
});

test('terminal provider refusal is not converted into human fallback', async t => {
  const f = await localFixture(t, 'ihg'), op = await f.open();
  f.hooks.proof = async () => { throw new HotelError('ACCESS_DENIED'); };
  try { await assert.rejects(new HotelRecoveryPolicy(op, f.driver, undefined).run(async () => assert.fail()), {code: 'ACCESS_DENIED'}); }
  finally { await op.close(true); }
  assert.equal(humanWaits(f), 0);
});

test('a failed auth sequence is latched for later stays in the same invocation', async t => {
  const f = await localFixture(t, 'hilton'), invocation = new InvocationAuth(), first = await f.open();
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
    const saved = credentials(f), second = await f.open();
    let failure: unknown;
    try { failure = await new HotelRecoveryPolicy(second, f.driver, saved.value, invocation).run(async () => assert.fail()).catch(error => error); }
    finally { await second.close(true); }
    assert.ok(failure instanceof HotelError); assert.equal(failure.code, code);
    assert.equal(saved.invokes(), 0, 'entering the human layer closed the saved layer'); assert.equal(humanWaits(f), 1); assert.equal(record(f), undefined);
    const third = await f.open();
    try { await assert.rejects(new HotelRecoveryPolicy(third, f.driver, saved.value, invocation).run(async () => assert.fail()), error => error === failure); }
    finally { await third.close(true); }
  });
