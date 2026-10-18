import type {TestContext} from 'node:test';
import {pageSeams, type PageClock} from '../../src/connector/page-budget.js';

/** Test seam: page steps of `ms` instead of the production 20 s, restored after the test. */
export function shortPages(t: TestContext, ms: number): void {
    const previous = pageSeams.stepMs;
    pageSeams.stepMs = ms;
    t.after(() => { pageSeams.stepMs = previous; });
}
/** Test seam: a controlled wall/monotonic clock for page steps, restored after the test. */
export function pageClock(t: TestContext, start = 1_000_000): PageClock & {advance(ms: number): void; rollback(ms: number): void} {
    const previous = pageSeams.clock;
    let wall = start, mono = 0;
    const clock = {wall: () => wall, mono: () => mono, advance(ms: number) { wall += ms; mono += ms; }, rollback(ms: number) { wall -= ms; }};
    pageSeams.clock = clock;
    t.after(() => { pageSeams.clock = previous; });
    return clock;
}
