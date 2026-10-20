import type { ErrorCode } from './connector/contract.js';

/** Fixed wire errors only; Chrome exception text must not escape the connector. */
export class TabLifecycleError extends Error {
    constructor(readonly code: ErrorCode) { super(code); }
}

/** Pass this SAME absolute deadline through queues, storage, Chrome and polling.
 * Chrome calls cannot be cancelled. A timed-out mutation poisons its ledger;
 * no continuation may dispatch another effect after this deadline expires. */
export class LifecycleDeadline {
    private readonly tightened = new Set<() => void>();
    constructor(private endValue: number, readonly signal?: AbortSignal) {}
    get end(): number { return this.endValue; }
    /** Operation cleanup can shorten already-running descendant work as well as
     * queued work. Never extend an admitted deadline. */
    tighten(end: number): void {
        if (end >= this.endValue) return;
        this.endValue = end;
        for (const reschedule of this.tightened) reschedule();
    }
    check(): void {
        if (this.signal?.aborted) throw new TabLifecycleError('cancelled');
        if (!Number.isSafeInteger(this.end) || Date.now() >= this.end) throw new TabLifecycleError('timeout');
    }
    async call<T>(run: () => Promise<T>): Promise<T> {
        this.check();
        let timer: ReturnType<typeof setTimeout> | undefined;
        let abort = () => {};
        let reschedule = () => {};
        try {
            const result = await Promise.race([run(), new Promise<never>((_, reject) => {
                reschedule = () => {
                    clearTimeout(timer);
                    timer = setTimeout(() => reject(new TabLifecycleError('timeout')), Math.max(0, this.end - Date.now()));
                };
                this.tightened.add(reschedule);
                reschedule();
                abort = () => reject(new TabLifecycleError('cancelled'));
                this.signal?.addEventListener('abort', abort, {once: true});
                if (this.signal?.aborted) abort();
            })]);
            this.check();
            return result;
        } finally {
            clearTimeout(timer);
            this.signal?.removeEventListener('abort', abort);
            this.tightened.delete(reschedule);
        }
    }
    async pause(ms: number): Promise<void> {
        this.check();
        let timer: ReturnType<typeof setTimeout> | undefined;
        try { await this.call(() => new Promise<void>(resolve => { timer = setTimeout(resolve, Math.min(ms, this.end - Date.now())); })); }
        finally { clearTimeout(timer); }
    }
}

export const absentTab = (error: unknown, id: number): boolean => error instanceof Error && error.message === `No tab with id: ${id}.`;
export const lifecycleId = (): string => [...crypto.getRandomValues(new Uint8Array(16))].map(n => n.toString(16).padStart(2, '0')).join('');
