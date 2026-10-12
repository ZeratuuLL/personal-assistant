// N9a-3 installer core flows: upgrade vs explicit first-install (Ruling 5 Q2), the
// authenticated sidecar, 0500/0400 modes and the Q7 readers, recovery at every
// interruption boundary, locks, and 0.3 behaviour against the protected result.
// Rule 11: HOME is replaced first; every root is a private temporary copy of a
// synthetic 0.3 tree; Chrome is never opened (the activation opener is a recorder).
import {isolatedHome} from './fixtures/legacy-install/isolated-home.js';
import test, {mock} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import os from 'node:os';
import path from 'node:path';
import {install, privateRead, readDeviceConnection, type Connection} from '../src/install.js';
import {connectorProtocol} from '../src/hotel/connector/contract.js';
import {sessionCapabilities} from '../src/hotel/connector/transport/session.js';
import type {Discovery} from '../src/hotel/connector/transport/wire.js';
import {ConnectorInstaller, releaseContents, type BrowserTransportConfiguration, type DiscoveryPublication, type InstallerOptions, type ProfileLock, type ReleaseArtifact} from '../src/hotel/connector/release/installer.js';
import {ReleaseError} from '../src/hotel/connector/release/errors.js';
import {selectOrdinaryPorts} from '../src/hotel/connector/release/sidecar.js';
import {readTransition, transitionMarkerName, type InstallMode} from '../src/hotel/connector/release/transition.js';
import {nativeConnectionCheck} from '../src/hotel/connector/release/native.js';
import {activateHotelBrowser, hotelConnectionRoot, readHotelConnection, setupHotelBrowser, writeHotelBrowserSettings} from '../../hotel-harness/src/browser-connection.js';
import {connectorSidecarName, readConnectorDiscovery} from '../../hotel-harness/src/connector/client-discovery.js';
import {Sessions} from '../../hotel-harness/src/session.js';
import {inventoryNames, legacyFixture, profile, sha256, snapshot, source, unprotect, writeBundle, type Snapshot} from './fixtures/legacy-install/tree.js';

const testOptions = {timeout: 600000};
const configName = 'connector-config.js';
const swapName = /^\.extension-(?:staging|backup)-/;
const modeOf = (file: string) => fs.lstatSync(file).mode & 0o777;
const installerModule = fileURLToPath(new URL('../src/hotel/connector/release/installer.ts', import.meta.url));
const installModule = fileURLToPath(new URL('../src/install.ts', import.meta.url));
function chmodSpecial(file: string, mode: number): void {
    if (process.getuid && process.getgid) fs.chownSync(file, process.getuid(), process.getgid());
    fs.chmodSync(file, mode);
    assert.equal(fs.lstatSync(file).mode & (mode & 0o7000), mode & 0o7000, 'special-bit test precondition');
}

function artifact(release = '1.0.0', marker = release): ReleaseArtifact {
    const files = new Map<string, string>();
    for (const name of inventoryNames) files.set(name, name === 'manifest.json'
        ? JSON.stringify({manifest_version: 3, name: 'Personal Assistant — Hotels', version: release, permissions: ['storage'], host_permissions: ['https://www.hilton.com/*']})
        : `// release ${name} ${marker}\n`);
    return {release, build: (release === '1.0.0' ? 'b' : 'c').repeat(64), files};
}
const transport: BrowserTransportConfiguration = {
    files: ({discovery}) => new Map([[configName, 'const HOTELS_CONNECTOR = ' + JSON.stringify({enabled: true, generation: discovery.generation}) + ';\n']]),
};
function publication(release: Pick<ReleaseArtifact, 'release' | 'build'>, ordinaryPorts: number[], generation = 'f'.repeat(32)): DiscoveryPublication {
    return {installationId: 'e'.repeat(64), connector: {release: release.release, build: release.build, protocol: connectorProtocol, capabilities: sessionCapabilities, registryVersion: 1}, ordinaryPorts, generation};
}
/** In-process stand-in for the profile lock that records nesting; real Sessions.locked is used separately. */
function recordingLock() {
    const state = {depth: 0, calls: 0};
    const lock: ProfileLock = async work => { assert.equal(state.depth, 0, 'profile lock is not re-entered'); state.depth++; state.calls++; try { return await work(); } finally { state.depth--; } };
    return {lock, state};
}
/** Mutable I11 state an installer must never touch, placed next to the connection root. */
function plantPreservedState(sessionsRoot: string, bridge: string): void {
    const files: Record<string, string> = {
        [path.join(bridge, 'account.json')]: '{"version":1,"synthetic":"hilton-binding"}',
        [path.join(bridge, 'recovery-suppression.json')]: '{"version":2,"synthetic":"hilton-suppression"}',
        [path.join(sessionsRoot, 'ihg', profile, '.ihg-ordinary-route.json')]: '{"synthetic":"ihg-route"}',
        [path.join(sessionsRoot, 'ihg', profile, '.ihg-ordinary-account.json')]: '{"synthetic":"ihg-binding"}',
        [path.join(sessionsRoot, 'ihg', profile, '.ihg-recovery-suppression.json')]: '{"synthetic":"ihg-suppression"}',
        [path.join(sessionsRoot, 'marriott', profile, '.marriott-account-binding.json')]: '{"synthetic":"marriott-binding"}',
        [path.join(sessionsRoot, 'marriott', profile, '.marriott-recovery-suppression.json')]: '{"synthetic":"marriott-suppression"}',
        [path.join(sessionsRoot, 'marriott', profile, '.marriott-public-route.json')]: '{"synthetic":"marriott-route"}',
        [path.join(sessionsRoot, 'marriott', profile, '.marriott-bootstrap-suppression.json')]: '{"synthetic":"marriott-bootstrap"}',
        [path.join(path.dirname(sessionsRoot), 'hotel-credential-worker', 'identity.json')]: '{"synthetic":"worker-identity"}',
        [path.join(path.dirname(sessionsRoot), 'hotel-credential-worker', 'pin.json')]: '{"synthetic":"worker-pin"}',
    };
    for (const [file, contents] of Object.entries(files)) { fs.mkdirSync(path.dirname(file), {recursive: true, mode: 0o700}); fs.writeFileSync(file, contents, {mode: 0o600}); }
}

interface Tree {root: string; sessions: Sessions; directory: string; bridge: string; extension: string; bundle: string}
let template: {root: string; cleanup(): void} | undefined;
/** One 0.3.16 tree built by the real 0.3 setup, copied per case (fast, independent identity bytes). */
async function legacyTemplate(): Promise<string> {
    if (!template) {
        const f = legacyFixture();
        await f.setup(f.bundle('0.3.16'));
        plantPreservedState(path.join(f.root, 'browser-profiles'), f.bridge);
        f.bundle('0.3.17');
        template = {root: f.root, cleanup: f.cleanup};
        process.once('exit', () => template?.cleanup());
    }
    return template.root;
}
function tree(t: test.TestContext, from?: string): Tree {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'connector-installer-flow-')));
    fs.chmodSync(root, 0o700);
    t.after(() => { unprotect(root); fs.rmSync(root, {recursive: true, force: true}); });
    if (from) fs.cpSync(from, root, {recursive: true, preserveTimestamps: false});
    const sessions = new Sessions(path.join(root, 'browser-profiles'));
    const directory = from ? path.join(root, 'browser-profiles', source, profile) : sessions.ensure(source, profile);
    const bridge = hotelConnectionRoot(directory);
    return {root, sessions, directory, bridge, extension: path.join(bridge, 'extension'), bundle: path.join(root, 'bundles', '0.3.17')};
}
/** Everything outside the installer's own namespaces: extension contents, sidecar, marker, locks and bundles. */
function preserved(f: Tree, firstInstall = false): Snapshot {
    const relative = path.relative(f.root, f.bridge);
    const own = [...(firstInstall ? [relative] : []), relative + '/extension', relative + '/' + connectorSidecarName, relative + '/' + transitionMarkerName, 'bundles', 'browser-profiles/.locks'];
    const all = snapshot(f.root);
    return Object.fromEntries(Object.entries(all).filter(([name]) => !own.some(prefix => name === prefix || name.startsWith(prefix + '/'))));
}
function permittedTree(extension: string): boolean {
    const dir = modeOf(extension), files = fs.readdirSync(extension).map(name => modeOf(path.join(extension, name)));
    return dir === 0o700 ? files.every(m => m === 0o600 || m === 0o400) : dir === 0o500 && files.every(m => m === 0o400);
}
function readProtected(file: string): string {
    const mode = modeOf(file); if (!(mode & 0o400)) fs.chmodSync(file, 0o400);
    try { return fs.readFileSync(file, 'utf8'); } finally { fs.chmodSync(file, mode); }
}
async function drive(installer: ConnectorInstaller, release: ReleaseArtifact, publish: DiscoveryPublication): Promise<void> {
    if (['prepared', 'release-writing', 'release-written'].includes(installer.phase)) await installer.writeRelease(release);
    if (['release-written', 'discovery-publishing'].includes(installer.phase)) await installer.publishDiscovery(publish, transport);
    if (['discovery-published', 'protecting'].includes(installer.phase)) await installer.protect();
    if (installer.phase === 'protected') await installer.complete();
    assert.equal(installer.phase, 'complete');
}
async function assertFinal(f: Tree, connection: Connection, release: ReleaseArtifact, publish: DiscoveryPublication): Promise<Discovery> {
    const expected = releaseContents(release, connection);
    const read = await readConnectorDiscovery(f.bridge);
    expected.set(configName, 'const HOTELS_CONNECTOR = ' + JSON.stringify({enabled: true, generation: read.discovery.generation}) + ';\n');
    assert.equal(modeOf(f.extension), 0o500);
    assert.deepEqual(fs.readdirSync(f.extension).sort(), [...expected.keys()].sort());
    for (const [name, contents] of expected) { assert.equal(modeOf(path.join(f.extension, name)), 0o400, name); assert.equal(readProtected(path.join(f.extension, name)), contents, name); }
    assert.deepEqual(read.connection, connection);
    assert.equal(read.discovery.installationId, publish.installationId);
    assert.deepEqual(read.discovery.ordinaryPorts, publish.ordinaryPorts);
    assert.equal(read.discovery.credentialPort, connection.port); assert.equal(read.discovery.legacyPort, connection.port);
    assert.equal(new Set([...read.discovery.ordinaryPorts, read.discovery.credentialPort]).size, 9);
    assert.deepEqual(read.discovery.connector, publish.connector);
    assert.equal(readTransition(f.bridge)?.phase, 'complete');
    for (const [file, mode] of [[f.bridge, 0o700], [path.join(f.bridge, 'connection.json'), 0o600], [path.join(f.bridge, connectorSidecarName), 0o600], [path.join(f.bridge, transitionMarkerName), 0o600]] as const) assert.equal(modeOf(file), mode, file);
    assert.deepEqual(fs.readdirSync(f.bridge).filter(name => swapName.test(name) || name === '.extension-install-lock' || name.startsWith('.hotels-connector')), []);
    assert.deepEqual(nativeConnectionCheck(f.bridge), {ok: true});
    return read.discovery;
}
function options(f: Tree, mode: InstallMode, lock: ProfileLock, boundary?: (name: string) => void): InstallerOptions {
    return {root: f.bridge, mode, profileLock: lock, boundary};
}

test('HOME is isolated before installer modules are evaluated', () => { assert.equal(os.homedir(), isolatedHome); });

test('upgrade of a 0.3 tree: no new identity, exact v2 bytes, every I11 item preserved, verified sidecar, 0500/0400 extension only', testOptions, async t => {
    const f = tree(t, await legacyTemplate()), connection = readDeviceConnection(f.bridge);
    const recordDigest = sha256(path.join(f.bridge, 'connection.json')), before = preserved(f), {lock, state} = recordingLock();
    const ports = await selectOrdinaryPorts(connection.port), release = artifact(), publish = publication(release, ports);
    const seen: string[] = [];
    const installer = await ConnectorInstaller.begin(options(f, 'upgrade', lock, name => {
        assert.equal(state.depth, 1, name + ' runs under the profile lock');
        assert.ok(fs.existsSync(path.join(f.bridge, '.extension-install-lock')), name + ' runs under the install lock');
        assert.ok(permittedTree(f.extension), name);
        seen.push(name);
    }), release);
    assert.equal(installer.phase, 'prepared');
    await drive(installer, release, publish);
    await assertFinal(f, connection, release, publish);
    assert.equal(sha256(path.join(f.bridge, 'connection.json')), recordDigest);
    assert.deepEqual(preserved(f), before);
    assert.deepEqual(readDeviceConnection(f.bridge), connection);
    // Locks are released between steps (waits happen without file locks).
    assert.equal(state.depth, 0); assert.ok(state.calls >= 6);
    // Order: manifest.json is the last file written; files 0400 before the directory 0500.
    const writes = seen.filter(name => name.startsWith('write:'));
    assert.equal(writes.at(-1), 'write:manifest.json');
    const protects = seen.filter(name => name.startsWith('protect:'));
    assert.equal(protects.at(-1), 'protect:directory'); assert.equal(protects.filter(name => name === 'protect:directory').length, 1);
    assert.ok(seen.indexOf('sidecar:written') > seen.indexOf('marker:release-written'));
    assert.ok(seen.indexOf('marker:protecting') > seen.indexOf('marker:discovery-published'));
});

test('Q7 readers succeed on the installed 0500/0400 tree; legacy file readers keep exact 0600; 0.3 setup, install and activate change nothing', testOptions, async t => {
    const f = tree(t, await legacyTemplate()), connection = readDeviceConnection(f.bridge), {lock} = recordingLock();
    const release = artifact(), publish = publication(release, await selectOrdinaryPorts(connection.port));
    await drive(await ConnectorInstaller.begin(options(f, 'upgrade', lock), release), release, publish);
    assert.deepEqual(readDeviceConnection(f.bridge), connection);
    assert.deepEqual(readHotelConnection(f.directory, source, profile), connection);
    assert.equal((await readConnectorDiscovery(f.bridge)).discovery.installationId, publish.installationId);
    for (const name of fs.readdirSync(f.extension)) assert.throws(() => privateRead(path.join(f.extension, name), 2 * 1024 * 1024), {code: 'BRIDGE_STATE_INVALID'}, name);
    const before = snapshot(f.root), opened: string[] = [];
    await assert.rejects(setupHotelBrowser(source, profile, {sessions: f.sessions, bundleDirectory: f.bundle}), {code: 'HOTEL_BROWSER_STATE_INVALID'});
    await assert.rejects(install(f.bridge, undefined, undefined, f.bundle), {code: 'BRIDGE_STATE_INVALID'});
    await assert.rejects(activateHotelBrowser(source, profile, f.sessions, async url => { opened.push(url); }), {code: 'HOTEL_BROWSER_STATE_INVALID'});
    assert.deepEqual(opened, []);
    const withoutLocks = (value: Snapshot) => Object.fromEntries(Object.entries(value).filter(([name]) => !name.startsWith('browser-profiles/.locks')));
    assert.deepEqual(withoutLocks(snapshot(f.root)), withoutLocks(before));
    assert.deepEqual(fs.readdirSync(f.bridge).filter(name => swapName.test(name)), []);
});

test('upgrade mode never creates an identity: absent, partial or malformed state is refused without any change', testOptions, async t => {
    const release = artifact(), {lock} = recordingLock();
    const cases: Array<[string, (f: Tree) => void, string]> = [
        ['absent root', f => { unprotect(f.bridge); fs.rmSync(f.bridge, {recursive: true}); }, 'setup-required'],
        ['missing connection.json', f => fs.rmSync(path.join(f.bridge, 'connection.json')), 'setup-required'],
        ['corrupt connection.json', f => fs.writeFileSync(path.join(f.bridge, 'connection.json'), '{"version":2}'), 'state-invalid'],
        ['missing extension', f => fs.rmSync(f.extension, {recursive: true}), 'setup-required'],
        ['extension 0750', f => fs.chmodSync(f.extension, 0o750), 'state-invalid'],
        ['extension 0500/0600', f => fs.chmodSync(f.extension, 0o500), 'state-invalid'],
        ['extension subdirectory', f => fs.mkdirSync(path.join(f.extension, 'nested'), {mode: 0o700}), 'state-invalid'],
        ['manifest key mismatch', f => { const file = path.join(f.extension, 'manifest.json'); fs.writeFileSync(file, JSON.stringify({...JSON.parse(fs.readFileSync(file, 'utf8')), key: 'AAAA'})); }, 'state-invalid'],
        ['legacy swap names', f => { fs.mkdirSync(path.join(f.bridge, '.extension-backup-0123456789abcdef'), {mode: 0o700}); fs.mkdirSync(path.join(f.bridge, '.extension-staging-fedcba9876543210'), {mode: 0o700}); }, 'state-invalid'],
        ['malformed marker', f => fs.writeFileSync(path.join(f.bridge, transitionMarkerName), '{"version":1}', {mode: 0o600}), 'transition-invalid'],
        ['marker 0644', f => { fs.writeFileSync(path.join(f.bridge, transitionMarkerName), '{}', {mode: 0o644}); fs.chmodSync(path.join(f.bridge, transitionMarkerName), 0o644); }, 'transition-invalid'],
        ['hotel.json not native-decodable', f => fs.writeFileSync(path.join(f.bridge, 'hotel.json'), '{"version":2,"source":"hilton","profile":"personal","x":1}'), 'state-invalid'],
    ];
    for (const [label, mutate, code] of cases) {
        const f = tree(t, await legacyTemplate()); mutate(f);
        const before = snapshot(f.root);
        await assert.rejects(ConnectorInstaller.begin(options(f, 'upgrade', lock), release), {code}, label);
        assert.deepEqual(snapshot(f.root), before, label);
    }
});

test('an unfinished transaction for another mode or target is never adopted', testOptions, async t => {
    const f = tree(t, await legacyTemplate()), {lock} = recordingLock();
    const first = await ConnectorInstaller.begin(options(f, 'upgrade', lock), artifact());
    const before = snapshot(f.root);
    await assert.rejects(ConnectorInstaller.begin(options(f, 'upgrade', lock), artifact('1.0.1')), {code: 'transition-active'});
    await assert.rejects(ConnectorInstaller.begin(options(f, 'first-install', lock), artifact()), {code: 'transition-active'});
    assert.deepEqual(snapshot(f.root), before);
    const resumed = await ConnectorInstaller.begin(options(f, 'upgrade', lock), artifact());
    assert.equal(resumed.transaction, first.transaction); assert.equal(resumed.phase, 'prepared');
    // A stale in-memory installer cannot act after another instance advanced the marker.
    await resumed.writeRelease(artifact());
    await assert.rejects(first.writeRelease(artifact()), {code: 'transition-active'});
    await assert.rejects(resumed.protect(), {code: 'transition-phase'});
    await assert.rejects(resumed.writeRelease(artifact('1.0.1')), {code: 'invalid-input'});
});

test('explicit first-install creates the private v2 record only for an absent root, atomically with its marker', testOptions, async t => {
    const f = tree(t), {lock} = recordingLock(), release = artifact();
    const parentBefore = snapshot(f.directory);
    await assert.rejects(ConnectorInstaller.begin(options(f, 'upgrade', lock), release), {code: 'setup-required'});
    assert.deepEqual(snapshot(f.directory), parentBefore, 'upgrade mode creates nothing');
    const installer = await ConnectorInstaller.begin(options(f, 'first-install', lock), release);
    assert.equal(installer.phase, 'prepared');
    assert.deepEqual(fs.readdirSync(f.bridge).sort(), ['connection.json', 'extension', transitionMarkerName].sort());
    assert.deepEqual(fs.readdirSync(f.extension), []);
    assert.equal(modeOf(f.bridge), 0o700); assert.equal(modeOf(f.extension), 0o700); assert.equal(modeOf(path.join(f.bridge, 'connection.json')), 0o600);
    const connection = readDeviceConnection(f.bridge);
    assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(path.join(f.bridge, 'connection.json'), 'utf8'))), ['version', 'token', 'port', 'publicKey', 'extensionId', 'extensionDirectory']);
    assert.equal(connection.extensionDirectory, 'extension');
    assert.deepEqual(fs.readdirSync(f.bridge).filter(name => name.includes('first-install')), []);
    assert.equal(installer.transition.mode, 'first-install');
    // The deliberate entrypoint (N9a-4) writes settings with the existing helper; the core does not.
    writeHotelBrowserSettings(f.directory, {version: 2, source, profile});
    const publish = publication(release, await selectOrdinaryPorts(connection.port));
    await drive(installer, release, publish);
    await assertFinal(f, connection, release, publish);
    assert.deepEqual(readHotelConnection(f.directory, source, profile), connection);
    assert.deepEqual(nativeConnectionCheck(f.bridge, {source, profile}), {ok: true});
    await assert.rejects(ConnectorInstaller.begin(options(f, 'first-install', lock), artifact('1.0.1')), {code: 'installation-present'});
});

test('first-install never treats existing, partial or malformed state as a new device', testOptions, async t => {
    const release = artifact(), {lock} = recordingLock();
    const legacy = await legacyTemplate();
    const cases: Array<[string, (f: Tree) => void, string, boolean]> = [
        ['valid 0.3 installation', () => {}, 'installation-present', true],
        ['empty root', f => fs.mkdirSync(f.bridge, {mode: 0o700}), 'state-invalid', false],
        ['root with only an extension', f => fs.mkdirSync(path.join(f.bridge, 'extension'), {recursive: true, mode: 0o700}), 'state-invalid', false],
        ['corrupt record', f => fs.writeFileSync(path.join(f.bridge, 'connection.json'), 'x'), 'state-invalid', true],
        ['root is a file', f => fs.writeFileSync(f.bridge, '', {mode: 0o600}), 'state-invalid', false],
        ['dangling symlink root', f => fs.symlinkSync(path.join(f.root, 'nowhere'), f.bridge), 'state-invalid', false],
        ['missing profile directory', f => fs.rmSync(f.directory, {recursive: true}), 'setup-required', false],
    ];
    for (const [label, mutate, code, fromLegacy] of cases) {
        const f = fromLegacy ? tree(t, legacy) : tree(t); mutate(f);
        const before = snapshot(f.root);
        await assert.rejects(ConnectorInstaller.begin(options(f, 'first-install', lock), release), {code}, label);
        assert.deepEqual(snapshot(f.root), before, label);
    }
});

/** Crash at boundary k, check the interruption invariants, resume with a fresh installer and finish. */
async function interruptionMatrix(t: test.TestContext, label: string, mode: InstallMode, prepare: (f: Tree) => Promise<void>, release: ReleaseArtifact) {
    // Reference run collects the boundary names.
    const reference = tree(t, mode === 'upgrade' ? await legacyTemplate() : undefined); await prepare(reference);
    const names: string[] = [], {lock} = recordingLock();
    const referenceInstaller = await ConnectorInstaller.begin(options(reference, mode, lock, name => names.push(name)), release);
    await drive(referenceInstaller, release, publication(release, await selectOrdinaryPorts(readDeviceConnection(reference.bridge).port)));
    assert.ok(names.length > 10, label);
    for (let k = 0; k < names.length; k++) {
        const f = tree(t, mode === 'upgrade' ? await legacyTemplate() : undefined); await prepare(f);
        const recordBefore = mode === 'upgrade' ? sha256(path.join(f.bridge, 'connection.json')) : undefined;
        const before = preserved(f, mode === 'first-install'), state = recordingLock();
        let calls = 0;
        const crash = (name: string) => { if (calls++ === k) { const error = new ReleaseError('busy'); error.message = 'synthetic crash at ' + name; throw error; } };
        const where = label + ' @' + k + ' ' + names[k];
        let publish: DiscoveryPublication | undefined;
        try {
            const installer = await ConnectorInstaller.begin(options(f, mode, state.lock, crash), release);
            publish = publication(release, await selectOrdinaryPorts(readDeviceConnection(f.bridge).port));
            await drive(installer, release, publish);
            assert.fail('expected a crash at ' + where);
        } catch (error) { assert.match(String((error as Error).message), /^synthetic crash at /, where); }
        // Interruption invariants.
        assert.equal(state.state.depth, 0, where);
        const rootPresent = !!fs.lstatSync(f.bridge, {throwIfNoEntry: false});
        const pendingIdentity = mode === 'first-install' && rootPresent && (!readTransition(f.bridge) || readTransition(f.bridge)?.phase === 'identity-pending');
        if (pendingIdentity) {
            // Before the record is published the root holds only this transaction's own entries.
            assert.deepEqual(fs.readdirSync(f.bridge).filter(name => !['connection.json', 'extension', transitionMarkerName].includes(name)), [], where);
            if (fs.existsSync(f.extension)) assert.deepEqual(fs.readdirSync(f.extension), [], where);
        } else if (mode === 'upgrade' || rootPresent) {
            assert.ok(fs.lstatSync(f.extension).isDirectory(), where + ': extension directory present');
            assert.ok(permittedTree(f.extension), where + ': permitted modes');
            assert.deepEqual(fs.readdirSync(f.bridge).filter(name => swapName.test(name) || name === '.extension-install-lock'), [], where);
            assert.equal(modeOf(f.bridge), 0o700, where); assert.equal(modeOf(path.join(f.bridge, 'connection.json')), 0o600, where);
            assert.ok(readTransition(f.bridge), where + ': marker parses');
            readDeviceConnection(f.bridge);
        } else assert.deepEqual(fs.readdirSync(f.directory).filter(name => name.startsWith('.hotel-browser-bridge')), [], where + ': nothing published');
        if (recordBefore) assert.equal(sha256(path.join(f.bridge, 'connection.json')), recordBefore, where);
        assert.deepEqual(preserved(f, mode === 'first-install'), before, where);
        if (mode === 'first-install' && rootPresent && !readTransition(f.bridge)) {
            // Crash between the exclusive mkdir and the exclusive marker: an empty root is partial
            // state and is refused, never treated as a new device.
            assert.deepEqual(fs.readdirSync(f.bridge), [], where);
            const partial = snapshot(f.root);
            await assert.rejects(ConnectorInstaller.begin(options(f, mode, recordingLock().lock), release), {code: 'state-invalid'}, where);
            await assert.rejects(ConnectorInstaller.begin(options(f, 'upgrade', recordingLock().lock), release), {code: 'setup-required'}, where);
            assert.deepEqual(snapshot(f.root), partial, where);
            continue;
        }
        if (mode === 'first-install' && rootPresent && readTransition(f.bridge)?.phase === 'complete') {
            // A completed first-install is an installation, never a new device again.
            await assert.rejects(ConnectorInstaller.begin(options(f, mode, recordingLock().lock), release), {code: 'installation-present'}, where);
            await assertFinal(f, readDeviceConnection(f.bridge), release, publish!);
            continue;
        }
        // Resume.
        const resumed = await ConnectorInstaller.begin(options(f, mode, recordingLock().lock), release);
        const connection = readDeviceConnection(f.bridge);
        // A retry must reproduce the transaction's persisted publication identity.
        if (!publish || !resumed.transition.publication) publish = publication(release, await selectOrdinaryPorts(connection.port));
        await drive(resumed, release, publish);
        await assertFinal(f, connection, release, publish);
        if (recordBefore) assert.equal(sha256(path.join(f.bridge, 'connection.json')), recordBefore, where);
        assert.deepEqual(preserved(f, mode === 'first-install'), before, where);
    }
    return names;
}

test('recovery at every interruption boundary: upgrade of a 0.3 tree', testOptions, async t => {
    const names = await interruptionMatrix(t, '0.3→1.0', 'upgrade', async () => {}, artifact());
    assert.ok(names.includes('protect:directory') && names.includes('sidecar:written') && names.includes('write:manifest.json'));
});

test('recovery at every interruption boundary: re-upgrade of a protected 1.0 tree unprotects directory-first', testOptions, async t => {
    const first = artifact(), second = artifact('1.0.1');
    (second.files as Map<string, string>).delete('bridge-wakeup.html');
    const names = await interruptionMatrix(t, '1.0→1.0.1', 'upgrade', async f => {
        const connection = readDeviceConnection(f.bridge);
        await drive(await ConnectorInstaller.begin(options(f, 'upgrade', recordingLock().lock), first), first, publication(first, await selectOrdinaryPorts(connection.port)));
    }, second);
    const unprotects = names.filter(name => name.startsWith('unprotect:'));
    assert.equal(unprotects[0], 'unprotect:directory'); assert.ok(unprotects.length > 1);
    assert.ok(names.includes('delete:bridge-wakeup.html') && names.includes('delete:' + configName));
    assert.ok(names.indexOf('delete:bridge-wakeup.html') > names.indexOf('write:manifest.json'));
});

test('recovery at every interruption boundary: explicit first-install', testOptions, async t => {
    const names = await interruptionMatrix(t, 'first-install', 'first-install', async () => {}, artifact());
    assert.deepEqual(names.slice(0, 2), ['first-install:root-created', 'marker:identity-pending']);
    assert.ok(names.includes('first-install:connection-published') && names.indexOf('marker:prepared') > names.indexOf('first-install:connection-published'));
});

test('crash leftovers are recovered, but a foreign extension entry is actionable and untouched', testOptions, async t => {
    const f = tree(t, await legacyTemplate()), release = artifact(), connection = readDeviceConnection(f.bridge);
    let calls = 0;
    await assert.rejects((async () => {
        const installer = await ConnectorInstaller.begin(options(f, 'upgrade', recordingLock().lock, () => { if (++calls === 5) throw new Error('crash'); }), release);
        await drive(installer, release, publication(release, await selectOrdinaryPorts(connection.port)));
    })(), {code: 'state-invalid'});
    const lock = path.join(f.bridge, '.extension-install-lock'); fs.mkdirSync(lock, {mode: 0o700}); fs.writeFileSync(path.join(lock, 'owner'), '2147483647', {mode: 0o600});
    for (const name of ['.' + transitionMarkerName + '.0123456789abcdef', '.' + connectorSidecarName + '.0123456789abcdef']) fs.writeFileSync(path.join(f.bridge, name), '{', {mode: 0o600});
    const extensionTemp = path.join(f.extension, '.manifest.json.install-0123456789abcdef');
    fs.writeFileSync(extensionTemp, 'partial', {mode: 0o600});
    const invalid = path.join(f.extension, '.DS_Store');
    fs.writeFileSync(invalid, 'partial', {mode: 0o600});
    const publish = publication(release, await selectOrdinaryPorts(connection.port));
    const refused = snapshot(f.root);
    await assert.rejects(ConnectorInstaller.begin(options(f, 'upgrade', recordingLock().lock), release), error =>
        (error as {code?: string}).code === 'extension-foreign-entry' && String((error as Error).message).includes('.DS_Store'));
    assert.deepEqual(snapshot(f.root), refused, 'foreign entry is refused before lock or temp cleanup mutation');
    fs.rmSync(invalid); // Operator removes the unsupported foreign entry.
    await drive(await ConnectorInstaller.begin(options(f, 'upgrade', recordingLock().lock), release), release, publish);
    assert.equal(fs.existsSync(extensionTemp), false, 'validated atomic-write temp is recovered on 0.3 upgrade');
    await assertFinal(f, connection, release, publish);
});

test('real SIGKILL between atomic temp open and rename permits transition resume and fresh 0.3 upgrade', testOptions, async t => {
    const crashRename = `import fs from 'node:fs';import path from 'node:path';
      const rename=fs.renameSync.bind(fs);fs.renameSync=(from,to)=>{
        if(path.dirname(String(from))===path.join(process.argv[1],'extension')&&/^\\.[a-z0-9][a-z0-9._-]{0,63}\\.install-[a-f0-9]{16}$/.test(path.basename(String(from))))process.kill(process.pid,'SIGKILL');
        return rename(from,to);};`;
    // Resume an already-prepared 1.0 transition after the writing process is killed.
    {
        const f = tree(t, await legacyTemplate()), release = artifact(), connection = readDeviceConnection(f.bridge);
        await ConnectorInstaller.begin(options(f, 'upgrade', recordingLock().lock), release);
        const killed = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e',
            `${crashRename}const m=await import(${JSON.stringify(installerModule)});const files=new Map(JSON.parse(process.argv[2]));
             const lock=async work=>work();const i=await m.ConnectorInstaller.begin({root:process.argv[1],mode:'upgrade',profileLock:lock},{release:'${release.release}',build:'${release.build}'});
             await i.writeRelease({release:'${release.release}',build:'${release.build}',files});`,
            f.bridge, JSON.stringify([...release.files])], {encoding: 'utf8', timeout: 60000});
        assert.equal(killed.signal, 'SIGKILL', killed.stderr);
        const leftovers = fs.readdirSync(f.extension).filter(name => /^\..+\.install-[a-f0-9]{16}$/.test(name));
        assert.equal(leftovers.length, 1); assert.ok(fs.lstatSync(path.join(f.extension, leftovers[0]!)).isFile());
        const resumed = await ConnectorInstaller.begin(options(f, 'upgrade', recordingLock().lock), release);
        const publish = publication(release, await selectOrdinaryPorts(connection.port));
        await drive(resumed, release, publish); await assertFinal(f, connection, release, publish);
    }
    // A killed 0.3 writer leaves the same temp shape; a fresh deliberate upgrade cleans it.
    {
        const f = tree(t, await legacyTemplate()), release = artifact(), connection = readDeviceConnection(f.bridge);
        const killed = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e',
            `${crashRename}const m=await import(${JSON.stringify(installModule)});await m.install(process.argv[1],undefined,undefined,process.argv[2]);`,
            f.bridge, f.bundle], {encoding: 'utf8', timeout: 60000});
        assert.equal(killed.signal, 'SIGKILL', killed.stderr);
        assert.equal(fs.readdirSync(f.extension).filter(name => /^\..+\.install-[a-f0-9]{16}$/.test(name)).length, 1);
        const fresh = await ConnectorInstaller.begin(options(f, 'upgrade', recordingLock().lock), release);
        const publish = publication(release, await selectOrdinaryPorts(connection.port));
        await drive(fresh, release, publish); await assertFinal(f, connection, release, publish);
    }
});

test('mutations hold the real profile lock and the install lock; both are free between steps; a concurrent 0.3 install is refused mid-step', testOptions, async t => {
    const f = tree(t, await legacyTemplate()), release = artifact(), connection = readDeviceConnection(f.bridge);
    const lock: ProfileLock = work => f.sessions.locked(source, profile, async () => work());
    const refused: Array<Promise<unknown>> = [];
    let probed = false;
    const installer = await ConnectorInstaller.begin(options(f, 'upgrade', lock, name => {
        if (!name.startsWith('write:') || probed) return;
        probed = true;
        // A legacy install in another process racing this step cannot take the install lock.
        const raced = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e',
            `const m = await import(${JSON.stringify(fileURLToPath(new URL('../src/install.ts', import.meta.url)))});
             try { await m.install(process.argv[1], undefined, undefined, process.argv[2]); process.stdout.write('installed'); } catch (error) { process.stdout.write(String(error.code)); }`,
            f.bridge, f.bundle], {encoding: 'utf8', timeout: 60000});
        refused.push(Promise.resolve(assert.equal(raced.stdout, 'PROFILE_BUSY', raced.stderr)));
    }), release);
    const between = async () => {
        assert.equal(fs.existsSync(path.join(f.bridge, '.extension-install-lock')), false);
        assert.equal(await f.sessions.locked(source, profile, async () => 'free'), 'free');
    };
    await between();
    await installer.writeRelease(release); await between();
    assert.ok(probed); await Promise.all(refused);
    const publish = publication(release, await selectOrdinaryPorts(connection.port));
    await installer.publishDiscovery(publish, transport); await between();
    await installer.protect(); await between();
    await installer.complete(); await between();
    await assertFinal(f, connection, release, publish);
});

test('swap names or changed state appearing during a wait stop the next step without being recovered', testOptions, async t => {
    const f = tree(t, await legacyTemplate()), release = artifact(), {lock} = recordingLock();
    const installer = await ConnectorInstaller.begin(options(f, 'upgrade', lock), release);
    await installer.writeRelease(release);
    const backup = path.join(f.bridge, '.extension-backup-0123456789abcdef'); fs.mkdirSync(backup, {mode: 0o700});
    const before = snapshot(f.root);
    const publish = publication(release, await selectOrdinaryPorts(readDeviceConnection(f.bridge).port));
    await assert.rejects(installer.publishDiscovery(publish, transport), {code: 'state-invalid'});
    assert.deepEqual(snapshot(f.root), before, 'the planted name is preserved, not deleted or renamed');
    fs.rmSync(backup, {recursive: true});
    // A changed v2 record is never accepted (the marker binds its digest).
    const file = path.join(f.bridge, 'connection.json'), original = fs.readFileSync(file, 'utf8');
    fs.writeFileSync(file, original.replace(/\n$/, '') + ' \n');
    await assert.rejects(installer.publishDiscovery(publish, transport), {code: 'state-invalid'});
    fs.writeFileSync(file, original);
    // Configuration cannot overwrite release or reserved names.
    for (const name of ['manifest.json', 'config.js', 'worker.js', '../escape.js']) {
        await assert.rejects(installer.publishDiscovery(publish, {files: () => new Map([[name, '//']])}), {code: 'invalid-input'}, name);
    }
    await installer.publishDiscovery(publish, transport);
    await installer.protect(); await installer.complete();
});

test('release artifacts are validated before any write', testOptions, async t => {
    const f = tree(t, await legacyTemplate()), connection = readDeviceConnection(f.bridge), base = artifact();
    const with_ = (change: (files: Map<string, string>) => void, extra: Partial<ReleaseArtifact> = {}): ReleaseArtifact => { const files = new Map(base.files); change(files); return {...base, ...extra, files}; };
    const manifest = JSON.parse(base.files.get('manifest.json')!);
    const bad: ReleaseArtifact[] = [
        with_(files => files.set('config.js', '//')), with_(files => files.delete('manifest.json')), with_(files => files.set('../x.js', '//')),
        with_(files => files.set('manifest.json', JSON.stringify({...manifest, version: '1.0.1'}))),
        with_(files => files.set('manifest.json', JSON.stringify({...manifest, key: 'AAAA'}))),
        with_(files => files.set('manifest.json', JSON.stringify({...manifest, manifest_version: 2}))),
        with_(files => files.set('big.js', 'x'.repeat(2 * 1024 * 1024 + 1))),
        with_(() => {}, {build: 'x'}), with_(() => {}, {release: 'v1'}),
    ];
    for (const value of bad) assert.throws(() => releaseContents(value, connection), {code: 'invalid-input'});
    const installer = await ConnectorInstaller.begin(options(f, 'upgrade', recordingLock().lock), base);
    const before = snapshot(f.root);
    await assert.rejects(installer.writeRelease(with_(files => files.set('config.js', '//'))), {code: 'invalid-input'});
    await assert.rejects(installer.writeRelease({...base, build: 'd'.repeat(64)}), {code: 'invalid-input'});
    assert.deepEqual(snapshot(f.root), before);
});

test('no fs call made by the installer ever names a legacy swap path or removes/renames the extension directory', testOptions, async t => {
    const touched: string[] = [];
    for (const name of ['mkdirSync', 'renameSync', 'openSync', 'writeFileSync', 'rmSync', 'unlinkSync', 'rmdirSync', 'symlinkSync', 'linkSync', 'cpSync'] as const) {
        const original = (fs as unknown as Record<string, (...args: unknown[]) => unknown>)[name]!;
        const spy = mock.method(fs as unknown as Record<string, (...args: unknown[]) => unknown>, name, (...args: unknown[]) => {
            for (const arg of args.slice(0, 2)) if (typeof arg === 'string') touched.push(name + ' ' + arg);
            return original.apply(fs, args);
        });
        t.after(() => spy.mock.restore());
    }
    const f = tree(t, await legacyTemplate()), g = tree(t), release = artifact();
    touched.length = 0;
    const upgrade = await ConnectorInstaller.begin(options(f, 'upgrade', recordingLock().lock), release);
    await drive(upgrade, release, publication(release, await selectOrdinaryPorts(readDeviceConnection(f.bridge).port)));
    const first = await ConnectorInstaller.begin(options(g, 'first-install', recordingLock().lock), release);
    await drive(first, release, publication(release, await selectOrdinaryPorts(readDeviceConnection(g.bridge).port)));
    assert.ok(touched.length > 20);
    assert.deepEqual(touched.filter(entry => /\.extension-(?:staging|backup)-/.test(entry)), []);
    for (const extension of [f.extension, g.extension]) {
        assert.deepEqual(touched.filter(entry => /^(?:rmSync|rmdirSync|unlinkSync|renameSync) /.test(entry) && entry.split(' ')[1] === extension), []);
    }
});

// ---- Review fix round 1 regressions (n9a-3-r/verdict.md) ----

test('finding 1: a connector hello for another release/build is refused before publication, and complete() rechecks the persisted discovery', testOptions, async t => {
    const f = tree(t, await legacyTemplate()), release = artifact(), connection = readDeviceConnection(f.bridge), {lock} = recordingLock();
    const installer = await ConnectorInstaller.begin(options(f, 'upgrade', lock), release);
    await installer.writeRelease(release);
    const ports = await selectOrdinaryPorts(connection.port), before = snapshot(f.root);
    for (const other of [{release: '9.9.9', build: 'c'.repeat(64)}, {release: '1.0.0', build: 'c'.repeat(64)}, {release: '9.9.9', build: release.build}]) {
        await assert.rejects(installer.publishDiscovery(publication(other, ports), transport), {code: 'invalid-input'}, JSON.stringify(other));
    }
    assert.deepEqual(snapshot(f.root), before, 'nothing was signed or written');
    assert.equal(installer.phase, 'release-written');
    await installer.publishDiscovery(publication(release, ports), transport);
    await installer.protect();
    // Replace the persisted discovery with a correctly signed one for another target: completion refuses.
    const {signDiscovery, writeSidecar} = await import('../src/hotel/connector/release/sidecar.js');
    const original = fs.readFileSync(path.join(f.bridge, connectorSidecarName));
    for (const change of [{release: '9.9.9', build: 'c'.repeat(64)}, {release: '1.0.0', build: 'c'.repeat(64)}]) {
        const forged = await signDiscovery(connection, {...publication(change, ports), ordinaryPorts: ports, installationId: 'e'.repeat(64)});
        writeSidecar(f.bridge, forged);
        await assert.rejects(installer.complete(), {code: 'verification-failed'}, JSON.stringify(change));
        assert.equal(readTransition(f.bridge)?.phase, 'protected');
    }
    // Same target but another generation or installation identity is also refused.
    for (const change of [{generation: 'a'.repeat(32)}, {installationId: 'd'.repeat(64)}]) {
        writeSidecar(f.bridge, await signDiscovery(connection, {...publication(release, ports), ordinaryPorts: ports, ...change}));
        await assert.rejects(installer.complete(), {code: 'verification-failed'}, JSON.stringify(change));
    }
    fs.writeFileSync(path.join(f.bridge, connectorSidecarName), original, {mode: 0o600});
    await installer.complete();
    assert.equal(installer.phase, 'complete');
});

test('finding 2: configuration can never replace a release file, in any publication phase or retry', testOptions, async t => {
    const release = artifact();
    const hostile = (name: string): BrowserTransportConfiguration => ({files: () => new Map([[name, '// replaced executable\n']])});
    for (const crashAt of [undefined, 'marker:discovery-publishing', 'sidecar:written', 'marker:discovery-published'] as const) {
        const f = tree(t, await legacyTemplate()), connection = readDeviceConnection(f.bridge);
        const ports = await selectOrdinaryPorts(connection.port), publish = publication(release, ports);
        const installer = await ConnectorInstaller.begin(options(f, 'upgrade', recordingLock().lock, name => { if (name === crashAt) throw new Error('crash'); }), release);
        await installer.writeRelease(release);
        if (crashAt) await assert.rejects(installer.publishDiscovery(publish, transport));
        const resumed = await ConnectorInstaller.begin(options(f, 'upgrade', recordingLock().lock), release);
        const label = String(crashAt ?? 'release-written') + ' → ' + resumed.phase;
        const worker = readProtected(path.join(f.extension, 'worker.js'));
        for (const name of ['worker.js', 'manifest.json', 'config.js', 'reload.js', 'bridge-wakeup.js']) {
            await assert.rejects(resumed.publishDiscovery(publish, hostile(name)), {code: 'invalid-input'}, label + ' ' + name);
        }
        // A retry with a different configuration inventory, installation identity or ports is refused too.
        if (resumed.transition.publication) {
            await assert.rejects(resumed.publishDiscovery(publish, {files: () => new Map([['other-config.js', '//']])}), {code: 'invalid-input'}, label);
            await assert.rejects(resumed.publishDiscovery({...publish, installationId: 'd'.repeat(64)}, transport), {code: 'invalid-input'}, label);
            await assert.rejects(resumed.publishDiscovery({...publish, ordinaryPorts: [...ports].reverse()}, transport), {code: 'invalid-input'}, label);
        }
        assert.equal(readProtected(path.join(f.extension, 'worker.js')), worker, label);
        await drive(resumed, release, publish);
        await assertFinal(f, connection, release, publish);
    }
    // Bytes changed on disk after writing are caught before protection and at completion.
    const f = tree(t, await legacyTemplate()), connection = readDeviceConnection(f.bridge), publish = publication(release, await selectOrdinaryPorts(connection.port));
    const installer = await ConnectorInstaller.begin(options(f, 'upgrade', recordingLock().lock), release);
    await installer.writeRelease(release); await installer.publishDiscovery(publish, transport);
    const worker = path.join(f.extension, 'worker.js'), approved = fs.readFileSync(worker);
    fs.writeFileSync(worker, '// tampered\n');
    await assert.rejects(installer.protect(), {code: 'verification-failed'});
    fs.writeFileSync(path.join(f.extension, 'extra.js'), '//', {mode: 0o600});
    fs.writeFileSync(worker, approved);
    await assert.rejects(installer.protect(), {code: 'verification-failed'});
    fs.rmSync(path.join(f.extension, 'extra.js'));
    await installer.protect(); await installer.complete();
});

test('finding 3: a root created concurrently after the absence check is refused, never replaced; a record that appears first is never overwritten', testOptions, async t => {
    const release = artifact();
    // The reviewer's reproducer: an empty root appears between lstat and creation.
    {
        const f = tree(t), original = fs.mkdirSync;
        const spy = mock.method(fs, 'mkdirSync', ((file: fs.PathLike, ...rest: unknown[]) => {
            if (String(file) === f.bridge && !fs.existsSync(f.bridge)) original(f.bridge, {mode: 0o700});
            return (original as (...args: unknown[]) => unknown)(file, ...rest);
        }) as typeof fs.mkdirSync);
        try { await assert.rejects(ConnectorInstaller.begin(options(f, 'first-install', recordingLock().lock), release), {code: 'state-invalid'}); }
        finally { spy.mock.restore(); }
        const inode = fs.statSync(f.bridge).ino;
        assert.deepEqual(fs.readdirSync(f.bridge), [], 'the concurrent directory is untouched');
        await assert.rejects(ConnectorInstaller.begin(options(f, 'first-install', recordingLock().lock), release), {code: 'state-invalid'});
        assert.equal(fs.statSync(f.bridge).ino, inode); assert.deepEqual(fs.readdirSync(f.bridge), []);
    }
    // A shared 0.3 install wins after root creation but before the OS lock. It remains a
    // valid installation and no 1.0 marker is created alongside it.
    {
        const f = tree(t), bundle = writeBundle(path.join(f.root, 'concurrent-bundle'), '0.3.16');
        let installed: Snapshot | undefined;
        await assert.rejects(ConnectorInstaller.begin(options(f, 'first-install', recordingLock().lock, name => {
            if (name !== 'first-install:root-created') return;
            const raced = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e',
                `const m=await import(${JSON.stringify(installModule)});await m.install(process.argv[1],undefined,undefined,process.argv[2]);`,
                f.bridge, bundle], {encoding: 'utf8', timeout: 60000});
            assert.equal(raced.status, 0, raced.stderr); installed = snapshot(f.root);
        }), release), {code: 'state-invalid'});
        assert.equal(fs.existsSync(path.join(f.bridge, transitionMarkerName)), false);
        assert.deepEqual(snapshot(f.root), installed, 'refusal before createTransition leaves the winning install intact');
        readDeviceConnection(f.bridge);
    }
    // A competing writer publishes its own record inside the new root before our link: ours is never published.
    {
        const f = tree(t), original = fs.linkSync;
        let competing: string | undefined;
        const spy = mock.method(fs, 'linkSync', ((from: fs.PathLike, to: fs.PathLike) => {
            if (String(to) === path.join(f.bridge, 'connection.json') && !competing) { competing = '{"competing":true}\n'; fs.writeFileSync(to, competing, {mode: 0o600}); }
            return original(from, to);
        }) as typeof fs.linkSync);
        try { await assert.rejects(ConnectorInstaller.begin(options(f, 'first-install', recordingLock().lock), release), {code: 'state-invalid'}); }
        finally { spy.mock.restore(); }
        assert.equal(fs.readFileSync(path.join(f.bridge, 'connection.json'), 'utf8'), competing);
        assert.equal(readTransition(f.bridge)?.phase, 'identity-pending');
        const before = snapshot(f.root);
        await assert.rejects(ConnectorInstaller.begin(options(f, 'first-install', recordingLock().lock), release), {code: 'state-invalid'});
        await assert.rejects(ConnectorInstaller.begin(options(f, 'upgrade', recordingLock().lock), release), {code: 'transition-active'});
        assert.deepEqual(snapshot(f.root), before);
    }
    // Foreign entries in an identity-pending root refuse resume.
    {
        const f = tree(t);
        await assert.rejects(ConnectorInstaller.begin(options(f, 'first-install', recordingLock().lock, name => { if (name === 'marker:identity-pending') throw new Error('crash'); }), release));
        fs.writeFileSync(path.join(f.bridge, 'hotel.json'), '{}', {mode: 0o600});
        const before = snapshot(f.root);
        await assert.rejects(ConnectorInstaller.begin(options(f, 'first-install', recordingLock().lock), release), {code: 'state-invalid'});
        assert.deepEqual(snapshot(f.root), before);
    }
});

test('finding 5: a symlinked or non-0700 root is refused before any lock creation or cleanup, including on resume', testOptions, async t => {
    const release = artifact();
    for (const mode of ['upgrade', 'first-install'] as const) {
        const f = tree(t, await legacyTemplate()), target = path.join(f.root, 'elsewhere');
        fs.mkdirSync(target, {mode: 0o700});
        fs.writeFileSync(path.join(target, '.' + transitionMarkerName + '.0123456789abcdef'), 'keep', {mode: 0o600});
        fs.writeFileSync(path.join(target, '.' + connectorSidecarName + '.0123456789abcdef'), 'keep', {mode: 0o600});
        fs.cpSync(f.bridge, path.join(target, 'copy'), {recursive: true});
        unprotect(f.bridge); fs.rmSync(f.bridge, {recursive: true}); fs.symlinkSync(target, f.bridge);
        const before = snapshot(target);
        await assert.rejects(ConnectorInstaller.begin(options(f, mode, recordingLock().lock), release), {code: 'state-invalid'}, mode);
        assert.deepEqual(snapshot(target), before, mode + ': nothing inside the link target changed');
        assert.equal(fs.existsSync(path.join(target, '.extension-install-lock')), false);
    }
    // Mid-transaction: the root is swapped for a link during a wait; the next step touches nothing.
    const f = tree(t, await legacyTemplate());
    const installer = await ConnectorInstaller.begin(options(f, 'upgrade', recordingLock().lock), release);
    const moved = path.join(f.root, 'moved-root'); fs.renameSync(f.bridge, moved);
    fs.writeFileSync(path.join(moved, '.' + transitionMarkerName + '.0123456789abcdef'), 'keep', {mode: 0o600});
    fs.symlinkSync(moved, f.bridge);
    const before = snapshot(moved);
    await assert.rejects(installer.writeRelease(release), {code: 'state-invalid'});
    await assert.rejects(ConnectorInstaller.begin(options(f, 'upgrade', recordingLock().lock), release), {code: 'state-invalid'});
    assert.deepEqual(snapshot(moved), before);
    // Group/other bits or special bits on the root are refused as well.
    fs.unlinkSync(f.bridge); fs.renameSync(moved, f.bridge);
    for (const bad of [0o750, 0o2700]) {
        if (bad & 0o7000) chmodSpecial(f.bridge, bad); else fs.chmodSync(f.bridge, bad);
        await assert.rejects(installer.writeRelease(release), {code: 'state-invalid'}, bad.toString(8));
        assert.equal(fs.existsSync(path.join(f.bridge, '.extension-install-lock')), false);
        fs.chmodSync(f.bridge, 0o700);
    }
    await installer.writeRelease(release);
});

test('rollback markers in any phase are not adopted by begin (N9a-7 defines the re-upgrade handoff)', testOptions, async t => {
    const f = tree(t, await legacyTemplate()), connection = readDeviceConnection(f.bridge), release = artifact();
    for (const phase of ['rollback-prepared', 'rollback-restoring', 'rollback-restored']) {
        const {writeTransition} = await import('../src/hotel/connector/release/transition.js');
        writeTransition(f.bridge, {version: 1, kind: 'rollback', mode: 'rollback', phase, transaction: 'c'.repeat(32), sequence: 1, target: {release: '0.3.16', build: 'a'.repeat(64)},
            extensionId: connection.extensionId, connectionDigest: sha256(path.join(f.bridge, 'connection.json')), releaseInventory: null, configurationInventory: null, publication: null} as never);
        const before = snapshot(f.root);
        for (const mode of ['upgrade', 'first-install'] as const) await assert.rejects(ConnectorInstaller.begin(options(f, mode, recordingLock().lock), release), {code: 'transition-active'}, phase + ' ' + mode);
        assert.deepEqual(snapshot(f.root), before);
    }
});

// ---- Review fix round 2 regressions (n9a-3-r/verdict-2.md) ----

test('fix 2 / finding 3: filesystem-equivalent aliases of release or reserved names are refused before any write, in every phase', testOptions, async t => {
    const release = artifact();
    const aliases = ['Worker.js', 'WORKER.JS', 'Manifest.json', 'CONFIG.JS', 'Reload.HTML', 'Bridge-Wakeup.js', 'ſcript.js', 'ｗorker.js'];
    for (const crashAt of [undefined, 'marker:discovery-publishing', 'marker:discovery-published'] as const) {
        const f = tree(t, await legacyTemplate()), connection = readDeviceConnection(f.bridge), publish = publication(release, await selectOrdinaryPorts(connection.port));
        const installer = await ConnectorInstaller.begin(options(f, 'upgrade', recordingLock().lock, name => { if (name === crashAt) throw new Error('crash'); }), release);
        await installer.writeRelease(release);
        if (crashAt) await assert.rejects(installer.publishDiscovery(publish, transport));
        const resumed = await ConnectorInstaller.begin(options(f, 'upgrade', recordingLock().lock), release);
        const before = snapshot(f.root), label = String(crashAt ?? 'release-written');
        for (const name of aliases) await assert.rejects(resumed.publishDiscovery(publish, {files: () => new Map([[name, '// alias\n']])}), {code: 'invalid-input'}, label + ' ' + name);
        // Two configuration names that alias each other, and Unicode names in either normalization form.
        await assert.rejects(resumed.publishDiscovery(publish, {files: () => new Map([['transport.js', '//'], ['Transport.js', '//']])}), {code: 'invalid-input'}, label);
        for (const name of ['caf\u00e9.js', 'cafe\u0301.js']) await assert.rejects(resumed.publishDiscovery(publish, {files: () => new Map([[name, '//']])}), {code: 'invalid-input'}, label + ' unicode');
        assert.deepEqual(snapshot(f.root), before, label + ': nothing changed');
        await drive(resumed, release, publish);
        await assertFinal(f, connection, release, publish);
    }
    // Artifacts whose own names alias each other, or alias config.js, are refused.
    const connection = readDeviceConnection(tree(t, await legacyTemplate()).bridge);
    for (const extra of ['Worker.js', 'Config.js', 'MANIFEST.json']) {
        const files = new Map(release.files); files.set(extra, '//');
        assert.throws(() => releaseContents({...release, files}, connection), {code: 'invalid-input'}, extra);
    }
});

test('round 3: U+017F and fullwidth existing entries are refused before mutation throughout the transition', testOptions, async t => {
    const release = artifact(), withScript = {...release, files: new Map(release.files)};
    withScript.files.set('script.js', '// approved script\n');
    // The reviewer's U+017F reproduction occurs before release writing. Its bytes may even
    // match the approved ASCII file; the unsupported directory entry is still refused.
    {
        const f = tree(t, await legacyTemplate());
        const installer = await ConnectorInstaller.begin(options(f, 'upgrade', recordingLock().lock), withScript);
        fs.writeFileSync(path.join(f.extension, 'ſcript.js'), '// approved script\n', {mode: 0o600});
        const before = snapshot(f.root);
        await assert.rejects(installer.writeRelease(withScript), {code: 'extension-foreign-entry'});
        assert.deepEqual(snapshot(f.root), before);
    }
    // Directionality and control characters are rendered as escapes, never as terminal
    // controls that could disguise the offending entry named by the guidance.
    {
        const f = tree(t, await legacyTemplate()), installer = await ConnectorInstaller.begin(options(f, 'upgrade', recordingLock().lock), release);
        const name = 'report\u202Egpj.js'; fs.writeFileSync(path.join(f.extension, name), '// unsupported\n', {mode: 0o600});
        const before = snapshot(f.root);
        await assert.rejects(installer.writeRelease(release), error => (error as {code?: string}).code === 'extension-foreign-entry' &&
            !String((error as Error).message).includes('\u202E') && String((error as Error).message).includes('\\u202e'));
        assert.deepEqual(snapshot(f.root), before);
    }
    // A fullwidth name is refused at each later mutation phase as well.
    for (const phase of ['release-written', 'discovery-published', 'protected'] as const) {
        const f = tree(t, await legacyTemplate()), connection = readDeviceConnection(f.bridge);
        const installer = await ConnectorInstaller.begin(options(f, 'upgrade', recordingLock().lock), release);
        await installer.writeRelease(release);
        const publish = publication(release, await selectOrdinaryPorts(connection.port));
        if (phase !== 'release-written') await installer.publishDiscovery(publish, transport);
        if (phase === 'protected') await installer.protect();
        if (phase === 'protected') fs.chmodSync(f.extension, 0o700);
        fs.writeFileSync(path.join(f.extension, 'ｗorker.js'), '// unsupported\n', {mode: phase === 'protected' ? 0o400 : 0o600});
        if (phase === 'protected') fs.chmodSync(f.extension, 0o500);
        const before = snapshot(f.root);
        const attempt = phase === 'release-written' ? installer.publishDiscovery(publish, transport) :
            phase === 'discovery-published' ? installer.protect() : installer.complete();
        await assert.rejects(attempt, {code: 'extension-foreign-entry'}, phase);
        assert.deepEqual(snapshot(f.root), before, phase + ': no mutation');
    }
});

test('fix 2: an already-protected retry verifies bytes, not only modes', testOptions, async t => {
    const f = tree(t, await legacyTemplate()), release = artifact(), connection = readDeviceConnection(f.bridge);
    const installer = await ConnectorInstaller.begin(options(f, 'upgrade', recordingLock().lock), release);
    await installer.writeRelease(release); await installer.publishDiscovery(publication(release, await selectOrdinaryPorts(connection.port)), transport);
    await installer.protect();
    const worker = path.join(f.extension, 'worker.js'), approved = readProtected(worker);
    fs.chmodSync(f.extension, 0o700); fs.chmodSync(worker, 0o600); fs.writeFileSync(worker, '// tampered\n'); fs.chmodSync(worker, 0o400); fs.chmodSync(f.extension, 0o500);
    await assert.rejects(installer.protect(), {code: 'verification-failed'});
    await assert.rejects(installer.complete(), {code: 'verification-failed'});
    fs.chmodSync(f.extension, 0o700); fs.chmodSync(worker, 0o600); fs.writeFileSync(worker, approved); fs.chmodSync(worker, 0o400); fs.chmodSync(f.extension, 0o500);
    await installer.protect(); await installer.complete();
});

test('fix 2 / finding 4: interrupted at first-install:connection-published, every shared reader and install() refuse the root; resume completes', testOptions, async t => {
    const f = tree(t), release = artifact();
    await assert.rejects(ConnectorInstaller.begin(options(f, 'first-install', recordingLock().lock, name => { if (name === 'first-install:connection-published') throw new Error('crash'); }), release));
    assert.equal(readTransition(f.bridge)?.phase, 'identity-pending');
    assert.ok(fs.existsSync(path.join(f.bridge, 'connection.json')));
    const withoutLocks = (value: Snapshot) => Object.fromEntries(Object.entries(value).filter(([name]) => !name.startsWith('browser-profiles/.locks')));
    const before = withoutLocks(snapshot(f.root));
    assert.throws(() => readDeviceConnection(f.bridge), {code: 'BRIDGE_STATE_INVALID'});
    const {readConnection} = await import('../src/install.js');
    assert.throws(() => readConnection(f.bridge, 'delta', 'any'), {code: 'BRIDGE_STATE_INVALID'});
    assert.throws(() => readHotelConnection(f.directory, source, profile));
    await assert.rejects(readConnectorDiscovery(f.bridge), {code: 'update-required'});
    const legacyBundle = writeBundle(path.join(f.root, 'legacy-bundle'), '0.3.16');
    await assert.rejects(install(f.bridge, undefined, undefined, legacyBundle), {code: 'BRIDGE_STATE_INVALID'});
    await assert.rejects(setupHotelBrowser(source, profile, {sessions: f.sessions, bundleDirectory: legacyBundle}), {code: 'HOTEL_BROWSER_STATE_INVALID'});
    const withoutBundle = (value: Snapshot) => Object.fromEntries(Object.entries(value).filter(([name]) => !name.startsWith('legacy-bundle')));
    const after = withoutBundle(withoutLocks(snapshot(f.root))), expected = withoutBundle(before);
    assert.deepEqual(after, expected, 'nothing was installed into the partial root');
    assert.deepEqual(fs.readdirSync(f.extension), []);
    const resumed = await ConnectorInstaller.begin(options(f, 'first-install', recordingLock().lock), release);
    assert.equal(resumed.phase, 'prepared');
    // The deliberate entrypoint writes settings once the identity is prepared (N9a-4).
    writeHotelBrowserSettings(f.directory, {version: 2, source, profile});
    const connection = readDeviceConnection(f.bridge), publish = publication(release, await selectOrdinaryPorts(connection.port));
    await drive(resumed, release, publish);
    await assertFinal(f, connection, release, publish);
    assert.deepEqual(readHotelConnection(f.directory, source, profile), connection);
});

test('round 3: install() cannot publish identity after first-install:extension-created; deliberate resume completes', testOptions, async t => {
    const f = tree(t), release = artifact();
    await assert.rejects(ConnectorInstaller.begin(options(f, 'first-install', recordingLock().lock, name => {
        if (name === 'first-install:extension-created') throw new Error('crash');
    }), release));
    assert.equal(readTransition(f.bridge)?.phase, 'identity-pending');
    assert.equal(fs.existsSync(path.join(f.bridge, 'connection.json')), false);
    assert.deepEqual(fs.readdirSync(f.extension), []);
    const legacyBundle = writeBundle(path.join(f.root, 'legacy-bundle-extension-created'), '0.3.16');
    const before = snapshot(f.root);
    await assert.rejects(install(f.bridge, undefined, undefined, legacyBundle), {code: 'BRIDGE_STATE_INVALID'});
    assert.deepEqual(snapshot(f.root), before, 'shared install refuses before lock, identity or connection mutation');
    const resumed = await ConnectorInstaller.begin(options(f, 'first-install', recordingLock().lock), release);
    assert.equal(resumed.phase, 'prepared');
    writeHotelBrowserSettings(f.directory, {version: 2, source, profile});
    const connection = readDeviceConnection(f.bridge), publish = publication(release, await selectOrdinaryPorts(connection.port));
    await drive(resumed, release, publish);
    await assertFinal(f, connection, release, publish);
});

test('round 3: ambiguous legacy install-lock state is never deleted by software and requires manual removal', testOptions, async t => {
    const f = tree(t, await legacyTemplate()), release = artifact(), {lock} = recordingLock();
    const installer = await ConnectorInstaller.begin(options(f, 'upgrade', lock), release);
    const stale = path.join(f.bridge, '.extension-install-lock');
    fs.mkdirSync(stale, {mode: 0o700}); fs.writeFileSync(path.join(stale, 'owner'), '', {mode: 0o600});
    const before = snapshot(f.root), inode = fs.statSync(stale).ino;
    for (const attempt of [
        () => installer.writeRelease(release),
        () => ConnectorInstaller.begin(options(f, 'upgrade', lock), release),
    ]) await assert.rejects(attempt(), error => (error as {code?: string}).code === 'install-lock-stale' &&
        /confirm that no 0\.3 command is running/i.test(String((error as Error).message)) && String((error as Error).message).includes(stale));
    assert.equal(fs.statSync(stale).ino, inode);
    assert.deepEqual(snapshot(f.root), before, 'no refusal path deletes or changes the ambiguous lock');
    assert.equal('recoverInstallLock' in ConnectorInstaller, false, 'there is no software recovery API');
    fs.rmSync(stale, {recursive: true}); // Simulated operator action after checking old commands.
    for (const owner of ['', String(process.pid)]) {
        const moved = path.join(f.bridge, '.extension-install-lock.moved-0123456789abcdef');
        const extensionTemp = path.join(f.extension, '.worker.js.install-0123456789abcdef');
        fs.mkdirSync(moved, {mode: 0o700}); fs.writeFileSync(path.join(moved, 'owner'), owner, {mode: 0o600});
        fs.writeFileSync(extensionTemp, 'keep', {mode: 0o600});
        const movedBefore = snapshot(f.root), movedInode = fs.statSync(moved).ino;
        await assert.rejects(installer.writeRelease(release), error => (error as {code?: string}).code === 'install-lock-stale' &&
            /confirm that no 0\.3 command is running/i.test(String((error as Error).message)) && String((error as Error).message).includes(moved));
        assert.equal(fs.statSync(moved).ino, movedInode); assert.deepEqual(snapshot(f.root), movedBefore);
        fs.rmSync(moved, {recursive: true}); fs.rmSync(extensionTemp); // Simulated operator action.
    }
    await installer.writeRelease(release);
    assert.equal(installer.phase, 'release-written');
});
