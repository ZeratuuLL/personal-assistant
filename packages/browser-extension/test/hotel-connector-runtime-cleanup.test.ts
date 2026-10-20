// R-compose cleanup retry (review verdict 3): one single-flight cleanup attempt per
// operation, joined by every retry, and a same-site admission whose wait for that
// retry is bounded by its own admission deadline. N1 sessions with a synthetic executor.
import test from 'node:test';
import assert from 'node:assert/strict';
import {ConnectorSessions, type PrimitiveExecutor} from '../src/hotel/connector/transport/session.js';
import {ConnectorScheduler} from '../src/hotel/connector/transport/scheduler.js';
import {methods} from '../src/hotel/connector/contract.js';
import {command, deferred, memoryStore, owner, peer} from './fixtures/hotel-connector-transport.js';
import {randomHex} from '../src/hotel/connector/transport/wire.js';

function executor(settle: (deadline: number) => Promise<boolean>, work?: Promise<unknown>) {
    const started = deferred<void>();
    const counts = {settles: 0, active: 0, maxActive: 0};
    const value: PrimitiveExecutor = {capabilities: [methods['tab.create'].capability],
        execute: async () => { started.resolve(); await work; throw new Error('synthetic'); },
        settle: async (_owner, deadline) => { counts.settles++; counts.active++; counts.maxActive = Math.max(counts.maxActive, counts.active); try { return await settle(deadline); } finally { counts.active--; } }};
    return {value, counts, started: started.promise};
}
async function opened(sessions: ConnectorSessions, p = peer(), provider: 'ihg' | 'marriott' = 'ihg', admissionMs?: number) {
    const o = owner(sessions, p);
    const reply = await sessions.dispatch(p, command(o, 'operation.open', {provider, purpose: 'search', ...(admissionMs ? {admissionMs} : {})}));
    return {o, p, reply};
}

// Like the composed executor, this settle confirms only once its in-flight execution has
// actually ended, and never past its own cleanup deadline (contract 5a).
const settledBy = (work: Promise<unknown>) => (deadline: number) => new Promise<boolean>(resolve => {
    const timer = setTimeout(() => resolve(false), Math.max(0, deadline - Date.now()));
    void work.then(() => { clearTimeout(timer); resolve(true); });
});

test('a timed-out cleanup is bounded by its own deadline; a later cleanup makes progress, and concurrent retries join it, so settle never runs twice at once', async () => {
    const work = deferred<void>();
    const f = executor(settledBy(work.promise), work.promise);
    const sessions = new ConnectorSessions(await ConnectorScheduler.create(memoryStore(), 0), f.value);
    const {o, p, reply} = await opened(sessions);
    assert.equal(reply.ok, true);
    void sessions.dispatch(p, command(o, 'tab.create', {route: 'ihg.home', href: 'https://www.ihg.com/hotels/us/en/reservation', intentId: randomHex()}));
    await f.started; // the primitive is in flight, so the close has work to wait for
    // The close bound expires while the attempt still waits for the in-flight work.
    const closed = await sessions.dispatch(p, command(o, 'operation.close', {}, {timeoutMs: 50}));
    assert.deepEqual(closed.ok && closed.result, {closed: true, cleanup: 'unconfirmed'});
    // The expired attempt is over: it never awaited the hung work past its deadline.
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(f.counts.active, 0); assert.equal(f.counts.settles, 1);
    const retries = [sessions.retryCleanup(), sessions.retryCleanup()];
    work.resolve();
    await Promise.all(retries);
    assert.equal(f.counts.maxActive, 1); assert.equal(f.counts.settles, 2, 'both retries joined one fresh attempt, not the expired one');
    const again = await sessions.dispatch(p, command(o, 'operation.close', {}));
    assert.deepEqual(again.ok && again.result, {closed: true, cleanup: 'complete'});
});

test('the same-site cleanup retry before admission is bounded by the new admission deadline', async () => {
    let calls = 0;
    const f = executor(async () => { calls++; if (calls > 1) await new Promise(resolve => setTimeout(resolve, 1000)); return false; });
    const sessions = new ConnectorSessions(await ConnectorScheduler.create(memoryStore(), 0), f.value);
    const first = await opened(sessions);
    const closed = await sessions.dispatch(first.p, command(first.o, 'operation.close', {}));
    assert.deepEqual(closed.ok && closed.result, {closed: true, cleanup: 'unconfirmed'});
    const started = Date.now();
    const second = await opened(sessions, peer(), 'ihg', 30);
    const elapsed = Date.now() - started;
    assert.equal(second.reply.ok, false); if (!second.reply.ok) assert.equal(second.reply.error.code, 'admission-timeout');
    assert.ok(elapsed < 250, `returned within its admission deadline (${elapsed} ms)`);
    assert.equal(calls, 2, 'the retry ran; the old operation keeps its lease');
});
