import {bounds, type ErrorCode, type Handle, type OperationOwner} from '../contract.js';
import {publicEvidenceValue} from '../policy-schema.js';
import {ConnectorError} from '../transport/wire.js';

/** No exception text from a page, Chrome, SDK or JSON parser crosses the wire. */
export class PrimitiveError extends ConnectorError {}
export const ownerKey = (owner: OperationOwner): string => `${owner.epoch}:${owner.clientId}:${owner.operationId}`;
export const opaqueHandle = <K extends Handle['kind']>(kind: K): Handle & {kind: K} => ({kind,
    id: [...crypto.getRandomValues(new Uint8Array(16))].map(n => n.toString(16).padStart(2, '0')).join('')});
export function own(value: unknown, key: string | number): unknown {
    if (!value || typeof value !== 'object') return undefined;
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    return descriptor && Object.hasOwn(descriptor, 'value') ? descriptor.value : undefined;
}
export const atPath = (value: unknown, path: readonly (string | number)[]): unknown => path.reduce(own, value);
export function publicValue(value: unknown, privateValues: readonly string[] = []): value is string | number | boolean | null {
    if (value === null || typeof value === 'boolean') return true;
    if (typeof value === 'number') return Number.isFinite(value) && !privateValues.includes(String(value));
    return publicEvidenceValue(value, bounds.textLength) && typeof value === 'string' && !privateValues.some(v => v.length > 0 && value.includes(v));
}
export function checkDeadline(deadline: number, signal?: AbortSignal): void {
    if (signal?.aborted) throw new PrimitiveError('cancelled');
    if (Date.now() >= deadline) throw new PrimitiveError('timeout');
}
/** Await `work` until `deadline` or `signal` (contract 5a). `work` is subscribed before any
 * check, so an already-rejected or later-rejecting execution is always handled, even when
 * this call refuses at once (EXEC-RACE). The deadline and signal are checked again after the
 * race: a delayed timer callback never turns a late result into success. Nothing here
 * cancels `work`; its physical settlement is the caller's tracked concern. */
export async function bounded<T>(work: Promise<T>, deadline: number, signal?: AbortSignal): Promise<T> {
    const subscribed = Promise.resolve(work);
    void subscribed.catch(() => {});
    checkDeadline(deadline, signal);
    let timer: ReturnType<typeof setTimeout> | undefined;
    let abort = () => {};
    try {
        const value = await Promise.race([subscribed, new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new PrimitiveError('timeout')), Math.max(0, deadline - Date.now()));
            abort = () => reject(new PrimitiveError('cancelled'));
            signal?.addEventListener('abort', abort, {once: true});
            if (signal?.aborted) abort();
        })]);
        checkDeadline(deadline, signal);
        return value;
    } finally { clearTimeout(timer); signal?.removeEventListener('abort', abort); }
}
/** A bounded wait: the timer is started (and so subscribed) before bounded() checks anything. */
export async function pause(ms: number, deadline: number, signal?: AbortSignal): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const elapsed = new Promise<void>(resolve => { timer = setTimeout(resolve, ms); });
    try { await bounded(elapsed, deadline, signal); }
    finally { clearTimeout(timer); }
}
