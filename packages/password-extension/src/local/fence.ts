import type {Fence} from './types.js';
/** `refusal` makes the error a refused command throws: `() => new PrimitiveError('effect-unknown', 'none')`. */
export function createFence(refusal: () => Error): Fence { throw Error('not built'); }
