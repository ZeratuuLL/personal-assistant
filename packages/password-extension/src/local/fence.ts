import type {PrimitiveGrant} from '../../../browser-extension/src/primitives/client.js';
import type {CommandName, CommandParams} from '../../../browser-extension/src/primitives/wire.js';
import type {Fence} from './types.js';

/** The browser extension's own rule (`commandActs` in `primitives/wire.ts`), copied because nothing
 * of that package is loaded here; a test compares the two. */
export function acts(command: CommandName, params: unknown): boolean {
    if (command === 'dom.batch') return ((params as CommandParams['dom.batch']).steps ?? []).some(step => step.op === 'act');
    if (command === 'request.send') return (params as CommandParams['request.send']).method !== 'GET';
    return ['tab.create', 'tab.navigate', 'tab.present', 'dom.act', 'credential.clear', 'tab.retain', 'tab.adopt'].includes(command);
}
/** `refusal` makes the error a refused command throws: `() => new PrimitiveError('effect-unknown', 'none')`. */
export function createFence(refusal: () => Error): Fence {
    let tripped = false;
    return {
        wrap: (grant: PrimitiveGrant): PrimitiveGrant => ({
            id: grant.id, deadline: grant.deadline, epoch: grant.epoch,
            call: async (command, params, options) => {
                if (tripped && acts(command, params)) throw refusal();
                return grant.call(command, params, options);
            },
            onEvent: listener => grant.onEvent(listener),
            close: () => grant.close(),
        }),
        trip: () => { tripped = true; },
        get tripped() { return tripped; },
    };
}
