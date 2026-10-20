/** 1.0 deliberate installer core (N9a-3). Used only by the deliberate installer
 * entrypoint (N9a-4); ordinary setup/search/auth never reach it.
 *
 * Modes (Ruling 5 Q2):
 * - `upgrade` never creates an identity, never writes `connection.json` (its sha256 is
 *   recorded in the marker and re-checked at every step) and touches no binding,
 *   suppression, route, settings or worker state.
 * - `first-install` creates the private v2 record only when lstat proves the connection
 *   root absent. The root is created with an exclusive mkdir (it fails if anything exists
 *   there) and receives an exclusively created `identity-pending` marker; the v2 record is
 *   then published by an exclusive link. A root with that marker, or with no marker, is
 *   partial: first-install resumes it (only when its contents are exactly its own) or
 *   refuses; upgrade refuses. Only one identity is ever published, and existing, empty,
 *   partial or malformed state is never treated as a new device.
 *
 * Recovery (Ruling 5 Q7, N9a-1 findings 2-4): the root is validated (real owned 0700
 * directory, never followed through a link) before any lock or cleanup; the extension
 * directory is mutated only in place and is never absent; no `.extension-staging-*` or
 * `.extension-backup-*` name is ever created (their presence is refused, never recovered);
 * every mutation runs under the caller's profile lock plus the shared crash-recoverable
 * `.extension-install-lock`, both released between steps so browser and human waits
 * (load/reload, pairing, build verification) happen without file locks. Each step is
 * idempotent from its marker phase.
 *
 * Ambiguous legacy install-lock recovery is deliberately manual. On
 * `install-lock-stale`, an operator must first confirm that no 0.3 command is running,
 * then remove the exact canonical or `.moved-*` entry named by the error. No 1.0 software
 * path removes an ownerless, empty-owner or corrupt-owner legacy lock because old writers
 * cannot be coordinated with safely. A racing 0.3 writer does not take the OS lock, so
 * 1.0 may unlink its in-flight extension atomic-write temp; that 0.3 writer then fails
 * loudly before rename, while the installed bytes remain unchanged.
 *
 * Integrity within a transaction: the marker persists the exact release inventory, the
 * configuration inventory and the publication identity (installation ID, generation,
 * ports, connector hello digest). Retries must reproduce them; configuration can never
 * name a release file; the connector hello must equal the transaction target; `protect`
 * and `complete` re-verify every installed byte against the inventories and `complete`
 * re-verifies the persisted discovery against the target.
 *
 * Deferred (N9a-2 and later integration): binding the supplied artifact files to their
 * build digest. Before admission is enabled, later nodes must verify the immutable
 * artifact bytes and inventory, the installed bytes, the registered configuration
 * exclusions and the authenticated loaded build (Q11).
 *
 * Phase order: [identity-pending →] prepared → release-writing → release-written →
 * discovery-publishing → discovery-published → protecting → protected → complete.
 * Pairing happens after `release-written`, using transient configuration recorded
 * under that marker. Then publish discovery/deliver transport configuration and
 * verify the loaded build through the 1.0 handshake (Q11), before admission.
 * Packaged load/reload verification happens before `protect`. */
import fs from 'node:fs';
import path from 'node:path';
import {createHash, generateKeyPairSync, randomBytes} from 'node:crypto';
import {ambiguousInstallLockEntry, atomicExtensionWrite, extensionId, inspectInstallLock, outsideCheckout, readDeviceConnection, readDeviceConnectionRecord, unusedPort, withInstallLock, type Connection} from '../../../install.js';
import {BridgeError} from '../../../errors.js';
import type {ConnectorHello, Discovery} from '../transport/wire.js';
import {installationCapabilityFile, installationListenerFile} from '../credentials/installation-constants.js';
import {listenerConfigSchema, validCapabilityConfig} from '../credentials/installation-wire.js';
import {ReleaseError, releaseError} from './errors.js';
import {inspectExtension, maxExtensionFileBytes, protectExtension, readExtensionFile, unprotectExtension, type Boundary} from './modes.js';
import {nativeConnectionCheck} from './native.js';
import {connectorSidecarName, removeSidecarTemps, selectOrdinaryPorts, signDiscovery, verifySidecar, writeSidecar} from './sidecar.js';
import {createTransition, fileDigest, newTransaction, readTransition, removeTransitionTemps, transitionMarkerName, validTransition, writeTransition,
    type InstallMode, type InstallPhase, type InstallTransition, type Inventory, type Publication} from './transition.js';
import {encodeTransportConfiguration, transportConfigurationFile} from '../runtime/configuration.js';

/** An immutable release: the shipped files (manifest.json without `key`, no config.js or
 * per-installation configuration) and its expected build digest. */
export interface ReleaseArtifact {release: string; build: string; files: ReadonlyMap<string, string>}
/** The browser-side transport configuration: the per-installation files delivered into
 * the extension directory after discovery. It must be deterministic for a given discovery
 * so retries reproduce the persisted inventory. */
export interface BrowserTransportConfiguration {
    files(input: {discovery: Discovery; connection: Connection}): ReadonlyMap<string, string>;
}
/** R-compose: the composed 1.0 worker's configuration, one JSON file
 * (`connector-transport.json`: `{enabled, discovery, token}`) that the worker reads at
 * runtime and ignores while absent. */
export const browserTransportConfiguration: BrowserTransportConfiguration = {
    files: ({discovery, connection}) => new Map([[transportConfigurationFile, encodeTransportConfiguration(discovery, connection.token)]]),
};
/** The caller's existing profile lock (for Hotels, `Sessions.locked`). */
export type ProfileLock = <T>(work: () => Promise<T>) => Promise<T>;
export interface InstallerOptions {
    root: string;
    mode: InstallMode;
    profileLock: ProfileLock;
    /** Test-only interruption point; invoked inside the locks after each durable change. */
    boundary?: Boundary;
}
export interface DiscoveryPublication {
    /** The connector's actual identity, obtained through the installation ingress (Q11). */
    installationId: string;
    /** Approved target metadata, not loaded-build evidence. After publication and
     * configuration delivery, verify the real 1.0 hello before admission (Q11). */
    connector: ConnectorHello;
    ordinaryPorts?: readonly number[];
    generation?: string;
}

const extensionName = 'extension';
const fileName = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const extensionWriteTemp = /^\.[a-z0-9][a-z0-9._-]{0,63}\.install-[a-f0-9]{16}$/;
const reservedNames = new Set(['config.js', 'manifest.json']);
const legacySwapName = /^\.extension-(?:staging|backup)-/;
const recordTemp = /^\.hotels-connector-first-install\.[a-f0-9]{16}$/;
const lockNames = /^\.extension-install-lock(?:\.(?:(?:new|moved)-)?[a-f0-9]{16})?$/;
const releasePattern = /^\d+(?:\.\d+){0,3}$/;
const digestPattern = /^[a-f0-9]{64}$/;
/** build-hotel.mjs's unsubstituted self-digest placeholder: never a release build. */
export const placeholderBuild = '0'.repeat(64);
/** Collision key for already ASCII-validated names. Only ASCII A-Z are lowered; Unicode
 * case folding and normalization are intentionally never used as filesystem semantics. */
export const nameKey = (name: string) => name.replace(/[A-Z]/g, value => value.toLowerCase());
const reservedKeys = new Set([...reservedNames].map(nameKey));
const sha256 = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex');

/** 0.3 `config.js` bytes, kept identical so the legacy configuration semantics survive for rollback. */
export function legacyConfiguration(connection: Pick<Connection, 'port' | 'token'>): string {
    return 'const BRIDGE = ' + JSON.stringify({url: 'ws://127.0.0.1:' + connection.port + '/browser', token: connection.token}) + ';\n';
}
/** The exact extension contents for a release and identity, manifest.json last. */
export function releaseContents(artifact: ReleaseArtifact, connection: Pick<Connection, 'port' | 'token' | 'publicKey'>): Map<string, string> {
    validArtifact(artifact);
    let manifest: Record<string, unknown>;
    try { manifest = JSON.parse(artifact.files.get('manifest.json')!) as Record<string, unknown>; } catch { throw new ReleaseError('invalid-input'); }
    if (manifest === null || typeof manifest !== 'object' || Array.isArray(manifest) || manifest.manifest_version !== 3 ||
        typeof manifest.name !== 'string' || !manifest.name.trim() || manifest.version !== artifact.release ||
        (Object.hasOwn(manifest, 'key') && manifest.key !== connection.publicKey)) throw new ReleaseError('invalid-input');
    const files = new Map<string, string>();
    for (const [name, contents] of artifact.files) if (name !== 'manifest.json') files.set(name, contents);
    files.set('config.js', legacyConfiguration(connection));
    files.set('manifest.json', JSON.stringify({...manifest, key: connection.publicKey}, null, 2) + '\n');
    return files;
}
function validArtifact(artifact: ReleaseArtifact): void {
    if (!artifact || typeof artifact.release !== 'string' || !releasePattern.test(artifact.release) || artifact.release.length > 32 ||
        typeof artifact.build !== 'string' || !digestPattern.test(artifact.build) || artifact.build === placeholderBuild || !(artifact.files instanceof Map) || !artifact.files.has('manifest.json') ||
        artifact.files.has('config.js') || artifact.files.size > 64) throw new ReleaseError('invalid-input');
    const keys = new Set<string>();
    for (const [name, contents] of artifact.files) {
        const key = nameKey(name);
        if (!fileName.test(name) || typeof contents !== 'string' || Buffer.byteLength(contents) > maxExtensionFileBytes || keys.has(key) ||
            (key === nameKey('config.js'))) throw new ReleaseError('invalid-input');
        keys.add(key);
    }
}
/** Refuse unsupported existing names and aliases before any write. */
function refuseAliases(extension: string, expected: Iterable<string>): void {
    const byKey = new Map([...expected].map(name => [nameKey(name), name]));
    const seen = new Set<string>();
    for (const name of fs.readdirSync(extension)) {
        if (!fileName.test(name)) throw new ReleaseError('extension-foreign-entry', name);
        const key = nameKey(name), wanted = byKey.get(key);
        if ((wanted !== undefined && wanted !== name) || seen.has(key)) throw new ReleaseError('state-invalid');
        seen.add(key);
    }
}
function inventoryOf(files: ReadonlyMap<string, string>): Inventory {
    return [...files].map(([name, contents]) => ({name, sha256: sha256(contents)})).sort((a, b) => a.name < b.name ? -1 : 1);
}
const sameJSON = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const helloDigest = (hello: ConnectorHello) => sha256(JSON.stringify([hello.release, hello.build, hello.protocol.major, hello.protocol.minor, hello.capabilities, hello.registryVersion]));

/** The existing root must be a real owned directory at exact 0700; links are never followed. */
function requireRoot(root: string): void {
    let stat: fs.Stats | undefined;
    try { stat = fs.lstatSync(root, {throwIfNoEntry: false}); } catch { throw new ReleaseError('state-invalid'); }
    if (!stat) throw new ReleaseError('setup-required');
    if (!stat.isDirectory() || stat.isSymbolicLink() || (process.getuid !== undefined && stat.uid !== process.getuid()) || (stat.mode & 0o7777) !== 0o700) throw new ReleaseError('state-invalid');
}
function ownedDirectory(file: string): boolean {
    const stat = fs.lstatSync(file, {throwIfNoEntry: false});
    return !!stat && stat.isDirectory() && !stat.isSymbolicLink() && (process.getuid === undefined || stat.uid === process.getuid());
}
function refuseLegacySwapNames(root: string): void {
    if (fs.readdirSync(root).some(name => legacySwapName.test(name))) throw new ReleaseError('state-invalid');
}
/** Every existing extension entry must have a portable lowercase ASCII name. The only
 * exception is an exact regular, non-link atomic-write temp. Validation runs first under
 * the OS lock; its returned cleanup runs only after a legacy lock is known not to be live
 * or ambiguous, and before the canonical lock is published or any installer work begins. */
function preflightExtensionNames(root: string): void | (() => void) {
    let extension: string, temps: Array<{name: string; dev: number; ino: number}>;
    try {
        extension = path.join(root, extensionName);
        const stat = fs.lstatSync(extension, {throwIfNoEntry: false});
        if (!stat) return;
        if (!stat.isDirectory() || stat.isSymbolicLink()) throw new ReleaseError('state-invalid');
        temps = [];
        for (const name of fs.readdirSync(extension)) {
            if (fileName.test(name)) continue;
            const file = path.join(extension, name), entry = fs.lstatSync(file);
            if (!extensionWriteTemp.test(name) || !entry.isFile() || entry.isSymbolicLink()) throw new ReleaseError('extension-foreign-entry', name);
            temps.push({name, dev: entry.dev, ino: entry.ino});
        }
    } catch (error) { if (error instanceof ReleaseError) throw error; throw new ReleaseError('state-invalid'); }
    if (!temps.length) return;
    return () => {
        try { for (const temp of temps) {
                const file = path.join(extension, temp.name), entry = fs.lstatSync(file, {throwIfNoEntry: false});
                if (!entry) continue;
                if (!entry.isFile() || entry.isSymbolicLink() || entry.dev !== temp.dev || entry.ino !== temp.ino) throw new ReleaseError('extension-foreign-entry', temp.name);
                fs.unlinkSync(file);
            }
        } catch (error) { if (error instanceof ReleaseError) throw error; throw new ReleaseError('state-invalid'); }
    };
}
function sameFile(file: string, contents: string): boolean {
    if (!fs.lstatSync(file, {throwIfNoEntry: false})) return false;
    return readExtensionFile(file).equals(Buffer.from(contents));
}
/** Every installed byte equals the persisted inventories; configuration entries may be
 * absent only when `partialConfiguration` (before or during their first delivery).
 * `retained` (the previous transaction's configuration, until this one publishes its own)
 * entries are optional and, when present, must carry exactly their recorded bytes or,
 * during publication, this transaction's configuration bytes. */
function verifyInstalled(extension: string, release: Inventory, configuration: Inventory | null, partialConfiguration: boolean, retained: Inventory = []): void {
    const entries = [...release, ...(configuration ?? [])];
    const expected = new Map(entries.map(entry => [nameKey(entry.name), {name: entry.name, digests: new Set([entry.sha256])}]));
    if (expected.size !== entries.length) throw new ReleaseError('verification-failed');
    const optional = new Set(partialConfiguration ? (configuration ?? []).map(entry => nameKey(entry.name)) : []);
    const releaseKeys = new Set(release.map(entry => nameKey(entry.name)));
    for (const entry of retained) {
        const key = nameKey(entry.name);
        if (releaseKeys.has(key)) continue; // the new release owns that name
        const known = expected.get(key);
        if (known && known.name !== entry.name) throw new ReleaseError('verification-failed');
        if (known) known.digests.add(entry.sha256); else { expected.set(key, {name: entry.name, digests: new Set([entry.sha256])}); optional.add(key); }
    }
    const present = new Set<string>();
    for (const name of fs.readdirSync(extension)) {
        if (!fileName.test(name)) throw new ReleaseError('verification-failed');
        const key = nameKey(name), entry = expected.get(key);
        if (!entry || entry.name !== name || present.has(key) || !entry.digests.has(sha256(readExtensionFile(path.join(extension, name))))) throw new ReleaseError('verification-failed');
        present.add(key);
    }
    for (const key of expected.keys()) if (!present.has(key) && !optional.has(key)) throw new ReleaseError('verification-failed');
}

/** Ambiguous legacy lock state surfaces as its own fixed, actionable code. */
function lockAware(root: string, error: unknown): ReleaseError {
    const staleEntry = ambiguousInstallLockEntry(error);
    if (staleEntry !== undefined) return new ReleaseError('install-lock-stale', staleEntry);
    if (error instanceof BridgeError && error.code === 'BRIDGE_STATE_INVALID') {
        try { if (inspectInstallLock(root).kind === 'ambiguous') return new ReleaseError('install-lock-stale', path.join(root, '.extension-install-lock')); } catch { /* fall through */ }
    }
    return releaseError(error);
}
/** A candidate v2 identity, generated exactly as the shared installer does. */
async function candidateIdentity(): Promise<Connection> {
    const key = generateKeyPairSync('rsa', {modulusLength: 2048, publicKeyEncoding: {type: 'spki', format: 'der'}, privateKeyEncoding: {type: 'pkcs8', format: 'der'}});
    const publicKey = key.publicKey.toString('base64'); key.privateKey.fill(0);
    return {version: 2, token: randomBytes(32).toString('hex'), port: await unusedPort(), publicKey, extensionId: extensionId(publicKey), extensionDirectory: extensionName};
}

export class ConnectorInstaller {
    private constructor(private readonly options: InstallerOptions, private marker: InstallTransition) {}
    get phase(): InstallPhase { return this.marker.phase; }
    get transaction(): string { return this.marker.transaction; }
    get transition(): InstallTransition { return structuredClone(this.marker); }
    /** Authenticated ingress binds the exact pre-provisioning marker bytes. */
    get transitionDigest(): string { return sha256(JSON.stringify(this.marker) + '\n'); }
    private get boundary(): Boundary { return this.options.boundary ?? (() => {}); }

    /** Start a transaction, or resume the root's unfinished one for the same mode and target. */
    static async begin(options: InstallerOptions, target: {release: string; build: string}): Promise<ConnectorInstaller> {
        if (!options || typeof options.root !== 'string' || !path.isAbsolute(options.root) || !['upgrade', 'first-install'].includes(options.mode) || typeof options.profileLock !== 'function' ||
            !target || typeof target.release !== 'string' || !releasePattern.test(target.release) || target.release.length > 32 ||
            typeof target.build !== 'string' || !digestPattern.test(target.build) || target.build === placeholderBuild) throw new ReleaseError('invalid-input');
        const boundary = options.boundary ?? (() => {});
        const candidate = options.mode === 'first-install' ? await candidateIdentity() : undefined;
        try {
            return await options.profileLock(async () => {
                const root = options.root;
                outsideCheckout(root);
                let stat: fs.Stats | undefined;
                try { stat = fs.lstatSync(root, {throwIfNoEntry: false}); } catch { throw new ReleaseError('state-invalid'); }
                if (!stat) {
                    // Absence proven by lstat: only explicit first-install may create an identity.
                    if (options.mode !== 'first-install') throw new ReleaseError('setup-required');
                    if (!ownedDirectory(path.dirname(root))) throw new ReleaseError('setup-required');
                    try { fs.mkdirSync(root, {mode: 0o700}); } catch (error) {
                        const code = (error as NodeJS.ErrnoException).code;
                        throw new ReleaseError(code === 'EEXIST' ? 'state-invalid' : code === 'ENOENT' ? 'setup-required' : 'state-invalid');
                    }
                    fs.chmodSync(root, 0o700);
                    boundary('first-install:root-created');
                    requireRoot(root);
                    return withInstallLock(root, () => {
                        if (fs.readdirSync(root).some(name => !lockNames.test(name))) throw new ReleaseError('state-invalid');
                        const marker: InstallTransition = {version: 1, kind: 'install', mode: 'first-install', transaction: newTransaction(), sequence: 1,
                            phase: 'identity-pending', target: {release: target.release, build: target.build}, extensionId: null, connectionDigest: null,
                            releaseInventory: null, configurationInventory: null, publication: null};
                        createTransition(root, marker); boundary('marker:identity-pending');
                        const installer = new ConnectorInstaller(options, marker);
                        installer.publishIdentity(candidate!);
                        return installer;
                    }, () => preflightExtensionNames(root));
                }
                requireRoot(root);
                return withInstallLock(root, () => {
                    removeTransitionTemps(root); removeSidecarTemps(root);
                    const existing = readTransition(root);
                    // Rollback markers (any phase) belong to N9a-7's reviewed handoff.
                    if (existing && existing.kind !== 'install') throw new ReleaseError('transition-active');
                    if (existing && existing.phase !== 'complete') {
                        // Resume only the same deliberate transaction shape; never adopt a foreign one.
                        if (existing.mode !== options.mode || existing.target.release !== target.release || existing.target.build !== target.build) throw new ReleaseError('transition-active');
                        const installer = new ConnectorInstaller(options, existing);
                        if (existing.phase === 'identity-pending') installer.publishIdentity(candidate!);
                        else { installer.validate(); installer.clearPairing(boundary); }
                        return installer;
                    }
                    // An existing root without an unfinished first-install marker is never a new device.
                    // A valid record (0.3 or completed 1.0) is an installation; anything else is partial.
                    if (options.mode === 'first-install') {
                        try { readDeviceConnection(root); } catch { throw new ReleaseError('state-invalid'); }
                        throw new ReleaseError('installation-present');
                    }
                    const connection = ConnectorInstaller.upgradeSource(root);
                    // The completed transaction's configuration stays installed until this one publishes its own.
                    const retained = existing?.phase === 'complete' && existing.configurationInventory?.length ? {retainedConfiguration: structuredClone(existing.configurationInventory)} : {};
                    const marker: InstallTransition = {version: 1, kind: 'install', mode: 'upgrade', transaction: newTransaction(), sequence: 1,
                        phase: 'prepared', target: {release: target.release, build: target.build}, extensionId: connection.extensionId,
                        connectionDigest: fileDigest(path.join(root, 'connection.json')), releaseInventory: null, configurationInventory: null, publication: null, ...retained};
                    writeTransition(root, marker); boundary('marker:prepared');
                    return new ConnectorInstaller(options, marker);
                }, () => preflightExtensionNames(root));
            });
        } catch (error) { throw lockAware(options.root, error); }
    }

    /** Upgrade preconditions: an intact v2 record, an extension directory in a permitted
     * mode whose manifest carries the record's key, native-decodable state and no legacy swap names. */
    private static upgradeSource(root: string): Connection {
        let connection: Connection;
        try { connection = readDeviceConnection(root); } catch (error) { throw releaseError(error); }
        if (connection.extensionDirectory !== extensionName) throw new ReleaseError('state-invalid');
        refuseLegacySwapNames(root);
        if (!nativeConnectionCheck(root).ok) throw new ReleaseError('state-invalid');
        const extension = path.join(root, extensionName);
        inspectExtension(extension);
        let manifest: Record<string, unknown>;
        try { manifest = JSON.parse(readExtensionFile(path.join(extension, 'manifest.json')).toString('utf8')) as Record<string, unknown>; } catch { throw new ReleaseError('state-invalid'); }
        if (!manifest || manifest.key !== connection.publicKey) throw new ReleaseError('state-invalid');
        return connection;
    }

    /** First-install, inside the locks, from `identity-pending`: the root must hold only
     * this transaction's own entries. Publish exactly one v2 record by exclusive link and
     * advance to `prepared`. Anything foreign refuses without change. */
    private publishIdentity(candidate: Connection): void {
        const root = this.options.root, boundary = this.boundary;
        const disk = readTransition(root);
        if (!disk || disk.kind !== 'install' || !sameJSON(this.marker, disk) || this.marker.phase !== 'identity-pending') throw new ReleaseError('transition-active');
        const record = path.join(root, 'connection.json'), extension = path.join(root, extensionName);
        for (const name of fs.readdirSync(root)) {
            if (name === transitionMarkerName || lockNames.test(name) || recordTemp.test(name) || name === extensionName) continue;
            if (name === 'connection.json' && this.marker.connectionDigest !== null) continue;
            throw new ReleaseError('state-invalid');
        }
        if (fs.lstatSync(extension, {throwIfNoEntry: false})) {
            const tree = inspectExtension(extension);
            if (tree.directoryMode !== 0o700 || tree.files.size) throw new ReleaseError('state-invalid');
        }
        const published = fs.lstatSync(record, {throwIfNoEntry: false});
        if (published) {
            // Only the record this transaction planned (digest persisted before linking) is adopted.
            if (!published.isFile() || published.isSymbolicLink() || fileDigest(record) !== this.marker.connectionDigest) throw new ReleaseError('state-invalid');
        } else {
            let planned = candidate;
            for (const name of fs.readdirSync(root)) if (recordTemp.test(name)) {
                const file = path.join(root, name);
                if (this.marker.connectionDigest !== null && fileDigest(file) === this.marker.connectionDigest) {
                    try { planned = JSON.parse(fs.readFileSync(file, 'utf8')) as Connection; } catch { /* regenerate below */ }
                }
            }
            const bytes = JSON.stringify(planned) + '\n';
            if (this.marker.connectionDigest !== sha256(bytes)) {
                this.marker = {...this.marker, sequence: this.marker.sequence + 1, extensionId: planned.extensionId, connectionDigest: sha256(bytes)};
                writeTransition(root, this.marker); boundary('marker:identity-planned');
            }
            if (!fs.lstatSync(extension, {throwIfNoEntry: false})) {
                fs.mkdirSync(extension, {mode: 0o700}); fs.chmodSync(extension, 0o700); boundary('first-install:extension-created');
            }
            const temp = path.join(root, '.hotels-connector-first-install.' + randomBytes(8).toString('hex'));
            try {
                const fd = fs.openSync(temp, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | (fs.constants.O_NOFOLLOW ?? 0), 0o600);
                try { fs.writeFileSync(fd, bytes); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
                // link(2) never replaces: a record that appeared meanwhile refuses the install.
                try { fs.linkSync(temp, record); } catch (error) {
                    if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new ReleaseError('state-invalid');
                    throw error;
                }
                const directory = fs.openSync(root, fs.constants.O_RDONLY);
                try { fs.fsyncSync(directory); } finally { fs.closeSync(directory); }
                boundary('first-install:connection-published');
            } finally { fs.rmSync(temp, {force: true}); }
        }
        for (const name of fs.readdirSync(root)) if (recordTemp.test(name)) fs.rmSync(path.join(root, name), {force: true});
        if (!fs.lstatSync(extension, {throwIfNoEntry: false})) throw new ReleaseError('state-invalid');
        // The shared reader refuses identity-pending roots by design; read the record directly.
        let connection: Connection;
        try { connection = readDeviceConnectionRecord(root); } catch (error) { throw releaseError(error); }
        inspectExtension(extension);
        if (connection.extensionId !== this.marker.extensionId || connection.extensionDirectory !== extensionName) throw new ReleaseError('state-invalid');
        this.advance('prepared');
    }

    /** Re-validate on-disk state against this transaction under the locks. */
    private validate(): Connection {
        const root = this.options.root;
        const disk = readTransition(root);
        if (!disk || disk.kind !== 'install' || !sameJSON(this.marker, disk)) throw new ReleaseError('transition-active');
        if (this.marker.phase === 'identity-pending') throw new ReleaseError('transition-phase');
        let connection: Connection;
        try { connection = readDeviceConnection(root); } catch (error) { throw releaseError(error); }
        if (connection.extensionDirectory !== extensionName || connection.extensionId !== this.marker.extensionId ||
            fileDigest(path.join(root, 'connection.json')) !== this.marker.connectionDigest) throw new ReleaseError('state-invalid');
        refuseLegacySwapNames(root);
        if (!nativeConnectionCheck(root).ok) throw new ReleaseError('state-invalid');
        inspectExtension(path.join(root, extensionName));
        return connection;
    }
    private advance(phase: InstallPhase, patch: Partial<Pick<InstallTransition, 'releaseInventory' | 'configurationInventory' | 'publication' | 'pairingInventory'>> = {}): void {
        const next: InstallTransition = {...this.marker, ...patch, phase, sequence: this.marker.sequence + 1};
        if (!validTransition(next)) throw new ReleaseError('transition-invalid');
        writeTransition(this.options.root, next);
        this.marker = next;
        this.boundary('marker:' + phase);
    }
    /** The previous configuration, still accepted until this transaction has published its own. */
    private get retained(): Inventory {
        return this.marker.retainedConfiguration && ['prepared', 'release-writing', 'release-written', 'discovery-publishing'].includes(this.marker.phase) ? this.marker.retainedConfiguration : [];
    }
    private require(...phases: InstallPhase[]): void { if (!phases.includes(this.marker.phase)) throw new ReleaseError('transition-phase'); }
    private async locked<T>(work: (connection: Connection, boundary: Boundary) => T): Promise<T> {
        try {
            return await this.options.profileLock(async () => {
                requireRoot(this.options.root);
                return withInstallLock(this.options.root, () => {
                    removeTransitionTemps(this.options.root); removeSidecarTemps(this.options.root);
                    return work(this.validate(), this.boundary);
                }, () => preflightExtensionNames(this.options.root));
            });
        } catch (error) { throw lockAware(this.options.root, error); }
    }

    /** Make the extension writable and write the release in place: changed files first,
     * manifest.json last, then remove unexpected entries. Never removes the directory, and
     * never removes the previous transaction's configuration files (they stay until this
     * transaction publishes its own). Returns false when the installed release bytes
     * already equal the requested release (same build): nothing was written or removed. */
    async writeRelease(artifact: ReleaseArtifact): Promise<boolean> {
        this.require('prepared', 'release-writing', 'release-written');
        if (this.marker.pairingInventory) throw new ReleaseError('transition-active');
        if (artifact?.release !== this.marker.target.release || artifact.build !== this.marker.target.build) throw new ReleaseError('invalid-input');
        validArtifact(artifact);
        return this.locked((connection, boundary) => {
            const expected = releaseContents(artifact, connection), inventory = inventoryOf(expected), extension = path.join(this.options.root, extensionName);
            if (this.marker.releaseInventory !== null && !sameJSON(this.marker.releaseInventory, inventory)) throw new ReleaseError('invalid-input');
            refuseAliases(extension, expected.keys());
            const kept = new Set(this.retained.map(entry => entry.name));
            let changed = false;
            if (this.marker.phase === 'prepared') this.advance('release-writing', {releaseInventory: inventory});
            unprotectExtension(extension, boundary);
            for (const [name, contents] of expected) {
                const file = path.join(extension, name);
                if (name === 'manifest.json' || sameFile(file, contents)) continue;
                atomicExtensionWrite(file, contents); boundary('write:' + name); changed = true;
            }
            const manifest = path.join(extension, 'manifest.json');
            if (!sameFile(manifest, expected.get('manifest.json')!)) { atomicExtensionWrite(manifest, expected.get('manifest.json')!); boundary('write:manifest.json'); changed = true; }
            for (const name of fs.readdirSync(extension).sort()) {
                if (expected.has(name) || kept.has(name)) continue;
                fs.unlinkSync(path.join(extension, name)); boundary('delete:' + name); changed = true;
            }
            if (inspectExtension(extension).state !== 'writable') throw new ReleaseError('verification-failed');
            verifyInstalled(extension, inventory, null, false, this.retained);
            if (this.marker.phase === 'release-writing') this.advance('release-written');
            return changed;
        });
    }

    /** Release-internal provisioning, under both locks. The exact two registered
     * files are transient entries, never immutable release bytes. The marker is
     * persisted first so interrupted writes/removals can be cleaned up on resume.
     * Locks are released before the caller opens the installation page. */
    async provisionPairing(files: Readonly<Record<string, string>>): Promise<void> {
        this.require('release-written');
        let configuration: unknown, listener: unknown;
        const names = [installationCapabilityFile, installationListenerFile];
        if (!files || Object.keys(files).sort().join('\n') !== names.join('\n') ||
            names.some(name => typeof files[name] !== 'string' || Buffer.byteLength(files[name]!) > 8192)) throw new ReleaseError('invalid-input');
        const contents = new Map(names.map(name => [name, files[name]!]));
        try { configuration = JSON.parse(contents.get(installationCapabilityFile)!); listener = JSON.parse(contents.get(installationListenerFile)!); }
        catch { throw new ReleaseError('invalid-input'); }
        if (!validCapabilityConfig(configuration) || !listenerConfigSchema.check(listener) || configuration.phase !== 'pairing' ||
            configuration.transactionId !== this.transaction || configuration.installation !== this.marker.mode ||
            configuration.targetArtifact !== this.marker.target.build || configuration.transitionMarker !== this.transitionDigest ||
            configuration.listenerPort !== listener.port || configuration.expiresAt <= Date.now() || configuration.expiresAt > Date.now() + 60000) throw new ReleaseError('invalid-input');
        const inventory = inventoryOf(contents);
        await this.locked((_connection, boundary) => {
            if (this.marker.pairingInventory) throw new ReleaseError('transition-active');
            if (this.marker.releaseInventory!.some(entry => names.includes(entry.name))) throw new ReleaseError('invalid-input');
            const extension = path.join(this.options.root, extensionName);
            if (inspectExtension(extension).state !== 'writable') throw new ReleaseError('state-invalid');
            verifyInstalled(extension, this.marker.releaseInventory!, null, false, this.retained);
            if (!validCapabilityConfig(configuration) || configuration.expiresAt <= Date.now()) throw new ReleaseError('invalid-input');
            this.advance('release-written', {pairingInventory: inventory});
            for (const [name, value] of contents) { atomicExtensionWrite(path.join(extension, name), value); boundary('pairing:' + name); }
            verifyInstalled(extension, this.marker.releaseInventory!, inventory, false, this.retained);
        });
    }

    /** Remove only this marker's exact transient entries. Missing entries are
     * permitted for interrupted provisioning/cleanup; foreign bytes fail closed. */
    private clearPairing(boundary: Boundary): void {
        const inventory = this.marker.pairingInventory;
        if (!inventory) return;
        this.require('release-written');
        const extension = path.join(this.options.root, extensionName);
        if (inspectExtension(extension).state !== 'writable') throw new ReleaseError('state-invalid');
        verifyInstalled(extension, this.marker.releaseInventory!, inventory, true, this.retained);
        for (const {name} of inventory) {
            const file = path.join(extension, name);
            if (fs.lstatSync(file, {throwIfNoEntry: false})) { fs.unlinkSync(file); boundary('pairing-remove:' + name); }
        }
        const directory = fs.openSync(extension, fs.constants.O_RDONLY);
        try { fs.fsyncSync(directory); } finally { fs.closeSync(directory); }
        this.advance('release-written', {pairingInventory: undefined});
    }
    /** Release-internal counterpart to provisionPairing. */
    async cleanupPairing(): Promise<void> {
        await this.locked((_connection, boundary) => this.clearPairing(boundary));
    }

    /** After pairing supplied the actual identity: publish the authenticated sidecar and
     * deliver the browser transport configuration files, then verify the sidecar. */
    async publishDiscovery(input: DiscoveryPublication, configuration: BrowserTransportConfiguration): Promise<Discovery> {
        this.require('release-written', 'discovery-publishing', 'discovery-published');
        if (this.marker.pairingInventory) throw new ReleaseError('transition-active');
        if (!configuration || typeof configuration.files !== 'function' || !input || !input.connector) throw new ReleaseError('invalid-input');
        // Publication metadata must describe exactly this transaction's target;
        // loaded-build evidence is obtained through the later 1.0 handshake.
        if (input.connector.release !== this.marker.target.release || input.connector.build !== this.marker.target.build) throw new ReleaseError('invalid-input');
        const persisted = this.marker.publication;
        if (persisted && (input.installationId !== persisted.installationId || helloDigest(input.connector) !== persisted.connectorDigest ||
            (input.generation !== undefined && input.generation !== persisted.generation) ||
            (input.ordinaryPorts !== undefined && !sameJSON([...input.ordinaryPorts], persisted.ordinaryPorts)))) throw new ReleaseError('invalid-input');
        // Read-only preparation outside the locks; the record is re-validated under them.
        let connection: Connection;
        try { connection = readDeviceConnection(this.options.root); } catch (error) { throw releaseError(error); }
        const ordinaryPorts = persisted?.ordinaryPorts ?? input.ordinaryPorts ?? await selectOrdinaryPorts(connection.port);
        const signed = await signDiscovery(connection, {installationId: input.installationId, connector: input.connector, ordinaryPorts, generation: persisted?.generation ?? input.generation});
        const publication: Publication = {installationId: signed.discovery.installationId, generation: signed.discovery.generation,
            ordinaryPorts: [...signed.discovery.ordinaryPorts], connectorDigest: helloDigest(signed.discovery.connector)};
        const files = configuration.files({discovery: structuredClone(signed.discovery), connection: structuredClone(connection)});
        if (!(files instanceof Map) || files.size > 16) throw new ReleaseError('invalid-input');
        // Collisions are judged by filesystem-equivalent keys, in every phase, before any write.
        const releaseKeys = new Set((this.marker.releaseInventory ?? []).map(entry => nameKey(entry.name)));
        const configurationKeys = new Set<string>();
        for (const [name, contents] of files) {
            const key = nameKey(name);
            if (!fileName.test(name) || reservedKeys.has(key) || releaseKeys.has(key) || configurationKeys.has(key) ||
                typeof contents !== 'string' || Buffer.byteLength(contents) > maxExtensionFileBytes) throw new ReleaseError('invalid-input');
            configurationKeys.add(key);
        }
        const configurationInventory = inventoryOf(files);
        if (this.marker.configurationInventory !== null && !sameJSON(this.marker.configurationInventory, configurationInventory)) throw new ReleaseError('invalid-input');
        await this.locked((current, boundary) => {
            if (!sameJSON(current, connection)) throw new ReleaseError('state-invalid');
            const extension = path.join(this.options.root, extensionName);
            if (inspectExtension(extension).state !== 'writable') throw new ReleaseError('state-invalid');
            refuseAliases(extension, [...this.marker.releaseInventory!, ...configurationInventory].map(entry => entry.name));
            verifyInstalled(extension, this.marker.releaseInventory!, this.marker.configurationInventory, true, this.retained);
            if (this.marker.phase === 'release-written') this.advance('discovery-publishing', {publication, configurationInventory});
            writeSidecar(this.options.root, signed); boundary('sidecar:written');
            for (const [name, contents] of files) {
                const file = path.join(extension, name);
                if (sameFile(file, contents)) continue;
                atomicExtensionWrite(file, contents); boundary('configuration:' + name);
            }
            // The previous configuration is superseded only now that this one is delivered.
            const owned = new Set([...this.marker.releaseInventory!, ...configurationInventory].map(entry => entry.name));
            for (const {name} of this.retained) {
                const file = path.join(extension, name);
                if (!owned.has(name) && fs.lstatSync(file, {throwIfNoEntry: false})) { fs.unlinkSync(file); boundary('retained-remove:' + name); }
            }
            verifyInstalled(extension, this.marker.releaseInventory!, this.marker.configurationInventory, false);
        });
        const discovery = await verifySidecar(this.options.root, connection);
        if (!sameJSON(discovery, signed.discovery)) throw new ReleaseError('verification-failed');
        await this.locked(() => { if (this.marker.phase === 'discovery-publishing') this.advance('discovery-published'); });
        return discovery;
    }

    /** After packaged load/reload verification: files 0400, then the directory 0500. */
    async protect(): Promise<void> {
        this.require('discovery-published', 'protecting', 'protected');
        await this.locked((_connection, boundary) => {
            const extension = path.join(this.options.root, extensionName);
            // Bytes are verified on every call, including an already-protected retry.
            verifyInstalled(extension, this.marker.releaseInventory!, this.marker.configurationInventory, false);
            if (this.marker.phase === 'discovery-published') this.advance('protecting');
            if (this.marker.phase === 'protecting') {
                protectExtension(extension, boundary);
                this.advance('protected');
            }
            if (inspectExtension(extension).state !== 'protected') throw new ReleaseError('verification-failed');
        });
    }

    /** Final verification of installed bytes, modes and the persisted discovery, then record completion. */
    async complete(): Promise<void> {
        this.require('protected', 'complete');
        let connection: Connection;
        try { connection = readDeviceConnection(this.options.root); } catch (error) { throw releaseError(error); }
        const discovery = await verifySidecar(this.options.root, connection);
        const publication = this.marker.publication!;
        if (discovery.connector.release !== this.marker.target.release || discovery.connector.build !== this.marker.target.build ||
            helloDigest(discovery.connector) !== publication.connectorDigest || discovery.installationId !== publication.installationId ||
            discovery.generation !== publication.generation || !sameJSON(discovery.ordinaryPorts, publication.ordinaryPorts)) throw new ReleaseError('verification-failed');
        await this.locked(current => {
            const extension = path.join(this.options.root, extensionName);
            if (inspectExtension(extension).state !== 'protected' || !sameJSON(current, connection)) throw new ReleaseError('verification-failed');
            verifyInstalled(extension, this.marker.releaseInventory!, this.marker.configurationInventory, false);
            let manifest: Record<string, unknown>;
            try { manifest = JSON.parse(readExtensionFile(path.join(extension, 'manifest.json')).toString('utf8')) as Record<string, unknown>; } catch { throw new ReleaseError('verification-failed'); }
            if (manifest.key !== current.publicKey || manifest.version !== this.marker.target.release ||
                !readExtensionFile(path.join(extension, 'config.js')).equals(Buffer.from(legacyConfiguration(current)))) throw new ReleaseError('verification-failed');
            if (this.marker.phase !== 'complete') this.advance('complete');
        });
    }
}
export {connectorSidecarName, transitionMarkerName};
