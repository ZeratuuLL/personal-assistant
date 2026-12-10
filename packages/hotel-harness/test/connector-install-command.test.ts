// Offline N9a-4 acceptance: the deliberate install/upgrade/restore-backup command
// against synthetic temporary roots, a synthetic signed-worker process, the real
// installer/driver/ingress/installation page with in-memory Chrome APIs, and a
// stubbed 1.0 handshake verifier. No Chrome, Keychain or everyday state is used.
import '../../browser-extension/test/fixtures/legacy-install/isolated-home.js';
import test, {type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {WebSocket} from 'ws';
import {runConnectorCommand, usage, type CommandDependencies} from '../src/connector-install.js';
import {artifactDigest} from '../../browser-extension/src/hotel/connector/release/artifact-digest.mjs';
import {readTransition} from '../../browser-extension/src/hotel/connector/release/transition.js';
import {browserTransportConfiguration} from '../../browser-extension/src/hotel/connector/release/installer.js';
import {transportConfigurationFile} from '../../browser-extension/src/hotel/connector/runtime/configuration.js';
import {InstallationIngress} from '../../browser-extension/src/hotel/connector/credentials/installation-ingress.js';
import {runInstallationPage, type PageSocket} from '../../browser-extension/src/hotel/connector/credentials/installation-page.js';
import {installationCapabilityFile} from '../../browser-extension/src/hotel/connector/credentials/installation-constants.js';
import {generateIdentity, loadPinned} from '../../browser-extension/src/hotel/connector/credentials/crypto.js';
import {installationStorageKey} from '../../browser-extension/src/hotel/installation.js';
import {readDeviceConnection} from '../../browser-extension/src/install.js';
import {fileIdentityStore} from '../../credential-worker/src/hotel-credential-channel/store.js';
import {memoryIdentityStore, memoryStorage, portPair} from '../../browser-extension/test/fixtures/connector-pairing-ingress.js';
import {modelSealVerifier, workerBundle} from '../../browser-extension/test/fixtures/worker-bundle.js';
import type {ConnectorHello} from '../../browser-extension/src/hotel/connector/transport/wire.js';
import {bounds} from '../../browser-extension/src/hotel/connector/contract.js';
import {hotelBridgeState} from '../../hotel-state/src/bridge.js';
import {LocalHotelOperation} from '../src/connector/operation.js';
import {LocalHotelState} from '../src/connector/state.js';
import {Sessions} from '../src/session.js';

const testOptions = {timeout: 180000};
const zero = '0'.repeat(64);
const modeOf = (file: string) => fs.lstatSync(file).mode & 0o7777;
const sha256 = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex');

/** A synthetic built release whose worker.js embeds its own artifact digest. */
function writeRelease(directory: string, version: string): string {
    const files = (embedded: string) => new Map([
        ['manifest.json', JSON.stringify({manifest_version: 3, name: 'Synthetic Hotels', version})],
        ['worker.js', `const BUILD_DIGEST = ${JSON.stringify(embedded)};\n// synthetic release ${version}\n`],
        ['install.html', '<!doctype html>'],
    ]);
    const digest = artifactDigest(files(zero), zero);
    assert.equal(artifactDigest(files(digest), digest), digest);
    fs.mkdirSync(directory, {recursive: true, mode: 0o700});
    for (const [name, contents] of files(digest)) fs.writeFileSync(path.join(directory, name), contents, {mode: 0o600});
    return digest;
}

async function commandFixture(t: TestContext, realWorker = false) {
    const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'n9a-4-')));
    fs.chmodSync(home, 0o700);
    const profilesRoot = path.join(home, 'profiles'), profile = 'dev-test';
    const root = path.join(profilesRoot, 'hotels', profile, '.hotel-browser-bridge'), extension = path.join(root, 'extension');
    // The real worker entry pairs under this process's (isolated) HOME, as the installer's child inherits it.
    const workerHome = realWorker ? os.homedir() : path.join(home, 'worker-home'), workerDirectory = path.join(workerHome, 'Library/Application Support/Personal Assistant/hotel-credential-worker');
    fs.mkdirSync(workerDirectory, {recursive: true, mode: 0o700});
    const invocations = path.join(home, 'invocations.jsonl');
    const playwright = path.join(home, 'playwright-substitute.mjs');
    fs.writeFileSync(playwright, 'export const chromium = new Proxy({}, {get() { throw new Error("Unexpected Playwright access"); }});\n');
    const {bundle: executable, entrySha256: workerSha256} = await workerBundle(home, realWorker ? {real: true, playwright} : {source: `import fs from 'node:fs';
import {runHotelPairingMode} from './packages/credential-worker/src/hotel-credential-channel/pairing-mode.ts';
process.env.HOME = ${JSON.stringify(workerHome)};
fs.appendFileSync(${JSON.stringify(invocations)}, JSON.stringify({pid: process.pid, args: process.argv.slice(2), node: process.execPath, entry: process.argv[1]}) + '\\n', {mode: 0o600});
if (process.argv.length !== 3 || process.argv[2] !== '--hotel-pairing') process.exit(91);
await runHotelPairingMode();`});
    const releases = {
        '1.0.0': {dir: path.join(home, 'release-1.0.0'), build: ''},
        '1.0.1': {dir: path.join(home, 'release-1.0.1'), build: ''},
    };
    for (const [version, release] of Object.entries(releases)) release.build = writeRelease(release.dir, version);
    // In-memory connector (extension service worker) state survives across runs, like Chrome storage.
    const storage = memoryStorage(), connector = memoryIdentityStore();
    const out: string[] = [], err: string[] = [], history: string[] = [], confirmations: string[] = [], pages: string[] = [];
    let loadedBuild = '', handshake: ((hello: ConnectorHello) => ConnectorHello) | undefined, handshakeCalls = 0;
    const ports: ReturnType<typeof portPair>[] = [];
    const deps: CommandDependencies = {
        verifyWorkerSignature: modelSealVerifier(executable),
        io: {out: line => { out.push(line); history.push(line); }, err: line => { err.push(line); history.push(line); }, confirm: async instruction => { confirmations.push(instruction); history.push(instruction); }},
        composition: {
            configuration: browserTransportConfiguration,
            verifyHandshake: async discovery => {
                handshakeCalls++;
                if (!connector.pin || discovery.installationId !== connector.pin.local.installationId) throw new Error('unpaired publication');
                if (!fs.existsSync(path.join(extension, transportConfigurationFile)) || fs.existsSync(path.join(extension, installationCapabilityFile))) throw new Error('handshake before configuration');
                const observed = {...discovery.connector, build: loadedBuild};
                return handshake ? handshake(observed) : observed;
            },
        },
        openInstallationPage: (url, signal) => simulatePage(url, signal),
    };
    // Simulates the operator opening install.html in Chrome: the real page against the real ingress.
    async function simulatePage(url: string, signal: AbortSignal): Promise<void> {
        {
            pages.push(url);
            const id = readDeviceConnection(root).extensionId, pageUrl = `chrome-extension://${id}/install.html`;
            if (url !== pageUrl) throw new Error('unexpected page URL');
            const ingress = new InstallationIngress({extensionId: id, pageUrl, build: loadedBuild, storage, identityStore: connector,
                readConfig: async name => fs.readFileSync(path.join(extension, name), 'utf8')});
            const pair = portPair({id, url: pageUrl, origin: `chrome-extension://${id}`, frameId: 0, tab: {id: 7}});
            ports.push(pair); signal.addEventListener('abort', () => pair.page.disconnect(), {once: true});
            ingress.handleConnect(pair.worker);
            await runInstallationPage({runtime: {getURL: name => `chrome-extension://${id}/${name}`, connect: () => pair.page},
                fetch: async requested => {
                    const name = requested.split('/').pop()!;
                    if (name === installationCapabilityFile) throw new Error('page accessed capability');
                    return {ok: true, text: async () => fs.readFileSync(path.join(extension, name), 'utf8')};
                }, openSocket: socketUrl => new WebSocket(socketUrl, {origin: `chrome-extension://${id}`}) as unknown as PageSocket,
                topLevel: true, status: () => {}, close: () => {}});
        }
    }
    // Rule 11: the opener is injected; nothing here can open Chrome. Both URLs go through it, with no stdin Enter.
    const opened: string[] = [], pageRuns: Promise<void>[] = [], pageControllers: AbortController[] = [];
    let openerFails = false;
    const useBrowserOpener = (options: {fail?: boolean} = {}) => {
        openerFails = options.fail ?? false;
        delete deps.openInstallationPage;
        deps.delay = async () => {};
        deps.openBrowserUrl = async url => {
            if (openerFails) throw new Error('no browser');
            opened.push(url);
            if (url.endsWith('/install.html')) { const controller = new AbortController(); pageControllers.push(controller); pageRuns.push(simulatePage(url, controller.signal)); }
        };
    };
    t.after(() => {
        for (const controller of pageControllers) controller.abort();
        for (const pair of ports) pair.page.disconnect();
        if (fs.existsSync(extension)) { fs.chmodSync(extension, 0o700); for (const file of fs.readdirSync(extension)) fs.chmodSync(path.join(extension, file), 0o600); }
        fs.rmSync(home, {recursive: true, force: true});
    });
    const base = (version: keyof typeof releases) => ['--root', profilesRoot, '--profile', profile, '--build', releases[version].build,
        '--worker', executable, '--worker-sha256', workerSha256, '--release-dir', releases[version].dir];
    return {home, profilesRoot, profile, root, extension, workerDirectory, executable, invocations, workerSha256, releases, storage, connector, deps,
        out, err, history, confirmations, pages, base, opened, pageRuns, useBrowserOpener,
        operatorOpens: (url: string) => { const controller = new AbortController(); pageControllers.push(controller); pageRuns.push(simulatePage(url, controller.signal)); },
        get handshakeCalls() { return handshakeCalls; },
        set handshake(value: typeof handshake) { handshake = value; },
        /** The extension Chrome has loaded reports this build after load/reload. */
        run: (argv: string[], version: keyof typeof releases) => { loadedBuild = releases[version].build; out.length = 0; err.length = 0; return runConnectorCommand(argv, deps); },
        snapshot: (file: string) => fs.readFileSync(file),
    };
}
const assertProtected = (extension: string) => {
    assert.equal(modeOf(extension), 0o500);
    for (const name of fs.readdirSync(extension)) assert.equal(modeOf(path.join(extension, name)), 0o400);
};

test('first install then upgrade: release, pairing, publication and handshake in order, identity preserved', testOptions, async t => {
    const f = await commandFixture(t);
    assert.equal(await f.run(['install', ...f.base('1.0.0')], '1.0.0'), 0, f.err.join('\n'));
    assert.deepEqual(f.err, []);
    assert.match(f.out[0]!, new RegExp(`^Target: profile dev-test, connection root ${f.root}$`));
    assert.equal(f.confirmations.length, 1);
    assert.match(f.confirmations[0]!, /chrome:\/\/extensions.*Load unpacked and select .*\.hotel-browser-bridge\/extension, then press Enter\.$/);
    assert.match(f.out.at(-1)!, /^Installed release 1\.0\.0 for profile dev-test\.$/);
    const connection = readDeviceConnection(f.root);
    assert.deepEqual(f.pages, [`chrome-extension://${connection.extensionId}/install.html`]);
    assert.equal(readTransition(f.root)?.phase, 'complete');
    assertProtected(f.extension);
    const installationId = f.storage.data[installationStorageKey] as string;
    const worker = await loadPinned(fileIdentityStore(f.workerDirectory), 'signed-worker');
    assert.equal(worker.pin.peer.keyId, f.connector.pin!.local.keyId);
    assert.equal(f.handshakeCalls, 1);
    const connectionBytes = f.snapshot(path.join(f.root, 'connection.json')), workerIdentity = f.snapshot(path.join(f.workerDirectory, 'identity.json'));

    // Upgrade: identity from the published discovery; Chrome is told to reload, not to load.
    assert.equal(await f.run(['upgrade', ...f.base('1.0.1')], '1.0.1'), 0, f.err.join('\n'));
    assert.match(f.confirmations[1]!, new RegExp(`^In chrome://extensions, click Reload on Personal Assistant — Hotels \\(${connection.extensionId}\\), then press Enter\\.$`));
    assert.match(f.out.at(-1)!, /^Upgraded to release 1\.0\.1 for profile dev-test\.$/);
    assert.equal(JSON.parse(fs.readFileSync(path.join(f.extension, 'manifest.json'), 'utf8')).version, '1.0.1');
    assert.equal(f.storage.data[installationStorageKey], installationId);
    assert.deepEqual(f.snapshot(path.join(f.root, 'connection.json')), connectionBytes);
    assert.deepEqual(f.snapshot(path.join(f.workerDirectory, 'identity.json')), workerIdentity);
    assertProtected(f.extension);
    assert.equal(f.handshakeCalls, 2);
    const invocations = fs.readFileSync(f.invocations, 'utf8').trim().split('\n').map(row => JSON.parse(row));
    assert.deepEqual(invocations.map(row => row.args), [['--hotel-pairing'], ['--hotel-pairing']]);
    // The bundle's own Node runs the bundle's entry.js, as the native accessor launches it.
    for (const row of invocations) assert.deepEqual([row.node, row.entry], [path.join(f.executable, 'Contents/MacOS/node'), path.join(f.executable, 'Contents/Resources/worker/entry.js')]);
});

test('B5-2: after a deliberate upgrade completes, the first ordinary operation is admitted within its existing deadline with no added delay', testOptions, async t => {
    const f = await commandFixture(t);
    assert.equal(await f.run(['install', ...f.base('1.0.0')], '1.0.0'), 0, f.err.join('\n'));
    assert.equal(await f.run(['upgrade', ...f.base('1.0.1')], '1.0.1'), 0, f.err.join('\n'));
    assert.match(f.out.at(-1)!, /^Upgraded to release 1\.0\.1 for profile dev-test\.$/);
    const completed = Date.now();
    // An ordinary bound Hilton profile on the upgraded root, with the real profile locks.
    const sessions = new Sessions(f.profilesRoot);
    hotelBridgeState.writeHotelBridgeSettings(f.profilesRoot, f.profile);
    const admissions: number[] = [];
    const op = await LocalHotelOperation.open({state: new LocalHotelState('hilton', f.profile, sessions), logicVersion: '1.0.0', purpose: 'search', requiredMethods: ['tab.create'],
        connect: async options => {
            admissions.push(options.admissionMs!);
            const reference = {owner: {clientId: options.hello.clientId, operationId: 'a'.repeat(32), epoch: 'b'.repeat(32)}, resumeProof: 'f'.repeat(64), deadline: Date.now() + bounds.operationDefaultMs};
            return {open: async () => reference, call: async () => ({}) as never,
                cancel: async () => ({cancelled: true, effects: 'none', cleanup: 'complete'}), finish: async () => ({closed: true, cleanup: 'complete'}), close: async () => {}};
        }});
    const admitted = Date.now();
    await op.close();
    assert.deepEqual(admissions, [bounds.admissionDefaultMs], 'the existing admission deadline, unchanged');
    assert.ok(admitted - completed < 5000, `admitted ${admitted - completed} ms after completion`);
});
test('install pairs with the real worker entry, launched from a bundle laid out as build-install.sh packages it', testOptions, async t => {
    const f = await commandFixture(t, true);
    t.after(() => fs.rmSync(f.workerDirectory, {recursive: true, force: true}));
    assert.equal(await f.run(['install', ...f.base('1.0.0')], '1.0.0'), 0, f.err.join('\n'));
    const worker = await loadPinned(fileIdentityStore(f.workerDirectory), 'signed-worker');
    assert.equal(worker.pin.peer.keyId, f.connector.pin!.local.keyId);
    assert.equal(readTransition(f.root)?.phase, 'complete');
    // A digest other than entry.js's (here, the bundle's Node) is refused before any write.
    const nodeDigest = sha256(fs.readFileSync(path.join(f.executable, 'Contents/MacOS/node')));
    assert.equal(await f.run(['upgrade', ...f.base('1.0.1').map(value => value === f.workerSha256 ? nodeDigest : value)], '1.0.1'), 1);
    assert.match(f.err[0]!, /^hotel-connector: worker-invalid: /);
});

test('a bundle failing signature/seal verification is refused before any write: substituted node, modified ws, default codesign check', testOptions, async t => {
    const f = await commandFixture(t);
    const marker = path.join(f.home, 'substitute-ran');
    const refused = async () => {
        assert.equal(await f.run(['install', ...f.base('1.0.0')], '1.0.0'), 1);
        assert.deepEqual(f.err, ['hotel-connector: worker-invalid: The --worker bundle is not intact and signed like the installed accessor, or its entry.js does not match --worker-sha256.']);
        assert.equal(fs.existsSync(f.root), false, 'no extension or connection write');
        assert.equal(fs.existsSync(f.invocations), false); assert.equal(fs.existsSync(marker), false);
    };
    // A substituted Node with entry.js unchanged.
    const node = path.join(f.executable, 'Contents/MacOS/node'), original = path.join(f.home, 'node-original');
    fs.renameSync(node, original);
    fs.writeFileSync(node, `#!/bin/sh\ntouch ${JSON.stringify(marker)}\nexec ${JSON.stringify(original)} "$@"\n`, {mode: 0o755});
    await refused();
    fs.rmSync(node); fs.renameSync(original, node);
    // A modified dependency with entry.js unchanged.
    const ws = path.join(f.executable, 'Contents/Resources/worker/node_modules/ws/wrapper.mjs'), wsBytes = fs.readFileSync(ws);
    fs.appendFileSync(ws, `\nimport {writeFileSync} from 'node:fs'; writeFileSync(${JSON.stringify(marker)}, '');\n`);
    await refused();
    fs.writeFileSync(ws, wsBytes);
    // The default verifier (real codesign, read-only) refuses this unsigned bundle.
    const injected = f.deps.verifyWorkerSignature; f.deps.verifyWorkerSignature = undefined;
    await refused();
    f.deps.verifyWorkerSignature = injected;
    assert.equal(await f.run(['install', ...f.base('1.0.0')], '1.0.0'), 0, f.err.join('\n'));
});

test('re-pair replaces pins only with --re-pair; without it a changed connector identity cannot pair', testOptions, async t => {
    const f = await commandFixture(t);
    assert.equal(await f.run(['install', ...f.base('1.0.0')], '1.0.0'), 0, f.err.join('\n'));
    const installationId = f.storage.data[installationStorageKey] as string;
    const workerPin = f.snapshot(path.join(f.workerDirectory, 'pin.json'));
    f.connector.identity = await generateIdentity('connector', installationId);
    assert.equal(await f.run(['upgrade', ...f.base('1.0.1')], '1.0.1'), 1);
    assert.match(f.err.join('\n'), /^hotel-connector: (worker-protocol|worker-exited): /);
    assert.deepEqual(f.snapshot(path.join(f.workerDirectory, 'pin.json')), workerPin);
    assert.equal(readTransition(f.root)?.phase, 'release-written');
    // The same upgrade with explicit intent resumes the unfinished transaction and re-pairs.
    assert.equal(await f.run(['upgrade', ...f.base('1.0.1'), '--re-pair'], '1.0.1'), 0, f.err.join('\n'));
    assert.ok(f.out.includes('Paired with new pins, published discovery and verified the loaded build.'));
    const worker = await loadPinned(fileIdentityStore(f.workerDirectory), 'signed-worker');
    assert.equal(worker.pin.peer.keyId, f.connector.identity.identity.keyId);
    assert.equal(worker.pin.pairingTranscriptDigest, f.connector.pin!.pairingTranscriptDigest);
    assert.equal(f.storage.data[installationStorageKey], installationId);
    assertProtected(f.extension);
});

test('restore-backup reinstalls the saved extension, republishes its discovery and verifies the handshake; identity untouched', testOptions, async t => {
    const f = await commandFixture(t);
    assert.equal(await f.run(['install', ...f.base('1.0.0')], '1.0.0'), 0, f.err.join('\n'));
    const installed = new Map(fs.readdirSync(f.extension).map(name => [name, f.snapshot(path.join(f.extension, name))]));
    const sidecar = path.join(f.root, 'hotels-connector-v1.json'), installedSidecar = f.snapshot(sidecar);
    const backup = path.join(f.home, 'backup-1.0.0');
    assert.equal(await f.run(['upgrade', ...f.base('1.0.1'), '--save-backup', backup], '1.0.1'), 0, f.err.join('\n'));
    assert.ok(f.out.includes(`Saved ${installed.size} installed extension files to ${backup}`));
    assert.equal(modeOf(backup), 0o700);
    assert.notDeepEqual(f.snapshot(sidecar), installedSidecar);
    const keep = ['connection.json', 'hotels-connector-transition.json'].map(name => path.join(f.root, name));
    const before = keep.map(f.snapshot), pins = [f.snapshot(path.join(f.workerDirectory, 'pin.json')), structuredClone(f.connector.pin)];
    const handshakes = f.handshakeCalls, confirmations = f.confirmations.length;
    assert.equal(await f.run(['restore-backup', '--root', f.profilesRoot, '--profile', f.profile, '--from', backup], '1.0.0'), 0, f.err.join('\n'));
    assert.deepEqual(new Map(fs.readdirSync(f.extension).map(name => [name, f.snapshot(path.join(f.extension, name))])), installed);
    // The restored release's own discovery (hello, generation, ports) is published again, byte for byte.
    assert.deepEqual(f.snapshot(sidecar), installedSidecar);
    assert.deepEqual(keep.map(f.snapshot), before);
    assert.deepEqual([f.snapshot(path.join(f.workerDirectory, 'pin.json')), f.connector.pin], pins);
    assertProtected(f.extension);
    assert.ok(f.out.includes(`Restored ${installed.size} files (release 1.0.0, protected 0500/0400).`));
    assert.match(f.confirmations.at(-1)!, /^In chrome:\/\/extensions, click Reload on Personal Assistant — Hotels \([a-p]{32}\), then press Enter\.$/);
    assert.equal(f.confirmations.length, confirmations + 1);
    assert.equal(f.handshakeCalls, handshakes + 1);
    assert.equal(f.out.at(-1), `Republished the restored discovery and verified the loaded build ${f.releases['1.0.0'].build}.`);
    // The restored release loaded with another build fails the handshake check.
    assert.equal(await f.run(['restore-backup', '--root', f.profilesRoot, '--profile', f.profile, '--from', backup], '1.0.1'), 1);
    assert.match(f.err[0]!, /^hotel-connector: build-mismatch: /);
    assert.ok(!fs.readdirSync(f.root).some(name => /^\.extension-(staging|backup)-|^\.extension-install-lock/.test(name)));
    // A backup of another extension identity is refused without change.
    const foreign = path.join(f.home, 'foreign');
    fs.mkdirSync(foreign, {mode: 0o700});
    fs.writeFileSync(path.join(foreign, 'manifest.json'), JSON.stringify({manifest_version: 3, name: 'x', version: '0.3.16', key: 'AAAA'}));
    assert.equal(await f.run(['restore-backup', '--root', f.profilesRoot, '--profile', f.profile, '--from', foreign], '1.0.0'), 1);
    assert.equal(f.err[0], "hotel-connector: backup-invalid: The backup manifest does not carry this installation's extension key.");
    assert.deepEqual(new Map(fs.readdirSync(f.extension).map(name => [name, f.snapshot(path.join(f.extension, name))])), installed);
});

test('every mode refuses without an explicitly named profile or root and creates nothing', testOptions, async t => {
    const f = await commandFixture(t);
    const withoutProfile = (argv: string[]) => argv.filter((value, index) => value !== '--profile' && argv[index - 1] !== '--profile');
    for (const argv of [
        withoutProfile(['install', ...f.base('1.0.0')]),
        withoutProfile(['upgrade', ...f.base('1.0.0')]),
        ['restore-backup', '--root', f.profilesRoot, '--from', f.home],
    ]) {
        assert.equal(await f.run(argv, '1.0.0'), 2);
        assert.equal(f.err[0], 'usage: Name the target profile with --profile; there is no default profile.');
        assert.equal(f.err[1], usage);
    }
    assert.equal(await f.run(['install', '--profile', f.profile, '--build', f.releases['1.0.0'].build], '1.0.0'), 2);
    assert.equal(f.err[0], 'usage: Name the profiles root with --root; there is no default root.');
    assert.equal(await f.run(['install', '--root', 'relative', '--profile', f.profile], '1.0.0'), 2);
    assert.equal(f.err[0], 'usage: --root must be an absolute path.');
    // A dotted profile name passes the name check, so the next refusal is the root's; malformed dots do not.
    assert.equal(await f.run(['install', '--root', 'relative', '--profile', 'lifeng.wei'], '1.0.0'), 2);
    assert.equal(f.err[0], 'usage: --root must be an absolute path.');
    for (const profile of ['.wei', 'lifeng.', 'lifeng..wei', 'lifeng.wei\n']) {
        assert.equal(await f.run(['install', '--root', 'relative', '--profile', profile], '1.0.0'), 2);
        assert.equal(f.err[0], 'usage: --profile must be 1-32 characters of a-z, 0-9, _ or -, with single dots only between them.');
    }
    assert.equal(await f.run([], '1.0.0'), 2);
    assert.equal(f.err[0], 'usage: Name a mode.');
    assert.equal(await f.run(['install', ...f.base('1.0.0'), '--re-pair'], '1.0.0'), 2);
    assert.equal(f.err[0], 'usage: An argument is not a supported option of install.');
    assert.equal(fs.existsSync(f.profilesRoot), false);
    assert.equal(fs.existsSync(f.invocations), false);
    assert.equal(await runConnectorCommand(['--help'], f.deps), 0);
    assert.equal(f.out.at(-1), usage);
});

test('failures print one fixed actionable line and leave nothing half-claimed', testOptions, async t => {
    const f = await commandFixture(t);
    const line = () => { assert.equal(f.err.length, 1); return f.err[0]; };
    // Missing runtime composition refuses before any write.
    const composition = f.deps.composition; f.deps.composition = undefined;
    assert.equal(await f.run(['install', ...f.base('1.0.0')], '1.0.0'), 1);
    assert.equal(line(), 'hotel-connector: composition-unavailable: This checkout has no 1.0 browser transport configuration or handshake verifier yet; nothing was changed.');
    f.deps.composition = composition;
    // A wrong worker digest or a release without the approved embedded digest refuses before any write.
    const badWorker = f.base('1.0.0').map(value => value === f.workerSha256 ? 'a'.repeat(64) : value);
    assert.equal(await f.run(['install', ...badWorker], '1.0.0'), 1);
    assert.equal(line(), 'hotel-connector: worker-invalid: The --worker bundle is not intact and signed like the installed accessor, or its entry.js does not match --worker-sha256.');
    const wrongBuild = f.base('1.0.0').map(value => value === f.releases['1.0.0'].build ? f.releases['1.0.1'].build : value);
    assert.equal(await f.run(['install', ...wrongBuild], '1.0.0'), 1);
    assert.equal(line(), 'hotel-connector: release-digest-mismatch: The release does not embed the --build digest; rebuild it or pass the approved digest.');
    assert.equal(fs.existsSync(f.root), false);
    // Upgrade without an installation.
    assert.equal(await f.run(['upgrade', ...f.base('1.0.0'), '--installation-id', 'c'.repeat(64)], '1.0.0'), 1);
    assert.equal(line(), 'hotel-connector: setup-required: No installation exists for this profile; use install for a first installation.');
    assert.equal(fs.existsSync(f.root), false);
    // A wrong loaded build leaves the transaction unfinished and unprotected; the rerun resumes and completes.
    f.handshake = hello => ({...hello, build: 'a'.repeat(64)});
    assert.equal(await f.run(['install', ...f.base('1.0.0')], '1.0.0'), 1);
    assert.equal(line(), 'hotel-connector: build-mismatch: The loaded extension is not the expected build; reload it in Chrome and rerun the same command.');
    assert.equal(readTransition(f.root)?.phase, 'discovery-published');
    assert.equal(modeOf(f.extension), 0o700);
    f.handshake = undefined;
    assert.equal(await f.run(['install', ...f.base('1.0.0')], '1.0.0'), 0, f.err.join('\n'));
    assert.ok(f.out.includes('Republished discovery and verified the loaded build.'));
    assert.equal(fs.readFileSync(f.invocations, 'utf8').trim().split('\n').length, 1);
    assertProtected(f.extension);
    // A second first install, and restore from a missing backup.
    assert.equal(await f.run(['install', ...f.base('1.0.0')], '1.0.0'), 1);
    assert.equal(line(), 'hotel-connector: installation-present: An installation already exists for this profile; use upgrade.');
    assert.equal(await f.run(['restore-backup', '--root', f.profilesRoot, '--profile', f.profile, '--from', path.join(f.home, 'missing')], '1.0.0'), 1);
    assert.equal(line(), 'hotel-connector: backup-invalid: The backup is not a saved extension directory of this installation.');
    // An existing --save-backup target is refused before the upgrade begins.
    assert.equal(await f.run(['upgrade', ...f.base('1.0.1'), '--save-backup', f.home], '1.0.1'), 1);
    assert.equal(line(), 'hotel-connector: backup-exists: The --save-backup directory already exists; choose a new path.');
    assert.equal(readTransition(f.root)?.phase, 'complete');
    // Every line of every invocation, not only the last one.
    for (const output of f.history) assert.equal(output.includes(f.connector.pin!.pairingTranscriptDigest), false);
});

test('--save-backup refuses destinations inside the installation or already present, before any change', testOptions, async t => {
    const f = await commandFixture(t);
    assert.equal(await f.run(['install', ...f.base('1.0.0')], '1.0.0'), 0, f.err.join('\n'));
    const snapshot = () => [fs.readdirSync(f.root).sort(), new Map(fs.readdirSync(f.extension).map(name => [name, f.snapshot(path.join(f.extension, name))]))];
    const before = snapshot();
    const link = path.join(f.home, 'link-to-root');
    fs.symlinkSync(f.root, link);
    for (const [target, expected] of [
        [path.join(f.extension, 'backup'), 'backup-inside-installation: The --save-backup directory must be outside the connection root; choose another path.'],
        [path.join(f.root, 'backup'), 'backup-inside-installation: The --save-backup directory must be outside the connection root; choose another path.'],
        [path.join(link, 'extension', 'nested', 'backup'), 'backup-inside-installation: The --save-backup directory must be outside the connection root; choose another path.'],
        [f.root, 'backup-exists: The --save-backup directory already exists; choose a new path.'],
        [f.home, 'backup-exists: The --save-backup directory already exists; choose a new path.'],
    ] as const) {
        assert.equal(await f.run(['upgrade', ...f.base('1.0.1'), '--save-backup', target], '1.0.1'), 1);
        assert.deepEqual(f.err, ['hotel-connector: ' + expected]);
        assert.deepEqual(snapshot(), before);
        assert.equal(readTransition(f.root)?.phase, 'complete');
        assertProtected(f.extension);
    }
    assert.equal(fs.existsSync(path.join(f.root, 'extension', 'nested')), false);
});

test('error output never echoes user-supplied arguments or file names', testOptions, async t => {
    const f = await commandFixture(t);
    const secret = 'TOP_SECRET_' + 'x'.repeat(8);
    assert.equal(await f.run(['install', ...f.base('1.0.0'), '--api-key=' + secret], '1.0.0'), 2);
    assert.equal(f.err[0], 'usage: An argument is not a supported option of install.');
    assert.equal(await f.run(['upgrade', secret, ...f.base('1.0.0')], '1.0.0'), 2);
    assert.equal(f.err[0], 'usage: An argument is not a supported option of upgrade.');
    assert.equal(await f.run([secret], '1.0.0'), 2);
    assert.equal(f.err[0], 'usage: Unknown mode.');
    const release = path.join(f.home, 'bad-release');
    fs.cpSync(f.releases['1.0.0'].dir, release, {recursive: true});
    fs.mkdirSync(path.join(release, secret));
    const badRelease = f.base('1.0.0').map(value => value === f.releases['1.0.0'].dir ? release : value);
    assert.equal(await f.run(['install', ...badRelease], '1.0.0'), 1);
    assert.deepEqual(f.err, ['hotel-connector: release-invalid: The release directory contains an unsupported entry.']);
    const backup = path.join(f.home, 'bad-backup');
    fs.mkdirSync(backup, {mode: 0o700});
    fs.writeFileSync(path.join(backup, secret + ' !'), 'x');
    assert.equal(await f.run(['restore-backup', '--root', f.profilesRoot, '--profile', f.profile, '--from', backup], '1.0.0'), 1);
    assert.deepEqual(f.err, ['hotel-connector: backup-invalid: The backup directory contains an unsupported entry.']);
    for (const output of f.history) assert.equal(output.includes(secret), false, output);
});

test('restore-backup of a 0.3 release leaves the extension writable 0700/0600 so 0.3 keeps working', testOptions, async t => {
    const f = await commandFixture(t);
    assert.equal(await f.run(['install', ...f.base('1.0.0')], '1.0.0'), 0, f.err.join('\n'));
    const connection = readDeviceConnection(f.root);
    const backup = path.join(f.home, 'backup-0.3.16');
    fs.mkdirSync(backup, {mode: 0o700});
    const legacy = new Map([
        ['manifest.json', JSON.stringify({manifest_version: 3, name: 'Personal Assistant — Hotels', version: '0.3.16', key: connection.publicKey}, null, 2) + '\n'],
        ['worker.js', '// legacy 0.3 worker\n'],
        ['config.js', 'const BRIDGE = ' + JSON.stringify({url: 'ws://127.0.0.1:' + connection.port + '/browser', token: connection.token}) + ';\n'],
    ]);
    for (const [name, contents] of legacy) fs.writeFileSync(path.join(backup, name), contents, {mode: 0o600});
    const keep = ['connection.json', 'hotels-connector-v1.json'].map(name => path.join(f.root, name)), before = keep.map(f.snapshot);
    assert.equal(await f.run(['restore-backup', '--root', f.profilesRoot, '--profile', f.profile, '--from', backup], '1.0.0'), 0, f.err.join('\n'));
    assert.deepEqual(new Map(fs.readdirSync(f.extension).map(name => [name, fs.readFileSync(path.join(f.extension, name), 'utf8')])), legacy);
    assert.equal(modeOf(f.extension), 0o700);
    for (const name of fs.readdirSync(f.extension)) assert.equal(modeOf(path.join(f.extension, name)), 0o600);
    assert.deepEqual(keep.map(f.snapshot), before);
    assert.ok(f.out.includes('Restored 3 files (release 0.3.16, writable 0700/0600 for 0.3).'));
    // A backup whose manifest version cannot be classified is refused without change.
    fs.writeFileSync(path.join(backup, 'manifest.json'), JSON.stringify({manifest_version: 3, name: 'x', version: 'one', key: connection.publicKey}));
    assert.equal(await f.run(['restore-backup', '--root', f.profilesRoot, '--profile', f.profile, '--from', backup], '1.0.0'), 1);
    assert.deepEqual(f.err, ['hotel-connector: backup-invalid: The backup is not a saved extension directory of this installation.']);
    assert.equal(JSON.parse(fs.readFileSync(path.join(f.extension, 'manifest.json'), 'utf8')).version, '0.3.16');
});

test('with an injected opener, install, upgrade and restore open the reload and install pages and need no Enter after the first load', testOptions, async t => {
    const f = await commandFixture(t);
    f.useBrowserOpener();
    assert.equal(await f.run(['install', ...f.base('1.0.0')], '1.0.0'), 0, f.err.join('\n'));
    const id = readDeviceConnection(f.root).extensionId;
    // The first load of an unpacked extension is the one manual step; the install page then opens through the opener.
    assert.equal(f.confirmations.length, 1);
    assert.deepEqual(f.opened, [`chrome-extension://${id}/install.html`]);
    assert.ok(f.out.includes('Opened the installation page in Chrome.'));

    const backup = path.join(f.home, 'backup-1.0.0');
    assert.equal(await f.run(['upgrade', ...f.base('1.0.1'), '--save-backup', backup], '1.0.1'), 0, f.err.join('\n'));
    assert.equal(f.confirmations.length, 1, 'no stdin input for the upgrade');
    assert.deepEqual(f.opened.slice(1), [`chrome-extension://${id}/reload.html?build=${f.releases['1.0.1'].build}`, `chrome-extension://${id}/install.html`]);
    assert.ok(f.out.some(line => /^Opened the reload page in Chrome\. If nothing happens/.test(line)));
    assert.match(f.out.at(-1)!, /^Upgraded to release 1\.0\.1 /);

    assert.equal(await f.run(['restore-backup', '--root', f.profilesRoot, '--profile', f.profile, '--from', backup], '1.0.0'), 0, f.err.join('\n'));
    assert.equal(f.confirmations.length, 1, 'no stdin input for the restore');
    assert.equal(f.opened.at(-1), `chrome-extension://${id}/reload.html?build=${f.releases['1.0.0'].build}`);
    assert.equal(f.out.at(-1), `Republished the restored discovery and verified the loaded build ${f.releases['1.0.0'].build}.`);
    await Promise.all(f.pageRuns);
});

test('when the opener fails, the printed manual instructions are the fallback', testOptions, async t => {
    const f = await commandFixture(t);
    assert.equal(await f.run(['install', ...f.base('1.0.0')], '1.0.0'), 0, f.err.join('\n'));
    const id = readDeviceConnection(f.root).extensionId;
    const backup = path.join(f.home, 'backup-1.0.0');
    f.useBrowserOpener({fail: true});
    // The operator follows the printed instruction: opening the printed page by hand.
    const printed = f.deps.io.out;
    f.deps.io.out = line => { printed(line); const url = /^Open this page in that Chrome profile within 60 seconds: (.+)$/.exec(line)?.[1]; if (url) f.operatorOpens(url); };
    assert.equal(await f.run(['upgrade', ...f.base('1.0.1'), '--save-backup', backup], '1.0.1'), 0, f.err.join('\n'));
    assert.match(f.confirmations.at(-1)!, new RegExp(`^In chrome://extensions, click Reload on Personal Assistant — Hotels \\(${id}\\), then press Enter\\.$`));
    assert.ok(f.out.includes(`Open this page in that Chrome profile within 60 seconds: chrome-extension://${id}/install.html`));
    assert.deepEqual(f.opened, []);
    f.deps.io.out = printed;
    // Restore falls back the same way.
    assert.equal(await f.run(['restore-backup', '--root', f.profilesRoot, '--profile', f.profile, '--from', backup], '1.0.0'), 0, f.err.join('\n'));
    assert.match(f.confirmations.at(-1)!, /^In chrome:\/\/extensions, click Reload on Personal Assistant — Hotels \([a-p]{32}\), then press Enter\.$/);
    await Promise.all(f.pageRuns);
});

const extensionFiles = (extension: string) => Object.fromEntries(fs.readdirSync(extension).sort().map(name => [name, sha256(fs.readFileSync(path.join(extension, name)))]));

test('same-build upgrade writes and removes nothing, needs no reload and keeps connector-transport.json throughout', testOptions, async t => {
    const f = await commandFixture(t);
    f.useBrowserOpener();
    assert.equal(await f.run(['install', ...f.base('1.0.0')], '1.0.0'), 0, f.err.join('\n'));
    const id = readDeviceConnection(f.root).extensionId, transport = path.join(f.extension, transportConfigurationFile);
    assert.ok(fs.existsSync(transport));
    // The opener sees the extension's files at the moment the installation page opens.
    const opener = f.deps.openBrowserUrl!, presentAtPage: boolean[] = [];
    f.deps.openBrowserUrl = async url => { if (url.endsWith('/install.html')) presentAtPage.push(fs.existsSync(transport)); return opener(url); };
    assert.equal(await f.run(['upgrade', ...f.base('1.0.0')], '1.0.0'), 0, f.err.join('\n'));
    assert.ok(f.out.includes(`Release 1.0.0 (build ${f.releases['1.0.0'].build}) is already installed; no files changed.`));
    assert.deepEqual(f.opened.slice(1), [`chrome-extension://${id}/install.html`], 'no reload page for the same build');
    assert.deepEqual(presentAtPage, [true]);
    assert.ok(fs.existsSync(transport));
    assert.equal(readTransition(f.root)?.phase, 'complete');
    assertProtected(f.extension);
    await Promise.all(f.pageRuns);
});

test('a failed upgrade leaves the installed files, transport configuration included, as they were', testOptions, async t => {
    const f = await commandFixture(t);
    assert.equal(await f.run(['install', ...f.base('1.0.0')], '1.0.0'), 0, f.err.join('\n'));
    const transport = path.join(f.extension, transportConfigurationFile), installed = extensionFiles(f.extension);
    const page = f.deps.openInstallationPage!;
    f.deps.openInstallationPage = async () => { throw new Error('page did not load'); };
    // Same build: every file, byte for byte.
    assert.equal(await f.run(['upgrade', ...f.base('1.0.0')], '1.0.0'), 1);
    assert.match(f.err[0]!, /^hotel-connector: page-failed: /);
    assert.deepEqual(extensionFiles(f.extension), installed);
    // Another build: its release is written, but the previous transport configuration stays in place.
    f.deps.openInstallationPage = page;
    assert.equal(await f.run(['upgrade', ...f.base('1.0.0')], '1.0.0'), 0, f.err.join('\n'));
    const configured = fs.readFileSync(transport);
    f.deps.openInstallationPage = async () => { throw new Error('page did not load'); };
    assert.equal(await f.run(['upgrade', ...f.base('1.0.1')], '1.0.1'), 1);
    assert.deepEqual(fs.readFileSync(transport), configured);
    assert.equal(JSON.parse(fs.readFileSync(path.join(f.extension, 'manifest.json'), 'utf8')).version, '1.0.1');
    // The rerun completes and republishes the new configuration.
    f.deps.openInstallationPage = page;
    assert.equal(await f.run(['upgrade', ...f.base('1.0.1')], '1.0.1'), 0, f.err.join('\n'));
    assert.ok(fs.existsSync(transport));
    assert.deepEqual(Object.keys(extensionFiles(f.extension)).sort(), Object.keys(installed).sort());
    assertProtected(f.extension);
});
