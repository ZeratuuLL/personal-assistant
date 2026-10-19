import {ConnectorError} from './client.js';

/** The in-process credential lane. One native credential delivery runs at a time in this process,
 * and no Hilton state transaction runs while one does: an IHG or Marriott delivery holds the Hilton
 * transport's native lock, so meeting it would be a cross-source PROFILE_BUSY. Arrival order is
 * kept. A waiter holds no file lock; its wait ends at the caller's deadline or signal. */
let tail: Promise<void> = Promise.resolve();

export async function acquireCredentialLane(deadline: number, signal?: AbortSignal): Promise<() => void> {
    if (signal?.aborted) throw new ConnectorError('cancelled');
    if (Date.now() >= deadline) throw new ConnectorError('timeout');
    const previous = tail;
    let release!: () => void;
    const mine = new Promise<void>(resolve => {release = resolve;});
    tail = previous.then(() => mine);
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

/** The Hilton transport's profile lock is shared by every hotel source and by separate CLI
 * processes: a native delivery (any source, any process) holds it for its worker's lifetime, and
 * the in-process lane above cannot see another process. Meeting it is ordinary cross-source
 * contention, so a Hilton transaction or a native `profile-busy` waits for it, polling, for at most
 * `waitMs` within the caller's own deadline; only a lock still held then is PROFILE_BUSY. */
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
