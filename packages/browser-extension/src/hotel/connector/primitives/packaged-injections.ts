import type {PrimitiveInjections} from './executor.js';

/** Executor-side loader for the separately packaged injections script (C1b-1,
 * Ruling 7). The worker loads `hotel-injections.js` with one synchronous
 * importScripts before connector initialization; that script defines the
 * frozen function set once as a non-writable, non-configurable worker-global.
 * This module only reads it: it never imports, bundles or evaluates function
 * definitions, so the executor bundle contains no injected text. */
export const packagedInjectionsFile = 'hotel-injections.js';
export const packagedInjectionsGlobal = 'hotelPrimitiveInjections';

/** The packaged set, read from the worker-realm global for constructor wiring.
 * Refuses a missing, replaceable or unfrozen set. */
export function packagedInjections(scope: object = globalThis): PrimitiveInjections {
    const descriptor = Object.getOwnPropertyDescriptor(scope, packagedInjectionsGlobal);
    if (!descriptor || !('value' in descriptor) || descriptor.writable || descriptor.configurable) throw new TypeError('packaged hotel injections are not loaded');
    const set = descriptor.value as Record<string, unknown> | null;
    const frozen = (value: unknown) => typeof value === 'object' && value !== null && Object.isFrozen(value);
    if (!frozen(set) || !['document', 'capture', 'network', 'probes'].every(key => frozen(set![key]))) throw new TypeError('packaged hotel injections are not frozen');
    return set as unknown as PrimitiveInjections;
}
