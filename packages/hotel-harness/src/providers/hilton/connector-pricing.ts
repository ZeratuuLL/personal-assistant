import type {Handle} from '../../../../browser-extension/src/hotel/connector/contract.js';
import {ConnectorError} from '../../../../browser-extension/src/hotel/connector/transport/wire.js';
import type {ConnectorOperation} from '../connector-observation.js';

/** B3-H: a failed release. It is terminal: no later read may run on top of an unreleased capture. */
export class HiltonReleaseFailure extends Error {
    constructor(readonly code: string) { super('release-failed'); }
}
/** B3-H: retire one private result once its last local consumer has finished. A failure stops
 * further work (a cancellation stays a cancellation). */
export const releaseResult = async (op: ConnectorOperation, result: Handle & {kind: 'private-result'}): Promise<void> => {
    try { await op.call('private.release', {result}); }
    catch (error) {
        if (error instanceof ConnectorError && error.code === 'cancelled') throw error;
        throw new HiltonReleaseFailure(error instanceof ConnectorError ? error.code : 'internal-error');
    }
};
