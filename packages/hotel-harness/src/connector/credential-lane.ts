import {ConnectorError} from './client.js';

/** The in-process credential lanes. Arrival order is kept within a lane. A waiter holds no file
 * lock; its wait ends at the caller's deadline or signal.
 *
 * - Without a source (the legacy sealed route): one shared lane. Every legacy hotel delivery holds
 *   the shared `hotels/<profile>` native lock for its worker's lifetime, so two in this process
 *   would meet as a cross-source PROFILE_BUSY.
 * - With a source (the prepared route on the browser-primitives build): one lane per source. The
 *   accessor takes no shared lock through that worker's run, so different sources never wait for
 *   each other; the same source still serializes. */
let tail: Promise<void> = Promise.resolve();
const tails = new Map<string, Promise<void>>();

export async function acquireCredentialLane(deadline: number, signal?: AbortSignal, source?: string): Promise<() => void> {
    if (signal?.aborted) throw new ConnectorError('cancelled');
    if (Date.now() >= deadline) throw new ConnectorError('timeout');
    const previous = source === undefined ? tail : tails.get(source) ?? Promise.resolve();
    let release!: () => void;
    const mine = new Promise<void>(resolve => {release = resolve;});
    const next = previous.then(() => mine);
    if (source === undefined) tail = next;
    else {
        tails.set(source, next);
        // Forget an idle lane once its last holder is done.
        void next.then(() => { if (tails.get(source) === next) tails.delete(source); });
    }
    try {
        await new Promise<void>((resolve, reject) => {
            const finish = (error?: unknown) => {clearTimeout(timer); signal?.removeEventListener('abort', aborted); if (error) reject(error); else resolve();};
            const aborted = () => finish(new ConnectorError('cancelled'));
            const timer = setTimeout(() => finish(new ConnectorError('timeout')), Math.max(0, deadline - Date.now()));
            signal?.addEventListener('abort', aborted, {once: true});
            void previous.then(() => finish());
        });
    } catch (error) {release(); throw error;}
    return release;
}

/** Trace only: the sources of this process now inside a saved sign-in's submit or settle, with their
 * count. It orders and delays nothing. A source signing in from another process is not seen here. */
const signing = new Map<string, number>();
export async function signingIn<T>(source: string, work: () => Promise<T>): Promise<T> {
    signing.set(source, (signing.get(source) ?? 0) + 1);
    try { return await work(); }
    finally { const left = signing.get(source)! - 1; if (left) signing.set(source, left); else signing.delete(source); }
}
export const othersSigningIn = (source: string): number => [...signing.keys()].filter(other => other !== source).length;

/** The shared `hotels/<profile>` lock is common to every hotel source and to separate CLI
 * processes: a legacy native delivery (any source, any process) holds it for its worker's lifetime,
 * and the in-process lane above cannot see another process. Meeting it is ordinary cross-source
 * contention, so a native `profile-busy` waits for it, polling, for at most `waitMs` within the
 * caller's own deadline; only a lock still held then is PROFILE_BUSY. A prepared delivery holds
 * that lock only while the accessor validates the connection, before any Keychain read. */
export const sharedLock = {waitMs: 60_000, pollMs: 250};
export function sharedLockEnd(deadline: number): number { return Math.min(deadline, Date.now() + sharedLock.waitMs); }
/** One cancellable poll interval; false when the wait is over (signal or end reached). */
export async function sharedLockPause(end: number, signal?: AbortSignal): Promise<boolean> {
    if (signal?.aborted || Date.now() + sharedLock.pollMs >= end) return false;
    await new Promise<void>(resolve => {
        const done = () => {clearTimeout(timer); signal?.removeEventListener('abort', done); resolve();};
        const timer = setTimeout(done, sharedLock.pollMs);
        signal?.addEventListener('abort', done, {once: true});
    });
    return !signal?.aborted;
}
