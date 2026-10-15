// B1-release acceptance: Hilton account captures are released within the inspection that read
// them, fresh native state is read on every eligible inspection, the pending pause is bounded,
// and every SDK false passes stabilization and the final document check. Synthetic pages only
// (Rule 11): the Hilton page model over real HotelPrimitives and packaged injections, and the
// Chrome-shaped tab under the composed executor and the real tab lifecycle. Policy cases run
// production verifyAccount / HotelRecoveryPolicy with isolated state and real profile locks;
// the credential seam calls the production credential-document selector, then stops.
// Ported from the B1 reviews (b1-r/verdict.md, verdict-2.md, verdict-3.md); local wrappers only.
import assert from 'node:assert/strict';
import test, {type TestContext} from 'node:test';
import {randomHex} from '../../browser-extension/src/hotel/connector/transport/wire.js';
import {ConnectorError} from '../src/connector/client.js';
import {HotelRecoveryPolicy, type CredentialRecovery} from '../src/connector/recovery.js';
import {verifyAccount} from '../src/providers/connector-run.js';
import {hiltonMethods} from '../src/providers/hilton/account.js';
import {delay, HiltonAccountDriver, hiltonHomeURL, hiltonLoginURL} from '../src/providers/hilton/connector-account.js';
import type {HiltonOperation} from '../src/providers/hilton/connector-observation.js';
import {Sessions} from '../src/session.js';
import {hiltonChrome, hiltonEntry, ownedConnect, signedInSdk} from './fixtures/account-diagnostics.js';
import {localFixture} from './fixtures/connector-operation.js';
import {cookie, FixtureOperation, guest, member, salt, type Scenario} from './fixtures/hilton-connector.js';

const env = "window.__ENV={APP_NAME:'dx_shop_search_app',DX_GRAPHQL_CLIENT_URI:'/graphql/customer',BROWSER_DX_GQL_URI:'/graphql/customer',DX_AUTH_API_CUSTOMER_APP_ID:'fixture-app'}";
const loginForm = '<script id="__NEXT_DATA__" type="application/json">{}</script><form><input type="text" name="username"><input type="password" name="password"><button type="submit">Sign In</button></form>';
const login = '<h1>Sign In</h1>' + loginForm;
const titledLogin = '<title>Hilton Honors Login</title>' + login;
const guestFetch = (win: any, onRequest = () => {}) => { win.fetch = async (_url: unknown, init: any) => { onRequest(); const input = JSON.parse(init.body); return new Response(JSON.stringify({data: {guest: {guestId: input.variables.guestId, hhonors: {hhonorsNumber: member}}}}), {status: 200, headers: {'content-type': 'application/json'}}); }; };
const capped = (ms: number, signal: AbortSignal) => delay(Math.min(ms, 100), signal);

/** One clock for the driver, the connector checks and the page captures. */
function controlled(t: TestContext) {
    const real = Date.now.bind(Date);
    let now = real();
    t.mock.method(Date, 'now', () => now);
    return {get now() { return now; }, advance(ms: number) { now += ms; }};
}
/** Both capture ledgers of the page model: N1's (the fixture budget) and N3's. */
const ledgers = (op: FixtureOperation) => {
    const n3 = [...((op as any).primitives.operations as Map<string, any>).values()][0];
    return {n1: op.budget.captures.size, n1Bytes: op.budget.captureBytes, n3: n3 ? n3.captures.size as number : 0};
};
/** Records the peak of both ledgers after every call and every connector error. */
function watched(op: FixtureOperation, before?: (method: string, params: any) => void, after?: (method: string, params: any, result: any) => void) {
    const call = op.call.bind(op), stats = {peak: 0, peakN3: 0, errors: [] as string[]};
    op.call = (async (method: any, params: any, options: any) => {
        before?.(method, params);
        let result: any;
        try { result = await call(method, params, options); } catch (error: any) { stats.errors.push(method + ':' + error?.code); throw error; }
        const l = ledgers(op); stats.peak = Math.max(stats.peak, l.n1); stats.peakN3 = Math.max(stats.peakN3, l.n3);
        after?.(method, params, result);
        return result;
    }) as typeof op.call;
    return stats;
}
/** Production policy seams: real profile locks and a credential seam that selects the
 * credential document, counts the synthetic dispatch and stops before any credential. */
function policySeams(h: Awaited<ReturnType<typeof hiltonEntry>>, connect = h.connector.connect, invoke?: CredentialRecovery['invoke'], realLocks = true) {
    const counted = {invocations: 0};
    const credentials = async (_op: unknown, _directory: unknown, document: () => Promise<unknown>): Promise<CredentialRecovery> => ({
        invoke: invoke ?? (async () => { await document(); counted.invocations++; throw new Error('SYNTHETIC_DISPATCH_STOP'); }), receipts: {consume: async () => 'submitted'} as never});
    // Real locks spawn one OS lock per local transaction (about 0.3 s each). The long controlled-clock
    // polling cases (hundreds of calls) keep the fixture's re-entrancy-checking sessions, as the reviews did.
    return {counted, seams: {...h.connector, connect, sessions: realLocks ? new Sessions(h.f.sessions.root) : h.f.sessions, credentials: credentials as never}};
}
const check = (driver: HiltonAccountDriver, seams: object, action: 'check' | 'manual' = 'check') =>
    verifyAccount({source: 'hilton', profile: 'transport', action, methods: hiltonMethods, driver: () => driver, signal: new AbortController().signal, seams: seams as never, onHumanLogin: () => {}}).then(() => 'verified', (error: any) => error.code ?? error.message);

// ---- Original B1-1 budget probes and the default 20 s window ----

test('B1-1: pending inspections past the 64-capture budget keep reading fresh state and hold at most one inspection', async t => {
    for (const [path, inspections] of [['native', 30], ['native', 70], ['sdk-pending', 70]] as const) {
        const c = controlled(t), op = new FixtureOperation({native: true, signedIn: false});
        let waits = 0;
        const stats = watched(op, method => {
            if (method !== 'tab.wait') return;
            waits++;
            for (const page of (op as any).all) {
                if (path === 'sdk-pending') page.win.eval('window.authClient={getIsLoggedIn:()=>false}');
                if (waits >= inspections) page.win.eval(signedInSdk());
            }
        });
        const driver = new HiltonAccountDriver({windowMs: 600000, pause: async ms => { c.advance(ms); }});
        const evidence = await driver.prove(op, salt);
        assert.equal(evidence.status, 'authenticated', `${path} ${inspections}`);
        assert.ok(waits >= inspections);
        assert.deepEqual(stats.errors, [], 'no polling-generated buffer-exhausted');
        assert.ok(stats.peak <= 7 && stats.peakN3 <= 7, `at most seven captures at once (${stats.peak}/${stats.peakN3})`);
        if (evidence.status === 'authenticated') assert.deepEqual([...op.budget.captures.keys()], [evidence.candidate.id], 'only the candidate is retained');
        assert.equal(ledgers(op).n3, 1);
        await driver.settle(op); op.close(); c.advance(0); t.mock.restoreAll();
    }
});

test('B1-1: the default 20 s window with absent SDK and configuration stays unavailable with its last stage', async t => {
    for (const absent of ['configuration', 'session'] as const) {
        const c = controlled(t), op = new FixtureOperation({native: true, signedIn: false});
        const stats = watched(op, method => { if (method === 'tab.wait' && absent === 'configuration') for (const page of (op as any).all) delete page.win.__ENV; });
        const driver = new HiltonAccountDriver({pause: async ms => { c.advance(ms); }});
        const started = c.now;
        assert.equal((await driver.prove(op, salt)).status, 'unavailable');
        assert.ok(c.now - started <= 20000);
        assert.deepEqual(stats.errors, []);
        assert.ok(stats.peak <= 3, `one inspection's reads (${stats.peak})`);
        assert.deepEqual(ledgers(op), {n1: 0, n1Bytes: 0, n3: 0}, 'both ledgers and their bytes return to empty');
        assert.match(driver.trace.step()!, absent === 'configuration' ? /^hilton-account-initial-expired-stage-native-config-pending-document-complete-polls-\d+$/ : /^hilton-account-initial-expired-stage-sdk-missing-document-complete-polls-\d+$/);
        const metadata = op.calls.filter(call => call.params?.operation === 'hilton.configuration').length, polls = driver.trace.polls;
        assert.equal(metadata, polls, 'configuration is read fresh on every inspection');
        await driver.settle(op); op.close(); t.mock.restoreAll();
    }
});

test('non-pending parity: outcomes, method sequences and pauses match the baseline driver; releases are the only added calls', async () => {
    // Baseline rows recorded by the reviews (b1-r review-label-parity.json, baseline d20e9f2).
    const baseline: Record<string, {scenario: Scenario; result: string; calls: string; pauses: number[]}> = {
        sdk_in: {scenario: {}, result: 'authenticated', calls: 'tab.create:hilton.home tab.wait:interactive sdk.read:hilton.session tab.state tab.close', pauses: []},
        sdk_out: {scenario: {signedIn: false}, result: 'signed-out', calls: 'tab.create:hilton.home tab.wait:interactive sdk.read:hilton.session tab.state document.probe sdk.read:hilton.session tab.state document.probe sdk.read:hilton.session tab.state tab.close', pauses: [1500, 3000]},
        native_in: {scenario: {native: true}, result: 'authenticated', calls: 'tab.create:hilton.home tab.wait:interactive sdk.read:hilton.session sdk.read:hilton.configuration sdk.read:hilton.native-metadata fetch.read:hilton.guest tab.state tab.close', pauses: []},
        denied: {scenario: {heading: 'Access Denied'}, result: 'ACCESS_DENIED', calls: 'tab.create:hilton.home tab.wait:interactive sdk.read:hilton.session tab.state tab.close', pauses: []},
        native_mismatch: {scenario: {native: true, onGuest: () => ({data: {guest: {guestId: '999999999999', hhonors: {hhonorsNumber: member}}}})}, result: 'SITE_CHANGED', calls: 'tab.create:hilton.home tab.wait:interactive sdk.read:hilton.session sdk.read:hilton.configuration sdk.read:hilton.native-metadata fetch.read:hilton.guest tab.close', pauses: []},
    };
    for (const [name, expected] of Object.entries(baseline)) {
        const op = new FixtureOperation(expected.scenario), pauses: number[] = [];
        const driver = new HiltonAccountDriver({pause: async ms => { pauses.push(ms); }});
        try {
            const result = await driver.prove(op, salt).then(value => value.status, (error: any) => error.code);
            const retained = ledgers(op);
            await driver.settle(op);
            const calls = op.calls.filter(call => call.method !== 'private.release').map(call => call.method + ((call.params?.operation ?? call.params?.endpoint ?? call.params?.ready ?? call.params?.route) ? ':' + (call.params?.operation ?? call.params?.endpoint ?? call.params?.ready ?? call.params?.route) : '')).join(' ');
            assert.deepEqual({result, calls, pauses}, {result: expected.result, calls: expected.calls, pauses: expected.pauses}, name);
            const reads = op.calls.filter(call => call.method === 'sdk.read' || call.method === 'fetch.read').length, releases = op.calls.filter(call => call.method === 'private.release').length;
            assert.equal(releases, reads - (result === 'authenticated' ? 1 : 0), name);
            assert.deepEqual([retained.n1, retained.n3], result === 'authenticated' ? [1, 1] : [0, 0], name);
        } finally { op.close(); }
    }
});

// ---- Late SDK arrival, extended window, round trip and slow creation ----

/** A native-pending page whose SDK (or native state) changes on the controlled clock. */
async function timed(t: TestContext, mode: 'late-sdk' | 'late-sdk-31s' | 'stage-round-trip-late' | 'slow-create') {
    const c = controlled(t), op = new FixtureOperation({native: true, signedIn: false});
    let start = c.now, polls = 0, documents = new Set<string>();
    const stats = watched(op, (method, params) => {
        if (method === 'sdk.read') documents.add(params.document.id);
        if (method !== 'tab.wait') return;
        polls++;
        for (const page of (op as any).all) {
            if (mode === 'stage-round-trip-late') {
                if (polls === 2) page.win.eval('window.authClient={getIsLoggedIn:()=>false}');
                if (polls === 3) { delete page.win.authClient; page.win.document.cookie = cookie(); }
            }
            if (mode === 'late-sdk' && c.now - start >= 18000 || mode === 'late-sdk-31s' && c.now - start >= 31000) page.win.eval(signedInSdk());
        }
    }, method => {
        if (method === 'tab.create' && mode === 'stage-round-trip-late') c.advance(16000);
        if (method === 'tab.create' && mode === 'slow-create') c.advance(1200);
    });
    const driver = new HiltonAccountDriver({...(mode === 'late-sdk-31s' ? {windowMs: 45000} : {}), pause: async ms => { c.advance(ms); }});
    start = c.now;
    const status = await driver.prove(op, salt).then(value => value.status);
    const result = {status, elapsed: c.now - start, documents: documents.size, stats, configurationReads: op.calls.filter(call => call.params?.operation === 'hilton.configuration').length};
    await driver.settle(op); op.close();
    return result;
}
test('an SDK arriving at 18 s, and after 31 s in the extended 45 s fixture, authenticates on the same Chrome document', async t => {
    for (const mode of ['late-sdk', 'late-sdk-31s'] as const) {
        const run = await timed(t, mode);
        assert.equal(run.status, 'authenticated', mode);
        assert.equal(run.documents, 1, 'one Chrome document');
        assert.ok(run.elapsed >= (mode === 'late-sdk' ? 18000 : 31000) && run.elapsed <= (mode === 'late-sdk' ? 20000 : 45000), `${mode} at ${run.elapsed}`);
        assert.ok(run.stats.peak <= 7); assert.deepEqual(run.stats.errors, []);
        t.mock.restoreAll();
    }
});
test('stage-round-trip-late: sdk-missing, sdk-pending, sdk-missing after a 16 s start reads new native state', async t => {
    const run = await timed(t, 'stage-round-trip-late');
    assert.equal(run.status, 'authenticated');
    assert.ok(run.configurationReads >= 2, 'configuration was read again after the round trip');
});
test('slow-create: a 1.2 s tab creation does not push the outer pending pause beyond 20 s', async t => {
    const run = await timed(t, 'slow-create');
    assert.equal(run.status, 'unavailable');
    assert.ok(run.elapsed <= 20000, `returned at ${run.elapsed} ms`);
});

// ---- Verdict 1: a genuine native negative interrupted by a cancelled navigation ----

/** Account home redirects to sign-in; native metadata gives a genuine app-cookie negative; a
 * pending navigation stops the final sample; it is cancelled without replacing the document, and
 * a valid native user session is present while the SDK stays absent. */
async function cancelledNegative(t: TestContext, transientFalse = false) {
    let raced = false, waiting = false, negativeSeen = false, documentId: string | undefined;
    const counts = {requests: 0};
    const h = await hiltonChrome(t, {login: transientFalse ? titledLogin : login, onPage: (win, url, id) => {
        if (!url.includes('/login/')) { setTimeout(() => h.chrome.api.tabs.update(id, {url: h.login}), 0); return; }
        win.eval(env);
        win.document.cookie = raced ? cookie() : cookie(guest, {webGuestTokenType: 'app'});
        guestFetch(win, () => { counts.requests++; });
    }});
    const samples: {ready: string; document?: string}[] = [];
    const op: HiltonOperation = {...h.op, get deadline() { return h.op.deadline; }, call: (async (method: any, params: any) => {
        const value: any = await h.op.call(method, params);
        if (method === 'sdk.read' && params.operation === 'hilton.native-metadata' && !raced) {
            negativeSeen = value.facts.some((f: any) => f.id === 'metadata.token-kind' && f.value === 'app') && value.facts.some((f: any) => f.id === 'metadata.negative-form' && f.value === 'true');
            documentId = params.document.id; raced = true; waiting = true;
            const tab = h.chrome.tabs.get(h.tabId())!; tab.status = 'loading'; tab.pendingUrl = h.login;
        }
        // Verdict 3 variant: this one captured observation is false; any follow-up sees the positive SDK.
        if (transientFalse && method === 'sdk.read' && params.operation === 'hilton.session' && raced && value.facts.some((f: any) => f.id === 'sdk.login-before' && f.value === 'false'))
            h.chrome.documents.get(h.tabId())!.dom.window.eval(signedInSdk());
        if (method === 'tab.state') samples.push({ready: value.ready, document: value.document?.id});
        return value;
    }) as HiltonOperation['call']};
    const pause = async (ms: number, signal: AbortSignal) => {
        if (waiting) {
            const tab = h.chrome.tabs.get(h.tabId())!; tab.status = 'complete'; delete tab.pendingUrl;
            h.chrome.documents.get(h.tabId())!.dom.window.document.cookie = cookie(); waiting = false;
        }
        if (transientFalse && ms === 3000 && raced) h.chrome.documents.get(h.tabId())!.dom.window.eval('window.authClient={getIsLoggedIn:()=>false}');
        await capped(ms, signal);
    };
    const verify = () => {
        assert.equal(negativeSeen, true, 'the first native observation was a genuine negative');
        // The proof that met the race (calls until its tab closes; a final proof opens its own tab).
        const closed = h.calls.findIndex(call => call.method === 'tab.close'), proof = closed < 0 ? h.calls : h.calls.slice(0, closed);
        assert.deepEqual([...new Set(proof.filter(call => call.method === 'sdk.read').map(call => call.params.document.id))], [documentId], 'one Chrome document throughout the proof');
        assert.ok(samples.some(sample => sample.ready === 'loading' && !sample.document), 'the pending navigation was observed');
    };
    return {h, op, pause, verify, counts};
}
test('verdict 1 review-native-cache: after the cancelled navigation fresh native reads authenticate (shortened and default windows)', async t => {
    for (const windowMs of [5000, undefined]) {
        const r = await cancelledNegative(t);
        const driver = new HiltonAccountDriver({...(windowMs ? {windowMs} : {}), pause: r.pause});
        assert.equal((await driver.prove(r.op, salt)).status, 'authenticated', String(windowMs));
        r.verify();
        assert.equal(r.counts.requests, 1, 'one guest read on the fresh native session');
    }
});
test('verdict 1 review-native-policy: the account check verifies with zero credential invocations and unchanged markers', async t => {
    for (const windowMs of [5000, undefined]) {
        const r = await cancelledNegative(t), local = await hiltonEntry(t, {});
        const before = await local.markers(), {counted, seams} = policySeams(local, ownedConnect((method, params) => r.op.call(method, params)).connect);
        assert.equal(await check(new HiltonAccountDriver({...(windowMs ? {windowMs} : {}), pause: r.pause}), seams), 'verified', String(windowMs));
        r.verify();
        assert.equal(counted.invocations, 0);
        assert.deepEqual(await local.markers(), before);
    }
});

// ---- Verdicts 2 and 3: two proofs, each with its state at 18 s, in one operation ----

async function twoProofs(t: TestContext, late: 'sdk' | 'native') {
    const c = controlled(t), h = await hiltonEntry(t, {native: true, signedIn: false});
    const before = await h.markers();
    let documentStarted = c.now, candidate: any;
    const closes: {before: number; after: number}[] = [];
    const stats = watched(h.pages, method => {
        if (method === 'tab.wait' && c.now - documentStarted >= 18000) for (const page of (h.pages as any).all) { try { late === 'sdk' ? page.win.eval(signedInSdk()) : page.win.document.cookie = cookie(); } catch { /* closed */ } }
        if (method === 'tab.close') closes.push({before: h.pages.budget.captures.size, after: -1});
    }, (method, _params, result) => {
        if (method === 'tab.create') { documentStarted = c.now; (h.pages as any).all.at(-1).win.Date.now = () => c.now; }
        if (method === 'tab.close') closes.at(-1)!.after = h.pages.budget.captures.size;
        void result;
    });
    const driver = new HiltonAccountDriver({pause: async ms => { c.advance(ms); }});
    const prove = driver.prove.bind(driver);
    driver.prove = async (op, s) => { const value = await prove(op, s); candidate ??= value.status === 'authenticated' ? value.candidate : undefined; return value; };
    const {counted, seams} = policySeams(h, h.connector.connect, undefined, false);
    const result = await check(driver, seams);
    return {result, stats, closes, counted, markersUnchanged: JSON.stringify(before) === JSON.stringify(await h.markers()), h, candidate};
}
test('verdict 2 review-two-proofs and verdict 3 review-two-native-proofs: initial and final proofs at 18 s both verify', async t => {
    for (const late of ['sdk', 'native'] as const) {
        const run = await twoProofs(t, late);
        assert.equal(run.result, 'verified', late);
        assert.equal(run.counted.invocations, 0); assert.equal(run.markersUnchanged, true);
        assert.deepEqual(run.stats.errors, []);
        assert.ok(run.stats.peak <= 8, `P plus one inspection (${run.stats.peak})`);
        // Closing a tab frees nothing: the initial candidate stays through its close.
        assert.ok(run.closes.length >= 1 && run.closes.every(close => close.after === close.before), JSON.stringify(run.closes));
        // An unrelated retained proof stays valid while later polling results were released.
        assert.equal((await run.h.pages.call('private.prove', {result: run.candidate})).result.id, run.candidate.id);
        t.mock.restoreAll();
    }
});

// ---- Verdict 3: SDK false observed by either login sample ----

/** A complete Hilton login document with no SDK and valid configuration but no native session, so
 * the login sampler legitimately runs; `falseAt` makes exactly one sample see SDK false, after which
 * the SDK is positive. `settled` sets React's submit props (login.settled). */
async function samplerCase(t: TestContext, falseAt: 'one' | 'two', settled: boolean) {
    let falseReads = 0, armed = false, falseIndex = -1;
    const h = await hiltonChrome(t, {login: titledLogin, onPage: (win, url, id) => {
        if (!url.includes('/login/')) { setTimeout(() => h.chrome.api.tabs.update(id, {url: h.login}), 0); return; }
        win.eval(env);
        if (settled) win.eval("document.querySelector('form').__reactProps$review={onSubmit(){}}");
        // After the sampled false the member is signed in: later account tabs (the final proof) show the SDK.
        if (falseReads) win.eval(signedInSdk());
        guestFetch(win);
    }});
    const op: HiltonOperation = {...h.op, get deadline() { return h.op.deadline; }, call: (async (method: any, params: any) => {
        const value: any = await h.op.call(method, params);
        if (method === 'sdk.read' && params.operation === 'hilton.session' && armed && value.facts.some((f: any) => f.id === 'sdk.login-before' && f.value === 'false')) {
            falseReads++; armed = false; falseIndex = h.calls.length - 1; h.chrome.documents.get(h.tabId())!.dom.window.eval(signedInSdk());
        }
        return value;
    }) as HiltonOperation['call']};
    const pause = async (ms: number, signal: AbortSignal) => {
        if (ms === (falseAt === 'one' ? 3000 : 1500) && !falseReads && !armed) { armed = true; h.chrome.documents.get(h.tabId())!.dom.window.eval('window.authClient={getIsLoggedIn:()=>false}'); }
        await capped(ms, signal);
    };
    return {h, op, pause, falseReads: () => falseReads, falseIndex: () => falseIndex};
}
test('verdict 3: one SDK-false login sample never authorizes credentials; it is stabilized and the final document check runs', async t => {
    for (const [falseAt, settled] of [['one', false], ['one', true], ['two', true]] as const) {
        const r = await samplerCase(t, falseAt, settled), local = await hiltonEntry(t, {});
        const before = await local.markers(), {counted, seams} = policySeams(local, ownedConnect((method, params) => r.op.call(method, params)).connect);
        const driver = new HiltonAccountDriver({pause: r.pause});
        const steps: string[] = [], ends: number[] = [];
        const prove = driver.prove.bind(driver);
        driver.prove = async (op, s) => { const value = await prove(op, s); steps.push(value.status); ends.push(r.h.calls.length); return value; };
        assert.equal(await check(driver, seams), 'verified', `${falseAt} settled=${settled}`);
        assert.equal(r.falseReads(), 1, 'exactly one captured SDK false');
        assert.equal(counted.invocations, 0, 'no credential for a one-sample false');
        assert.deepEqual(await local.markers(), before);
        assert.equal(steps[0], 'authenticated');
        // After the false read: a stabilization read, then the final document sample, then only releases.
        const after = r.h.calls.slice(r.falseIndex() + 1, ends[0]).map(call => call.method).filter(method => method !== 'private.release');
        assert.ok(r.falseIndex() >= 0 && after.includes('sdk.read') && after.at(-1) === 'tab.state', after.join());
    }
});
test('verdict 3 review-pending-stage-policy: a fresh native positive at the first pending pause avoids credentials', async t => {
    let ready = false, initialConfigSeen = false;
    const h = await hiltonChrome(t, {login: titledLogin, onPage: (win, url, id) => {
        if (!url.includes('/login/')) { setTimeout(() => h.chrome.api.tabs.update(id, {url: h.login}), 0); return; }
        if (ready) { win.eval(env); win.document.cookie = cookie(); }
        guestFetch(win);
    }});
    const op: HiltonOperation = {...h.op, get deadline() { return h.op.deadline; }, call: (async (method: any, params: any) => {
        const result: any = await h.op.call(method, params);
        if (method === 'sdk.read' && params.operation === 'hilton.configuration' && !initialConfigSeen) { assert.ok(result.facts.some((f: any) => f.id === 'config.present' && f.value === 'false')); initialConfigSeen = true; }
        if (method === 'sdk.read' && params.operation === 'hilton.session' && ready && result.facts.some((f: any) => f.id === 'sdk.login-before' && f.value === 'false')) h.chrome.documents.get(h.tabId())!.dom.window.eval(signedInSdk());
        return result;
    }) as HiltonOperation['call']};
    const pause = async (ms: number, signal: AbortSignal) => {
        if (initialConfigSeen && !ready) { ready = true; const win = h.chrome.documents.get(h.tabId())!.dom.window; win.eval(env); win.document.cookie = cookie(); }
        if (ms === 3000) h.chrome.documents.get(h.tabId())!.dom.window.eval('window.authClient={getIsLoggedIn:()=>false}');
        await capped(ms, signal);
    };
    const local = await hiltonEntry(t, {}), before = await local.markers();
    const {counted, seams} = policySeams(local, ownedConnect((method, params) => op.call(method, params)).connect);
    assert.equal(await check(new HiltonAccountDriver({pause}), seams), 'verified');
    assert.equal(counted.invocations, 0); assert.deepEqual(await local.markers(), before);
});
test('verdict 3 review-skipped-native-policy: a transient SDK false after a cancelled navigation never dispatches credentials', async t => {
    const r = await cancelledNegative(t, true), local = await hiltonEntry(t, {});
    const before = await local.markers(), {counted, seams} = policySeams(local, ownedConnect((method, params) => r.op.call(method, params)).connect);
    assert.equal(await check(new HiltonAccountDriver({pause: r.pause}), seams), 'verified');
    r.verify();
    assert.equal(counted.invocations, 0); assert.deepEqual(await local.markers(), before);
});

// ---- Verdict 3: recovery budget, same-document and full-document completion ----

test('verdict 3 review-recovery-budget: negative at 18 s, one credential submission, reproof and final proof at 18 s all verify', async t => {
    for (const mode of ['human-navigation', 'credential-navigation', 'credential-same-document'] as const) {
        const c = controlled(t), h = await hiltonEntry(t, {native: true, signedIn: false});
        const before = await h.markers();
        let phase = 'initial', phaseStarted = c.now, documents = 0, proofs = 0, markedAtDispatch: unknown;
        const stats = watched(h.pages, method => {
            if (method !== 'tab.wait') return;
            const page = (h.pages as any).all.at(-1);
            if (phase === 'initial' && mode !== 'human-navigation' && c.now - phaseStarted >= 18000) page.win.document.cookie = cookie(guest, {webGuestTokenType: 'app'});
            if (phase !== 'initial' && c.now - phaseStarted >= 18000) page.win.eval(signedInSdk());
        }, method => { if (method === 'tab.create' || method === 'tab.navigate') { documents++; (h.pages as any).all.at(-1).win.Date.now = () => c.now; } });
        // The site redirects the first account page to its login route; later account tabs stay home.
        const call = h.pages.call.bind(h.pages);
        h.pages.call = (async (method: any, params: any, options: any) => call(method, method === 'tab.create' && documents === 0 ? {...params, route: 'hilton.login', href: hiltonLoginURL} : params, options)) as typeof h.pages.call;
        const navigate = (tab: any) => h.pages.call('tab.navigate', {tab, route: 'hilton.home', href: hiltonHomeURL, actionId: randomHex()});
        h.pages.onHuman = async tab => { await navigate(tab); phase = 'reproof'; phaseStarted = c.now; };
        const driver = new HiltonAccountDriver({pause: async ms => { c.advance(ms); }});
        const prove = driver.prove.bind(driver);
        driver.prove = async (op, s) => { if (++proofs === 3) { phase = 'final'; phaseStarted = c.now; } return prove(op, s); };
        let invocations = 0;
        const invoke: CredentialRecovery['invoke'] = async () => {
            invocations++; markedAtDispatch = await h.markers();
            const tab = [...(h.pages as any).tabs.keys()][0];
            if (mode === 'credential-navigation') await navigate({kind: 'tab', id: tab});
            else (h.pages as any).all.at(-1).win.document.cookie = 'webGuestMetadata=; Max-Age=0';
            phase = 'reproof'; phaseStarted = c.now; return 'dispatched';
        };
        const {seams} = policySeams(h, h.connector.connect, invoke, false);
        const result = await check(driver, seams, mode === 'human-navigation' ? 'manual' : 'check');
        assert.equal(result, 'verified', mode);
        assert.equal(invocations, mode === 'human-navigation' ? 0 : 1, 'exactly one authorized credential invocation');
        if (mode !== 'human-navigation') assert.notDeepEqual(markedAtDispatch, before, 'suppression armed before dispatch');
        assert.deepEqual(await h.markers(), before, 'the verified reproof clears it');
        assert.deepEqual(stats.errors, []);
        assert.ok(stats.peak <= 9, `P plus one inspection (${stats.peak})`);
        t.mock.restoreAll();
    }
});

// ---- Consent and final boundary ----

test('an unbound binding keeps its candidate through consent and the post-consent proof', async t => {
    const scenario: Scenario = {signedIn: false};
    const f = await localFixture(t, 'hilton', {bound: false}), pages = new FixtureOperation(scenario);
    t.after(() => pages.close());
    pages.onHuman = async tab => { scenario.signedIn = true; scenario.native = true; await pages.call('tab.navigate', {tab: tab as any, route: 'hilton.home', href: hiltonHomeURL, actionId: randomHex()}); };
    const held: boolean[] = [];
    const client = ownedConnect(async (method, params, options) => {
        if (method === 'consent.request') held.push((await pages.call('private.prove', {result: params.candidate})).result.id === params.candidate.id && pages.budget.captures.has(params.candidate.id));
        return pages.call(method, params, options);
    });
    const op = await f.open({purpose: 'binding', requiredMethods: [...hiltonMethods], connect: client.connect});
    try { assert.equal(await new HotelRecoveryPolicy(op, new HiltonAccountDriver({pause: async () => {}}), undefined).run(async () => 'bound'), 'bound'); }
    finally { await op.close(); }
    assert.deepEqual(held, [true], 'the consent candidate was unreleased and provable');
    assert.equal(pages.guestRequests.length, 3, 'human proof, post-consent proof, final proof');
});
test('a final proof failure never recovers; pre-existing marker bytes survive an unknown proof and a cancellation', async t => {
    const c = controlled(t);
    // Final proof signed out: an error, never a credential.
    const scenario: Scenario = {};
    let homes = 0;
    const final = await hiltonEntry(t, scenario, (method, params) => { if (method === 'tab.create' && params.route === 'hilton.home' && ++homes === 2) scenario.signedIn = false; });
    const {counted, seams} = policySeams(final);
    assert.notEqual(await check(new HiltonAccountDriver({pause: async ms => { c.advance(ms); }}), seams), 'verified');
    assert.equal(counted.invocations, 0);
    for (const ending of ['unknown', 'cancelled'] as const) {
        const h = await hiltonEntry(t, {native: true, signedIn: false}, method => { if (ending === 'cancelled' && method === 'tab.wait' && c.now > 0) throw new ConnectorError('cancelled'); });
        await h.f.suppress();
        const before = await h.markers();
        assert.notDeepEqual(before, {}, 'a suppression marker exists');
        const run = policySeams(h);
        assert.notEqual(await check(new HiltonAccountDriver({pause: async ms => { c.advance(ms); }}), run.seams), 'verified', ending);
        assert.deepEqual(await h.markers(), before, `${ending}: marker bytes unchanged`);
        assert.equal(run.counted.invocations, 0);
    }
});
