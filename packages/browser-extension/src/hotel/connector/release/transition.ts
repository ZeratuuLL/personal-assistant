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
 */
import fs from 'node:fs';
import path from 'node:path';
import {createHash, randomBytes} from 'node:crypto';
import * as s from '../schema.js';
import {ReleaseError} from './errors.js';

export const transitionMarkerName = 'hotels-connector-transition.json';
export const transitionMarkerLimit = 4096;
/** Installer phases in order. A first-install root appears atomically already in
 * `prepared` (marker, v2 record and empty extension directory together). */
export const installPhases = ['prepared', 'release-writing', 'release-written',
    'discovery-publishing', 'discovery-published', 'protecting', 'protected', 'complete'] as const;
/** Reserved for the reviewed rollback (N9a-7); no writer exists in N9a-3. */
export const rollbackPhases = ['rollback-prepared', 'rollback-restoring', 'rollback-restored'] as const;
export type InstallPhase = typeof installPhases[number];
export type RollbackPhase = typeof rollbackPhases[number];
export type InstallMode = 'upgrade' | 'first-install';

const release = s.text(32, 1, /^\d+(?:\.\d+){0,3}$/);
const target = s.object({release, build: s.digest});
const common = {version: s.literal(1), transaction: s.id, sequence: s.integer(1, 2 ** 31 - 1), target, extensionId: s.text(32, 32, /^[a-p]{32}$/), connectionDigest: s.digest};
const installSchema = s.object({...common, kind: s.literal('install'), mode: s.enumeration(['upgrade', 'first-install']), phase: s.enumeration([...installPhases])});
const rollbackSchema = s.object({...common, kind: s.literal('rollback'), mode: s.literal('rollback'), phase: s.enumeration([...rollbackPhases])});
export type InstallTransition = s.Infer<typeof installSchema>;
export type RollbackTransition = s.Infer<typeof rollbackSchema>;
export type Transition = InstallTransition | RollbackTransition;

export function validTransition(value: unknown): value is Transition {
    return installSchema.check(value) || rollbackSchema.check(value);
}
export function phaseIndex(phase: InstallPhase): number { return installPhases.indexOf(phase); }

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
        if (!opened.isFile() || opened.size > transitionMarkerLimit || (process.getuid && opened.uid !== process.getuid()) || (opened.mode & 0o777) !== 0o600) throw Error();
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
/** Remove marker temp files left by an interrupted write (exact own pattern only). */
export function removeTransitionTemps(root: string): void {
    for (const name of fs.readdirSync(root)) if (tempPattern.test(name)) {
        const stat = fs.lstatSync(path.join(root, name));
        if (stat.isFile() && !stat.isSymbolicLink()) fs.unlinkSync(path.join(root, name));
    }
}
export function newTransaction(): string { return randomBytes(16).toString('hex'); }
export function fileDigest(file: string): string { return createHash('sha256').update(fs.readFileSync(file)).digest('hex'); }
