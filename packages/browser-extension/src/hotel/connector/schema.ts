/** Pure, strict JSON schemas. No coercion, additional keys, accessors or executable values. */
export interface Schema<T> { readonly check: (value: unknown) => value is T }
export type Infer<S> = S extends Schema<infer T> ? T : never;
export function schema<T>(test: (value: unknown) => boolean): Schema<T> {
    return { check: (value): value is T => { try { return test(value); } catch { return false; } } };
}
export const boolean = schema<boolean>(v => typeof v === 'boolean');
export const integer = (min: number, max: number) => schema<number>(v => Number.isSafeInteger(v) && Number(v) >= min && Number(v) <= max);
export const number = schema<number>(v => typeof v === 'number' && Number.isFinite(v));
export const text = (max: number, min = 0, pattern?: RegExp) => schema<string>(v => typeof v === 'string' && v.length >= min && v.length <= max && (!pattern || pattern.test(v)));
export const literal = <const T extends string | number | boolean | null>(value: T) => schema<T>(v => v === value);
export const enumeration = <const T extends readonly string[]>(values: T) => schema<T[number]>(v => typeof v === 'string' && values.includes(v));
export const optional = <T>(s: Schema<T>) => schema<T | undefined>(v => v === undefined || s.check(v));
export const nullable = <T>(s: Schema<T>) => schema<T | null>(v => v === null || s.check(v));
export const array = <T>(s: Schema<T>, max: number, min = 0) => schema<T[]>(v => Array.isArray(v) && Object.getPrototypeOf(v) === Array.prototype && v.length >= min && v.length <= max && Reflect.ownKeys(v).every(k => k === 'length' || typeof k === 'string' && /^(?:0|[1-9][0-9]*)$/.test(k) && Number(k) < v.length && Object.hasOwn(Object.getOwnPropertyDescriptor(v, k)!, 'value')) && Array.from({length: v.length}, (_, i) => Object.hasOwn(v, i) && s.check(v[i])).every(Boolean));
export const union = <const S extends readonly Schema<unknown>[]>(...options: S) => schema<Infer<S[number]>>(v => options.some(s => s.check(v)));
type Shape = Record<string, Schema<unknown>>;
type ObjectType<S extends Shape> = { [K in keyof S as undefined extends Infer<S[K]> ? never : K]: Infer<S[K]> } & { [K in keyof S as undefined extends Infer<S[K]> ? K : never]?: Infer<S[K]> };
export function record(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === 'object' && !Array.isArray(value) && [Object.prototype, null].includes(Object.getPrototypeOf(value));
}
export function object<const S extends Shape>(shape: S): Schema<ObjectType<S>> {
    return schema(v => record(v) && Reflect.ownKeys(v).every(k => typeof k === 'string' && Object.hasOwn(shape, k) && Object.hasOwn(Object.getOwnPropertyDescriptor(v, k)!, 'value')) && Object.entries(shape).every(([k, s]) => s.check(Object.hasOwn(v, k) ? v[k] : undefined)));
}
/** Encoded UTF-8 bytes, including the actual JSON envelope, never string.length. */
export function jsonBytes(value: unknown): number {
    try { const serialized = JSON.stringify(value); return typeof serialized === 'string' ? new TextEncoder().encode(serialized).byteLength : Infinity; } catch { return Infinity; }
}
export function bounded<T>(s: Schema<T>, bytes: number): Schema<T> { return schema(v => s.check(v) && jsonBytes(v) <= bytes); }
export const id = text(32, 32, /^[a-f0-9]{32}$/);
/** Ruling 6: the exact stored `hotelInstallationIdV1` (32 random bytes as 64
 * lowercase hex). Distinct from `id`; never padded, truncated or coerced. */
export const installationId = text(64, 64, /^[a-f0-9]{64}$/);
export const digest = text(64, 64, /^[a-f0-9]{64}$/);
export const timestamp = integer(1, Number.MAX_SAFE_INTEGER);
export const cleanText = (max: number, min = 0) => text(max, min, /^[^\x00-\x1f\x7f]*$/);
/** Defense in depth only. The registered source/path and public context are mandatory. */
export const publicText = (max: number, min = 0) => schema<string>(v => {
    if (!cleanText(max, min).check(v) || /[<>]|\bbearer\s|(?:api[_-]?key|access[_-]?token|refresh[_-]?token|secret|authorization|password|passcode|credential|username)\s*[:=]/i.test(v)) return false;
    // Avoid an unanchored email regexp's quadratic retries on long public text.
    const pieces = v.split('@');
    for (let i = 1; i < pieces.length; i++) if (/[A-Za-z0-9.+_-]$/.test(pieces[i - 1]!) && /^[A-Za-z0-9.-]+\.[A-Za-z]{2,}/.test(pieces[i]!)) return false;
    return true;
});
