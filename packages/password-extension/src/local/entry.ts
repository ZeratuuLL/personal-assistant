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
const routed = async (side: Side, {target, directory}: EntryOptions, relay: PasswordSide['relay']): Promise<PreparedChannelOptions> =>
    ({route: 'password', installationId: side.installationId, relay, invoke: (await prepared()).accessorInvoke(target), ...directory ? {directory} : {}});

const isEnvelope = (frame: unknown) => (frame as {type?: unknown} | null)?.type === 'prepared-envelope';
/** The relay with today's fence: the browser extension fences its grant when its own fill may have been
 * sent without its knowing (`fillPrepared`), and not when the worker's receipt got lost later. So the
 * extension's answer to the envelope decides, not the entry's result. It is read here only for that; the
 * worker verifies it. A fixed code other than `internal-error` is given before anything is filled. */
export function fencedRelay(fence: Pick<Fence, 'trip'>, relay: PasswordSide['relay']): PasswordSide['relay'] {
    return async (frame, signal) => {
        if (!isEnvelope(frame)) return relay(frame, signal);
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
/** One entry over the fenced relay. A worker that ends early takes its relay down while the extension may
 * still be filling. So the answer to the envelope is awaited under the entry's own `signal`, not the
 * relay's, and the entry returns only when the fence is decided. Its result stays the worker's. */
export async function settled<R extends object>(relay: PasswordSide['relay'], fence: Pick<Fence, 'trip'>, signal: AbortSignal, enter: (relay: PasswordSide['relay']) => Promise<R>): Promise<R | {filled: false; submitted: 'not-dispatched'; stage: 'unavailable'}> {
    const fenced = fencedRelay(fence, relay);
    let answer: Promise<unknown> | undefined;
    try { return await enter((frame, relaySignal) => isEnvelope(frame) ? answer = fenced(frame, signal) : fenced(frame, relaySignal)); }
    catch (error) {
        if (beforeDispatch(error)) return {filled: false, submitted: 'not-dispatched', stage: 'unavailable'};
        throw error;
    } finally { await answer?.catch(() => {}); }
}

/** The signed worker's entry through the password extension. A refusal before anything was dispatched
 * is a `not-dispatched` result, not an error. Any other rejection is an unknown outcome. */
export function passwordChannel(side: Side, options: EntryOptions): CredentialChannel {
    return {enter: (request, signal) => settled(side.relay, options.fence, signal, async relay => (await prepared()).preparedCredentialChannel(await routed(side, options, relay)).enter(request, signal))};
}
/** The same for a hotel's reserved attempt. */
export function hotelPasswordChannel(side: Side, options: EntryOptions): HotelCredentialChannel {
    return {enter: (request, signal) => settled(side.relay, options.fence, signal, async relay => (await prepared()).hotelPreparedChannel(await routed(side, options, relay)).enter(request, signal))};
}
