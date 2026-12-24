/** The prepared entry's private rendezvous in the target profile directory: the harness publishes
 * one non-secret dispatch, the worker claims it once, and the worker leaves one signed receipt,
 * which the harness consumes once. Ticket claims (the replay fences) are never removed, so a ticket
 * cannot be delivered twice even after the rendezvous file is gone. The route never depends on the
 * file's presence: the accessor pins it (`--credential prepared`). */
import fs from 'node:fs';
import path from 'node:path';
import {randomBytes} from 'node:crypto';
import {ConnectorError} from '../../../browser-extension/src/hotel/connector/transport/wire.js';
import {errorCodes} from '../../../browser-extension/src/hotel/connector/core-contract.js';
import {canonical, pinSchema, sign, unsigned, validIdentity, verify, type IdentityStore, type LocalIdentity} from '../../../browser-extension/src/hotel/connector/credentials/crypto.js';
import type {EndpointIdentity} from '../../../browser-extension/src/hotel/connector/pairing.js';
import {fillResultSchema, preparedAckSchema, preparedTicketSchema, verifyPreparedAck, type PreparedAck, type PreparedTicket} from '../../../browser-extension/src/hotel/connector/credentials/prepared.js';
import * as s from '../../../browser-extension/src/hotel/connector/schema.js';
import {atomicJson, readJson, syncDirectory} from '../hotel-credential-channel/store.js';
import {preparedRefusals, validDispatch, type PreparedDispatch} from './policy.js';

export const preparedDispatchName = '.credential-prepared-dispatch.json';
const receiptName = (id: string) => `.prepared-receipt-${id}.json`;
/** Before any envelope is sent: the one result the worker may sign without an ack. */
export const notDispatchedResult = {filled: false, submitted: 'not-dispatched', stage: 'refused'} as const;
/** Signed by the pinned worker identity (domain `prepared-receipt`) and bound to the full ticket.
 * `ack` is the extension's verified signed ack (a definitive outcome); without it the receipt is the
 * worker's evidence that no envelope was sent, and its result is exactly `notDispatchedResult`. */
/** The worker step that failed before any envelope left. */
export const preparedFailureSteps = ['dispatch', 'pins', 'connect', 'hello', 'offer', 'secret', 'seal'] as const;
export type PreparedFailureStep = typeof preparedFailureSteps[number];
/** Why no envelope was sent: closed and value-free. The worker's own policy refusal, or the step that
 * failed and its fixed connector code (`cancelled` when the entry was aborted before that step). */
export const preparedCauseSchema = s.union(s.object({refusal: s.enumeration(preparedRefusals)}),
    s.object({step: s.enumeration(preparedFailureSteps), code: s.enumeration(errorCodes)}));
export type PreparedCause = s.Infer<typeof preparedCauseSchema>;
/** The cause as one trace slug: `refused.<refusal>` or `<step>.<code>`. */
export const preparedCauseSlug = (cause: PreparedCause): string => 'refusal' in cause ? `refused.${cause.refusal}` : `${cause.step}.${cause.code}`;
/** `cause` is optional and only on a receipt without `ack`; a receipt from an earlier worker has none. */
export const preparedReceiptSchema = s.object({version: s.literal(2), ticket: preparedTicketSchema, result: fillResultSchema, ack: s.optional(preparedAckSchema),
    cause: s.optional(preparedCauseSchema), completedAt: s.timestamp, workerKeyId: s.digest, signature: s.text(128, 128, /^[a-f0-9]{128}$/)});
export type PreparedReceipt = s.Infer<typeof preparedReceiptSchema>;
/** The pinned pair's public identities, all the harness needs to check a receipt. */
export interface PinnedPublic {local: EndpointIdentity; peer: EndpointIdentity}
/** The production `worker`: only the public halves of the worker's pin (its own identity and the
 * pinned connector's), checked. The worker's private keys are never read by the harness. */
export async function pinnedWorker(store: IdentityStore): Promise<PinnedPublic> {
    const pin = await store.readPin();
    if (pin === undefined) throw new ConnectorError('pairing-required');
    if (!pinSchema.check(pin) || pin.local.role !== 'signed-worker' || pin.peer.role !== 'connector' || pin.local.installationId !== pin.peer.installationId ||
        !await validIdentity(pin.local) || !await validIdentity(pin.peer)) throw new ConnectorError('pin-mismatch');
    return {local: pin.local, peer: pin.peer};
}

/** The harness's publication. An expired or unreadable dispatch left by a killed harness is
 * reclaimed (moved aside, then removed); a live one is never removed and refuses this entry. The
 * ticket fences are written first and never removed. */
export function publishPreparedDispatch(directory: string, dispatch: PreparedDispatch, now = Date.now()): void {
    if (!validDispatch(dispatch)) throw new ConnectorError('invalid-input');
    reclaimExpiredDispatch(directory, now);
    atomicJson(directory, `.prepared-ticket-${dispatch.ticket.id}`, {claimed: true}, true);
    atomicJson(directory, preparedDispatchName, dispatch, true);
}
function live(value: unknown, now: number): boolean { return validDispatch(value) && value.ticket.expiresAt > now; }
function reclaimExpiredDispatch(directory: string, now: number): void {
    const file = path.join(directory, preparedDispatchName);
    if (!fs.lstatSync(file, {throwIfNoEntry: false})) return;
    let current: unknown;
    try { current = readJson(directory, preparedDispatchName); } catch { current = undefined; }
    if (live(current, now)) throw new ConnectorError('effect-unknown');
    // Move aside atomically, then look at what was actually moved: a live dispatch published in
    // between goes back (exclusively); only an expired or unreadable one is removed.
    const aside = path.join(directory, `.prepared-reclaim-${randomBytes(16).toString('hex')}`);
    try { fs.renameSync(file, aside); } catch { throw new ConnectorError('effect-unknown'); }
    try {
        let moved: unknown;
        try { moved = JSON.parse(fs.readFileSync(aside, 'utf8')); } catch { moved = undefined; }
        if (live(moved, now)) { try { fs.linkSync(aside, file); } catch { /* replaced again: the newer one stays */ } throw new ConnectorError('effect-unknown'); }
    } finally { fs.rmSync(aside, {force: true}); syncDirectory(directory); }
}
/** The worker's one claim. A missing, malformed or already claimed dispatch fails before anything
 * else (a missing dispatch fails closed); the dispatch file is removed so no later invocation sees it. */
export function takePreparedDispatch(directory: string): PreparedDispatch {
    const value = readJson(directory, preparedDispatchName);
    if (!validDispatch(value)) throw new ConnectorError('effect-unknown');
    atomicJson(directory, `.prepared-worker-ticket-${value.ticket.id}`, {claimed: true}, true);
    fs.unlinkSync(path.join(directory, preparedDispatchName)); syncDirectory(directory);
    return value;
}
export function abandonPreparedDispatch(directory: string, dispatch: PreparedDispatch): void {
    try {
        if (canonical(readJson(directory, preparedDispatchName)) === canonical(dispatch)) { fs.unlinkSync(path.join(directory, preparedDispatchName)); syncDirectory(directory); }
    } catch { /* Already taken or gone; claims stay. */ }
}
/** The worker's receipt: with `ack`, the extension's verified outcome; without, evidence that no
 * envelope was sent. */
export async function writePreparedReceipt(directory: string, ticket: PreparedTicket, local: LocalIdentity, ack?: PreparedAck, cause?: PreparedCause): Promise<void> {
    const value = {version: 2 as const, ticket, result: ack ? ack.result : notDispatchedResult, ...(ack ? {ack} : cause ? {cause} : {}), completedAt: Math.max(1, Date.now()), workerKeyId: local.identity.keyId};
    const receipt = {...value, signature: await sign(local, 'prepared-receipt', value)};
    if (!preparedReceiptSchema.check(receipt)) throw new ConnectorError('receipt-invalid');
    atomicJson(directory, receiptName(ticket.id), receipt, true);
}
/** The harness's single consumption: the claim is taken before reading, so a missing or malformed
 * receipt is burned too and can never be retried into a second entry. A receipt counts only when
 * the pinned worker signed it for this exact ticket, and an outcome other than "no envelope was
 * sent" only with the pinned extension's signed ack for the same ticket and result. */
export async function takePreparedReceipt(directory: string, ticket: PreparedTicket, pinned: PinnedPublic): Promise<PreparedReceipt | undefined> {
    try { atomicJson(directory, receiptName(ticket.id) + '.consumed', {consumed: true}, true); }
    catch { return undefined; }
    let value: unknown;
    try { value = readJson(directory, receiptName(ticket.id)); } catch { return undefined; }
    if (!preparedReceiptSchema.check(value) || value.ack && value.cause || canonical(value.ticket) !== canonical(ticket) || value.workerKeyId !== pinned.local.keyId ||
        !await verify(pinned.local, 'prepared-receipt', unsigned(value), value.signature)) return undefined;
    if (!value.ack) return canonical(value.result) === canonical(notDispatchedResult) ? value : undefined;
    try { return canonical(await verifyPreparedAck(pinned, ticket, value.ack)) === canonical(value.result) ? value : undefined; }
    catch { return undefined; }
}
