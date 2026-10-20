import type {TestContext} from 'node:test';
import {pageSeams, type PageClock} from '../../src/connector/page-budget.js';

/** The production seams a test changed, restored once after that test, however often it changed them. */
const originals = new WeakMap<TestContext, {clock: PageClock; stepMs: number}>();
function remember(t: TestContext): void {
    if (originals.has(t)) return;
    originals.set(t, {clock: pageSeams.clock, stepMs: pageSeams.stepMs});
    t.after(() => { const saved = originals.get(t)!; pageSeams.clock = saved.clock; pageSeams.stepMs = saved.stepMs; });
}
/** Test seam: page steps of `ms` instead of the production 20 s, restored after the test. */
export function shortPages(t: TestContext, ms: number): void {
    remember(t);
    pageSeams.stepMs = ms;
}
/** Test seam: a controlled wall/monotonic clock for page steps, restored after the test. */
export function pageClock(t: TestContext, start = 1_000_000): PageClock & {advance(ms: number): void; rollback(ms: number): void} {
    remember(t);
    let wall = start, mono = 0;
    const clock = {wall: () => wall, mono: () => mono, advance(ms: number) { wall += ms; mono += ms; }, rollback(ms: number) { wall -= ms; }};
    pageSeams.clock = clock;
    return clock;
}
