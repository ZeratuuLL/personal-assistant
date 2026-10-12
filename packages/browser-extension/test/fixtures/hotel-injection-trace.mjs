#!/usr/bin/env node
// Differential injection trace tool (C1b-T; C1b-D map §6.3, Ruling 3 item 3).
//
//   record  --out <file> [--rev <git-rev> | --tree <dir>] [--files a.test.ts,b.test.ts] [--concurrency n] [--allow-failures]
//           Run the traced suites (default: the C1b primitive, lane and contract
//           suites of map §6.4, which stay byte-identical across C1b) with
//           HOTEL_INJECTION_TRACE in a temporary HOME, then merge the per-file
//           shards into one canonical trace. --rev records an exported tree of a
//           commit (git archive; the repository's worktrees are untouched), --tree
//           an existing checkout; default is this checkout. The tree's
//           node_modules must match its own package-lock.json exactly (refused
//           otherwise); node/esbuild/jsdom/tsx versions and the lockfile digest
//           are pinned in the header. --allow-failures only keeps the trace of a
//           failing run for diagnosis: compare always refuses such a trace.
//   merge   <shard-dir> --out <file> [--status <test exit status>]   (diagnosis)
//   compare <base> <head> [--manifest <expected-deltas.json>] [--json]
//           Refuses traces with different suites, toolchains, failing test runs,
//           trace errors, or a declared suite file without records. Otherwise
//           aligns each test's records, prints every structured difference and
//           exits 1 unless every difference is an exact declared delta and every
//           declared delta occurs. There is no exemption mode.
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
export const VERSION = 2;
export const TOOLCHAIN_PACKAGES = Object.freeze(['esbuild', 'jsdom', 'tsx', 'typescript']);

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

/** Differences between `tree/package-lock.json` and the installed node_modules
 * (version of every locked package present; non-optional ones required; no
 * unlocked top-level packages). Empty means an exact match. */
export function verifyModules(tree) {
    const lock = JSON.parse(fs.readFileSync(path.join(tree, 'package-lock.json'), 'utf8'));
    const problems = [], locked = new Set();
    for (const [key, entry] of Object.entries(lock.packages ?? {})) {
        if (!key.startsWith('node_modules/')) continue;
        locked.add(key);
        if (entry.link) { problems.push(`${key}: linked packages are not supported`); continue; }
        const manifest = path.join(tree, key, 'package.json');
        if (!fs.existsSync(manifest)) { if (!entry.optional) problems.push(`${key}: missing (lock ${entry.version})`); continue; }
        const installed = JSON.parse(fs.readFileSync(manifest, 'utf8')).version;
        if (installed !== entry.version) problems.push(`${key}: installed ${installed}, lock ${entry.version}`);
    }
    const modules = path.join(tree, 'node_modules');
    for (const name of fs.existsSync(modules) ? fs.readdirSync(modules) : []) {
        if (name.startsWith('.')) continue;
        const names = name.startsWith('@') ? fs.readdirSync(path.join(modules, name)).map(n => `${name}/${n}`) : [name];
        for (const n of names) if (!locked.has(`node_modules/${n}`)) problems.push(`node_modules/${n}: installed but not in package-lock.json`);
    }
    return problems;
}

/** Toolchain identity pinned in every trace header. */
export function toolchain(tree = repositoryRoot) {
    const version = name => JSON.parse(fs.readFileSync(path.join(tree, 'node_modules', name, 'package.json'), 'utf8')).version;
    return {node: process.version, ...Object.fromEntries(TOOLCHAIN_PACKAGES.map(name => [name, version(name)])),
        lockfileSha256: createHash('sha256').update(fs.readFileSync(path.join(tree, 'package-lock.json'))).digest('hex')};
}

/** Merge shards in file-name order into one canonical trace text. */
export function mergeShards(directory, files, testStatus = null, tools = toolchain()) {
    const shards = fs.existsSync(directory) ? fs.readdirSync(directory).filter(f => f.endsWith('.jsonl')).sort() : [];
    const header = JSON.stringify({format: FORMAT, version: VERSION, files: [...files].sort(), testStatus, toolchain: tools});
    const body = shards.map(f => fs.readFileSync(path.join(directory, f), 'utf8')).join('');
    return header + '\n' + body;
}

/** Export `rev` from the repository into a fresh directory with node_modules linked. */
export function exportRevision(rev, into = fs.mkdtempSync(path.join(os.tmpdir(), 'hotel-trace-tree-'))) {
    const archive = spawnSync('git', ['-C', repositoryRoot, 'archive', '--format=tar', rev], {maxBuffer: 1 << 30});
    if (archive.status !== 0) throw new Error(`git archive ${rev} failed: ${archive.stderr}`);
    const tar = spawnSync('tar', ['-x', '-C', into], {input: archive.stdout});
    if (tar.status !== 0) throw new Error(`tar failed: ${tar.stderr}`);
    linkModules(into);
    return into;
}
export function linkModules(tree) {
    const link = path.join(tree, 'node_modules');
    if (!fs.existsSync(link)) fs.symlinkSync(path.join(repositoryRoot, 'node_modules'), link, 'dir');
}

/** Run the suites in `tree` with tracing; returns {text, status, output}. */
export function recordTrace({tree = repositoryRoot, files = defaultSuite(tree), shards, concurrency} = {}) {
    const mismatch = verifyModules(tree);
    if (mismatch.length) throw new Error(`node_modules do not match ${path.join(tree, 'package-lock.json')} (run npm ci for that revision):\n${mismatch.join('\n')}`);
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
        return {text: mergeShards(directory, files, run.status, tools), status: run.status, output: run.stdout + run.stderr};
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

/** Alignment signature: record type, fixture, kind/name/method, and the
 * injected operation (document `operation`, network `action`, capture `source`). */
const signature = r => {
    const request = Array.isArray(r.args) && r.args[0] && typeof r.args[0] === 'object' ? r.args[0] : {};
    return JSON.stringify([r.type, r.fixture ?? null, r.kind ?? r.name ?? null, r.method ?? null, request.operation ?? request.action ?? request.source ?? null]);
};
const body = r => { const {file, test, seq, ...rest} = r; return rest; };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
/** Align two record lists (LCS over record signatures). */
function align(base, head) {
    const pairs = [];
    let start = 0;
    while (start < base.length && start < head.length && same(body(base[start]), body(head[start]))) pairs.push([base[start], head[start++]]);
    let endB = base.length, endH = head.length;
    const tail = [];
    while (endB > start && endH > start && same(body(base[endB - 1]), body(head[endH - 1]))) tail.unshift([base[--endB], head[--endH]]);
    const a = base.slice(start, endB).map(signature), b = head.slice(start, endH).map(signature);
    const n = a.length, m = b.length, table = new Int32Array((n + 1) * (m + 1));
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--)
        table[i * (m + 1) + j] = a[i] === b[j] ? table[(i + 1) * (m + 1) + j + 1] + 1 : Math.max(table[(i + 1) * (m + 1) + j], table[i * (m + 1) + j + 1]);
    let i = 0, j = 0;
    while (i < n || j < m) {
        if (i < n && j < m && a[i] === b[j]) pairs.push([base[start + i++], head[start + j++]]);
        else if (j < m && (i === n || table[i * (m + 1) + j + 1] >= table[(i + 1) * (m + 1) + j])) pairs.push([undefined, head[start + j++]]);
        else pairs.push([base[start + i++], undefined]);
    }
    return [...pairs, ...tail];
}

const ABSENT = '<absent>';
/** Leaf differences: a path is reported only where the values stop being
 * objects/arrays of the same shape (or one side is absent). */
function diffValues(before, after, at, out) {
    if (same(before, after)) return out;
    const object = v => v !== null && typeof v === 'object';
    if (object(before) && object(after) && Array.isArray(before) === Array.isArray(after)) {
        const keys = Array.isArray(before) ? [...Array(Math.max(before.length, after.length)).keys()].map(String) : [...new Set([...Object.keys(before), ...Object.keys(after)])];
        for (const k of keys) {
            const p = Array.isArray(before) ? `${at}[${k}]` : at ? `${at}.${k}` : k;
            diffValues(k in before ? before[k] : ABSENT, k in after ? after[k] : ABSENT, p, out);
        }
        return out;
    }
    out.push({path: at, before, after});
    return out;
}

/** All structured differences between two parsed traces. */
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
const REQUIRED = ['id', 'category', 'baseline', 'source', 'provider', 'operation', 'fixture', 'explanation', 'tests', 'deltas'];
const WILDCARD = /[*?]/;
/** Ruling 3 item 3: each entry identifies category, pinned baseline, source
 * computation, provider/operation, fixture, causal explanation, positive and
 * adjacent negative tests, and the exact deltas:
 *   modified: {file, test, change, seq, headSeq, changes: [{path, before, after}]}
 *             (each path one exact leaf path, with exact before and after)
 *   added:    {file, test, change, headSeq, record}   (the full head record body)
 *   removed:  {file, test, change, seq, record}       (the full base record body) */
export function validateManifest(manifest) {
    const problems = [];
    if (!manifest || !Array.isArray(manifest.entries)) return ['manifest must be {entries: [...]}'];
    const ids = new Set();
    for (const [index, entry] of manifest.entries.entries()) {
        const where = `entries[${index}]${entry?.id ? ` (${entry.id})` : ''}`;
        for (const field of REQUIRED) if (entry?.[field] === undefined || entry[field] === '') problems.push(`${where}: missing ${field}`);
        if (entry?.id !== undefined) { if (ids.has(entry.id)) problems.push(`${where}: duplicate id`); ids.add(entry.id); }
        if (entry?.category !== undefined && !CATEGORIES.includes(entry.category)) problems.push(`${where}: category must be one of ${CATEGORIES.join(', ')}`);
        if (entry?.tests && (!Array.isArray(entry.tests.positive) || !entry.tests.positive.length || !Array.isArray(entry.tests.negative) || !entry.tests.negative.length)) problems.push(`${where}: tests needs non-empty positive and negative lists`);
        if (!Array.isArray(entry?.deltas) || !entry.deltas.length) { problems.push(`${where}: deltas must be a non-empty list`); continue; }
        for (const [d, delta] of entry.deltas.entries()) {
            const at = `${where}.deltas[${d}]`;
            const allowed = {modified: ['file', 'test', 'change', 'seq', 'headSeq', 'changes'], added: ['file', 'test', 'change', 'headSeq', 'record'], removed: ['file', 'test', 'change', 'seq', 'record']}[delta?.change];
            if (!allowed) { problems.push(`${at}: change must be modified, added or removed`); continue; }
            for (const key of Object.keys(delta)) if (!allowed.includes(key)) problems.push(`${at}: unexpected field ${key}`);
            for (const key of allowed) if (delta[key] === undefined) problems.push(`${at}: missing ${key}`);
            if (typeof delta.file !== 'string' || typeof delta.test !== 'string' || WILDCARD.test(delta.file) || WILDCARD.test(delta.test)) problems.push(`${at}: exact file and test strings are required`);
            for (const key of ['seq', 'headSeq']) if (allowed.includes(key) && !Number.isInteger(delta[key])) problems.push(`${at}: ${key} must be an integer`);
            if ((delta.change === 'added' || delta.change === 'removed') && (!delta.record || typeof delta.record !== 'object' || Array.isArray(delta.record) || typeof delta.record.type !== 'string')) problems.push(`${at}: record must be the full record body`);
            if (delta.change === 'modified') {
                if (!Array.isArray(delta.changes) || !delta.changes.length) { problems.push(`${at}: changes must be a non-empty list`); continue; }
                const paths = new Set();
                for (const [c, change] of delta.changes.entries()) {
                    if (!change || typeof change.path !== 'string' || !change.path || WILDCARD.test(change.path)) problems.push(`${at}.changes[${c}]: exact path required`);
                    else if (paths.has(change.path)) problems.push(`${at}.changes[${c}]: duplicate path`); else paths.add(change.path);
                    if (!change || !('before' in change) || !('after' in change)) problems.push(`${at}.changes[${c}]: exact before and after values required`);
                    for (const key of Object.keys(change ?? {})) if (!['path', 'before', 'after'].includes(key)) problems.push(`${at}.changes[${c}]: unexpected field ${key}`);
                }
            }
        }
    }
    return problems;
}

/** Every refusal that makes a pair of traces unusable as acceptance evidence. */
export function evidenceProblems(base, head) {
    const problems = [];
    if (!same(base.header.files, head.header.files)) problems.push('base and head declare different suite files');
    if (!same(base.header.toolchain, head.header.toolchain)) problems.push(`toolchains differ: base ${JSON.stringify(base.header.toolchain)}, head ${JSON.stringify(head.header.toolchain)}`);
    for (const [side, trace] of [['base', base], ['head', head]]) {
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
    const fits = (slot, d) => {
        const {delta} = slot;
        if (slot.used || delta.file !== d.file || delta.test !== d.test || delta.change !== d.change) return false;
        if (d.change === 'added') return delta.headSeq === d.headSeq && same(delta.record, d.record);
        if (d.change === 'removed') return delta.seq === d.seq && same(delta.record, d.record);
        return delta.seq === d.seq && delta.headSeq === d.headSeq && slot.change.path === d.path && same(slot.change.before, d.before) && same(slot.change.after, d.after);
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
        const out = argument(args, '--out'), rev = argument(args, '--rev'), treeArg = argument(args, '--tree'), files = argument(args, '--files'), allow = flag(args, '--allow-failures'), concurrency = argument(args, '--concurrency');
        if (!out || (rev && treeArg) || args.length) return usage();
        const tree = rev ? exportRevision(rev) : treeArg ? path.resolve(treeArg) : repositoryRoot;
        try {
            const result = recordTrace({tree, ...(concurrency ? {concurrency: Number(concurrency)} : {}), ...(files ? {files: files.split(',').map(f => f.includes('/') ? f : `${testDirectory}/${f}`)} : {})});
            fs.writeFileSync(out, result.text);
            fs.writeFileSync(out + '.log', result.output);
            const records = result.text.split('\n').filter(Boolean).length - 1;
            console.log(`trace: ${out} (${records} records${rev ? `, rev ${rev}` : ''}); test exit ${result.status}; sha256 ${createHash('sha256').update(result.text).digest('hex')}`);
            if (result.status !== 0) { console.error(result.output.split('\n').filter(l => /^(ℹ (tests|pass|fail)|✖ |not ok)/.test(l)).join('\n') + `\nfull test output: ${out}.log\ncompare refuses this trace`); if (!allow) return 1; }
            return 0;
        } finally { if (rev) fs.rmSync(tree, {recursive: true, force: true}); }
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
    console.error('usage: hotel-injection-trace.mjs record --out <file> [--rev <rev> | --tree <dir>] [--files a,b] [--concurrency n] [--allow-failures]\n       hotel-injection-trace.mjs merge <shard-dir> --out <file> [--status n]\n       hotel-injection-trace.mjs compare <base> <head> [--manifest <file>] [--json]');
    return 2;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));
