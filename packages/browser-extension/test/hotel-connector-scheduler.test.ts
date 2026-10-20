import test from 'node:test';
import assert from 'node:assert/strict';
import {ConnectorScheduler, delay} from '../src/hotel/connector/transport/scheduler.js';
import {ConnectorSessions, type PrimitiveExecutor} from '../src/hotel/connector/transport/session.js';
import {bounds, type Handle, type Results} from '../src/hotel/connector/contract.js';
import {ConnectorError, randomHex} from '../src/hotel/connector/transport/wire.js';
import {capability, command, deferred, emptyExecutor, memoryStore, open, owner, peer} from './fixtures/hotel-connector-transport.js';
const signal = () => new AbortController().signal;
const leaseOwner = () => ({clientId: randomHex(), operationId: randomHex(), epoch: randomHex()});

test('G4 FIFO same-site admission, cross-site concurrency and exclusive auth wait for release', async () => {
    const store = memoryStore(), s = await ConnectorScheduler.create(store, 0), end = Date.now() + 5000;
    const first = leaseOwner(), second = leaseOwner(), auth = leaseOwner(), other = leaseOwner(), order: string[] = [];
    try {
        await s.acquire(first, 'hilton', 'search', end, signal());
        const b = s.acquire(second, 'hilton', 'search', end, signal()).then(() => {order.push('search');});
        const c = s.acquire(auth, 'hilton', 'authentication', end, signal()).then(() => {order.push('auth');});
        await s.acquire(other, 'ihg', 'search', end, signal()); assert.deepEqual(order, []);
        await s.release(first, 'hilton'); await b; assert.deepEqual(order, ['search']);
        await s.release(second, 'hilton'); await c; assert.deepEqual(order, ['search', 'auth']);
        assert.equal(store.value!.leases.length, 2);
        await s.release(auth, 'hilton'); await s.release(other, 'ihg'); assert.deepEqual(store.value!.leases, []);
    } finally {s.stop();}
});

test('G4 queued cancellation and bounded excess admission do not consume a lease', async () => {
    const s = await ConnectorScheduler.create(memoryStore(), 0), first = leaseOwner(), abort = new AbortController();
    try {
        await s.acquire(first, 'marriott', 'search', Date.now() + 3000, signal());
        const wait = assert.rejects(s.acquire(leaseOwner(), 'marriott', 'authentication', Date.now() + 3000, abort.signal), {code: 'cancelled'}); abort.abort(); await wait;
        await assert.rejects(s.acquire(leaseOwner(), 'marriott', 'search', Date.now() + 25, signal()), {code: 'admission-timeout'});
        const controllers = Array.from({length: 128}, () => new AbortController());
        const waits = controllers.map(c => assert.rejects(s.acquire(leaseOwner(), 'marriott', 'search', Date.now() + 3000, c.signal), {code: 'cancelled'}));
        await assert.rejects(s.acquire(leaseOwner(), 'marriott', 'search', Date.now() + 3000, signal()), {code: 'buffer-exhausted'});
        controllers.forEach(c => c.abort()); await Promise.all(waits); await s.release(first, 'marriott');
        await s.acquire(leaseOwner(), 'marriott', 'authentication', Date.now() + 3000, signal());
    } finally {s.stop();}
});

test('G4 429 cooldown and connector-wide rate limiting preserve independent site progress', async () => {
    const s = await ConnectorScheduler.create(memoryStore(), 15);
    try {
        s.report429('hilton', 250);
        await assert.rejects(s.beforeRequest('hilton', Date.now() + 100, signal()), {code: 'rate-limited'});
        const waiting = s.beforeRequest('hilton', Date.now() + 3000, signal());
        const start = Date.now(); await s.beforeRequest('ihg', Date.now() + 150, signal()); assert.ok(Date.now() - start < 200);
        const a = Date.now(); await Promise.all([s.beforeRequest('ihg', Date.now() + 3000, signal()), s.beforeRequest('marriott', Date.now() + 3000, signal())]);
        assert.ok(Date.now() - a >= 15);
        await waiting;
        s.report429('hilton', 100);
        await assert.rejects(s.acquire(leaseOwner(), 'hilton', 'authentication', Date.now() + 30, signal()), {code: 'admission-timeout'});
    } finally {s.stop();}
});

test('G4 worker restart fences previous leases until trusted lifecycle quiescence', async () => {
    const store = memoryStore(), old = await ConnectorScheduler.create(store, 0), prior = leaseOwner();
    await old.acquire(prior, 'hilton', 'search', Date.now() + 3000, signal()); old.stop();
    const s = await ConnectorScheduler.create(store, 0);
    try {
        assert.equal(await s.settleRecovered('hilton', async o => {assert.deepEqual(o, prior); return false;}), false);
        await assert.rejects(s.acquire(leaseOwner(), 'hilton', 'authentication', Date.now() + 25, signal()), {code: 'admission-timeout'});
        await s.acquire(leaseOwner(), 'ihg', 'search', Date.now() + 3000, signal());
        assert.equal(await s.settleRecovered('hilton', async () => true), true);
        await s.acquire(leaseOwner(), 'hilton', 'authentication', Date.now() + 3000, signal());
    } finally {s.stop();}
    await assert.rejects(ConnectorScheduler.create({async read() {return {version: 999};}, async write() {}}), {code: 'epoch-unknown'});
});

test('G4 journal failure prevents dispatch and release remains fenced while persistence waits', async () => {
    const gate = deferred<void>(), store = memoryStore(); let block = false;
    const s = await ConnectorScheduler.create({read: () => store.read(), async write(v) {if (block) await gate.promise; await store.write(v);}}, 0);
    const a = leaseOwner();
    try {
        await s.acquire(a, 'hilton', 'search', Date.now() + 3000, signal()); block = true;
        const release = s.release(a, 'hilton'); let granted = false;
        const next = s.acquire(leaseOwner(), 'hilton', 'authentication', Date.now() + 3000, signal()).then(() => {granted = true;});
        await delay(10); assert.equal(granted, false); gate.resolve(); await release; await next;
    } finally {s.stop();}
    const failed = await ConnectorScheduler.create({async read() {return undefined;}, async write() {throw Error('PRIVATE');}}, 0);
    await assert.rejects(failed.acquire(leaseOwner(), 'hilton', 'search', Date.now() + 3000, signal()), {code: 'epoch-unknown'}); failed.stop();
});

test('G3/G4 ownership survives socket loss; resume proof and cross-operation handles fail closed', async () => {
    const tab: Handle = {kind: 'tab', id: randomHex()};
    const executor: PrimitiveExecutor = {capabilities: [capability('tab.create'), capability('tab.state')], async settle() {return true;}, async execute(c, ctx) {
        if (c.method === 'tab.create') ctx.bindHandle({handle: tab, connected: true, quarantined: false});
        return {tab, document: null, route: 'marriott.home', ready: 'complete', owned: true};
    }};
    const sessions = new ConnectorSessions(await ConnectorScheduler.create(memoryStore(), 0), executor), p = peer();
    try {
        const a = await open(sessions, p), created = await sessions.dispatch(p, command(a.owner, 'tab.create', {route: 'marriott.home', href: 'https://www.marriott.com/', intentId: randomHex()})); assert.equal(created.ok, true);
        const bPeer = peer(), b = await open(sessions, bPeer, {provider: 'ihg'});
        assert.deepEqual((await sessions.dispatch(bPeer, command(b.owner, 'tab.state', {tab}))).ok, false);
        const newPeer = peer(p.clientId); sessions.detach(p);
        assert.equal((await sessions.dispatch(newPeer, command(a.owner, 'operation.state'))).ok, false);
        const wrong = await sessions.dispatch(newPeer, command(a.owner, 'operation.resume', {resumeProof: '0'.repeat(64)})); assert.equal(wrong.ok ? '' : wrong.error.code, 'ownership-mismatch');
        assert.equal((await sessions.dispatch(newPeer, command(a.owner, 'operation.resume', {resumeProof: a.resumeProof}))).ok, true);
        assert.equal((await sessions.dispatch(p, command(a.owner, 'operation.state'))).ok, false);
        assert.equal((await sessions.dispatch(newPeer, command(a.owner, 'tab.state', {tab}))).ok, true);
        const forged = await sessions.dispatch(newPeer, command(b.owner, 'operation.state')); assert.equal(forged.ok ? '' : forged.error.code, 'ownership-mismatch');
    } finally {sessions.stop();}
});

test('G4 uncertain actions are never redispatched and later primitives wait for the actual task', async () => {
    const tab: Handle = {kind: 'tab', id: randomHex()}, action = deferred<unknown>(); let calls = 0, readCalls = 0;
    const state = {tab, document: null, route: 'marriott.home', ready: 'complete', owned: true};
    const executor: PrimitiveExecutor = {capabilities: ['tab.create', 'tab.navigate', 'tab.state'].map(m => capability(m as 'tab.create')), async settle() {return true;}, async execute(c, ctx) {
        if (c.method === 'tab.create') {ctx.bindHandle({handle: tab, connected: true, quarantined: false}); return state;}
        if (c.method === 'tab.navigate') {calls++; return action.promise;}
        readCalls++; return state;
    }};
    const sessions = new ConnectorSessions(await ConnectorScheduler.create(memoryStore(), 0), executor), p = peer();
    try {
        const op = await open(sessions, p);
        await sessions.dispatch(p, command(op.owner, 'tab.create', {route: 'marriott.home', href: 'https://www.marriott.com/', intentId: randomHex()}));
        const c = command(op.owner, 'tab.navigate', {tab, route: 'marriott.home', href: 'https://www.marriott.com/', actionId: randomHex()}, {timeoutMs: 20});
        const reply = await sessions.dispatch(p, c); assert.equal(reply.ok ? '' : reply.error.code, 'effect-unknown');
        const read = sessions.dispatch(p, command(op.owner, 'tab.state', {tab}));
        await delay(15); assert.equal(readCalls, 0);
        action.resolve(state); await read; assert.equal(readCalls, 1);
        const replay = await sessions.dispatch(p, {...c, requestId: randomHex()}); assert.equal(replay.ok ? '' : replay.error.code, 'effect-unknown'); assert.equal(calls, 1);
        const same = await sessions.dispatch(p, c); assert.equal(same.ok ? '' : same.error.code, 'effect-unknown');
        const cancelled = await sessions.dispatch(p, command(op.owner, 'operation.cancel'));
        assert.deepEqual(cancelled.ok && cancelled.result, {cancelled: true, effects: 'unknown', cleanup: 'complete'});
    } finally {action.resolve(state); sessions.stop();}
});

test('G4 definite pre-action refusals after the dispatch boundary pass through without poisoning the operation', async () => {
    const tab: Handle = {kind: 'tab', id: randomHex()};
    const state = {tab, document: null, route: 'marriott.home', ready: 'complete', owned: true};
    let refusal: 'stale-handle' | 'node-replaced' | 'unauthorized-action' | 'guard-failed' | undefined, navigations = 0;
    const executor: PrimitiveExecutor = {capabilities: [capability('tab.create'), capability('tab.navigate')], async settle() {return true;}, async execute(c, ctx) {
        if (c.method === 'tab.create') {ctx.bindHandle({handle: tab, connected: true, quarantined: false}); return state;}
        navigations++; ctx.admitted?.(); ctx.dispatching?.();
        if (refusal) {const code = refusal; refusal = undefined; throw new ConnectorError(code);}
        return state;
    }};
    const sessions = new ConnectorSessions(await ConnectorScheduler.create(memoryStore(), 0), executor), p = peer();
    try {
        const op = await open(sessions, p);
        await sessions.dispatch(p, command(op.owner, 'tab.create', {route: 'marriott.home', href: 'https://www.marriott.com/', intentId: randomHex()}));
        for (const code of ['stale-handle', 'node-replaced', 'unauthorized-action', 'guard-failed'] as const) {
            refusal = code;
            const actionId = randomHex(), params = {tab, route: 'marriott.home' as const, href: 'https://www.marriott.com/', actionId};
            const denied = await sessions.dispatch(p, command(op.owner, 'tab.navigate', params));
            assert.equal(denied.ok ? '' : denied.error.code, code);
            const replay = await sessions.dispatch(p, command(op.owner, 'tab.navigate', params));
            assert.equal(replay.ok ? '' : replay.error.code, code, `${code} is replayed without redispatch`);
            assert.equal((await sessions.dispatch(p, command(op.owner, 'tab.navigate', {...params, actionId: randomHex()}))).ok, true, `${code} kept the operation usable`);
        }
        assert.equal(navigations, 8);
        const closed = await sessions.dispatch(p, command(op.owner, 'operation.close'));
        assert.deepEqual(closed.ok && closed.result, {closed: true, cleanup: 'complete'});
    } finally {sessions.stop();}
});

test('G4 cancellation retains exclusivity until active work and resource cleanup are quiescent', async () => {
    const task = deferred<unknown>(), settle = deferred<boolean>(), begun = deferred<void>();
    const executor: PrimitiveExecutor = {capabilities: [capability('tab.create')], async execute() {begun.resolve(); return task.promise;}, async settle() {return settle.promise;}};
    const sessions = new ConnectorSessions(await ConnectorScheduler.create(memoryStore(), 0), executor), p = peer(), other = peer();
    try {
        const op = await open(sessions, p);
        const running = sessions.dispatch(p, command(op.owner, 'tab.create', {route: 'marriott.home', href: 'https://www.marriott.com/', intentId: randomHex()})); await begun.promise;
        let granted = false; const queued = open(sessions, other, {purpose: 'authentication'}).then(v => {granted = true; return v;});
        const cancel = sessions.dispatch(p, command(op.owner, 'operation.cancel'));
        await running; await delay(10); assert.equal(granted, false);
        task.resolve({}); await delay(10); assert.equal(granted, false);
        settle.resolve(true); assert.equal((await cancel).ok, true); await queued; assert.equal(granted, true);
    } finally {task.resolve({}); settle.resolve(true); sessions.stop();}
});

test('G1 fixed errors, command validation, capability rejection and private buffer accounting', async () => {
    const executor: PrimitiveExecutor = {capabilities: [capability('tab.create')], async settle() {return true;}, async execute(_c, ctx) {ctx.retainPrivateBytes(bounds.operationBufferedBytes + 1); throw Error('SECRET');}};
    const sessions = new ConnectorSessions(await ConnectorScheduler.create(memoryStore(), 0), executor), p = peer();
    try {
        const op = await open(sessions, p);
        const r = await sessions.dispatch(p, command(op.owner, 'tab.create', {route: 'marriott.home', href: 'https://www.marriott.com/', intentId: randomHex()}));
        assert.deepEqual(!r.ok && r.error, {code: 'buffer-exhausted'}); assert.ok(!JSON.stringify(r).includes('SECRET'));
        const unsupported = await sessions.dispatch(p, command(op.owner, 'tab.state', {tab: {kind: 'tab', id: randomHex()}})); assert.equal(unsupported.ok ? '' : unsupported.error.code, 'update-required');
        const invalid = await sessions.dispatch(p, command(op.owner, 'operation.state', {password: 'SECRET'})); assert.deepEqual(!invalid.ok && invalid.error, {code: 'invalid-input'});
        const credential = {...p, id: randomHex(), lane: 'credential' as const};
        const denied = await sessions.dispatch(credential, command(op.owner, 'operation.resume', {resumeProof: op.resumeProof})); assert.equal(denied.ok ? '' : denied.error.code, 'unauthorized-action');
        assert.throws(() => sessions.authorizeCredentialPeer(credential, op.owner), {code: 'ownership-mismatch'});
    } finally {sessions.stop();}
});

test('G4 a fresh worker epoch refuses old operations and single-use actions without dispatch', async () => {
    const store = memoryStore(), old = new ConnectorSessions(await ConnectorScheduler.create(store, 0), emptyExecutor), p = peer(), op = await open(old, p); old.stop();
    const fresh = new ConnectorSessions(await ConnectorScheduler.create(store, 0), emptyExecutor);
    try {
        for (const c of [command(op.owner, 'operation.resume', {resumeProof: op.resumeProof}), command(op.owner, 'operation.open', {provider: 'marriott', purpose: 'search'})]) {
            const reply = await fresh.dispatch(p, c); assert.equal(reply.ok ? '' : reply.error.code, 'effect-unknown');
        }
        assert.notEqual(fresh.epoch, op.owner.epoch);
    } finally {fresh.stop();}
});

test('G4 cooldown survives restart and expired dispatch never reaches execution after a delayed timer', async () => {
    const store = memoryStore(), old = await ConnectorScheduler.create(store, 0); await old.report429('hilton', 1000); old.stop();
    const fresh = await ConnectorScheduler.create(store, 30);
    try {
        await assert.rejects(fresh.beforeRequest('hilton', Date.now() + 100, signal()), {code: 'rate-limited'});
        await fresh.beforeRequest('ihg', Date.now() + 3000, signal());
        const waiting = assert.rejects(fresh.beforeRequest('ihg', Date.now() + 45, signal()), {code: 'timeout'});
        const end = Date.now() + 65; while (Date.now() < end) { /* Simulated suspended event loop. */ }
        await waiting;
    } finally {fresh.stop();}
});

test('G1/G4 malformed action completion preserves unknown cancellation evidence', async () => {
    const tab: Handle = {kind: 'tab', id: randomHex()};
    const executor: PrimitiveExecutor = {capabilities: [capability('tab.create'), capability('tab.navigate')], async settle() {return true;}, async execute(c, ctx) {
        if (c.method === 'tab.create') {ctx.bindHandle({handle: tab, connected: true, quarantined: false}); return {tab, document: null, route: 'marriott.home', ready: 'complete', owned: true};}
        return {secret: 'PRIVATE'};
    }};
    const sessions = new ConnectorSessions(await ConnectorScheduler.create(memoryStore(), 0), executor), p = peer();
    try {
        const op = await open(sessions, p);
        await sessions.dispatch(p, command(op.owner, 'tab.create', {route: 'marriott.home', href: 'https://www.marriott.com/', intentId: randomHex()}));
        const reply = await sessions.dispatch(p, command(op.owner, 'tab.navigate', {tab, route: 'marriott.home', href: 'https://www.marriott.com/', actionId: randomHex()}));
        assert.equal(reply.ok ? '' : reply.error.code, 'effect-unknown'); assert.ok(!JSON.stringify(reply).includes('PRIVATE'));
        const result = await sessions.dispatch(p, command(op.owner, 'operation.cancel')); assert.equal(result.ok && (result.result as Results<'operation.cancel'>).effects, 'unknown');
    } finally {sessions.stop();}
});

test('G1 serialized outbound backlog and retained request payloads share the operation buffer limit', async () => {
    const sessions = new ConnectorSessions(await ConnectorScheduler.create(memoryStore(), 0), emptyExecutor), p = peer();
    try {
        const op = await open(sessions, p), reply = await sessions.dispatch(p, command(op.owner, 'operation.state'));
        const bounded = sessions.outbound(reply, bounds.operationBufferedBytes);
        assert.equal(bounded.ok ? '' : bounded.error.code, 'buffer-exhausted'); assert.equal('result' in bounded, false);
        assert.equal(sessions.outbound(reply, 0).ok, true);
    } finally {sessions.stop();}
});

test('G4 expired operation IDs cannot be reopened after result eviction in the same epoch', async () => {
    const sessions = new ConnectorSessions(await ConnectorScheduler.create(memoryStore(), 0), emptyExecutor), p = peer();
    try {
        const op = await open(sessions, p, {durationMs: 35}); await sessions.dispatch(p, command(op.owner, 'operation.close')); await delay(45);
        await open(sessions, p, {provider: 'hilton'});
        const replay = await sessions.dispatch(p, command(op.owner, 'operation.open', {provider: 'marriott', purpose: 'search'}));
        assert.equal(replay.ok ? '' : replay.error.code, 'effect-unknown');
    } finally {sessions.stop();}
});

test('G1 large rejected inputs are refunded at settlement: only bounded records remain, never their payloads', async () => {
    let executed = 0;
    const sessions = new ConnectorSessions(await ConnectorScheduler.create(memoryStore(), 0), {...emptyExecutor, capabilities: [capability('document.extract')], async execute() {executed++; return {};}}), p = peer();
    try {
        const op = await open(sessions, p), params = {document: {kind: 'document', id: randomHex()}, authority: 'marriott.catalog', selectors: Array(16).fill('.' + 'x'.repeat(1000)), fields: ['text']};
        // 512 commands of about 16 KiB, charged three times while each runs: 24 MiB if none were refunded.
        for (let i = 0; i < 512; i++) {
            const reply = await sessions.dispatch(p, command(op.owner, 'document.extract', params));
            assert.equal(reply.ok ? '' : reply.error.code, 'ownership-mismatch');
        }
        assert.equal(executed, 0);
        const operation = [...(sessions as any).operations.values()][0];
        assert.ok(operation.publicBytes < 1024 * 1024, String(operation.publicBytes));
    } finally {sessions.stop();}
});

test('G4 suspended rate-limit timers recheck actual dispatch time instead of releasing a burst', async t => {
    // Logical clock: Date and setTimeout are mocked. The event loop "suspends" by jumping the clock 90ms without running any
    // timer; releases are then driven one logical millisecond at a time, so the 25ms spacing is measured on exact grant times.
    const scheduler = await ConnectorScheduler.create(memoryStore(), 25), releases: number[] = [];
    t.mock.timers.enable({apis: ['Date', 'setTimeout'], now: 1_000_000});
    try {
        const requests = (['hilton', 'ihg', 'marriott'] as const).map(site => scheduler.beforeRequest(site, Date.now() + 3000, signal()).then(() => {releases.push(Date.now());}));
        await new Promise(resolve => setImmediate(resolve));
        t.mock.timers.setTime(Date.now() + 90); /* Simulated suspended event loop. */
        for (let step = 0; releases.length < 3 && step < 1000; step++) {t.mock.timers.tick(1); await new Promise(resolve => setImmediate(resolve));}
        await Promise.all(requests); assert.equal(releases.length, 3);
        assert.ok(releases[1]! - releases[0]! >= 25); assert.ok(releases[2]! - releases[1]! >= 25);
    } finally {scheduler.stop();}
});

// B5-3 (S-15): a same-site admission that arrives while an earlier unconfirmed cleanup attempt is
// still in flight joins it, and when that attempt also ends unconfirmed it runs one fresh settlement
// within the same bound. Barrier-controlled: settle #1 fails, settle #2 is held, no sleep decides order.
async function inflightCleanup() {
    let calls = 0, faulty = true;
    const second = deferred<boolean>(), secondStarted = deferred<void>();
    const executor: PrimitiveExecutor = {capabilities: [], async execute() { throw Error('unused'); },
        async settle() { calls++; if (calls === 1) return false; if (calls === 2) { secondStarted.resolve(); return second.promise; } return !faulty; }};
    const store = memoryStore(), sessions = new ConnectorSessions(await ConnectorScheduler.create(store, 0), executor);
    const openOp = (p: ReturnType<typeof peer>, admissionMs: number) => {
        const o = owner(sessions, p);
        return {o, reply: sessions.dispatch(p, command(o, 'operation.open', {provider: 'ihg', purpose: 'search', admissionMs}))};
    };
    const leases = () => store.value!.leases.map(lease => lease.owner.operationId);
    const p1 = peer(), first = openOp(p1, 1000);
    assert.equal((await first.reply).ok, true);
    const closed = await sessions.dispatch(p1, command(first.o, 'operation.close'));
    assert.equal(closed.ok && (closed.result as {cleanup: string}).cleanup, 'unconfirmed');
    assert.deepEqual(leases(), [first.o.operationId], 'the lease stays held while cleanup is unconfirmed');
    // Attempt #2 starts under the fault (a second admission retries it) and stays in flight.
    const r2 = openOp(peer(), 200);
    await secondStarted.promise;
    const failed = await r2.reply;
    assert.equal(failed.ok ? '' : failed.error.code, 'admission-timeout');
    assert.deepEqual(leases(), [first.o.operationId]);
    faulty = false;
    return {sessions, store, first, second, openOp, leases, settles: () => calls,
        stop: () => { second.resolve(false); sessions.stop(); }};
}

test('B5-3 S-15 straddle: a queued admission joins the in-flight unconfirmed cleanup and re-runs settlement once', async () => {
    const s = await inflightCleanup();
    try {
        const third = s.openOp(peer(), 1000);
        s.second.resolve(false);                       // #2 ends unconfirmed after #3 is queued
        const reply = await third.reply;
        assert.equal(reply.ok, true, reply.ok ? '' : reply.error.code);
        assert.equal(s.settles(), 3, 'one fresh settlement after the joined attempt');
        assert.deepEqual(s.leases(), [third.o.operationId], 'only the new operation owns the lease');
    } finally { s.stop(); }
});

test('B5-3 S-15 control: attempt #2 ends before the next admission, which retries and is admitted', async () => {
    const s = await inflightCleanup();
    try {
        s.second.resolve(false);
        await new Promise(resolve => setImmediate(resolve));
        const third = s.openOp(peer(), 1000), reply = await third.reply;
        assert.equal(reply.ok, true, reply.ok ? '' : reply.error.code);
        assert.equal(s.settles(), 3);
        assert.deepEqual(s.leases(), [third.o.operationId]);
    } finally { s.stop(); }
});

test('B5-3 S-15 an overlapping wake during the in-flight attempt adds no second settlement', async () => {
    const s = await inflightCleanup();
    try {
        const wake = s.sessions.retryCleanup();
        const third = s.openOp(peer(), 1000);
        const wakeAgain = s.sessions.retryCleanup();
        s.second.resolve(false);
        const reply = await third.reply; await wake; await wakeAgain;
        assert.equal(reply.ok, true, reply.ok ? '' : reply.error.code);
        assert.equal(s.settles(), 3, 'the joined callers share one fresh settlement');
        assert.deepEqual(s.leases(), [third.o.operationId]);
    } finally { s.stop(); }
});

test('B5-3 S-15 a cancelled queued waiter releases nothing; the earlier lease stays held until settlement confirms', async () => {
    const s = await inflightCleanup();
    try {
        const p3 = peer(), third = s.openOp(p3, 1000);
        const cancelled = await s.sessions.dispatch(p3, command(third.o, 'operation.cancel'));
        assert.equal(cancelled.ok, true);
        const reply = await third.reply;
        assert.equal(reply.ok ? '' : reply.error.code, 'cancelled');
        assert.deepEqual(s.leases(), [s.first.o.operationId], 'the cancelled waiter neither released nor took the lease');
        s.second.resolve(false);
        const fourth = s.openOp(peer(), 1000), admitted = await fourth.reply;
        assert.equal(admitted.ok, true, admitted.ok ? '' : admitted.error.code);
        assert.deepEqual(s.leases(), [fourth.o.operationId]);
    } finally { s.stop(); }
});

test('B5-3 review: retryCleanup stops waiting at its own bound when it joins a maximum-duration close; the cleanup and lease stay', async t => {
    t.mock.timers.enable({apis: ['Date', 'setTimeout'], now: Date.now()});
    const started = deferred<void>(), settlement = deferred<boolean>();
    let settleCalls = 0;
    const store = memoryStore();
    const sessions = new ConnectorSessions(await ConnectorScheduler.create(store, 0), {
        capabilities: [], async execute() { throw Error('unused'); },
        async settle() { settleCalls++; started.resolve(); return settlement.promise; }});
    const p = peer(), reference = await open(sessions, p, {provider: 'ihg'});
    // A valid close may wait up to 30 s for settlement; the retry's own bound is 10 s.
    const closing = sessions.dispatch(p, command(reference.owner, 'operation.close', {}, {timeoutMs: bounds.cleanupMaxMs}));
    await started.promise;
    let returned = false;
    const retry = sessions.retryCleanup('ihg').then(() => { returned = true; });
    try {
        t.mock.timers.tick(bounds.cleanupDefaultMs + 1);
        await new Promise(resolve => setImmediate(resolve));
        assert.equal(returned, true, 'the retry returned at its own bound');
        assert.equal(settleCalls, 1, 'the joined settlement keeps running; none was added');
        assert.deepEqual(store.value!.leases.map(lease => lease.owner.operationId), [reference.owner.operationId], 'the lease stays held');
        settlement.resolve(true);
        const closed = await closing;
        assert.equal(closed.ok && (closed.result as {cleanup: string}).cleanup, 'complete');
        assert.deepEqual(store.value!.leases, []);
    } finally { settlement.resolve(true); await closing; await retry; sessions.stop(); }
});
