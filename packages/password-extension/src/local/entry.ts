/** One entry by the signed worker on the password route. The worker, its accessor and their receipts
 * are the ones of the other route (`credential-worker/src/prepared-recovery/channel.ts`); here they get
 * the password pairing and a relay to the password extension. Loaded on use: a site that is off never
 * needs it. */
import type {CredentialChannel} from '../../../flight-harness/src/account/credential-entry.js';
import type {HotelCredentialChannel} from '../../../hotel-harness/src/connector/credential-entry.js';
import type {PreparedChannelOptions} from '../../../credential-worker/src/prepared-recovery/channel.js';
import type {FillResult} from '../sealed.js';
import {NoAnswer, Refused} from './client.js';
import type {EntryOptions, Fence, PasswordSide} from './types.js';

type Side = Pick<PasswordSide, 'installationId' | 'relay'>;
const prepared = () => import('../../../credential-worker/src/prepared-recovery/channel.js');
const routed = async (side: Side, {target, directory, fence}: EntryOptions): Promise<PreparedChannelOptions> =>
    ({route: 'password', installationId: side.installationId, relay: fencedRelay(fence, side.relay), invoke: (await prepared()).accessorInvoke(target), ...directory ? {directory} : {}});

/** The relay with today's fence: the browser extension fences its grant when its own fill may have been
 * sent without its knowing (`fillPrepared`), and not when the worker's receipt got lost later. So the
 * extension's answer to the envelope decides, not the entry's result. It is read here only for that; the
 * worker verifies it. A fixed code other than `internal-error` is given before anything is filled. */
export function fencedRelay(fence: Pick<Fence, 'trip'>, relay: PasswordSide['relay']): PasswordSide['relay'] {
    return async (frame, signal) => {
        if ((frame as {type?: unknown} | null)?.type !== 'prepared-envelope') return relay(frame, signal);
        try {
            const answer = await relay(frame, signal), submitted = (answer as {result?: Partial<FillResult>} | null)?.result?.submitted;
            if (submitted !== 'dispatched' && submitted !== 'not-dispatched') fence.trip();
            return answer;
        } catch (error) {
            const nothingDone = error instanceof Refused ? error.code !== 'internal-error' : error instanceof NoAnswer && !error.sent;
            if (!nothingDone) fence.trip();
            throw error;
        }
    };
}

/** The channel throws these two only before it publishes anything. */
const beforeDispatch = (error: unknown) => ['pairing-required', 'update-required'].includes((error as {code?: string} | null)?.code ?? '');
async function settled<R extends object>(enter: () => Promise<R>): Promise<R | {filled: false; submitted: 'not-dispatched'; stage: 'unavailable'}> {
    try { return await enter(); }
    catch (error) {
        if (beforeDispatch(error)) return {filled: false, submitted: 'not-dispatched', stage: 'unavailable'};
        throw error;
    }
}

/** The signed worker's entry through the password extension. A refusal before anything was dispatched
 * is a `not-dispatched` result, not an error. Any other rejection is an unknown outcome. */
export function passwordChannel(side: Side, options: EntryOptions): CredentialChannel {
    return {enter: (request, signal) => settled(async () => (await prepared()).preparedCredentialChannel(await routed(side, options)).enter(request, signal))};
}
/** The same for a hotel's reserved attempt. */
export function hotelPasswordChannel(side: Side, options: EntryOptions): HotelCredentialChannel {
    return {enter: (request, signal) => settled(async () => (await prepared()).hotelPreparedChannel(await routed(side, options)).enter(request, signal))};
}
