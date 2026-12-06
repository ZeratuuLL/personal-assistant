/** Deliberate Hotels 1.0 connector install / upgrade / restore-backup command (N9a-4).
 *
 * This is the only operator entrypoint to the 1.0 installer. Ordinary setup, search and
 * auth never import it. Every mode names its target explicitly (`--root` and
 * `--profile`); there is no default, so a dev or test installation can never fall back
 * to the everyday one. The CLI entry opens the reload and installation pages in Chrome
 * through an injectable opener; a first load of the unpacked extension, and any case where
 * the opener fails, prints one instruction and waits for the operator. Without a terminal
 * on standard input it never waits: it prints the instruction and one `Run again:` line
 * and ends with exit status 3; running that printed command continues with pairing.
 *
 * install / upgrade order (Ruling 5 Q2/Q11): read the built release and check its
 * embedded build digest, write it, pair (re-pair only with `--re-pair`), publish
 * discovery, deliver the browser transport configuration, verify the loaded build
 * through the 1.0 handshake, then protect and complete.
 *
 * restore-backup reinstalls a saved extension directory in place under the profile lock
 * and the shared install lock. For a 1.0 backup it republishes the discovery sidecar from
 * the backup's own transport configuration (its hello, generation and ports), then
 * verifies the ordinary 1.0 handshake after reload. It never touches connection.json, the
 * transition marker, pins or any other identity or connection data; a 0.3 backup leaves
 * the sidecar alone. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {execFile} from 'node:child_process';
import {createInterface} from 'node:readline';
import {pathToFileURL} from 'node:url';
import {promisify} from 'node:util';
import {atomicExtensionWrite, readDeviceConnection, repositoryRoot, withInstallLock} from '../../browser-extension/src/install.js';
import {bounds, connectorProtocol} from '../../browser-extension/src/hotel/connector/contract.js';
import * as schema from '../../browser-extension/src/hotel/connector/schema.js';
import {canonical} from '../../browser-extension/src/hotel/connector/credentials/crypto.js';
import {randomHex, type ConnectorHello, type Discovery} from '../../browser-extension/src/hotel/connector/transport/wire.js';
import {composedCapabilities, connectorHello} from '../../browser-extension/src/hotel/connector/runtime/hello.js';
import {artifactDigest} from '../../browser-extension/src/hotel/connector/release/artifact-digest.mjs';
import {ConnectorInstaller, browserTransportConfiguration, placeholderBuild, type BrowserTransportConfiguration, type ReleaseArtifact} from '../../browser-extension/src/hotel/connector/release/installer.js';
import {pairAndPublishInstallation, PairingDriverError} from '../../browser-extension/src/hotel/connector/release/pairing-driver.js';
import {PairingIngressError} from '../../browser-extension/src/hotel/connector/release/pairing-ingress.js';
import {PairingWorkerError, workerLaunch} from '../../browser-extension/src/hotel/connector/release/pairing-worker.js';
import {ReleaseError} from '../../browser-extension/src/hotel/connector/release/errors.js';
import {maxExtensionFileBytes, protectExtension, readExtensionFile, unprotectExtension} from '../../browser-extension/src/hotel/connector/release/modes.js';
import {readTransition} from '../../browser-extension/src/hotel/connector/release/transition.js';
import {signDiscovery, verifySidecar, writeSidecar, type SignedDiscovery} from '../../browser-extension/src/hotel/connector/release/sidecar.js';
import {parseTransportConfiguration, transportConfigurationFile} from '../../browser-extension/src/hotel/connector/runtime/configuration.js';
import {hotelBridgeNamespace} from '../../hotel-state/src/bridge.js';
import {readConnectorDiscovery} from './connector/client-discovery.js';
import {HotelConnectorClient} from './connector/client.js';
// The CLI entry's real opener: the user's Chrome on macOS. Anything else rejects, which selects the manual fallback.
import {openInChrome} from './connector/wake.js';
import {Sessions} from './session.js';

export const usage = `Usage: npm run hotel-connector -- <mode> --root <profiles-root> --profile <name> [options]

Deliberately installs, upgrades or restores the Hotels 1.0 connector for exactly one
named profile. --root and --profile are always required; nothing has a default.
The connection root is <profiles-root>/hotels/<name>/.hotel-browser-bridge; the
Hilton, IHG and Marriott profiles named <name> all use it.
On macOS it opens the reload and installation pages in Chrome itself; if that
fails (or the running build has no reload page) it prints what to do and waits.
Without a terminal it does not wait: it prints what to do and a "Run again:" line
and ends with exit status 3. Run exactly that printed command once that is done.

There is one installation per device. Install dev versions with upgrade; do not
create a second installation. Tests must use a temporary root and a synthetic worker.
install does not write the hotel.json settings file; browser setup still owns it.

Modes:
  install          First installation on this device for the profile.
  upgrade          Replace the installed release; keeps identity and pins.
  restore-backup   Reinstall a saved extension backup; keeps identity and
                   pins. A 1.0 backup also republishes its own discovery and
                   verifies the 1.0 handshake after Reload.

install and upgrade options:
  --build <sha256>         Approved build digest of the release (required).
  --worker <bundle>        Absolute path of the signed worker bundle,
                           PersonalAssistantWorker.app (required). Pairing runs
                           its Contents/MacOS/node on Contents/Resources/worker/entry.js.
                           It must pass codesign --verify --strict --deep, be
                           com.personal-assistant.credential-worker, and have the
                           installed accessor's signing certificate.
  --worker-sha256 <sha256> Expected SHA-256 of that bundle's
                           Contents/Resources/worker/entry.js (required).
  --release-dir <dir>      Use an already built release instead of building one.
upgrade only:
  --re-pair                Replace the worker/connector pins (explicit intent).
  --installation-id <id>   Expected installation ID when no 1.0 discovery exists.
  --save-backup <dir>      Save the installed extension to a new directory first.
restore-backup options:
  --from <dir>             The saved extension backup directory (required).
                           Final modes follow the restored manifest version: major
                           1 or later (a 1.0 connector release) is protected
                           0500/0400; major 0 (a 0.3 release) stays 0700/0600 so
                           0.3 keeps working.

  --help                   Show this text.
`;

type CommandErrorCode = 'usage' | 'release-invalid' | 'release-digest-mismatch' | 'composition-unavailable' | 'worker-invalid' |
    'identity-required' | 'backup-invalid' | 'backup-exists' | 'backup-inside-installation' | 'build-failed';
class CommandError extends Error {
    constructor(readonly code: CommandErrorCode, readonly detail = '') { super(code); }
}

/** Operator interaction. `confirm` prints one instruction and resolves when the operator is ready. */
interface CommandIO {
    out(line: string): void;
    err(line: string): void;
    confirm(instruction: string, signal: AbortSignal): Promise<void>;
}
/** The 1.0 runtime composition (N10b): the browser transport configuration files and
 * the ordinary authenticated 1.0 handshake verifier for the connection root. */
export interface ConnectorComposition {
    configuration: BrowserTransportConfiguration;
    verifyHandshake(discovery: Discovery, signal: AbortSignal, root: string): Promise<ConnectorHello>;
}
/** R-compose: the composed worker's configuration file, and the ordinary 1.0 handshake
 * (`HotelConnectorClient.connect` against the published discovery) requiring every
 * composed capability. It returns the hello the loaded connector authenticated with;
 * the composed worker starts its transport only when that hello is its own. */
export const connectorComposition: ConnectorComposition = {
    configuration: browserTransportConfiguration,
    async verifyHandshake(discovery, signal, root) {
        const client = await HotelConnectorClient.connect({enabled: true, root, signal,
            hello: {clientId: randomHex(), logicVersion: discovery.connector.release, protocols: [{major: connectorProtocol.major, minMinor: connectorProtocol.minor, maxMinor: connectorProtocol.minor}], requiredCapabilities: [...composedCapabilities]}});
        try { return structuredClone((await client.host.ready(Date.now() + bounds.admissionDefaultMs, signal)).hello); }
        finally { await client.close(); }
    },
};
export interface CommandDependencies {
    io: CommandIO;
    composition?: ConnectorComposition;
    /** Defaults to printing the page URL and waiting until the pairing exchange ends. */
    openInstallationPage?(url: string, signal: AbortSignal): Promise<void>;
    /** Opens a URL in the user's Chrome (the CLI entry supplies `open -a "Google Chrome"`). When absent or
     * when it rejects, the printed manual instructions are the fallback. Tests inject it; they never open Chrome. */
    openBrowserUrl?(url: string): Promise<void>;
    /** Pause after the reload page was opened, so the reloaded build is up before install.html opens. */
    delay?(ms: number, signal: AbortSignal): Promise<void>;
    /** Builds the release and returns its directory. Defaults to the repository's hotel build. */
    buildRelease?(): Promise<string>;
    /** Verifies the worker bundle's signature and seal and that it has the accessor's
     * signer; rejects otherwise. Defaults to {@link verifySignedWorker}. Tests inject it. */
    verifyWorkerSignature?(bundle: string): Promise<void>;
    /** False when standard input is not a terminal: the command then never calls `io.confirm`. Where it
     * would, it prints the instruction and a `Run again:` line and returns 3. Defaults to true. */
    interactive?: boolean;
    signal?: AbortSignal;
}

export type Mode = 'install' | 'upgrade' | 'restore-backup';
export interface Arguments {
    mode: Mode; root: string; profile: string; build?: string; worker?: string; workerSha256?: string; releaseDir?: string;
    rePair: boolean; installationId?: string; saveBackup?: string; from?: string;
}
/** Options that take a value; every other option of {@link allowed} is a flag. */
export const valueFlags: ReadonlySet<string> = new Set(['--root', '--profile', '--build', '--worker', '--worker-sha256', '--release-dir', '--installation-id', '--save-backup', '--from']);
/** The per-mode option table: exactly the options each mode accepts. */
export const allowed: Readonly<Record<Mode, readonly string[]>> = {
    install: ['--root', '--profile', '--build', '--worker', '--worker-sha256', '--release-dir'],
    upgrade: ['--root', '--profile', '--build', '--worker', '--worker-sha256', '--release-dir', '--re-pair', '--installation-id', '--save-backup'],
    'restore-backup': ['--root', '--profile', '--from'],
};
const digest = /^[a-f0-9]{64}$/;
const extensionFileName = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const sha256 = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex');

export function parseArguments(argv: readonly string[]): Arguments {
    const [mode, ...rest] = argv;
    if (mode !== 'install' && mode !== 'upgrade' && mode !== 'restore-backup') throw new CommandError('usage', mode === undefined ? 'Name a mode.' : 'Unknown mode.');
    const flags = new Map<string, string>();
    for (let i = 0; i < rest.length; i++) {
        const flag = rest[i]!;
        // Never echo an unknown argument: it may be a secret pasted in the wrong place.
        if (!allowed[mode].includes(flag)) throw new CommandError('usage', `An argument is not a supported option of ${mode}.`);
        if (flags.has(flag)) throw new CommandError('usage', `${flag} is given twice.`);
        if (valueFlags.has(flag)) {
            const value = rest[++i];
            if (value === undefined || value.startsWith('--') || !value) throw new CommandError('usage', `${flag} needs a value.`);
            flags.set(flag, value);
        } else flags.set(flag, '');
    }
    const root = flags.get('--root'), profile = flags.get('--profile');
    if (profile === undefined) throw new CommandError('usage', 'Name the target profile with --profile; there is no default profile.');
    if (root === undefined) throw new CommandError('usage', 'Name the profiles root with --root; there is no default root.');
    if (!/^[a-z0-9_-]{1,32}$/.test(profile)) throw new CommandError('usage', '--profile must be 1-32 characters of a-z, 0-9, _ or -.');
    if (!path.isAbsolute(root)) throw new CommandError('usage', '--root must be an absolute path.');
    const parsed: Arguments = {mode, root: path.resolve(root), profile, rePair: flags.has('--re-pair'),
        build: flags.get('--build'), worker: flags.get('--worker'), workerSha256: flags.get('--worker-sha256'), releaseDir: flags.get('--release-dir'),
        installationId: flags.get('--installation-id'), saveBackup: flags.get('--save-backup'), from: flags.get('--from')};
    if (mode === 'restore-backup') {
        if (!parsed.from || !path.isAbsolute(parsed.from)) throw new CommandError('usage', 'restore-backup needs --from <absolute backup directory>.');
        return parsed;
    }
    if (!parsed.build || !digest.test(parsed.build)) throw new CommandError('usage', '--build must be the 64-character lowercase hex build digest.');
    if (!parsed.worker || !path.isAbsolute(parsed.worker)) throw new CommandError('usage', '--worker must be the absolute path of the signed worker bundle.');
    if (!parsed.workerSha256 || !digest.test(parsed.workerSha256)) throw new CommandError('usage', '--worker-sha256 must be a 64-character lowercase hex digest.');
    if (parsed.releaseDir !== undefined && !path.isAbsolute(parsed.releaseDir)) throw new CommandError('usage', '--release-dir must be an absolute path.');
    if (parsed.saveBackup !== undefined && !path.isAbsolute(parsed.saveBackup)) throw new CommandError('usage', '--save-backup must be an absolute path.');
    if (parsed.installationId !== undefined && !schema.installationId.check(parsed.installationId)) throw new CommandError('usage', '--installation-id must be a 64-character lowercase hex identifier.');
    return parsed;
}

const guidance: Record<string, string> = {
    'release-invalid': 'The release directory is not a valid built Hotels extension.',
    'release-digest-mismatch': 'The release does not embed the --build digest; rebuild it or pass the approved digest.',
    'composition-unavailable': 'This checkout has no 1.0 browser transport configuration or handshake verifier yet; nothing was changed.',
    'worker-invalid': 'The --worker bundle is not intact and signed like the installed accessor, or its entry.js does not match --worker-sha256.',
    'identity-required': 'No 1.0 discovery records the installation ID; pass --installation-id.',
    'backup-invalid': 'The backup is not a saved extension directory of this installation.',
    'backup-exists': 'The --save-backup directory already exists; choose a new path.',
    'backup-inside-installation': 'The --save-backup directory must be outside the connection root; choose another path.',
    'build-failed': 'Building the Hotels extension failed; run npm run build:hotel-browser-extension to see why.',
    'setup-required': 'No installation exists for this profile; use install for a first installation.',
    'installation-present': 'An installation already exists for this profile; use upgrade.',
    'state-invalid': 'The installation state is not in the expected shape; inspect the connection root before retrying.',
    'transition-invalid': 'The transition marker is malformed; inspect the connection root before retrying.',
    'transition-active': 'Another unfinished installer transaction (different mode or release) owns this root; finish it with the same command first.',
    'transition-phase': 'The installer transaction is in an unexpected phase; rerun the same command.',
    'busy': 'Another command is using this profile; retry when it finishes.',
    'verification-failed': 'The installed files differ from what was written; rerun the same command.',
    'invalid-input': 'An installer input was refused.',
    'cancelled': 'Cancelled. The transaction is unfinished; rerun the same command to continue.',
    'timeout': 'The installation page was not completed within 60 seconds; rerun the same command.',
    'page-failed': 'The installation page failed; rerun the same command.',
    'build-mismatch': 'The loaded extension is not the expected build; reload it in Chrome and rerun the same command.',
    'handshake-failed': 'The 1.0 handshake with the loaded extension failed; check that it is On and rerun the same command.',
    'worker-verification': 'The worker bundle failed verification just before launch; rerun the same command.',
    'worker-exited': 'The signed worker stopped during pairing; rerun the same command.',
    'worker-protocol': 'The signed worker answered unexpectedly during pairing; rerun the same command.',
    'identity-mismatch': 'The extension reports a different installation ID than expected; nothing was published.',
    'pins-disagree': 'The worker and connector pins disagree; rerun upgrade with --re-pair.',
    'access-denied': 'The extension refused the pairing request; rerun the same command.',
    'concurrent-attempt': 'Another pairing attempt is active; close other installation pages and rerun.',
    'refused': 'The extension refused pairing; rerun the same command.',
    'closed': 'The installation page closed before pairing finished; rerun the same command.',
    'protocol': 'The installation page answered unexpectedly; rerun the same command.',
};
/** One fixed, value-free line per failure. Error text from lower layers is never echoed
 * except the installer's own fixed recovery instructions. */
function describeError(error: unknown): string {
    if (error instanceof CommandError) return `${error.code}: ${error.detail || guidance[error.code]}`;
    if (error instanceof ReleaseError) {
        if (error.code === 'install-lock-stale' || error.code === 'extension-foreign-entry') return error.message;
        return `${error.code}: ${guidance[error.code] ?? 'Installer refusal.'}`;
    }
    if (error instanceof PairingDriverError || error instanceof PairingWorkerError || error instanceof PairingIngressError) {
        const suffix = error instanceof PairingIngressError && error.connectorCode ? ` (extension: ${error.connectorCode})` : '';
        return `${error.code}: ${guidance[error.code] ?? 'Pairing failed; rerun the same command.'}${suffix}`;
    }
    return 'internal-error: The command failed unexpectedly; nothing further was attempted.';
}

/** The release's own files: every top-level regular file of the built directory. */
function readRelease(directory: string, build: string): ReleaseArtifact {
    const files = new Map<string, string>();
    let names: string[];
    try { names = fs.readdirSync(directory).sort(); } catch { throw new CommandError('release-invalid'); }
    for (const name of names) {
        const file = path.join(directory, name), stat = fs.lstatSync(file);
        if (!stat.isFile() || stat.isSymbolicLink() || stat.size > maxExtensionFileBytes) throw new CommandError('release-invalid', 'The release directory contains an unsupported entry.');
        files.set(name, fs.readFileSync(file, 'utf8'));
    }
    let manifest: {version?: unknown};
    try { manifest = JSON.parse(files.get('manifest.json') ?? '') as {version?: unknown}; } catch { throw new CommandError('release-invalid'); }
    if (!manifest || typeof manifest.version !== 'string') throw new CommandError('release-invalid');
    // The unsubstituted build placeholder is never a release digest.
    if (build === placeholderBuild) throw new CommandError('release-digest-mismatch');
    let computed: string;
    try { computed = artifactDigest(files, build); } catch { throw new CommandError('release-digest-mismatch'); }
    if (computed !== build) throw new CommandError('release-digest-mismatch');
    return {release: manifest.version, build, files};
}
const execFileAsync = promisify(execFile);
async function defaultBuildRelease(): Promise<string> {
    const repository = repositoryRoot();
    try { await execFileAsync(process.execPath, [path.join(repository, 'packages/browser-extension/build-hotel.mjs')], {cwd: repository, timeout: 120000, maxBuffer: 1024 * 1024}); }
    catch { throw new CommandError('build-failed'); }
    return path.join(repository, 'dist/hotel-browser-extension');
}
const workerIdentifier = 'com.personal-assistant.credential-worker', accessorIdentifier = 'com.personal-assistant.keychain-accessor';
const installedAccessor = () => path.join(os.homedir(), 'Library', 'Application Support', 'Personal Assistant', 'PersonalAssistantKeychainAccessor.app');
/** The bundle's signing leaf certificate (DER) after strict OS verification of the
 * signature and every sealed resource, nested code included, with its identifier. */
async function signingLeaf(bundle: string, identifier: string): Promise<Buffer> {
    await execFileAsync('/usr/bin/codesign', ['--verify', '--strict', '--deep', bundle], {timeout: 60000});
    const {stderr} = await execFileAsync('/usr/bin/codesign', ['-d', '-vv', bundle], {timeout: 60000});
    if (!stderr.split('\n').includes('Identifier=' + identifier)) throw new Error('identifier');
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'hotel-worker-signer-'));
    try {
        await execFileAsync('/usr/bin/codesign', ['-d', '--extract-certificates=' + path.join(directory, 'cert'), bundle], {timeout: 60000});
        return fs.readFileSync(path.join(directory, 'cert0')); // absent for ad-hoc signatures
    } finally { fs.rmSync(directory, {recursive: true, force: true}); }
}
/** Mirrors the accessor's ordinary worker check (BundleCheck.swift WorkerBundle.validate):
 * strict signature and seal, fixed identifier, and the same leaf certificate as the
 * installed accessor. An intact sealed bundle covers its Node, entry.js and dependencies. */
async function verifySignedWorker(bundle: string): Promise<void> {
    const [worker, accessor] = await Promise.all([signingLeaf(bundle, workerIdentifier), signingLeaf(installedAccessor(), accessorIdentifier)]);
    if (!worker.equals(accessor)) throw new Error('signer');
}
/** entry.js is the version pin; the signature check authenticates the whole bundle. */
async function verifyWorkerBundle(bundle: string, expected: string, verifySignature: (bundle: string) => Promise<void>): Promise<void> {
    const {node, entry} = workerLaunch(bundle);
    const regular = (file: string) => { const stat = fs.lstatSync(file, {throwIfNoEntry: false}); return !!stat && stat.isFile() && !stat.isSymbolicLink(); };
    if (!regular(node) || !regular(entry) || sha256(fs.readFileSync(entry)) !== expected) throw new CommandError('worker-invalid');
    try { await verifySignature(bundle); } catch { throw new CommandError('worker-invalid'); }
}
/** Resolve a path that may not exist yet: the real path of its nearest existing ancestor
 * plus the remaining components, so links cannot hide a destination inside the root. */
function resolveDestination(target: string): string {
    let existing = target;
    const rest: string[] = [];
    while (!fs.lstatSync(existing, {throwIfNoEntry: false})) { rest.unshift(path.basename(existing)); existing = path.dirname(existing); }
    return path.join(fs.realpathSync(existing), ...rest);
}
const within = (child: string, parent: string) => child === parent || child.startsWith(parent + path.sep);
/** Copy every installed extension file into a new private directory outside the connection
 * root. The source is read under the profile lock and the shared install lock. */
async function saveBackup(sessions: Sessions, profile: string, root: string, target: string): Promise<number> {
    return sessions.locked(hotelBridgeNamespace, profile, async () => {
        if (!fs.lstatSync(root, {throwIfNoEntry: false})) throw new ReleaseError('setup-required');
        return withInstallLock(root, () => {
            let connection;
            try { connection = readDeviceConnection(root); } catch { throw new ReleaseError('state-invalid'); }
            const realRoot = fs.realpathSync(root), extension = path.join(root, connection.extensionDirectory);
            if (fs.lstatSync(target, {throwIfNoEntry: false})) throw new CommandError('backup-exists');
            const destination = resolveDestination(target);
            if (within(destination, realRoot) || within(destination, fs.realpathSync(extension))) throw new CommandError('backup-inside-installation');
            const files = new Map<string, Buffer>();
            for (const name of fs.readdirSync(extension)) {
                if (!extensionFileName.test(name)) throw new CommandError('backup-invalid', 'The installed extension contains an unsupported entry.');
                files.set(name, readExtensionFile(path.join(extension, name)));
            }
            fs.mkdirSync(destination, {mode: 0o700});
            fs.chmodSync(destination, 0o700);
            for (const [name, bytes] of files) fs.writeFileSync(path.join(destination, name), bytes, {mode: 0o600, flag: 'wx'});
            return files.size;
        });
    });
}

const loadInstruction = (extension: string) => `In the Chrome profile meant for this installation, open chrome://extensions, turn on Developer mode, choose Load unpacked and select ${extension}`;
const reloadInstruction = (extensionId: string) => `In chrome://extensions, click Reload on Personal Assistant — Hotels (${extensionId})`;

/** The person must act before the command can continue, and there is no terminal to wait at. */
class HumanStepRequired extends Error {
    constructor(readonly lines: readonly string[]) { super('human-step-required'); }
}
/** The one point that would ask for Enter. Without a terminal it stops the run instead of reading standard input. */
async function humanStep(deps: CommandDependencies, instruction: string, signal: AbortSignal): Promise<void> {
    if (deps.interactive === false) throw new HumanStepRequired([instruction + '.']);
    await deps.io.confirm(instruction + ', then press Enter.', signal);
}
const plainWord = /^[A-Za-z0-9_.\/:,=+@%-]+$/;
/** One word of the printed operator command line, quoted for a POSIX shell: literal single-quoted text, an apostrophe as \'. */
const quoteWord = (word: string) => plainWord.test(word) ? word : word.split("'").map(part => part ? `'${part}'` : '').join("\\'") || "''";
/** The command to run once the person has acted. An upgrade drops --save-backup and its value: this run
 * already saved the backup, and the rerun must neither refuse that directory nor save the new release. */
function rerunCommand(argv: readonly string[]): string {
    const words = argv[0] === 'upgrade' ? argv.filter((word, index) => word !== '--save-backup' && argv[index - 1] !== '--save-backup') : argv;
    return ['npm', 'run', 'hotel-connector', '--', ...words].map(quoteWord).join(' ');
}

const reloadSettleMs = 4000;
/** Opens the self-reload page of the build on disk. False (manual fallback) when there is no opener or it fails.
 * A running build without a reload page cannot self-reload; the printed manual step then applies. */
async function reloadThroughBrowser(extensionId: string, build: string, deps: CommandDependencies, signal: AbortSignal): Promise<boolean> {
    if (!deps.openBrowserUrl) return false;
    try { await deps.openBrowserUrl(`chrome-extension://${extensionId}/reload.html?build=${build}`); } catch { return false; }
    deps.io.out('Opened the reload page in Chrome. If nothing happens (the running build has no reload page), reload manually: ' + reloadInstruction(extensionId) + '.');
    await deps.delay?.(reloadSettleMs, signal);
    return true;
}

async function installOrUpgrade(args: Arguments, deps: CommandDependencies, signal: AbortSignal): Promise<void> {
    const {io} = deps;
    const sessions = new Sessions(args.root);
    const root = sessions.bridgeRoot(args.profile);
    io.out(`Target: profile ${args.profile}, connection root ${root}`);
    // Refuse before any write when the runtime composition or the inputs are missing.
    const composition = deps.composition;
    if (!composition) throw new CommandError('composition-unavailable');
    const verifySignature = deps.verifyWorkerSignature ?? verifySignedWorker;
    await verifyWorkerBundle(args.worker!, args.workerSha256!, verifySignature);
    const artifact = readRelease(args.releaseDir ?? await (deps.buildRelease ?? defaultBuildRelease)(), args.build!);
    // The one composed capability list (runtime/hello.ts), exactly what the worker advertises.
    const hello: ConnectorHello = connectorHello(artifact.build, artifact.release);
    const verifyHandshake = (discovery: Discovery, handshakeSignal: AbortSignal) => composition.verifyHandshake(discovery, handshakeSignal, root);
    let expectedInstallationId: string | undefined, publishedBuild: string | undefined;
    if (args.mode === 'upgrade') {
        expectedInstallationId = args.installationId;
        if (fs.lstatSync(root, {throwIfNoEntry: false})) {
            try {
                const {discovery} = await readConnectorDiscovery(root);
                expectedInstallationId ??= discovery.installationId;
                publishedBuild = discovery.connector.build;
            } catch { /* resolved below */ }
        }
        if (expectedInstallationId === undefined) {
            // A resumed transaction may already carry its publication identity; otherwise refuse before any write.
            let marker;
            try { marker = fs.lstatSync(root, {throwIfNoEntry: false}) ? readTransition(root) : undefined; } catch { marker = undefined; }
            const persisted = marker?.kind === 'install' && marker.phase !== 'complete' ? marker.publication?.installationId : undefined;
            if (persisted === undefined && fs.lstatSync(root, {throwIfNoEntry: false})) throw new CommandError('identity-required');
        }
        if (args.saveBackup) {
            const count = await saveBackup(sessions, args.profile, root, args.saveBackup);
            io.out(`Saved ${count} installed extension files to ${args.saveBackup}`);
        }
    }
    // First install creates only the connector's v2 record and extension; it does not write the
    // neutral hotel.json settings file that `browser setup` writes (left to CLI integration).
    const profileLock = <T>(work: () => Promise<T>) => sessions.locked(hotelBridgeNamespace, args.profile, () => work());
    const installer = await ConnectorInstaller.begin({root, mode: args.mode === 'install' ? 'first-install' : 'upgrade', profileLock}, {release: artifact.release, build: artifact.build});
    // A resumed transaction keeps its own publication identity.
    expectedInstallationId ??= installer.transition.publication?.installationId;
    if (args.mode === 'upgrade' && expectedInstallationId === undefined) throw new CommandError('identity-required');
    const extensionId = installer.transition.extensionId!;
    const extension = path.join(root, 'extension');
    // A rerun of the command printed at a stop without a terminal: the release is already written.
    const resumedWritten = installer.phase === 'release-written' && deps.interactive === false;
    if (['prepared', 'release-writing', 'release-written'].includes(installer.phase)) {
        const changed = await installer.writeRelease(artifact);
        if (!changed && args.mode === 'upgrade' && publishedBuild === artifact.build) {
            // Same build already installed and published: nothing was written or removed (its transport
            // configuration stays in place), so Chrome needs no reload. Only re-pair and republish follow.
            io.out(`Release ${artifact.release} (build ${artifact.build}) is already installed; no files changed.`);
        } else if (!changed && resumedWritten) {
            // Pairing accepting the expected build is the observation that the person loaded or reloaded it.
            io.out(`Release ${artifact.release} (build ${artifact.build}) is already written; continuing with pairing.`);
        } else {
            io.out(`Wrote release ${artifact.release} (build ${artifact.build}).`);
            // First installation must be loaded by hand once; an upgrade reloads itself through the new build's reload page.
            if (args.mode === 'install' || !await reloadThroughBrowser(extensionId, artifact.build, deps, signal)) {
                await humanStep(deps, args.mode === 'install' ? loadInstruction(extension) : reloadInstruction(extensionId), signal);
            }
        }
    }
    const openInstallationPage = deps.openInstallationPage ?? (async (url: string, pageSignal: AbortSignal) => {
        let opened = false;
        if (deps.openBrowserUrl) {
            try { await deps.openBrowserUrl(url); opened = true; io.out('Opened the installation page in Chrome.'); } catch { /* manual fallback below */ }
        }
        if (!opened) io.out(`Open this page in that Chrome profile within 60 seconds: ${url}`);
        await new Promise<void>(resolve => { if (pageSignal.aborted) resolve(); else pageSignal.addEventListener('abort', () => resolve(), {once: true}); });
    });
    if (installer.phase === 'release-written') {
        await pairAndPublishInstallation(installer, {target: hello, expectedInstallationId: args.mode === 'upgrade' ? expectedInstallationId : undefined,
            intent: args.rePair ? 're-pair' : 'pair', worker: {bundle: args.worker!, verifyBundle: bundle => verifyWorkerBundle(bundle, args.workerSha256!, verifySignature)},
            configuration: composition.configuration, openInstallationPage, verifyHandshake, signal});
        io.out(`Paired${args.rePair ? ' with new pins' : ''}, published discovery and verified the loaded build.`);
    } else if (installer.phase === 'discovery-publishing' || installer.phase === 'discovery-published') {
        // Pins already agree for this transaction: republish the persisted identity, then verify the loaded build.
        const discovery = await installer.publishDiscovery({installationId: installer.transition.publication!.installationId, connector: hello}, composition.configuration);
        const observed = await verifyHandshake(structuredClone(discovery), signal);
        if (signal.aborted) throw new PairingDriverError('cancelled');
        if (!observed || observed.build !== hello.build || canonical(observed) !== canonical(hello)) throw new PairingDriverError('build-mismatch');
        io.out('Republished discovery and verified the loaded build.');
    }
    await installer.protect();
    await installer.complete();
    io.out(`${args.mode === 'install' ? 'Installed' : 'Upgraded to'} release ${artifact.release} for profile ${args.profile}.`);
}

/** Reinstall a saved extension directory in place; the final modes follow the restored
 * manifest version. Identity, pins and the transition marker stay untouched. A 1.0
 * backup republishes its own discovery and is verified through the 1.0 handshake. */
async function restoreBackup(args: Arguments, deps: CommandDependencies, signal: AbortSignal): Promise<void> {
    const {io} = deps;
    const sessions = new Sessions(args.root);
    const root = sessions.bridgeRoot(args.profile);
    io.out(`Target: profile ${args.profile}, connection root ${root}`);
    const backup = new Map<string, string>();
    const source = fs.lstatSync(args.from!, {throwIfNoEntry: false});
    if (!source || !source.isDirectory() || source.isSymbolicLink()) throw new CommandError('backup-invalid');
    for (const name of fs.readdirSync(args.from!).sort()) {
        const file = path.join(args.from!, name), stat = fs.lstatSync(file);
        if (!extensionFileName.test(name) || !stat.isFile() || stat.isSymbolicLink() || stat.size > maxExtensionFileBytes) throw new CommandError('backup-invalid', 'The backup directory contains an unsupported entry.');
        backup.set(name, fs.readFileSync(file, 'utf8'));
    }
    let manifest: {key?: unknown; version?: unknown};
    try { manifest = JSON.parse(backup.get('manifest.json') ?? ''); } catch { throw new CommandError('backup-invalid'); }
    // Fixed rule: the restored manifest's version decides the final modes. Major >= 1 is a
    // 1.0 connector release (protected 0500/0400); major 0 is a 0.3 release, which must stay
    // 0700/0600 because 0.3 readers require exact 0600 files.
    const version = manifest && typeof manifest.version === 'string' && /^\d{1,9}(?:\.\d{1,9}){0,3}$/.test(manifest.version) ? manifest.version : undefined;
    if (version === undefined) throw new CommandError('backup-invalid');
    const protect = Number(version.split('.')[0]) >= 1;
    // A 1.0 release carries the discovery it was published with in its transport configuration.
    const restored = protect ? parseTransportConfiguration(backup.get(transportConfigurationFile))?.discovery : undefined;
    if (protect && !restored) throw new CommandError('backup-invalid', 'The 1.0 backup has no transport configuration.');
    if (protect && !deps.composition) throw new CommandError('composition-unavailable');
    let extensionId = '', published: Discovery | undefined;
    await sessions.locked(hotelBridgeNamespace, args.profile, async () => {
        if (!fs.lstatSync(root, {throwIfNoEntry: false})) throw new ReleaseError('setup-required');
        // Re-sign the restored release's own discovery under this installation's token before any write.
        let signed: SignedDiscovery | undefined;
        if (restored) {
            try { signed = await signDiscovery(readDeviceConnection(root), {installationId: restored.installationId, connector: restored.connector, ordinaryPorts: restored.ordinaryPorts, generation: restored.generation}); }
            catch { throw new ReleaseError('state-invalid'); }
            if (canonical(signed.discovery) !== canonical(restored)) throw new CommandError('backup-invalid', 'The backup\'s transport configuration does not match this installation.');
        }
        await withInstallLock(root, () => {
            let connection;
            try { connection = readDeviceConnection(root); } catch { throw new ReleaseError('state-invalid'); }
            // The backup must belong to this installation's extension identity.
            if (!manifest || manifest.key !== connection.publicKey) throw new CommandError('backup-invalid', 'The backup manifest does not carry this installation\'s extension key.');
            extensionId = connection.extensionId;
            const extension = path.join(root, connection.extensionDirectory);
            unprotectExtension(extension);
            for (const [name, contents] of backup) if (name !== 'manifest.json') atomicExtensionWrite(path.join(extension, name), contents);
            atomicExtensionWrite(path.join(extension, 'manifest.json'), backup.get('manifest.json')!);
            for (const name of fs.readdirSync(extension)) if (!backup.has(name)) fs.unlinkSync(path.join(extension, name));
            // A 1.0 release is re-protected exactly as the installer's protect step does.
            if (protect) protectExtension(extension);
            if (signed) writeSidecar(root, signed);
        });
        if (signed) published = await verifySidecar(root, readDeviceConnection(root));
    });
    io.out(`Restored ${backup.size} files (release ${version}, ${protect ? 'protected 0500/0400' : 'writable 0700/0600 for 0.3'}).`);
    if (!published) { io.out(reloadInstruction(extensionId) + '.'); return; }
    // Without a terminal the manual reload cannot be waited for: the one handshake below decides. It verifies a
    // rerun made after the person reloaded; otherwise the run stops and says what the handshake found.
    const manualReload = !await reloadThroughBrowser(extensionId, published.connector.build, deps, signal);
    const stopsForReload = manualReload && deps.interactive === false;
    if (manualReload && !stopsForReload) await io.confirm(reloadInstruction(extensionId) + ', then press Enter.', signal);
    const unverified = (code: 'handshake-failed' | 'build-mismatch') => !stopsForReload ? new PairingDriverError(code) : new HumanStepRequired([
        code === 'handshake-failed' ? 'The 1.0 handshake with the loaded extension failed.' : 'The 1.0 handshake returned another build than the restored one.',
        reloadInstruction(extensionId) + '.']);
    let observed: ConnectorHello;
    try { observed = await deps.composition!.verifyHandshake(structuredClone(published), signal, root); }
    catch { throw signal.aborted ? new PairingDriverError('cancelled') : unverified('handshake-failed'); }
    if (signal.aborted) throw new PairingDriverError('cancelled');
    if (!observed || canonical(observed) !== canonical(published.connector)) throw unverified('build-mismatch');
    io.out(`Republished the restored discovery and verified the loaded build ${published.connector.build}.`);
}

/** Returns the process exit code: 0 success, 1 failure, 2 usage, 3 the person must act and the printed
 * `Run again:` command should then be run (only without a terminal). */
export async function runConnectorCommand(argv: readonly string[], deps: CommandDependencies): Promise<number> {
    if (argv.includes('--help') || argv.includes('-h')) { deps.io.out(usage); return 0; }
    let args: Arguments;
    try { args = parseArguments(argv); } catch (error) {
        deps.io.err(describeError(error)); deps.io.err(usage); return 2;
    }
    const controller = new AbortController();
    const abort = () => controller.abort();
    deps.signal?.addEventListener('abort', abort, {once: true});
    if (deps.signal?.aborted) controller.abort();
    try {
        if (args.mode === 'restore-backup') await restoreBackup(args, deps, controller.signal);
        else await installOrUpgrade(args, deps, controller.signal);
        return 0;
    } catch (error) {
        if (error instanceof HumanStepRequired) {
            for (const line of error.lines) deps.io.out(line);
            deps.io.out('Run again: ' + rerunCommand(argv));
            return 3;
        }
        deps.io.err('hotel-connector: ' + describeError(error));
        return 1;
    } finally { deps.signal?.removeEventListener('abort', abort); }
}

const realDelay = (ms: number, signal: AbortSignal) => new Promise<void>(resolve => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => { clearTimeout(timer); resolve(); }, {once: true});
});

function terminalIO(): CommandIO {
    return {
        out: line => process.stdout.write(line.endsWith('\n') ? line : line + '\n'),
        err: line => process.stderr.write(line.endsWith('\n') ? line : line + '\n'),
        confirm: (instruction, signal) => new Promise<void>((resolve, reject) => {
            const prompt = createInterface({input: process.stdin, output: process.stdout});
            const cancel = () => { prompt.close(); reject(new PairingDriverError('cancelled')); };
            signal.addEventListener('abort', cancel, {once: true});
            prompt.question(instruction + ' ', () => { signal.removeEventListener('abort', cancel); prompt.close(); resolve(); });
        }),
    };
}
if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
    const controller = new AbortController();
    process.once('SIGINT', () => controller.abort());
    void runConnectorCommand(process.argv.slice(2), {io: terminalIO(), composition: connectorComposition, openBrowserUrl: openInChrome, delay: realDelay, interactive: process.stdin.isTTY === true, signal: controller.signal}).then(code => { process.exitCode = code; });
}
