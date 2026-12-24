// Private device-root records of the joint device writer (joint.ts). None of these records
// holds a secret: names, roles and sha256 digests only.
import fs from 'node:fs';
import path from 'node:path';
import {createHash, randomBytes} from 'node:crypto';
import {exactKeys} from '../protocol.js';
import {validExtensionRelative} from '../install.js';
import {DeviceError, type DeviceReason} from './errors.js';
import {extensionFileName} from './release.js';

/** `release.json`: the committed device inventory, written last by each transaction. */
export const releaseFile = 'release.json';
/** `device-transaction.json`, the removed writer's journal (no caller since the pre-joint writer's removal; it stays until the next worker release because the signed worker bundle still emits it). */
export const journalFile = 'device-transaction.json';
/** Persists through empty mirrors; only an explicit release clears it. */
export const ownerFile = 'hotel-owner.json';
/** The flight connection configuration (N5a codec) inside the extension. */
export const flightBridgeFile = 'flight-bridge.json';
/** The flight lane ports (flight/lanes-config.ts), the other flight-config file. */
export {flightLanesFile} from '../flight/lanes-config.js';
/** The pre-unification Flights files (no caller since the pre-joint writer's removal; it stays until the next worker release because the signed worker bundle still emits it). */
export const legacyFileNames = Object.freeze(['config.js', 'manifest.json', 'reload.html', 'reload.js', 'worker.js']);

export const roles = ['release', 'flight-config', 'hotel-config', 'transient'] as const;
export type Role = typeof roles[number];
export interface Entry {name: string; sha256: string; role: Role}
export interface DeviceInventory {version: 1; release: string; build: string; extensionId: string; extensionDirectory: string; files: Entry[]}

const digest = /^[a-f0-9]{64}$/;
const transactionId = /^[a-f0-9]{32}$/;
const releaseVersion = /^\d+(?:\.\d+){0,3}$/;
const extensionIdPattern = /^[a-p]{32}$/;
export const recordLimit = 65536;

export const sha256 = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex');
export const newTransactionId = () => randomBytes(16).toString('hex');
export const exists = (file: string) => !!fs.lstatSync(file, {throwIfNoEntry: false});

/** An owned regular non-link file at exact 0600, bounded. */
export function readPrivate(file: string, limit: number, reason: DeviceReason = 'state-invalid'): Buffer {
  let fd: number | undefined;
  try {
    if (fs.lstatSync(file).isSymbolicLink()) throw Error();
    fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0));
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size > limit || (process.getuid && stat.uid !== process.getuid()) || (stat.mode & 0o7777) !== 0o600) throw Error();
    return fs.readFileSync(fd);
  } catch { throw new DeviceError(reason); }
  finally { if (fd !== undefined) fs.closeSync(fd); }
}
/** An owned real directory at exact 0700, optionally created. */
export function privateDirectory(directory: string, create = false, reason: DeviceReason = 'state-invalid'): void {
  if (create && !exists(directory)) { fs.mkdirSync(directory, {mode: 0o700}); fs.chmodSync(directory, 0o700); }
  const stat = fs.lstatSync(directory, {throwIfNoEntry: false});
  if (!stat || !stat.isDirectory() || stat.isSymbolicLink() || (process.getuid && stat.uid !== process.getuid()) || (stat.mode & 0o7777) !== 0o700) throw new DeviceError(reason);
}
export function syncDirectory(directory: string): void {
  const fd = fs.openSync(directory, fs.constants.O_RDONLY);
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}
/** Create a new private file (never replaces), flushed. */
export function createPrivate(file: string, bytes: Buffer | string): void {
  const fd = fs.openSync(file, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | (fs.constants.O_NOFOLLOW ?? 0), 0o600);
  try { fs.writeFileSync(fd, bytes); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}
/** Atomic private replacement through `.<name>.<hex16>` in the same directory. */
export function replacePrivate(file: string, bytes: Buffer | string): void {
  const existing = fs.lstatSync(file, {throwIfNoEntry: false});
  if (existing && (!existing.isFile() || existing.isSymbolicLink())) throw new DeviceError('state-invalid');
  const temp = path.join(path.dirname(file), '.' + path.basename(file) + '.' + randomBytes(8).toString('hex'));
  try { createPrivate(temp, bytes); fs.renameSync(temp, file); syncDirectory(path.dirname(file)); }
  finally { fs.rmSync(temp, {force: true}); }
}
/** Extension writes keep the shared `.<name>.install-<hex16>` temp shape (install.ts). */
export const extensionWriteTemp = /^\.[a-z0-9][a-z0-9._-]{0,63}\.install-[a-f0-9]{16}$/;
export function writeExtensionFile(file: string, bytes: Buffer): void {
  const existing = fs.lstatSync(file, {throwIfNoEntry: false});
  if (existing && (!existing.isFile() || existing.isSymbolicLink())) throw new DeviceError('altered');
  const temp = path.join(path.dirname(file), '.' + path.basename(file) + '.install-' + randomBytes(8).toString('hex'));
  try { createPrivate(temp, bytes); fs.renameSync(temp, file); }
  finally { fs.rmSync(temp, {force: true}); }
}
/** The removed writer's root-level temps (no caller since the pre-joint writer's removal; it stays until the next worker release because the signed worker bundle still emits it). */
export const rootTemps = [
  new RegExp('^\\.(?:' + [releaseFile, journalFile, ownerFile, 'connection.json'].map(name => name.replace(/\./g, '\\.')).join('|') + ')\\.[a-f0-9]{16}$'),
  /^device-transaction\.new-[a-f0-9]{16}$/,
];

export function validEntries(value: unknown, limit = 128): value is Entry[] {
  if (!Array.isArray(value) || value.length > limit) return false;
  return value.every((entry, index) => exactKeys(entry, ['name', 'sha256', 'role']) && typeof entry.name === 'string' && extensionFileName.test(entry.name) &&
    typeof entry.sha256 === 'string' && digest.test(entry.sha256) && roles.includes(entry.role as Role) &&
    (index === 0 || (value[index - 1] as Entry).name < entry.name));
}
const validRelease = (value: unknown) => typeof value === 'string' && releaseVersion.test(value) && value.length <= 32;
const validIdentity = (value: Record<string, unknown>) => typeof value.extensionId === 'string' && extensionIdPattern.test(value.extensionId) &&
  typeof value.extensionDirectory === 'string' && validExtensionRelative(value.extensionDirectory);
function parse(bytes: Buffer): unknown { try { return JSON.parse(bytes.toString('utf8')); } catch { return undefined; } }
export const encode = (value: unknown) => JSON.stringify(value) + '\n';

export function validInventory(value: unknown): value is DeviceInventory {
  return exactKeys(value, ['version', 'release', 'build', 'extensionId', 'extensionDirectory', 'files']) && value.version === 1 &&
    validRelease(value.release) && typeof value.build === 'string' && digest.test(value.build) && validIdentity(value) && validEntries(value.files);
}
export function readInventory(root: string): DeviceInventory | undefined {
  const file = path.join(root, releaseFile);
  if (!exists(file)) return undefined;
  const value = parse(readPrivate(file, recordLimit, 'altered'));
  if (!validInventory(value)) throw new DeviceError('altered');
  return value;
}

export const validOwner = (owner: unknown): owner is string | null => owner === null || typeof owner === 'string' && transactionId.test(owner);
export function readOwner(root: string): string | null {
  const file = path.join(root, ownerFile);
  if (!exists(file)) return null;
  const value = parse(readPrivate(file, 1024));
  if (!exactKeys(value, ['version', 'owner']) || value.version !== 1 || !validOwner(value.owner)) throw new DeviceError('state-invalid');
  return value.owner;
}
