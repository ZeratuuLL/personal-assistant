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
