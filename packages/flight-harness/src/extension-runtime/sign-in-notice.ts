/** The one sign-in notice deadline of a tool call (r35: the person hears within about 30 s of the
 * start). The call sets it once at its start (cli.ts); every account flow in the call reads the
 * same absolute time, so Delta's check gate, its recovery gate and the wait after a saved
 * submission share one budget instead of each having its own. A flow outside a call (tests, direct
 * callers) counts the budget from its own start. */
import {AsyncLocalStorage} from 'node:async_hooks';

export const signInNotice = {
    /** From the call's start to the latest notice; the rest of the 30 s is margin for the relay. */
    budgetMs: 27_000,
    /** How long an unrecognized page in a sign-in context may stay before the tab goes to the person. */
    unknownPageMs: 8_000,
    /** A saved attempt is not started with less than this left: the handoff would come too late. */
    reserveMs: 5_000,
} as const;

const deadlines = new AsyncLocalStorage<number>();
/** Runs one call with its notice deadline counted from now. */
export function withSignInNotice<T>(work: () => T, started = Date.now()): T {
    return deadlines.run(started + signInNotice.budgetMs, work);
}
/** The call's notice deadline (Date.now() time), or `fallbackStart` plus the budget outside a call. */
export function signInNoticeDeadline(fallbackStart: number): number {
    return deadlines.getStore() ?? fallbackStart + signInNotice.budgetMs;
}
