import type {FlightSource} from '../destinations.js';

// Shared shape and guard helpers for the page-operation registry. Airline leaves
// (`delta.ts`, `united.ts`, `alaska.ts`) define their own entries with these;
// `page-operations.ts` composes the closed registry in its fixed order.

export type PageWorld = 'MAIN' | 'ISOLATED';
export interface PageOperation<A extends readonly unknown[], R> {
  world: PageWorld;
  sources: readonly FlightSource[];
  // Exact arguments, checked before the request is sent and again before injection.
  args(value: readonly unknown[]): value is A;
  // The value for those arguments as it travels, checked before it leaves the
  // extension and on receipt.
  result(value: unknown, args: A): value is R;
  // Extension only: the value the page function itself returns, when it differs
  // from what travels. The extension checks it before sealing or comparing it.
  page?(value: unknown, args: A): boolean;
  // Extension only: an authenticated page value names the account. The extension
  // keeps the identifier and sends an identity handle in its place.
  sealed?: true;
  // True when the call may click, type or submit. Such a call is never repeated
  // after an uncertain outcome. Observations (including installing an observer or
  // draining its buffer) change nothing the provider's page shows.
  acts(args: A): boolean;
  // True when the arguments carry a credential: never logged, traced or retained.
  secret(args: A): boolean;
  maxResultBytes: number;
}

// Room for the response envelope under the one-megabyte frame limit.
export const maxPageResultBytes = 990_000;
export const smallResultBytes = 16_384;

export type Phase = 'outbound' | 'return';

export const neverSecret = () => false;
export const observes = () => false;
export const oneOf = <T extends string>(values: readonly T[]) => (value: unknown): value is T =>
  typeof value === 'string' && (values as readonly string[]).includes(value);
export const list = (value: unknown, max: number, item: (entry: unknown) => boolean): boolean =>
  Array.isArray(value) && value.length <= max && value.every(entry => item(entry));
export const text = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= max && !/[\x00-\x1f\x7f-\x9f]/.test(value);
export function optionalKeys(value: unknown, required: readonly string[], optional: readonly string[]): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value) && required.every(key => Object.hasOwn(value, key)) &&
    Object.keys(value).every(key => required.includes(key) || optional.includes(key));
}
export const phase = oneOf<Phase>(['outbound', 'return']);

export function define<A extends readonly unknown[], R>(operation: PageOperation<A, R>): PageOperation<A, R> { return operation; }
