// R-compose acceptance (map §5 row 1): the deliberate installer flow
// install → pair → publish → verifyHandshake against the REAL composed worker
// runtime (synthetic Chrome, extension files read from the installed directory),
// with the real ConnectorComposition (configuration writer + HotelConnectorClient
// handshake), the real installation page and ingress, and a synthetic worker
// entry in a bundle laid out as build-install.sh packages it. The release is the real build-hotel.mjs output; one-byte tampers
// of worker.js or hotel-injections.js and the unsubstituted placeholder fail readRelease.
// Rule 11: temporary HOME and roots; Chrome is never opened.
import './fixtures/legacy-install/isolated-home.js';
import test, {type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {WebSocket} from 'ws';
import {allCapabilitiesHello, chromeMock} from './fixtures/hotel-connector-runtime.js';
import {HotelConnectorClient} from '../../hotel-harness/src/connector/client.js';
import {artifactDigest} from '../src/hotel/connector/release/artifact-digest.mjs';
import {portPair} from './fixtures/connector-pairing-ingress.js';
import {modelSealVerifier, workerBundle} from './fixtures/worker-bundle.js';
import {runConnectorCommand, connectorComposition, type CommandDependencies} from '../../hotel-harness/src/connector-install.js';
import {readConnectorDiscovery} from '../../hotel-harness/src/connector/client-discovery.js';
import {readDeviceConnection} from '../src/install.js';
import {runInstallationPage, type PageSocket} from '../src/hotel/connector/credentials/installation-page.js';
import {installationCapabilityFile} from '../src/hotel/connector/credentials/installation-constants.js';
import {loadPinned} from '../src/hotel/connector/credentials/crypto.js';
import {connectorIdentityStore} from '../src/hotel/connector/credentials/bootstrap.js';
import {readTransition} from '../src/hotel/connector/release/transition.js';
import {installationStorageKey} from '../src/hotel/installation.js';
import {ConnectorRuntime, wakeAlarm} from '../src/hotel/connector/runtime/composition.js';
import {encodeTransportConfiguration, transportConfigurationFile} from '../src/hotel/connector/runtime/configuration.js';
import {connectorHello} from '../src/hotel/connector/runtime/hello.js';
import {bundledPrimitiveInjections} from './fixtures/hotel-primitives.js';
import {fileIdentityStore} from '../../credential-worker/src/hotel-credential-channel/store.js';

const testOptions = {timeout: 240000};
const modeOf = (file: string) => fs.lstatSync(file).mode & 0o7777;
const buildScript = path.resolve(import.meta.dirname, '../build-hotel.mjs');

/** The real Hotels release, built once by build-hotel.mjs into a private directory. */
function builtRelease(directory: string): string {
    const result = spawnSync(process.execPath, [buildScript, '--out', directory], {encoding: 'utf8'});
    assert.equal(result.status, 0, result.stderr);
    const digest = /\(build ([a-f0-9]{64})\)/.exec(result.stdout)?.[1];
    assert.ok(digest, result.stdout);
    return digest;
}

async function fixture(t: TestContext) {
    const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'r-compose-install-')));
    fs.chmodSync(home, 0o700);
    const release = path.join(home, 'release'), buildDigest = builtRelease(release);
    const profilesRoot = path.join(home, 'profiles'), profile = 'dev-test';
    const root = path.join(profilesRoot, 'hotels', profile, '.hotel-browser-bridge'), extension = path.join(root, 'extension');
    const workerHome = path.join(home, 'worker-home'), workerDirectory = path.join(workerHome, 'Library/Application Support/Personal Assistant/hotel-credential-worker');
    fs.mkdirSync(workerDirectory, {recursive: true, mode: 0o700});
    const {bundle: executable, entrySha256: workerSha256} = await workerBundle(home, {source: `import {runHotelPairingMode} from './packages/credential-worker/src/hotel-credential-channel/pairing-mode.ts';
process.env.HOME = ${JSON.stringify(workerHome)};
if (process.argv.length !== 3 || process.argv[2] !== '--hotel-pairing') process.exit(91);
await runHotelPairingMode();`});
    // The Chrome profile: storage survives across loads; a load evaluates the composed worker afresh.
    let chrome: ReturnType<typeof chromeMock> | undefined, runtime: ConnectorRuntime | undefined, loadedBuild = buildDigest;
    const storage: Record<string, unknown> = {};
    const readFile = async (name: string) => { try { return fs.readFileSync(path.join(extension, name), 'utf8'); } catch { return undefined; } };
    const timers: ReturnType<typeof setInterval>[] = [], pairs: ReturnType<typeof portPair>[] = [];
    const load = () => {
        runtime && void runtime.compose().then(composed => composed?.transport.stop(), () => {});
        chrome?.dispose();
        const id = readDeviceConnection(root).extensionId;
        chrome = chromeMock({extensionId: id});
        Object.assign(chrome.local, storage);
        // Storage is the browser profile's: mirror writes back so a later load sees them.
        const local = chrome.api.storage.local;
        chrome.api.storage.local = {get: local.get, set: async value => { await local.set(value); Object.assign(storage, structuredClone(value)); }, remove: async key => { await local.remove(key); delete storage[key]; }};
        runtime = new ConnectorRuntime(chrome.api, {build: loadedBuild, readFile, injections: bundledPrimitiveInjections, requestIntervalMs: 0,
            socketFactory: url => new WebSocket(url, {origin: 'chrome-extension://' + id}) as unknown as globalThis.WebSocket});
        void runtime.activate();
        // Chrome's reconnect alarm, accelerated: picks up configuration delivered after pairing.
        const current = chrome;
        timers.push(setInterval(() => { for (const fn of current.listeners.alarm) fn({name: wakeAlarm}); }, 200));
    };
    let handshakes = 0;
    const deps: CommandDependencies = {
        verifyWorkerSignature: modelSealVerifier(executable),
        io: {out: () => {}, err: line => { errors.push(line); }, confirm: async () => { load(); }},
        composition: {...connectorComposition, verifyHandshake: async (discovery, signal, connectionRoot) => { handshakes++; return connectorComposition.verifyHandshake(discovery, signal, connectionRoot); }},
        // The operator opens install.html in that profile: the real page against the runtime's own ingress.
        openInstallationPage: async (url, signal) => {
            const id = readDeviceConnection(root).extensionId, pageUrl = `chrome-extension://${id}/install.html`;
            assert.equal(url, pageUrl);
            const pair = portPair({id, url: pageUrl, origin: `chrome-extension://${id}`, frameId: 0, tab: {id: 7}});
            pairs.push(pair); signal.addEventListener('abort', () => pair.page.disconnect(), {once: true});
            for (const fn of chrome!.listeners.connect) fn(pair.worker);
            await runInstallationPage({runtime: {getURL: name => `chrome-extension://${id}/${name}`, connect: () => pair.page},
                fetch: async requested => {
                    const name = requested.split('/').pop()!;
                    if (name === installationCapabilityFile) throw new Error('page accessed capability');
                    return {ok: true, text: async () => fs.readFileSync(path.join(extension, name), 'utf8')};
                }, openSocket: socketUrl => new WebSocket(socketUrl, {origin: `chrome-extension://${id}`}) as unknown as PageSocket,
                topLevel: true, status: () => {}, close: () => {}});
        },
    };
    const errors: string[] = [];
    t.after(async () => {
        for (const timer of timers) clearInterval(timer);
        for (const pair of pairs) pair.page.disconnect();
        if (runtime) (await runtime.compose().catch(() => undefined))?.transport.stop();
        chrome?.dispose();
        if (fs.existsSync(extension)) { fs.chmodSync(extension, 0o700); for (const file of fs.readdirSync(extension)) fs.chmodSync(path.join(extension, file), 0o600); }
        fs.rmSync(home, {recursive: true, force: true});
    });
    const argv = (directory = release, digest = buildDigest) => ['install', '--root', profilesRoot, '--profile', profile, '--build', digest, '--worker', executable, '--worker-sha256', workerSha256, '--release-dir', directory];
    return {home, release, buildDigest, root, extension, workerDirectory, storage, deps, errors, argv,
        get handshakes() { return handshakes; }, set loadedBuild(value: string) { loadedBuild = value; },
        run: (args: string[]) => { errors.length = 0; return runConnectorCommand(args, deps); }};
}

test('install → pair → publish → verifyHandshake against the real composed worker; protected with the delivered configuration', testOptions, async t => {
    const f = await fixture(t);
    assert.equal(await f.run(f.argv()), 0, f.errors.join('\n'));
    assert.equal(f.handshakes, 1);
    assert.equal(readTransition(f.root)?.phase, 'complete');
    const {connection, discovery} = await readConnectorDiscovery(f.root);
    // Discovery carries the composed hello of the built release, and the stored installation ID.
    assert.deepEqual(discovery.connector, connectorHello(f.buildDigest));
    assert.equal(discovery.installationId, f.storage[installationStorageKey]);
    // The configuration writer's one file, exactly; installed 0400 under a 0500 directory.
    const file = path.join(f.extension, transportConfigurationFile);
    assert.equal(fs.readFileSync(file, 'utf8'), encodeTransportConfiguration(discovery, connection.token));
    assert.equal(modeOf(f.extension), 0o500);
    for (const name of fs.readdirSync(f.extension)) assert.equal(modeOf(path.join(f.extension, name)), 0o400, name);
    assert.deepEqual(fs.readdirSync(f.extension).sort(), [...fs.readdirSync(f.release), 'config.js', transportConfigurationFile].sort());
    // Pins agree between the connector store (chrome.storage.local) and the synthetic worker.
    const connector = await loadPinned(connectorIdentityStore({get: async key => ({[key]: f.storage[key]}), set: async () => {}}), 'connector');
    const worker = await loadPinned(fileIdentityStore(f.workerDirectory), 'signed-worker');
    assert.equal(worker.pin.peer.keyId, connector.local.identity.keyId);
    assert.equal(connector.pin.peer.keyId, worker.local.identity.keyId);
});

/** Release B: release A with one extra worker.js byte sequence, re-embedding its own digest. */
function derivedRelease(from: string, to: string, buildA: string): string {
    fs.cpSync(from, to, {recursive: true});
    const worker = path.join(to, 'worker.js');
    fs.appendFileSync(worker, '// derived release\n');
    const files = new Map(fs.readdirSync(to).map(name => [name, fs.readFileSync(path.join(to, name), 'utf8')]));
    const buildB = artifactDigest(files, buildA);
    fs.writeFileSync(worker, files.get('worker.js')!.replace(JSON.stringify(buildA), JSON.stringify(buildB)));
    return buildB;
}

test('upgrade A→B, restore A: restore republishes A\'s discovery, verifies the handshake, and a loopback host admits an operation', testOptions, async t => {
    const f = await fixture(t);
    assert.equal(await f.run(f.argv()), 0, f.errors.join('\n'));
    const discoveryA = (await readConnectorDiscovery(f.root)).discovery;
    const releaseB = path.join(f.home, 'release-b'), buildB = derivedRelease(f.release, releaseB, f.buildDigest);
    const backup = path.join(f.home, 'backup-a');
    f.loadedBuild = buildB;
    const upgrade = f.argv(releaseB, buildB).map(value => value === 'install' ? 'upgrade' : value);
    assert.equal(await f.run([...upgrade, '--save-backup', backup]), 0, f.errors.join('\n'));
    assert.equal((await readConnectorDiscovery(f.root)).discovery.connector.build, buildB);
    f.loadedBuild = f.buildDigest;
    const restore = ['restore-backup', '--root', f.argv()[2]!, '--profile', f.argv()[4]!, '--from', backup];
    assert.equal(await f.run(restore), 0, f.errors.join('\n'));
    assert.equal(f.handshakes, 3, 'install, upgrade and restore each verified the real handshake');
    assert.deepEqual((await readConnectorDiscovery(f.root)).discovery, discoveryA);
    assert.equal(modeOf(f.extension), 0o500);
    // The ordinary client admits an operation against the restored runtime.
    const client = await HotelConnectorClient.connect({enabled: true, root: f.root, hello: allCapabilitiesHello(), admissionMs: 8000});
    try {
        const reference = await client.open({provider: 'hilton', purpose: 'authentication', admissionMs: 5000});
        assert.deepEqual(await client.finish(reference), {closed: true, cleanup: 'complete'});
    } finally { await client.close(); }
});

test('a loaded worker of another build cannot pair or publish', testOptions, async t => {
    const f = await fixture(t);
    f.loadedBuild = 'e'.repeat(64);
    assert.equal(await f.run(f.argv()), 1);
    assert.match(f.errors.join('\n'), /^hotel-connector: (access-denied|refused|build-mismatch|handshake-failed)/m);
    assert.equal(f.handshakes, 0);
    assert.equal(fs.existsSync(path.join(f.extension, transportConfigurationFile)), false);
});

test('one-byte tamper of worker.js or hotel-injections.js, or the unsubstituted placeholder, fails readRelease before any write', testOptions, async t => {
    const f = await fixture(t);
    for (const name of ['worker.js', 'hotel-injections.js']) {
        const copy = path.join(f.home, 'tampered-' + name);
        fs.cpSync(f.release, copy, {recursive: true});
        const bytes = fs.readFileSync(path.join(copy, name)), at = bytes.indexOf('function');
        bytes[at] = 'F'.charCodeAt(0);
        fs.writeFileSync(path.join(copy, name), bytes);
        assert.equal(await f.run(f.argv(copy)), 1, name);
        assert.match(f.errors[0]!, /^hotel-connector: release-digest-mismatch: /, name);
    }
    // The placeholder is never a release digest, even for a release whose worker still embeds it.
    const unbuilt = path.join(f.home, 'unbuilt');
    fs.cpSync(f.release, unbuilt, {recursive: true});
    const worker = path.join(unbuilt, 'worker.js');
    fs.writeFileSync(worker, fs.readFileSync(worker, 'utf8').replace(JSON.stringify(f.buildDigest), JSON.stringify('0'.repeat(64))));
    assert.equal(await f.run(f.argv(unbuilt, '0'.repeat(64))), 1);
    assert.match(f.errors[0]!, /^hotel-connector: release-digest-mismatch: /);
    assert.equal(fs.existsSync(f.root), false, 'nothing was written');
    assert.equal(f.handshakes, 0);
});
