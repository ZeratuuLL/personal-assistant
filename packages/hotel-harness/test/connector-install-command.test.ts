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
import {WebSocket} from 'ws';
import {runConnectorCommand, usage, type CommandDependencies} from '../src/connector-install.js';
import {artifactDigest} from '../../browser-extension/src/hotel/connector/release/artifact-digest.mjs';
import {browserTransportConfiguration} from '../../browser-extension/src/hotel/connector/release/installer.js';
import {transportConfigurationFile} from '../../browser-extension/src/hotel/connector/runtime/configuration.js';
import {InstallationIngress} from '../../browser-extension/src/hotel/connector/credentials/installation-ingress.js';
import {runInstallationPage, type PageSocket} from '../../browser-extension/src/hotel/connector/credentials/installation-page.js';
import {installationCapabilityFile} from '../../browser-extension/src/hotel/connector/credentials/installation-constants.js';
import {readDeviceConnection} from '../../browser-extension/src/install.js';
import {memoryIdentityStore, memoryStorage, portPair} from '../../browser-extension/test/fixtures/connector-pairing-ingress.js';
import {modelSealVerifier, workerBundle} from '../../browser-extension/test/fixtures/worker-bundle.js';
import type {ConnectorHello} from '../../browser-extension/src/hotel/connector/transport/wire.js';

const testOptions = {timeout: 180000};
const zero = '0'.repeat(64);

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

