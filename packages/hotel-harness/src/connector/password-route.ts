/** Which extension enters a hotel's saved password. On a site that is switched on it is the password
 * extension: the browser extension then only names the form's elements, and neither its `credential.*`
 * commands nor the channel to it is used. An `authentication` operation reads the switch once and holds
 * the password extension's side for as long as it lives (operation.ts). */
import {PrimitiveError, type PrimitiveGrant} from '../../../browser-extension/src/primitives/client.js';
import type {CommandParams} from '../../../browser-extension/src/primitives/wire.js';
import type {SubmitMethod} from '../../../flight-harness/src/account/submit-guard.js';
import {createFence, hotelPasswordChannel, openPasswordSide, type EntryIdentity, type EntryOptions, type Fence, type OpenOptions, type PasswordRoute, type PasswordSide, type Unavailable, type UnavailableReason} from '../../../password-extension/src/local/index.js';
import {HotelError} from '../errors.js';
import type {ChainSource} from '../sources.js';
import {ConnectorError} from './client.js';
import type {HotelCredentialChannel, PreparedCredential} from './credential-entry.js';
import {requirePreparedPost} from './submit-guard.js';
import {hotelTrace} from './trace.js';

/** A prepared entry. Its `document` is always the browser extension's, for the checks before the ticket;
 * `entry` holds the password extension's names, which the ticket gets instead. */
export interface RoutedCredential extends PreparedCredential {entry?: EntryIdentity}

/** One operation's password extension. */
export interface HotelPassword {
    readonly fence: Fence;
    /** Starts to connect, before the credential preparation: that is one page step of 20 s, which should
     * not wait for it. An operation that only goes on after the sign-in never asks. */
    connect(): void;
    /** The connected side; throws what leads to the person when it cannot be used. */
    ready(): Promise<Pick<PasswordSide, 'prepare'>>;
    channel(target: EntryOptions['target'], directory: string): Promise<HotelCredentialChannel>;
    close(): Promise<void>;
}
export function hotelPassword(source: ChainSource, signal: AbortSignal, open: (options: OpenOptions) => Promise<PasswordSide | Unavailable> = openPasswordSide): HotelPassword {
    const ended = new AbortController(), fence = createFence(() => new PrimitiveError('effect-unknown', 'none'));
    let opening: Promise<PasswordSide | Unavailable> | undefined;
    const connect = () => opening ??= open({source, signal: AbortSignal.any([signal, ended.signal])});
    const ready = async () => { const side = await connect(); if ('unavailable' in side) throw unavailable(source, side.unavailable); return side; };
    return {
        fence, ready,
        connect: () => { void connect(); },
        channel: async (target, directory) => hotelPasswordChannel(await ready(), {target, fence, directory: () => directory}),
        close: async () => { ended.abort(); const side = await opening; if (side && !('unavailable' in side)) await side.close(); },
    };
}

/** Which extension an entry goes through, or why the password extension did not take it. */
export function routeTrace(source: ChainSource, route: PasswordRoute, refused?: string): void {
    hotelTrace({source, stage: 'sign-in', step: 'password-route', phase: 'point', outcome: refused ? 'refused' : 'completed', cause: refused ? `${route}.${refused}` : route});
}
/** The two codes with which the recovery policy hands over to the person, no saved attempt spent. */
function unavailable(source: ChainSource, reason: UnavailableReason): Error {
    routeTrace(source, 'password-extension', reason);
    if (reason === 'cancelled') return new ConnectorError('cancelled');
    return new HotelError(reason === 'worker-update-required' ? 'CREDENTIAL_WORKER_UPDATE_REQUIRED' : 'CREDENTIAL_RECOVERY_UNAVAILABLE', `password-extension-${reason}`);
}

/** Registers the named elements with the extension that will fill them, and checks that it would submit by
 * POST. With the password extension this marks the document private: from then on the browser extension
 * withholds its inputs, so a read that needs a field's value comes before. */
export async function prepareEntry(operation: {snapshot: {source: ChainSource}; password?: Pick<HotelPassword, 'ready'>}, grant: Pick<PrimitiveGrant, 'call'>, step: CommandParams['credential.prepare'], method: SubmitMethod): Promise<RoutedCredential> {
    const {source} = operation.snapshot, {document} = step;
    if (!operation.password) {
        const prepared = await grant.call('credential.prepare', step);
        requirePreparedPost(source, method, prepared);
        return {document, targets: prepared.targets, facts: prepared.facts, factsDigest: prepared.factsDigest};
    }
    const prepared = await (await operation.password.ready()).prepare({...step, grant});
    if ('unavailable' in prepared) throw unavailable(source, prepared.unavailable);
    if ('refused' in prepared) {
        routeTrace(source, 'password-extension', prepared.refused);
        // A page that changed ends the search, as it does when `credential.prepare` finds it changed. A field
        // that was marked and not found again is a failure of the naming, which leads to the person.
        throw ['stale-handle', 'document-changed', 'tab-gone'].includes(prepared.refused) ? new PrimitiveError('document-changed', 'none') : new HotelError('CREDENTIAL_RECOVERY_UNAVAILABLE', `password-extension-${prepared.refused}`);
    }
    requirePreparedPost(source, method, prepared);
    return {...prepared.entry.prepared, document: prepared.document, entry: prepared.entry};
}
