// A1 (human-login window), LW-4: the installed Hotels connector, with no source change, honors what
// the hotel harness now asks of it: a ten-minute `human.wait` inside an `authentication` operation
// opened for the working time plus one human step (40 minutes). The real connector session (operation
// and command deadlines), the composed executor and the real tab lifecycle (the human window, its
// 500 ms polling) run over a synthetic Chrome under a controlled clock. No real wait, browser, account
// or provider is involved.
import test, {type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {chromeMock} from './fixtures/hotel-connector-runtime.js';
import {bundledPrimitiveInjections} from './fixtures/hotel-primitives.js';
import {command, memoryStore, owner as sessionOwner, peer} from './fixtures/hotel-connector-transport.js';
import {HotelTabLifecycle} from '../src/hotel/tab-lifecycle.js';
import {bounds, inputSchemas, methods, type Method, type Reply} from '../src/hotel/connector/contract.js';
import {sharedFidelityLimits} from '../src/hotel/connector/registry/shared.js';
import {ComposedExecutor} from '../src/hotel/connector/runtime/executor.js';
import {ConnectorSessions} from '../src/hotel/connector/transport/session.js';
import {ConnectorScheduler} from '../src/hotel/connector/transport/scheduler.js';
import {randomHex} from '../src/hotel/connector/transport/wire.js';

const minute = 60000;
/** What the hotel harness sends (packages/hotel-harness/src/connector/operation.ts). */
const humanWindowMs = 10 * minute, workMs = 30 * minute, operationMs = workMs + humanWindowMs;

type Provider = 'hilton' | 'ihg' | 'marriott';
/** Per provider: the presentable sign-in route, the settled provider page that ends the wait, and
 * the page states the person passes through first, all of which the lifecycle keeps waiting on. */
const sites = {
    hilton: {route: 'hilton.login', start: 'https://www.hilton.com/en/hilton-honors/login/', done: 'https://www.hilton.com/en/hilton-honors/guest/my-account/',
        // The login page again after a form error (same page), then a verification challenge elsewhere.
        states: ['https://www.hilton.com/en/hilton-honors/login/', 'https://verify.example.net/challenge', 'https://www.hilton.com/en/synthetic-verification/']},
    ihg: {route: 'ihg.home', start: 'https://www.ihg.com/hotels/us/en/reservation', done: 'https://www.ihg.com/hotels/us/en/reservation',
        // The sign-in page, a verification challenge on another origin, then the sign-in page again.
        states: ['https://www.ihg.com/rewardsclub/us/en/sign-in/?fwdest=https://www.ihg.com/hotels/us/en/reservation', 'https://verify.example.net/challenge', 'https://www.ihg.com/rewardsclub/us/en/sign-in/?fwdest=https://www.ihg.com/hotels/us/en/reservation']},
    marriott: {route: 'marriott.login', start: 'https://www.marriott.com/sign-in.mi', done: 'https://www.marriott.com/loyalty/myAccount/default.mi',
        states: ['https://www.marriott.com/sign-in.mi', 'https://verify.example.net/challenge', 'https://www.marriott.com/synthetic-verification.mi']},
} as const;

const turn = () => new Promise<void>(resolve => setImmediate(resolve));
async function settle(turns = 4) { for (let i = 0; i < turns; i++) await turn(); }

/** The connector below its socket: session, composed executor, lifecycle, synthetic Chrome. The
 * operation is opened exactly as the harness client opens it (`durationMs`, command deadline). */
async function connector(t: TestContext, provider: Provider) {
    const site = sites[provider];
    t.mock.timers.enable({apis: ['Date', 'setTimeout'], now: Date.parse('2099-01-01T00:00:00.000Z')});
    const chrome = chromeMock({extensionId: 'a'.repeat(32), syncCommit: true, pages: url => url.startsWith('https://www.' + provider + '.com/') ? '<main><h1>Synthetic</h1></main>' : undefined});
    const lifecycle = new HotelTabLifecycle(chrome.api as any, 'b'.repeat(64), bundledPrimitiveInjections.probes.pin);
    const pump = async (ms: number, step = 500) => { for (let left = ms; left > 0; left -= step) { t.mock.timers.tick(Math.min(step, left)); await settle(); } };
    /** Lets asynchronous work finish without the clock moving. */
    const run = async <T>(work: Promise<T>): Promise<T> => {
        let done = false; void work.then(() => { done = true; }, () => { done = true; });
        for (let i = 0; i < 2000 && !done; i++) { t.mock.timers.tick(0); await settle(1); }
        assert.ok(done, 'the step finished without waiting');
        return work;
    };
    await run(lifecycle.ledger.ready);
    const executor = new ComposedExecutor(chrome.api, lifecycle, bundledPrimitiveInjections);
    const sessions = new ConnectorSessions(await run(ConnectorScheduler.create(memoryStore(), 0)), executor);
    const p = peer(), o = sessionOwner(sessions, p), openedAt = Date.now(), end = openedAt + operationMs;
    const send = (method: Method, params: unknown, extra: {timeoutMs?: number} = {}) => sessions.dispatch(p, command(o, method, params, {deadline: end, ...extra}));
    const ok = async (method: Method, params: unknown) => { const reply = await run(send(method, params)); assert.equal(reply.ok, true, method + ' ' + JSON.stringify(reply)); return (reply as Extract<Reply, {ok: true}>).result as any; };
    const opened = await ok('operation.open', {provider, purpose: 'authentication', durationMs: operationMs});
    assert.equal(opened.deadline, end, 'the connector accepts the 40-minute operation as asked');
    const created = await ok('tab.create', {route: site.route, href: site.start, intentId: randomHex()});
    assert.equal((await ok('tab.wait', {tab: created.tab, ready: 'complete'})).route, site.route);
    const tabId = [...chrome.tabs.keys()][0]!;
    let gets = 0;
    const get = chrome.api.tabs.get.bind(chrome.api.tabs);
    chrome.api.tabs.get = async (id: number) => { gets++; return get(id); };
    /** Hands the tab to the person as the harness does: the window as both duration and timeout. */
    const prompt = () => {
        const at = Date.now(), state: {reply?: Reply} = {};
        void send('human.wait', {tab: created.tab, purpose: 'sign-in', durationMs: humanWindowMs}, {timeoutMs: humanWindowMs}).then(reply => { state.reply = reply; });
        return {at, state};
    };
    t.after(async () => {
        t.mock.timers.reset();
        await sessions.dispatch(p, command(o, 'operation.cancel', {}, {deadline: Date.now() + 10000})).catch(() => undefined);
        lifecycle.dispose(); chrome.dispose();
    });
    return {site, chrome, tabId, openedAt, pump, run, ok, send, prompt, show: (url: string) => chrome.api.tabs.update(tabId, {url}), polls: () => gets, created};
}
const code = (reply: Reply | undefined) => reply === undefined ? 'pending' : reply.ok ? (reply.result as {ended: string}).ended : reply.error.code;

test('the connector\'s own maxima are unchanged and contain the ten-minute window and the 40-minute operation', () => {
    assert.equal(bounds.humanWaitMs, 15 * minute);
    assert.equal(sharedFidelityLimits.humanWaitMs, 15 * minute);
    assert.equal(bounds.operationMaxMs, 60 * minute);
    assert.equal(bounds.operationDefaultMs, 30 * minute);
    assert.deepEqual([methods['human.wait'].defaultTimeoutMs, methods['human.wait'].maxTimeoutMs], [15 * minute, 15 * minute]);
    assert.ok(humanWindowMs <= bounds.humanWaitMs && operationMs <= bounds.operationMaxMs);
    const tab = {kind: 'tab', id: 'a'.repeat(32)};
    assert.equal(inputSchemas['human.wait'].check({tab, purpose: 'sign-in', durationMs: humanWindowMs}), true);
    assert.equal(inputSchemas['operation.open'].check({provider: 'hilton', purpose: 'authentication', durationMs: operationMs}), true);
});

for (const provider of ['hilton', 'ihg', 'marriott'] as const) {
    // T21 a (prompt at minute 3) and d1 (prompt at minute 25 of the operation).
    for (const [name, promptAt] of [['a', 3 * minute], ['d1', 25 * minute]] as const)
        test(`${provider} T21${name}: prompted ${promptAt / minute} min after the operation opened, a sign-in 9 min 59 s later completes the wait and the operation goes on`, async t => {
            const f = await connector(t, provider);
            await f.pump(promptAt, minute);
            const wait = f.prompt();
            assert.equal(wait.at - f.openedAt, promptAt);
            await f.pump(humanWindowMs - (f.site.done === f.site.start ? 2500 : 2000));
            assert.equal(code(wait.state.reply), 'pending');
            // The person leaves the presented page and the tab settles on the provider's page.
            if (f.site.done === f.site.start) { await f.show(f.site.states[0]); await f.pump(500); }
            await f.show(f.site.done);
            await f.pump(1000);
            assert.equal(code(wait.state.reply), 'completed');
            assert.equal(Date.now() - wait.at, humanWindowMs - 1000, 'accepted 9 min 59 s after the prompt');
            assert.equal(f.chrome.tabs.get(f.tabId)!.active, true, 'the sign-in tab was presented');
            // The operation is still live after its former 30-minute end: no surrounding limit ended it.
            if (name === 'd1') assert.ok(Date.now() - f.openedAt > workMs);
            assert.equal((await f.ok('operation.state', {})).state, 'active');
            assert.equal((await f.ok('tab.state', {tab: f.created.tab})).owned, true);
        });

    // T21 b, c (prompt at minute 3) and d2 (prompt at minute 25).
    for (const [name, promptAt] of [['b/c', 3 * minute], ['d2', 25 * minute]] as const)
        test(`${provider} T21${name}: prompted ${promptAt / minute} min after the operation opened, the wait polls through page changes and ends as a timeout at exactly ten minutes`, async t => {
            const f = await connector(t, provider);
            await f.pump(promptAt, minute);
            const wait = f.prompt(), before = f.polls();
            await f.pump(2 * minute);
            await f.show(f.site.states[0]);
            await f.pump(2 * minute);
            assert.equal(code(wait.state.reply), 'pending', 'the first page change is followed');
            await f.show(f.site.states[1]);
            await f.pump(3 * minute);
            assert.equal(code(wait.state.reply), 'pending', 'a verification page elsewhere is waited on');
            await f.show(f.site.states[2]);
            await f.pump(3 * minute - 1000);
            assert.equal(Date.now() - wait.at, humanWindowMs - 1000);
            assert.equal(code(wait.state.reply), 'pending', 'still pending 9 min 59 s after the prompt');
            await f.pump(500);
            assert.equal(code(wait.state.reply), 'pending');
            await f.pump(500);
            assert.equal(Date.now() - wait.at, humanWindowMs);
            assert.equal(code(wait.state.reply), 'timeout', 'the window ends ten minutes after the prompt; page changes never restart it');
            // The lifecycle polled the tab at its normal 500 ms interval for the whole window.
            assert.ok(f.polls() - before >= humanWindowMs / 500 - 5, `polls: ${f.polls() - before}`);
            // The operation itself was not ended by the wait: the harness, not the connector, ends it.
            if (name === 'd2') assert.ok(Date.now() - f.openedAt > workMs);
            assert.equal((await f.ok('operation.state', {})).state, 'active');
            // A repeated prompt cannot reopen the window.
            const again = await f.run(f.send('human.wait', {tab: f.created.tab, purpose: 'sign-in', durationMs: humanWindowMs}, {timeoutMs: humanWindowMs}));
            assert.equal(again.ok, false, 'refused: ' + code(again));
            // T24: the harness then cancels the operation, which closes the owned tab.
            // (The tab is on the provider's site here. A tab left on another site's page is hidden from the
            // connector, which then reports its cleanup unconfirmed and leaves it: unchanged behavior.)
            const cancelled = await f.run(f.send('operation.cancel', {}));
            assert.deepEqual([cancelled.ok, cancelled.ok && (cancelled.result as {cleanup: string}).cleanup], [true, 'complete']);
            assert.equal(f.chrome.tabs.size, 0, 'no owned tab is left open');
        });

    test(`${provider} T23a: a closed tab ends the wait as closed, not as a timeout`, async t => {
        const f = await connector(t, provider);
        await f.pump(3 * minute, minute);
        const wait = f.prompt();
        await f.pump(4 * minute);
        await f.chrome.close(f.tabId);
        await f.pump(1000);
        assert.equal(code(wait.state.reply), 'closed');
        const cancelled = await f.run(f.send('operation.cancel', {}));
        assert.equal(cancelled.ok, true);
        assert.equal(f.chrome.tabs.size, 0, 'no owned tab is left open');
    });
}
