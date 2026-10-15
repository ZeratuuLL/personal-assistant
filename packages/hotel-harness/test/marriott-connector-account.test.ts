import test from 'node:test';
import assert from 'node:assert/strict';
import {hotelAccountProof} from '../../browser-extension/src/hotel/proof.js';
import {ConnectorError} from '../src/connector/client.js';
import type {CredentialRecovery} from '../src/connector/recovery.js';
import type {ReceiptConsumer} from '../src/connector/receipts.js';
import type {ConnectorSeams} from '../src/providers/connector-run.js';
import {HotelError} from '../src/errors.js';
import {MarriottAccountDriver} from '../src/providers/marriott/connector-account.js';
import {marriottAccount} from '../src/providers/marriott/account.js';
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
        ['invalid member', undefined, {status: 200, body: {status: 'SUCCESS', memberNumber: ''}}, 'SESSION_UNKNOWN'],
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
// ---- N2: positive identity proof and the D1 page-login predicate --------------------------------
const signIn = '<main><h1>Sign In</h1><form action="/sign-in.mi" method="post"><input type="text" name="userID"><input type="password" name="password"><button type="submit">Sign In</button></form></main>';
type Login = 'form' | 'redirect' | 'account' | 'none' | 'notice' | 'two-forms';
/** The account page a signed-in browser's sign-in tab lands on. */
const accountLanding = 'https://www.marriott.com/loyalty/myAccount/default.mi';
const sitePages = (login: Login) => (href: string) => {
    if (!new URL(href).pathname.startsWith('/sign-in.mi')) return home();
    if (login === 'redirect') return {redirect: 'https://www.marriott.com/'};
    if (login === 'account') return {redirect: accountLanding};
    if (login === 'none') return {html: '<main><h1>Sign In</h1></main>'};
    if (login === 'notice') return {html: signIn.replace('<form', '<div role="alert">The email or password you entered is incorrect.</div><form')};
    if (login === 'two-forms') return {html: signIn + signIn};
    return {html: signIn};
};
const salt = 'b'.repeat(64);
async function proveOnce(t: import('node:test').TestContext, login: Login, configure: (site: Awaited<ReturnType<typeof marriottEngineFixture>>['site']) => void) {
    const f = await marriottEngineFixture(t, sitePages(login)), op = await f.open('authentication'), d = driver();
    configure(f.site);
    try { return {result: await d.prove(op, salt), reason: d.reason, site: f.site, endpoints: reads(f.site.calls)}; }
    finally { await d.settle(op).catch(() => {}); await op.close(true); }
}
const loginTab = (site: Awaited<ReturnType<typeof marriottEngineFixture>>['site']) => [...site.tabs.values()].find(tab => tab.page && new URL(tab.page.href).pathname === '/sign-in.mi');
const nonconfirming = {
    'identity other': () => ({status: 200, body: {status: 'FAILURE'}}),
    'identity absent status': () => ({status: 200, body: {}}),
    'identity 5xx': () => ({status: 503, body: {}}),
    'identity 401': () => ({status: 401, body: {}}),
} as const;

test('D1: nonconfirming userDetails paired with a stable sign-in form twice is signed-out, reason page-login, with no session read', async t => {
    for (const [name, identity] of Object.entries(nonconfirming)) await t.test(name, async child => {
        const r = await proveOnce(child, 'form', site => { site.identity = identity; site.session = () => ({status: 500, body: {}}); });
        assert.deepEqual([r.result.status, r.reason], ['signed-out', 'page-login']);
        assert.deepEqual(r.endpoints, ['marriott.identity', 'marriott.identity']);
        assert.equal(r.site.calls.filter(call => call.method === 'tab.create' && (call.params as {route: string}).route === 'marriott.login').length, 1);
    });
});
test('D1: a redirect, a missing form, two forms or a notice on the sign-in tab defeats page-login; a session 5xx signs nothing out', async t => {
    for (const login of ['redirect', 'none', 'two-forms', 'notice'] as const) for (const [name, identity] of Object.entries(nonconfirming)) {
        if (name === 'identity 401') continue;
        await t.test(`${login}, ${name}`, async child => {
            const r = await proveOnce(child, login, site => { site.identity = identity; site.session = () => ({status: 500, body: {}}); });
            assert.equal(r.result.status, 'unavailable'); assert.equal(r.reason, undefined);
        });
    }
});
test('D1: identity other plus a redirect stays unavailable even when the session read says authenticated', async t => {
    const r = await proveOnce(t, 'redirect', site => { site.identity = nonconfirming['identity other']; });
    assert.equal(r.result.status, 'unavailable');
});
test('D1: a sign-in tab that changes between the two samples is a changed context or unavailable, never signed-out', async t => {
    await t.test('the sign-in document is replaced', async child => {
        let count = 0;
        const r = await proveOnce(child, 'form', site => {
            site.session = () => ({status: 500, body: {}});
            site.identity = () => { if (++count === 2) void site.load(loginTab(site)!, 'https://www.marriott.com/sign-in.mi'); return {status: 200, body: {status: 'FAILURE'}}; };
        });
        assert.equal(r.result.status, 'context-changed');
    });
    await t.test('the sign-in tab leaves the login route', async child => {
        let count = 0;
        const r = await proveOnce(child, 'form', site => {
            site.session = () => ({status: 500, body: {}});
            site.identity = () => { if (++count === 2) loginTab(site)!.page!.win.history.replaceState({}, '', '/sign-in.mi?next=1'); return {status: 200, body: {status: 'FAILURE'}}; };
        });
        assert.equal(r.result.status, 'unavailable');
    });
    await t.test('a notice appears before the second sample', async child => {
        let count = 0;
        const r = await proveOnce(child, 'form', site => {
            site.session = () => ({status: 500, body: {}});
            site.identity = () => { if (++count === 2) loginTab(site)!.page!.win.document.querySelector('main')!.insertAdjacentHTML('afterbegin', '<div role="alert">The email or password you entered is incorrect.</div>'); return {status: 200, body: {status: 'FAILURE'}}; };
        });
        assert.equal(r.result.status, 'unavailable');
    });
});
test('losing the owned sign-in tab is a changed context, never an escaping error', async t => {
    await t.test('during the initial wait', async child => {
        const r = await proveOnce(child, 'form', site => {
            site.identity = nonconfirming['identity other']; site.session = () => ({status: 200, body: {authenticated: false}});
            const dispatch = site.dispatch.bind(site);
            site.dispatch = async (method, params) => {
                const result = await dispatch(method, params);
                if (method === 'tab.create' && params.route === 'marriott.login') site.tabs.delete((result as {tab: {id: string}}).tab.id);
                return result;
            };
        });
        assert.equal(r.result.status, 'context-changed'); assert.equal(r.reason, undefined);
    });
    await t.test('during the second sample', async child => {
        let count = 0;
        const r = await proveOnce(child, 'form', site => {
            site.session = () => ({status: 200, body: {authenticated: false}});
            site.identity = () => { if (++count === 2) site.tabs.delete(loginTab(site)!.handle.id); return {status: 200, body: {status: 'FAILURE'}}; };
        });
        assert.equal(r.result.status, 'context-changed'); assert.equal(r.reason, undefined);
    });
});
test('mixed identity samples defeat both predicates', async t => {
    for (const order of [['positive', 'other'], ['other', 'positive'], ['positive', '5xx']] as const) await t.test(order.join(' then '), async child => {
        let count = 0;
        const r = await proveOnce(child, 'form', site => {
            site.session = () => ({status: 500, body: {}});
            site.identity = () => { const kind = order[count++]; return kind === 'positive' ? {status: 200, body: userDetails(member)} : kind === '5xx' ? {status: 500, body: {}} : {status: 200, body: {status: 'FAILURE'}}; };
        });
        assert.equal(r.result.status, 'unavailable');
    });
});
test('5xx userDetails without page evidence is unavailable, whatever the session answers', async t => {
    for (const session of [{status: 500, body: {}}, {status: 200, body: signedIn(consumer)}]) await t.test(String(session.status), async child => {
        const r = await proveOnce(child, 'none', site => { site.identity = () => ({status: 500, body: {}}); site.session = () => session; });
        assert.equal(r.result.status, 'unavailable');
    });
});
test('independently validated signed-out answers remain supported without page evidence', async t => {
    for (const [name, identity, session, reason] of [
        ['userDetails 401 twice', {status: 401, body: {}}, {status: 500, body: {}}, 'identity-401'],
        ['session 401', {status: 200, body: {status: 'FAILURE'}}, {status: 401, body: {}}, 'session'],
        ['session authenticated false', {status: 500, body: {}}, {status: 200, body: {authenticated: false}}, 'session'],
    ] as const) await t.test(name, async child => {
        const r = await proveOnce(child, 'none', site => { site.identity = () => identity; site.session = () => session; });
        assert.deepEqual([r.result.status, r.reason], ['signed-out', reason]);
    });
});
test('positive proof: exact-string members authenticate from userDetails alone, with no session read and no sign-in tab', async t => {
    for (const value of ['00123', 'AB-12x', member]) await t.test(value, async child => {
        const r = await proveOnce(child, 'form', site => { site.identity = () => ({status: 200, body: userDetails(value)}); site.session = () => ({status: 500, body: {}}); });
        assert.equal(r.result.status, 'authenticated');
        assert.equal(r.result.status === 'authenticated' && r.result.proof.identityDigest, (await hotelAccountProof(salt, value)).identityDigest);
        assert.deepEqual(r.endpoints, ['marriott.identity', 'marriott.identity']);
        assert.equal(r.site.calls.some(call => call.method === 'tab.create' && (call.params as {route: string}).route === 'marriott.login'), false);
    });
});
test('a success with a numeric, empty, null or absent member is unavailable: no coercion, never anonymous', async t => {
    for (const memberNumber of [123456789, '', null, undefined]) await t.test(String(memberNumber), async child => {
        const r = await proveOnce(child, 'form', site => { site.identity = () => ({status: 200, body: {status: 'SUCCESS', memberNumber}}); site.session = () => ({status: 401, body: {}}); });
        assert.equal(r.result.status, 'unavailable');
        assert.deepEqual(r.endpoints, ['marriott.identity']);
    });
});
test('an observed numeric member stops the proof whatever the status, sample or other evidence', async t => {
    const numeric = (status?: string) => ({status: 200, body: status === undefined ? {memberNumber: 123456789} : {status, memberNumber: 123456789}});
    const other = {status: 200, body: {status: 'FAILURE'}};
    for (const [name, login, samples, session] of [
        ['status other, page evidence', 'form', [numeric('FAILURE'), numeric('FAILURE')], {status: 500, body: {}}],
        ['status absent, page evidence', 'form', [numeric(), numeric()], {status: 500, body: {}}],
        ['first sample only, page evidence', 'form', [numeric('FAILURE'), other], {status: 500, body: {}}],
        ['second sample only, page evidence', 'form', [other, numeric()], {status: 500, body: {}}],
        ['second sample only, session false', 'none', [other, numeric('FAILURE')], {status: 200, body: {authenticated: false}}],
        ['status other, session false', 'none', [numeric('FAILURE'), numeric('FAILURE')], {status: 200, body: {authenticated: false}}],
        ['status absent, session 401', 'none', [numeric(), numeric()], {status: 401, body: {}}],
        ['second sample only, session 401', 'none', [other, numeric()], {status: 401, body: {}}],
    ] as const) await t.test(name, async child => {
        let count = 0;
        const r = await proveOnce(child, login, site => { site.identity = () => samples[Math.min(count++, 1)]!; site.session = () => session; });
        assert.equal(r.result.status, 'unavailable'); assert.equal(r.reason, undefined);
        assert.equal(r.endpoints.includes('marriott.session'), false);
    });
});
test('anonymous member presence never authenticates', async t => {
    for (const login of ['form', 'none'] as const) await t.test(login, async child => {
        const r = await proveOnce(child, login, site => { site.identity = () => ({status: 200, body: {status: 'FAILURE', memberNumber: member}}); site.session = () => ({status: 500, body: {}}); });
        assert.equal(r.result.status, login === 'form' ? 'signed-out' : 'unavailable');
    });
});
test('a changed account document across the gap is a changed context', async t => {
    let count = 0;
    const r = await proveOnce(t, 'form', site => {
        site.identity = () => { if (++count === 2) [...site.tabs.values()][0]!.page!.win.history.replaceState({}, '', '/changed'); return {status: 200, body: userDetails(member)}; };
    });
    assert.equal(r.result.status, 'context-changed');
});
test('a page-login signed-out proof recovers through the reused owned sign-in tab', async t => {
    const f = await marriottEngineFixture(t, sitePages('form')), op = await f.open('authentication');
    f.site.identity = () => ({status: 500, body: {}});
    f.site.session = () => ({status: 500, body: {}});
    f.site.onHuman = () => { f.site.identity = () => ({status: 200, body: userDetails(member)}); };
    try { await verifyMarriottAccount(op, {driver: driver(), mode: 'manual'}); } finally { await op.close(); }
    assert.equal(f.site.calls.filter(call => call.method === 'tab.create' && (call.params as {route: string}).route === 'marriott.login').length, 1);
    assert.equal(f.site.calls.filter(call => call.method === 'human.wait').length, 1);
    assert.equal(reads(f.site.calls).includes('marriott.session'), false);
});

// ---- N3: a redirected sign-in tab is resolved by proof, never by the redirect itself ----------
const humanWaits = (calls: {method: string}[]) => calls.filter(call => call.method === 'human.wait').length;
test('a sign-in tab that redirects because the browser is signed in resolves by a fresh proof, not unauthorized-action', async t => {
    for (const login of ['account', 'redirect'] as const) await t.test(login, async child => {
        const f = await marriottEngineFixture(child, sitePages(login)), before = (await f.state.snapshot()).binding, op = await f.open('authentication');
        // The first proof cannot confirm (userDetails 5xx); the browser is in fact signed in.
        let count = 0;
        f.site.identity = () => ++count <= 2 ? {status: 503, body: {}} : {status: 200, body: userDetails(member)};
        f.site.session = () => ({status: 500, body: {}});
        try { await verifyMarriottAccount(op, {driver: driver(), mode: 'manual'}); } finally { await op.close(); }
        assert.deepEqual((await f.state.snapshot()).binding, before);
        assert.equal(humanWaits(f.site.calls), 1, 'the refused presentation was attempted once');
        assert.ok([...f.site.tabs.values()].every(tab => tab.closed));
    });
});
test('a redirected sign-in tab without a confirming proof is an explicit unknown, never SIGNED_OUT or a new binding', async t => {
    for (const [login, bound] of [['account', true], ['account', false], ['redirect', true], ['redirect', false]] as const) await t.test(`${login} ${bound ? 'bound' : 'unbound'}`, async child => {
        const f = await marriottEngineFixture(child, sitePages(login), {bound}), before = (await f.state.snapshot()).binding, op = await f.open(bound ? 'authentication' : 'binding');
        f.site.identity = () => ({status: 200, body: {status: 'FAILURE'}});
        f.site.session = () => ({status: 200, body: {authenticated: false}});
        try { await rejects(verifyMarriottAccount(op, {driver: driver(), mode: 'manual'}), 'SESSION_UNKNOWN'); } finally { await op.close(true); }
        assert.deepEqual((await f.state.snapshot()).binding, before);
        assert.equal(f.site.calls.some(call => call.method === 'consent.request'), false);
    });
});

// ---- N3: the visible Confirm instruction appears when the confirmation page opens ------------
test('auth attach tells the human to Confirm exactly when the consent page opens, after the proof', async t => {
    const f = await marriottEngineFixture(t, home, {bound: false});
    const shown: number[] = [];
    await marriottAccount.connect('personal', 'attach', {sessions: f.sessions, onHumanLogin: () => assert.fail('no human sign-in'),
        onProgress: event => { assert.equal(event, 'account-confirmation'); shown.push(f.site.calls.length); },
        connector: {assertWorker: () => undefined, connect: f.siteConnect, marriottTiming: fastTiming}});
    assert.equal(shown.length, 1);
    const before = f.site.calls.slice(0, shown[0]), next = f.site.calls[shown[0]!]!;
    assert.equal(next.method, 'consent.request');
    assert.equal(before.some(call => call.method === 'consent.request'), false);
    assert.deepEqual(reads(before), ['marriott.identity', 'marriott.identity']);
    assert.ok((await f.state.snapshot()).binding);
});
test('a human sign-in that lands on the account page counts only through the fresh proof after it', async t => {
    for (const after of ['positive', 'other'] as const) await t.test(after, async child => {
        const f = await marriottEngineFixture(child, sitePages('form')), before = (await f.state.snapshot()).binding, op = await f.open('authentication');
        f.site.identity = () => ({status: 200, body: {status: 'FAILURE'}});
        f.site.session = () => ({status: 500, body: {}});
        f.site.onHuman = () => {
            void f.site.load(loginTab(f.site)!, accountLanding);
            if (after === 'positive') f.site.identity = () => ({status: 200, body: userDetails(member)});
        };
        const run = verifyMarriottAccount(op, {driver: driver(), mode: 'manual'});
        try { if (after === 'positive') await run; else await rejects(run, 'SESSION_UNKNOWN'); } finally { await op.close(true); }
        assert.deepEqual((await f.state.snapshot()).binding, before);
        assert.equal(humanWaits(f.site.calls), 1);
    });
});

// ---- N3: the finished product's automatic recovery stays reachable through page-login --------
type Site = Awaited<ReturnType<typeof marriottEngineFixture>>;
/** A synthetic sealed channel: one dispatch into the owned sign-in document, after which the site
 * signs the browser in and lands on the account page. Records whether a marker was armed. */
function savedCredentials(f: Site) {
    const seen = {built: 0, invokes: 0, armed: [] as number[], document: '' as string};
    const credentials: NonNullable<ConnectorSeams['credentials']> = async (_operation, _directory, document) => {
        seen.built++;
        return {invoke: async () => {
            seen.invokes++;
            seen.armed.push(Object.keys((await f.state.snapshot()).markers).length);
            seen.document = (await document()).id;
            f.site.identity = () => ({status: 200, body: userDetails(member)});
            void f.site.load(loginTab(f.site)!, accountLanding);
            return 'dispatched';
        }, receipts: {consume: async () => undefined} as unknown as ReceiptConsumer} satisfies CredentialRecovery;
    };
    return {seen, credentials};
}
const pageLoginSignedOut = (f: Site) => { f.site.identity = () => ({status: 200, body: {status: 'FAILURE'}}); f.site.session = () => ({status: 500, body: {}}); };
const connectWith = (f: Site, action: 'attach' | 'check' | 'manual', credentials: NonNullable<ConnectorSeams['credentials']>) =>
    marriottAccount.connect('personal', action, {sessions: f.sessions, onHumanLogin: () => undefined, onProgress: () => undefined,
        connector: {assertWorker: () => undefined, connect: f.siteConnect, marriottTiming: fastTiming, credentials}});
test('without a marker, a page-login signed-out proof dispatches saved credentials once with its own marker armed', async t => {
    for (const bound of [true, false]) await t.test(bound ? 'check (bound)' : 'attach (new binding)', async child => {
        const f = await marriottEngineFixture(child, sitePages('form'), {bound}), c = savedCredentials(f);
        pageLoginSignedOut(f);
        assert.deepEqual((await f.state.snapshot()).markers, {});
        await connectWith(f, bound ? 'check' : 'attach', c.credentials);
        assert.equal(c.seen.invokes, 1); assert.deepEqual(c.seen.armed, [1], 'the attempt armed its own marker before dispatch');
        assert.equal(humanWaits(f.site.calls), 0);
        assert.equal(f.site.calls.filter(call => call.method === 'consent.request').length, bound ? 0 : 1);
        const state = await f.state.snapshot();
        assert.deepEqual(state.markers, {}, 'verified() cleared the marker after proof');
        assert.equal(state.binding!.identityDigest, (await hotelAccountProof(state.binding!.salt, member)).identityDigest);
        // The sealed submission used the owned sign-in tab's document sampled by page-login.
        assert.equal(f.site.calls.filter(call => call.method === 'tab.create' && (call.params as {route: string}).route === 'marriott.login').length, 1);
    });
});
test('a pre-existing marker prevents saved credentials: page-login signed-out goes to the owned human tab', async t => {
    for (const bound of [true, false]) await t.test(bound ? 'bound' : 'unbound', async child => {
        const f = await marriottEngineFixture(child, sitePages('form'), {bound}), c = savedCredentials(f);
        await f.suppress(); pageLoginSignedOut(f);
        f.site.onHuman = () => { f.site.identity = () => ({status: 200, body: userDetails(member)}); };
        await connectWith(f, bound ? 'check' : 'attach', c.credentials);
        assert.equal(c.seen.invokes, 0);
        assert.equal(humanWaits(f.site.calls), 1);
        assert.deepEqual((await f.state.snapshot()).markers, {});
    });
});
test('explicit manual sign-in never builds or invokes saved credentials', async t => {
    const f = await marriottEngineFixture(t, sitePages('form')), c = savedCredentials(f);
    pageLoginSignedOut(f);
    f.site.onHuman = () => { f.site.identity = () => ({status: 200, body: userDetails(member)}); };
    await connectWith(f, 'manual', c.credentials);
    assert.equal(c.seen.built, 0); assert.equal(c.seen.invokes, 0);
    assert.equal(humanWaits(f.site.calls), 1);
});
test('the live path: a signed-in browser attaches through consent alone, with or without a leftover marker', async t => {
    for (const suppressed of [false, true]) await t.test(suppressed ? 'leftover marker' : 'no marker', async child => {
        const f = await marriottEngineFixture(child, sitePages('account'), {bound: false}), c = savedCredentials(f);
        if (suppressed) await f.suppress();
        f.site.session = () => ({status: 500, body: {}});
        await connectWith(f, 'attach', c.credentials);
        assert.equal(c.seen.invokes, 0); assert.equal(humanWaits(f.site.calls), 0);
        const methods = f.site.calls.map(call => call.method), consent = methods.indexOf('consent.request');
        assert.equal(methods.filter(method => method === 'consent.request').length, 1);
        assert.deepEqual(reads(f.site.calls.slice(consent)).slice(0, 2), ['marriott.identity', 'marriott.identity'], 'a matching re-proof follows the Confirm');
        const state = await f.state.snapshot();
        assert.deepEqual(state.markers, {});
        assert.equal(state.binding!.identityDigest, (await hotelAccountProof(state.binding!.salt, member)).identityDigest);
    });
});

// ---- N3 review 2: a redirect during presentation that lets human.wait complete ----------------
test('a sign-in tab redirected during presentation with a negative proof is SESSION_UNKNOWN, never SIGNED_OUT', async t => {
    for (const [name, identity, session] of [
        ['identity 401', {status: 401, body: {}}, {status: 500, body: {}}],
        ['session false', {status: 200, body: {status: 'FAILURE'}}, {status: 200, body: {authenticated: false}}],
    ] as const) for (const bound of [true, false]) await t.test(`${name} ${bound ? 'bound' : 'unbound'}`, async child => {
        const f = await marriottEngineFixture(child, sitePages('form'), {bound}), c = savedCredentials(f);
        await f.suppress();
        const before = await f.state.snapshot();
        f.site.identity = () => identity; f.site.session = () => session;
        // The lifecycle's presentation race: the tab leaves the sign-in page while being activated, then settles.
        f.site.onHuman = () => { void f.site.load(loginTab(f.site)!, accountLanding); };
        const dispatch = f.site.dispatch.bind(f.site);
        f.site.dispatch = async (method, params) => { const result = await dispatch(method, params); if (method === 'human.wait') await new Promise(resolve => setTimeout(resolve, 20)); return result; };
        await assert.rejects(connectWith(f, bound ? 'check' : 'attach', c.credentials), (error: unknown) => error instanceof HotelError && error.code === 'SESSION_UNKNOWN');
        assert.equal(humanWaits(f.site.calls), 1); assert.equal(c.seen.invokes, 0);
        const after = await f.state.snapshot();
        assert.deepEqual(after.markers, before.markers); assert.deepEqual(after.binding, before.binding);
    });
});
