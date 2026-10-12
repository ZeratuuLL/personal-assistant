/** 1.0 deliberate installer core (N9a-3). Used only by the deliberate installer
 * entrypoint (N9a-4); ordinary setup/search/auth never reach it.
 *
 * Modes (Ruling 5 Q2):
 * - `upgrade` never creates an identity, never writes `connection.json` (its sha256 is
 *   recorded in the marker and re-checked at every step) and touches no binding,
 *   suppression, route, settings or worker state.
 * - `first-install` creates the private v2 record only when lstat proves the connection
 *   root absent. Any existing entry, including an empty, partial or malformed root, is
 *   refused. The new root appears atomically (staged beside it, then renamed) already
 *   holding its marker, v2 record and empty extension directory.
 *
 * Recovery (Ruling 5 Q7, N9a-1 findings 2-4): the extension directory is mutated only in
 * place and is never absent; no `.extension-staging-*`/`.extension-backup-*` name is ever
 * created (their presence is refused, never recovered); every mutation runs under the
 * caller's existing profile lock plus the shared `.extension-install-lock`, and both are
 * released between steps so browser and human waits (load/reload, pairing, build
 * verification) happen without file locks. Each step is idempotent from its marker phase.
 *
 * Phase order: prepared → release-writing → release-written → discovery-publishing →
 * discovery-published → protecting → protected → complete. Pairing and loaded-build
 * verification (Q11) happen between `release-written` and `publishDiscovery`; packaged
 * load/reload verification happens before `protect`. */
import fs from 'node:fs';
import path from 'node:path';
import {generateKeyPairSync, randomBytes} from 'node:crypto';
import {atomicExtensionWrite, extensionId, outsideCheckout, readDeviceConnection, unusedPort, withInstallLock, type Connection} from '../../../install.js';
import type {ConnectorHello, Discovery} from '../transport/wire.js';
import {ReleaseError, releaseError} from './errors.js';
import {inspectExtension, maxExtensionFileBytes, protectExtension, readExtensionFile, unprotectExtension, type Boundary} from './modes.js';
import {nativeConnectionCheck} from './native.js';
import {connectorSidecarName, removeSidecarTemps, selectOrdinaryPorts, signDiscovery, verifySidecar, writeSidecar} from './sidecar.js';
import {fileDigest, newTransaction, readTransition, removeTransitionTemps, transitionMarkerName, validTransition, writeTransition, type InstallMode, type InstallPhase, type InstallTransition} from './transition.js';

/** An immutable release: the shipped files (manifest.json without `key`, no config.js or
 * per-installation configuration) and its expected build digest. Binding `build` to the
 * bytes is N9a-2's artifact digest; this core records and enforces the pair it is given. */
export interface ReleaseArtifact {release: string; build: string; files: ReadonlyMap<string, string>}
/** Stub for the browser-side transport configuration (N10b/C1b own its shape): the
 * per-installation files delivered into the extension directory after discovery. */
export interface BrowserTransportConfiguration {
    files(input: {discovery: Discovery; connection: Connection}): ReadonlyMap<string, string>;
}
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
    /** The verified connector hello of the expected artifact. */
    connector: ConnectorHello;
    ordinaryPorts?: readonly number[];
    generation?: string;
}

const extensionName = 'extension';
const fileName = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
const reservedNames = new Set(['config.js', 'manifest.json']);
const legacySwapName = /^\.extension-(?:staging|backup)-/;
const extensionTemp = /^\..+\.install-[a-f0-9]{16}$/;
const firstInstallStaging = (root: string) => new RegExp('^' + path.basename(root).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\.first-install-[a-f0-9]{16}$');
const releasePattern = /^\d+(?:\.\d+){0,3}$/;
const digestPattern = /^[a-f0-9]{64}$/;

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
        typeof artifact.build !== 'string' || !digestPattern.test(artifact.build) || !(artifact.files instanceof Map) || !artifact.files.has('manifest.json') ||
        artifact.files.has('config.js') || artifact.files.size > 64) throw new ReleaseError('invalid-input');
    for (const [name, contents] of artifact.files) if (!fileName.test(name) || typeof contents !== 'string' || Buffer.byteLength(contents) > maxExtensionFileBytes) throw new ReleaseError('invalid-input');
}
function sameMarker(a: InstallTransition, b: unknown): boolean { return JSON.stringify(a) === JSON.stringify(b); }
function ownedDirectory(file: string): boolean {
    const stat = fs.lstatSync(file, {throwIfNoEntry: false});
    return !!stat && stat.isDirectory() && !stat.isSymbolicLink() && (process.getuid === undefined || stat.uid === process.getuid());
}
function refuseLegacySwapNames(root: string): void {
    if (fs.readdirSync(root).some(name => legacySwapName.test(name))) throw new ReleaseError('state-invalid');
}
function removeExtensionTemps(extension: string): void {
    for (const name of fs.readdirSync(extension)) if (extensionTemp.test(name)) {
        const file = path.join(extension, name), stat = fs.lstatSync(file);
        if (!stat.isFile()) throw new ReleaseError('state-invalid');
        fs.unlinkSync(file);
    }
}
function sameFile(file: string, contents: string): boolean {
    if (!fs.lstatSync(file, {throwIfNoEntry: false})) return false;
    return readExtensionFile(file).equals(Buffer.from(contents));
}

export class ConnectorInstaller {
    private constructor(private readonly options: InstallerOptions, private marker: InstallTransition) {}
    get phase(): InstallPhase { return this.marker.phase; }
    get transaction(): string { return this.marker.transaction; }
    get transition(): InstallTransition { return structuredClone(this.marker); }

    /** Start a transaction, or resume the root's unfinished one for the same mode and target. */
    static async begin(options: InstallerOptions, target: {release: string; build: string}): Promise<ConnectorInstaller> {
        if (!options || !path.isAbsolute(options.root) || !['upgrade', 'first-install'].includes(options.mode) || typeof options.profileLock !== 'function' ||
            !target || typeof target.release !== 'string' || !releasePattern.test(target.release) || target.release.length > 32 ||
            typeof target.build !== 'string' || !digestPattern.test(target.build)) throw new ReleaseError('invalid-input');
        const boundary = options.boundary ?? (() => {});
        try {
            return await options.profileLock(async () => {
                const root = options.root;
                outsideCheckout(root);
                let stat: fs.Stats | undefined;
                try { stat = fs.lstatSync(root, {throwIfNoEntry: false}); } catch { throw new ReleaseError('state-invalid'); }
                if (!stat) {
                    // Absence proven by lstat: only explicit first-install may create an identity.
                    if (options.mode !== 'first-install') throw new ReleaseError('setup-required');
                    return new ConnectorInstaller(options, await ConnectorInstaller.createRoot(root, target, boundary));
                }
                return withInstallLock(root, () => {
                    removeTransitionTemps(root); removeSidecarTemps(root);
                    const existing = readTransition(root);
                    if (existing && existing.kind !== 'install') throw new ReleaseError('transition-active');
                    if (existing && existing.phase !== 'complete') {
                        // Resume only the same deliberate transaction shape; never adopt a foreign one.
                        if (existing.mode !== options.mode || existing.target.release !== target.release || existing.target.build !== target.build) throw new ReleaseError('transition-active');
                        const installer = new ConnectorInstaller(options, existing);
                        installer.validate();
                        return installer;
                    }
                    // An existing root is never a new device, even when it is empty or malformed.
                    if (options.mode === 'first-install') {
                        try { readDeviceConnection(root); } catch { throw new ReleaseError('state-invalid'); }
                        throw new ReleaseError('installation-present');
                    }
                    const connection = ConnectorInstaller.upgradeSource(root);
                    const marker: InstallTransition = {version: 1, kind: 'install', mode: 'upgrade', transaction: newTransaction(), sequence: 1,
                        phase: 'prepared', target: {release: target.release, build: target.build}, extensionId: connection.extensionId,
                        connectionDigest: fileDigest(path.join(root, 'connection.json'))};
                    writeTransition(root, marker); boundary('marker:prepared');
                    return new ConnectorInstaller(options, marker);
                });
            });
        } catch (error) { throw releaseError(error); }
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

    private static async createRoot(root: string, target: {release: string; build: string}, boundary: Boundary): Promise<InstallTransition> {
        const parent = path.dirname(root);
        if (!ownedDirectory(parent)) throw new ReleaseError('setup-required');
        const pattern = firstInstallStaging(root);
        for (const name of fs.readdirSync(parent)) if (pattern.test(name) && ownedDirectory(path.join(parent, name))) fs.rmSync(path.join(parent, name), {recursive: true});
        const key = generateKeyPairSync('rsa', {modulusLength: 2048, publicKeyEncoding: {type: 'spki', format: 'der'}, privateKeyEncoding: {type: 'pkcs8', format: 'der'}});
        const publicKey = key.publicKey.toString('base64'); key.privateKey.fill(0);
        const connection: Connection = {version: 2, token: randomBytes(32).toString('hex'), port: await unusedPort(), publicKey,
            extensionId: extensionId(publicKey), extensionDirectory: extensionName};
        const staging = path.join(parent, path.basename(root) + '.first-install-' + randomBytes(8).toString('hex'));
        try {
            fs.mkdirSync(staging, {mode: 0o700}); fs.chmodSync(staging, 0o700);
            fs.mkdirSync(path.join(staging, extensionName), {mode: 0o700}); fs.chmodSync(path.join(staging, extensionName), 0o700);
            const record = path.join(staging, 'connection.json');
            const fd = fs.openSync(record, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL, 0o600);
            try { fs.writeFileSync(fd, JSON.stringify(connection) + '\n'); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
            const marker: InstallTransition = {version: 1, kind: 'install', mode: 'first-install', transaction: newTransaction(), sequence: 1,
                phase: 'prepared', target: {release: target.release, build: target.build}, extensionId: connection.extensionId, connectionDigest: fileDigest(record)};
            writeTransition(staging, marker);
            boundary('first-install:staged');
            // rename(2) replaces an empty directory; re-prove absence immediately before it.
            if (fs.lstatSync(root, {throwIfNoEntry: false})) throw new ReleaseError('installation-present');
            fs.renameSync(staging, root);
            const directory = fs.openSync(parent, fs.constants.O_RDONLY);
            try { fs.fsyncSync(directory); } finally { fs.closeSync(directory); }
            boundary('first-install:published');
            return marker;
        } finally { fs.rmSync(staging, {recursive: true, force: true}); }
    }

    /** Re-validate on-disk state against this transaction under the locks. */
    private validate(): Connection {
        const root = this.options.root;
        const disk = readTransition(root);
        if (!disk || disk.kind !== 'install' || !sameMarker(this.marker, disk)) throw new ReleaseError('transition-active');
        let connection: Connection;
        try { connection = readDeviceConnection(root); } catch (error) { throw releaseError(error); }
        if (connection.extensionDirectory !== extensionName || connection.extensionId !== this.marker.extensionId ||
            fileDigest(path.join(root, 'connection.json')) !== this.marker.connectionDigest) throw new ReleaseError('state-invalid');
        refuseLegacySwapNames(root);
        if (!nativeConnectionCheck(root).ok) throw new ReleaseError('state-invalid');
        inspectExtension(path.join(root, extensionName));
        return connection;
    }
    private advance(phase: InstallPhase): void {
        const next: InstallTransition = {...this.marker, phase, sequence: this.marker.sequence + 1};
        if (!validTransition(next)) throw new ReleaseError('transition-invalid');
        writeTransition(this.options.root, next);
        this.marker = next;
        (this.options.boundary ?? (() => {}))('marker:' + phase);
    }
    private require(...phases: InstallPhase[]): void { if (!phases.includes(this.marker.phase)) throw new ReleaseError('transition-phase'); }
    private async locked<T>(work: (connection: Connection, boundary: Boundary) => T): Promise<T> {
        const boundary = this.options.boundary ?? (() => {});
        try {
            return await this.options.profileLock(async () => withInstallLock(this.options.root, () => {
                removeTransitionTemps(this.options.root); removeSidecarTemps(this.options.root);
                return work(this.validate(), boundary);
            }));
        } catch (error) { throw releaseError(error); }
    }

    /** Make the extension writable and write the release in place: changed files first,
     * manifest.json last, then remove unexpected entries. Never removes the directory. */
    async writeRelease(artifact: ReleaseArtifact): Promise<void> {
        this.require('prepared', 'release-writing', 'release-written');
        if (artifact?.release !== this.marker.target.release || artifact.build !== this.marker.target.build) throw new ReleaseError('invalid-input');
        await this.locked((connection, boundary) => {
            const expected = releaseContents(artifact, connection), extension = path.join(this.options.root, extensionName);
            if (this.marker.phase !== 'release-writing') this.advance('release-writing');
            unprotectExtension(extension, boundary);
            removeExtensionTemps(extension);
            for (const [name, contents] of expected) {
                const file = path.join(extension, name);
                if (name === 'manifest.json' || sameFile(file, contents)) continue;
                atomicExtensionWrite(file, contents); boundary('write:' + name);
            }
            const manifest = path.join(extension, 'manifest.json');
            if (!sameFile(manifest, expected.get('manifest.json')!)) { atomicExtensionWrite(manifest, expected.get('manifest.json')!); boundary('write:manifest.json'); }
            for (const name of fs.readdirSync(extension).sort()) {
                if (expected.has(name)) continue;
                fs.unlinkSync(path.join(extension, name)); boundary('delete:' + name);
            }
            const tree = inspectExtension(extension);
            if (tree.state !== 'writable' || tree.files.size !== expected.size || [...expected].some(([name, contents]) => !sameFile(path.join(extension, name), contents))) throw new ReleaseError('verification-failed');
            this.advance('release-written');
        });
    }

    /** After pairing supplied the actual identity: publish the authenticated sidecar and
     * deliver the browser transport configuration files, then verify the sidecar. */
    async publishDiscovery(input: DiscoveryPublication, configuration: BrowserTransportConfiguration): Promise<Discovery> {
        this.require('release-written', 'discovery-publishing', 'discovery-published');
        if (!configuration || typeof configuration.files !== 'function') throw new ReleaseError('invalid-input');
        // Read-only preparation outside the locks; the record is re-validated under them.
        let connection: Connection;
        try { connection = readDeviceConnection(this.options.root); } catch (error) { throw releaseError(error); }
        const ordinaryPorts = input?.ordinaryPorts ?? await selectOrdinaryPorts(connection.port);
        const signed = await signDiscovery(connection, {installationId: input?.installationId, connector: input?.connector, ordinaryPorts, generation: input?.generation});
        const files = configuration.files({discovery: structuredClone(signed.discovery), connection: structuredClone(connection)});
        if (!(files instanceof Map)) throw new ReleaseError('invalid-input');
        for (const [name, contents] of files) if (!fileName.test(name) || reservedNames.has(name) || typeof contents !== 'string' || Buffer.byteLength(contents) > maxExtensionFileBytes) throw new ReleaseError('invalid-input');
        await this.locked((current, boundary) => {
            if (JSON.stringify(current) !== JSON.stringify(connection)) throw new ReleaseError('state-invalid');
            const extension = path.join(this.options.root, extensionName);
            if (inspectExtension(extension).state !== 'writable') throw new ReleaseError('state-invalid');
            // Configuration may only add per-installation files beside the written release.
            if (this.marker.phase === 'release-written') {
                for (const name of files.keys()) if (fs.lstatSync(path.join(extension, name), {throwIfNoEntry: false})) throw new ReleaseError('invalid-input');
                this.advance('discovery-publishing');
            }
            removeExtensionTemps(extension);
            writeSidecar(this.options.root, signed); boundary('sidecar:written');
            for (const [name, contents] of files) {
                const file = path.join(extension, name);
                if (sameFile(file, contents)) continue;
                atomicExtensionWrite(file, contents); boundary('configuration:' + name);
            }
        });
        const discovery = await verifySidecar(this.options.root, connection);
        if (JSON.stringify(discovery) !== JSON.stringify(signed.discovery)) throw new ReleaseError('verification-failed');
        await this.locked(() => { if (this.marker.phase !== 'discovery-published') this.advance('discovery-published'); });
        return discovery;
    }

    /** After packaged load/reload verification: files 0400, then the directory 0500. */
    async protect(): Promise<void> {
        this.require('discovery-published', 'protecting', 'protected');
        await this.locked((_connection, boundary) => {
            const extension = path.join(this.options.root, extensionName);
            if (this.marker.phase === 'discovery-published') this.advance('protecting');
            if (this.marker.phase === 'protecting') {
                removeExtensionTemps(extension);
                protectExtension(extension, boundary);
                this.advance('protected');
            }
            if (inspectExtension(extension).state !== 'protected') throw new ReleaseError('verification-failed');
        });
    }

    /** Final read-only verification, then record completion. */
    async complete(): Promise<void> {
        this.require('protected', 'complete');
        let connection: Connection;
        try { connection = readDeviceConnection(this.options.root); } catch (error) { throw releaseError(error); }
        await verifySidecar(this.options.root, connection);
        await this.locked(current => {
            const extension = path.join(this.options.root, extensionName);
            if (inspectExtension(extension).state !== 'protected' || JSON.stringify(current) !== JSON.stringify(connection)) throw new ReleaseError('verification-failed');
            let manifest: Record<string, unknown>;
            try { manifest = JSON.parse(readExtensionFile(path.join(extension, 'manifest.json')).toString('utf8')) as Record<string, unknown>; } catch { throw new ReleaseError('verification-failed'); }
            if (manifest.key !== current.publicKey || manifest.version !== this.marker.target.release ||
                !readExtensionFile(path.join(extension, 'config.js')).equals(Buffer.from(legacyConfiguration(current)))) throw new ReleaseError('verification-failed');
            if (this.marker.phase !== 'complete') this.advance('complete');
        });
    }
}
export {connectorSidecarName, transitionMarkerName};
