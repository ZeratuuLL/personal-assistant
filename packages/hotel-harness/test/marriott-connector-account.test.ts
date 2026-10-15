import test from 'node:test';
import assert from 'node:assert/strict';
import {hotelAccountProof} from '../../browser-extension/src/hotel/proof.js';
import {ConnectorError} from '../src/connector/client.js';
import {HotelError} from '../src/errors.js';
import {MarriottAccountDriver} from '../src/providers/marriott/connector-account.js';
import {verifyMarriottAccount} from '../src/providers/marriott/connector-search.js';
import {consumer, fastTiming, marriottEngineFixture, member, signedIn, userDetails} from './fixtures/marriott-connector.js';

const home = () => ({html: '<main><h1>Marriott Bonvoy</h1></main>'});
const driver = () => new MarriottAccountDriver(fastTiming);
const reads = (calls: {method: string; params: unknown}[]) => calls.filter(call => call.method === 'fetch.read').map(call => (call.params as {endpoint: string}).endpoint);
const rejects = (promise: Promise<unknown>, code: string) => assert.rejects(promise, (error: unknown) => (error instanceof HotelError || error instanceof ConnectorError) && error.code === code);

test('attach proves the member twice, asks for consent on the observed candidate and binds the connector digest', async t => {
    const f = await marriottEngineFixture(t, home, {bound: false}), op = await f.open('binding');
    try { await verifyMarriottAccount(op, {driver: driver()}); } finally { await op.close(); }
    const binding = (await f.state.snapshot()).binding!;
    assert.equal(binding.identityDigest, (await hotelAccountProof(binding.salt, member)).identityDigest);
    const consent = f.site.calls.find(call => call.method === 'consent.request')!.params as {candidate: {kind: string}; purpose: string; provider: string};
    assert.deepEqual([consent.provider, consent.purpose, consent.candidate.kind], ['marriott', 'new-account-binding', 'private-result']);
    // Proof, consent re-proof, settle; each proof is userDetails twice across the fixed gap.
    // A confirming userDetails answer never consults the session endpoint.
    assert.deepEqual(reads(f.site.calls).slice(0, 4), ['marriott.identity', 'marriott.identity', 'marriott.identity', 'marriott.identity']);
    assert.equal(reads(f.site.calls).includes('marriott.session'), false);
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
    f.site.identity = () => ({status: 200, body: userDetails('987654321')});
    try { await rejects(verifyMarriottAccount(op, {driver: driver()}), 'IDENTITY_MISMATCH'); } finally { await op.close(true); }
    assert.deepEqual((await f.state.snapshot()).binding, before);
});
test('signed-out sessions go to the owned sign-in tab and need a fresh proof afterwards', async t => {
    const f = await marriottEngineFixture(t, home), op = await f.open('authentication');
    for (const body of [{authenticated: false}, null] as const) {
        // userDetails does not confirm: a signed-out session read, or userDetails itself answers 401.
        f.site.identity = () => body === null ? {status: 401, body: {}} : {status: 200, body: {status: 'FAILURE'}};
        f.site.session = () => body === null ? {status: 401, body: {}} : {status: 200, body};
        f.site.onHuman = () => { f.site.identity = () => ({status: 200, body: userDetails(member)}); f.site.session = () => ({status: 200, body: signedIn(consumer)}); };
        const local = body === null ? await f.open('authentication') : op;
        try { await verifyMarriottAccount(local, {driver: driver(), mode: 'manual'}); } finally { await local.close(); }
        const human = f.site.calls.filter(call => call.method === 'tab.create' && (call.params as {route: string}).route === 'marriott.login');
        assert.ok(human.length >= 1); assert.ok(f.site.calls.some(call => call.method === 'human.wait'));
    }
});
test('unavailable, inconsistent and refused account reads are finite outcomes', async t => {
    const failure = {status: 200, body: {status: 'FAILURE'}};
    for (const [name, session, identity, code] of [
        ['identity status', undefined, failure, 'SESSION_UNKNOWN'],
        ['missing member', undefined, {status: 200, body: {status: 'SUCCESS'}}, 'SESSION_UNKNOWN'],
        ['invalid member', undefined, {status: 200, body: {status: 'SUCCESS', memberNumber: 'M-1'}}, 'SESSION_UNKNOWN'],
        ['unauthenticated memState', {status: 200, body: {authenticated: true, data: {consumerID: consumer, AriesCommon: {memState: 'unauthenticated'}}}}, failure, 'SESSION_UNKNOWN'],
        ['identity server error', undefined, {status: 500, body: {}}, 'SESSION_UNKNOWN'],
        ['refused', undefined, {status: 403, body: {}}, 'ACCESS_DENIED'],
        ['refused session', {status: 403, body: {}}, failure, 'ACCESS_DENIED'],
    ] as const) await t.test(name, async child => {
        const f = await marriottEngineFixture(child, home), op = await f.open('authentication');
        if (session) f.site.session = () => session;
        if (identity) f.site.identity = () => identity;
        try { await rejects(verifyMarriottAccount(op, {driver: driver()}), code); } finally { await op.close(true); }
    });
});
test('a member change across the fixed gap is a changed context', async t => {
    const f = await marriottEngineFixture(t, home), op = await f.open('authentication');
    let count = 0;
    f.site.identity = () => ({status: 200, body: userDetails(++count > 1 ? '987654321' : member)});
    try { await rejects(verifyMarriottAccount(op, {driver: driver()}), 'SESSION_UNKNOWN'); } finally { await op.close(true); }
    assert.equal(count, 2);
});

// ---- observed live: the session endpoint answers HTTP 500 for an existing browser state -----------
test('a session read failing with 500 while userDetails confirms the member is authenticated', async t => {
    const f = await marriottEngineFixture(t, home), before = (await f.state.snapshot()).binding, op = await f.open('authentication');
    f.site.session = () => ({status: 500, body: {}});
    try { await verifyMarriottAccount(op, {driver: driver()}); } finally { await op.close(); }
    assert.deepEqual((await f.state.snapshot()).binding, before);
    assert.equal(f.site.calls.some(call => call.method === 'human.wait' || call.method === 'consent.request'), false);
    assert.ok(reads(f.site.calls).every(endpoint => endpoint === 'marriott.identity'));
});
test('a userDetails read that does not confirm while the session read answers 500 is signed out and recovers', async t => {
    for (const [name, identity] of [['both reads fail with 500', {status: 500, body: {}}], ['userDetails is not a success', {status: 200, body: {status: 'FAILURE'}}]] as const) await t.test(name, async child => {
        const f = await marriottEngineFixture(child, home), op = await f.open('authentication');
        f.site.identity = () => identity;
        f.site.session = () => ({status: 500, body: {}});
        f.site.onHuman = () => { f.site.identity = () => ({status: 200, body: userDetails(member)}); };
        try { await verifyMarriottAccount(op, {driver: driver(), mode: 'manual'}); } finally { await op.close(); }
        const human = f.site.calls.filter(call => call.method === 'tab.create' && (call.params as {route: string}).route === 'marriott.login');
        assert.equal(human.length, 1); assert.equal(f.site.calls.filter(call => call.method === 'human.wait').length, 1);
        assert.deepEqual(reads(f.site.calls).slice(0, 2), ['marriott.identity', 'marriott.session']);
    });
});
