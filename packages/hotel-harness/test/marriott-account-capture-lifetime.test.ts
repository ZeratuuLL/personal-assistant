// B3-M: each Marriott account proof releases the private captures it received once
// it is classified, keeping only the authenticated candidate the policy still needs
// (consent, binding). Classifications are unchanged. The shared engine fixture
// routes calls by document; here `private.release` is routed to the page whose
// packaged primitives hold the result, so the release is the connector's own.
import test from 'node:test';
import assert from 'node:assert/strict';
import {ConnectorError} from '../src/connector/client.js';
import {HotelError} from '../src/errors.js';
import {MarriottAccountDriver} from '../src/providers/marriott/connector-account.js';
import {verifyMarriottAccount} from '../src/providers/marriott/connector-search.js';
import {fastTiming, marriottEngineFixture, member, userDetails, type FakeMarriottSite} from './fixtures/marriott-connector.js';

const salt = 'b'.repeat(64);
const signIn = '<main><h1>Sign In</h1><form action="/sign-in.mi" method="post"><input type="text" name="userID"><input type="password" name="password"><button type="submit">Sign In</button></form></main>';
let loginHtml = signIn;
const pages = (href: string) => new URL(href).pathname === '/sign-in.mi' ? {html: loginHtml} : {html: '<main><h1>Marriott Bonvoy</h1></main>'};
type Id = {id: string};
/** Route private.release to the packaged primitives that hold the result; optionally fail it. */
function releases(site: FakeMarriottSite, fail?: () => string | undefined) {
    const dispatch = site.dispatch.bind(site), released: string[] = [];
    site.dispatch = async (method, params) => {
        if (method !== 'private.release') return dispatch(method, params);
        site.calls.push({method, params: structuredClone(params)});
        const code = fail?.();
        if (code) throw Object.assign(new Error('release failed'), {code});
        for (const page of site.open()) {
            // As the connector runtime does: the release also retires N1's matching capture policy.
            const fx = page.fixture, context = {...fx.context, releaseCaptures: (ids: readonly string[]) => { for (const id of ids) fx.captures.delete(id); }};
            try { const ack = await fx.primitive.execute(fx.command('private.release', params as never), context); released.push((params as {result: Id}).result.id); return ack; }
            catch (error) { if ((error as {code?: string}).code !== 'ownership-mismatch') throw error; /* another page's primitives */ }
        }
        throw Object.assign(new Error('unknown result'), {code: 'stale-handle'});
    };
    return released;
}
/** Captures the packaged primitives still hold across every page of the run. */
const live = (site: FakeMarriottSite) => site.open().reduce((n, page) => n + page.fixture.captures.size, 0);
const delivered = (site: FakeMarriottSite) => site.calls.filter(c => c.method === 'fetch.read').length;
const resultsOf = (site: FakeMarriottSite) => site.calls.filter(c => c.method === 'private.release').map(c => (c.params as {result: Id}).result.id);
async function setup(t: import('node:test').TestContext, purpose: 'authentication' | 'binding' = 'authentication') {
    const f = await marriottEngineFixture(t, pages, {bound: purpose !== 'binding'}), op = await f.open(purpose), driver = new MarriottAccountDriver(fastTiming);
    t.after(async () => { await driver.settle(op).catch(() => {}); await op.close(true); });
    return {f, op, driver, released: releases(f.site)};
}

test('an authenticated proof releases its first read and keeps only the candidate it hands to the policy', async t => {
    const {f, op, driver, released} = await setup(t);
    const result = await driver.prove(op, salt);
    assert.equal(result.status, 'authenticated');
    const candidate = (result as {candidate: Id}).candidate.id;
    assert.equal(delivered(f.site), 2); assert.equal(released.length, 1);
    assert.ok(!released.includes(candidate)); assert.equal(live(f.site), 1);
});

test('consent sees a live candidate; every noncandidate capture of the binding run is released', async t => {
    const {f, op, released} = await setup(t, 'binding');
    await verifyMarriottAccount(op, {timing: fastTiming});
    const consent = f.site.calls.findIndex(c => c.method === 'consent.request');
    const offered = (f.site.calls[consent]!.params as {candidate: Id}).candidate.id;
    assert.ok(!resultsOf({calls: f.site.calls.slice(0, consent)} as FakeMarriottSite).includes(offered), 'the consent candidate was not released before consent');
    // Three proofs (proof, consent re-proof, settle), two reads each: one noncandidate release per proof.
    assert.equal(delivered(f.site), 6); assert.equal(released.length, 3);
    assert.ok((await f.state.snapshot()).binding);
});

test('negative, mixed and invalid member classifications are unchanged and release every capture', async t => {
    const failure = {status: 200, body: {status: 'FAILURE'}};
    for (const [name, identity, session, expected, reads] of [
        ['page-login signed-out', [failure, failure], undefined, 'signed-out', 2],
        ['identity 401 twice', [{status: 401, body: {}}, {status: 401, body: {}}], undefined, 'signed-out', 2],
        ['session read decides', [{status: 503, body: {}}, {status: 503, body: {}}], {status: 200, body: {authenticated: false}}, 'signed-out', 3],
        ['mixed positive then other', [{status: 200, body: userDetails(member)}, failure], undefined, 'unavailable', 2],
        ['mixed other then positive', [failure, {status: 200, body: userDetails(member)}], undefined, 'unavailable', 2],
        ['invalid member', [{status: 200, body: {status: 'SUCCESS', memberNumber: ''}}], undefined, 'unavailable', 1],
        ['numeric member', [{status: 200, body: {status: 'SUCCESS', memberNumber: 123456789}}], undefined, 'unavailable', 1],
        ['member change', [{status: 200, body: userDetails(member)}, {status: 200, body: userDetails('987654321')}], undefined, 'context-changed', 2],
    ] as const) await t.test(name, async child => {
        const {f, op, driver, released} = await setup(child);
        let count = 0;
        f.site.identity = () => identity[Math.min(count++, identity.length - 1)]!;
        // Without page evidence (identity 401 / session cases) the sign-in tab shows no form.
        loginHtml = name === 'page-login signed-out' ? signIn : '<main></main>';
        child.after(() => { loginHtml = signIn; });
        if (session) f.site.session = () => session;
        const result = await driver.prove(op, salt);
        assert.equal(result.status, expected);
        assert.equal(delivered(f.site), reads); assert.equal(released.length, reads); assert.equal(live(f.site), 0);
    });
});

test('repeated proofs past 64 reads retain no noncandidate capture', async t => {
    const {f, op, driver, released} = await setup(t);
    f.site.identity = () => ({status: 200, body: {status: 'FAILURE'}});
    for (let i = 0; i < 40; i++) assert.equal((await driver.prove(op, salt)).status, 'signed-out');
    assert.equal(delivered(f.site), 80); assert.deepEqual(new Set(released).size, 80); assert.equal(live(f.site), 0);
    // Authenticated proofs keep exactly one candidate each.
    f.site.identity = () => ({status: 200, body: userDetails(member)});
    for (let i = 0; i < 3; i++) assert.equal((await driver.prove(op, salt)).status, 'authenticated');
    assert.equal(delivered(f.site) - released.length, 3); assert.equal(live(f.site), 3);
});

test('a failed release stops the proof; a proof that failed first keeps its own error', async t => {
    await t.test('release failure', async child => {
        const f = await marriottEngineFixture(child, pages), op = await f.open('authentication'), driver = new MarriottAccountDriver(fastTiming);
        child.after(async () => { await op.close(true); });
        releases(f.site, () => 'internal-error');
        await assert.rejects(driver.prove(op, salt), (e: unknown) => e instanceof ConnectorError && e.code === 'internal-error');
        assert.equal(driver.trace.method, 'private.release');
    });
    await t.test('access denied is kept, its capture still released', async child => {
        const f = await marriottEngineFixture(child, pages), op = await f.open('authentication'), driver = new MarriottAccountDriver(fastTiming);
        child.after(async () => { await op.close(true); });
        const released = releases(f.site);
        f.site.identity = () => ({status: 403, body: {}});
        await assert.rejects(driver.prove(op, salt), (e: unknown) => e instanceof HotelError && e.code === 'ACCESS_DENIED');
        assert.equal(released.length, 1);
    });
});
