import test from 'node:test';
import assert from 'node:assert/strict';
import {hotelAccountProof} from '../../browser-extension/src/hotel/proof.js';
import {ConnectorError} from '../src/connector/client.js';
import {HotelError} from '../src/errors.js';
import {MarriottAccountDriver} from '../src/providers/marriott/connector-account.js';
import {verifyMarriottAccount} from '../src/providers/marriott/connector-search.js';
import {consumer, fastTiming, marriottEngineFixture, signedIn} from './fixtures/marriott-connector.js';

const home = () => ({html: '<main><h1>Marriott Bonvoy</h1></main>'});
const driver = () => new MarriottAccountDriver(fastTiming);
const sessions = (calls: {method: string; params: unknown}[]) => calls.filter(call => call.method === 'fetch.read').map(call => (call.params as {endpoint: string}).endpoint);
const rejects = (promise: Promise<unknown>, code: string) => assert.rejects(promise, (error: unknown) => (error instanceof HotelError || error instanceof ConnectorError) && error.code === code);

test('attach proves the session twice, asks for consent on the observed candidate and binds the connector digest', async t => {
    const f = await marriottEngineFixture(t, home, {bound: false}), op = await f.open('binding');
    try { await verifyMarriottAccount(op, {driver: driver()}); } finally { await op.close(); }
    const binding = (await f.state.snapshot()).binding!;
    assert.equal(binding.identityDigest, (await hotelAccountProof(binding.salt, consumer)).identityDigest);
    const consent = f.site.calls.find(call => call.method === 'consent.request')!.params as {candidate: {kind: string}; purpose: string; provider: string};
    assert.deepEqual([consent.provider, consent.purpose, consent.candidate.kind], ['marriott', 'new-account-binding', 'private-result']);
    // Proof, consent re-proof, settle; each proof is session → identity → session twice.
    assert.deepEqual(sessions(f.site.calls).slice(0, 6), ['marriott.session', 'marriott.identity', 'marriott.session', 'marriott.session', 'marriott.identity', 'marriott.session']);
    assert.equal(f.site.calls.some(call => call.method === 'human.wait'), false);
    assert.ok([...f.site.tabs.values()].every(tab => tab.closed));
});
test('a declined binding confirmation binds nothing', async t => {
    const f = await marriottEngineFixture(t, home, {bound: false}), op = await f.open('binding');
    f.site.consent = 'declined';
    try { await rejects(verifyMarriottAccount(op, {driver: driver()}), 'cancelled'); } finally { await op.close(true); }
    assert.equal((await f.state.snapshot()).binding, undefined);
});
test('check reuses the saved salt, verifies the digest and never rebinds', async t => {
    const f = await marriottEngineFixture(t, home), before = (await f.state.snapshot()).binding, op = await f.open('authentication');
    try { await verifyMarriottAccount(op, {driver: driver()}); } finally { await op.close(); }
    assert.deepEqual((await f.state.snapshot()).binding, before);
    assert.equal(f.site.calls.some(call => call.method === 'consent.request'), false);
    for (const call of f.site.calls.filter(value => value.method === 'fetch.read')) assert.equal((call.params as {salt: string}).salt, before!.salt);
});
test('another signed-in account is an identity mismatch, not a rebinding', async t => {
    const f = await marriottEngineFixture(t, home), before = (await f.state.snapshot()).binding, op = await f.open('authentication');
    f.site.session = () => ({status: 200, body: signedIn('C-other')});
    try { await rejects(verifyMarriottAccount(op, {driver: driver()}), 'IDENTITY_MISMATCH'); } finally { await op.close(true); }
    assert.deepEqual((await f.state.snapshot()).binding, before);
});
test('signed-out sessions go to the owned sign-in tab and need a fresh proof afterwards', async t => {
    const f = await marriottEngineFixture(t, home), op = await f.open('authentication');
    for (const body of [{authenticated: false}, null] as const) {
        f.site.session = () => body === null ? {status: 401, body: {}} : {status: 200, body};
        f.site.onHuman = () => { f.site.session = () => ({status: 200, body: signedIn(consumer)}); };
        const local = body === null ? await f.open('authentication') : op;
        try { await verifyMarriottAccount(local, {driver: driver(), mode: 'manual'}); } finally { await local.close(); }
        const human = f.site.calls.filter(call => call.method === 'tab.create' && (call.params as {route: string}).route === 'marriott.login');
        assert.ok(human.length >= 1); assert.ok(f.site.calls.some(call => call.method === 'human.wait'));
    }
});
test('unavailable, inconsistent and refused session reads are finite outcomes', async t => {
    for (const [name, session, identity, code] of [
        ['identity status', undefined, {status: 200, body: {status: 'FAILURE'}}, 'SESSION_UNKNOWN'],
        ['missing consumer', {status: 200, body: {authenticated: true, data: {}}}, undefined, 'SESSION_UNKNOWN'],
        ['unauthenticated memState', {status: 200, body: {authenticated: true, data: {consumerID: consumer, AriesCommon: {memState: 'unauthenticated'}}}}, undefined, 'SESSION_UNKNOWN'],
        ['conflicting paths', {status: 200, body: {authenticated: true, data: {consumerID: consumer}, cacheData: {data: {consumerID: 'C-2'}}}}, undefined, 'SESSION_UNKNOWN'],
        ['server error', {status: 500, body: {}}, undefined, 'SESSION_UNKNOWN'],
        ['refused', {status: 403, body: {}}, undefined, 'ACCESS_DENIED'],
    ] as const) await t.test(name, async child => {
        const f = await marriottEngineFixture(child, home), op = await f.open('authentication');
        if (session) f.site.session = () => session;
        if (identity) f.site.identity = () => identity;
        try { await rejects(verifyMarriottAccount(op, {driver: driver()}), code); } finally { await op.close(true); }
    });
});
test('a consumer change across the fixed gap is a changed context', async t => {
    const f = await marriottEngineFixture(t, home), op = await f.open('authentication');
    let reads = 0;
    f.site.session = () => ({status: 200, body: signedIn(++reads > 2 ? 'C-later' : consumer)});
    try { await rejects(verifyMarriottAccount(op, {driver: driver()}), 'SESSION_UNKNOWN'); } finally { await op.close(true); }
    assert.equal(reads, 4);
});
