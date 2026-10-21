// Hilton account proof under the agreed wait specification (hilton-diag/astra-2.md, fable-3.md) as
// amended by contract 4b: interactive readiness (never Chrome complete) for evidence and human-tab
// preparation, budgeted `tab.state` snapshots at evidence boundaries, and the one shared, never-renewed
// page end in place of the 60 s proof, 45 s completeness and 30 s preparation windows. Deadline and
// cost cases run through the real connector session (hiltonTransport), which enforces each call's
// timeout. Synthetic pages only (Rule 11).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test, {type TestContext} from 'node:test';
import {ConnectorError} from '../src/connector/client.js';
import {HotelRecoveryPolicy, type CredentialRecovery} from '../src/connector/recovery.js';
import type {LocalHotelOperation} from '../src/connector/operation.js';
import {verifyAccount} from '../src/providers/connector-run.js';
import {hiltonMethods} from '../src/providers/hilton/account.js';
import {delay, HiltonAccountDriver} from '../src/providers/hilton/connector-account.js';
import type {ConnectorOperation as HiltonOperation} from '../src/providers/connector-observation.js';
import {hiltonEntry, hiltonTransport, ownedConnect, signedInSdk, signedOutSdk} from './fixtures/account-diagnostics.js';
import {FixtureOperation, salt} from './fixtures/hilton-connector.js';
import {shortPages} from './fixtures/page-guard.js';
import {HotelError} from '../src/errors.js';
import {finishDebug, startDebug} from '../src/connector/debug-log.js';

const pageTimedOut = (value: unknown) => value instanceof HotelError && value.code === 'HOTEL_PAGE_TIMEOUT';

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
/** A result the fixture delivers only after the step retired still gets its release attempt, a little
 * later: wait (bounded) until the delivered and released counts meet before `balanced` asserts them. */
const settledReleases = async (h: Transport, ms = 2000): Promise<void> => {
    const count = (method: (name: string) => boolean) => h.calls.filter(call => method(call.method) && !call.code).length;
    for (const until = Date.now() + ms; Date.now() < until;) {
        if (count(name => name === 'sdk.read' || name === 'fetch.read') === count(name => name === 'private.release')) return;
        await new Promise<void>(resolve => setTimeout(resolve, 10));
    }
};
/** Every page call carried a positive timeout that ends no later than `end` (plus scheduling slack). */
const bounded = (h: Transport, end: number, from = 0) => {
    for (const call of h.calls.slice(from)) {
        if (call.method === 'private.release' || call.method === 'tab.close') continue;
        assert.ok(call.timeoutMs !== undefined && call.timeoutMs >= 1 && Number.isInteger(call.timeoutMs), `${call.method} carries a positive integer timeout`);
        assert.ok(call.at + call.timeoutMs! <= end + 5, `${call.method} ends by the phase end`);
        assert.ok(call.at < end, `${call.method} started before the phase end`);
    }
};

// ---- Cost and transport deadlines ----

test('cost: with Chrome loading indefinitely, the SDK-false negative is proven on the interactive document: no completeness wait, no overlapping work', async t => {
    const h = await hiltonTransport(t, {held: () => true, onPage: win => win.eval(signedOutSdk)});
    const pauses: number[] = [];
    assert.equal(await outcome(new HiltonAccountDriver({pause: async (ms, signal) => { pauses.push(ms); await capped(ms, signal); }}), h.op), 'signed-out');
    assert.equal(h.calls.some(call => call.method === 'tab.wait' && call.params.ready === 'complete'), false, 'no automated caller waits for Chrome complete');
    assert.equal(h.calls.some(call => call.method === 'document.probe' && call.params.facts.includes('document.ready')), false, 'no completeness probe');
    assert.deepEqual(pauses.filter(ms => ms >= 1500), [1500, 3000], 'the full 1,500 ms and 3,000 ms SDK-false separations');
    assert.equal(new Set(sessionReads(h).map(call => call.params.document.id)).size, 1, 'one current document');
    assert.equal(h.stats.maxActive, 1, 'no overlapping connector work');
    balanced(h);
});
test('cost: an attachment slower than 2.5 s but inside the 5 s readiness budget succeeds', async t => {
    let slow = true, slowMs = 0;
    const h = await hiltonTransport(t, {onPage: win => win.eval(signedOutSdk), scriptDelayMs: script => { if (!slow || !script.documentIds) return 0; slow = false; slowMs = 3200; return 3200; }});
    assert.equal(await outcome(new HiltonAccountDriver({pause: capped}), h.op), 'signed-out');
    assert.equal(slowMs, 3200, 'one document-targeted injection took 3.2 s');
    assert.ok(h.calls.filter(call => call.method === 'tab.wait' || call.method === 'tab.state').every(call => call.timeoutMs! <= 5000), 'readiness and snapshots keep their 5 s cap');
    balanced(h);
});
test('cost: a tracked document-targeted injection held past the 5 s snapshot bound leaves the sample unsettled; the next injection waits for it', async t => {
    let h!: Transport, arm = false, armed = false;
    h = await hiltonTransport(t, {held: () => true, onPage: win => win.eval(signedOutSdk), scriptDelayMs: script => { if (!arm || !script.documentIds) return 0; arm = false; return 7000; }});
    // The first counted sample's snapshot of a loading tab runs the exact-document readiness probe (a documentIds-targeted, tracked injection); it is held 7 s.
    const op = wrap(h.op, {before: method => { if (method === 'tab.state' && sessionReads(h).length === 1 && !armed) { armed = true; arm = true; } }});
    const driver = new HiltonAccountDriver({pause: capped});
    try {
        assert.equal(await outcome(driver, op), 'signed-out');
        // The held snapshot ended at its own bound without a document (or a read timeout): unsettled,
        // never a replacement; the candidate was discarded and a fresh inspection followed.
        assert.equal(h.calls.filter(call => call.method === 'tab.wait').length, 2, 'a fresh inspection after the unsettled sample');
        const held = h.injections.findIndex(injection => injection.delayedMs === 7000);
        assert.ok(held >= 0 && h.injections[held]!.documentTargeted, 'the held injection was document-targeted');
        assert.ok(h.injections[held]!.end! - h.injections[held]!.start >= 7000, 'Chrome work outlived the request');
        const next = h.injections[held + 1]!;
        assert.ok(next && next.start >= h.injections[held]!.end!, 'the next injection started only after the held one finished');
        const reads = sessionReads(h);
        assert.equal(new Set(reads.slice(-3).map(call => call.params.document.id)).size, 1, 'the signed-out inspection read one document');
        balanced(h);
    } finally { await driver.settle(h.op); }
    assert.ok(h.calls.some(call => call.method === 'tab.close' && !call.code), 'cleanup closed the owned tab');
});
test('fixture: a queued request still times out at its own deadline, like the host request timer', async t => {
    let h!: Transport, arm = false;
    h = await hiltonTransport(t, {onPage: win => win.eval(signedOutSdk), scriptDelayMs: script => { if (!arm || !script.documentIds) return 0; arm = false; return 1500; }});
    const created = await h.op.call('tab.create', {route: 'hilton.home', href: h.home, intentId: 'e'.repeat(32)}, {timeoutMs: 15000});
    const ready = await h.op.call('tab.wait', {tab: created.tab, ready: 'complete'}, {timeoutMs: 5000});
    arm = true;
    const timed = async (work: Promise<unknown>) => { const started = Date.now(); await work.then(() => assert.fail('expected a timeout'), (error: unknown) => assert.ok(error instanceof ConnectorError && error.code === 'timeout')); return Date.now() - started; };
    assert.ok(await timed(h.op.call('document.probe', {document: ready.document!, facts: ['document.ready']}, {timeoutMs: 200})) < 200 + 100);
    // 2.10.1d (contract 5a): a snapshot queued behind the held injection is information-only. It may
    // return the acquired lifecycle state with `document: null` (never a document) or a read timeout;
    // either way it ends at its own request deadline.
    for (let i = 0; i < 2; i++) {
        const started = Date.now();
        const outcome = await h.op.call('tab.state', {tab: created.tab}, {timeoutMs: 100}).then(state => ({state}), (error: unknown) => ({error}));
        assert.ok(Date.now() - started < 100 + 100, 'a queued request ends at its own timeout');
        if ('error' in outcome) assert.ok(outcome.error instanceof ConnectorError && outcome.error.code === 'timeout', String(outcome.error));
        else {
            assert.equal(outcome.state.document, null, 'no document is published while the attachment is still queued');
            assert.deepEqual(outcome.state.tab, created.tab, 'the acquired lifecycle state of the owned tab');
        }
    }
});

// ---- Hidden navigation: a pinned readiness probe can read the outgoing document; the driver refuses it ----

async function hiddenNavigation(t: TestContext, variant: 'complete-foreign' | 'interactive-complete-dom' | 'visible-pending', candidate: 'signed-out' | 'authenticated' = 'signed-out') {
    let h!: Transport, probed: unknown, armed = true;
    h = await hiltonTransport(t, {held: variant === 'interactive-complete-dom' ? () => true : undefined, onPage: win => win.eval(candidate === 'signed-out' ? signedOutSdk : signedInSdk())});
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
    shortPages(t, 4000);
    const driver = new HiltonAccountDriver({pause: capped});
    return {status: await outcome(driver, op), probed, h, op};
}
for (const variant of ['complete-foreign', 'interactive-complete-dom', 'visible-pending'] as const) {
    test(`hidden navigation (${variant}): no negative or positive candidate is published from the outgoing document`, async t => {
        const run = await hiddenNavigation(t, variant);
        if (variant !== 'visible-pending') assert.equal(run.probed, 'complete', 'the pinned probe still reads the outgoing document as complete');
        assert.ok(pageTimedOut(run.status), 'the page step ends, never signed-out or authenticated: ' + String(run.status));
        balanced(run.h);
    });
}
for (const variant of ['complete-foreign', 'interactive-complete-dom'] as const) {
    test(`hidden navigation (${variant}): an authenticated candidate is not published either`, async t => {
        const run = await hiddenNavigation(t, variant, 'authenticated');
        assert.equal(run.probed, 'complete');
        assert.ok(pageTimedOut(run.status), String(run.status));
        balanced(run.h);
    });
}

// ---- Retained behaviour ----

test('retained: an interactive SDK session proves while Chrome keeps loading; so does the SDK-false negative, with full delays and no completion', async t => {
    const positive = await hiltonTransport(t, {held: () => true, onPage: win => win.eval(signedInSdk())});
    assert.equal(await outcome(new HiltonAccountDriver({pause: capped}), positive.op), 'authenticated');
    assert.equal(positive.calls.some(call => call.method === 'tab.wait' && call.params.ready === 'complete'), false, 'no completeness wait for a positive proof');
    let h!: Transport;
    // Contract 4b: the negative no longer waits for Chrome to complete the page.
    h = await hiltonTransport(t, {held: () => true, onPage: win => win.eval(signedOutSdk)});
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
        // The delayed completion may outlive a proof that no longer waits for it: it must not touch a disposed browser.
        const replace = () => { if (replaced) return; replaced = true; const id = h.tabId(); h.chrome.replaceDocument(id); setTimeout(() => { try { h.chrome.finishLoading(id); } catch { /* disposed */ } }, 300); };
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

test('deadlines: a page that never answers ends at the fixed page end, with every call clamped to it and no renewed end', async t => {
    shortPages(t, 3000);
    // No SDK and no native session: every inspection stays pending.
    const h = await hiltonTransport(t, {held: () => true, onPage: () => {}});
    const driver = new HiltonAccountDriver({pause: capped});
    const started = Date.now();
    const result = await outcome(driver, h.op);
    assert.ok(pageTimedOut(result), String(result));
    assert.equal((result as HotelError).step, 'page-initial-proof-usable-timeout', 'an interactive document without usable content');
    assert.ok(Date.now() - started < 3000 + 1000, 'ended at the page end');
    bounded(h, started + 3000);
    assert.match(driver.trace.step()!, /^hilton-account-initial-expired-/);
    await settledReleases(h);
    balanced(h);
});
test('deadlines: a held SDK read is retired at the page end; delivered results are released', async t => {
    shortPages(t, 3000);
    let reads = 0;
    const h = await hiltonTransport(t, {onPage: win => win.eval(signedOutSdk),
        scriptDelayMs: script => script.world === 'MAIN' && JSON.stringify(script.args).includes('hilton.session') && ++reads === 2 ? 4000 : 0});
    const started = Date.now();
    const result = await outcome(new HiltonAccountDriver({pause: capped}), h.op);
    assert.ok(pageTimedOut(result), String(result));
    assert.ok(Date.now() - started < 3000 + 4000 + 1000, 'the proof ended with the page plus the in-flight tail');
    bounded(h, started + 3000);
    // The held read was retired at the page end without waiting for Chrome; once its injection
    // settles, a capture it still delivered has been released too (contract 5a owns the remainder).
    for (let i = 0; i < 200 && h.injections.some(injection => injection.end === undefined); i++) await delay(50, new AbortController().signal);
    await delay(100, new AbortController().signal);
    balanced(h);
});
test('deadlines: a stabilization delay that cannot finish inside the page step ends it without a shortened delay', async t => {
    shortPages(t, 3000);
    const h = await hiltonTransport(t, {onPage: win => win.eval(signedOutSdk)});
    const pauses: number[] = [];
    const result = await outcome(new HiltonAccountDriver({pause: async (ms, signal) => { pauses.push(ms); await capped(ms, signal); }}), h.op);
    assert.ok(pageTimedOut(result), String(result));
    assert.equal(pauses.includes(3000), false, 'the 3 s delay was never shortened or taken');
    assert.ok(pauses.includes(1500));
    assert.equal(sessionReads(h).length, 2, 'no further evidence work after the step could not hold the delay');
    balanced(h);
});
test('deadlines: a successful final snapshot that returns after the page end (local revalidation delay) publishes nothing', async t => {
    shortPages(t, 3500);
    const h = await hiltonTransport(t, {onPage: win => win.eval(signedOutSdk)});
    let states = 0;
    const op = wrap(h.op, {after: async method => { if (method === 'tab.state' && ++states === 3) await delay(4000, new AbortController().signal); }});
    assert.ok(pageTimedOut(await outcome(new HiltonAccountDriver({pause: capped}), op)));
    assert.equal(states, 3, 'the late result was the final snapshot');
    balanced(h);
});
test('deadlines: operation expiry and cancellation stay terminal with their own codes', async t => {
    const expiring = await hiltonTransport(t, {held: () => true, onPage: () => {}, durationMs: 2500});
    const error = await outcome(new HiltonAccountDriver({pause: capped}), expiring.op);
    // The earlier operation end governs the page step and keeps its own code.
    assert.ok(error instanceof ConnectorError && ['timeout', 'cancelled'].includes(error.code), String(error));
    assert.ok(Date.now() <= expiring.op.deadline + 1000, 'ended with the operation');
    bounded(expiring, expiring.op.deadline);
    const cancelling = await hiltonTransport(t, {held: () => true, onPage: () => {}});
    let armed = false;
    const op = wrap(cancelling.op, {before: method => { if (method === 'tab.wait' && !armed) { armed = true; setTimeout(() => cancelling.controller.abort(), 200); } }});
    const cancelled = await outcome(new HiltonAccountDriver({pause: capped}), op);
    const cleanupFailure = cancelling.calls.find(call => call.method === 'private.release' && call.code);
    const readFailure = cancelling.calls.find(call => call.code && call.code !== 'timeout');
    assert.ok(cancelled instanceof ConnectorError && cancelled.code === (cleanupFailure?.code ?? readFailure?.code ?? 'cancelled'), String(cancelled));
    assert.equal(cancelling.controller.signal.aborted, true, 'cancellation occurred; an observed failure is retained with it');
    balanced(cancelling);
});

// ---- Indefinite loading: the interactive negative counts; preparation still needs its own evidence ----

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
    // An interactive DOM is a usable document (the negative is proven; preparation then needs its own
    // form evidence). A complete DOM under a loading tab is never handed out (2.10.1 guard), so the
    // initial proof itself ends at its page end without any negative.
    test(`indefinite loading with an ${dom} DOM: no saved attempt without the provider's own evidence; every unfinished step ends at its page end`, async t => {
        shortPages(t, 6000);
        const h = await hiltonTransport(t, {held: () => true, onPage: (win, _url, id) => { win.eval(signedOutSdk); if (dom === 'complete') h.chrome.setReady(id, 'complete'); }});
        const local = await hiltonEntry(t, {}), before = await local.attempt();
        const {counted, seams} = policy(local, h.op);
        const driver = new HiltonAccountDriver({pause: capped});
        const result = await verifyAccount({source: 'hilton', profile: 'transport', action: 'check', methods: hiltonMethods, driver: () => driver, signal: new AbortController().signal, seams: seams as never, onHumanLogin: () => {}})
            .then(() => 'verified', (error: any) => error.step ?? error.code ?? error.message);
        assert.match(result, dom === 'interactive' ? /^page-credential-preparation-[a-z]+-timeout$/ : /^page-initial-proof-load-timeout$/);
        assert.ok(h.calls.some(call => call.method === 'tab.create' || call.method === 'tab.navigate'), 'a sign-in tab was prepared');
        assert.equal(counted.invocations, 0, 'no saved submission');
        assert.deepEqual(await local.attempt(), before, 'no saved reservation');
        assert.equal(counted.humanWaits, 0, 'a page timeout selects no human fallback');
        assert.equal(counted.closes, 1, 'the operation took its normal cleanup path once (the connector closes owned tabs)');
    });
}

// ---- Human-tab preparation ----

async function preparedTab(t: TestContext, route: 'hilton.login' | 'hilton.home', options: Parameters<typeof hiltonTransport>[1] = {}) {
    const h = await hiltonTransport(t, options);
    const created = await h.op.call('tab.create', {route, href: route === 'hilton.login' ? h.login : h.home, intentId: 'e'.repeat(32)}, {timeoutMs: 15000});
    await h.op.call('tab.wait', {tab: created.tab, ready: 'complete'}, {timeoutMs: 5000});
    const driver = new HiltonAccountDriver({pause: capped});
    (driver as any).tab = created.tab; (driver as any).loginIntent = route === 'hilton.login';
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
test('human tab: the account page redirected to the login page (live 2026-10-18) is navigated to the login intent, and human.wait presents it', async t => {
    // Live: the proof's account tab (intent hilton.home) landed on Hilton's login page; tab.state
    // reported hilton.login, the driver kept the tab, and human.wait refused it (unauthorized-action).
    const p = await preparedTab(t, 'hilton.home');
    const id = p.h.tabId();
    p.h.chrome.navigatePending(id, p.h.login + '?forwardPageURI=%2Fen%2Fhilton-honors%2Fguest%2Fmy-account%2F'); p.h.chrome.commit(id);
    while ((await p.h.op.call('tab.state', {tab: p.tab})).route !== 'hilton.login') await delay(5, new AbortController().signal);
    assert.deepEqual(await p.driver.humanTab(p.h.op), p.tab);
    const navigations = p.h.calls.slice(p.from).filter(call => call.method === 'tab.navigate');
    assert.equal(navigations.length, 1); assert.equal(navigations[0]!.params.route, 'hilton.login');
    // The human signs in: the tab settles on the account route and the wait completes.
    setTimeout(() => { void p.h.chrome.api.tabs.update(id, {url: p.h.home}); }, 300);
    assert.deepEqual(await p.h.op.call('human.wait', {tab: p.tab, purpose: 'sign-in', durationMs: 10000}, {timeoutMs: 10000}), {ended: 'completed'});
});
test('human tab: no usable document never triggers navigation; preparation ends at its page end', async t => {
    shortPages(t, 3000);
    const p = await preparedTab(t, 'hilton.home');
    const id = p.h.tabId();
    p.h.chrome.navigatePending(id, 'https://www.hilton.com/en/unregistered/'); p.h.chrome.commit(id);
    const started = Date.now();
    // The any-page channel binds a route-null document there: the page loaded (usable phase), yet it is no usable tab.
    await assert.rejects(p.driver.humanTab(p.h.op), (error: unknown) => pageTimedOut(error) && (error as HotelError).step === 'page-human-preparation-usable-timeout');
    assert.ok(Date.now() - started < 3000 + 1000, 'within the preparation page step');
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
    await assert.rejects(expiring.driver.humanTab(expiring.h.op), (error: unknown) => error instanceof ConnectorError && ['timeout', 'cancelled'].includes(error.code));
    assert.ok(Date.now() <= expiring.h.op.deadline + 1000, 'ended with the operation');
    const cancelling = await preparedTab(t, 'hilton.login');
    cancelling.h.controller.abort();
    await assert.rejects(cancelling.driver.humanTab(cancelling.h.op), (error: unknown) => error instanceof ConnectorError && error.code === 'cancelled');
});

// ---- Review of a8d9480: cleanup precedence, acceptance after cleanup, late readiness, restored boundaries ----

/** Date.now moves only when a test says so (plus real time). */
function skew(t: TestContext) {
    const real = Date.now.bind(Date);
    let offset = 0;
    t.mock.method(Date, 'now', () => real() + offset);
    return (ms: number) => { offset += ms; };
}
/** A FixtureOperation behind a wrapper with its own cancellation signal. */
function fixtureOp(scenario: ConstructorParameters<typeof FixtureOperation>[0], hooks: Parameters<typeof wrap>[1] = {}) {
    const fixture = new FixtureOperation(scenario), controller = new AbortController();
    const op = wrap(fixture, hooks);
    return {fixture, controller, op: {...op, call: op.call, remaining: op.remaining, get deadline() { return fixture.deadline; }, reference: fixture.reference, signal: controller.signal} as HiltonOperation};
}
test('review P1: phase expiry never hides a failed capture release; the release failure is terminal', async t => {
    const advance = skew(t);
    let reads = 0;
    const {fixture, op} = fixtureOp({signedIn: false}, {
        before: method => { if (method === 'private.release') throw new ConnectorError('ownership-mismatch'); },
        after: method => { if (method === 'sdk.read' && ++reads === 1) advance(3000); },
    });
    try {
        shortPages(t, 2000);
        const error = await outcome(new HiltonAccountDriver({pause: async () => {}}), op);
        assert.ok(error instanceof ConnectorError && error.code === 'ownership-mismatch', String(error));
    } finally { fixture.close(); }
});
for (const candidate of ['authenticated', 'signed-out'] as const) {
    test(`A5: a ${candidate} result explicitly completed before the end survives a successful cleanup tail past it`, async t => {
        shortPages(t, 6000);
        const advance = skew(t);
        let released = 0;
        const {fixture, op} = fixtureOp({signedIn: candidate === 'authenticated'}, {after: method => { if (method === 'private.release' && ++released === 1) advance(7000); }});
        const pauses: number[] = [];
        try {
            assert.equal(await outcome(new HiltonAccountDriver({pause: async ms => { pauses.push(ms); }}), op), candidate);
            if (candidate === 'signed-out') assert.deepEqual(pauses.filter(ms => ms >= 1500), [1500, 3000], 'the full stabilization ran before the cleanup tail');
        } finally { fixture.close(); }
    });
}
test('A5: an uncompleted candidate whose last continuity read returns past the end publishes nothing', async t => {
    shortPages(t, 6000);
    const advance = skew(t);
    let states = 0;
    const {fixture, op} = fixtureOp({signedIn: true}, {after: method => { if (method === 'tab.state' && ++states === 1) advance(7000); }});
    try { assert.ok(pageTimedOut(await outcome(new HiltonAccountDriver({pause: async () => {}}), op))); }
    finally { fixture.close(); }
});
test('review P1: an observed stop outcome survives a cleanup tail past the proof end', async t => {
    shortPages(t, 6000);
    const advance = skew(t);
    let released = 0;
    const {fixture, op} = fixtureOp({heading: 'Access Denied', native: true}, {after: method => { if (method === 'private.release' && ++released === 1) advance(7000); }});
    try {
        const error = await outcome(new HiltonAccountDriver({pause: async () => {}}), op);
        assert.ok(error && (error as {code?: string}).code === 'ACCESS_DENIED', String(error));
    } finally { fixture.close(); }
});
test('review P2: a late successful preparation wait (existing and new login tab) never enters the human wait', async t => {
    shortPages(t, 2000);
    const advance = skew(t);
    for (const existing of [true, false]) {
        let waits = 0;
        const {fixture, op} = fixtureOp({signedIn: false}, {after: method => { if (method === 'tab.wait' && ++waits === 1) advance(3000); }});
        const driver = new HiltonAccountDriver({pause: async () => {}});
        try {
            if (existing) (driver as any).tab = (await fixture.call('tab.create', {route: 'hilton.login', href: 'https://www.hilton.com/en/hilton-honors/login/', intentId: 'e'.repeat(32)})).tab;
            await assert.rejects(driver.humanTab(op), pageTimedOut, String(existing));
            assert.notEqual(driver.trace.phase, 'human-wait');
        } finally { fixture.close(); }
    }
});
test('review P2: a late readiness result past the page end starts no counted sample', async t => {
    shortPages(t, 2000);
    const advance = skew(t);
    let waits = 0;
    const {fixture, op} = fixtureOp({signedIn: false}, {after: (method, params) => { if (method === 'tab.wait' && params.ready === 'interactive' && ++waits === 1) advance(3000); }});
    const driver = new HiltonAccountDriver({pause: async () => {}});
    try {
        assert.ok(pageTimedOut(await outcome(driver, op)));
        assert.equal(fixture.calls.filter(call => call.method === 'sdk.read').length, 0, 'no read followed the late readiness result');
    } finally { await driver.settle(fixture); fixture.close(); }
});
test('restored: a tab.state timeout in the login sample is a pending sample, not a failure', async t => {
    const loginApp = "document.title='Hilton Honors Login';window.__ENV={DX_GRAPHQL_CLIENT_URI:'/graphql/customer',DX_AUTH_APP_ID_OHW:'fixture-app'};" +
        "document.body.insertAdjacentHTML('beforeend','<script id=\"__NEXT_DATA__\" type=\"application/json\">{}</script><button type=\"button\">Sign In</button>')";
    const h = await hiltonTransport(t, {onPage: win => win.eval(loginApp)});
    let metadata = false, timedOut = 0;
    const op = wrap(h.op, {
        before: method => { if (method === 'tab.state' && metadata && !timedOut) { timedOut++; throw new ConnectorError('timeout'); } },
        after: (method, params) => { if (method === 'sdk.read' && params.operation === 'hilton.native-metadata') metadata = true; },
    });
    shortPages(t, 8000);
    const driver = new HiltonAccountDriver({pause: capped});
    const status = await outcome(driver, op);
    assert.equal(timedOut, 1, 'the login sample snapshot timed out');
    assert.ok(typeof status === 'string' || pageTimedOut(status), 'no read error escaped: ' + String(status));
    assert.notEqual(status, 'authenticated');
    assert.ok(driver.trace.polls > 1, 'the proof kept polling inside its page step');
    balanced(h);
});
for (const point of ['read', 'pause', 'final'] as const) for (const stop of ['cancel', 'expire'] as const) {
    test(`restored: ${stop === 'cancel' ? 'cancellation' : 'operation expiry'} at the counted ${point} boundary stays terminal`, async () => {
        let reads = 0, states = 0;
        const box: {fire?: () => void} = {};
        const {fixture, controller, op} = fixtureOp({signedIn: false}, {
            before: method => { if (point === 'final' && method === 'tab.state' && ++states === 3) box.fire!(); },
            after: (method, params) => { if (point === 'read' && method === 'sdk.read' && params.operation === 'hilton.session' && ++reads === 2) box.fire!(); },
        });
        box.fire = () => { if (stop === 'cancel') controller.abort(); else fixture.deadline = Date.now() - 1; };
        let paused = 0;
        const driver = new HiltonAccountDriver({pause: async ms => { if (point === 'pause' && ms === 3000 && !paused++) box.fire!(); }});
        try {
            const error = await outcome(driver, op);
            assert.ok(error instanceof ConnectorError && error.code === (stop === 'cancel' ? 'cancelled' : 'timeout'), `${point}/${stop}: ${String(error)}`);
        } finally { fixture.deadline = Date.now() + 60000; await driver.settle(fixture); fixture.close(); }
    });
}
test('policy: a proof that stays inconclusive to its page end selects neither layer: no human wait and no saved attempt', async t => {
    shortPages(t, 1500);
    const fixture = new FixtureOperation({native: true, signedIn: false});
    t.after(() => fixture.close());
    const local = await hiltonEntry(t, {}), before = await local.attempt(), {counted, seams} = policy(local, fixture);
    const driver = new HiltonAccountDriver({pause: capped});
    let prepared = 0;
    const humanTab = driver.humanTab.bind(driver);
    driver.humanTab = async operation => { prepared++; return humanTab(operation); };
    const result = await verifyAccount({source: 'hilton', profile: 'transport', action: 'check', methods: hiltonMethods, driver: () => driver, signal: new AbortController().signal, seams: seams as never, onHumanLogin: () => {}})
        .then(() => 'verified', (error: any) => error.code ?? error.message);
    assert.equal(result, 'HOTEL_PAGE_TIMEOUT');
    assert.deepEqual([prepared, counted.humanWaits, counted.invocations], [0, 0, 0], 'no human preparation, wait or saved submission');
    assert.deepEqual(await local.attempt(), before);
});

// ---- Re-review of 15d8727: authority failures and rejection precedence ----

for (const at of ['interactive-readiness', 'counted-snapshot'] as const) {
    test(`re-review P1: an ownership failure at the ${at} is terminal; no further evidence, reservation or human fallback`, async t => {
        let failedAt = -1;
        const fixture = new FixtureOperation({signedIn: false});
        t.after(() => fixture.close());
        const fail = (method: string, params: any) => failedAt < 0 && (at === 'interactive-readiness' ? method === 'tab.wait' && params.ready === 'interactive' : method === 'tab.state');
        const op = wrap(fixture, {before: (method, params) => { if (fail(method, params)) { failedAt = fixture.calls.length; throw new ConnectorError('ownership-mismatch'); } }});
        const direct = await outcome(new HiltonAccountDriver({pause: async () => {}}), op);
        assert.ok(direct instanceof ConnectorError && direct.code === 'ownership-mismatch', String(direct));
        assert.equal(fixture.calls.slice(failedAt).some(call => call.method === 'sdk.read' || call.method === 'tab.state' || call.method === 'tab.wait'), false, 'no further evidence work');
        failedAt = -1;
        const local = await hiltonEntry(t, {}), before = await local.attempt(), {counted, seams} = policy(local, op);
        const result = await verifyAccount({source: 'hilton', profile: 'transport', action: 'check', methods: hiltonMethods, driver: () => new HiltonAccountDriver({pause: async () => {}}), signal: new AbortController().signal, seams: seams as never, onHumanLogin: () => {}})
            .then(() => 'verified', (error: any) => error.code ?? error.message);
        assert.notEqual(result, 'verified');
        assert.deepEqual([counted.invocations, counted.humanWaits], [0, 0], 'no saved submission and no human fallback');
        assert.deepEqual(await local.attempt(), before, 'no saved reservation');
    });
}
for (const skewed of [true, false]) {
    test(`re-review P1: a parallel login-form refusal wins over a late SDK read's phase expiry${skewed ? '' : ' (control without expiry)'}`, async t => {
        const advance = skew(t);
        let sessionReads = 0, refused = 0;
        const fixture = new FixtureOperation({native: true, signedIn: false});
        t.after(() => fixture.close());
        const op = wrap(fixture, {
            before: (method, params) => {
                const win = (fixture as any).all.at(-1)?.win;
                // Hilton's login application on the account route: no SDK, no native session.
                if (method === 'tab.wait' && params.ready === 'interactive' && win && !win.document.getElementById('app-shell'))
                    { win.document.title = 'Hilton Honors Login'; win.document.body.insertAdjacentHTML('beforeend', '<script id="app-shell" type="application/json"></script><script id="__NEXT_DATA__" type="application/json">{}</script><button type="button">Sign In</button>'); }
                if (method === 'document.probe' && params.facts.includes('login.shape')) { refused++; throw new ConnectorError('unauthorized-origin'); }
            },
            after: (method, params) => { if (skewed && method === 'sdk.read' && params.operation === 'hilton.session' && ++sessionReads === 2) advance(13000); },
        });
        shortPages(t, 12000);
        const error = await outcome(new HiltonAccountDriver({pause: async () => {}}), op);
        assert.equal(refused, 1);
        assert.ok(error && (error as {code?: string}).code === 'SITE_CHANGED' && (error as {step?: string}).step === 'hilton-account-origin-mismatch', String(error));
        const delivered = fixture.calls.filter(call => call.method === 'sdk.read').length;
        assert.equal(fixture.calls.filter(call => call.method === 'private.release').length, delivered, 'every delivered capture was released');
    });
}

// ---- Re-review 3: one total precedence for parallel and settled outcomes (table-driven) ----

const sdkKinds = ['ownership', 'origin', 'refusal', 'site', 'network', 'scripting', 'replaced', 'authenticated', 'none'] as const;
const probeKinds = ['ownership', 'denied', 'challenge', 'network', 'scripting', 'none'] as const;
type Kind = typeof sdkKinds[number] | typeof probeKinds[number] | 'expiry';
/** Rank and expected proof result of each outcome, in the agreed order. */
// Contract 4b: the page end is terminal (`HOTEL_PAGE_TIMEOUT`) and ranks below observed stops but
// above a challenge that was not completed in time; a pending inspection ends at the page end too.
const ranked: Record<Exclude<Kind, 'none'>, {rank: number; result: string}> = {
    ownership: {rank: 1, result: 'ownership-mismatch'}, origin: {rank: 1, result: 'SITE_CHANGED'}, refusal: {rank: 1, result: 'ACCESS_DENIED'},
    denied: {rank: 1, result: 'ACCESS_DENIED'}, challenge: {rank: 1, result: 'VERIFICATION_REQUIRED'}, network: {rank: 3, result: 'NETWORK_ERROR'},
    site: {rank: 2, result: 'SITE_CHANGED'},
    scripting: {rank: 5, result: 'HOTEL_PAGE_TIMEOUT'}, replaced: {rank: 5, result: 'HOTEL_PAGE_TIMEOUT'}, expiry: {rank: 4, result: 'HOTEL_PAGE_TIMEOUT'}, authenticated: {rank: 6, result: 'authenticated'},
};
const expected = (kinds: Kind[]) => {
    let best: {rank: number; result: string} | undefined;
    const stops = kinds.filter(kind => ['ownership', 'origin', 'refusal', 'denied', 'site', 'network', 'expiry'].includes(kind));
    for (const kind of (stops.length ? stops : kinds)) if (kind !== 'none' && (!best || ranked[kind].rank < best.rank)) best = ranked[kind];
    return best?.result ?? 'HOTEL_PAGE_TIMEOUT';
};
/** With expiry, the later member arrives at or after the page end: its result or rejection is late and
 * dropped (contract 4b), so only the page end represents it. */
const arrived = (sdk: typeof sdkKinds[number], probe: typeof probeKinds[number], first: 'sdk' | 'probe', expiry: boolean): Kind[] =>
    expiry ? (first === 'sdk' ? [sdk, 'expiry'] : ['expiry', probe]) : [sdk, probe];
const loginApp = (win: any) => { win.document.title = 'Hilton Honors Login'; win.document.body.insertAdjacentHTML('beforeend', '<script id="app-shell" type="application/json"></script><script id="__NEXT_DATA__" type="application/json">{}</script><button type="button">Sign In</button>'); };
const setFact = (facts: {id: string; value: unknown}[], id: string, value: string) => { const fact = facts.find(f => f.id === id); if (fact) fact.value = value; else facts.push({id, value}); };

/** The login sample's parallel SDK read and form probe, each with a chosen outcome, in a chosen
 * arrival order, optionally with the clock crossing the proof end as the later one arrives. */
async function pair(t: TestContext, sdk: typeof sdkKinds[number], probe: typeof probeKinds[number], first: 'sdk' | 'probe', expiry: boolean) {
    const advance = skew(t);
    const fixture = new FixtureOperation({native: true, signedIn: false});
    t.after(() => fixture.close());
    let sessions = 0, probed = false, shaped = false, firstDone!: () => void;
    // The later member waits until the first one has been received, then (optionally) crosses the end.
    const received = new Promise<void>(resolve => { firstDone = resolve; });
    const late = async (task: 'sdk' | 'probe') => {
        if (task === first) { setTimeout(firstDone, 10); return; }
        await received; await delay(10, new AbortController().signal);
        if (expiry) advance(13000);
    };
    const op: HiltonOperation = {
        remaining: () => fixture.remaining(), signal: fixture.signal, reference: fixture.reference, get deadline() { return fixture.deadline; },
        call: (async (method: string, params: any, options: any) => {
            const win = (fixture as any).all.at(-1)?.win;
            if (method === 'tab.wait' && params.ready === 'interactive' && win && !win.document.getElementById('app-shell')) loginApp(win);
            if (method === 'sdk.read' && params.operation === 'hilton.session' && ++sessions === 2) {
                if (['ownership', 'origin', 'network', 'scripting', 'replaced'].includes(sdk)) {
                    await late('sdk');
                    throw new ConnectorError(({ownership: 'ownership-mismatch', origin: 'unauthorized-origin', network: 'network-error', scripting: 'internal-error', replaced: 'document-changed'} as const)[sdk as 'ownership']);
                }
                if (sdk === 'authenticated') win.eval(signedInSdk());
                const value: any = await fixture.call(method as any, params, options);
                if (sdk === 'refusal') setFact(value.facts, 'page.refusal', 'true');
                if (sdk === 'site') setFact(value.facts, 'sdk.error-phase', 'method-before');
                // The authenticated observation is this read's alone: later inspections see the login app again.
                if (sdk === 'authenticated') delete win.authClient;
                await late('sdk');
                return value;
            }
            if (method === 'document.probe' && params.facts.includes('login.shape') && !probed) {
                probed = true;
                if (['ownership', 'network', 'scripting'].includes(probe)) {
                    await late('probe');
                    throw new ConnectorError(({ownership: 'ownership-mismatch', network: 'network-error', scripting: 'internal-error'} as const)[probe as 'ownership']);
                }
                const value: any = await fixture.call(method as any, params, options);
                if (probe === 'denied' || probe === 'challenge') { setFact(value.facts, 'login.shape', probe); shaped = true; }
                await late('probe');
                return value;
            }
            return fixture.call(method as any, params, options);
        }) as HiltonOperation['call'],
    };
    shortPages(t, 4600);
    const driver = new HiltonAccountDriver({pause: async ms => { advance(ms); }});
    let result: string = 'unobserved';
    const prove = driver.prove.bind(driver), counts = {saved: 0, reservations: 0, human: 0};
    driver.prove = async (operation, salt) => {
        try { const value = await prove(operation, salt); result = value.status; return value; }
        catch (error: any) { result = error.code ?? String(error); throw error; }
    };
    const local = Object.assign(Object.create(op), {
        purpose: 'authentication', snapshot: {source: 'hilton'},
        outsideLocks: (fn: () => unknown) => fn(),
        reserveAttempt: async () => { counts.reservations++; },
        waitForHuman: async () => { counts.human++; throw new Error('SYNTHETIC_HUMAN_STOP'); },
    }) as LocalHotelOperation;
    await new HotelRecoveryPolicy(local, driver, {
        invoke: async () => { counts.saved++; throw new Error('SYNTHETIC_SAVED_STOP'); }, receipts: {} as never,
    }).run(async () => { throw new Error('SYNTHETIC_WORK_STOP'); }).catch(() => {});
    const want = expected(arrived(sdk, probe, first, expiry));
    if (!['authenticated', 'VERIFICATION_REQUIRED'].includes(want))
        assert.deepEqual(counts, {saved: 0, reservations: 0, human: 0}, 'every terminal pair forbids both recovery layers');
    if (['ownership', 'origin', 'refusal', 'site', 'network'].includes(sdk) || ['ownership', 'denied', 'challenge', 'network'].includes(probe))
        assert.deepEqual([counts.saved, counts.reservations], [0, 0], 'any observed stop forbids saved recovery');
    const delivered = fixture.calls.filter(call => call.method === 'sdk.read' || call.method === 'fetch.read').length;
    assert.equal(fixture.calls.filter(call => call.method === 'private.release').length, delivered, 'captures are always released');
    assert.equal(sessions >= 2 && probed, true, 'the login sample ran its pair');
    void shaped;
    return {result, op, fixture};
}
test('re-review 3: every SDK/probe outcome pair, both arrival orders, with and without the page end, follows the total precedence', async t => {
    const failures: string[] = [];
    for (const sdk of sdkKinds) for (const probe of probeKinds) for (const first of ['sdk', 'probe'] as const) for (const expiry of [false, true]) {
        const want = expected(arrived(sdk, probe, first, expiry));
        const {result} = await pair(t, sdk, probe, first, expiry);
        if (result !== want) failures.push(`${sdk}+${probe} ${first}-first${expiry ? ' expiry' : ''}: ${result} (want ${want})`);
        t.mock.restoreAll();
    }
    assert.deepEqual(failures, []);
});
for (const [sdk, probe, expiry] of [['scripting', 'ownership', false], ['none', 'denied', true]] as const) {
    test(`re-review 3: policy level, ${sdk} SDK read with ${probe} probe${expiry ? ' and a late SDK across the end' : ''}: no reservation, no saved attempt, no human fallback`, async t => {
        const {op} = await pair(t, sdk, probe, expiry ? 'probe' : 'sdk', expiry);
        void op;
        // Replay the same pair under the recovery policy with a fresh page.
        t.mock.restoreAll();
        const advance = skew(t);
        const fixture = new FixtureOperation({native: true, signedIn: false});
        t.after(() => fixture.close());
        let sessions = 0, probed = false, probeDone!: () => void;
        const probeReceived = new Promise<void>(resolve => { probeDone = resolve; });
        const policyOp = wrap(fixture, {
            before: async (method, params) => {
                const win = (fixture as any).all.at(-1)?.win;
                if (method === 'tab.wait' && params.ready === 'interactive' && win && !win.document.getElementById('app-shell')) loginApp(win);
                if (sdk === 'scripting' && method === 'sdk.read' && params.operation === 'hilton.session' && ++sessions === 2) throw new ConnectorError('internal-error');
                if (probe === 'ownership' && method === 'document.probe' && params.facts.includes('login.shape') && !probed) { probed = true; throw new ConnectorError('ownership-mismatch'); }
            },
            after: async (method, params, value) => {
                if (probe === 'denied' && method === 'document.probe' && params.facts.includes('login.shape') && !probed) { probed = true; setFact(value.facts, 'login.shape', 'denied'); setTimeout(probeDone, 10); }
                if (expiry && method === 'sdk.read' && params.operation === 'hilton.session' && ++sessions === 2) { await probeReceived; await delay(10, new AbortController().signal); advance(13000); }
            },
        });
        const local = await hiltonEntry(t, {}), before = await local.attempt(), {counted, seams} = policy(local, policyOp);
        shortPages(t, 4600);
        const result = await verifyAccount({source: 'hilton', profile: 'transport', action: 'check', methods: hiltonMethods, driver: () => new HiltonAccountDriver({pause: async ms => { advance(ms); }}), signal: new AbortController().signal, seams: seams as never, onHumanLogin: () => {}})
            .then(() => 'verified', (error: any) => error.code ?? error.message);
        assert.equal(result, probe === 'ownership' ? 'UNEXPECTED_RESPONSE' : 'ACCESS_DENIED', 'the ownership refusal (reported as an unexpected connector response) or the observed denial ends the command');
        assert.deepEqual([counted.invocations, counted.humanWaits], [0, 0], 'no saved attempt and no human fallback');
        assert.deepEqual(await local.attempt(), before, 'no saved reservation');
    });
}

// ---- Defect return 4: fail-closed classification and final-continuity precedence ----

const terminalRefusalCodes = ['rate-limited', 'access-denied', 'redirect-refused', 'graphql-rejected', 'guard-failed'] as const;
for (const code of terminalRefusalCodes) {
    test(`defect return: rejected ${code} is terminal by default; no reservation or fallback`, async t => {
        const fixture = new FixtureOperation({signedIn: false});
        t.after(() => fixture.close());
        let refused = false;
        const op = wrap(fixture, {before: (method, params) => {
            if (!refused && method === 'sdk.read' && params.operation === 'hilton.session') { refused = true; throw new ConnectorError(code); }
        }});
        const direct = await outcome(new HiltonAccountDriver({pause: async () => {}}), op);
        assert.ok(direct instanceof ConnectorError && direct.code === code, String(direct));

        refused = false;
        const local = await hiltonEntry(t, {}), before = await local.attempt(), {counted, seams} = policy(local, op);
        const result = await verifyAccount({source: 'hilton', profile: 'transport', action: 'check', methods: hiltonMethods, driver: () => new HiltonAccountDriver({pause: async () => {}}), signal: new AbortController().signal, seams: seams as never, onHumanLogin: () => {}})
            .then(() => 'verified', (error: any) => error.code ?? error.message);
        assert.notEqual(result, 'verified');
        assert.deepEqual([counted.invocations, counted.humanWaits], [0, 0]);
        assert.deepEqual(await local.attempt(), before, 'a connector refusal never reserves the saved slot');
        const delivered = fixture.calls.filter(call => call.method === 'sdk.read' || call.method === 'fetch.read').length;
        assert.equal(fixture.calls.filter(call => call.method === 'private.release').length, delivered, 'all delivered captures were released');
    });
}

async function refusalThenFinalReplacement(t: TestContext, policyRun: boolean) {
    let h!: Transport, replaced = false;
    h = await hiltonTransport(t, {onPage: win => win.eval(signedOutSdk)});
    const op = wrap(h.op, {after: (method, params, value) => {
        if (replaced || method !== 'sdk.read' || params.operation !== 'hilton.session') return;
        setFact(value.facts, 'page.refusal', 'true');
        replaced = true;
        const id = h.tabId();
        h.chrome.replaceDocument(id);
        h.chrome.finishLoading(id);
    }});
    if (!policyRun) {
        const result = await outcome(new HiltonAccountDriver({pause: capped}), op);
        assert.ok(result && (result as {code?: string}).code === 'ACCESS_DENIED', String(result));
    } else {
        const local = await hiltonEntry(t, {}), before = await local.attempt(), {counted, seams} = policy(local, op);
        const result = await verifyAccount({source: 'hilton', profile: 'transport', action: 'check', methods: hiltonMethods, driver: () => new HiltonAccountDriver({pause: capped}), signal: new AbortController().signal, seams: seams as never, onHumanLogin: () => {}})
            .then(() => 'verified', (error: any) => error.code ?? error.message);
        assert.equal(result, 'ACCESS_DENIED');
        assert.deepEqual([counted.invocations, counted.humanWaits], [0, 0], 'the later replacement cannot erase the refusal');
        assert.deepEqual(await local.attempt(), before, 'zero saved reservations after any observed stop');
    }
    assert.equal(replaced, true, 'the final continuity snapshot observed a replacement');
    balanced(h);
}
test('defect return: a refusal survives a successful final snapshot replacement', t => refusalThenFinalReplacement(t, false));
test('defect return policy: final replacement after refusal makes zero saved reservations and releases every capture', t => refusalThenFinalReplacement(t, true));

test('review: a debug refusal view with about 100 ms left cannot replace ACCESS_DENIED with the page timeout', async t => {
    fs.mkdirSync(path.join(process.cwd(), '.dev'), {recursive: true});
    const directory = fs.mkdtempSync(path.join(process.cwd(), '.dev', 'hilton-refusal-view-'));
    startDebug({dir: directory, sources: ['hilton'], command: 'account', stderr: false});
    t.after(() => { finishDebug({}); fs.rmSync(directory, {recursive: true, force: true}); });
    const advance = skew(t);
    shortPages(t, 2000);
    const fixture = new FixtureOperation({signedIn: false});
    t.after(() => fixture.close());
    let refused = false, advanced = false, diagnosticReads = 0;
    const op = wrap(fixture, {
        before: async method => {
            if (method === 'dom.read') { diagnosticReads++; await new Promise<never>(() => {}); }
        },
        after: (method, params, value) => {
            if (!refused && method === 'sdk.read' && params.operation === 'hilton.session') {
                refused = true;
                setFact(value.facts, 'page.refusal', 'true');
            }
            if (refused && !advanced && method === 'private.release') { advanced = true; advance(1900); }
        },
    });
    const result = await outcome(new HiltonAccountDriver({pause: async () => {}}), op);
    assert.ok(result instanceof HotelError && result.code === 'ACCESS_DENIED', String(result));
    assert.equal(diagnosticReads, 0, 'the diagnostic is skipped instead of starting inside the final ~100 ms');
});
