/** One entry by the signed worker on the password route. The worker, its accessor and their receipts
 * are the ones of the other route (`credential-worker/src/prepared-recovery/channel.ts`); here they get
 * the password pairing and a relay to the password extension. Loaded on use: a site that is off never
 * needs it. */
import type {CredentialChannel} from '../../../flight-harness/src/account/credential-entry.js';
import type {HotelCredentialChannel} from '../../../hotel-harness/src/connector/credential-entry.js';
import type {PreparedChannelOptions} from '../../../credential-worker/src/prepared-recovery/channel.js';
import type {EntryOptions, PasswordSide} from './types.js';

type Side = Pick<PasswordSide, 'installationId' | 'relay'>;
const prepared = () => import('../../../credential-worker/src/prepared-recovery/channel.js');
const routed = async (side: Side, {target, directory}: EntryOptions): Promise<PreparedChannelOptions> =>
    ({route: 'password', installationId: side.installationId, relay: (frame, signal) => side.relay(frame, signal), invoke: (await prepared()).accessorInvoke(target), ...directory ? {directory} : {}});

/** The channel throws these two only before it publishes anything. */
const beforeDispatch = (error: unknown) => ['pairing-required', 'update-required'].includes((error as {code?: string} | null)?.code ?? '');
/** `enter` with the fence closed before anyone learns that the outcome is unknown. */
export async function fenced<R extends object>({fence}: Pick<EntryOptions, 'fence'>, enter: () => Promise<R>): Promise<R | {filled: false; submitted: 'not-dispatched'; stage: 'unavailable'}> {
    try {
        const result = await enter();
        if ('submitted' in result && result.submitted === 'unknown') fence.trip();
        return result;
    } catch (error) {
        if (beforeDispatch(error)) return {filled: false, submitted: 'not-dispatched', stage: 'unavailable'};
        fence.trip();
        throw error;
    }
}

/** The signed worker's entry through the password extension. A refusal before anything was dispatched
 * is a `not-dispatched` result, not an error. Any other rejection is an unknown outcome. */
export function passwordChannel(side: Side, options: EntryOptions): CredentialChannel {
    return {enter: (request, signal) => fenced(options, async () => (await prepared()).preparedCredentialChannel(await routed(side, options)).enter(request, signal))};
}
/** The same for a hotel's reserved attempt. */
export function hotelPasswordChannel(side: Side, options: EntryOptions): HotelCredentialChannel {
    return {enter: (request, signal) => fenced(options, async () => (await prepared()).hotelPreparedChannel(await routed(side, options)).enter(request, signal))};
}
