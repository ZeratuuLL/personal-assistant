/** The signed worker's prepared entry (the new route). Order matters: the dispatch is claimed, the
 * pinned identity is loaded, the entry is authorized against the worker's own per-source policy and
 * the extension has offered a signed key for exactly this ticket, all before the secret is read
 * from the accessor's pipe. A refusal at any of those steps never reads it. Then only the targeted
 * fields are sealed; the extension's signed mechanical status becomes a one-use receipt that the
 * worker signs. Like the
 * hotel route, the worker never claims authentication: its status is always `failed`, and the
 * harness reads the receipt. */
import {loadPinned, type IdentityStore, type LocalIdentity} from '../../../browser-extension/src/hotel/connector/credentials/crypto.js';
import {preparedHello, releasedFields, sealPrepared, verifyPreparedAck, verifyPreparedOffer, type PreparedAck, type ReleasedSecret} from '../../../browser-extension/src/hotel/connector/credentials/prepared.js';
import {fixedError} from '../../../browser-extension/src/hotel/connector/transport/wire.js';
import {authorizePrepared, type PreparedDispatch, type PreparedRefusal} from './policy.js';
import {takePreparedDispatch, writePreparedReceipt, type PreparedCause, type PreparedFailureStep} from './store.js';
import type {Credential} from '../recovery.js';

/** One worker-to-extension exchange path: direct (the hotel credential slot) or relayed. */
export interface PreparedPeer {exchange(frame: unknown, signal: AbortSignal): Promise<unknown>; close(): Promise<void>}
export type PreparedStep = 'dispatch' | 'authorized' | 'pins' | 'peer' | 'offer' | 'secret' | 'sealed' | 'ack' | 'receipt';
export interface PreparedRecoveryOptions {
    directory: string; source: string; profile: string; signal: AbortSignal;
    /** Reads the secret from the accessor's private pipe. Called at most once, and only after every check. */
    readSecret(): Promise<Credential>;
    identity(dispatch: PreparedDispatch): IdentityStore | Promise<IdentityStore>;
    connect(dispatch: PreparedDispatch, signal: AbortSignal): Promise<PreparedPeer>;
    now?(): number;
    onStep?(step: PreparedStep): void;
    /** Value-free: why the entry ended before an envelope was sent. Reported once, also when no
     * receipt can be signed (no dispatch or no pinned identity). */
    onCause?(cause: PreparedCause): void;
}
export interface PreparedRecoveryResult {result: 'failed'; refusal?: PreparedRefusal | 'unavailable'; reached?: PreparedStep; cause?: PreparedCause}

export async function recoverPrepared(options: PreparedRecoveryOptions): Promise<PreparedRecoveryResult> {
    let reached: PreparedStep | undefined, peer: PreparedPeer | undefined, credential: Credential | undefined, released: ReleasedSecret | undefined;
    let dispatch: PreparedDispatch | undefined, local: LocalIdentity | undefined, sent = false, cause: PreparedCause | undefined;
    let attempting: PreparedFailureStep = 'dispatch';
    const step = (value: PreparedStep) => { reached = value; options.onStep?.(value); };
    // Before the envelope leaves, nothing can have been filled: the signed receipt says so, and the
    // harness's flow may enter again. After it leaves, only the extension's signed ack decides.
    // Without the pinned identity no receipt can be signed: the harness then reads `unknown`.
    const notDispatched = async (why: PreparedCause) => {
        if (sent) return;
        cause = why; options.onCause?.(why);
        if (!dispatch || !local) return;
        try { await writePreparedReceipt(options.directory, dispatch.ticket, local, undefined, why); } catch { /* absent receipt: unknown */ }
    };
    const cancelled = () => notDispatched({step: attempting, code: 'cancelled'});
    try {
        dispatch = takePreparedDispatch(options.directory); step('dispatch');
        // The worker's own pinned identity: no secret, and needed to sign even a refusal's receipt.
        attempting = 'pins';
        const pinned = await loadPinned(await options.identity(dispatch), 'signed-worker'); step('pins');
        local = pinned.local;
        const pin = pinned.pin;
        const refusal = await authorizePrepared(dispatch, {source: options.source, profile: options.profile, now: options.now?.()});
        if (refusal) { await notDispatched({refusal}); return {result: 'failed', refusal, reached, cause}; }
        step('authorized');
        attempting = 'connect';
        if (options.signal.aborted) { await cancelled(); return {result: 'failed', reached, cause}; }
        peer = await options.connect(dispatch, options.signal); step('peer');
        attempting = 'hello';
        const hello = await preparedHello(local, pin, dispatch.ticket);
        const answer = await peer.exchange(hello, options.signal);
        // The pinned extension's live signed offer for exactly this ticket, before the pipe is read.
        attempting = 'offer';
        const offer = await verifyPreparedOffer(pin, hello, answer, options.now?.()); step('offer');
        attempting = 'secret';
        if (options.signal.aborted) { await cancelled(); return {result: 'failed', reached, cause}; }
        credential = await options.readSecret(); step('secret');
        attempting = 'seal';
        released = Object.fromEntries(releasedFields(dispatch.ticket.step).map(field => [field, credential![field]])) as ReleasedSecret;
        const envelope = await sealPrepared(local, pin, hello, offer, released);
        credential.username = ''; credential.password = ''; step('sealed');
        sent = true;
        const ack = await peer.exchange(envelope, options.signal);
        await verifyPreparedAck(pin, dispatch.ticket, ack); step('ack');
        await writePreparedReceipt(options.directory, dispatch.ticket, local, ack as PreparedAck);
        step('receipt');
    } catch (error) { await notDispatched({step: attempting, code: fixedError(error)}); }
    finally {
        if (credential) { credential.username = ''; credential.password = ''; }
        if (released) { if (released.username !== undefined) released.username = ''; if (released.password !== undefined) released.password = ''; }
        await peer?.close().catch(() => {});
    }
    return {result: 'failed', reached, ...cause ? {cause} : {}};
}
