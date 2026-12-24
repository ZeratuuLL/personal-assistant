/** Durable transition marker for one hotel connection root.
 *
 * File: `<root>/hotels-connector-transition.json`, exact 0600, written only by the
 * deliberate 1.0 installer (and later the reviewed rollback, N9a-7) by atomic
 * temp-file rename inside the root. Its name and temp names never match the legacy
 * `.extension-(staging|backup)-<hex16>` swap names.
 *
 * Consumers (N9a-6 participating-checkout guards, N9a-7 rollback) must:
 * - treat a present marker, in any phase including `complete`, as 1.0-managed state;
 * - fail closed on any marker that does not parse exactly (`readTransition` throws);
 * - also refuse when the authenticated sidecar exists, or when the extension tree is in
 *   any protected or partial mode, including 0500 with 0600 files (disposition N9a-3-1).
 *
 * A root whose marker is `identity-pending` (an explicit first-install in progress), or a
 * root holding no marker at all, is never a completed 1.0 installation: the installer
 * treats it as partial (resume in first-install mode, or refuse) and never as a new device.
 *
 * Rollback handoff (narrower option, review fix round 1): `ConnectorInstaller.begin`
 * rejects every rollback marker, including `rollback-restored`, with `transition-active`.
 * N9a-7 must define, and have reviewed, the conditions under which a restored root may
 * start a new install transaction; nothing in N9a-3 infers that permission from a phase.
 * Maintenance authorization is never inferred from any filesystem phase.
 *
 * Modes: these files require exact 0600 including special bits (`mode & 0o7777`), as do
 * the extension modes in modes.ts. The shared install.ts predicate keeps its `0o777`
 * convention unchanged.
 */
import fs from 'node:fs';
import path from 'node:path';
import {createHash, randomBytes} from 'node:crypto';
import * as s from '../schema.js';
import {ReleaseError} from './errors.js';
import {installationCapabilityFile, installationListenerFile} from '../credentials/installation-constants.js';
// Kept with its unused reader so the signed worker's module order stays byte-identical until its next release.
import {readPrivate} from '../../../device/state.js';
const privateRead = (file: string, limit = 32768) => readPrivate(file, limit).toString('utf8');

export const transitionMarkerName = 'hotels-connector-transition.json';
export const transitionMarkerLimit = 16384;
/** Installer phases in order. `identity-pending` occurs only in explicit first-install
 * mode: the root was created exclusively and holds an exclusively created marker, but
 * the v2 record may not be published yet. */
export const installPhases = ['identity-pending', 'prepared', 'release-writing', 'release-written',
    'discovery-publishing', 'discovery-published', 'protecting', 'protected', 'complete'] as const;
/** Reserved for the reviewed rollback (N9a-7); no writer exists in N9a-3. */
export const rollbackPhases = ['rollback-prepared', 'rollback-restoring', 'rollback-restored'] as const;
export type InstallPhase = typeof installPhases[number];
export type InstallMode = 'upgrade' | 'first-install';

const release = s.text(32, 1, /^\d+(?:\.\d+){0,3}$/);
const target = s.object({release, build: s.digest});
const port = s.integer(1024, 65535);
/** Exact installed file inventory: sorted unique names with sha256 of their bytes. */
const inventory = s.array(s.object({name: s.text(64, 1, /^[a-z0-9][a-z0-9._-]{0,63}$/), sha256: s.digest}), 128);
/** The publication identity a retry must reproduce exactly. */
const publication = s.object({installationId: s.installationId, generation: s.id, ordinaryPorts: s.array(port, 11, 8), connectorDigest: s.digest});
const common = {version: s.literal(1), transaction: s.id, sequence: s.integer(1, 2 ** 31 - 1), target,
    extensionId: s.nullable(s.text(32, 32, /^[a-p]{32}$/)), connectionDigest: s.nullable(s.digest),
    releaseInventory: s.nullable(inventory), configurationInventory: s.nullable(inventory), publication: s.nullable(publication)};
// Optional for existing markers. Present only while the two installation-only
// pairing files are planned, being written, live, or being removed. No secrets.
// Optional: on an upgrade, the previous completed transaction's configuration inventory
// (connector-transport.json etc.). Those files stay in place until this transaction
// publishes its own configuration, so a same-build or failed upgrade never strands the
// installed worker without its transport configuration. No secrets (names and digests).
const installSchema = s.object({...common, kind: s.literal('install'), mode: s.enumeration(['upgrade', 'first-install']), phase: s.enumeration([...installPhases]), pairingInventory: s.optional(inventory),
    retainedConfiguration: s.optional(inventory), device: s.optional(s.object({root: s.text(4096, 1), owner: s.id})),
    jointUpdate: s.optional(s.object({completion: s.digest, publication}))});
const rollbackSchema = s.object({...common, kind: s.literal('rollback'), mode: s.literal('rollback'), phase: s.enumeration([...rollbackPhases])});
export type InstallTransition = s.Infer<typeof installSchema>;
export type RollbackTransition = s.Infer<typeof rollbackSchema>;
export type Transition = InstallTransition | RollbackTransition;
export type Inventory = s.Infer<typeof inventory>;
export type Publication = s.Infer<typeof publication>;

function sortedUnique(value: Inventory | null): boolean {
    return value === null || value.every((entry, i) => i === 0 || value[i - 1]!.name < entry.name);
}
export function validTransition(value: unknown): value is Transition {
    if (installSchema.check(value)) {
        const index = installPhases.indexOf(value.phase);
        const identity = value.phase === 'identity-pending'
            ? value.mode === 'first-install' && (value.extensionId === null) === (value.connectionDigest === null)
            : value.extensionId !== null && value.connectionDigest !== null;
        const released = (value.releaseInventory !== null) === (index >= installPhases.indexOf('release-writing'));
        const published = (value.publication !== null) === (index >= installPhases.indexOf('discovery-publishing')) &&
            (value.configurationInventory !== null) === (value.publication !== null);
        const pairing = value.pairingInventory;
        const transient = pairing === undefined || (value.phase === 'release-written' && pairing.length === 2 && sortedUnique(pairing) &&
            pairing[0]!.name === installationCapabilityFile && pairing[1]!.name === installationListenerFile &&
            pairing.every(entry => !(value.releaseInventory ?? []).some(other => other.name === entry.name)));
        const retained = value.retainedConfiguration === undefined || (value.mode === 'upgrade' && sortedUnique(value.retainedConfiguration));
        const joint = value.jointUpdate === undefined || (value.mode === 'upgrade' && value.device !== undefined &&
            value.retainedConfiguration !== undefined && pairing === undefined &&
            new Set(value.jointUpdate.publication.ordinaryPorts).size === value.jointUpdate.publication.ordinaryPorts.length &&
            (value.publication === null || (value.publication.installationId === value.jointUpdate.publication.installationId &&
                value.publication.generation === value.jointUpdate.publication.generation &&
                (JSON.stringify(value.publication.ordinaryPorts) === JSON.stringify(value.jointUpdate.publication.ordinaryPorts) ||
                    // The joint migration: the eight earlier ports exactly, then one new listener per source.
                    value.jointUpdate.publication.ordinaryPorts.length === 8 && value.publication.ordinaryPorts.length === 11 &&
                    JSON.stringify(value.publication.ordinaryPorts.slice(0, 8)) === JSON.stringify(value.jointUpdate.publication.ordinaryPorts)))));
        return identity && released && published && transient && retained && joint && sortedUnique(value.releaseInventory) && sortedUnique(value.configurationInventory) &&
            (value.releaseInventory ?? []).every(entry => !(value.configurationInventory ?? []).some(other => other.name === entry.name));
    }
    return rollbackSchema.check(value) && value.extensionId !== null && value.connectionDigest !== null &&
        sortedUnique(value.releaseInventory) && sortedUnique(value.configurationInventory);
}

const tempPattern = /^\.hotels-connector-transition\.json\.[a-f0-9]{16}$/;
function markerFile(root: string): string { return path.join(root, transitionMarkerName); }

/** Read the marker. Returns undefined only when lstat proves it absent; any other
 * entry or content fails closed with `transition-invalid`. */
export function readTransition(root: string): Transition | undefined {
    const file = markerFile(root);
    let stat: fs.Stats | undefined;
    try { stat = fs.lstatSync(file, {throwIfNoEntry: false}); } catch { throw new ReleaseError('transition-invalid'); }
    if (!stat) return undefined;
    let fd: number | undefined;
    try {
        if (stat.isSymbolicLink()) throw Error();
        fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0));
        const opened = fs.fstatSync(fd);
        if (!opened.isFile() || opened.size > transitionMarkerLimit || (process.getuid && opened.uid !== process.getuid()) || (opened.mode & 0o7777) !== 0o600) throw Error();
        const value: unknown = JSON.parse(fs.readFileSync(fd, 'utf8'));
        if (!validTransition(value)) throw Error();
        return value;
    } catch { throw new ReleaseError('transition-invalid'); }
    finally { if (fd !== undefined) fs.closeSync(fd); }
}

/** Atomic, fsynced replacement of the marker; the root keeps its mode. */
export function writeTransition(root: string, value: Transition): void {
    if (!validTransition(value)) throw new ReleaseError('invalid-input');
    const file = markerFile(root);
    const existing = fs.lstatSync(file, {throwIfNoEntry: false});
    if (existing && (!existing.isFile() || existing.isSymbolicLink())) throw new ReleaseError('transition-invalid');
    const temp = path.join(root, '.' + transitionMarkerName + '.' + randomBytes(8).toString('hex'));
    let fd: number | undefined;
    try {
        fd = fs.openSync(temp, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | (fs.constants.O_NOFOLLOW ?? 0), 0o600);
        fs.writeFileSync(fd, JSON.stringify(value) + '\n'); fs.fsyncSync(fd); fs.closeSync(fd); fd = undefined;
        fs.renameSync(temp, file);
        const directory = fs.openSync(root, fs.constants.O_RDONLY);
        try { fs.fsyncSync(directory); } finally { fs.closeSync(directory); }
    } finally {
        if (fd !== undefined) fs.closeSync(fd);
        fs.rmSync(temp, {force: true});
    }
}
/** Exclusive creation (O_EXCL) of the first marker in a freshly created first-install root. */
export function createTransition(root: string, value: InstallTransition): void {
    if (!validTransition(value) || value.phase !== 'identity-pending') throw new ReleaseError('invalid-input');
    const file = markerFile(root);
    let fd: number | undefined;
    try {
        fd = fs.openSync(file, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | (fs.constants.O_NOFOLLOW ?? 0), 0o600);
        fs.writeFileSync(fd, JSON.stringify(value) + '\n'); fs.fsyncSync(fd);
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new ReleaseError('state-invalid');
        throw error;
    } finally { if (fd !== undefined) fs.closeSync(fd); }
    const directory = fs.openSync(root, fs.constants.O_RDONLY);
    try { fs.fsyncSync(directory); } finally { fs.closeSync(directory); }
}
/** Remove marker temp files left by an interrupted write (exact own pattern only). */
export function removeTransitionTemps(root: string): void {
    for (const name of fs.readdirSync(root)) if (tempPattern.test(name)) {
        const stat = fs.lstatSync(path.join(root, name));
        if (stat.isFile() && !stat.isSymbolicLink()) fs.unlinkSync(path.join(root, name));
    }
}
export function newTransaction(): string { return randomBytes(16).toString('hex'); }
export function fileDigest(file: string): string { return createHash('sha256').update(fs.readFileSync(file)).digest('hex'); }

/** The removed device-attachment journals' schemas. They are compiled into the signed worker,
 * so they stay byte-identical until its next release; nothing reads or writes these files. */
const attachmentSchema = s.object({version: s.literal(1), deviceRoot: s.text(4096, 1), workerRoot: s.text(4096, 1),
    deviceBackup: s.nullable(s.id),
    phase: s.enumeration(['prepared', 'rekeyed', 'complete']), target,
    connection: s.text(16384, 1), marker: installSchema, ordinaryPorts: s.array(port, 11, 8),
    files: s.array(s.object({name: s.text(128, 1, /^(?:extension\/)?[a-z0-9][a-z0-9._-]{0,63}$/), sha256: s.digest}), 128)});
const preparationSchema = s.object({version: s.literal(1), deviceRoot: s.text(4096, 1), owner: s.id, target, connectionDigest: s.digest, backup: s.nullable(s.id), snapshot: s.optional(attachmentSchema), previous: s.optional(s.digest)});
const restoreSchema = s.object({version: s.literal(1), attachment: s.digest,
    phase: s.enumeration(['prepared', 'hotel-restored', 'worker-restored', 'device-restored', 'complete']),
    deviceBefore: s.digest, deviceAfter: s.digest, next: s.optional(s.object({owner: s.id, target})),
    before: s.array(s.object({name: s.text(160, 1, /^(?:hotel\/(?:extension\/)?[a-z0-9][a-z0-9._-]{0,63}|worker\/(?:identity|pin)\.json)$/), sha256: s.digest}), 128)});
