import {bounds, type ErrorCode, type Handle, type OperationOwner} from '../contract.js';
import {publicText} from '../schema.js';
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
    return publicText(bounds.textLength).check(value) &&
        !/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+|\b(?:member|account|consumer|guest|loyalty)[\s_-]*(?:id|number|no\.?)[\s:=#]+\S+|\b(?:token|secret|password|passcode|credential)\b|\b[A-Za-z0-9_-]{40,}\b/i.test(value) &&
        !privateValues.some(v => v.length > 0 && value.includes(v));
}
export function checkDeadline(deadline: number, signal?: AbortSignal): void {
    if (signal?.aborted) throw new PrimitiveError('cancelled');
    if (Date.now() >= deadline) throw new PrimitiveError('timeout');
}
export async function bounded<T>(work: Promise<T>, deadline: number, signal?: AbortSignal): Promise<T> {
    checkDeadline(deadline, signal);
    let timer: ReturnType<typeof setTimeout> | undefined;
    let abort = () => {};
    try {
        return await Promise.race([work, new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new PrimitiveError('timeout')), Math.max(0, deadline - Date.now()));
            abort = () => reject(new PrimitiveError('cancelled'));
            signal?.addEventListener('abort', abort, {once: true});
            if (signal?.aborted) abort();
        })]);
    } finally { clearTimeout(timer); signal?.removeEventListener('abort', abort); }
}
export async function pause(ms: number, deadline: number, signal?: AbortSignal): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try { await bounded(new Promise<void>(resolve => { timer = setTimeout(resolve, ms); }), deadline, signal); }
    finally { clearTimeout(timer); }
}
