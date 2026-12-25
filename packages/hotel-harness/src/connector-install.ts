/** Deliberate install / upgrade command of the Personal Assistant (joint) extension's hotel
 * connector.
 *
 * This is the only operator entrypoint to the installer. Ordinary search and auth never
 * import it. Both modes name their target explicitly (`--root`, the fixed profiles root, and
 * `--profile`). Install bootstraps the fixed joint device root; upgrade needs the completed
 * installation. The CLI entry opens the reload and installation pages in Chrome through an
 * injectable opener; a first load of the unpacked extension prints one instruction and waits
 * for the operator.
 *
 * install order (Ruling 5 Q2/Q11): read the built release and check its embedded build
 * digest, write it, pair, publish discovery, deliver the browser transport configuration,
 * verify the loaded build through the 1.0 handshake, then protect and complete. upgrade
 * keeps the pairing and ports, reloads the exact target and verifies it. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {execFile} from 'node:child_process';
import {createInterface} from 'node:readline';
import {pathToFileURL} from 'node:url';
import {promisify} from 'node:util';
import {defaultStateRoot, legacyCandidates, readDeviceConnection, directory as deviceDirectory} from '../../browser-extension/src/install.js';
import {completeJointDevice} from '../../browser-extension/src/device/writer.js';
import {installationInstance,installationInstances,selectTestInstance} from '../../browser-extension/src/installation-instance.mjs';
import {installationRoot,type InstallationTarget} from '../../browser-extension/src/installation-target.js';
import {bounds, connectorProtocol, coreContract, credentialLaneCapability} from '../../browser-extension/src/hotel/connector/core-contract.js';
import {canonical} from '../../browser-extension/src/hotel/connector/credentials/crypto.js';
import {connectorSites, randomHex, sourceSlots, type ConnectorHello, type Discovery} from '../../browser-extension/src/hotel/connector/transport/wire.js';
import {createConnectorHost} from '../../browser-extension/src/hotel/connector/transport/host.js';
import {composedCapabilities, connectorHello} from '../../browser-extension/src/hotel/connector/runtime/hello.js';
import {artifactDigest} from '../../browser-extension/src/hotel/connector/release/artifact-digest.mjs';
import {ConnectorInstaller, browserTransportConfiguration, devicePorts, placeholderBuild, type BrowserTransportConfiguration, type ReleaseArtifact} from '../../browser-extension/src/hotel/connector/release/installer.js';
import {pairAndPublishInstallation, PairingDriverError} from '../../browser-extension/src/hotel/connector/release/pairing-driver.js';
import {PairingIngressError} from '../../browser-extension/src/hotel/connector/release/pairing-ingress.js';
import {testPairingPeer} from '../../browser-extension/src/hotel/connector/release/test-pairing-peer.js';
import {PairingWorkerError, workerLaunch} from '../../browser-extension/src/hotel/connector/release/pairing-worker.js';
import {ReleaseError} from '../../browser-extension/src/hotel/connector/release/errors.js';
import {maxExtensionFileBytes} from '../../browser-extension/src/hotel/connector/release/modes.js';
import {listenerPorts, verifySidecar} from '../../browser-extension/src/hotel/connector/release/sidecar.js';
import {hotelBridgeNamespace,createHotelBridgeState} from '../../hotel-state/src/bridge.js';
import {readConnectorDiscovery} from './connector/client-discovery.js';
import {HotelConnectorClient} from './connector/client.js';
// The CLI entry's real opener: the user's Chrome on macOS. Anything else rejects, which selects the manual fallback.
import {openInChrome} from './connector/wake.js';
import {Sessions,profilesRoot} from './session.js';

export const usage = `Usage: npm run hotel-connector -- <mode> --root <profiles-root> --profile <name> [options]

Deliberately installs or upgrades the Personal Assistant extension's hotel connector for
exactly one named profile. --root (the fixed profiles root) and --profile are always
required. The connection root is <profiles-root>/hotels/<name>/.hotel-browser-bridge-joint
(.hotel-browser-bridge-test for the test installation);
the Hilton, IHG and Marriott profiles named <name> all use it. Install bootstraps the
fixed device root; upgrade needs the completed installation, preserves its pairing and
ports, automatically reloads the exact target and refuses an unsuccessful reload. It
needs no worker. Tests use isolated synthetic state and a synthetic worker.

Modes:
  install          First installation on this device for the profile.
  upgrade          Replace the installed release; keeps identity and pins.

Options:
  --installation joint     The installed extension (default).
  --installation test      Personal Assistant Hidden Test, beside it: its own folder,
                           ID, ports and records. It takes no worker options and
                           never runs the worker or the Keychain accessor.
  --build <sha256>         Approved build digest of the release (required).
  --release-dir <dir>      The built Personal Assistant extension (required).
install only, not with --installation test:
  --worker <bundle>        Absolute path of the signed worker bundle,
                           PersonalAssistantWorker.app (required). Pairing runs
                           its Contents/MacOS/node on Contents/Resources/worker/entry.js.
                           It must pass codesign --verify --strict --deep, be
                           com.personal-assistant.credential-worker, and have the
                           installed accessor's signing certificate.
  --worker-sha256 <sha256> Expected SHA-256 of that bundle's
                           Contents/Resources/worker/entry.js (required).

  --help                   Show this text.
`;

type CommandErrorCode = 'usage' | 'release-invalid' | 'release-digest-mismatch' | 'composition-unavailable' | 'worker-invalid' | 'identity-required';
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
        let hello: ConnectorHello;
        try { hello = structuredClone((await client.host.ready(Date.now() + bounds.admissionDefaultMs, signal)).hello); }
        finally { await client.close(); }
        // Each source's own credential listener (the prepared route) is authenticated by the loaded
        // build with that same hello, so a delivered configuration without them cannot pass.
        if (discovery.sourceCredentialPorts) await verifySourceCredentialListeners(discovery, hello, signal, root);
        return hello;
    },
};
/** One authenticated handshake on each source's reserved credential listener (as the signed worker's
 * prepared peer connects), closed at once; nothing is exchanged. */
export async function verifySourceCredentialListeners(discovery: Discovery, expected: ConnectorHello, signal: AbortSignal, root: string,
    hostFactory: typeof createConnectorHost = createConnectorHost): Promise<void> {
    const {connection} = await readConnectorDiscovery(root);
    for (const site of connectorSites) {
        const slots = sourceSlots(discovery, 'credential', site);
        if (slots.length !== 1) throw new PairingDriverError('build-mismatch');
        const host = await hostFactory({discovery, token: connection.token, slot: slots[0]!, contract: coreContract,
            hello: {clientId: randomHex(), logicVersion: '1.0.0', protocols: [{major: 1, minMinor: 0, maxMinor: 0}], requiredCapabilities: [credentialLaneCapability]}});
        try { if (canonical((await host.ready(Date.now() + bounds.admissionDefaultMs, signal)).hello) !== canonical(expected)) throw new PairingDriverError('build-mismatch'); }
        finally { await host.close(); }
    }
}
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
    /** Not called: the installation always reads --release-dir. Kept only so existing test callers
     * (joint-upgrade-memory and an undetermined suite this removal must not edit) still compile. */
    buildRelease?(): Promise<string>;
    /** Verifies the worker bundle's signature and seal and that it has the accessor's
     * signer; rejects otherwise. Defaults to {@link verifySignedWorker}. Tests inject it. */
    verifyWorkerSignature?(bundle: string): Promise<void>;
    signal?: AbortSignal;
}

type Mode = 'install' | 'upgrade';
interface Arguments {
    mode: Mode; root: string; profile: string; build: string; worker?: string; workerSha256?: string; releaseDir: string;
    deviceRoot: string;
}
const valueFlags = new Set(['--root', '--profile', '--build', '--worker', '--worker-sha256', '--release-dir', '--installation']);
const allowed: Record<Mode, readonly string[]> = {
    install: ['--root', '--profile', '--build', '--worker', '--worker-sha256', '--release-dir', '--installation'],
    upgrade: ['--root', '--profile', '--build', '--worker', '--worker-sha256', '--release-dir', '--installation'],
};
const digest = /^[a-f0-9]{64}$/;
const sha256 = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex');

function parseArguments(argv: readonly string[]): Arguments {
    const [mode, ...rest] = argv;
    if (mode !== 'install' && mode !== 'upgrade') throw new CommandError('usage', mode === undefined ? 'Name a mode.' : 'Unknown mode.');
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
    if (!/^(?=.{1,32}$)[a-z0-9_-]+(?:\.[a-z0-9_-]+)*$/.test(profile)) throw new CommandError('usage', '--profile must be 1-32 characters of a-z, 0-9, _ or -, with single dots only between them.');
    if (!path.isAbsolute(root)) throw new CommandError('usage', '--root must be an absolute path.');
    const installation=flags.get('--installation')??'joint';
    if(installation!=='joint'&&installation!=='test')throw new CommandError('usage','--installation must be joint or test.');
    // Before anything reads the instance's folders. The first test install has no extension ID to name.
    if(installation==='test')selectTestInstance();
    if(path.resolve(root)!==profilesRoot)throw new CommandError('usage','The installation requires the fixed profiles root.');
    if(mode==='upgrade'&&(flags.has('--worker')||flags.has('--worker-sha256')))throw new CommandError('usage','Joint upgrade preserves pairing and excludes worker options.');
    if(installation==='test'&&(flags.has('--worker')||flags.has('--worker-sha256')))throw new CommandError('usage','The test installation excludes worker options.');
    const releaseDir=flags.get('--release-dir'),build=flags.get('--build');
    if(releaseDir===undefined)throw new CommandError('usage','Name the built Personal Assistant extension with --release-dir.');
    if (!build || !digest.test(build)) throw new CommandError('usage', '--build must be the 64-character lowercase hex build digest.');
    const parsed: Arguments = {mode, root: path.resolve(root), deviceRoot: installationRoot('joint'), profile,
        build, worker: flags.get('--worker'), workerSha256: flags.get('--worker-sha256'), releaseDir};
    const needsWorker = mode === 'install' && installation === 'joint';
    if (needsWorker && (!parsed.worker || !path.isAbsolute(parsed.worker))) throw new CommandError('usage', '--worker must be the absolute path of the signed worker bundle.');
    if (needsWorker && (!parsed.workerSha256 || !digest.test(parsed.workerSha256))) throw new CommandError('usage', '--worker-sha256 must be a 64-character lowercase hex digest.');
    if (!path.isAbsolute(parsed.releaseDir)) throw new CommandError('usage', '--release-dir must be an absolute path.');
    return parsed;
}

const guidance: Record<string, string> = {
    'release-invalid': 'The release directory is not a valid built Hotels extension.',
    'release-digest-mismatch': 'The release does not embed the --build digest; rebuild it or pass the approved digest.',
    'composition-unavailable': 'This checkout has no 1.0 browser transport configuration or handshake verifier yet; nothing was changed.',
    'worker-invalid': 'The --worker bundle is not intact and signed like the installed accessor, or its entry.js does not match --worker-sha256.',
    'identity-required': 'No 1.0 discovery records the installation ID; inspect the connection root before retrying.',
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
    'pins-disagree': 'The worker and connector pins disagree; nothing was published. Rerun the same install command; if it fails the same way again, this command cannot repair the installation.',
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
    let manifest: {version?: unknown;name?:unknown};
    try { manifest = JSON.parse(files.get('manifest.json') ?? '') as {version?: unknown;name?:unknown}; } catch { throw new CommandError('release-invalid'); }
    if (!manifest || typeof manifest.version !== 'string') throw new CommandError('release-invalid');
    const {extensionName}=installationInstance();
    if(manifest.name!==extensionName)throw new CommandError('release-invalid',`This installation requires the ${extensionName} artifact.`);
    // The unsubstituted build placeholder is never a release digest.
    if (build === placeholderBuild) throw new CommandError('release-digest-mismatch');
    let computed: string;
    try { computed = artifactDigest(files, build); } catch { throw new CommandError('release-digest-mismatch'); }
    if (computed !== build) throw new CommandError('release-digest-mismatch');
    return {release: manifest.version, build, files};
}
const execFileAsync = promisify(execFile);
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
    {
        try{
            const file=path.join(bundle,'Contents','Resources','worker','manifest.json');
            if(!regular(file)||fs.statSync(file).size>4096)throw Error();
            const manifest=JSON.parse(fs.readFileSync(file,'utf8'));
            if(manifest.jointRecovery!==1||manifest.hotelCredentialChannel!==1||manifest.accessorProtocol?.minimum!==4||manifest.accessorProtocol?.maximum!==4)throw Error();
        }catch{throw new CommandError('worker-invalid');}
    }
}

/** Reserve persisted incumbent endpoints even while their listeners are idle. For the test
 * installation the installed extension is an incumbent too, read from its own literal folders.
 * Read only the established fixed namespaces; malformed occupied state refuses. */
async function incumbentHotelPorts(root:string):Promise<number[]>{
    const ports=new Set<number>();
    const collect=async(location:string)=>{
        if(!fs.lstatSync(location,{throwIfNoEntry:false}))return;
        deviceDirectory(location);
        const connection=readDeviceConnection(location);ports.add(connection.port);
        if(fs.lstatSync(path.join(location,'hotels-connector-v1.json'),{throwIfNoEntry:false})){
            const discovery=await verifySidecar(location,connection);
            for(const port of [...listenerPorts(discovery),discovery.credentialPort])ports.add(port);
        }
    };
    const legacyRoot=defaultStateRoot();
    if(fs.lstatSync(legacyRoot,{throwIfNoEntry:false})){
        deviceDirectory(legacyRoot);
        if(fs.lstatSync(path.join(legacyRoot,'connection.json'),{throwIfNoEntry:false}))await collect(legacyRoot);
        else for(const connection of legacyCandidates(legacyRoot))ports.add(connection.port);
    }
    const {installed}=installationInstances,besideInstalled=installationInstance()!==installed;
    const installedDevice=path.join(path.dirname(legacyRoot),installed.deviceFolder);
    if(besideInstalled&&fs.lstatSync(installedDevice,{throwIfNoEntry:false}))for(const port of devicePorts(installedDevice))ports.add(port);
    for(const source of ['hotels','ihg','hilton','marriott']){
        const parent=path.join(root,source);
        if(!fs.lstatSync(parent,{throwIfNoEntry:false}))continue;
        deviceDirectory(parent);
        for(const entry of fs.readdirSync(parent,{withFileTypes:true})){
            if(!/^(?=.{1,32}$)[a-z0-9_-]+(?:\.[a-z0-9_-]+)*$/.test(entry.name))continue;
            const profile=path.join(parent,entry.name);deviceDirectory(profile);
            await collect(path.join(profile,'.hotel-browser-bridge'));
            if(besideInstalled)await collect(path.join(profile,installed.hotelFolder));
        }
    }
    return [...ports];
}

const loadInstruction = (extension: string) => `In the Chrome profile meant for this installation, open chrome://extensions, turn on Developer mode, choose Load unpacked and select ${extension}`;

const reloadSettleMs = 4000;
/** Opens the self-reload page of the build on disk. False when there is no opener or it fails. */
async function reloadThroughBrowser(extensionId: string, build: string, deps: CommandDependencies, signal: AbortSignal): Promise<boolean> {
    if (!deps.openBrowserUrl) return false;
    try { await deps.openBrowserUrl(`chrome-extension://${extensionId}/reload.html?build=${build}`); } catch { return false; }
    deps.io.out('Opened the joint reload page in Chrome; verifying the target build.');
    await deps.delay?.(reloadSettleMs, signal);
    return true;
}

async function installOrUpgrade(args: Arguments, deps: CommandDependencies, signal: AbortSignal): Promise<void> {
    const {io} = deps;
    const store = new Sessions(args.root), selection = store.select(hotelBridgeNamespace,args.profile);
    const sessions = store.pinned(selection), profile = selection.profile;
    const upgrade=args.mode==='upgrade';
    // No joint identity exists yet. Select only its fixed staging namespace;
    // account aliases and their locks keep the original storage keys.
    const root = path.join(args.root,'hotels',profile,installationInstance().hotelFolder);
    io.out(`Target: profile ${selection.canonicalAlias}, connection root ${root}`);
    // Refuse before any write when the runtime composition or the inputs are missing.
    const composition = deps.composition;
    if (!composition) throw new CommandError('composition-unavailable');
    const verifySignature = deps.verifyWorkerSignature ?? verifySignedWorker;
    const test = installationInstance().id === 'test';
    if(!upgrade&&!test)await verifyWorkerBundle(args.worker!, args.workerSha256!, verifySignature);
    const artifact = readRelease(args.releaseDir, args.build);
    // The one composed capability list (runtime/hello.ts), exactly what the worker advertises.
    const hello: ConnectorHello = connectorHello(artifact.build, artifact.release);
    const verifyHandshake = (discovery: Discovery, handshakeSignal: AbortSignal) => composition.verifyHandshake(discovery, handshakeSignal, root);
    const profileLock = <T>(work: () => Promise<T>) => sessions.locked(hotelBridgeNamespace, profile, () => work());
    const device = {root: args.deviceRoot, release: {...artifact, files: new Map([...artifact.files].map(([name, bytes]) => [name, Buffer.from(bytes)]))},installation:'joint' as const,excludedPorts:await incumbentHotelPorts(args.root)};
    const installer = await ConnectorInstaller.begin({root, mode: upgrade ? 'upgrade' : 'first-install', profileLock, device}, {release: artifact.release, build: artifact.build});
    // A resumed transaction keeps its own publication identity.
    const expectedInstallationId = installer.transition.publication?.installationId??installer.transition.jointUpdate?.publication.installationId;
    if (upgrade && expectedInstallationId === undefined) throw new CommandError('identity-required');
    const extensionId = installer.transition.extensionId!;
    const target:InstallationTarget=Object.freeze({kind:'joint',extensionId});
    const extension = path.join(args.deviceRoot, readDeviceConnection(args.deviceRoot).extensionDirectory);
    if(installer.phase==='complete'){
        // Before any generic preparation/mirror: completed hotel state is
        // rechecked without writes, then authenticated against its exact hello.
        await installer.complete();
        createHotelBridgeState().readHotelBridge(args.root,profile,target);
        const {discovery}=await readConnectorDiscovery(root);
        const observed=await verifyHandshake(discovery,signal);
        if(signal.aborted)throw new PairingDriverError('cancelled');
        if(canonical(observed)!==canonical(hello))throw new PairingDriverError('build-mismatch');
        await completeJointDevice({release:device!.release,owner:installer.transition.device!.owner,expectedExtensionId:extensionId,
            ...(installer.transition.jointUpdate?{transaction:installer.transaction}:{})});
        io.out('Joint installation already complete; validated without pairing, reload or mirroring.');
        // Observed live (r1): an installation published before the per-source credential listeners. They
        // are added only by a build-changing joint upgrade; a same-build run changes nothing.
        if(!discovery.sourceCredentialPorts)io.out('This installation has no per-source credential listeners, so saved hotel sign-in cannot start; the next joint upgrade to a new build adds them.');
        return;
    }
    if(upgrade){
        if(!installer.transition.jointUpdate)throw new ReleaseError('state-invalid');
        if(['prepared','release-writing','release-written'].includes(installer.phase))await installer.writeRelease(artifact);
        let discovery: Discovery;
        if(['release-written','discovery-publishing','discovery-published'].includes(installer.phase)){
            discovery=await installer.publishDiscovery({installationId:expectedInstallationId!,connector:hello},composition.configuration);
        }else discovery=(await readConnectorDiscovery(root)).discovery;
        // Configuration is durable on both trees before the same-ID reload.
        // Retrying this explicit, still-fenced update never replays provider work.
        if(!await reloadThroughBrowser(extensionId,artifact.build,deps,signal))throw new PairingDriverError('page-failed');
        const observed=await verifyHandshake(discovery,signal);
        if(signal.aborted)throw new PairingDriverError('cancelled');
        if(canonical(observed)!==canonical(hello))throw new PairingDriverError('build-mismatch');
        await installer.protect();
        createHotelBridgeState().readHotelBridge(args.root,profile,target);
        await installer.complete();
        await completeJointDevice({release:device!.release,owner:installer.transition.device!.owner,
            expectedExtensionId:extensionId,transaction:installer.transaction});
        io.out(`Upgraded joint release to ${artifact.release}; automatically reloaded and verified the exact build.`);
        return;
    }
    if (['prepared', 'release-writing', 'release-written'].includes(installer.phase)) {
        await installer.writeRelease(artifact);
        io.out(`Wrote release ${artifact.release} (build ${artifact.build}).`);
        // The first installation must be loaded by hand once.
        await deps.io.confirm(loadInstruction(extension)+`; if ${installationInstance().extensionName} (${extensionId}) is already loaded, reload it instead, then press Enter.`,signal);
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
        await pairAndPublishInstallation(installer, {target: hello, expectedInstallationId: undefined,
            ...test ? {peer: {pair: testPairingPeer(), port: readDeviceConnection(root).port}} : {worker: {bundle: args.worker!,target, verifyBundle: bundle => verifyWorkerBundle(bundle, args.workerSha256!, verifySignature)}},
            configuration: composition.configuration, openInstallationPage, verifyHandshake, signal});
        io.out('Paired, published discovery and verified the loaded build.');
    } else if (installer.phase === 'discovery-publishing' || installer.phase === 'discovery-published') {
        // Pins already agree for this transaction: republish the persisted identity, then verify the loaded build.
        const discovery = await installer.publishDiscovery({installationId: installer.transition.publication!.installationId, connector: hello}, composition.configuration);
        const observed = await verifyHandshake(structuredClone(discovery), signal);
        if (signal.aborted) throw new PairingDriverError('cancelled');
        if (!observed || observed.build !== hello.build || canonical(observed) !== canonical(hello)) throw new PairingDriverError('build-mismatch');
        io.out('Republished discovery and verified the loaded build.');
    }
    // A crash after protection still needs a current authenticated loaded hello.
    if(['protected','protecting'].includes(installer.phase)){
        const {discovery}=await readConnectorDiscovery(root),observed=await verifyHandshake(discovery,signal);
        if(signal.aborted)throw new PairingDriverError('cancelled');
        if(canonical(observed)!==canonical(hello))throw new PairingDriverError('build-mismatch');
    }
    await installer.protect();
    await profileLock(async()=>{
        const settings=createHotelBridgeState();
        if(fs.lstatSync(path.join(root,'hotel.json'),{throwIfNoEntry:false}))settings.readHotelBridge(args.root,profile,target);
        else settings.writeHotelBridgeSettings(args.root,profile,target);
    });
    await installer.complete();
    await completeJointDevice({release:device.release,owner:installer.transition.device!.owner,expectedExtensionId:extensionId});
    if(test){
        const {connection,discovery}=await readConnectorDiscovery(root);
        io.out(`Extension ID: ${extensionId}`);
        io.out(`Its ports: ${[...devicePorts(args.deviceRoot),connection.port,...listenerPorts(discovery)].join(' ')}`);
        io.out(`Ports of the other installations on this Mac: ${device.excludedPorts.join(' ')}`);
    }
    io.out(`Installed release ${artifact.release} for profile ${selection.canonicalAlias}.`);
}

/** Returns the process exit code: 0 success, 1 failure, 2 usage. */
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
        await installOrUpgrade(args, deps, controller.signal);
        return 0;
    } catch (error) {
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
    void runConnectorCommand(process.argv.slice(2), {io: terminalIO(), composition: connectorComposition, openBrowserUrl: openInChrome, delay: realDelay, signal: controller.signal}).then(code => { process.exitCode = code; });
}
