/** Clause 16 / Ruling 5 Q7 extension protection, applied to the installed extension
 * directory and its files only. The connection root, connection.json, the sidecar,
 * the transition marker and all mutable state keep their exact private modes.
 *
 * Permitted extension tree states (disposition N9a-3-1):
 * - writable:  directory 0700, every file 0600;
 * - partial:   directory 0700, every file 0600 or 0400 (an interrupted protect/unprotect);
 * - protected: directory 0500, every file 0400.
 * A 0500 directory holding any non-0400 file (for example 0500/0600) is never produced
 * by this module and is refused, as N9a-6 guards must refuse it. */
import fs from 'node:fs';
import path from 'node:path';
import {ReleaseError} from './errors.js';

export const writableDirectoryMode = 0o700, protectedDirectoryMode = 0o500, writableFileMode = 0o600, protectedFileMode = 0o400;
export const maxExtensionFileBytes = 2 * 1024 * 1024;
export type ExtensionTreeState = 'writable' | 'partial' | 'protected';
export interface ExtensionTree {state: ExtensionTreeState; directoryMode: number; files: Map<string, number>}
/** Test-only interruption point, invoked after each completed mode change. */
export type Boundary = (name: string) => void;

const uid = () => process.getuid?.();
/** Exact modes include special bits: 01500, 04400 and similar are refused (and every
 * chmod here writes the exact value, clearing them). The shared install.ts predicate keeps
 * its `0o777` convention unchanged. */
const permission = (stat: fs.Stats) => stat.mode & 0o7777;

/** N9a's own reader for 1.0 extension files: owned regular file, no symlink, exact 0400
 * (protected) or exact 0600 (writable), bounded. Legacy `privateRead` keeps exact 0600. */
export function readExtensionFile(file: string, limit = maxExtensionFileBytes, modes: readonly number[] = [protectedFileMode, writableFileMode]): Buffer {
    let fd: number | undefined;
    try {
        if (fs.lstatSync(file).isSymbolicLink()) throw new ReleaseError('state-invalid');
        fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0));
        const stat = fs.fstatSync(fd);
        if (!stat.isFile() || stat.size > limit || (uid() !== undefined && stat.uid !== uid()) || !modes.includes(permission(stat))) throw new ReleaseError('state-invalid');
        return fs.readFileSync(fd);
    } catch (error) {
        if (error instanceof ReleaseError) throw error;
        throw new ReleaseError('state-invalid');
    } finally { if (fd !== undefined) fs.closeSync(fd); }
}

function ownedDirectory(directory: string): fs.Stats {
    const stat = fs.lstatSync(directory, {throwIfNoEntry: false});
    if (!stat) throw new ReleaseError('state-invalid');
    if (!stat.isDirectory() || stat.isSymbolicLink() || (uid() !== undefined && stat.uid !== uid())) throw new ReleaseError('state-invalid');
    return stat;
}

/** Classify the extension tree without changing it. Subdirectories, links, foreign
 * owners and any mode outside the permitted states are refused. */
export function inspectExtension(directory: string): ExtensionTree {
    const directoryMode = permission(ownedDirectory(directory));
    if (directoryMode !== writableDirectoryMode && directoryMode !== protectedDirectoryMode) throw new ReleaseError('state-invalid');
    const files = new Map<string, number>();
    for (const name of fs.readdirSync(directory).sort()) {
        const stat = fs.lstatSync(path.join(directory, name));
        if (!stat.isFile() || (uid() !== undefined && stat.uid !== uid())) throw new ReleaseError('state-invalid');
        const mode = permission(stat);
        if (mode !== writableFileMode && mode !== protectedFileMode) throw new ReleaseError('state-invalid');
        files.set(name, mode);
    }
    const modes = new Set(files.values());
    if (directoryMode === protectedDirectoryMode) {
        if (modes.has(writableFileMode)) throw new ReleaseError('state-invalid');
        return {state: 'protected', directoryMode, files};
    }
    return {state: modes.has(protectedFileMode) ? 'partial' : 'writable', directoryMode, files};
}

function chmodFile(file: string, mode: number): void {
    let fd: number | undefined;
    try {
        fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0));
        const stat = fs.fstatSync(fd);
        if (!stat.isFile() || (uid() !== undefined && stat.uid !== uid())) throw new ReleaseError('state-invalid');
        fs.fchmodSync(fd, mode);
    } catch (error) {
        if (error instanceof ReleaseError) throw error;
        throw new ReleaseError('state-invalid');
    } finally { if (fd !== undefined) fs.closeSync(fd); }
}
function chmodDirectory(directory: string, mode: number): void {
    ownedDirectory(directory);
    fs.chmodSync(directory, mode);
    if (permission(ownedDirectory(directory)) !== mode) throw new ReleaseError('state-invalid');
}

/** Files 0400 first, then the directory 0500. Every intermediate state is 0700 with
 * files 0600/0400; 0500/0600 never occurs. Idempotent on a protected tree. */
export function protectExtension(directory: string, boundary: Boundary = () => {}): void {
    const tree = inspectExtension(directory);
    if (tree.state === 'protected') return;
    for (const [name, mode] of tree.files) {
        if (mode === protectedFileMode) continue;
        chmodFile(path.join(directory, name), protectedFileMode);
        boundary('protect:file:' + name);
    }
    if (inspectExtension(directory).state !== 'partial' && tree.files.size) throw new ReleaseError('state-invalid');
    chmodDirectory(directory, protectedDirectoryMode);
    boundary('protect:directory');
    if (inspectExtension(directory).state !== 'protected') throw new ReleaseError('state-invalid');
}

/** The directory 0700 first, then files 0600. Every intermediate state is 0700 with
 * files 0600/0400; 0500/0600 never occurs. Idempotent on a writable tree. */
export function unprotectExtension(directory: string, boundary: Boundary = () => {}): void {
    const tree = inspectExtension(directory);
    if (tree.state === 'writable') return;
    if (tree.directoryMode !== writableDirectoryMode) {
        chmodDirectory(directory, writableDirectoryMode);
        boundary('unprotect:directory');
    }
    for (const [name, mode] of tree.files) {
        if (mode === writableFileMode) continue;
        chmodFile(path.join(directory, name), writableFileMode);
        boundary('unprotect:file:' + name);
    }
    if (inspectExtension(directory).state !== 'writable') throw new ReleaseError('state-invalid');
}
