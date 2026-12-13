import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {authAttemptState} from '../../hotel-state/src/auth-attempt.js';
import {ConnectorError} from '../src/connector/client.js';
import {InvocationAuth, type CredentialRecovery} from '../src/connector/recovery.js';
import type {ReceiptConsumer} from '../src/connector/receipts.js';
import {runWork, type ConnectorSeams} from '../src/providers/connector-run.js';
import {HotelError} from '../src/errors.js';
import {MarriottAccountDriver} from '../src/providers/marriott/connector-account.js';
import {marriottAccountMethods} from '../src/providers/marriott/connector-browser.js';
import {marriottSignIn} from './fixtures/sign-in.js';
import {verifyMarriottAccount} from '../src/providers/marriott/connector-account.js';
import {consumer, fastTiming, marriottEngineFixture, member, signedIn, userDetails} from './fixtures/marriott-connector.js';
import {simulatedWindow} from './fixtures/connector-operation.js';
import {humanLoginWindowMs} from '../src/connector/operation.js';

/** A sign-in that never completes, in simulated time: the person stays on the sign-in page for all but
 * the last 10 s of the window (one jump at the first wait); the rest of the phase runs at the clock's
 * one millisecond per event-loop turn, so the page reads keep their ordinary timing up to the window's
 * actual end. Returns the hook the site calls at the wait. */
function lateWindow(t: import('node:test').TestContext): () => void {
    simulatedWindow(t);
    let spent = false;
    return () => { if (!spent) { spent = true; t.mock.timers.tick(humanLoginWindowMs - 10000); } };
}
/** A sign-in tab that never leaves the presented page: the lifecycle completes a wait only after that
 * departure, so the wait is still outstanding when the window's end passes (simulated time). Returns
 * the hook the site calls at the wait. */
function outstandingWait(t: import('node:test').TestContext): () => never {
    simulatedWindow(t);
    return () => { t.mock.timers.tick(humanLoginWindowMs); throw Object.assign(new Error('timeout'), {code: 'timeout'}); };
}

const home = () => ({html: '<main><h1>Marriott Bonvoy</h1></main>'});
const driver = () => new MarriottAccountDriver(fastTiming);
const reads = (calls: {method: string; params: unknown}[]) => calls.filter(call => call.method === 'fetch.read').map(call => (call.params as {endpoint: string}).endpoint);
/** Diagnostic only: the closed code and step of an unexpected rejection. */
const closed = (error: unknown) => `code=${String((error as {code?: unknown})?.code)} step=${String((error as {step?: unknown})?.step)}`;
const rejects = (promise: Promise<unknown>, code: string) => assert.rejects(promise, (error: unknown) => (error instanceof HotelError || error instanceof ConnectorError) && error.code === code
    || assert.fail(`expected ${code}; got ${closed(error)}`));
/** Every private byte of the Marriott profile directory (route, legacy binding/markers, attempt record). */
const privateState = (f: {directory: string}) => Object.fromEntries(fs.readdirSync(f.directory).filter(name => !name.startsWith('.locks')).sort().map(name => [name, fs.statSync(path.join(f.directory, name)).isFile() ? fs.readFileSync(path.join(f.directory, name), 'utf8') : 'dir']));
const attempt = (f: {directory: string; profile: string}) => authAttemptState.readAuthAttempt(f.directory, 'marriott', f.profile);

test('a check proves the session from userDetails twice, with no consent and no state write', async t => {
    await t.test('no binding', async child => {
        const f = await marriottEngineFixture(child, home), before = privateState(f), op = await f.open('authentication');
        try { await verifyMarriottAccount(op, {driver: driver()}); } finally { await op.close(); }
        // Proof and final proof; each is userDetails twice across the fixed gap. A confirming
        // userDetails answer never consults the session endpoint.
        assert.deepEqual(reads(f.site.calls), ['marriott.identity', 'marriott.identity', 'marriott.identity', 'marriott.identity']);
        assert.equal(f.site.calls.some(call => call.method === 'human.wait'), false);
        assert.deepEqual(privateState(f), before);
        assert.ok([...f.site.tabs.values()].every(tab => tab.closed));
    });
});
test('each operation reads with one fresh observation salt, never a saved one', async t => {
    const f = await marriottEngineFixture(t, home), op = await f.open('authentication');
    try { await verifyMarriottAccount(op, {driver: driver()}); } finally { await op.close(); }
    const salts = new Set(f.site.calls.filter(call => call.method === 'fetch.read').map(call => (call.params as {salt: string}).salt));
    assert.equal(salts.size, 1); assert.equal(salts.has('b'.repeat(64)), false);
});
test('signed-out sessions go to the owned sign-in tab and need a fresh proof afterwards', async t => {
    const f = await marriottEngineFixture(t, home), op = await f.open('authentication');
    for (const body of [{authenticated: false}, null] as const) {
        // userDetails does not confirm: a signed-out session read, or userDetails itself answers 401.
        f.site.identity = () => body === null ? {status: 401, body: {}} : {status: 200, body: {status: 'FAILURE'}};
        f.site.session = () => body === null ? {status: 401, body: {}} : {status: 200, body};
        f.site.onHuman = () => { f.site.identity = () => ({status: 200, body: userDetails(member)}); f.site.session = () => ({status: 200, body: signedIn(consumer)}); };
        const local = body === null ? await f.open('authentication') : op;
        try { await verifyMarriottAccount(local, {driver: driver()}); } finally { await local.close(); }
        const human = f.site.calls.filter(call => call.method === 'tab.create' && (call.params as {route: string}).route === 'marriott.login');
        assert.ok(human.length >= 1); assert.ok(f.site.calls.some(call => call.method === 'human.wait'));
    }
});
test('unavailable, inconsistent and refused account reads are finite outcomes', async t => {
    const failure = {status: 200, body: {status: 'FAILURE'}};
    // An unknown session enters the one human phase. The sign-in tab never leaves the presented page, so
    // its wait ends only at the window's actual end (simulated). A refusal stays terminal at once.
    for (const [name, session, identity, code] of [
        ['identity status', undefined, failure, 'LOGIN_TIMEOUT'],
        ['unauthenticated memState', {status: 200, body: {authenticated: true, data: {consumerID: consumer, AriesCommon: {memState: 'unauthenticated'}}}}, failure, 'LOGIN_TIMEOUT'],
        ['identity server error', undefined, {status: 500, body: {}}, 'LOGIN_TIMEOUT'],
        ['refused', undefined, {status: 403, body: {}}, 'ACCESS_DENIED'],
        ['refused session', {status: 403, body: {}}, failure, 'ACCESS_DENIED'],
    ] as const) await t.test(name, async child => {
        const f = await marriottEngineFixture(child, home);
        if (code === 'LOGIN_TIMEOUT') f.site.onHuman = outstandingWait(child);
        const op = await f.open('authentication');
        if (session) f.site.session = () => session;
        if (identity) f.site.identity = () => identity;
        try { await rejects(verifyMarriottAccount(op, {driver: driver()}), code); } finally { await op.close(true); }
    });
});
test('two valid positive samples authenticate even when their members differ', async t => {
    const f = await marriottEngineFixture(t, home), op = await f.open('authentication');
    let count = 0;
    f.site.identity = () => ({status: 200, body: userDetails(++count % 2 === 0 ? '987654321' : member)});
    try { await verifyMarriottAccount(op, {driver: driver()}); } finally { await op.close(); }
    assert.equal(count, 4);
});

// ---- observed live: the session endpoint answers HTTP 500 for an existing browser state -----------
test('a session read failing with 500 while userDetails confirms the member is authenticated', async t => {
    const f = await marriottEngineFixture(t, home), before = privateState(f), op = await f.open('authentication');
    f.site.session = () => ({status: 500, body: {}});
    try { await verifyMarriottAccount(op, {driver: driver()}); } finally { await op.close(); }
    assert.deepEqual(privateState(f), before);
    assert.equal(f.site.calls.some(call => call.method === 'human.wait'), false);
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
/** The current sign-in tab: the latest open one (an earlier operation's tab is closed). */
const loginTab = (site: Awaited<ReturnType<typeof marriottEngineFixture>>['site']) => [...site.tabs.values()].filter(tab => !(tab as {closed?: boolean}).closed && tab.page && new URL(tab.page.href).pathname === '/sign-in.mi').at(-1);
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
test('remembered member (user-confirmed live 2026-10-18): userDetails status other with a string member twice is signed-out and saved-eligible, without page evidence', async t => {
    const r = await proveOnce(t, 'none', site => { site.identity = () => ({status: 200, body: {status: 'FAILURE', memberNumber: '123456789'}}); site.session = () => ({status: 500, body: {}}); });
    assert.deepEqual([r.result, r.reason], [{status: 'signed-out'}, 'remembered-member']);
    assert.deepEqual(r.endpoints, ['marriott.identity', 'marriott.identity'], 'no session read');
});
test('D1: identity other plus a redirect stays unavailable even when the session read says authenticated', async t => {
    const r = await proveOnce(t, 'redirect', site => { site.identity = nonconfirming['identity other']; });
    assert.equal(r.result.status, 'unavailable');
});
test('D1: a sign-in tab that changes between the two samples is a changed context or unavailable, never signed-out', async t => {
    await t.test('the sign-in document is replaced (no page evidence, never a veto)', async child => {
        let count = 0;
        const r = await proveOnce(child, 'form', site => {
            site.session = () => ({status: 500, body: {}});
            site.identity = () => { if (++count === 2) void site.load(loginTab(site)!, 'https://www.marriott.com/sign-in.mi'); return {status: 200, body: {status: 'FAILURE'}}; };
        });
        assert.equal(r.result.status, 'unavailable');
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
test('a single positive or reverse mixed identity samples defeat both predicates', async t => {
    for (const order of [['positive', 'other'], ['other', 'positive', 'other'], ['positive', '5xx']] as const) await t.test(order.join(' then '), async child => {
        let count = 0;
        const r = await proveOnce(child, 'form', site => {
            site.session = () => ({status: 500, body: {}});
            site.identity = () => { const kind = order[count++]; return kind === 'positive' ? {status: 200, body: userDetails(member)} : kind === '5xx' ? {status: 500, body: {}} : {status: 200, body: {status: 'FAILURE'}}; };
        });
        assert.equal(r.result.status, 'unavailable');
    });
});

// Live 2026-10-21: no person signed in; Marriott's remembered state became positive.
const remembered = {status: 200, body: {status: 'FAILURE', memberNumber: member}};
const positiveEmpty = {status: 200, body: {status: 'SUCCESS', memberNumber: ''}};
const commandWithoutCredentials = (f: Awaited<ReturnType<typeof marriottEngineFixture>>, onHumanLogin: () => void, work: () => Promise<number>, makeDriver = driver, invocation?: InvocationAuth) =>
    runWork({source: 'marriott', profile: 'personal', methods: marriottAccountMethods, driver: makeDriver, onHumanLogin, invocation,
        seams: {sessions: f.sessions, connect: f.siteConnect, assertWorker: () => assert.fail('no credential preparation'), credentials: async () => assert.fail('no saved attempt')}}, work);

test('a remembered-to-positive transition confirms within the initial proof and continues without sign-in', async t => {
    const f = await marriottEngineFixture(t, sitePages('form'));
    let identities = 0, notices = 0, work = 0;
    f.site.identity = () => ++identities === 1 ? remembered : positiveEmpty;
    assert.equal(await commandWithoutCredentials(f, () => notices++, async () => ++work), 1);
    assert.equal(identities, 5, 'three initial reads, then two final reads');
    assert.equal(notices, 0); assert.equal(humanWaits(f.site.calls), 0); assert.equal(work, 1); assert.equal(attempt(f), undefined);
    assert.ok(reads(f.site.calls).every(endpoint => endpoint === 'marriott.identity'));
});

test('a silent transition after the human wait confirms consecutive positives and resumes original work once', async t => {
    const f = await marriottEngineFixture(t, sitePages('form')), invocation = new InvocationAuth();
    let afterWait = 0, notices = 0, work = 0;
    // A closed saved layer isolates the human boundary; A/B did not establish why it was skipped.
    invocation.veto();
    f.site.identity = () => remembered;
    f.site.onHuman = () => {
        void f.site.load(loginTab(f.site)!, accountLanding);
        f.site.identity = () => ++afterWait === 1 ? remembered : positiveEmpty;
    };
    assert.equal(await commandWithoutCredentials(f, () => notices++, async () => ++work, driver, invocation), 1);
    assert.equal(afterWait, 5, 'post-wait nonconfirming/positive/positive and the final positive pair');
    assert.equal(notices, 1); assert.equal(humanWaits(f.site.calls), 1); assert.equal(work, 1); assert.equal(attempt(f), undefined);
});

test('a session that becomes signed in during human-tab preparation continues without a human request', async t => {
    const f = await marriottEngineFixture(t, sitePages('form')), invocation = new InvocationAuth();
    let notices = 0, work = 0;
    // Isolate this boundary without inferring the live command's reason for skipping saved credentials.
    invocation.veto();
    f.site.identity = () => remembered;
    const makeDriver = () => {
        const d = driver(), prepare = d.humanTab.bind(d);
        d.humanTab = async operation => {
            const tab = await prepare(operation);
            f.site.identity = () => positiveEmpty;
            return tab;
        };
        return d;
    };
    assert.equal(await commandWithoutCredentials(f, () => notices++, async () => ++work, makeDriver, invocation), 1);
    assert.equal(notices, 0); assert.equal(humanWaits(f.site.calls), 0); assert.equal(work, 1); assert.equal(attempt(f), undefined);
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
        assert.deepEqual(Object.keys(r.result).sort(), ['capturedAt', 'owner', 'status'], 'no member value or digest leaves the driver');
        assert.deepEqual(r.endpoints, ['marriott.identity', 'marriott.identity']);
        assert.equal(r.site.calls.some(call => call.method === 'tab.create' && (call.params as {route: string}).route === 'marriott.login'), false);
    });
});
test('a success with a numeric member is unavailable: no coercion', async t => {
    const r = await proveOnce(t, 'form', site => { site.identity = () => ({status: 200, body: {status: 'SUCCESS', memberNumber: 123456789}}); site.session = () => ({status: 401, body: {}}); });
    assert.equal(r.result.status, 'unavailable');
    assert.deepEqual(r.endpoints, ['marriott.identity']);
});
test('live round 4: a success with an empty, null or absent member is authenticated', async t => {
    for (const memberNumber of ['', null, undefined]) await t.test(String(memberNumber), async child => {
        const r = await proveOnce(child, 'form', site => { site.identity = () => ({status: 200, body: {status: 'SUCCESS', memberNumber}}); site.session = () => ({status: 401, body: {}}); });
        assert.equal(r.result.status, 'authenticated');
        assert.deepEqual(r.endpoints, ['marriott.identity', 'marriott.identity']);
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
        // Never authenticated; the remembered-member state (user-confirmed live) is signed out even without page evidence.
        assert.equal(r.result.status, 'signed-out');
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
    try { await verifyMarriottAccount(op, {driver: driver()}); } finally { await op.close(); }
    assert.equal(f.site.calls.filter(call => call.method === 'tab.create' && (call.params as {route: string}).route === 'marriott.login').length, 1);
    assert.equal(f.site.calls.filter(call => call.method === 'human.wait').length, 1);
    assert.equal(reads(f.site.calls).includes('marriott.session'), false);
});

// ---- N3: a redirected sign-in tab is resolved by proof, never by the redirect itself ----------
const humanWaits = (calls: {method: string}[]) => calls.filter(call => call.method === 'human.wait').length;
test('a sign-in tab that redirects because the browser is signed in resolves by a fresh proof, not unauthorized-action', async t => {
    for (const login of ['account', 'redirect'] as const) await t.test(login, async child => {
        const f = await marriottEngineFixture(child, sitePages(login)), before = privateState(f), op = await f.open('authentication');
        // The first proof cannot confirm (userDetails 5xx); the browser is in fact signed in.
        let count = 0;
        f.site.identity = () => ++count <= 2 ? {status: 503, body: {}} : {status: 200, body: userDetails(member)};
        f.site.session = () => ({status: 500, body: {}});
        try { await verifyMarriottAccount(op, {driver: driver()}); } finally { await op.close(); }
        assert.deepEqual(privateState(f), before);
        // The full fresh proof at the human boundary confirms either landing before presentation.
        assert.equal(humanWaits(f.site.calls), 0, 'a positively proved session needs no presentation');
        assert.ok([...f.site.tabs.values()].every(tab => tab.closed));
    });
});
// The unregistered account landing (4c) has no presentation: an explicit unknown. The registered home
// page the other redirect lands on is handed to human.wait, which the connector refuses to present
// (not the sign-in page): that refusal is the truthful outcome, never a human retry or a fresh proof.
test('a redirected sign-in tab without a confirming proof is an explicit unknown or the connector\'s refusal, never SIGNED_OUT', async t => {
    for (const [login, code] of [['account', 'SESSION_UNKNOWN'], ['redirect', 'unauthorized-action']] as const) await t.test(login, async child => {
        const f = await marriottEngineFixture(child, sitePages(login)), before = privateState(f), op = await f.open('authentication');
        f.site.identity = () => ({status: 200, body: {status: 'FAILURE'}});
        f.site.session = () => ({status: 200, body: {authenticated: false}});
        try { await rejects(verifyMarriottAccount(op, {driver: driver()}), code); } finally { await op.close(true); }
        assert.deepEqual(privateState(f), before);
    });
});

test('a human sign-in that lands on the account page counts only through the fresh proof after it', async t => {
    for (const after of ['positive', 'other'] as const) await t.test(after, async child => {
        const f = await marriottEngineFixture(child, sitePages('form'));
        // 'other' never confirms: the one human phase runs to its window's actual end, in simulated time.
        const late = after === 'other' ? lateWindow(child) : undefined;
        const before = privateState(f), op = await f.open('authentication');
        f.site.identity = () => ({status: 200, body: {status: 'FAILURE'}});
        f.site.session = () => ({status: 500, body: {}});
        f.site.onHuman = () => {
            late?.();
            void f.site.load(loginTab(f.site)!, accountLanding);
            if (after === 'positive') f.site.identity = () => ({status: 200, body: userDetails(member)});
        };
        const run = verifyMarriottAccount(op, {driver: driver()});
        try { if (after === 'positive') await run; else await rejects(run, 'LOGIN_TIMEOUT'); } finally { await op.close(true); }
        assert.deepEqual(privateState(f), before);
        assert.equal(humanWaits(f.site.calls), 1);
    });
});

// ---- N3: the finished product's automatic sign-in stays reachable through page-login --------
type Site = Awaited<ReturnType<typeof marriottEngineFixture>>;
/** A synthetic sealed channel: one dispatch into the owned sign-in document, after which the site
 * signs the browser in and lands on the account page. Records whether the attempt was reserved. */
function savedCredentials(f: Site, outcome: 'dispatched' | 'not-enrolled' = 'dispatched') {
    const seen = {built: 0, invokes: 0, reserved: [] as boolean[], document: '' as string};
    const credentials: NonNullable<ConnectorSeams['credentials']> = async (_operation, _directory, document) => {
        seen.built++;
        return {invoke: async ticket => {
            seen.invokes++;
            seen.reserved.push(attempt(f)?.attemptId === ticket.ticket.id);
            seen.document = (await document()).id;
            if (outcome !== 'dispatched') return outcome;
            f.site.identity = () => ({status: 200, body: userDetails(member)});
            void f.site.load(loginTab(f.site)!, accountLanding);
            return 'dispatched';
        }, receipts: {consume: async () => 'submitted'} as unknown as ReceiptConsumer} satisfies CredentialRecovery;
    };
    return {seen, credentials};
}
const pageLoginSignedOut = (f: Site) => { f.site.identity = () => ({status: 200, body: {status: 'FAILURE'}}); f.site.session = () => ({status: 500, body: {}}); };
const connectWith = (f: Site, credentials: NonNullable<ConnectorSeams['credentials']>) =>
    marriottSignIn('personal', {sessions: f.sessions, onHumanLogin: () => undefined,
        connector: {assertWorker: () => undefined, connect: f.siteConnect, marriottTiming: fastTiming, credentials}});
test('a page-login signed-out proof dispatches saved credentials once, after reserving its attempt record', async t => {
    await t.test('check', async child => {
        const f = await marriottEngineFixture(child, sitePages('form')), c = savedCredentials(f);
        pageLoginSignedOut(f);
        assert.equal(attempt(f), undefined);
        await connectWith(f, c.credentials);
        assert.equal(c.seen.invokes, 1); assert.deepEqual(c.seen.reserved, [true], 'the record names the ticket before dispatch');
        assert.equal(humanWaits(f.site.calls), 0);
        assert.ok(attempt(f), 'a verified sign-in never clears the record');
        // The sealed submission used the owned sign-in tab's document sampled by page-login: one sign-in tab
        // for the shared operation's proof, then one for the sign-in operation's.
        assert.equal(f.site.calls.filter(call => call.method === 'tab.create' && (call.params as {route: string}).route === 'marriott.login').length, 2);
    });
});
test('a recent attempt does not block a new saved attempt', async t => {
    await t.test('check', async child => {
        const f = await marriottEngineFixture(child, sitePages('form')), c = savedCredentials(f);
        await f.suppress(); pageLoginSignedOut(f);
        const before = attempt(f)!;
        await connectWith(f, c.credentials);
        assert.equal(c.seen.invokes, 1); assert.equal(humanWaits(f.site.calls), 0);
        assert.notEqual(attempt(f)!.attemptId, before.attemptId);
    });
});
test('the live path: a signed-in browser checks through the session alone, with or without a recent attempt', async t => {
    for (const suppressed of [false, true]) await t.test(suppressed ? 'recent attempt' : 'no attempt', async child => {
        const f = await marriottEngineFixture(child, sitePages('account')), c = savedCredentials(f);
        if (suppressed) await f.suppress();
        const before = privateState(f);
        f.site.session = () => ({status: 500, body: {}});
        await connectWith(f, c.credentials);
        assert.equal(c.seen.built, 0); assert.equal(humanWaits(f.site.calls), 0);
        assert.deepEqual(privateState(f), before);
    });
});

// ---- N3 review 2: a redirect during presentation that lets human.wait complete ----------------
test('a login sign-in tab redirected during presentation with a negative proof ends at the window\'s end as LOGIN_TIMEOUT, never SIGNED_OUT', async t => {
    for (const [name, identity, session] of [
        ['identity 401', {status: 401, body: {}}, {status: 500, body: {}}],
        ['session false', {status: 200, body: {status: 'FAILURE'}}, {status: 200, body: {authenticated: false}}],
    ] as const) await t.test(name, async child => {
        // Saved credentials are unavailable, so the sign-in hands over to the human. The sign-in never
        // completes: the one human phase runs to its window's actual end, in simulated time.
        const f = await marriottEngineFixture(child, sitePages('form')), c = savedCredentials(f, 'not-enrolled'), late = lateWindow(child);
        f.site.identity = () => identity; f.site.session = () => session;
        // The lifecycle's presentation race: the tab leaves the sign-in page while being activated, then
        // settles on the account landing (a registered sign-in landing, so the wait legally completes).
        f.site.onHuman = () => { late(); void f.site.load(loginTab(f.site)!, accountLanding); };
        const dispatch = f.site.dispatch.bind(f.site);
        f.site.dispatch = async (method, params) => { const result = await dispatch(method, params); if (method === 'human.wait') await new Promise(resolve => setTimeout(resolve, 20)); return result; };
        await assert.rejects(connectWith(f, c.credentials), (error: unknown) => error instanceof HotelError && error.code === 'LOGIN_TIMEOUT'
            || assert.fail(`expected LOGIN_TIMEOUT; got ${closed(error)}`));
        assert.equal(humanWaits(f.site.calls), 1); assert.equal(c.seen.invokes, 1);
        assert.ok(attempt(f), 'the reserved attempt survives');
    });
});
