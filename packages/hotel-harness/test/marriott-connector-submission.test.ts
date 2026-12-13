import test from 'node:test';
import assert from 'node:assert/strict';
import {ConnectorError} from '../src/connector/client.js';
import type {CredentialRecovery} from '../src/connector/recovery.js';
import type {ConsumedReceipt, ReceiptConsumer} from '../src/connector/receipts.js';
import {type ConnectorSeams} from '../src/providers/connector-run.js';
import {runSignIn} from './fixtures/sign-in.js';
import {HotelError} from '../src/errors.js';
import {shortPages} from './fixtures/page-guard.js';
import {MarriottAccountDriver} from '../src/providers/marriott/connector-account.js';
import {marriottMethods} from '../src/providers/marriott/layers.js';
import {fastTiming, marriottEngineFixture, member, primitiveCall, userDetails, type Page, type Router} from './fixtures/marriott-connector.js';
import {simulatedWindow} from './fixtures/connector-operation.js';
import {humanLoginWindowMs} from '../src/connector/operation.js';

// N4: a saved-credential submission into the owned sign-in document, its signed receipt,
// and the read-only post-click settlement that must end before the next account proof.
const signIn = '<main><h1>Sign In</h1><form action="/sign-in.mi" method="post"><input type="text" name="userID"><input type="password" name="password"><button type="submit">Sign In</button></form></main>';
const accountLanding = 'https://www.marriott.com/loyalty/myAccount/default.mi';
const loginPath = '/mi/phoenix-account-auth/v1/login';
type Site = Awaited<ReturnType<typeof marriottEngineFixture>>;
/** The sign-in page's own login request goes through the page's (observable) fetch. */
const pages: Router = href => new URL(href).pathname.startsWith('/sign-in.mi') ? {html: signIn, setup: page => {
    const site = page.win.fetch;
    Object.defineProperty(page.win, 'fetch', {configurable: true, writable: true, value: async (raw: string, init?: RequestInit) =>
        new URL(raw, page.href).pathname === loginPath ? new Response(JSON.stringify({status: 'ok'}), {status: 200, headers: {'content-type': 'application/json'}}) : site(raw, init)});
}} : {html: '<main><h1>Marriott Bonvoy</h1></main>'};
const loginPage = (f: Site) => [...f.site.tabs.values()].find(tab => tab.page && new URL(tab.page.win.location.href).pathname === '/sign-in.mi')!.page!;

/** The fake browser routes observer reads/stops to the document the observer was installed on. */
function routeObservers(f: Site) {
    const owners = new Map<string, Page>(), dispatch = f.site.dispatch.bind(f.site);
    f.site.dispatch = async (method, params) => {
        if (method === 'network.read' || method === 'network.stop') {
            f.site.calls.push({method, params: structuredClone(params)});
            const page = owners.get(params.observer.id);
            if (!page) throw Object.assign(new Error('unknown observer'), {code: 'stale-handle'});
            // Under the current call's own budget, as the connector runs the observer command.
            return primitiveCall(page.fixture, method, params);
        }
        const result = await dispatch(method, params);
        if (method === 'network.observe') owners.set((result as {observer: {id: string}}).observer.id, f.site.open().find(page => page.document?.id === params.document.id)!);
        return result;
    };
}
type Effect = (page: Page, f: Site) => void;
/** A synthetic sealed channel: the document is requested exactly as production does, then the
 * fixture applies the site's reaction to one click and signs the receipt's mechanics/stage. */
function sealed(f: Site, effect: Effect, receipt: ConsumedReceipt = {mechanical: 'submitted', stage: 'done'}) {
    const seen = {invokes: 0, clickedAt: 0, document: ''};
    const credentials: NonNullable<ConnectorSeams['credentials']> = async (_operation, _directory, document) => ({
        invoke: async () => {
            seen.invokes++;
            seen.document = (await document()).id;
            seen.clickedAt = f.site.calls.length;
            effect(loginPage(f), f);
            return 'dispatched';
        },
        receipts: {consume: async () => receipt.mechanical, consumeReceipt: async () => receipt} as unknown as ReceiptConsumer,
    }) satisfies CredentialRecovery;
    return {seen, credentials};
}
async function run(f: Site, effect: Effect, receipt?: ConsumedReceipt) {
    routeObservers(f);
    // page-login signed-out before the submission: userDetails does not confirm, the sign-in form is stable.
    f.site.identity = () => ({status: 200, body: {status: 'FAILURE'}});
    f.site.session = () => ({status: 500, body: {}});
    const driver = new MarriottAccountDriver(fastTiming), summaries: string[] = [], s = sealed(f, effect, receipt);
    const result = runSignIn({source: 'marriott', profile: 'personal', methods: marriottMethods, driver: () => driver,
        onHumanLogin: () => undefined, onSubmission: line => summaries.push(line),
        seams: {sessions: f.sessions, assertWorker: () => undefined, connect: f.siteConnect, marriottTiming: fastTiming, credentials: s.credentials}});
    return {result, driver, summaries, seen: s.seen};
}
const after = (f: Site, from: number) => f.site.calls.slice(from).map(call => call.method);
const login = (page: Page, delayMs: number) => setTimeout(() => { void page.win.fetch(loginPath, {method: 'POST', body: JSON.stringify({userID: 'x', password: 'y'})}); }, delayMs);
const signedIn = (f: Site) => { f.site.identity = () => ({status: 200, body: userDetails(member)}); };
/** Event barriers on the driver's own observer reads: `when` resolves on the first network.read whose
 * facts satisfy the predicate, so the page's next step follows what the observer saw, not a timer.
 * `stallStateMs` delays the settlement loop's tab.state call to model slow scheduling. */
function observerReads(f: Site, stallStateMs = 0) {
    const waiting: {test: (facts: Map<string, string>) => boolean; resolve: () => void}[] = [], dispatch = f.site.dispatch.bind(f.site);
    f.site.dispatch = async (method, params) => {
        if (method === 'tab.state' && stallStateMs) await new Promise(r => setTimeout(r, stallStateMs));
        const result = await dispatch(method, params);
        if (method === 'network.read') {
            const facts = new Map((result as {facts: {id: string; value: unknown}[]}).facts.map(item => [item.id.replace(/^login\./, ''), String(item.value)]));
            for (const [i, wait] of waiting.entries()) if (wait.test(facts)) { waiting.splice(i, 1); wait.resolve(); break; }
        }
        return result;
    };
    return {when: (test: (facts: Map<string, string>) => boolean) => new Promise<void>(resolve => { waiting.push({test, resolve}); })};
}
const hold = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const pendingLogin = (facts: Map<string, string>) => facts.get('pending') === 'yes';
const answeredLogin = (facts: Map<string, string>) => facts.get('pending') === 'no' && facts.get('other-auth-method') === 'post' && facts.get('other-auth-outcome') === 'response';
for (const [name, stallStateMs] of [['', 0], [' (settlement polling stalled)', 300]] as const) test(`N4 delayed success${name}: readiness, observer, one dispatch, settlement on departure, then the proof`, async t => {
    const f = await marriottEngineFixture(t, pages);
    const r = await run(f, (page, site) => {
        // The departure follows the observed response, not a timer: observer installed, one dispatch,
        // login observed, departure, observer stopped, then the fresh proof.
        const reads = observerReads(site, stallStateMs);
        login(page, 30);
        void reads.when(answeredLogin).then(() => { signedIn(site); void site.site.load(page.tab, accountLanding); });
    });
    await r.result;
    assert.equal(r.seen.invokes, 1);
    const methods = after(f, r.seen.clickedAt), firstRead = methods.indexOf('fetch.read');
    // No userDetails/session request races the login: only read-only tab/page/observer reads until settlement ends.
    assert.ok(firstRead > 0);
    // The departure replaced the submitted document: its observer went with it, so no stop is sent to it.
    assert.deepEqual([...new Set(methods.slice(0, firstRead))].sort(), ['document.probe', 'network.read', 'tab.state']);
    const settlement = r.driver.submission!.settlement!;
    assert.equal(settlement.outcome, 'departed');
    assert.equal(settlement.observer['other-auth-count'], 'one'); assert.equal(settlement.observer['other-auth-outcome'], 'response'); assert.equal(settlement.observer['other-auth-http'], '2xx');
    assert.equal(r.driver.submission!.proof, 'authenticated');
    assert.ok((await f.state.snapshot()).attempt, 'a verified proof never clears the attempt record');
    // Before the fill the observer was installed on the same owned document that was submitted into.
    const observe = f.site.calls.find(call => call.method === 'network.observe')!.params as {document: {id: string}; endpoint: string};
    assert.deepEqual([observe.document.id, observe.endpoint], [r.seen.document, 'marriott.login-observer']);
    assert.equal(r.summaries.length, 1);
    assert.match(r.summaries[0]!, /^Marriott saved sign-in: receipt submitted at done; after the click departed in \d+s \(route [a-z.]+\); account-auth other-account-auth, other one post response 2xx json, .*; next proof authenticated\.$/);
    assert.doesNotMatch(r.summaries[0]!, /userID|SECRET|synthetic/);
});

// Live round 3 (2026-10-18): after the saved password was submitted (receipt done) the site
// navigated, and the settlement's next observer read against the old document was refused as
// `document-changed`. That is the expected departure, never UNEXPECTED_RESPONSE: the observer is
// dropped with its document, the fresh proof reads the current documents, and nothing is resubmitted.
test('live 3: a document change after the submit is a departure; the fresh proof decides and nothing is resubmitted', async t => {
    const f = await marriottEngineFixture(t, pages);
    let submitted: Page | undefined, navigated = false;
    const r = await run(f, page => { submitted = page; });
    // The first observer read after the click finds the site navigating to the signed-in landing;
    // as the real connector, an observer bound to a document its tab has left refuses as document-changed.
    const dispatch = f.site.dispatch.bind(f.site);
    f.site.dispatch = async (method, params) => {
        if ((method === 'network.read' || method === 'network.stop') && submitted) {
            if (!navigated) { navigated = true; signedIn(f); await f.site.load(submitted.tab, accountLanding); }
            if (submitted.tab.page !== submitted) { f.site.calls.push({method, params: structuredClone(params)}); throw Object.assign(new Error('departed document'), {code: 'document-changed'}); }
        }
        return dispatch(method, params);
    };
    await r.result;
    assert.equal(r.seen.invokes, 1, 'the saved password is never submitted again');
    const methods = after(f, r.seen.clickedAt);
    assert.equal(methods.includes('network.stop'), false, 'no stop is sent to the departed document');
    assert.equal(methods.filter(m => m === 'credentials.submit').length, 0);
    assert.equal(r.driver.submission!.settlement!.outcome, 'departed');
    assert.equal(r.driver.submission!.proof, 'authenticated');
});

// Live 2026-10-20 14:07 UTC: repeated login-route/notice samples were followed by a navigation
// between tab.state and the old document's notice probe. The connector reported unauthorized-origin;
// the next tab.state could observe the signed-in landing. This is navigation only in this bounded
// post-submit observation, never permission to replay the credential or accept the refusal as proof.
test('live 2026-10-20: an unauthorized-origin notice probe after navigation is followed to a signed-in home', async t => {
    const f = await marriottEngineFixture(t, pages);
    let submitted: Page | undefined, loginProbes = 0, refused = false, stateAfterRefusal = false, signedInRead = false;
    const r = await run(f, page => { submitted = page; });
    const dispatch = f.site.dispatch.bind(f.site);
    f.site.dispatch = async (method, params) => {
        const facts = method === 'document.probe' ? (params as {facts?: string[]}).facts : undefined;
        const noticeProbe = submitted && facts?.length === 1 && facts[0] === 'marriott.login-shape.notice-class';
        if (noticeProbe && ++loginProbes === 3) {
            signedIn(f);
            await f.site.load(submitted!.tab, accountLanding);
            refused = true;
            f.site.calls.push({method, params: structuredClone(params)});
            throw Object.assign(new Error('navigation committed'), {code: 'unauthorized-origin'});
        }
        if (refused && method === 'tab.state' && (params as {tab?: {id?: string}}).tab?.id === submitted?.tab.handle.id) stateAfterRefusal = true;
        if (stateAfterRefusal && method === 'fetch.read') signedInRead = true;
        return dispatch(method, params);
    };
    await r.result;
    assert.equal(loginProbes, 3, 'login-route probes precede the navigation refusal');
    assert.equal(stateAfterRefusal, true, 'the refusal is followed by a fresh tab.state observation');
    assert.equal(signedInRead, true, 'the fresh account proof reads the signed-in home');
    assert.equal(r.seen.invokes, 1, 'the saved password is never submitted again');
    const methods = after(f, r.seen.clickedAt);
    assert.equal(methods.includes('network.stop'), false, 'no stop is sent to the departed document');
    assert.equal(methods.filter(method => method === 'credentials.submit').length, 0, 'the credential is not replayed');
    assert.equal(r.driver.submission!.settlement!.outcome, 'departed');
    assert.equal(r.driver.submission!.proof, 'authenticated');
});

test('N4 review: a preparation answer followed by a pending login keeps the settlement open until the login answers', async t => {
    const prepare = '/mi/phoenix-account-auth/v1/key', timeline = {loginAnswered: 0, firstProof: 0};
    let release: () => void = () => undefined;
    // The site's own fetch, in place before the observer wraps it: a key request answers at once,
    // the login stays pending until released.
    const gated: Router = href => new URL(href).pathname.startsWith('/sign-in.mi') ? {html: signIn, setup: page => {
        const site = page.win.fetch;
        Object.defineProperty(page.win, 'fetch', {configurable: true, writable: true, value: async (raw: string, init?: RequestInit) => {
            const path = new URL(raw, page.href).pathname;
            if (path === prepare) return new Response('{}', {status: 200, headers: {'content-type': 'application/json'}});
            if (path === loginPath) { await new Promise<void>(resolve => { release = resolve; }); timeline.loginAnswered = Date.now(); return new Response('{}', {status: 200, headers: {'content-type': 'application/json'}}); }
            return site(raw, init);
        }});
    }} : {html: '<main><h1>Marriott Bonvoy</h1></main>'};
    const f = await marriottEngineFixture(t, gated);
    const r = await run(f, (page, site) => {
        const reads = observerReads(site);
        setTimeout(() => { void page.win.fetch(prepare); }, 10);
        login(page, 100);
        // The login stays pending past the quiet grace once the observer has seen it pending, then answers.
        void reads.when(pendingLogin).then(() => hold(2 * fastTiming.settleMs / 4 + 150)).then(() => release());
        void reads.when(answeredLogin).then(() => { signedIn(site); void site.site.load(page.tab, accountLanding); });
    });
    const dispatch = f.site.dispatch.bind(f.site);
    f.site.dispatch = async (method, params) => { if (method === 'fetch.read' && r.seen.invokes && !timeline.firstProof) timeline.firstProof = Date.now(); return dispatch(method, params); };
    await r.result;
    assert.ok(timeline.loginAnswered > 0, 'the login answered');
    assert.ok(timeline.firstProof >= timeline.loginAnswered, 'no userDetails/session read while the login was pending');
    assert.equal(r.driver.submission!.settlement!.observer['other-auth-count'], 'many');
    assert.notEqual(r.driver.submission!.settlement!.observer['other-auth-outcome'], 'pending');
});

test('N4 re-review: a later answered GET does not hide a pending login POST', async t => {
    const prepare = '/mi/phoenix-account-auth/v1/key', timeline = {loginAnswered: 0, firstProof: 0};
    let release: () => void = () => undefined;
    const gated: Router = href => new URL(href).pathname.startsWith('/sign-in.mi') ? {html: signIn, setup: page => {
        const site = page.win.fetch;
        Object.defineProperty(page.win, 'fetch', {configurable: true, writable: true, value: async (raw: string, init?: RequestInit) => {
            const path = new URL(raw, page.href).pathname;
            if (path === prepare) return new Response('{}', {status: 200, headers: {'content-type': 'application/json'}});
            if (path === loginPath) { await new Promise<void>(resolve => { release = resolve; }); timeline.loginAnswered = Date.now(); return new Response('{}', {status: 200, headers: {'content-type': 'application/json'}}); }
            return site(raw, init);
        }});
    }} : {html: '<main><h1>Marriott Bonvoy</h1></main>'};
    const f = await marriottEngineFixture(t, gated);
    // GET answered, then the login POST stays pending, then another GET answers (the newest
    // other-auth outcome reads `response` while the POST is still outstanding).
    const r = await run(f, (page, site) => {
        const reads = observerReads(site);
        setTimeout(() => { void page.win.fetch(prepare); }, 10);
        login(page, 100);
        let released = false;
        void reads.when(pendingLogin).then(() => { void page.win.fetch(prepare); return hold(2 * fastTiming.settleMs / 4 + 150); }).then(() => { released = true; release(); });
        void reads.when(facts => released && facts.get('pending') === 'no').then(() => { signedIn(site); void site.site.load(page.tab, accountLanding); });
    });
    const dispatch = f.site.dispatch.bind(f.site);
    f.site.dispatch = async (method, params) => { if (method === 'fetch.read' && r.seen.invokes && !timeline.firstProof) timeline.firstProof = Date.now(); return dispatch(method, params); };
    await r.result;
    assert.ok(timeline.loginAnswered > 0, 'the login answered');
    assert.ok(timeline.firstProof >= timeline.loginAnswered, 'no userDetails/session read while the login POST was pending');
    assert.equal(r.driver.submission!.settlement!.observer.pending, 'no');
});

test('N4 rejection and challenge: the notice settles the observation; no replay, the attempt record stays', async t => {
    for (const [name, text, notice] of [['rejection', 'The email or password you entered is incorrect.', 'credential-rejected'], ['challenge', 'Verify you are human', 'challenge']] as const) await t.test(name, async child => {
        const f = await marriottEngineFixture(child, pages);
        simulatedWindow(child);
        // The sign-in page stays where it is (same URL, the notice shown): the lifecycle completes a wait
        // only after the tab leaves the presented page, so this wait is still outstanding when the window's
        // end passes (simulated time).
        f.site.onHuman = () => { child.mock.timers.tick(humanLoginWindowMs); throw Object.assign(new Error('timeout'), {code: 'timeout'}); };
        const r = await run(f, page => {
            login(page, 20);
            setTimeout(() => { page.win.document.querySelector('main')!.insertAdjacentHTML('afterbegin', `<div role="alert">${text}</div>`); }, 60);
        });
        // The notice fails the saved layer; the check enters the one human phase, which ends at the window's
        // actual end: never a session, never a credential verdict.
        await assert.rejects(r.result, (error: unknown) => error instanceof HotelError && error.code === 'LOGIN_TIMEOUT'
            || assert.fail(`expected LOGIN_TIMEOUT; got code=${String((error as {code?: unknown})?.code)} step=${String((error as {step?: unknown})?.step)}`));
        assert.equal(r.seen.invokes, 1, 'exactly one submission, never replayed');
        const calls = f.site.calls.map(call => call.method), wait = calls.indexOf('human.wait');
        assert.equal(calls.filter(method => method === 'human.wait').length, 1, 'one bounded human wait');
        assert.ok(wait > 0 && !calls.slice(wait + 1).includes('fetch.read'), 'no proof follows a wait that never completed');
        assert.doesNotMatch(String(await r.result.then(() => '', (error: Error) => error.message)), /wrong|incorrect/i);
        const settlement = r.driver.submission!.settlement!;
        assert.equal(settlement.outcome, 'notice'); assert.equal(settlement.facts['notice-class'], notice);
        assert.ok((await f.state.snapshot()).attempt, 'an unverified outcome keeps the attempt record');
        assert.match(r.summaries[0]!, new RegExp(`notice ${notice}`));
    });
});

test('4c/A9: a pending navigation after the click is not departure; only the positive unregistered landing settles the submission', async t => {
    const f = await marriottEngineFixture(t, pages);
    let pending = false, departedAt = 0, clickAt = 0;
    const state = f.site.state.bind(f.site);
    // Chrome shows the sign-in tab mid-navigation: no committed URL, no document, no route.
    f.site.state = ((tab: never, observe?: boolean) => { const value = state(tab, observe); return pending && value.route === 'marriott.login' ? {...value, route: null, document: null} : value; }) as never;
    const r = await run(f, page => {
        clickAt = Date.now(); pending = true;
        setTimeout(() => { pending = false; signedIn(f); departedAt = Date.now(); void f.site.load(page.tab, accountLanding); }, 800);
    });
    let proofAt = 0;
    const dispatch = f.site.dispatch.bind(f.site);
    f.site.dispatch = async (method, params) => { if (method === 'fetch.read' && clickAt && !proofAt) proofAt = Date.now(); return dispatch(method, params); };
    await r.result;
    assert.equal(r.driver.submission!.settlement!.outcome, 'departed');
    assert.equal(r.driver.submission!.settlement!.route, 'unregistered', 'the positive 4c disposition, never the pending gap');
    assert.ok(departedAt > 0 && proofAt >= departedAt, 'no account proof started during the pending navigation');
});

test('N4 a quiet page never permits the proof (quiet expiry is the post-submit page timeout), and a not-submitted receipt is not observed', async t => {
    await t.test('quiet', async child => {
        shortPages(child, 1500);
        const f = await marriottEngineFixture(child, pages);
        let proofAt = 0, clickAt = 0;
        const r = await run(f, () => { clickAt = Date.now(); });
        const dispatch = f.site.dispatch.bind(f.site);
        f.site.dispatch = async (method, params) => { if (method === 'fetch.read' && clickAt && !proofAt) proofAt = Date.now(); return dispatch(method, params); };
        await assert.rejects(r.result, (error: unknown) => error instanceof HotelError && error.code === 'HOTEL_PAGE_TIMEOUT' && /^page-post-submit-[a-z]+-timeout$/.test(error.step ?? ''));
        assert.equal(proofAt, 0, 'no account proof follows a quiet expiry');
        assert.equal(r.driver.submission!.settlement, undefined, 'no settlement was established');
        assert.ok(f.site.calls.some(call => call.method === 'network.stop'), 'the observer is still stopped');
        assert.equal(f.site.calls.filter(call => call.method === 'human.wait').length, 0, 'a page timeout selects no human fallback');
    });
    await t.test('unknown (a cancellation raced the dispatched submit)', async child => {
        const f = await marriottEngineFixture(child, pages);
        const r = await run(f, () => undefined, {mechanical: 'unknown', stage: 'submit'});
        await assert.rejects(r.result);
        assert.equal(r.seen.invokes, 1, 'no replay');
        assert.ok((await f.state.snapshot()).attempt, 'unknown keeps the record');
    });
    await t.test('not-submitted', async child => {
        const f = await marriottEngineFixture(child, pages);
        const r = await run(f, () => undefined, {mechanical: 'not-submitted', stage: 'readiness'});
        await assert.rejects(r.result);
        assert.equal(r.driver.submission!.settlement!.outcome, 'not-submitted');
        assert.match(r.summaries[0]!, /receipt not-submitted at readiness; no click to observe/);
        assert.ok((await f.state.snapshot()).attempt, 'not-submitted never refunds the invocation slot or grants a replay');
        assert.equal(r.seen.invokes, 1);
    });
});

test('N4 readiness waits for the single sign-in form on one document before handing it over', async t => {
    const f = await marriottEngineFixture(t, href => new URL(href).pathname.startsWith('/sign-in.mi') ? {html: '<main><h1>Sign In</h1></main>', setup: (page, site) => {
        setTimeout(() => { page.win.document.querySelector('main')!.insertAdjacentHTML('beforeend', signIn); }, 100);
        pages(href, site);
    }} : {html: '<main></main>'});
    // The sign-in page renders its form late: the D1 proof sees no form, the session read signs out.
    routeObservers(f);
    f.site.identity = () => ({status: 200, body: {status: 'FAILURE'}});
    f.site.session = () => ({status: 401, body: {}});
    const driver = new MarriottAccountDriver(fastTiming), s = sealed(f, (page, site) => { void site.site.load(page.tab, accountLanding); signedIn(site); });
    await runSignIn({source: 'marriott', profile: 'personal', methods: marriottMethods, driver: () => driver, onHumanLogin: () => undefined, onSubmission: () => undefined,
        seams: {sessions: f.sessions, assertWorker: () => undefined, connect: f.siteConnect, marriottTiming: fastTiming, credentials: s.credentials}});
    assert.equal(s.seen.invokes, 1);
    const probes = f.site.calls.filter(call => call.method === 'document.probe' && (call.params as {facts: string[]}).facts.includes('marriott.login-event.recorder'));
    assert.ok(probes.length >= 2, 'two readiness reads (before the fill and after render) arm the recorder');
});

test('N4 a form that never becomes ready fails before the reservation and before dispatch', async t => {
    shortPages(t, 1500);
    const f = await marriottEngineFixture(t, href => new URL(href).pathname.startsWith('/sign-in.mi') ? {html: '<main><h1>Sign In</h1><div role="alert">Your account is locked.</div>' + signIn.slice('<main><h1>Sign In</h1>'.length)} : {html: '<main></main>'});
    routeObservers(f);
    f.site.identity = () => ({status: 200, body: {status: 'FAILURE'}});
    f.site.session = () => ({status: 401, body: {}});
    const driver = new MarriottAccountDriver(fastTiming);
    let effects = 0;
    const s = sealed(f, () => { effects++; });
    await assert.rejects(runSignIn({source: 'marriott', profile: 'personal', methods: marriottMethods, driver: () => driver, onHumanLogin: () => undefined, onSubmission: () => undefined,
        seams: {sessions: f.sessions, assertWorker: () => undefined, connect: f.siteConnect, marriottTiming: fastTiming, credentials: s.credentials}}),
        // A restrictive (account-locked) notice is a terminal stop of credential preparation, never a form.
        (error: unknown) => error instanceof HotelError && error.code === 'ACCESS_DENIED');
    assert.equal(effects, 0, 'nothing was dispatched');
    assert.equal(f.site.calls.some(call => call.method === 'network.observe'), false);
    assert.equal((await f.state.snapshot()).attempt, undefined, 'readiness failed before the attempt was reserved');
});

test('N4 cancellation during the settlement ends the run without a proof', async t => {
    const f = await marriottEngineFixture(t, pages), controller = new AbortController();
    routeObservers(f);
    f.site.identity = () => ({status: 200, body: {status: 'FAILURE'}});
    f.site.session = () => ({status: 500, body: {}});
    const driver = new MarriottAccountDriver(fastTiming);
    let clicked = 0;
    const s = sealed(f, () => { clicked = f.site.calls.length; setTimeout(() => controller.abort(), 50); });
    await assert.rejects(runSignIn({source: 'marriott', profile: 'personal', methods: marriottMethods, driver: () => driver, signal: controller.signal, onHumanLogin: () => undefined, onSubmission: () => undefined,
        seams: {sessions: f.sessions, assertWorker: () => undefined, connect: f.siteConnect, marriottTiming: fastTiming, credentials: s.credentials}}),
        (error: unknown) => error instanceof ConnectorError || error instanceof HotelError);
    assert.equal(s.seen.invokes, 1);
    assert.equal(after(f, clicked).includes('fetch.read'), false, 'no proof after a cancelled settlement');
    assert.ok((await f.state.snapshot()).attempt);
});
