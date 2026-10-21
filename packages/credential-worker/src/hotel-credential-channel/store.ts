import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {randomBytes} from 'node:crypto';
import {privateRead} from '../../../browser-extension/src/install.js';
import {ConnectorError} from '../../../browser-extension/src/hotel/connector/transport/wire.js';
import {canonical, documentSchema, localSchema, pinSchema, receiptSchema, ticketSchema, validIdentity, validLocalIdentity, type IdentityStore} from '../../../browser-extension/src/hotel/connector/credentials/crypto.js';
import * as s from '../../../browser-extension/src/hotel/connector/schema.js';
import type {CredentialTicket, EndpointPin, SubmissionReceipt} from '../../../browser-extension/src/hotel/connector/pairing.js';
import type {ReceiptAccess} from '../../../hotel-harness/src/connector/receipts.js';

export const workerIdentityDirectory = () => path.join(os.homedir(), 'Library', 'Application Support', 'Personal Assistant', 'hotel-credential-worker');
const dispatchSchema = s.object({version: s.literal(1), ticket: ticketSchema, document: documentSchema});
export type CredentialDispatch = s.Infer<typeof dispatchSchema>;
const dispatchName = '.hotel-credential-dispatch.json';
/** The parent is pre-existing device-private state, never created by recovery.
 * Fixtures use private OS temp directories. Ancestors must not be symlinks. */
function privateDirectory(directory: string): void {
    if (!path.isAbsolute(directory) || path.resolve(directory) !== directory) throw new ConnectorError('access-denied');
    const real = fs.realpathSync(directory);
    if (real !== directory && !(directory.startsWith('/var/') && real === '/private' + directory) && !(directory.startsWith('/tmp/') && real === '/private' + directory)) throw new ConnectorError('access-denied');
    const st = fs.lstatSync(directory);
    if (!st.isDirectory() || st.isSymbolicLink() || st.uid !== process.getuid?.() || (st.mode & 0o077)) throw new ConnectorError('access-denied');
    // Never store private state in any checkout (including linked worktrees).
    for (let p = directory; p !== path.dirname(p); p = path.dirname(p)) if (fs.existsSync(path.join(p, '.git'))) throw new ConnectorError('access-denied');
}
function syncDirectory(directory: string): void { const fd = fs.openSync(directory, 'r'); try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); } }
// Darwin fcntl.h: open(2) atomically acquires this advisory lock before it
// returns. The descriptor owns the kernel lock, so close/exit/SIGKILL releases
// it without a lock file, helper process, lease or stale-owner heuristic.
const darwinExclusiveOpen = 0x00000020;
export async function withWorkerIdentityLock<T>(directory: string, work: (assertHeld: () => void) => Promise<T>): Promise<T> {
    privateDirectory(directory);
    if (process.platform !== 'darwin') throw new ConnectorError('access-denied');
    let descriptor: number | undefined;
    try {
        descriptor = fs.openSync(directory, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY |
            fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK | darwinExclusiveOpen);
        const opened = fs.fstatSync(descriptor);
        if (!opened.isDirectory() || opened.uid !== process.getuid?.() || (opened.mode & 0o777) !== 0o700) throw new ConnectorError('access-denied');
        const assertHeld = () => {
            if (descriptor === undefined) throw new ConnectorError('access-denied');
            try {
                const held = fs.fstatSync(descriptor), current = fs.lstatSync(directory);
                if (!held.isDirectory() || !current.isDirectory() || current.isSymbolicLink() || held.dev !== current.dev || held.ino !== current.ino ||
                    held.uid !== process.getuid?.() || current.uid !== process.getuid?.() || (held.mode & 0o777) !== 0o700 || (current.mode & 0o777) !== 0o700) throw Error();
            } catch { throw new ConnectorError('access-denied'); }
        };
        assertHeld(); const value = await work(assertHeld); assertHeld(); return value;
    } catch (error) {
        if (error instanceof ConnectorError) throw error;
        throw new ConnectorError('access-denied');
    } finally {
        if (descriptor !== undefined) fs.closeSync(descriptor);
    }
}
function readJson(directory: string, name: string): unknown {
    privateDirectory(directory);
    try { return JSON.parse(privateRead(path.join(directory, name), 65536)); }
    catch (error) { if (!fs.existsSync(path.join(directory, name)) && !fs.lstatSync(path.join(directory, name), {throwIfNoEntry: false})) return undefined; throw new ConnectorError('access-denied'); }
}
function atomicJson(directory: string, name: string, value: unknown, once = false): void {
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
/** A deliberate first install retires a different installation's worker state.
 * A matching valid identity is retained so a partially completed installation
 * can resume with the same key. Unsafe or malformed state is never repaired. */
export async function prepareWorkerFirstInstall(directory: string, installationId: string, assertHeld: () => void): Promise<void> {
    if (!s.installationId.check(installationId)) throw new ConnectorError('invalid-input');
    assertHeld();
    const existing = readJson(directory, 'identity.json'), pin = readJson(directory, 'pin.json');
    if (existing !== undefined && (!localSchema.check(existing) || existing.identity.role !== 'signed-worker' || !await validLocalIdentity(existing))) throw new ConnectorError('pin-mismatch');
    if (pin !== undefined && (!pinSchema.check(pin) || pin.local.role !== 'signed-worker' || pin.peer.role !== 'connector' ||
        pin.local.installationId !== pin.peer.installationId || !await validIdentity(pin.local) || !await validIdentity(pin.peer) ||
        (existing !== undefined && canonical(pin.local) !== canonical(existing.identity)))) throw new ConnectorError('pin-mismatch');
    assertHeld();
    if (existing !== undefined && existing.identity.installationId === installationId) return;
    if (existing === undefined && pin !== undefined && pin.local.installationId === installationId) throw new ConnectorError('pin-mismatch');
    privateDirectory(directory);
    const names = ['pin.json', 'identity.json'] as const;
    const present = names.filter(name => {
        const stat = fs.lstatSync(path.join(directory, name), {throwIfNoEntry: false});
        if (!stat) return false;
        if (!stat.isFile() || stat.isSymbolicLink() || stat.uid !== process.getuid?.() || (stat.mode & 0o777) !== 0o600) throw new ConnectorError('access-denied');
        return true;
    });
    assertHeld();
    for (const name of present) fs.unlinkSync(path.join(directory, name));
    if (present.length) syncDirectory(directory);
}
async function readWorkerPin(directory: string): Promise<EndpointPin> {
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
/** The harness's durable receipt reader. Reading the worker pin first keeps an unpaired worker from
 * reaching an attempt reservation (`pairing-required`/`pin-mismatch`). */
export async function receiptAccess(directory: string, pinDirectory: string): Promise<ReceiptAccess> {
    await readWorkerPin(pinDirectory);
    return {
        take: async ticket => {
            if (!ticketSchema.check(ticket)) throw new ConnectorError('receipt-invalid');
            // Atomic durable exclusive claim BEFORE reading. Malformed/missing
            // receipts burn consumption too; no reload can turn them into retries.
            try { atomicJson(directory, receiptName(ticket) + '.consumed', {consumed: true}, true); }
            catch { throw new ConnectorError('receipt-invalid'); }
            return readJson(directory, receiptName(ticket));
        }};
}
