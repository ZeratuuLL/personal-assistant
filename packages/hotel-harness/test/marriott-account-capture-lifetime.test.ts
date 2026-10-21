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
import {verifyMarriottAccount} from '../src/providers/marriott/connector-account.js';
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
async function setup(t: import('node:test').TestContext) {
    const f = await marriottEngineFixture(t, pages), op = await f.open('authentication'), driver = new MarriottAccountDriver(fastTiming);
    t.after(async () => { await driver.settle(op).catch(() => {}); await op.close(true); });
    return {f, op, driver, released: releases(f.site)};
}

test('an authenticated proof releases both reads once classified: nothing is retained', async t => {
    const {f, op, driver, released} = await setup(t);
    const result = await driver.prove(op, salt);
    assert.equal(result.status, 'authenticated');
    assert.equal(delivered(f.site), 2); assert.equal(released.length, 2); assert.equal(live(f.site), 0);
});

test('a session check releases every capture of its proof and final proof', async t => {
    const {f, op, released} = await setup(t);
    await verifyMarriottAccount(op, {timing: fastTiming});
    assert.equal(delivered(f.site), 4); assert.equal(released.length, 4); assert.equal(live(f.site), 0);
    assert.deepEqual(new Set(resultsOf(f.site)).size, 4);
});

test('negative, mixed and invalid member classifications are unchanged and release every capture', async t => {
    const failure = {status: 200, body: {status: 'FAILURE'}};
    for (const [name, identity, session, expected, reads] of [
        ['page-login signed-out', [failure, failure], undefined, 'signed-out', 2],
        ['identity 401 twice', [{status: 401, body: {}}, {status: 401, body: {}}], undefined, 'signed-out', 2],
        ['session read decides', [{status: 503, body: {}}, {status: 503, body: {}}], {status: 200, body: {authenticated: false}}, 'signed-out', 3],
        ['mixed positive then other', [{status: 200, body: userDetails(member)}, failure], undefined, 'unavailable', 2],
        ['mixed other then positive', [failure, {status: 200, body: userDetails(member)}], undefined, 'unavailable', 2],
        ['empty member (live round 4)', [{status: 200, body: {status: 'SUCCESS', memberNumber: ''}}], undefined, 'authenticated', 2],
        ['numeric member', [{status: 200, body: {status: 'SUCCESS', memberNumber: 123456789}}], undefined, 'unavailable', 1],
        ['member change (two valid positives)', [{status: 200, body: userDetails(member)}, {status: 200, body: userDetails('987654321')}], undefined, 'authenticated', 2],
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

test('repeated proofs past 64 reads retain no capture', async t => {
    const {f, op, driver, released} = await setup(t);
    f.site.identity = () => ({status: 200, body: {status: 'FAILURE'}});
    for (let i = 0; i < 40; i++) assert.equal((await driver.prove(op, salt)).status, 'signed-out');
    assert.equal(delivered(f.site), 80); assert.deepEqual(new Set(released).size, 80); assert.equal(live(f.site), 0);
    // Authenticated proofs release their reads too.
    f.site.identity = () => ({status: 200, body: userDetails(member)});
    for (let i = 0; i < 3; i++) assert.equal((await driver.prove(op, salt)).status, 'authenticated');
    assert.equal(delivered(f.site) - released.length, 0); assert.equal(live(f.site), 0);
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
