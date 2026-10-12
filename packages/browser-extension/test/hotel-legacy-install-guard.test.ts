// N9a-1 characterization of the CURRENT 0.3 installer/setup/activate behaviour
// (map §2 L2-offline and L3). These tests assert what the head does today; they
// are not a specification of 1.0. Rule 11: HOME is replaced first, every root is
// a private temporary directory, bundles are synthetic and Chrome is never opened
// (the activation opener is an injected recorder).
import {isolatedHome} from './fixtures/legacy-install/isolated-home.js';
import test, {mock, type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {readDeviceConnection, type Connection} from '../src/install.js';
import {activateHotelBrowser, readHotelActivationURL, readHotelConnection} from '../../hotel-harness/src/browser-connection.js';
import {connectorSidecarName, readConnectorDiscovery, signConnectorDiscovery} from '../../hotel-harness/src/connector/client-discovery.js';
import {connectorProtocol} from '../src/hotel/connector/contract.js';
import {sessionCapabilities} from '../src/hotel/connector/transport/session.js';
import type {Discovery} from '../src/hotel/connector/transport/wire.js';
import {extraAssetNames, inventoryNames, legacyFixture, legacyWriteOrder, profile, protect, sha256, snapshot, source, unprotect, type Snapshot} from './fixtures/legacy-install/tree.js';

const testOptions = {timeout: 60000};
const swapStaging = '.extension-staging-0123456789abcdef', swapBackup = '.extension-backup-fedcba9876543210';
function fixture(t: TestContext) { const f = legacyFixture(); t.after(() => f.cleanup()); return f; }
function opener() { const opened: string[] = []; return {opened, open: async (url: string) => { opened.push(url); }}; }
function readJSON(file: string): Record<string, unknown> { return JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>; }
/** The exact bytes 0.3 `install()` publishes for a bundle and identity. */
function expectedExtension(bundle: string, connection: Connection): Map<string, string> {
    const files = new Map<string, string>();
    files.set('worker.js', fs.readFileSync(path.join(bundle, 'worker.js'), 'utf8'));
    files.set('config.js', 'const BRIDGE = ' + JSON.stringify({url: 'ws://127.0.0.1:' + connection.port + '/browser', token: connection.token}) + ';\n');
    for (const name of extraAssetNames) files.set(name, fs.readFileSync(path.join(bundle, name), 'utf8'));
    files.set('manifest.json', JSON.stringify({...readJSON(path.join(bundle, 'manifest.json')), key: connection.publicKey}, null, 2) + '\n');
    return files;
}
function assertExtension(extension: string, expected: Map<string, string>, fileMode = 0o600, directoryMode = 0o700): void {
    assert.deepEqual(fs.readdirSync(extension).sort(), [...expected.keys()].sort());
    assert.equal(fs.statSync(extension).mode & 0o777, directoryMode);
    for (const [name, contents] of expected) {
        const file = path.join(extension, name);
        assert.equal(fs.statSync(file).mode & 0o777, fileMode, name);
        const mode = fs.statSync(file).mode & 0o777;
        if (!(mode & 0o400)) fs.chmodSync(file, 0o400);
        try { assert.equal(fs.readFileSync(file, 'utf8'), contents, name); } finally { fs.chmodSync(file, mode); }
    }
}
function without(value: Snapshot, prefixes: string[]): Snapshot {
    return Object.fromEntries(Object.entries(value).filter(([name]) => !prefixes.some(prefix => name === prefix || name.startsWith(prefix + '/'))));
}
function plantSwapNames(bridge: string, mode = 0o700): void {
    for (const name of [swapStaging, swapBackup]) {
        fs.mkdirSync(path.join(bridge, name), {mode});
        fs.chmodSync(path.join(bridge, name), mode);
        fs.writeFileSync(path.join(bridge, name, 'manifest.json'), '{"synthetic":"' + name + '"}', {mode: 0o600});
    }
}
/** Record (and optionally fail) the atomic renames that publish files into `extension`. */
function extensionRenames(t: TestContext, extension: string, failAt?: number) {
    const original = fs.renameSync, renamed: string[] = [];
    const spy = mock.method(fs, 'renameSync', (from: fs.PathLike, to: fs.PathLike) => {
        if (path.dirname(String(to)) === extension) {
            if (renamed.length === failAt) throw Object.assign(new Error('synthetic interruption'), {code: 'EIO'});
            renamed.push(path.basename(String(to)));
        }
        return original(from, to);
    });
    t.after(() => spy.mock.restore());
    return {renamed, restore: () => spy.mock.restore()};
}

test('HOME is isolated before any installer module is evaluated', () => {
    assert.equal(process.env.HOME, isolatedHome);
    assert.equal(fs.readdirSync(isolatedHome).length, 0, 'no legacy code path wrote into HOME');
});

test('0700/0600 tree: first setup publishes the exact v2 record and file set; a repeat is byte-identical', testOptions, async t => {
    const f = fixture(t), v1 = f.bundle('0.3.16');
    const first = await f.setup(v1);
    assert.equal(first.created, true); assert.equal(first.changed, true); assert.equal(first.extension, f.extension);
    const connection = readDeviceConnection(f.bridge);
    assert.deepEqual(Object.keys(readJSON(path.join(f.bridge, 'connection.json'))), ['version', 'token', 'port', 'publicKey', 'extensionId', 'extensionDirectory']);
    assert.equal(connection.extensionDirectory, 'extension');
    assertExtension(f.extension, expectedExtension(v1, connection));
    assert.deepEqual(new Set(fs.readdirSync(f.extension)), new Set(legacyWriteOrder));
    assert.deepEqual(fs.readdirSync(f.bridge).sort(), ['connection.json', 'extension', 'hotel.json', 'instructions.txt']);
    for (const name of ['connection.json', 'hotel.json', 'instructions.txt']) assert.equal(fs.statSync(path.join(f.bridge, name)).mode & 0o777, 0o600, name);
    assert.equal(fs.statSync(f.bridge).mode & 0o777, 0o700);
    assert.deepEqual(readJSON(path.join(f.bridge, 'hotel.json')), {version: 2, source, profile});
    // Observed: the 0.3 config.js carries the device token that the 0.3 worker sends in its hello.
    assert.ok(fs.readFileSync(path.join(f.extension, 'config.js'), 'utf8').includes(connection.token));
    const before = snapshot(f.bridge);
    const again = await f.setup(v1);
    assert.equal(again.created, false); assert.equal(again.changed, false);
    assert.deepEqual(snapshot(f.bridge), before);
});

test('0700/0600 tree: activate validates the manifest and opens only the reload page; no file changes', testOptions, async t => {
    const f = fixture(t); await f.setup(f.bundle('0.3.16'));
    const connection = readDeviceConnection(f.bridge), before = snapshot(f.bridge), browser = opener();
    const expected = `chrome-extension://${connection.extensionId}/reload.html?version=0.3.16`;
    assert.equal(readHotelActivationURL(source, profile, f.sessions), expected);
    if (process.platform === 'darwin') {
        assert.equal(await activateHotelBrowser(source, profile, f.sessions, browser.open), expected);
        assert.deepEqual(browser.opened, [expected]);
    } else await assert.rejects(activateHotelBrowser(source, profile, f.sessions, browser.open), {code: 'HOTEL_BROWSER_OPEN_UNSUPPORTED'});
    assert.deepEqual(snapshot(f.bridge), before);
});

test('0700/0600 update: files are replaced in place in a fixed order with manifest.json last, then unexpected entries are deleted', testOptions, async t => {
    const f = fixture(t); await f.setup(f.bundle('0.3.16'));
    const connection = readDeviceConnection(f.bridge), connectionDigest = sha256(path.join(f.bridge, 'connection.json'));
    const directoryInode = fs.statSync(f.extension).ino, configInode = fs.statSync(path.join(f.extension, 'config.js')).ino;
    fs.writeFileSync(path.join(f.extension, 'stale-helper.js'), 'chrome.runtime.reload()', {mode: 0o600});
    fs.mkdirSync(path.join(f.extension, 'stale-dir'), {mode: 0o700}); fs.writeFileSync(path.join(f.extension, 'stale-dir', 'inner.js'), '//', {mode: 0o600});
    const v2 = f.bundle('0.3.17'), spy = extensionRenames(t, f.extension);
    const updated = await f.setup(v2);
    spy.restore();
    assert.equal(updated.changed, true); assert.equal(updated.created, false);
    // config.js is unchanged (same port and token) and is therefore not rewritten.
    assert.deepEqual(spy.renamed, legacyWriteOrder.filter(name => name !== 'config.js'));
    assert.equal(spy.renamed.at(-1), 'manifest.json');
    assert.equal(fs.statSync(path.join(f.extension, 'config.js')).ino, configInode);
    assert.equal(fs.statSync(f.extension).ino, directoryInode, 'the extension directory is never swapped');
    assertExtension(f.extension, expectedExtension(v2, connection));
    assert.equal(sha256(path.join(f.bridge, 'connection.json')), connectionDigest);
    assert.equal(fs.existsSync(path.join(f.bridge, '.extension-install-lock')), false);
});

test('interrupted mid-set trees: each boundary leaves new code under the old manifest, activation targets the old version, and the next setup repairs', testOptions, async t => {
    const boundaries = legacyWriteOrder.filter(name => name !== 'config.js');
    assert.equal(boundaries.length, inventoryNames.length);
    for (let k = 0; k < boundaries.length; k++) {
        const f = legacyFixture();
        try {
            const v1 = f.bundle('0.3.16'); await f.setup(v1);
            const connection = readDeviceConnection(f.bridge), connectionDigest = sha256(path.join(f.bridge, 'connection.json'));
            const old = expectedExtension(v1, connection), v2 = f.bundle('0.3.17'), next = expectedExtension(v2, connection);
            const spy = extensionRenames(t, f.extension, k);
            await assert.rejects(f.setup(v2), {code: 'BROWSER_ERROR'});
            spy.restore();
            assert.deepEqual(spy.renamed, boundaries.slice(0, k));
            // Mixed set: names before the boundary are new, the rest (always including manifest.json) are old.
            const mixed = new Map([...old].map(([name, contents]) => [name, boundaries.indexOf(name) >= 0 && boundaries.indexOf(name) < k ? next.get(name)! : contents]));
            assertExtension(f.extension, mixed);
            assert.equal(fs.existsSync(path.join(f.bridge, '.extension-install-lock')), false, 'the lock is released on a thrown write');
            assert.equal(sha256(path.join(f.bridge, 'connection.json')), connectionDigest);
            assert.equal(readHotelActivationURL(source, profile, f.sessions), `chrome-extension://${connection.extensionId}/reload.html?version=0.3.16`);
            // Residue of a hard kill at the same boundary: a dead-pid lock and an in-flight temp file.
            const lock = path.join(f.bridge, '.extension-install-lock');
            fs.mkdirSync(lock, {mode: 0o700}); fs.writeFileSync(path.join(lock, 'owner'), '2147483647', {mode: 0o600});
            const temp = path.join(f.extension, '.' + boundaries[k] + '.install-0123456789abcdef');
            fs.writeFileSync(temp, next.get(boundaries[k]!)!.slice(0, 3), {mode: 0o600});
            const repaired = await f.setup(v2);
            assert.equal(repaired.changed, true);
            assertExtension(f.extension, next);
            assert.equal(fs.existsSync(temp), false); assert.equal(fs.existsSync(lock), false);
            assert.equal(sha256(path.join(f.bridge, 'connection.json')), connectionDigest);
        } finally { f.cleanup(); }
    }
});

for (const [label, directoryMode, fileMode] of [['0500/0400', 0o500, 0o400], ['0700/0400', 0o700, 0o400], ['0500/0600', 0o500, 0o600]] as const) {
    test(`${label} extension: 0.3 setup deletes legacy swap names, then fails closed without any other change`, testOptions, async t => {
        const f = fixture(t); await f.setup(f.bundle('0.3.16'));
        plantSwapNames(f.bridge); protect(f.extension, directoryMode, fileMode);
        const before = snapshot(f.bridge);
        assert.ok(before[swapStaging] && before[swapBackup]);
        await assert.rejects(f.setup(f.bundle('0.3.17')), {code: 'HOTEL_BROWSER_STATE_INVALID'});
        // Observed (unsafe for 1.0): swap-named directories are removed before the mode check fails.
        assert.deepEqual(snapshot(f.bridge), without(before, [swapStaging, swapBackup]));
    });

    // Ruling 5 Q7 + disposition N9a-3-1: the shared read-only reader accepts a 0500 extension directory, so the 0500
    // rows record post-Q7 behaviour; the 0700/0400 row keeps its original title and expectations.
    test(directoryMode === 0o500
        ? `${label} extension (post-Ruling-5-Q7): every connection reader succeeds; ${fileMode === 0o400 ? 'activate fails closed and Chrome is never opened' : 'legacy activate opens only the reload page'}; no file changes`
        : `${label} extension: activate and every connection reader fail closed; Chrome is never opened`, testOptions, async t => {
        const f = fixture(t); await f.setup(f.bundle('0.3.16'));
        const connection = readDeviceConnection(f.bridge);
        // Ruling 6: discovery carries the 64-hex hotelInstallationIdV1 (lease S-N9-installation-id-2.disposition).
        const discovery: Discovery = {version: 1, generation: 'c'.repeat(32), installationId: 'd'.repeat(64), extensionId: connection.extensionId,
            legacyPort: connection.port, ordinaryPorts: [40001, 40002, 40003, 40004, 40005, 40006, 40007, 40008], credentialPort: connection.port,
            connector: {release: '1.0.0', build: 'b'.repeat(64), protocol: connectorProtocol, capabilities: sessionCapabilities, registryVersion: 1}};
        fs.writeFileSync(path.join(f.bridge, connectorSidecarName), JSON.stringify(await signConnectorDiscovery(discovery, connection)), {mode: 0o600});
        assert.equal((await readConnectorDiscovery(f.bridge)).discovery.generation, discovery.generation);
        protect(f.extension, directoryMode, fileMode);
        const before = snapshot(f.bridge), browser = opener();
        if (directoryMode === 0o500 && fileMode === 0o600) {
            // Disposition N9a-3-1 (b): on a 0500/0600 tree (never produced by the 1.0 installer; N9a-6 guards
            // must refuse it) legacy activate now passes the directory and manifest checks and opens only the
            // reload page. It writes no file.
            const url = readHotelActivationURL(source, profile, f.sessions);
            assert.match(url, new RegExp('^chrome-extension://' + connection.extensionId + '/reload\\.html\\?version='));
            assert.equal(await activateHotelBrowser(source, profile, f.sessions, browser.open), url);
            assert.deepEqual(browser.opened, [url]);
        } else {
            assert.throws(() => readHotelActivationURL(source, profile, f.sessions), {code: 'HOTEL_BROWSER_STATE_INVALID'});
            await assert.rejects(activateHotelBrowser(source, profile, f.sessions, browser.open), {code: 'HOTEL_BROWSER_STATE_INVALID'});
            assert.deepEqual(browser.opened, []);
        }
        if (directoryMode === 0o500) {
            // Ruling 5 Q7 + disposition N9a-3-1 (a): the shared read-only reader accepts an installed extension
            // directory at exactly 0700 or 0500, so 0.3 account/search reads and the 1.0 sidecar reader succeed
            // (this replaces the pre-Q7 observation that a 0500 directory blocked every v2 reader).
            assert.deepEqual(readDeviceConnection(f.bridge), connection);
            assert.deepEqual(readHotelConnection(f.directory, source, profile), connection);
            const read = await readConnectorDiscovery(f.bridge);
            assert.deepEqual(read.connection, connection);
            assert.equal(read.discovery.generation, discovery.generation);
        } else {
            assert.deepEqual(readDeviceConnection(f.bridge), connection);
            assert.deepEqual(readHotelConnection(f.directory, source, profile), connection);
            assert.deepEqual((await readConnectorDiscovery(f.bridge)).connection, connection);
        }
        assert.deepEqual(snapshot(f.bridge), before);
    });
}

test('0500/0400 extension without hotel.json: setup still fails before hotel.json is written', testOptions, async t => {
    const f = fixture(t); await f.setup(f.bundle('0.3.16'));
    fs.rmSync(path.join(f.bridge, 'hotel.json')); protect(f.extension);
    const before = snapshot(f.bridge);
    await assert.rejects(f.setup(f.bundle('0.3.17')), {code: 'HOTEL_BROWSER_STATE_INVALID'});
    assert.equal(fs.existsSync(path.join(f.bridge, 'hotel.json')), false);
    assert.deepEqual(snapshot(f.bridge), before);
});

test('swap-named directories that are not exactly 0700 are kept and setup fails before deleting anything', testOptions, async t => {
    const f = fixture(t); await f.setup(f.bundle('0.3.16'));
    plantSwapNames(f.bridge, 0o750);
    const before = snapshot(f.bridge);
    await assert.rejects(f.setup(f.bundle('0.3.17')), {code: 'HOTEL_BROWSER_STATE_INVALID'});
    assert.deepEqual(snapshot(f.bridge), before);
});

test('0700/0600 tree: swap-named directories beside a present extension are deleted and the update proceeds', testOptions, async t => {
    const f = fixture(t); await f.setup(f.bundle('0.3.16'));
    const connection = readDeviceConnection(f.bridge);
    plantSwapNames(f.bridge);
    const v2 = f.bundle('0.3.17');
    assert.equal((await f.setup(v2)).changed, true);
    assert.equal(fs.existsSync(path.join(f.bridge, swapStaging)), false);
    assert.equal(fs.existsSync(path.join(f.bridge, swapBackup)), false);
    assertExtension(f.extension, expectedExtension(v2, connection));
});

test('missing extension with one swap backup: 0.3 setup resurrects the backup in place and rewrites it', testOptions, async t => {
    const f = fixture(t); await f.setup(f.bundle('0.3.16'));
    const connection = readDeviceConnection(f.bridge);
    plantSwapNames(f.bridge);
    fs.rmSync(path.join(f.bridge, swapBackup), {recursive: true});
    fs.renameSync(f.extension, path.join(f.bridge, swapBackup));
    const backupInode = fs.statSync(path.join(f.bridge, swapBackup)).ino;
    const v2 = f.bundle('0.3.17');
    const result = await f.setup(v2);
    assert.equal(result.changed, true);
    assert.equal(fs.statSync(f.extension).ino, backupInode, 'the backup directory itself becomes the extension');
    assert.equal(fs.existsSync(path.join(f.bridge, swapStaging)), false);
    assert.equal(fs.existsSync(path.join(f.bridge, swapBackup)), false);
    assertExtension(f.extension, expectedExtension(v2, connection));
});

test('missing extension with two swap backups fails closed and keeps every entry', testOptions, async t => {
    const f = fixture(t); await f.setup(f.bundle('0.3.16'));
    plantSwapNames(f.bridge);
    fs.renameSync(f.extension, path.join(f.bridge, '.extension-backup-00000000000000aa'));
    const before = snapshot(f.bridge);
    await assert.rejects(f.setup(f.bundle('0.3.17')), {code: 'HOTEL_BROWSER_STATE_INVALID'});
    assert.deepEqual(snapshot(f.bridge), before);
});

test('missing extension without a backup: swap names are deleted, the extension is not recreated, setup reports setup-required', testOptions, async t => {
    const f = fixture(t); await f.setup(f.bundle('0.3.16'));
    fs.mkdirSync(path.join(f.bridge, swapStaging), {mode: 0o700});
    unprotect(f.extension); fs.rmSync(f.extension, {recursive: true});
    const before = snapshot(f.bridge);
    await assert.rejects(f.setup(f.bundle('0.3.17')), {code: 'HOTEL_BROWSER_SETUP_REQUIRED'});
    assert.deepEqual(snapshot(f.bridge), without(before, [swapStaging]));
    assert.equal(fs.existsSync(f.extension), false);
});
