// Contract 4b: the shared page guard. One origin, one fixed end (origin + 20 s, the original operation
// end or a genuine enclosing end, whichever is first), checked on a wall and a monotonic clock before
// dispatch, after awaited work and at explicit completion. Late results, late validation and delayed
// timers never become evidence. Synthetic operations only (Rule 11): no browser, provider or state.
import assert from 'node:assert/strict';
import test from 'node:test';
import {ConnectorError} from '../../browser-extension/src/hotel/connector/transport/wire.js';
import type {Method, Params, Results} from '../../browser-extension/src/hotel/connector/contract.js';
import {currentPage, inPage, PageGuard, pageRecords, pageStepLines, pageStepMs, pageTargetMs, pageTimeoutStep, validPageStep, withPage, type PageCallTarget} from '../src/connector/page-budget.js';
import {validatedAccountStep} from '../src/comparison.js';
import {HotelError} from '../src/errors.js';
import {pageClock} from './fixtures/page-guard.js';

const timedOut = (error: unknown) => error instanceof HotelError && error.code === 'HOTEL_PAGE_TIMEOUT';
const never = new AbortController().signal;
const result = {kind: 'private-result', id: 'a'.repeat(32)} as const;
/** An operation whose calls resolve when the test says so; private releases are recorded. */
function held() {
    const pending: {method: string; resolve: (value: unknown) => void; reject: (error: unknown) => void}[] = [], released: string[] = [];
    let releaseFails = false;
    const op: PageCallTarget = {
        call: (<M extends Method>(method: M, params: Params<M>) => {
            if (method === 'private.release') { released.push((params as {result: {id: string}}).result.id); return releaseFails ? Promise.reject(new ConnectorError('cleanup-unconfirmed')) : Promise.resolve({released: true} as never); }
            return new Promise<Results<M>>((resolve, reject) => pending.push({method, resolve: resolve as (value: unknown) => void, reject}));
        }) as PageCallTarget['call'],
    };
    return {op, pending, released, failReleases() { releaseFails = true; }};
}
const guard = (operationEnd = Number.MAX_SAFE_INTEGER) => new PageGuard({kind: 'initial-proof', provider: 'hilton', operationEnd});

test('the selected constants and the closed step grammar', () => {
    assert.deepEqual([pageTargetMs, pageStepMs], [10000, 20000]);
    assert.equal(pageTimeoutStep('credential-preparation', 'evidence'), 'page-credential-preparation-evidence-timeout');
    assert.equal(validPageStep('page-initial-proof-load-timeout'), true);
    for (const hostile of ['page-initial-proof-load-timeout\n', 'page-member-876543219876-load-timeout', 'page-initial-proof-https://www.hilton.com/-timeout', 'page-' + 'x'.repeat(500)]) {
        assert.equal(validPageStep(hostile), false, hostile);
        assert.deepEqual(pageStepLines(hostile), []);
        assert.equal(validatedAccountStep(hostile), undefined, 'a hostile page step never leaves the process');
    }
    assert.deepEqual(pageStepLines('page-post-submit-usable-timeout'), ['Page: post-submit', 'Page phase: usable']);
    assert.equal(validatedAccountStep('page-post-submit-usable-timeout'), 'page-post-submit-usable-timeout');
});

test('A4: completion at 19,999 ms succeeds; at 20,000 and 20,001 ms it fails with the page timeout', async t => {
    const clock = pageClock(t);
    for (const [at, ok] of [[19999, true], [20000, false], [20001, false]] as const) {
        const page = guard();
        clock.advance(at);
        if (ok) { page.complete(); assert.equal(page.state, 'completed'); }
        else { assert.throws(() => page.complete(), timedOut); assert.equal(page.state, 'stopped'); }
        clock.advance(-at);
    }
});

test('A4: a result that arrives at or after the end is rejected even when the timer callback is delayed; its capture is released', async t => {
    const clock = pageClock(t), h = held(), page = guard();
    const call = page.call(h.op, 'sdk.read', {} as never);
    // The clock passes the end before the (real) timer could fire: the result is still late.
    clock.advance(20000);
    h.pending[0]!.resolve({result, facts: []});
    await assert.rejects(call, timedOut);
    assert.deepEqual(h.released, [result.id], 'the delivered late capture got its release attempt');
    assert.throws(() => page.complete(), timedOut, 'a stopped page cannot complete');
});

test('A4: validation that finishes late cannot complete; a usable page at 12 s that completes at 19 s is accepted with a target miss', async t => {
    const clock = pageClock(t);
    const late = guard();
    await withPage(late, async page => { clock.advance(20001); assert.throws(() => page.complete(), timedOut); }).catch(() => undefined);
    const slow = guard();
    await withPage(slow, async page => { clock.advance(12000); page.usable(); clock.advance(7000); page.complete(); });
    const record = pageRecords().at(-1)!;
    assert.deepEqual([record.outcome, record.targetMiss, record.usableMs, record.elapsedMs], ['completed', true, 12000, 19000]);
    const fast = guard();
    await withPage(fast, async page => { clock.advance(4000); page.usable(); clock.advance(1000); page.complete(); });
    assert.equal(pageRecords().at(-1)!.targetMiss, false);
});

test('A4: loading and interactive-without-content both stop at the one 20 s end, with their own phase', async t => {
    const clock = pageClock(t);
    const loading = guard();
    clock.advance(20000);
    assert.throws(() => loading.live(), (error: unknown) => timedOut(error) && (error as HotelError).step === 'page-initial-proof-load-timeout');
    const interactive = guard(), h = held();
    const call = interactive.call(h.op, 'tab.wait', {} as never);
    h.pending[0]!.resolve({ready: 'interactive', document: {kind: 'document', id: 'b'.repeat(32)}, tab: {kind: 'tab', id: 'c'.repeat(32)}, route: null, owned: true});
    await call;
    clock.advance(20000);
    assert.throws(() => interactive.live(), (error: unknown) => timedOut(error) && (error as HotelError).step === 'page-initial-proof-usable-timeout');
    const usable = guard();
    usable.usable(); clock.advance(20000);
    assert.throws(() => usable.live(), (error: unknown) => (error as HotelError).step === 'page-initial-proof-evidence-timeout');
});

test('A4: a shorter original operation end governs with its existing code and wins an exact tie', async t => {
    const clock = pageClock(t), start = clock.wall();
    for (const end of [start + 5000, start + 20000]) {
        const page = guard(end);
        clock.advance(end - start);
        assert.throws(() => page.live(), (error: unknown) => error instanceof ConnectorError && error.code === 'timeout');
        clock.advance(start - end);
    }
    const enclosing = new PageGuard({kind: 'search', provider: 'ihg', operationEnd: start + 60000, enclosing: {end: start + 3000, error: () => new HotelError('HOTEL_SEARCH_TIMEOUT')}});
    clock.advance(3000);
    assert.throws(() => enclosing.live(), (error: unknown) => error instanceof HotelError && error.code === 'HOTEL_SEARCH_TIMEOUT');
});

test('A4: a wall-clock rollback cannot extend the end; a forward jump stops it earlier', async t => {
    const clock = pageClock(t), page = guard();
    clock.advance(15000); clock.rollback(60000);
    assert.equal(page.left(), 5000, 'the monotonic clock keeps the original end');
    clock.advance(5000);
    assert.throws(() => page.live(), timedOut);
    const jumped = guard();
    clock.rollback(-30000); // wall jumps forward 30 s
    assert.throws(() => jumped.live(), timedOut);
});

test('A4: nested helpers, replacement and fallback reuse the outer page; they cannot reset its end', async t => {
    const clock = pageClock(t), outer = guard();
    await withPage(outer, async () => {
        clock.advance(15000);
        await inPage({kind: 'human-preparation', provider: 'hilton', operationEnd: Number.MAX_SAFE_INTEGER}, async nested => {
            assert.equal(nested, outer, 'the nested helper shares the outer guard');
            assert.equal(currentPage(), outer);
            clock.advance(5000);
            assert.throws(() => nested.live(), (error: unknown) => (error as HotelError).step === 'page-initial-proof-load-timeout');
        });
    }).catch(error => assert.ok(timedOut(error)));
});

test('A4: a full stability gap that cannot fit stops now; it is never shortened', async t => {
    const clock = pageClock(t), page = guard(), slept: number[] = [];
    clock.advance(17000);
    await assert.rejects(page.hold(3000, async ms => { slept.push(ms); }, never), timedOut);
    assert.equal(slept.length, 0, "never a shortened delay");
    const pausing = guard();
    clock.advance(19000);
    await pausing.pause(1500, async ms => { slept.push(ms); clock.advance(ms); }, never);
    assert.deepEqual(slept, [1000], 'a sparse poll pause is clamped to the end');
});

test('A5: one member stops while another is held: the stop is observed at once, the held call retires inertly within the end', async t => {
    const h = held(), page = guard();
    const first = page.call(h.op, 'sdk.read', {} as never), second = page.call(h.op, 'document.probe', {} as never);
    const stop = new HotelError('VERIFICATION_REQUIRED');
    page.stop(stop);
    await assert.rejects(first, error => error === stop);
    await assert.rejects(second, error => error === stop, 'the held member retires with the first cause');
    // Late fulfilment and late rejection are subscribed and inert.
    h.pending[0]!.resolve({result, facts: []});
    h.pending[1]!.reject(new ConnectorError('internal-error'));
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(h.released, [result.id], 'the late capture is released, never published');
    assert.equal(page.cause, stop);
});

test('A5: an explicit completion before the end survives a successful cleanup tail; a failed cleanup blocks publication', async t => {
    const clock = pageClock(t);
    const value = await withPage(guard(), async page => { page.complete(); clock.advance(30000); return 'published'; });
    assert.equal(value, 'published');
    const failed = new ConnectorError('cleanup-unconfirmed');
    await assert.rejects(withPage(guard(), async page => { page.complete(); page.cleanupFailed(failed); return 'never'; }), error => error === failed);
    await assert.rejects(withPage(guard(), async () => { clock.advance(30000); return 'uncompleted'; }), timedOut, 'an uncompleted candidate does not survive');
    await assert.rejects(withPage(guard(), async () => 'returned without completing'), (error: unknown) => error instanceof HotelError && error.code === 'UNEXPECTED_RESPONSE');
});

test('A5: completion requires no unresolved required call', async () => {
    const h = held(), page = guard();
    const call = page.call(h.op, 'sdk.read', {} as never);
    assert.throws(() => page.complete(), (error: unknown) => error instanceof HotelError && error.code === 'UNEXPECTED_RESPONSE');
    h.pending[0]!.resolve({result, facts: []});
    await assert.rejects(call);
    assert.deepEqual(h.released, [result.id]);
});

test('veto: a rejected evidence read restricts before any caller can catch it; readiness waits and context changes do not', async () => {
    for (const [method, code, restricted] of [['sdk.read', 'internal-error', true], ['fetch.read', 'timeout', true], ['document.probe', 'network-error', true], ['sdk.read', 'document-changed', false], ['tab.wait', 'timeout', false], ['tab.state', 'internal-error', false]] as const) {
        let vetoed = 0;
        const h = held(), page = new PageGuard({kind: 'initial-proof', provider: 'ihg', operationEnd: Number.MAX_SAFE_INTEGER, onRestrict: () => { vetoed++; }});
        const call = page.call(h.op, method, {} as never).catch(() => 'caught');
        h.pending[0]!.reject(new ConnectorError(code));
        assert.equal(await call, 'caught');
        assert.equal(vetoed > 0, restricted, `${method} ${code}`);
    }
});

test('the call seam sends the fixed end, clamps a caller timeout, and leaves cleanup to its own bounds', async t => {
    const clock = pageClock(t), seen: {method: string; options: unknown}[] = [];
    const op: PageCallTarget = {call: (async (method: string, _params: unknown, options: unknown) => { seen.push({method, options}); return {released: true}; }) as never};
    const page = guard();
    clock.advance(18500);
    await page.call(op, 'tab.state', {} as never, {timeoutMs: 5000});
    clock.advance(1500);
    await assert.rejects(page.call(op, 'tab.state', {} as never), timedOut);
    await page.call(op, 'private.release', {result} as never);
    assert.deepEqual(seen.map(entry => entry.method), ['tab.state', 'private.release'], 'nothing is dispatched after the end except cleanup');
    const sent = seen[0]!.options as {timeoutMs?: number; end?: number; retired?: () => boolean};
    assert.deepEqual([sent.timeoutMs, sent.end], [1500, page.end]);
    // The guard's own retirement travels with the request for the dispatch point: it reads the monotonic
    // end, so the wall clock cannot be rolled back past it.
    assert.equal(typeof sent.retired, 'function');
    assert.equal(sent.retired!(), true, 'retired at the end');
    clock.rollback(60000);
    assert.equal(sent.retired!(), true, 'a wall rollback cannot un-retire it');
});

test('records are closed, bounded and value-free', async t => {
    const clock = pageClock(t);
    for (let i = 0; i < 70; i++) await withPage(guard(), async page => { clock.advance(1); page.complete(); });
    const records = pageRecords();
    assert.equal(records.length, 64);
    for (const record of records) {
        assert.deepEqual(Object.keys(record).sort(), ['elapsedMs', 'kind', 'outcome', 'provider', 'replacements', 'tailMs', 'targetMiss']);
        assert.ok(Number.isSafeInteger(record.elapsedMs));
    }
    assert.doesNotMatch(JSON.stringify(records), /https?:|@|[0-9a-f]{32}/, 'no URL, identifier or value');
});
