import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {randomBytes} from 'node:crypto';
import {privateRead} from '../../../browser-extension/src/install.js';
import {ConnectorError} from '../../../browser-extension/src/hotel/connector/transport/wire.js';
import {canonical, documentSchema, pinSchema, receiptSchema, ticketSchema, unsigned, validIdentity, verify, type IdentityStore} from '../../../browser-extension/src/hotel/connector/credentials/crypto.js';
import * as s from '../../../browser-extension/src/hotel/connector/schema.js';
import type {CredentialTicket, EndpointPin, SubmissionReceipt} from '../../../browser-extension/src/hotel/connector/pairing.js';
import type {ReceiptAccess} from '../../../hotel-harness/src/connector/receipts.js';

export const workerIdentityDirectory = () => path.join(os.homedir(), 'Library', 'Application Support', 'Personal Assistant', 'hotel-credential-worker');
export const dispatchSchema = s.object({version: s.literal(1), ticket: ticketSchema, document: documentSchema});
export type CredentialDispatch = s.Infer<typeof dispatchSchema>;
const dispatchName = '.hotel-credential-dispatch.json';
/** The parent is pre-existing device-private state, never created by recovery.
 * Fixtures use private OS temp directories. Ancestors must not be symlinks. */
export function privateDirectory(directory: string): void {
    if (!path.isAbsolute(directory) || path.resolve(directory) !== directory) throw new ConnectorError('access-denied');
    const real = fs.realpathSync(directory);
    if (real !== directory && !(directory.startsWith('/var/') && real === '/private' + directory) && !(directory.startsWith('/tmp/') && real === '/private' + directory)) throw new ConnectorError('access-denied');
    const st = fs.lstatSync(directory);
    if (!st.isDirectory() || st.isSymbolicLink() || st.uid !== process.getuid?.() || (st.mode & 0o077)) throw new ConnectorError('access-denied');
    // Never store private state in any checkout (including linked worktrees).
    for (let p = directory; p !== path.dirname(p); p = path.dirname(p)) if (fs.existsSync(path.join(p, '.git'))) throw new ConnectorError('access-denied');
}
function syncDirectory(directory: string): void { const fd = fs.openSync(directory, 'r'); try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); } }
export function readJson(directory: string, name: string): unknown {
    privateDirectory(directory);
    try { return JSON.parse(privateRead(path.join(directory, name), 65536)); }
    catch (error) { if (!fs.existsSync(path.join(directory, name)) && !fs.lstatSync(path.join(directory, name), {throwIfNoEntry: false})) return undefined; throw new ConnectorError('access-denied'); }
}
export function atomicJson(directory: string, name: string, value: unknown, once = false): void {
    privateDirectory(directory);
    const destination = path.join(directory, name), temporary = destination + '.' + randomBytes(16).toString('hex');
    if (fs.lstatSync(destination, {throwIfNoEntry: false})?.isSymbolicLink()) throw new ConnectorError('access-denied');
    let fd: number | undefined;
    try {
        fd = fs.openSync(temporary, 'wx', 0o600); fs.writeFileSync(fd, JSON.stringify(value) + '\n'); fs.fsyncSync(fd); fs.closeSync(fd); fd = undefined;
        if (once) fs.linkSync(temporary, destination); else fs.renameSync(temporary, destination);
        syncDirectory(directory);
    } finally { if (fd !== undefined) fs.closeSync(fd); fs.rmSync(temporary, {force: true}); }
}
export function fileIdentityStore(directory: string): IdentityStore {
    return {readIdentity: async () => readJson(directory, 'identity.json'), readPin: async () => readJson(directory, 'pin.json'),
        writeIdentity: async value => atomicJson(directory, 'identity.json', value, true), writePin: async value => atomicJson(directory, 'pin.json', value)};
}
export async function readWorkerPin(directory: string): Promise<EndpointPin> {
    const pin = readJson(directory, 'pin.json');
    if (pin === undefined) throw new ConnectorError('pairing-required');
    if (!pinSchema.check(pin) || pin.local.role !== 'signed-worker' || pin.peer.role !== 'connector' || pin.local.installationId !== pin.peer.installationId || !await validIdentity(pin.local) || !await validIdentity(pin.peer)) throw new ConnectorError('pin-mismatch');
    return pin;
}
export function publishDispatch(directory: string, dispatch: CredentialDispatch): void {
    if (!dispatchSchema.check(dispatch)) throw new ConnectorError('invalid-input');
    // Durable per-ticket claim refuses replay even after the fixed rendezvous is
    // consumed. Never overwrite a pending/uncertain native invocation.
    atomicJson(directory, '.hotel-ticket-' + dispatch.ticket.ticket.id, {claimed: true}, true);
    atomicJson(directory, dispatchName, dispatch, true);
}
export function takeDispatch(directory: string, provider: string): CredentialDispatch {
    const value = readJson(directory, dispatchName);
    if (!dispatchSchema.check(value) || value.ticket.provider !== provider || value.ticket.expiresAt <= Date.now()) throw new ConnectorError('effect-unknown');
    // Worker is already protected by the unchanged native profile lock. A
    // second claim additionally fails closed for direct/duplicate worker runs.
    atomicJson(directory, '.hotel-worker-ticket-' + value.ticket.ticket.id, {claimed: true}, true);
    fs.unlinkSync(path.join(directory, dispatchName)); syncDirectory(directory);
    return value;
}
export function abandonDispatch(directory: string, dispatch: CredentialDispatch): void {
    const current = readJson(directory, dispatchName);
    if (canonical(current) === canonical(dispatch)) { fs.unlinkSync(path.join(directory, dispatchName)); syncDirectory(directory); }
    // Ticket claims and suppression are intentionally preserved.
}
const receiptName = (ticket: CredentialTicket) => '.hotel-receipt-' + ticket.ticket.id + '.json';
export function writeSubmissionReceipt(directory: string, ticket: CredentialTicket, receipt: SubmissionReceipt): void {
    if (!ticketSchema.check(ticket) || !receiptSchema.check(receipt) || receipt.ticketId !== ticket.ticket.id || canonical(receipt.owner) !== canonical(ticket.owner) || receipt.actionId !== ticket.actionId || receipt.provider !== ticket.provider) throw new ConnectorError('receipt-invalid');
    atomicJson(directory, receiptName(ticket), receipt, true);
}
export async function receiptAccess(directory: string, pinDirectory: string): Promise<ReceiptAccess> {
    const pin = await readWorkerPin(pinDirectory);
    return {workerKeyId: pin.local.keyId, connectorKeyId: pin.peer.keyId,
        take: async ticket => {
            if (!ticketSchema.check(ticket)) throw new ConnectorError('receipt-invalid');
            // Atomic durable exclusive claim BEFORE reading. Malformed/missing
            // receipts burn consumption too; no reload can turn them into retries.
            try { atomicJson(directory, receiptName(ticket) + '.consumed', {consumed: true}, true); }
            catch { throw new ConnectorError('receipt-invalid'); }
            return readJson(directory, receiptName(ticket));
        },
        verify: async receipt => {
            const current = await readWorkerPin(pinDirectory);
            if (canonical(current) !== canonical(pin)) return false;
            return receiptSchema.check(receipt) && await verify(pin.local, 'receipt', unsigned(receipt), receipt.signature);
        }};
}
