// N9a-3 unit tests: extension modes, transition marker, sidecar writer and the native
// mirror. Rule 11: HOME is replaced first; every path is a private temporary directory.
import {isolatedHome} from './fixtures/legacy-install/isolated-home.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {generateKeyPairSync} from 'node:crypto';
import {extensionId, type Connection} from '../src/install.js';
import {connectorProtocol} from '../src/hotel/connector/contract.js';
import {sessionCapabilities} from '../src/hotel/connector/transport/session.js';
import {installationStorageKey, readInstallationId} from '../src/hotel/installation.js';
import {inspectExtension, protectExtension, readExtensionFile, unprotectExtension} from '../src/hotel/connector/release/modes.js';
import {readTransition, removeTransitionTemps, transitionMarkerName, validTransition, writeTransition, type InstallTransition} from '../src/hotel/connector/release/transition.js';
import {connectorSidecarName, selectOrdinaryPorts, signDiscovery, verifySidecar, writeSidecar} from '../src/hotel/connector/release/sidecar.js';
import {nativeConnectionCheck} from '../src/hotel/connector/release/native.js';
import {connectorSidecarName as harnessSidecarName, readConnectorDiscovery} from '../../hotel-harness/src/connector/client-discovery.js';
import {unprotect} from './fixtures/legacy-install/tree.js';

function temp(t: test.TestContext): string {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'connector-installer-core-')));
    fs.chmodSync(root, 0o700);
    t.after(() => { unprotect(root); fs.rmSync(root, {recursive: true, force: true}); });
    return root;
}
const modeOf = (file: string) => fs.lstatSync(file).mode & 0o777;
function chmodSpecial(file: string, mode: number): void {
    if (process.getuid && process.getgid) fs.chownSync(file, process.getuid(), process.getgid());
    fs.chmodSync(file, mode);
    assert.equal(fs.lstatSync(file).mode & (mode & 0o7000), mode & 0o7000, 'special-bit test precondition');
}
function treeModes(directory: string): string {
    return modeOf(directory).toString(8) + ':' + fs.readdirSync(directory).sort().map(name => modeOf(path.join(directory, name)).toString(8)).join(',');
}
/** Permitted interruption states (disposition N9a-3-1): 0700 with 0600/0400 files, or 0500 with only 0400 files. */
function permitted(directory: string): boolean {
    const dir = modeOf(directory), files = fs.readdirSync(directory).map(name => modeOf(path.join(directory, name)));
    return dir === 0o700 ? files.every(m => m === 0o600 || m === 0o400) : dir === 0o500 && files.every(m => m === 0o400);
}
function extensionDir(root: string, names = ['worker.js', 'config.js', 'reload.js', 'manifest.json']): string {
    const directory = path.join(root, 'extension'); fs.mkdirSync(directory, {mode: 0o700}); fs.chmodSync(directory, 0o700);
    for (const name of names) fs.writeFileSync(path.join(directory, name), '// ' + name + '\n', {mode: 0o600});
    return directory;
}
function connection(root: string): Connection {
    const publicKey = generateKeyPairSync('rsa', {modulusLength: 2048}).publicKey.export({type: 'spki', format: 'der'}).toString('base64');
    const value: Connection = {version: 2, token: 'a'.repeat(64), port: 41234, publicKey, extensionId: extensionId(publicKey), extensionDirectory: 'extension'};
    fs.writeFileSync(path.join(root, 'connection.json'), JSON.stringify(value) + '\n', {mode: 0o600});
    return value;
}
const hello = {release: '1.0.0', build: 'b'.repeat(64), protocol: connectorProtocol, capabilities: sessionCapabilities, registryVersion: 1 as const};

test('HOME is isolated before installer modules are evaluated', () => {
    assert.equal(os.homedir(), isolatedHome);
});

test('protect applies 0400 to every file first, then 0500 to the directory; unprotect reverses the order; no step is ever 0500/0600', t => {
    const root = temp(t), directory = extensionDir(root);
    const seen: Array<[string, string]> = [];
    const record = (name: string) => { assert.ok(permitted(directory), name + ' ' + treeModes(directory)); seen.push([name, treeModes(directory)]); };
    assert.equal(inspectExtension(directory).state, 'writable');
    protectExtension(directory, record);
    assert.deepEqual(seen.map(([name]) => name), ['protect:file:config.js', 'protect:file:manifest.json', 'protect:file:reload.js', 'protect:file:worker.js', 'protect:directory']);
    assert.deepEqual(seen.map(([, modes]) => modes), ['700:400,600,600,600', '700:400,400,600,600', '700:400,400,400,600', '700:400,400,400,400', '500:400,400,400,400']);
    assert.equal(inspectExtension(directory).state, 'protected');
    assert.equal(modeOf(root), 0o700, 'the connection root keeps its mode');
    protectExtension(directory, () => assert.fail('protect is idempotent on a protected tree'));
    seen.length = 0;
    unprotectExtension(directory, record);
    assert.deepEqual(seen.map(([name]) => name), ['unprotect:directory', 'unprotect:file:config.js', 'unprotect:file:manifest.json', 'unprotect:file:reload.js', 'unprotect:file:worker.js']);
    assert.deepEqual(seen.map(([, modes]) => modes), ['700:400,400,400,400', '700:600,400,400,400', '700:600,600,400,400', '700:600,600,600,400', '700:600,600,600,600']);
    assert.equal(inspectExtension(directory).state, 'writable');
});

test('interrupted protect/unprotect leaves a partial 0700 tree that either operation completes', t => {
    const root = temp(t), directory = extensionDir(root);
    let calls = 0;
    assert.throws(() => protectExtension(directory, () => { if (++calls === 2) throw new Error('crash'); }), /crash/);
    assert.equal(inspectExtension(directory).state, 'partial'); assert.ok(permitted(directory));
    protectExtension(directory); assert.equal(inspectExtension(directory).state, 'protected');
    calls = 0;
    assert.throws(() => unprotectExtension(directory, () => { if (++calls === 1) throw new Error('crash'); }), /crash/);
    assert.equal(treeModes(directory), '700:400,400,400,400'); assert.equal(inspectExtension(directory).state, 'partial');
    unprotectExtension(directory); assert.equal(inspectExtension(directory).state, 'writable');
});

test('inspection refuses 0500/0600 and every other unpermitted extension tree without changing it', t => {
    const root = temp(t);
    const cases: Array<[string, (directory: string) => void]> = [
        ['0500/0600', d => fs.chmodSync(d, 0o500)],
        ['0500 mixed', d => { fs.chmodSync(path.join(d, 'worker.js'), 0o400); fs.chmodSync(d, 0o500); }],
        ['0555 directory', d => fs.chmodSync(d, 0o555)],
        ['0750 directory', d => fs.chmodSync(d, 0o750)],
        ['0705 directory', d => fs.chmodSync(d, 0o705)],
        ['0644 file', d => fs.chmodSync(path.join(d, 'worker.js'), 0o644)],
        ['0444 file', d => fs.chmodSync(path.join(d, 'worker.js'), 0o444)],
        ['subdirectory', d => fs.mkdirSync(path.join(d, 'nested'), {mode: 0o700})],
        ['file symlink', d => fs.symlinkSync(path.join(d, 'worker.js'), path.join(d, 'linked.js'))],
    ];
    for (const [label, mutate] of cases) {
        const base = path.join(root, label.replace(/\W/g, '-')); fs.mkdirSync(base, {mode: 0o700});
        const directory = extensionDir(base); mutate(directory);
        const before = treeModes(directory);
        for (const operation of [inspectExtension, protectExtension, unprotectExtension]) assert.throws(() => operation(directory), {code: 'state-invalid'}, label);
        assert.equal(treeModes(directory), before, label);
    }
    const linked = path.join(root, 'linked-extension'); fs.mkdirSync(path.join(root, 'linked-target-root'), {mode: 0o700}); fs.symlinkSync(extensionDir(path.join(root, 'linked-target-root')), linked);
    for (const operation of [inspectExtension, protectExtension, unprotectExtension]) assert.throws(() => operation(linked), {code: 'state-invalid'});
});

test('exact modes include special bits: 01500, 04400 and 02700 trees and 04600 files are refused (review Low finding)', t => {
    const root = temp(t);
    const cases: Array<[string, (d: string) => void]> = [
        ['01500', d => { for (const n of fs.readdirSync(d)) fs.chmodSync(path.join(d, n), 0o400); chmodSpecial(d, 0o1500); }],
        ['04400 file', d => { for (const n of fs.readdirSync(d)) fs.chmodSync(path.join(d, n), 0o400); chmodSpecial(path.join(d, 'worker.js'), 0o4400); fs.chmodSync(d, 0o500); }],
        ['02700', d => chmodSpecial(d, 0o2700)],
        ['04600 file', d => chmodSpecial(path.join(d, 'worker.js'), 0o4600)],
    ];
    for (const [label, mutate] of cases) {
        const base = path.join(root, 'case' + label.replace(/\W/g, '')); fs.mkdirSync(base, {mode: 0o700});
        const directory = extensionDir(base); mutate(directory);
        const before = treeModes(directory);
        for (const operation of [inspectExtension, protectExtension, unprotectExtension]) assert.throws(() => operation(directory), {code: 'state-invalid'}, label);
        assert.equal(treeModes(directory), before, label);
    }
    fs.mkdirSync(path.join(root, 'reader'), {mode: 0o700}); const file = path.join(extensionDir(path.join(root, 'reader')), 'worker.js');
    for (const mode of [0o4400, 0o2600, 0o1600]) { chmodSpecial(file, mode); assert.throws(() => readExtensionFile(file), {code: 'state-invalid'}, mode.toString(8)); }
});

test('N9a reader accepts owned regular 0400 and 0600 extension files only', t => {
    const root = temp(t), directory = extensionDir(root), file = path.join(directory, 'worker.js');
    for (const mode of [0o400, 0o600]) { fs.chmodSync(file, mode); assert.equal(readExtensionFile(file).toString(), '// worker.js\n'); }
    for (const mode of [0o644, 0o440, 0o604, 0o000, 0o700]) { fs.chmodSync(file, mode); assert.throws(() => readExtensionFile(file), {code: 'state-invalid'}, mode.toString(8)); }
    fs.chmodSync(file, 0o600);
    fs.symlinkSync(file, path.join(directory, 'link.js')); assert.throws(() => readExtensionFile(path.join(directory, 'link.js')), {code: 'state-invalid'});
    assert.throws(() => readExtensionFile(file, 4), {code: 'state-invalid'});
    assert.throws(() => readExtensionFile(directory), {code: 'state-invalid'});
});

test('transition marker round-trips at exact 0600 and fails closed on any deviation', t => {
    const root = temp(t);
    const marker: InstallTransition = {version: 1, kind: 'install', mode: 'upgrade', transaction: 'c'.repeat(32), sequence: 1, phase: 'prepared',
        target: {release: '1.0.0', build: 'b'.repeat(64)}, extensionId: 'a'.repeat(32), connectionDigest: 'd'.repeat(64),
        releaseInventory: null, configurationInventory: null, publication: null};
    assert.equal(readTransition(root), undefined);
    writeTransition(root, marker);
    assert.deepEqual(readTransition(root), marker);
    const file = path.join(root, transitionMarkerName);
    assert.equal(modeOf(file), 0o600); assert.equal(modeOf(root), 0o700);
    assert.deepEqual(fs.readdirSync(root), [transitionMarkerName]);
    const original = fs.readFileSync(file, 'utf8');
    const bad: unknown[] = [
        {...marker, extra: true}, {...marker, version: 2}, {...marker, phase: 'unknown'}, {...marker, mode: 'rollback'},
        {...marker, kind: 'rollback'}, {...marker, sequence: 0}, {...marker, transaction: 'C'.repeat(32)}, {...marker, connectionDigest: null},
        {...marker, target: {release: '1.0.0'}}, {...marker, target: {release: 'v1', build: 'b'.repeat(64)}}, [marker], null,
    ];
    for (const value of bad) {
        assert.equal(validTransition(value), false, JSON.stringify(value));
        assert.throws(() => writeTransition(root, value as InstallTransition), {code: 'invalid-input'});
        fs.writeFileSync(file, JSON.stringify(value)); assert.throws(() => readTransition(root), {code: 'transition-invalid'}, JSON.stringify(value));
    }
    for (const text of ['', '{', original + 'x']) { fs.writeFileSync(file, text); assert.throws(() => readTransition(root), {code: 'transition-invalid'}); }
    fs.writeFileSync(file, original); fs.chmodSync(file, 0o644); assert.throws(() => readTransition(root), {code: 'transition-invalid'});
    fs.chmodSync(file, 0o600); fs.writeFileSync(file, original + ' '.repeat(17000)); assert.throws(() => readTransition(root), {code: 'transition-invalid'});
    fs.rmSync(file); fs.symlinkSync(path.join(root, 'elsewhere'), file); assert.throws(() => readTransition(root), {code: 'transition-invalid'});
    fs.unlinkSync(file); fs.mkdirSync(file); assert.throws(() => readTransition(root), {code: 'transition-invalid'});
    assert.throws(() => writeTransition(root, marker), {code: 'transition-invalid'});
    fs.rmSync(file, {recursive: true});
    // Phase-dependent fields (review fix round 1).
    const inventory = [{name: 'manifest.json', sha256: '1'.repeat(64)}, {name: 'worker.js', sha256: '2'.repeat(64)}];
    const publication = {installationId: 'e'.repeat(64), generation: 'f'.repeat(32), ordinaryPorts: [40001, 40002, 40003, 40004, 40005, 40006, 40007, 40008], connectorDigest: '3'.repeat(64)};
    const valid: unknown[] = [
        {...marker, mode: 'first-install', phase: 'identity-pending', extensionId: null, connectionDigest: null},
        {...marker, mode: 'first-install', phase: 'identity-pending'},
        {...marker, phase: 'release-writing', releaseInventory: inventory},
        {...marker, phase: 'discovery-publishing', releaseInventory: inventory, configurationInventory: [{name: 'transport.js', sha256: '4'.repeat(64)}], publication},
    ];
    for (const value of valid) assert.equal(validTransition(value), true, JSON.stringify(value).slice(0, 120));
    const invalid: unknown[] = [
        {...marker, phase: 'identity-pending', extensionId: null, connectionDigest: null},
        {...marker, mode: 'first-install', phase: 'identity-pending', extensionId: null},
        {...marker, extensionId: null},
        {...marker, phase: 'release-writing'},
        {...marker, releaseInventory: inventory},
        {...marker, phase: 'release-writing', releaseInventory: [...inventory].reverse()},
        {...marker, phase: 'release-writing', releaseInventory: [inventory[0], inventory[0]]},
        {...marker, phase: 'release-writing', releaseInventory: [{name: 'Worker.js', sha256: '1'.repeat(64)}]},
        {...marker, phase: 'release-writing', releaseInventory: [{name: 'ſcript.js', sha256: '1'.repeat(64)}]},
        {...marker, phase: 'release-writing', releaseInventory: [{name: 'ｗorker.js', sha256: '1'.repeat(64)}]},
        {...marker, phase: 'discovery-publishing', releaseInventory: inventory, configurationInventory: [], publication: null},
        {...marker, phase: 'discovery-publishing', releaseInventory: inventory, configurationInventory: null, publication},
        {...marker, phase: 'discovery-publishing', releaseInventory: inventory, configurationInventory: [{name: 'worker.js', sha256: '4'.repeat(64)}], publication},
        {...marker, phase: 'discovery-publishing', releaseInventory: inventory, configurationInventory: [], publication: {...publication, ordinaryPorts: [1]}},
    ];
    for (const value of invalid) assert.equal(validTransition(value), false, JSON.stringify(value).slice(0, 160));
    // Special bits are not exact 0600.
    writeTransition(root, marker); fs.chmodSync(file, 0o4600); assert.throws(() => readTransition(root), {code: 'transition-invalid'}); fs.rmSync(file);
    // Reserved rollback phases parse; their writer belongs to N9a-7.
    const rollback = {...marker, kind: 'rollback', mode: 'rollback', phase: 'rollback-prepared'};
    assert.equal(validTransition(rollback), true);
    // Interrupted-write temps are removed by exact pattern only.
    fs.writeFileSync(path.join(root, '.' + transitionMarkerName + '.0123456789abcdef'), '{', {mode: 0o600});
    fs.writeFileSync(path.join(root, '.' + transitionMarkerName + '.not-ours'), '{', {mode: 0o600});
    removeTransitionTemps(root);
    assert.deepEqual(fs.readdirSync(root), ['.' + transitionMarkerName + '.not-ours']);
    assert.doesNotMatch(transitionMarkerName, /^\.extension-(?:staging|backup)-/);
});

test('sidecar writer selects nine distinct ports with credential = legacy, and readConnectorDiscovery verifies what it writes', async t => {
    const root = temp(t); extensionDir(root); const record = connection(root), recordBytes = fs.readFileSync(path.join(root, 'connection.json'));
    assert.equal(connectorSidecarName, harnessSidecarName);
    const ports = await selectOrdinaryPorts(record.port);
    assert.equal(ports.length, 8); assert.equal(new Set([...ports, record.port]).size, 9);
    const signed = await signDiscovery(record, {installationId: 'e'.repeat(64), connector: hello, ordinaryPorts: ports, generation: 'f'.repeat(32)});
    assert.equal(signed.discovery.credentialPort, record.port); assert.equal(signed.discovery.legacyPort, record.port);
    writeSidecar(root, signed);
    assert.equal(modeOf(path.join(root, connectorSidecarName)), 0o600); assert.equal(modeOf(root), 0o700);
    const read = await readConnectorDiscovery(root);
    assert.deepEqual(read.discovery, signed.discovery); assert.deepEqual(read.connection, record);
    assert.deepEqual(await verifySidecar(root, record), signed.discovery);
    assert.ok(fs.readFileSync(path.join(root, 'connection.json')).equals(recordBytes), 'the v2 record bytes are unchanged');
    // Invalid inputs are refused before any write.
    for (const change of [{ordinaryPorts: [...ports.slice(0, 7), record.port]}, {ordinaryPorts: [...ports.slice(0, 7), ports[0]!]}, {ordinaryPorts: ports.slice(0, 7)},
        {installationId: 'e'.repeat(32)}, {installationId: 'E'.repeat(64)}, {connector: {...hello, build: 'x'}}, {generation: 'g'}]) {
        await assert.rejects(signDiscovery(record, {installationId: 'e'.repeat(64), connector: hello, ordinaryPorts: ports, ...change}), {code: 'invalid-input'}, JSON.stringify(change));
    }
    // Tampering, another token, mode and link changes all fail verification.
    const file = path.join(root, connectorSidecarName), original = fs.readFileSync(file, 'utf8');
    const tampered = JSON.parse(original); tampered.discovery.ordinaryPorts.reverse(); fs.writeFileSync(file, JSON.stringify(tampered));
    await assert.rejects(verifySidecar(root, record), {code: 'verification-failed'}); await assert.rejects(readConnectorDiscovery(root), {code: 'access-denied'});
    fs.writeFileSync(file, original);
    await assert.rejects(verifySidecar(root, {...record, token: 'b'.repeat(64)}), {code: 'verification-failed'});
    fs.chmodSync(file, 0o644); await assert.rejects(verifySidecar(root, record), {code: 'verification-failed'}); fs.chmodSync(file, 0o600);
    fs.unlinkSync(file); fs.symlinkSync(path.join(root, 'connection.json'), file);
    assert.throws(() => writeSidecar(root, signed), {code: 'state-invalid'});
    await assert.rejects(verifySidecar(root, record), {code: 'verification-failed'});
});

test('the preserved 0.3 64-hex installation identity is published and verified in 1.0 discovery', async t => {
    const root = temp(t); extensionDir(root); const record = connection(root);
    const ports = await selectOrdinaryPorts(record.port);
    const legacyInstallationId = 'a1'.repeat(32);
    const storage = {get: async () => ({[installationStorageKey]: legacyInstallationId})};
    const installationId = await readInstallationId(storage, 'upgrade');
    const signed = await signDiscovery(record, {installationId, connector: hello, ordinaryPorts: ports});
    writeSidecar(root, signed);
    assert.equal((await readConnectorDiscovery(root)).discovery.installationId, legacyInstallationId);
    assert.equal((await verifySidecar(root, record)).installationId, legacyInstallationId);
});

test('native mirror follows the Swift shared-connection checks', t => {
    const root = temp(t); extensionDir(root); const record = connection(root);
    const settings = {source: 'hotels', profile: 'personal'};
    // Settings are optional before setup: the installer never writes them.
    assert.deepEqual(nativeConnectionCheck(root), {ok: true});
    assert.deepEqual(nativeConnectionCheck(root, 'personal'), {ok: false, failure: 'settings'}, 'expected settings must exist');
    fs.writeFileSync(path.join(root, 'hotel.json'), JSON.stringify({version: 2, ...settings}), {mode: 0o600});
    assert.deepEqual(nativeConnectionCheck(root, 'personal'), {ok: true});
    // The extension directory is never inspected by the native paths.
    fs.chmodSync(path.join(root, 'extension'), 0o500); assert.deepEqual(nativeConnectionCheck(root, 'personal'), {ok: true}); fs.chmodSync(path.join(root, 'extension'), 0o700);
    const file = path.join(root, 'connection.json'), original = fs.readFileSync(file, 'utf8');
    // mode & 0o077 == 0 (0400 and 0600 both pass, any group/other bit fails).
    fs.chmodSync(file, 0o400); assert.equal(nativeConnectionCheck(root).ok, true); fs.chmodSync(file, 0o640); assert.deepEqual(nativeConnectionCheck(root), {ok: false, failure: 'connection'}); fs.chmodSync(file, 0o600);
    for (const value of [{...record, extra: 1}, {...record, version: 1}, {...record, version: '2'}, {...record, version: true}, {...record, extensionId: 'A'.repeat(32)}, [record],
        {...record, token: 'A'.repeat(64)}, {...record, token: 'a'.repeat(63)}, {...record, token: 1}, {...record, port: 1023}, {...record, port: 65536}, {...record, port: 41234.5}, {...record, port: '41234'}, {...record, port: true}]) {
        fs.writeFileSync(file, JSON.stringify(value)); assert.deepEqual(nativeConnectionCheck(root), {ok: false, failure: 'connection'}, JSON.stringify(value).slice(0, 40));
    }
    for (const port of [1024, 65535]) { fs.writeFileSync(file, JSON.stringify({...record, port})); assert.deepEqual(nativeConnectionCheck(root), {ok: true}, String(port)); }
    fs.writeFileSync(file, original + ' '.repeat(32768)); assert.deepEqual(nativeConnectionCheck(root), {ok: false, failure: 'connection'});
    fs.writeFileSync(file, original);
    const settingsFile = path.join(root, 'hotel.json');
    for (const value of [{version: 2, ...settings, extra: 1}, {version: 2, source: 'hilton', profile: 'personal'}, {version: 1, source: 'hilton', profile: 'personal', browserSubdir: 'browser'}, {version: 3, ...settings}, {version: 2, source: 'hotels', profile: 'Bad Name'}, {version: 2, source: 'hotels', profile: 'a..b'}]) {
        fs.writeFileSync(settingsFile, JSON.stringify(value)); assert.deepEqual(nativeConnectionCheck(root), {ok: false, failure: 'settings'}, JSON.stringify(value));
    }
    // A profile alias may join its segments with single dots.
    fs.writeFileSync(settingsFile, JSON.stringify({version: 2, source: 'hotels', profile: 'lifeng.wei'})); assert.deepEqual(nativeConnectionCheck(root, 'lifeng.wei'), {ok: true});
    fs.writeFileSync(settingsFile, JSON.stringify({version: 2, ...settings})); assert.deepEqual(nativeConnectionCheck(root, 'other'), {ok: false, failure: 'settings'});
    const alias = path.join(path.dirname(root), path.basename(root) + '-alias'); fs.symlinkSync(root, alias);
    t.after(() => fs.rmSync(alias, {force: true}));
    assert.deepEqual(nativeConnectionCheck(alias), {ok: false, failure: 'root'});
});
