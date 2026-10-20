import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {accessorPlistSupported} from '../../credential-client/src/client.js';

// Root-gate source guard for the frozen protocol-4 Keychain accessor.
// Plain Node on every platform: no Swift, Keychain or installed state. It checks that the
// protected native, plist, signing and installer files match the README manifest and that
// every runtime-protocol declaration, including the worker range, agrees with it. Whether a manifest change carries a
// new reviewed revision and justification is an independent-review rule, not checked here.
const repository = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const accessorDirectory = 'packages/credential-accessor';
const clientFile = 'packages/credential-client/src/client.ts';
const workerBuildFile = 'packages/credential-worker/build.mjs';
const harnessGateFile = 'packages/hotel-harness/src/credentials.ts';
const fixedProtected = ['Info.plist.template', 'Worker-Info.plist.template', 'scripts/build-install.sh', 'create-identity.mjs', 'ImportSigningIdentity.swift'];
const begin = '<!-- accessor-source-freeze:begin -->', end = '<!-- accessor-source-freeze:end -->';
const manifestKeys = ['compatibility', 'files', 'justification', 'protocol', 'sourceRevision'];

type Entry = {path: string; sha256: string};
type Manifest = {sourceRevision: string; protocol: number; justification: string; compatibility: string; files: Entry[]};

/** Protected inventory: every Swift file under Sources plus the fixed build/sign/install inputs. */
function protectedFiles(root: string): string[] {
    const accessor = path.join(root, accessorDirectory), found: string[] = [];
    const walk = (relative: string): void => {
        for (const entry of fs.readdirSync(path.join(accessor, relative), {withFileTypes: true})) {
            const child = path.posix.join(relative, entry.name);
            if (entry.isDirectory()) walk(child);
            else if (entry.name.endsWith('.swift')) found.push(child);
        }
    };
    if (fs.existsSync(path.join(accessor, 'Sources'))) walk('Sources');
    for (const name of fixedProtected) if (fs.existsSync(path.join(accessor, name))) found.push(name);
    return found.sort();
}

function readManifest(root: string): unknown {
    const text = fs.readFileSync(path.join(root, accessorDirectory, 'README.md'), 'utf8');
    const start = text.indexOf(begin), stop = text.indexOf(end);
    if (start < 0 || stop < start || text.indexOf(begin, start + 1) >= 0) throw new Error('README must contain exactly one source-freeze manifest');
    const block = /^\s*```json\n([\s\S]*)\n```\s*$/.exec(text.slice(start + begin.length, stop));
    if (!block) throw new Error('source-freeze manifest must be one fenced json block');
    return JSON.parse(block[1]!);
}

function shapeProblems(value: unknown): string[] {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return ['manifest is not an object'];
    const manifest = value as Record<string, unknown>, problems: string[] = [];
    if (JSON.stringify(Object.keys(manifest).sort()) !== JSON.stringify(manifestKeys)) problems.push('manifest keys');
    if (typeof manifest.sourceRevision !== 'string' || !/^[0-9a-f]{40}$/.test(manifest.sourceRevision)) problems.push('sourceRevision');
    if (manifest.protocol !== 4) problems.push('protocol');
    for (const key of ['justification', 'compatibility'] as const)
        if (typeof manifest[key] !== 'string' || !(manifest[key] as string).trim()) problems.push(key);
    const files = manifest.files;
    if (!Array.isArray(files) || !files.length) return [...problems, 'files'];
    files.forEach((entry, index) => {
        if (!entry || typeof entry !== 'object' || JSON.stringify(Object.keys(entry).sort()) !== '["path","sha256"]' ||
            typeof entry.path !== 'string' || !entry.path || typeof entry.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(entry.sha256)) problems.push(`files[${index}]`);
        else if (index > 0 && !(files[index - 1].path < entry.path)) problems.push(`files[${index}] not strictly sorted`);
    });
    return problems;
}

function protocolDeclarations(root: string): Record<string, number | undefined> {
    const read = (file: string) => fs.existsSync(path.join(root, file)) ? fs.readFileSync(path.join(root, file), 'utf8') : '';
    const first = (text: string, pattern: RegExp) => { const match = pattern.exec(text); return match ? Number(match[1]) : undefined; };
    const client = read(clientFile), plistCheck = /export function accessorPlistSupported[\s\S]*?\n}/.exec(client)?.[0] ?? '';
    const workerPlist = read(`${accessorDirectory}/Worker-Info.plist.template`), build = read(workerBuildFile), gate = read(harnessGateFile);
    return {
        // Same line format keychain-acceptance.sh parses.
        'BundleCheck.swift AccessorProtocol.version': first(read(`${accessorDirectory}/Sources/Core/BundleCheck.swift`), /^ {4}public static let version = (\d+)$/m),
        'Info.plist.template PAAccessorProtocolVersion': first(read(`${accessorDirectory}/Info.plist.template`), /<key>PAAccessorProtocolVersion<\/key>\s*<integer>(\d+)<\/integer>/),
        'build-install.sh ACCESSOR_PROTOCOL': first(read(`${accessorDirectory}/scripts/build-install.sh`), /^ACCESSOR_PROTOCOL=(\d+)$/m),
        'client.ts accessorPlistSupported': first(plistCheck, /PAAccessorProtocolVersion<\\\/key>\\s\*<integer>(\d+)<\\\/integer>/),
        'Worker-Info.plist.template PAWorkerAccessorProtocolMinimum': first(workerPlist, /<key>PAWorkerAccessorProtocolMinimum<\/key>\s*<integer>(\d+)<\/integer>/),
        'Worker-Info.plist.template PAWorkerAccessorProtocolMaximum': first(workerPlist, /<key>PAWorkerAccessorProtocolMaximum<\/key>\s*<integer>(\d+)<\/integer>/),
        'build.mjs accessorProtocol.minimum': first(build, /accessorProtocol:\{minimum:(\d+),maximum:\d+\}/),
        'build.mjs accessorProtocol.maximum': first(build, /accessorProtocol:\{minimum:\d+,maximum:(\d+)\}/),
        'credentials.ts requireSealedHotelWorker minimum': first(gate, /accessorProtocol\?\.minimum!==(\d+)/),
        'credentials.ts requireSealedHotelWorker maximum': first(gate, /accessorProtocol\?\.maximum!==(\d+)/),
    };
}

/** All guard failures for a checkout rooted at `root`; empty means the freeze holds. */
function freezeProblems(root: string): string[] {
    let manifest: unknown;
    try { manifest = readManifest(root); } catch (error) { return [(error as Error).message]; }
    const shape = shapeProblems(manifest);
    if (shape.length) return shape.map(problem => `manifest shape: ${problem}`);
    const {files, protocol} = manifest as Manifest, problems: string[] = [];
    const recorded = files.map(entry => entry.path), actual = protectedFiles(root);
    for (const file of actual) if (!recorded.includes(file)) problems.push(`unrecorded protected file: ${file}`);
    for (const file of recorded) if (!actual.includes(file)) problems.push(`missing protected file: ${file}`);
    for (const entry of files) {
        if (!actual.includes(entry.path)) continue;
        const digest = createHash('sha256').update(fs.readFileSync(path.join(root, accessorDirectory, entry.path))).digest('hex');
        if (digest !== entry.sha256) problems.push(`digest mismatch: ${entry.path}`);
    }
    for (const [location, value] of Object.entries(protocolDeclarations(root)))
        if (value !== protocol) problems.push(`protocol mismatch: ${location}`);
    return problems;
}

/** A synthetic checkout holding copies of every file the guard reads. */
function syntheticCopy(t: {after: (fn: () => void) => void}): string {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'accessor-contract-'));
    t.after(() => fs.rmSync(root, {recursive: true, force: true}));
    fs.cpSync(path.join(repository, accessorDirectory), path.join(root, accessorDirectory), {recursive: true, filter: source => path.basename(source) !== '.build'});
    for (const file of [clientFile, workerBuildFile, harnessGateFile]) {
        fs.mkdirSync(path.dirname(path.join(root, file)), {recursive: true});
        fs.copyFileSync(path.join(repository, file), path.join(root, file));
    }
    return root;
}
const accessorPath = (root: string, file: string) => path.join(root, accessorDirectory, file);
function editManifest(root: string, change: (manifest: Record<string, unknown>) => void): void {
    const file = accessorPath(root, 'README.md'), text = fs.readFileSync(file, 'utf8');
    const manifest = readManifest(root) as Record<string, unknown>; change(manifest);
    const start = text.indexOf(begin) + begin.length, stop = text.indexOf(end);
    fs.writeFileSync(file, text.slice(0, start) + '\n```json\n' + JSON.stringify(manifest, null, 2) + '\n```\n' + text.slice(stop));
}

test('the frozen accessor sources, plists, signing tools and installer match the README source-freeze manifest', () => {
    assert.deepEqual(freezeProblems(repository), []);
    const manifest = readManifest(repository) as Manifest;
    assert.ok(manifest.files.some(entry => entry.path === 'Sources/Core/Operations.swift'), 'native Swift sources are protected');
    for (const name of fixedProtected) assert.ok(manifest.files.some(entry => entry.path === name), `${name} is protected`);
});

test('the client accepts exactly the manifest protocol from the accessor plist template', () => {
    const plist = fs.readFileSync(accessorPath(repository, 'Info.plist.template'), 'utf8');
    assert.equal(accessorPlistSupported(plist), true);
    assert.equal(accessorPlistSupported(plist.replace(/(<key>PAAccessorProtocolVersion<\/key>\s*<integer>)4/, '$13')), false);
    assert.equal(accessorPlistSupported(plist.replace(/(<key>PAAccessorProtocolVersion<\/key>\s*<integer>)4/, '$15')), false);
});

test('credential setup installs routinely and never upgrades the native accessor', () => {
    const setup = fs.readFileSync(path.join(repository, 'scripts/setup.mjs'), 'utf8');
    assert.match(setup, /scripts\/build-install\.sh'\)[\s\S]*'--install'/);
    assert.doesNotMatch(setup, /upgrade-accessor/);
});

test('the guard accepts an unchanged synthetic copy and ignores files outside the freeze', t => {
    const root = syntheticCopy(t);
    assert.deepEqual(freezeProblems(root), []);
    for (const file of ['README.md', 'Tests/main.swift', 'scripts/run-native-tests.sh', 'scripts/keychain-acceptance.sh'])
        fs.appendFileSync(accessorPath(root, file), '\n');
    fs.appendFileSync(path.join(root, clientFile), '\n// compatible client change\n');
    assert.deepEqual(freezeProblems(root), [], 'README, test, acceptance and compatible client edits need no manifest change');
});

test('a one-byte change to any protected file fails the guard', t => {
    const root = syntheticCopy(t);
    for (const file of protectedFiles(root)) {
        const target = accessorPath(root, file), original = fs.readFileSync(target), changed = Buffer.from(original);
        changed.writeUInt8(changed.readUInt8(changed.length - 1) ^ 1, changed.length - 1); fs.writeFileSync(target, changed);
        assert.ok(freezeProblems(root).includes(`digest mismatch: ${file}`), file);
        fs.writeFileSync(target, original);
    }
    assert.deepEqual(freezeProblems(root), []);
});

test('added, deleted and renamed protected files fail the guard', t => {
    const root = syntheticCopy(t);
    for (const added of ['Sources/Core/Extra.swift', 'Sources/App/Extra.swift', 'Sources/Nested/Deep/Extra.swift']) {
        fs.mkdirSync(path.dirname(accessorPath(root, added)), {recursive: true});
        fs.writeFileSync(accessorPath(root, added), 'import Foundation\n');
        assert.deepEqual(freezeProblems(root), [`unrecorded protected file: ${added}`], added);
        fs.rmSync(accessorPath(root, added));
    }
    // Files that also carry a protocol declaration report that mismatch too when deleted.
    const declaring = ['Info.plist.template', 'Worker-Info.plist.template', 'scripts/build-install.sh'];
    for (const deleted of ['Sources/Core/Lock.swift', 'Sources/App/main.swift', ...fixedProtected.filter(name => !declaring.includes(name))]) {
        const original = fs.readFileSync(accessorPath(root, deleted));
        fs.rmSync(accessorPath(root, deleted));
        assert.deepEqual(freezeProblems(root), [`missing protected file: ${deleted}`], deleted);
        fs.writeFileSync(accessorPath(root, deleted), original);
    }
    for (const deleted of declaring) {
        const original = fs.readFileSync(accessorPath(root, deleted));
        fs.rmSync(accessorPath(root, deleted));
        assert.ok(freezeProblems(root).includes(`missing protected file: ${deleted}`), deleted);
        fs.writeFileSync(accessorPath(root, deleted), original);
    }
    fs.renameSync(accessorPath(root, 'Sources/Core/Lock.swift'), accessorPath(root, 'Sources/Core/ProfileLock.swift'));
    assert.deepEqual(freezeProblems(root), ['unrecorded protected file: Sources/Core/ProfileLock.swift', 'missing protected file: Sources/Core/Lock.swift']);
    fs.renameSync(accessorPath(root, 'Sources/Core/ProfileLock.swift'), accessorPath(root, 'Sources/Core/Lock.swift'));
    fs.renameSync(accessorPath(root, 'create-identity.mjs'), accessorPath(root, 'create-identity.js'));
    assert.deepEqual(freezeProblems(root), ['missing protected file: create-identity.mjs']);
    fs.renameSync(accessorPath(root, 'create-identity.js'), accessorPath(root, 'create-identity.mjs'));
    assert.deepEqual(freezeProblems(root), []);
});

test('each runtime-protocol declaration that differs from the manifest fails the guard', t => {
    const root = syntheticCopy(t);
    const cases: [string, string, RegExp, string][] = [
        [accessorPath(root, 'Sources/Core/BundleCheck.swift'), 'BundleCheck.swift AccessorProtocol.version', /(public static let version = )4/, '$15'],
        [accessorPath(root, 'Info.plist.template'), 'Info.plist.template PAAccessorProtocolVersion', /(<key>PAAccessorProtocolVersion<\/key>\s*<integer>)4/, '$15'],
        [accessorPath(root, 'scripts/build-install.sh'), 'build-install.sh ACCESSOR_PROTOCOL', /^(ACCESSOR_PROTOCOL=)4$/m, '$15'],
        [path.join(root, clientFile), 'client.ts accessorPlistSupported', /(PAAccessorProtocolVersion<\\\/key>\\s\*<integer>)4/, '$15'],
        [accessorPath(root, 'Worker-Info.plist.template'), 'Worker-Info.plist.template PAWorkerAccessorProtocolMinimum', /(<key>PAWorkerAccessorProtocolMinimum<\/key>\s*<integer>)4/, '$13'],
        [accessorPath(root, 'Worker-Info.plist.template'), 'Worker-Info.plist.template PAWorkerAccessorProtocolMaximum', /(<key>PAWorkerAccessorProtocolMaximum<\/key>\s*<integer>)4/, '$15'],
        [path.join(root, workerBuildFile), 'build.mjs accessorProtocol.minimum', /(accessorProtocol:\{minimum:)4/, '$13'],
        [path.join(root, workerBuildFile), 'build.mjs accessorProtocol.maximum', /(accessorProtocol:\{minimum:4,maximum:)4/, '$15'],
        [path.join(root, harnessGateFile), 'credentials.ts requireSealedHotelWorker minimum', /(accessorProtocol\?\.minimum!==)4/, '$13'],
        [path.join(root, harnessGateFile), 'credentials.ts requireSealedHotelWorker maximum', /(accessorProtocol\?\.maximum!==)4/, '$15'],
    ];
    for (const [file, location, pattern, replacement] of cases) {
        const original = fs.readFileSync(file, 'utf8'), changed = original.replace(pattern, replacement);
        assert.notEqual(changed, original, location);
        fs.writeFileSync(file, changed);
        assert.ok(freezeProblems(root).includes(`protocol mismatch: ${location}`), location);
        fs.writeFileSync(file, original.replace(pattern, '$1'));
        assert.ok(freezeProblems(root).includes(`protocol mismatch: ${location}`), `${location} removed`);
        fs.writeFileSync(file, original);
    }
    assert.deepEqual(freezeProblems(root), []);
});

test('a malformed manifest fails the guard', t => {
    const root = syntheticCopy(t), readme = accessorPath(root, 'README.md'), original = fs.readFileSync(readme, 'utf8');
    const mutations: [string, (manifest: Record<string, unknown>) => void][] = [
        ['sourceRevision', manifest => { manifest.sourceRevision = 'ee435f5'; }],
        ['sourceRevision', manifest => { manifest.sourceRevision = 'E'.repeat(40); }],
        ['protocol', manifest => { manifest.protocol = 3; }],
        ['protocol', manifest => { manifest.protocol = '4'; }],
        ['justification', manifest => { manifest.justification = ' '; }],
        ['compatibility', manifest => { delete manifest.compatibility; }],
        ['manifest keys', manifest => { manifest.extra = true; }],
        ['files', manifest => { manifest.files = []; }],
        ['not strictly sorted', manifest => { (manifest.files as Entry[]).reverse(); }],
        ['not strictly sorted', manifest => { const files = manifest.files as Entry[]; files.splice(1, 0, {...files[0]!}); }],
        ['files[0]', manifest => { (manifest.files as Entry[])[0]!.sha256 = 'abc'; }],
    ];
    for (const [expected, change] of mutations) {
        editManifest(root, change);
        const problems = freezeProblems(root);
        assert.ok(problems.some(problem => problem.startsWith('manifest shape:') && problem.includes(expected)), `${expected}: ${problems.join('; ')}`);
        fs.writeFileSync(readme, original);
    }
    fs.writeFileSync(readme, original.replace(begin, ''));
    assert.match(freezeProblems(root).join(), /exactly one source-freeze manifest/);
    fs.writeFileSync(readme, original + '\n' + begin + '\n' + end + '\n');
    assert.match(freezeProblems(root).join(), /exactly one source-freeze manifest/);
    fs.writeFileSync(readme, original);
    assert.deepEqual(freezeProblems(root), []);
});
