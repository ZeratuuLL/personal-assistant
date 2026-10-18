// Contract 4b: the shared page guard's invariants. One fixed 20 s end per page step (HOTEL_PAGE_TIMEOUT),
// and a rejected evidence read vetoes the saved layer. Synthetic operations only (Rule 11).
import assert from 'node:assert/strict';
import test from 'node:test';
import {ConnectorError} from '../../browser-extension/src/hotel/connector/transport/wire.js';
import type {Method, Params, Results} from '../../browser-extension/src/hotel/connector/contract.js';
import {PageGuard, pageStepMs, type PageCallTarget} from '../src/connector/page-budget.js';
import {HotelError} from '../src/errors.js';
import {pageClock} from './fixtures/page-guard.js';

const timedOut = (error: unknown) => error instanceof HotelError && error.code === 'HOTEL_PAGE_TIMEOUT';
/** An operation whose calls settle when the test says so. */
function held() {
    const pending: {method: string; resolve: (value: unknown) => void; reject: (error: unknown) => void}[] = [];
    const op: PageCallTarget = {
        call: (<M extends Method>(method: M, _params: Params<M>) => new Promise<Results<M>>((resolve, reject) => pending.push({method, resolve: resolve as (value: unknown) => void, reject}))) as PageCallTarget['call'],
    };
    return {op, pending};
}
const guard = (operationEnd = Number.MAX_SAFE_INTEGER) => new PageGuard({kind: 'initial-proof', provider: 'hilton', operationEnd});

test('a page step ends at 20 s with HOTEL_PAGE_TIMEOUT', async t => {
    assert.equal(pageStepMs, 20000);
    const clock = pageClock(t), page = guard();
    clock.advance(19999);
    page.live();
    clock.advance(1);
    assert.throws(() => page.live(), timedOut);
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
