#!/usr/bin/env node
// Differential injection trace tool (C1b-T; C1b-D map §6.3, Ruling 3 item 3).
//
//   record  --out <file> [--rev <git-rev> | --tree <dir>] [--files a.test.ts,b.test.ts] [--concurrency n] [--allow-failures]
//           Run the traced suites (default: the C1b primitive, lane and contract
//           suites of map §6.4, which stay byte-identical across C1b) with
//           HOTEL_INJECTION_TRACE in a temporary HOME, then merge the per-file
//           shards into one canonical trace. --rev records an exported tree of a
//           commit (git archive; the repository's worktrees are untouched), --tree
//           an existing checkout; default is this checkout.
//   merge   <shard-dir> --out <file> [--status <test exit status>]
//   compare <base> <head> [--manifest <expected-deltas.json>] [--json] [--strict-timing] [--allow-failures]
//           Align each test's records, print every structured difference, and
//           exit 1 unless every difference matches a declared manifest delta
//           and every declared delta occurs. Differences inside the exactly named
//           TIMING_DEPENDENT tests are reported as `timing`; --strict-timing fails them too.
//           A trace whose header records a failing test run is refused unless
//           --allow-failures. Deadline-bounded tests are load-sensitive: record
//           on a quiet machine or with a low --concurrency.
//
// The manifest is Ruling 3's finite D1 delta manifest (see validateManifest).
// It has no wildcards: every delta names its file, test and record.
import {spawnSync} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

export const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const testDirectory = 'packages/browser-extension/test';
export const FORMAT = 'hotel-injection-trace';
export const VERSION = 1;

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

/** Merge shards in file-name order into one canonical trace text. */
export function mergeShards(directory, files, testStatus = null) {
    const shards = fs.existsSync(directory) ? fs.readdirSync(directory).filter(f => f.endsWith('.jsonl')).sort() : [];
    const header = JSON.stringify({format: FORMAT, version: VERSION, files: [...files].sort(), testStatus});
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
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'hotel-trace-home-'));
    const directory = shards ?? fs.mkdtempSync(path.join(os.tmpdir(), 'hotel-trace-shards-'));
    try {
        const env = {...process.env, HOME: home, HOTEL_INJECTION_TRACE: directory};
        delete env.FLIGHT_BROWSER_TEST; delete env.FLIGHT_TEST_CHROME; delete env.NODE_TEST_CONTEXT;
        const generate = spawnSync(process.execPath, ['packages/browser-extension/generate-hotel-primitives.mjs'], {cwd: tree, env, encoding: 'utf8'});
        if (generate.status !== 0) throw new Error('generate-hotel-primitives failed: ' + generate.stderr + generate.stdout);
        const run = spawnSync(process.execPath, ['--import', 'tsx', '--test', ...(concurrency ? [`--test-concurrency=${concurrency}`] : []), ...files], {cwd: tree, env, encoding: 'utf8', maxBuffer: 1 << 30});
        return {text: mergeShards(directory, files, run.status), status: run.status, output: run.stdout + run.stderr};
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

const signature = r => [r.type, r.fixture ?? '', r.kind ?? r.name ?? r.method ?? ''].join('|');
const body = r => { const {file, test, seq, ...rest} = r; return rest; };
/** Align two record lists (LCS over record signatures). */
function align(base, head) {
    const pairs = [];
    let start = 0;
    while (start < base.length && start < head.length && JSON.stringify(body(base[start])) === JSON.stringify(body(head[start]))) pairs.push([base[start], head[start++]]);
    let endB = base.length, endH = head.length;
    const tail = [];
    while (endB > start && endH > start && JSON.stringify(body(base[endB - 1])) === JSON.stringify(body(head[endH - 1]))) tail.unshift([base[--endB], head[--endH]]);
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
function diffValues(before, after, at, out) {
    if (JSON.stringify(before) === JSON.stringify(after)) return out;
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

/** Tests whose number of executor commands is set by a wall-clock-driven test
 * driver loop, identified by tracing one head twice (C1b-T). Each is named
 * exactly; their differences are reported as `timing` and fail only with
 * strictTiming. Add an entry only with a reproducer showing the variation. */
export const TIMING_DEPENDENT = Object.freeze([
    {file: 'packages/browser-extension/test/connector-ihg-config-fixtures.test.ts', test: 'all six original missing configuration shapes wait without requests', reason: 'native.configRun repeats sdk.read until a 400 ms wall-clock wait elapses'},
    {file: 'packages/browser-extension/test/connector-ihg-config-fixtures.test.ts', test: 'fresh lexical absence and configuration-wait href mutation preserve timing', reason: 'native.configRun repeats sdk.read until a 400 ms / setTimeout(300) wall-clock wait elapses'},
]);
const timingDependent = d => TIMING_DEPENDENT.some(t => t.file === d.file && t.test === d.test);

const CATEGORIES = ['D1-a', 'D1-b', 'D1-c'];
const REQUIRED = ['id', 'category', 'baseline', 'source', 'provider', 'operation', 'fixture', 'explanation', 'tests', 'deltas'];
/** Ruling 3 item 3: each entry identifies category, pinned baseline, source
 * computation, provider/operation, fixture, causal explanation, positive and
 * adjacent negative tests, and the exact deltas. No wildcards. */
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
            if (typeof delta.file !== 'string' || typeof delta.test !== 'string' || /[*?]/.test(delta.file) || /[*?]/.test(delta.test)) problems.push(`${at}: exact file and test strings are required`);
            if (!['modified', 'added', 'removed'].includes(delta.change)) problems.push(`${at}: change must be modified, added or removed`);
            if (delta.change === 'added' ? !Number.isInteger(delta.headSeq) : !Number.isInteger(delta.seq)) problems.push(`${at}: ${delta.change === 'added' ? 'headSeq' : 'seq'} must be an integer`);
            if (delta.change === 'modified' && (!Array.isArray(delta.paths) || !delta.paths.length || delta.paths.some(p => typeof p !== 'string' || !p || /[*?]/.test(p)))) problems.push(`${at}: modified needs a non-empty list of exact paths`);
        }
    }
    return problems;
}

const within = (pathText, declared) => pathText === declared || pathText.startsWith(declared + '.') || pathText.startsWith(declared + '[');
function matches(delta, d) {
    if (delta.file !== d.file || delta.test !== d.test || delta.change !== d.change) return false;
    if (d.change === 'added') return delta.headSeq === d.headSeq && (delta.record === undefined || JSON.stringify(delta.record) === JSON.stringify(d.record));
    if (delta.seq !== d.seq) return false;
    if (d.change === 'removed') return delta.record === undefined || JSON.stringify(delta.record) === JSON.stringify(d.record);
    if (delta.headSeq !== undefined && delta.headSeq !== d.headSeq) return false;
    const declared = delta.paths.find(p => within(d.path, p));
    if (declared === undefined) return false;
    const pinned = delta.values?.[d.path];
    return pinned === undefined || JSON.stringify(pinned.before) === JSON.stringify(d.before) && JSON.stringify(pinned.after) === JSON.stringify(d.after);
}

/** Compare two trace texts against an optional manifest. */
export function compareTraces(baseText, headText, manifest, {strictTiming = false, allowFailures = false} = {}) {
    const problems = manifest ? validateManifest(manifest) : [];
    const base = parseTrace(baseText), head = parseTrace(headText);
    // A run with failing tests (often a deadline missed under machine load) is
    // not a valid behaviour reference: refuse it rather than diff around it.
    if (!allowFailures) for (const [side, trace] of [['base', base], ['head', head]]) if (trace.header.testStatus !== 0) problems.push(`${side} trace was recorded from a run with test exit status ${trace.header.testStatus}; record it again`);
    if (problems.length) return {ok: false, problems, differences: [], unlisted: [], absent: [], timing: []};
    const all = differences(base, head);
    const deltas = (manifest?.entries ?? []).flatMap(entry => entry.deltas.map(delta => ({entry: entry.id, delta, used: false})));
    const unlisted = [], timing = [];
    const classified = all.map(d => {
        const hit = deltas.find(x => matches(x.delta, d));
        if (!hit && !strictTiming && timingDependent(d)) { timing.push(d); return {...d, status: 'timing'}; }
        if (!hit) { unlisted.push(d); return {...d, status: 'unlisted'}; }
        hit.used = true;
        return {...d, status: 'allowed', entry: hit.entry};
    });
    const absent = deltas.filter(x => !x.used).map(x => ({entry: x.entry, delta: x.delta}));
    return {ok: !unlisted.length && !absent.length, problems: [], differences: classified, unlisted, absent, timing};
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
            console.log(`trace: ${out} (${records} records${rev ? `, rev ${rev}` : ''}); test exit ${result.status}`);
            if (result.status !== 0) { console.error(result.output.split('\n').filter(l => /^(ℹ (tests|pass|fail)|✖ |not ok)/.test(l)).join('\n') + `\nfull test output: ${out}.log`); if (!allow) return 1; }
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
        const manifestFile = argument(args, '--manifest'), json = flag(args, '--json'), strictTiming = flag(args, '--strict-timing'), allowFailures = flag(args, '--allow-failures');
        if (args.length !== 2) return usage();
        const manifest = manifestFile ? JSON.parse(fs.readFileSync(manifestFile, 'utf8')) : undefined;
        const result = compareTraces(fs.readFileSync(args[0], 'utf8'), fs.readFileSync(args[1], 'utf8'), manifest, {strictTiming, allowFailures});
        if (json) console.log(JSON.stringify(result, null, 2));
        else {
            for (const p of result.problems) console.log(JSON.stringify({status: 'manifest-error', problem: p}));
            for (const d of result.differences) console.log(JSON.stringify(d));
            for (const a of result.absent) console.log(JSON.stringify({status: 'expected-delta-absent', ...a}));
            console.log(`${result.ok ? 'OK' : 'FAIL'}: ${result.differences.length} differences, ${result.unlisted.length} unlisted, ${result.absent.length} declared deltas absent, ${result.timing.length} in identified timing-dependent tests${result.problems.length ? `, ${result.problems.length} manifest errors` : ''}`);
        }
        return result.ok ? 0 : 1;
    }
    return usage();
}
function usage() {
    console.error('usage: hotel-injection-trace.mjs record --out <file> [--rev <rev> | --tree <dir>] [--files a,b] [--concurrency n] [--allow-failures]\n       hotel-injection-trace.mjs merge <shard-dir> --out <file> [--status n]\n       hotel-injection-trace.mjs compare <base> <head> [--manifest <file>] [--json] [--strict-timing] [--allow-failures]');
    return 2;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));
