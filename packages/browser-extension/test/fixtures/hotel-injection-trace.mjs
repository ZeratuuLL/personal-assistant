#!/usr/bin/env node
// Differential injection trace tool (C1b-T; C1b-D map §6.3, Ruling 3 item 3).
//
//   record  --out <file> [--rev <git-rev>] [--files a.test.ts,b.test.ts] [--concurrency n] [--allow-failures]
//           Export the tree (--rev: `git archive` of that commit; default: this
//           checkout's tracked and unignored files) into a fresh directory, run a
//           clean `npm ci` there from the tree's own package-lock.json (npm
//           verifies every package against its lockfile integrity hash; any
//           failure refuses), then run the traced suites (default: the C1b
//           primitive, lane and contract suites of map §6.4) with
//           HOTEL_INJECTION_TRACE in a temporary HOME and merge the per-file shards
//           into one canonical trace. The header pins the install method, the
//           lockfile digest and the node/esbuild/jsdom/tsx/typescript versions.
//           --allow-failures only keeps the trace of a failing run for diagnosis:
//           compare always refuses such a trace.
//   merge   <shard-dir> --out <file> [--status <test exit status>]   (diagnosis only; compare refuses it)
//   compare <base> <head> [--manifest <expected-deltas.json>] [--json]
//           Refuses traces that are empty, declare different or no suites, have a
//           declared suite without records, differ in toolchain, were not installed
//           with a clean npm ci, come from failing runs, or contain trace errors.
//           Otherwise aligns each test's records, prints every structured
//           difference and exits 1 unless every difference is an exact declared
//           delta and every declared delta occurs. There is no exemption mode.
//
// Deadline-bounded tests are load-sensitive: record on a quiet machine with a
// low --concurrency. The manifest is Ruling 3's finite D1 delta manifest (see
// validateManifest): exact leaf paths with exact values, full records for
// added/removed records, no wildcards or subtree coverage.
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

export const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const testDirectory = 'packages/browser-extension/test';
const traceModule = './packages/browser-extension/test/fixtures/hotel-injection-trace.ts';
export const FORMAT = 'hotel-injection-trace';
export const VERSION = 3;
export const TOOLCHAIN_PACKAGES = Object.freeze(['esbuild', 'jsdom', 'tsx', 'typescript']);
export const INSTALL_METHOD = 'npm ci --offline --no-audit --no-fund';
const INSTALLED = '.hotel-trace-install.json';

/** Map §6.4 suites: primitive, lane-owned and contract/transport/scheduler/lifecycle. */
export function defaultSuite(tree = repositoryRoot) {
    const lane = fs.readdirSync(path.join(tree, testDirectory)).filter(f => /^connector-(hilton|ihg|marriott)-.*\.test\.ts$/.test(f)).sort();
    const core = ['hotel-connector-primitives', 'hotel-connector-primitives-session', 'hotel-connector-projection-bounds', 'hotel-connector-url', 'hotel-connector-ruled-compatibility',
        'hotel-connector-network-evidence', 'hotel-connector-network-checker', 'hotel-connector-provider-compatibility', 'hotel-connector-raw-harness-fixtures',
        'hotel-connector-observer-compatibility', 'hotel-connector-status-evidence', 'hotel-connector-replay-observer', 'hotel-connector-fixture-requests',
        'hotel-connector-sealed-fixture-parity', 'connector-stale-registrations',
        'hotel-connector-contract', 'hotel-connector-transport', 'hotel-connector-scheduler', 'hotel-connector-tab-lifecycle', 'hotel-owned-tabs'].map(f => f + '.test.ts');
    return [...lane, ...core].map(f => `${testDirectory}/${f}`);
}

const sha256 = data => createHash('sha256').update(data).digest('hex');
const temporaryTree = () => fs.mkdtempSync(path.join(os.tmpdir(), 'hotel-trace-tree-'));

/** `git archive` of `rev` into a fresh directory (no node_modules). */
export function exportRevision(rev, into = temporaryTree()) {
    const archive = spawnSync('git', ['-C', repositoryRoot, 'archive', '--format=tar', rev], {maxBuffer: 1 << 30});
    if (archive.status !== 0) throw new Error(`git archive ${rev} failed: ${archive.stderr}`);
    const tar = spawnSync('tar', ['-x', '-C', into], {input: archive.stdout});
    if (tar.status !== 0) throw new Error(`tar failed: ${tar.stderr}`);
    return into;
}
/** This checkout's tracked and unignored files into a fresh directory (no node_modules). */
export function exportWorkingTree(into = temporaryTree()) {
    const listed = spawnSync('git', ['-C', repositoryRoot, 'ls-files', '-z', '--cached', '--others', '--exclude-standard'], {encoding: 'utf8', maxBuffer: 1 << 30});
    if (listed.status !== 0) throw new Error('git ls-files failed: ' + listed.stderr);
    for (const file of listed.stdout.split('\0').filter(Boolean)) {
        const from = path.join(repositoryRoot, file);
        if (!fs.existsSync(from) || !fs.statSync(from).isFile()) continue;
        fs.mkdirSync(path.dirname(path.join(into, file)), {recursive: true});
        fs.copyFileSync(from, path.join(into, file));
    }
    return into;
}

/** The npm content cache the private install cache is seeded from (read only). */
export function defaultSourceCache() {
    return path.join(process.env.npm_config_cache || path.join(os.userInfo().homedir, '.npm'), '_cacache');
}
/** Copy exactly the lockfile's integrity-addressed tarballs from `source` (a
 * cacache directory, only read) into a fresh private npm cache. */
function seedCache(lock, source, into) {
    for (const entry of Object.values(lock.packages ?? {})) {
        for (const integrity of String(entry.integrity ?? '').split(/\s+/).filter(Boolean)) {
            const at = integrity.indexOf('-');
            const algorithm = integrity.slice(0, at), hex = Buffer.from(integrity.slice(at + 1), 'base64').toString('hex');
            const relative = path.join('content-v2', algorithm, hex.slice(0, 2), hex.slice(2, 4), hex.slice(4));
            if (!fs.existsSync(path.join(source, relative))) continue; // npm ci then fails offline for a required package
            fs.mkdirSync(path.dirname(path.join(into, '_cacache', relative)), {recursive: true});
            fs.copyFileSync(path.join(source, relative), path.join(into, '_cacache', relative));
        }
    }
}
/** Clean `npm ci --offline` in a disposable exported tree, from a private cache
 * seeded with the lockfile's integrity-addressed tarballs. npm removes any
 * existing node_modules and verifies every tarball against its lockfile
 * integrity hash; any failure (missing or mismatched content) throws. Never
 * runs in this checkout; never writes the source cache or the real HOME. */
export function installModules(tree, {sourceCache = defaultSourceCache()} = {}) {
    if (path.resolve(tree) === repositoryRoot) throw new Error('installModules refuses to reinstall the reviewing checkout; export a tree first');
    const lockfile = path.join(tree, 'package-lock.json');
    if (!fs.existsSync(lockfile)) throw new Error(`no package-lock.json in ${tree}`);
    const cache = fs.mkdtempSync(path.join(os.tmpdir(), 'hotel-trace-npm-cache-'));
    let run;
    try {
        seedCache(JSON.parse(fs.readFileSync(lockfile, 'utf8')), sourceCache, cache);
        const env = {...process.env, HOME: cache, npm_config_cache: cache, npm_config_logs_dir: path.join(cache, '_logs'), npm_config_update_notifier: 'false'};
        run = spawnSync('npm', ['ci', '--offline', '--no-audit', '--no-fund', '--cache', cache], {cwd: tree, env, encoding: 'utf8', maxBuffer: 1 << 28});
    } finally { fs.rmSync(cache, {recursive: true, force: true}); }
    if (run.status !== 0) throw new Error(`npm ci failed in ${tree} (status ${run.status}):\n${run.stdout}${run.stderr}`);
    const lockfileSha256 = sha256(fs.readFileSync(lockfile));
    fs.writeFileSync(path.join(tree, 'node_modules', INSTALLED), JSON.stringify({method: INSTALL_METHOD, lockfileSha256}));
    return {method: INSTALL_METHOD, lockfileSha256};
}

/** Toolchain identity pinned in every trace header. */
export function toolchain(tree = repositoryRoot) {
    const version = name => JSON.parse(fs.readFileSync(path.join(tree, 'node_modules', name, 'package.json'), 'utf8')).version;
    return {node: process.version, ...Object.fromEntries(TOOLCHAIN_PACKAGES.map(name => [name, version(name)])),
        lockfileSha256: sha256(fs.readFileSync(path.join(tree, 'package-lock.json')))};
}
/** The install record written by installModules, if it still matches the lockfile. */
function installation(tree) {
    const file = path.join(tree, 'node_modules', INSTALLED);
    if (!fs.existsSync(file)) return null;
    const value = JSON.parse(fs.readFileSync(file, 'utf8'));
    return value.lockfileSha256 === sha256(fs.readFileSync(path.join(tree, 'package-lock.json'))) ? value : null;
}

/** Merge shards in file-name order into one canonical trace text. */
export function mergeShards(directory, files, testStatus = null, tools = toolchain(), install = null) {
    const shards = fs.existsSync(directory) ? fs.readdirSync(directory).filter(f => f.endsWith('.jsonl')).sort() : [];
    const header = JSON.stringify({format: FORMAT, version: VERSION, files: [...files].sort(), testStatus, toolchain: tools, install});
    const body = shards.map(f => fs.readFileSync(path.join(directory, f), 'utf8')).join('');
    return header + '\n' + body;
}

/** Run the suites in a tree prepared by installModules; returns {text, status, output}. */
export function recordTrace({tree, files = defaultSuite(tree), shards, concurrency} = {}) {
    const install = tree && installation(tree);
    if (!install) throw new Error('recordTrace needs an exported tree installed by installModules (clean npm ci)');
    const tools = toolchain(tree);
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'hotel-trace-home-'));
    const directory = shards ?? fs.mkdtempSync(path.join(os.tmpdir(), 'hotel-trace-shards-'));
    try {
        const env = {...process.env, HOME: home, HOTEL_INJECTION_TRACE: directory};
        delete env.FLIGHT_BROWSER_TEST; delete env.FLIGHT_TEST_CHROME; delete env.NODE_TEST_CONTEXT;
        const generate = spawnSync(process.execPath, ['packages/browser-extension/generate-hotel-primitives.mjs'], {cwd: tree, env, encoding: 'utf8'});
        if (generate.status !== 0) throw new Error('generate-hotel-primitives failed: ' + generate.stderr + generate.stdout);
        // The trace module is also preloaded, so every suite file (with or without
        // the primitive fixture) records its tests.
        const run = spawnSync(process.execPath, ['--import', 'tsx', '--import', traceModule, '--test', ...(concurrency ? [`--test-concurrency=${concurrency}`] : []), ...files], {cwd: tree, env, encoding: 'utf8', maxBuffer: 1 << 30});
        return {text: mergeShards(directory, files, run.status, tools, install), status: run.status, output: run.stdout + run.stderr};
    } finally {
        fs.rmSync(home, {recursive: true, force: true});
        if (!shards) fs.rmSync(directory, {recursive: true, force: true});
    }
}

export function parseTrace(text) {
    const lines = text.split('\n').filter(Boolean);
    const header = JSON.parse(lines.shift() ?? 'null');
    if (!header || header.format !== FORMAT || header.version !== VERSION) throw new Error('not a hotel injection trace (version ' + VERSION + ')');
    const tests = new Map();
    for (const line of lines) {
        const record = JSON.parse(line);
        const key = record.file + '\u0000' + record.test;
        if (!tests.has(key)) tests.set(key, []);
        tests.get(key).push(record);
    }
    for (const list of tests.values()) list.sort((a, b) => a.seq - b.seq);
    return {header, tests};
}

/** Alignment signature: record type, fixture, kind/name/method, the injected
 * operation (document `operation`, network `action`, capture `source`) and a
 * digest of the exact normalized arguments (args / params). Records pair only
 * on equal signatures; among those, identical bodies are preferred. */
const signature = r => {
    const request = Array.isArray(r.args) && r.args[0] && typeof r.args[0] === 'object' ? r.args[0] : {};
    return JSON.stringify([r.type, r.fixture ?? null, r.kind ?? r.name ?? null, r.method ?? null, request.operation ?? request.action ?? request.source ?? null,
        sha256(JSON.stringify([r.args ?? null, r.params ?? null]))]);
};
const body = r => { const {file, test, seq, ...rest} = r; return rest; };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
/** Align two record lists: a weighted LCS with a lexicographic objective.
 * An identical record scores n+m+1 and an equal-signature (modified) record 1,
 * so one exact match outweighs any number of modifications; unequal
 * signatures never pair. With no identical bodies, pairing is positional. */
function align(base, head) {
    const pairs = [];
    let start = 0;
    while (start < base.length && start < head.length && same(body(base[start]), body(head[start]))) pairs.push([base[start], head[start++]]);
    let endB = base.length, endH = head.length;
    const tail = [];
    while (endB > start && endH > start && same(body(base[endB - 1]), body(head[endH - 1]))) tail.unshift([base[--endB], head[--endH]]);
    const B = base.slice(start, endB), H = head.slice(start, endH);
    const sa = B.map(signature), sb = H.map(signature), ba = B.map(r => JSON.stringify(body(r))), bb = H.map(r => JSON.stringify(body(r)));
    const n = B.length, m = H.length, w = m + 1, table = new Float64Array((n + 1) * w), exact = n + m + 1;
    const score = (i, j) => sa[i] !== sb[j] ? 0 : ba[i] === bb[j] ? exact : 1;
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) {
        const s = score(i, j);
        table[i * w + j] = Math.max(table[(i + 1) * w + j], table[i * w + j + 1], s ? table[(i + 1) * w + j + 1] + s : 0);
    }
    let i = 0, j = 0;
    while (i < n || j < m) {
        const s = i < n && j < m ? score(i, j) : 0;
        if (s && table[i * w + j] === table[(i + 1) * w + j + 1] + s) pairs.push([B[i++], H[j++]]);
        else if (j < m && (i === n || table[i * w + j] === table[i * w + j + 1])) pairs.push([undefined, H[j++]]);
        else pairs.push([B[i++], undefined]);
    }
    return [...pairs, ...tail];
}

/** Internal marker for a key present on one side only. It is a Symbol, so it
 * can never come from (JSON) trace data; output reports it as `absent`. */
const ABSENT = Symbol('absent');
function diffValues(before, after, at, out) {
    if (before !== ABSENT && after !== ABSENT && same(before, after)) return out;
    const object = v => v !== null && typeof v === 'object';
    if (object(before) && object(after) && Array.isArray(before) === Array.isArray(after)) {
        const keys = Array.isArray(before) ? [...Array(Math.max(before.length, after.length)).keys()].map(String) : [...new Set([...Object.keys(before), ...Object.keys(after)])];
        for (const k of keys) {
            const p = Array.isArray(before) ? `${at}[${k}]` : at ? `${at}.${k}` : k;
            diffValues(Object.hasOwn(before, k) ? before[k] : ABSENT, Object.hasOwn(after, k) ? after[k] : ABSENT, p, out);
        }
        return out;
    }
    out.push({path: at, ...(before === ABSENT ? {absent: 'before'} : {before}), ...(after === ABSENT ? {absent: 'after'} : {after})});
    return out;
}

/** All structured differences between two parsed traces. A leaf difference
 * carries `before` and `after`, except that the side on which the key does not
 * exist is named by `absent: 'before' | 'after'` instead. */
export function differences(base, head) {
    const out = [];
    const keys = [...new Set([...base.tests.keys(), ...head.tests.keys()])].sort();
    for (const key of keys) {
        const [file, test] = key.split('\u0000');
        for (const [b, h] of align(base.tests.get(key) ?? [], head.tests.get(key) ?? [])) {
            if (!b) out.push({change: 'added', file, test, headSeq: h.seq, type: h.type, record: body(h)});
            else if (!h) out.push({change: 'removed', file, test, seq: b.seq, type: b.type, record: body(b)});
            else for (const d of diffValues(body(b), body(h), '', [])) out.push({change: 'modified', file, test, seq: b.seq, headSeq: h.seq, type: b.type, ...d});
        }
    }
    return out;
}

const CATEGORIES = ['D1-a', 'D1-b', 'D1-c'];
const IDENTIFICATION = ['id', 'baseline', 'source', 'provider', 'operation', 'fixture', 'explanation'];
const ENTRY_FIELDS = [...IDENTIFICATION, 'category', 'tests', 'deltas'];
const WILDCARD = /[*?]/;
const text = v => typeof v === 'string' && v.trim() !== '';
const textList = v => Array.isArray(v) && v.length > 0 && v.every(text);
/** Ruling 3 item 3: each entry identifies category, pinned baseline, source
 * computation, provider/operation, fixture, causal explanation, positive and
 * adjacent negative tests (all non-empty strings / non-empty string lists),
 * and the exact deltas:
 *   modified: {file, test, change, seq, headSeq, changes: [leaf]}
 *             leaf = {path, before, after}, or {path, absent: 'before', after},
 *             or {path, before, absent: 'after'}; each path one exact leaf path
 *   added:    {file, test, change, headSeq, record}   (the full head record body)
 *   removed:  {file, test, change, seq, record}       (the full base record body) */
export function validateManifest(manifest) {
    const problems = [];
    if (!manifest || typeof manifest !== 'object' || !Array.isArray(manifest.entries)) return ['manifest must be {entries: [...]}'];
    const ids = new Set();
    for (const [index, entry] of manifest.entries.entries()) {
        const where = `entries[${index}]${text(entry?.id) ? ` (${entry.id})` : ''}`;
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) { problems.push(`${where}: entry must be an object`); continue; }
        for (const key of Object.keys(entry)) if (!ENTRY_FIELDS.includes(key)) problems.push(`${where}: unexpected field ${key}`);
        for (const field of IDENTIFICATION) if (!text(entry[field])) problems.push(`${where}: ${field} must be a non-empty string`);
        if (text(entry.id)) { if (ids.has(entry.id)) problems.push(`${where}: duplicate id`); ids.add(entry.id); }
        if (!CATEGORIES.includes(entry.category)) problems.push(`${where}: category must be one of ${CATEGORIES.join(', ')}`);
        const tests = entry.tests;
        if (!tests || typeof tests !== 'object' || Array.isArray(tests) || Object.keys(tests).some(k => !['positive', 'negative'].includes(k))) problems.push(`${where}: tests must be {positive, negative}`);
        if (!textList(tests?.positive)) problems.push(`${where}: tests.positive must be a non-empty list of non-empty strings`);
        if (!textList(tests?.negative)) problems.push(`${where}: tests.negative must be a non-empty list of non-empty strings`);
        if (!Array.isArray(entry.deltas) || !entry.deltas.length) { problems.push(`${where}: deltas must be a non-empty list`); continue; }
        for (const [d, delta] of entry.deltas.entries()) {
            const at = `${where}.deltas[${d}]`;
            const allowed = {modified: ['file', 'test', 'change', 'seq', 'headSeq', 'changes'], added: ['file', 'test', 'change', 'headSeq', 'record'], removed: ['file', 'test', 'change', 'seq', 'record']}[delta?.change];
            if (!allowed) { problems.push(`${at}: change must be modified, added or removed`); continue; }
            for (const key of Object.keys(delta)) if (!allowed.includes(key)) problems.push(`${at}: unexpected field ${key}`);
            for (const key of allowed) if (delta[key] === undefined) problems.push(`${at}: missing ${key}`);
            if (!text(delta.file) || !text(delta.test) || WILDCARD.test(delta.file) || WILDCARD.test(delta.test)) problems.push(`${at}: exact file and test strings are required`);
            for (const key of ['seq', 'headSeq']) if (allowed.includes(key) && !Number.isInteger(delta[key])) problems.push(`${at}: ${key} must be an integer`);
            if ((delta.change === 'added' || delta.change === 'removed') && (!delta.record || typeof delta.record !== 'object' || Array.isArray(delta.record) || typeof delta.record.type !== 'string')) problems.push(`${at}: record must be the full record body`);
            if (delta.change === 'modified') {
                if (!Array.isArray(delta.changes) || !delta.changes.length) { problems.push(`${at}: changes must be a non-empty list`); continue; }
                const paths = new Set();
                for (const [c, change] of delta.changes.entries()) {
                    const cat = `${at}.changes[${c}]`;
                    if (!change || typeof change !== 'object' || !text(change.path) || WILDCARD.test(change.path)) { problems.push(`${cat}: exact path required`); continue; }
                    if (paths.has(change.path)) problems.push(`${cat}: duplicate path`); else paths.add(change.path);
                    for (const key of Object.keys(change)) if (!['path', 'before', 'after', 'absent'].includes(key)) problems.push(`${cat}: unexpected field ${key}`);
                    const absent = change.absent;
                    if (absent !== undefined && absent !== 'before' && absent !== 'after') problems.push(`${cat}: absent must be 'before' or 'after'`);
                    const needs = absent === 'before' ? ['after'] : absent === 'after' ? ['before'] : ['before', 'after'];
                    for (const key of ['before', 'after']) {
                        if (needs.includes(key) && !(key in change)) problems.push(`${cat}: exact before and after values required (missing ${key})`);
                        if (!needs.includes(key) && key in change) problems.push(`${cat}: ${key} conflicts with absent: '${absent}'`);
                    }
                }
            }
        }
    }
    return problems;
}

/** Every refusal that makes a pair of traces unusable as acceptance evidence. */
const HEX64 = /^[0-9a-f]{64}$/;
/** Strict header shape: anything missing or malformed is refused, never compared. */
export function headerProblems(header, side) {
    const problems = [], nonEmpty = v => typeof v === 'string' && v.trim() !== '';
    if (!Array.isArray(header.files) || !header.files.every(nonEmpty)) problems.push(`${side} header files must be a list of non-empty strings`);
    if (!Number.isInteger(header.testStatus)) problems.push(`${side} header testStatus must be an integer`);
    const tools = header.toolchain;
    if (!tools || typeof tools !== 'object' || Array.isArray(tools)) problems.push(`${side} header toolchain is missing`);
    else {
        const keys = ['node', ...TOOLCHAIN_PACKAGES, 'lockfileSha256'];
        if (JSON.stringify(Object.keys(tools)) !== JSON.stringify(keys)) problems.push(`${side} header toolchain must have exactly ${keys.join(', ')}`);
        for (const key of ['node', ...TOOLCHAIN_PACKAGES]) if (!nonEmpty(tools[key])) problems.push(`${side} header toolchain.${key} must be a non-empty string`);
        if (typeof tools.lockfileSha256 !== 'string' || !HEX64.test(tools.lockfileSha256)) problems.push(`${side} header toolchain.lockfileSha256 must be 64 lowercase hex digits`);
    }
    const install = header.install;
    if (!install || typeof install !== 'object' || Array.isArray(install) || JSON.stringify(Object.keys(install)) !== JSON.stringify(['method', 'lockfileSha256'])) problems.push(`${side} header install must be {method, lockfileSha256}`);
    else {
        if (install.method !== INSTALL_METHOD) problems.push(`${side} trace was not recorded from a clean ${INSTALL_METHOD} (install.method ${JSON.stringify(install.method)})`);
        if (typeof install.lockfileSha256 !== 'string' || !HEX64.test(install.lockfileSha256)) problems.push(`${side} header install.lockfileSha256 must be 64 lowercase hex digits`);
        else if (install.lockfileSha256 !== tools?.lockfileSha256) problems.push(`${side} trace was not recorded from a clean ${INSTALL_METHOD} of its lockfile (digests differ)`);
    }
    return problems;
}

export function evidenceProblems(base, head) {
    const problems = [...headerProblems(base.header, 'base'), ...headerProblems(head.header, 'head')];
    if (problems.length) return problems;
    if (!same(base.header.files, head.header.files)) problems.push('base and head declare different suite files');
    if (!same(base.header.toolchain, head.header.toolchain)) problems.push(`toolchains differ: base ${JSON.stringify(base.header.toolchain)}, head ${JSON.stringify(head.header.toolchain)}`);
    for (const [side, trace] of [['base', base], ['head', head]]) {
        if (!Array.isArray(trace.header.files) || !trace.header.files.length) problems.push(`${side} trace declares no suite files`);
        if (![...trace.tests.values()].some(list => list.length)) problems.push(`${side} trace has no records`);
        if (trace.header.testStatus !== 0) problems.push(`${side} trace was recorded from a run with test exit status ${trace.header.testStatus}; record it again`);
        const seen = new Set([...trace.tests.values()].flatMap(list => list.map(r => r.file)));
        for (const file of trace.header.files ?? []) if (!seen.has(file)) problems.push(`${side} trace has no records for declared suite ${file}`);
        for (const list of trace.tests.values()) for (const r of list) if (r.type === 'trace-error') problems.push(`${side} trace error in ${r.file} / ${r.test}: ${r.reason}`);
    }
    return problems;
}

/** Compare two trace texts against an optional manifest. */
export function compareTraces(baseText, headText, manifest) {
    const base = parseTrace(baseText), head = parseTrace(headText);
    const problems = [...(manifest ? validateManifest(manifest) : []), ...evidenceProblems(base, head)];
    if (problems.length) return {ok: false, problems, differences: [], unlisted: [], absent: []};
    // One slot per declared leaf change / added / removed record; each must be used exactly once.
    const slots = (manifest?.entries ?? []).flatMap(entry => entry.deltas.flatMap(delta => delta.change === 'modified'
        ? delta.changes.map(change => ({entry: entry.id, delta, change, used: false}))
        : [{entry: entry.id, delta, used: false}]));
    const side = (d, change, key) => (d.absent === key) === (change.absent === key) && (d.absent === key || same(change[key], d[key]));
    const fits = (slot, d) => {
        const {delta} = slot;
        if (slot.used || delta.file !== d.file || delta.test !== d.test || delta.change !== d.change) return false;
        if (d.change === 'added') return delta.headSeq === d.headSeq && same(delta.record, d.record);
        if (d.change === 'removed') return delta.seq === d.seq && same(delta.record, d.record);
        return delta.seq === d.seq && delta.headSeq === d.headSeq && slot.change.path === d.path && side(d, slot.change, 'before') && side(d, slot.change, 'after');
    };
    const unlisted = [];
    const classified = differences(base, head).map(d => {
        const slot = slots.find(s => fits(s, d));
        if (!slot) { unlisted.push(d); return {...d, status: 'unlisted'}; }
        slot.used = true;
        return {...d, status: 'allowed', entry: slot.entry};
    });
    const absent = slots.filter(s => !s.used).map(s => ({entry: s.entry, delta: s.delta, ...(s.change ? {change: s.change} : {})}));
    return {ok: !unlisted.length && !absent.length, problems: [], differences: classified, unlisted, absent};
}

function argument(args, name) { const i = args.indexOf(name); return i < 0 ? undefined : args.splice(i, 2)[1]; }
function flag(args, name) { const i = args.indexOf(name); if (i < 0) return false; args.splice(i, 1); return true; }
function main(argv) {
    const [command, ...args] = argv;
    if (command === 'record') {
        const out = argument(args, '--out'), rev = argument(args, '--rev'), files = argument(args, '--files'), allow = flag(args, '--allow-failures'), concurrency = argument(args, '--concurrency');
        if (!out || args.length) return usage();
        const tree = rev ? exportRevision(rev) : exportWorkingTree();
        try {
            installModules(tree);
            const result = recordTrace({tree, ...(concurrency ? {concurrency: Number(concurrency)} : {}), ...(files ? {files: files.split(',').map(f => f.includes('/') ? f : `${testDirectory}/${f}`)} : {})});
            fs.writeFileSync(out, result.text);
            fs.writeFileSync(out + '.log', result.output);
            const records = result.text.split('\n').filter(Boolean).length - 1;
            console.log(`trace: ${out} (${records} records${rev ? `, rev ${rev}` : ', working tree'}); test exit ${result.status}; sha256 ${sha256(result.text)}`);
            if (result.status !== 0) { console.error(result.output.split('\n').filter(l => /^(ℹ (tests|pass|fail)|✖ |not ok)/.test(l)).join('\n') + `\nfull test output: ${out}.log\ncompare refuses this trace`); if (!allow) return 1; }
            return 0;
        } finally { fs.rmSync(tree, {recursive: true, force: true}); }
    }
    if (command === 'merge') {
        const out = argument(args, '--out'), status = argument(args, '--status');
        if (!out || args.length !== 1) return usage();
        const files = [...new Set(fs.readdirSync(args[0]).filter(f => f.endsWith('.jsonl')).map(f => f.slice(0, -6).replaceAll('__', '/')))];
        fs.writeFileSync(out, mergeShards(args[0], files, status === undefined ? null : Number(status)));
        return 0;
    }
    if (command === 'compare') {
        const manifestFile = argument(args, '--manifest'), json = flag(args, '--json');
        if (args.length !== 2) return usage();
        const manifest = manifestFile ? JSON.parse(fs.readFileSync(manifestFile, 'utf8')) : undefined;
        const result = compareTraces(fs.readFileSync(args[0], 'utf8'), fs.readFileSync(args[1], 'utf8'), manifest);
        if (json) console.log(JSON.stringify(result, null, 2));
        else {
            for (const p of result.problems) console.log(JSON.stringify({status: 'refused', problem: p}));
            for (const d of result.differences) console.log(JSON.stringify(d));
            for (const a of result.absent) console.log(JSON.stringify({status: 'expected-delta-absent', ...a}));
            console.log(`${result.ok ? 'OK' : 'FAIL'}: ${result.differences.length} differences, ${result.unlisted.length} unlisted, ${result.absent.length} declared deltas absent${result.problems.length ? `, ${result.problems.length} refusals` : ''}`);
        }
        return result.ok ? 0 : 1;
    }
    return usage();
}
function usage() {
    console.error('usage: hotel-injection-trace.mjs record --out <file> [--rev <rev>] [--files a,b] [--concurrency n] [--allow-failures]\n       hotel-injection-trace.mjs merge <shard-dir> --out <file> [--status n]\n       hotel-injection-trace.mjs compare <base> <head> [--manifest <file>] [--json]');
    return 2;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));
