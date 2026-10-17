// Hilton account proof under the agreed wait specification (hilton-diag/astra-2.md, fable-3.md):
// bounded `tab.wait complete` for readiness and human-tab preparation, budgeted `tab.state`
// snapshots at evidence boundaries, explicit never-renewed phase ends. Deadline and cost cases run
// through the real connector session (hiltonTransport), which enforces each call's timeout.
// Synthetic pages only (Rule 11).
import assert from 'node:assert/strict';
import test, {type TestContext} from 'node:test';
import {ConnectorError} from '../src/connector/client.js';
import type {CredentialRecovery} from '../src/connector/recovery.js';
import {verifyAccount} from '../src/providers/connector-run.js';
import {hiltonMethods} from '../src/providers/hilton/account.js';
import {delay, HiltonAccountDriver} from '../src/providers/hilton/connector-account.js';
import type {HiltonOperation} from '../src/providers/hilton/connector-observation.js';
import {hiltonEntry, hiltonTransport, ownedConnect, signedInSdk, signedOutSdk} from './fixtures/account-diagnostics.js';
import {FixtureOperation, salt} from './fixtures/hilton-connector.js';

const capped = (ms: number, signal: AbortSignal) => delay(Math.min(ms, 100), signal);
const outcome = (driver: HiltonAccountDriver, op: HiltonOperation) => driver.prove(op, salt).then(value => value.status, (error: unknown) => error);
type Transport = Awaited<ReturnType<typeof hiltonTransport>>;
const sessionReads = (h: Transport) => h.calls.filter(call => call.method === 'sdk.read' && call.params.operation === 'hilton.session' && !call.code);
/** Wrap an operation: `before` may throw or act before a call, `after` sees its result. */
const wrap = (op: HiltonOperation, hooks: {before?: (method: string, params: any) => void | Promise<void>; after?: (method: string, params: any, value: any) => void | Promise<void>}): HiltonOperation => ({
    remaining: () => op.remaining(), get signal() { return op.signal; }, get deadline() { return op.deadline; }, get reference() { return op.reference; },
    call: (async (method: string, params: any, options: any) => {
        await hooks.before?.(method, params);
        const value = await op.call(method as any, params, options);
        await hooks.after?.(method, params, value);
        return value;
    }) as HiltonOperation['call'],
});
/** Released results equal delivered results: nothing is held after the proof. */
const balanced = (h: Transport) => {
    const delivered = h.calls.filter(call => (call.method === 'sdk.read' || call.method === 'fetch.read') && !call.code).length;
    assert.equal(h.calls.filter(call => call.method === 'private.release' && !call.code).length, delivered, 'every delivered result was released');
};
/** Every phased call carried a positive timeout that ends no later than `end` (plus scheduling slack). */
const bounded = (h: Transport, end: number, from = 0) => {
    for (const call of h.calls.slice(from)) {
        if (call.method === 'private.release' || call.method === 'tab.close') continue;
        assert.ok(call.timeoutMs !== undefined && call.timeoutMs >= 1 && Number.isInteger(call.timeoutMs), `${call.method} carries a positive integer timeout`);
        assert.ok(call.at + call.timeoutMs! <= end + 5, `${call.method} ends by the phase end`);
        assert.ok(call.at < end, `${call.method} started before the phase end`);
    }
};

// ---- Cost and transport deadlines ----

test('cost: while Chrome keeps the tab loading the completeness wait only polls the lifecycle; it attaches once per wait after completion', async t => {
    let h!: Transport, finishedAt = -1, waits: {start: number; end: number}[] = [];
    h = await hiltonTransport(t, {held: () => true, onPage: (win, _url, id) => { win.eval(signedOutSdk); setTimeout(() => { finishedAt = h.chrome.executed.length; h.chrome.finishLoading(id); }, 2000); }});
    const op = wrap(h.op, {
        before: (method, params) => { if (method === 'tab.wait' && params.ready === 'complete') waits.push({start: h.chrome.executed.length, end: -1}); },
        after: (method, params) => { if (method === 'tab.wait' && params.ready === 'complete') waits.at(-1)!.end = h.chrome.executed.length; },
    });
    assert.equal(await outcome(new HiltonAccountDriver({pause: capped}), op), 'signed-out');
    assert.ok(waits.length >= 1 && finishedAt >= 0);
    assert.equal(finishedAt, waits[0]!.start, 'no injection while the tab was loading');
    for (const wait of waits) assert.ok(wait.end - wait.start <= 2, `one attachment per completed wait (${wait.end - wait.start} injections)`);
    assert.equal(h.stats.maxActive, 1, 'no overlapping connector work');
});
test('cost: an attachment slower than 2.5 s but inside the 5 s budget succeeds', async t => {
    let h!: Transport, slow = false, slowMs = 0;
    h = await hiltonTransport(t, {held: () => true, onPage: (win, _url, id) => { win.eval(signedOutSdk); setTimeout(() => { slow = true; h.chrome.finishLoading(id); }, 500); },
        scriptDelayMs: () => { if (!slow) return 0; slow = false; slowMs = 3200; return 3200; }});
    const driver = new HiltonAccountDriver({pause: capped});
    assert.equal(await outcome(driver, h.op), 'signed-out');
    assert.equal(slowMs, 3200, 'the attachment after completion took 3.2 s');
    const wait = h.calls.find(call => call.method === 'tab.wait' && call.params.ready === 'complete')!;
    assert.equal(wait.code, undefined, 'the completeness wait succeeded within its 5 s budget');
    assert.ok(wait.timeoutMs! <= 5000);
});
test('cost: an injection held past the 5 s cap leaves the sample unsettled; later work queues behind it and the proof restarts', async t => {
    let h!: Transport, arm = false, held = 0;
    h = await hiltonTransport(t, {onPage: win => win.eval(signedOutSdk), scriptDelayMs: () => { if (!arm) return 0; arm = false; held++; return 7000; }});
    // The first counted sample's snapshot (the first tab.state) meets a 7 s injection.
    let states = 0;
    const op = wrap(h.op, {before: method => { if (method === 'tab.state' && ++states === 1) arm = true; }});
    const driver = new HiltonAccountDriver({pause: capped});
    try {
        assert.equal(await outcome(driver, op), 'signed-out');
        assert.equal(held, 1);
        assert.equal(h.calls.find(call => call.method === 'tab.state')!.code, 'timeout', 'the snapshot timed out at its cap');
        assert.equal(h.stats.maxActive, 1, 'the next request waited for the in-flight injection');
        const reads = sessionReads(h);
        assert.equal(new Set(reads.slice(-3).map(call => call.params.document.id)).size, 1, 'the signed-out inspection read one document');
        assert.equal(reads.length, 1 + 3, 'the unsettled inspection was discarded; a fresh one read three times');
        balanced(h);
    } finally { await driver.settle(h.op); }
    assert.ok(h.calls.some(call => call.method === 'tab.close' && !call.code), 'cleanup closed the owned tab');
});

// ---- Hidden navigation: a pinned readiness probe can read the outgoing document; the driver refuses it ----

async function hiddenNavigation(t: TestContext, variant: 'complete-foreign' | 'interactive-complete-dom' | 'visible-pending') {
    let h!: Transport, probed: unknown, armed = true;
    h = await hiltonTransport(t, {held: variant === 'interactive-complete-dom' ? () => true : undefined, onPage: win => win.eval(signedOutSdk)});
    const op = wrap(h.op, {after: async (method, params) => {
        if (!armed || method !== 'sdk.read' || params.operation !== 'hilton.session') return;
        armed = false;
        const id = h.tabId();
        if (variant === 'interactive-complete-dom') h.chrome.setReady(id, 'complete');
        else h.chrome.navigatePending(id, variant === 'visible-pending' ? h.login : 'https://foreign.example/');
        // A visible pending navigation refuses the pinned probe itself.
        const probe = await h.op.call('document.probe', {document: params.document, facts: ['document.ready']}, {timeoutMs: 5000}).catch(() => undefined);
        probed = probe?.facts.find(fact => fact.id === 'document.ready')?.value;
    }});
    const driver = new HiltonAccountDriver({windowMs: 4000, documentCompleteMs: 1500, pause: capped});
    return {status: await outcome(driver, op), probed, h};
}
for (const variant of ['complete-foreign', 'interactive-complete-dom', 'visible-pending'] as const) {
    test(`hidden navigation (${variant}): no negative or positive candidate is published from the outgoing document`, async t => {
        const run = await hiddenNavigation(t, variant);
        if (variant !== 'visible-pending') assert.equal(run.probed, 'complete', 'the pinned probe still reads the outgoing document as complete');
        assert.equal(run.status, 'unavailable', 'unknown, never signed-out or authenticated');
        balanced(run.h);
    });
}

// ---- Retained behaviour ----

test('retained: an interactive SDK session proves while Chrome keeps loading; a delayed completion proves signed out with full delays', async t => {
    const positive = await hiltonTransport(t, {held: () => true, onPage: win => win.eval(signedInSdk())});
    assert.equal(await outcome(new HiltonAccountDriver({pause: capped}), positive.op), 'authenticated');
    assert.equal(positive.calls.some(call => call.method === 'tab.wait' && call.params.ready === 'complete'), false, 'no completeness wait for a positive proof');
    let h!: Transport;
    h = await hiltonTransport(t, {held: () => true, onPage: (win, _url, id) => { win.eval(signedOutSdk); setTimeout(() => h.chrome.finishLoading(id), 2500); }});
    const pauses: number[] = [];
    assert.equal(await outcome(new HiltonAccountDriver({pause: async (ms, signal) => { pauses.push(ms); await capped(ms, signal); }}), h.op), 'signed-out');
    const reads = sessionReads(h);
    assert.equal(reads.length, 3); assert.equal(new Set(reads.map(call => call.params.document.id)).size, 1, 'one Chrome document');
    assert.deepEqual(pauses.filter(ms => ms >= 1500), [1500, 3000], 'two full, ordered stabilization delays');
    assert.equal(h.calls.at(-1)!.method === 'tab.state' || h.calls.filter(call => call.method === 'tab.state').length === 3, true, 'two counted snapshots and the final snapshot');
    balanced(h);
});
for (const at of ['completeness', 'between-samples', 'before-final'] as const) {
    test(`retained: a replacement ${at} never combines evidence across handles`, async t => {
        let h!: Transport, replaced = false, reads = 0;
        h = await hiltonTransport(t, {held: at === 'completeness' ? () => true : undefined, onPage: win => win.eval(signedOutSdk)});
        const replace = () => { if (replaced) return; replaced = true; const id = h.tabId(); h.chrome.replaceDocument(id); setTimeout(() => h.chrome.finishLoading(id), 300); };
        const op = wrap(h.op, {after: (method, params) => {
            if (method !== 'sdk.read' || params.operation !== 'hilton.session') return;
            reads++;
            if (at === 'completeness' && reads === 1) replace();
            if (at === 'between-samples' && reads === 2) replace();
            if (at === 'before-final' && reads === 3) replace();
        }});
        assert.equal(await outcome(new HiltonAccountDriver({pause: capped}), op), 'signed-out');
        const documents = sessionReads(h).map(call => call.params.document.id), last = documents.at(-1);
        assert.ok(replaced);
        assert.equal(documents.filter(id => id === last).length, 3, 'the signed-out inspection read only the replacement, three times');
        assert.ok(documents.some(id => id !== last), 'the outgoing document was read before the replacement');
        balanced(h);
    });
}
test('retained: a missing document or a timed-out final snapshot is inconclusive, never a synthetic native-session change', async () => {
    for (const mode of ['no-document', 'timeout'] as const) {
        const fixture = new FixtureOperation({native: true});
        if (mode === 'no-document') fixture.loading = 1;
        let timedOut = 0;
        const op = mode === 'timeout' ? wrap(fixture, {before: method => { if (method === 'tab.state' && !timedOut) { timedOut++; throw new ConnectorError('timeout'); } }}) : fixture;
        const driver = new HiltonAccountDriver({pause: async () => {}});
        try {
            assert.equal(await outcome(driver, op), 'authenticated', mode);
            assert.equal(fixture.guestRequests.length, 2, `${mode}: the discarded candidate was re-read fresh`);
        } finally { await driver.settle(fixture); fixture.close(); }
    }
});

// ---- Phase and operation deadlines ----

test('deadlines: a proof window shorter than the completeness bound ends the wait at the window, with shrinking timeouts and no renewed end', async t => {
    const h = await hiltonTransport(t, {held: () => true, onPage: win => win.eval(signedOutSdk)});
    const driver = new HiltonAccountDriver({windowMs: 3000, documentCompleteMs: 45000, pause: capped});
    const started = Date.now();
    assert.equal(await outcome(driver, h.op), 'unavailable');
    const end = started + 3000;
    bounded(h, end);
    const waits = h.calls.filter(call => call.method === 'tab.wait' && call.params.ready === 'complete');
    assert.ok(waits.length >= 1);
    for (let i = 1; i < waits.length; i++) assert.ok(waits[i]!.at + waits[i]!.timeoutMs! <= waits[i - 1]!.at + waits[i - 1]!.timeoutMs! + 5000, 'no wait ends after the fixed end');
    assert.ok(waits.at(-1)!.at + waits.at(-1)!.timeoutMs! <= end + 5, 'the last wait was clamped to the window');
    assert.match(driver.trace.step()!, /^hilton-account-initial-expired-/);
    balanced(h);
});
test('deadlines: expiry during a read discards the candidate; delivered results are released', async t => {
    let reads = 0;
    const h = await hiltonTransport(t, {onPage: win => win.eval(signedOutSdk),
        scriptDelayMs: script => script.world === 'MAIN' && JSON.stringify(script.args).includes('hilton.session') && ++reads === 2 ? 4000 : 0});
    const started = Date.now();
    assert.equal(await outcome(new HiltonAccountDriver({windowMs: 3000, pause: capped}), h.op), 'unavailable');
    // The read was clamped to the window; the releases then queue behind the 4 s in-flight injection (the honest tail).
    assert.ok(Date.now() - started < 3000 + 4000 + 1000, 'the proof ended with the window plus the in-flight tail');
    bounded(h, started + 3000);
    balanced(h);
});
test('deadlines: a stabilization delay that cannot finish inside the window ends the candidate without a shortened delay', async t => {
    const h = await hiltonTransport(t, {onPage: win => win.eval(signedOutSdk)});
    const pauses: number[] = [];
    assert.equal(await outcome(new HiltonAccountDriver({windowMs: 3000, pause: async (ms, signal) => { pauses.push(ms); await capped(ms, signal); }}), h.op), 'unavailable');
    assert.equal(pauses.includes(3000), false, 'the 3 s delay was never shortened or taken');
    assert.ok(pauses.includes(1500));
    assert.equal(sessionReads(h).length, 2, 'no further evidence work after the window could not hold the delay');
    balanced(h);
});
test('deadlines: a successful final snapshot that returns after the window (local revalidation delay) publishes nothing', async t => {
    const h = await hiltonTransport(t, {onPage: win => win.eval(signedOutSdk)});
    let states = 0;
    const op = wrap(h.op, {after: async method => { if (method === 'tab.state' && ++states === 3) await delay(4000, new AbortController().signal); }});
    assert.equal(await outcome(new HiltonAccountDriver({windowMs: 3500, pause: capped}), op), 'unavailable');
    assert.equal(states, 3, 'the late result was the final snapshot');
    balanced(h);
});
test('deadlines: operation expiry and cancellation stay terminal, also during the completeness wait', async t => {
    const expiring = await hiltonTransport(t, {held: () => true, onPage: win => win.eval(signedOutSdk), durationMs: 2500});
    const error = await outcome(new HiltonAccountDriver({pause: capped}), expiring.op);
    // At the operation deadline the session ends the operation: an in-flight call reports cancelled, a new one timeout.
    assert.ok(error instanceof ConnectorError && ['timeout', 'cancelled'].includes(error.code), String(error));
    assert.ok(Date.now() <= expiring.op.deadline + 1000, 'ended with the operation');
    bounded(expiring, expiring.op.deadline);
    const cancelling = await hiltonTransport(t, {held: () => true, onPage: win => win.eval(signedOutSdk)});
    const op = wrap(cancelling.op, {before: (method, params) => { if (method === 'tab.wait' && params.ready === 'complete') setTimeout(() => cancelling.controller.abort(), 200); }});
    const cancelled = await outcome(new HiltonAccountDriver({pause: capped}), op);
    assert.ok(cancelled instanceof ConnectorError && cancelled.code === 'cancelled', String(cancelled));
    balanced(cancelling);
});

// ---- Indefinite loading: no negative, zero saved attempts, bounded human preparation ----

function policy(local: Awaited<ReturnType<typeof hiltonEntry>>, op: HiltonOperation) {
    const counted = {invocations: 0, humanWaits: 0, closes: 0};
    const owned = ownedConnect(async (method, params, options) => { if (method === 'human.wait') { counted.humanWaits++; return {ended: 'completed'}; } return op.call(method, params, options); }).connect;
    const connect = async (options: any) => {
        const client: any = await owned(options), cancel = client.cancel.bind(client), finish = client.finish.bind(client);
        client.cancel = async (...args: any[]) => { counted.closes++; return cancel(...args); };
        client.finish = async (...args: any[]) => { counted.closes++; return finish(...args); };
        return client;
    };
    const credentials = async (_op: unknown, _directory: unknown, document: () => Promise<unknown>): Promise<CredentialRecovery> => ({
        invoke: async () => { await document(); counted.invocations++; throw new Error('SYNTHETIC_DISPATCH_STOP'); }, receipts: {consume: async () => 'submitted'} as never});
    return {counted, seams: {...local.connector, connect, sessions: local.f.sessions, credentials: credentials as never}};
}
for (const dom of ['interactive', 'complete'] as const) {
    test(`indefinite loading with an ${dom} DOM: no negative proof, zero saved attempts, preparation ends within its own budget`, async t => {
        const h = await hiltonTransport(t, {held: () => true, onPage: (win, _url, id) => { win.eval(signedOutSdk); if (dom === 'complete') h.chrome.setReady(id, 'complete'); }});
        const local = await hiltonEntry(t, {}), before = await local.attempt();
        const {counted, seams} = policy(local, h.op);
        const driver = new HiltonAccountDriver({windowMs: 3000, documentCompleteMs: 1500, humanTabMs: 1500, pause: capped});
        const result = await verifyAccount({source: 'hilton', profile: 'transport', action: 'check', methods: hiltonMethods, driver: () => driver, signal: new AbortController().signal, seams: seams as never, onHumanLogin: () => {}})
            .then(() => 'verified', (error: any) => error.code ?? error.message);
        assert.equal(result, 'LOGIN_TIMEOUT', 'human preparation never settled');
        assert.equal(counted.invocations, 0, 'no saved submission');
        assert.deepEqual(await local.attempt(), before, 'no saved reservation');
        assert.equal(counted.humanWaits, 0, 'no human wait on an unsettled tab');
        assert.equal(h.calls.some(call => call.method === 'tab.navigate'), false, 'no speculative navigation');
        assert.equal(counted.closes, 1, 'the operation took its normal cleanup path once (the connector closes owned tabs)');
    });
}

// ---- Human-tab preparation ----

async function preparedTab(t: TestContext, route: 'hilton.login' | 'hilton.home', options: Parameters<typeof hiltonTransport>[1] = {}) {
    const h = await hiltonTransport(t, options);
    const created = await h.op.call('tab.create', {route, href: route === 'hilton.login' ? h.login : h.home, intentId: 'e'.repeat(32)}, {timeoutMs: 15000});
    await h.op.call('tab.wait', {tab: created.tab, ready: 'complete'}, {timeoutMs: 5000});
    const driver = new HiltonAccountDriver({humanTabMs: 3000, pause: capped});
    (driver as any).tab = created.tab;
    return {h, driver, tab: created.tab, from: h.calls.length};
}
test('human tab: a transient readiness timeout, then the settled login tab is kept as it stands', async t => {
    const p = await preparedTab(t, 'hilton.login');
    let failed = 0;
    const op = wrap(p.h.op, {before: method => { if (method === 'tab.wait' && !failed) { failed++; throw new ConnectorError('timeout'); } }});
    assert.deepEqual(await p.driver.humanTab(op), p.tab);
    const calls = p.h.calls.slice(p.from);
    assert.equal(failed, 1);
    assert.equal(calls.some(call => call.method === 'tab.navigate'), false, 'the loaded login destination is preserved');
    assert.equal(calls.some(call => call.method === 'tab.state'), false, 'no raw default-budget tab.state');
    assert.ok(calls.every(call => call.timeoutMs !== undefined && call.timeoutMs <= 5000));
    assert.equal(p.driver.trace.phase, 'human-wait');
});
test('human tab: a settled non-login route navigates once, then waits for the settled login route', async t => {
    const p = await preparedTab(t, 'hilton.home');
    assert.deepEqual(await p.driver.humanTab(p.h.op), p.tab);
    const navigations = p.h.calls.slice(p.from).filter(call => call.method === 'tab.navigate');
    assert.equal(navigations.length, 1); assert.equal(navigations[0]!.params.route, 'hilton.login');
});
test('human tab: no usable document never triggers navigation; preparation ends at its own budget', async t => {
    const p = await preparedTab(t, 'hilton.home');
    const id = p.h.tabId();
    p.h.chrome.navigatePending(id, 'https://www.hilton.com/en/unregistered/'); p.h.chrome.commit(id);
    const started = Date.now();
    await assert.rejects(p.driver.humanTab(p.h.op), (error: unknown) => error instanceof ConnectorError && error.code === 'timeout');
    assert.ok(Date.now() - started < 3000 + 1000, 'within the preparation budget');
    assert.equal(p.h.calls.slice(p.from).some(call => call.method === 'tab.navigate'), false);
});
test('human tab: authority, operation expiry and cancellation failures surface at once', async t => {
    const authority = await preparedTab(t, 'hilton.login');
    let calls = 0;
    const refusing = wrap(authority.h.op, {before: method => { if (method === 'tab.wait') { calls++; throw new ConnectorError('ownership-mismatch'); } }});
    await assert.rejects(authority.driver.humanTab(refusing), (error: unknown) => error instanceof ConnectorError && error.code === 'ownership-mismatch');
    assert.equal(calls, 1, 'not retried as a readiness wait');
    const expiring = await preparedTab(t, 'hilton.home', {durationMs: 3000});
    const id = expiring.h.tabId();
    expiring.h.chrome.navigatePending(id, 'https://www.hilton.com/en/unregistered/'); expiring.h.chrome.commit(id);
    (expiring.driver as any).options.humanTabMs = 60000;
    await assert.rejects(expiring.driver.humanTab(expiring.h.op), (error: unknown) => error instanceof ConnectorError && ['timeout', 'cancelled'].includes(error.code));
    assert.ok(Date.now() <= expiring.h.op.deadline + 1000, 'ended with the operation');
    const cancelling = await preparedTab(t, 'hilton.login');
    cancelling.h.controller.abort();
    await assert.rejects(cancelling.driver.humanTab(cancelling.h.op), (error: unknown) => error instanceof ConnectorError && error.code === 'cancelled');
});
