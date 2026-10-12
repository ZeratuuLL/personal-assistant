// C1b-T: the opt-in differential injection trace (C1b-D map §6.3, Ruling 3 item 3).
// Child processes run the fixed scenario fixture with a temporary HOME; a
// scratch copy of this checkout carries the seeded behaviour change. Every traced
// tree is an export with a clean offline npm ci, as `record` uses.
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {compareTraces, exportWorkingTree, INSTALL_METHOD, installModules, parseTrace, recordTrace, repositoryRoot, validateManifest, type Delta, type Difference, type ManifestEntry} from './fixtures/hotel-injection-trace.mjs';

const scenario = 'packages/browser-extension/test/fixtures/hotel-injection-trace-scenario.ts';
const temporary = (prefix: string) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));

// The fixture refuses stale generated primitives; a direct run may precede pretest.
const generated = spawnSync(process.execPath, ['packages/browser-extension/generate-hotel-primitives.mjs'], {cwd: repositoryRoot, encoding: 'utf8'});
assert.equal(generated.status, 0, generated.stderr);

function runScenario(trace: boolean) {
    const home = temporary('hotel-trace-test-home-'), out = path.join(home, 'outcome.json'), shards = path.join(home, 'shards');
    try {
        const env: NodeJS.ProcessEnv = {...process.env, HOME: home, HOTEL_TRACE_SCENARIO_OUT: out};
        delete env.HOTEL_INJECTION_TRACE; delete env.NODE_TEST_CONTEXT;
        if (trace) env.HOTEL_INJECTION_TRACE = shards;
        const run = spawnSync(process.execPath, ['--import', 'tsx', '--test', scenario], {cwd: repositoryRoot, env, encoding: 'utf8'});
        assert.equal(run.status, 0, run.stdout + run.stderr);
        return {outcome: JSON.parse(fs.readFileSync(out, 'utf8')), shards: fs.existsSync(shards) ? fs.readdirSync(shards) : []};
    } finally { fs.rmSync(home, {recursive: true, force: true}); }
}

test('C1b-T the trace hook is off by default and changes no command outcome', () => {
    const off = runScenario(false), on = runScenario(true);
    assert.equal(off.outcome.traced, false);
    assert.deepEqual(off.outcome.instrumented, {realm: false, primitive: false, context: false}, 'untraced fixtures keep the original realm, executor and context');
    assert.deepEqual(off.shards, []);
    // The check is meaningful: the traced run does instrument, yet every outcome is identical.
    assert.deepEqual(on.outcome.instrumented, {realm: true, primitive: true, context: true});
    assert.equal(on.shards.length, 1);
    assert.ok(off.outcome.outcomes.length >= 11);
    assert.deepEqual(on.outcome.outcomes, off.outcome.outcomes);
});

let baseline = '';
test('C1b-T a trace taken twice is byte-identical and normalizes only identified nondeterminism', () => {
    const tree = exportWorkingTree();
    try {
        installModules(tree);
        const first = recordTrace({tree, files: [scenario]}), second = recordTrace({tree, files: [scenario]});
        assert.equal(first.status, 0, first.output); assert.equal(second.status, 0, second.output);
        assert.equal(first.text, second.text);
        baseline = first.text;
    } finally { fs.rmSync(tree, {recursive: true, force: true}); }
    const {header, tests} = parseTrace(baseline);
    assert.deepEqual(header.files, [scenario]); assert.equal(header.testStatus, 0);
    assert.deepEqual(Object.keys(header.toolchain), ['node', 'esbuild', 'jsdom', 'tsx', 'typescript', 'lockfileSha256']);
    assert.equal(header.toolchain.node, process.version);
    assert.deepEqual(header.install, {method: INSTALL_METHOD, lockfileSha256: header.toolchain.lockfileSha256});
    const records = [...tests.values()].flat();
    const injections = records.filter(r => r.type === 'injection');
    assert.deepEqual([...new Set(injections.map(r => r.kind))].sort(), ['capture', 'document', 'probe.href', 'probe.pin', 'probe.same']);
    assert.ok(records.some(r => r.type === 'dispatch'), 'executor-bundle dispatch is recorded');
    assert.ok(records.some(r => r.type === 'call' && r.name === 'execute'), 'commands are recorded');
    assert.ok(records.some(r => r.type === 'context' && r.name === 'bindHandle'), 'handle binding is recorded');
    const fill = injections.find(r => (r.args as any)[0]?.operation === 'public.fill' && (r.result as any)?.ok) as any;
    assert.ok(fill, 'the performed fill is recorded');
    assert.deepEqual(fill.effects.calls.map((c: any) => c.call), ['HTMLElement.focus', 'HTMLInputElement.value=']);
    assert.deepEqual(fill.effects.events.map((e: any) => e.type), ['focus', 'focusin', 'input']);
    assert.ok(fill.effects.reads['Element.getAttribute'] > 0);
    assert.notEqual(fill.state, '<unchanged>');
    // Every document.wait poll is counted, none is dropped.
    const polls = injections.filter(r => (r.args as any)[0]?.operation === 'document.wait');
    assert.ok(polls.length >= 1 && polls.every(r => Number.isInteger(r.polls) && (r.polls as number) >= 1));
    assert.ok(polls.reduce((n, r) => n + (r.polls as number), 0) >= 2, 'a stable wait needs two polls');
    // Read counts are never masked, also on timed-out injections.
    assert.doesNotMatch(baseline, /<timing>/);
    // No raw opaque IDs, UUIDs or timestamps survive normalization.
    assert.doesNotMatch(baseline, /(?<![0-9a-f])[0-9a-f]{32}(?![0-9a-f])/);
    assert.doesNotMatch(baseline, /"(capturedAt|expiresAt|deadline)":\d/);
    assert.match(baseline, /"deadline":"<time>"/);
});

let seeded: {text: string; differences: Difference[]} | undefined;
test('C1b-T seeded behaviour changes in a scratch copy are detected, including extra polls and reads on timeouts', () => {
    assert.ok(baseline, 'requires the determinism test');
    const tree = exportWorkingTree();
    try {
        const seed = (file: string, anchor: string, replacement: string) => {
            const source = path.join(tree, 'packages/browser-extension/src/hotel/connector/primitives', file), text = fs.readFileSync(source, 'utf8');
            assert.equal(text.split(anchor).length, 2, anchor);
            fs.writeFileSync(source, text.replace(anchor, replacement));
        };
        // 1. One extra title read at the start of every document injection, before
        //    its first deadline check (so also on an injection that returns timeout).
        seed('document-page.ts', '    try {\n        check();', '    try {\n        void document.title; check();');
        // 2. One extra document.wait poll per wait iteration.
        seed('executor.ts', 'const value = await read();', 'await read(); const value = await read();');
        installModules(tree);
        const run = recordTrace({tree, files: [scenario]});
        assert.equal(run.status, 0, run.output);
        const result = compareTraces(baseline, run.text);
        assert.equal(result.ok, false, JSON.stringify(result.problems));
        const base = parseTrace(baseline);
        const record = (d: Difference) => base.tests.get(d.file + '\u0000' + d.test)!.find(r => r.seq === d.seq)!;
        const titles = result.unlisted.filter(d => d.path === 'effects.reads.Document.title' && d.absent === 'before' && d.after === 1);
        assert.ok(titles.length >= 6, 'title reads on every document injection');
        const expired = titles.filter(d => JSON.stringify(record(d).result) === JSON.stringify({ok: false, code: 'timeout'}));
        assert.equal(expired.length, 1, 'the extra read on the timed-out injection is visible with its count');
        const waits = result.unlisted.filter(d => d.test === 'stable wait polls' && d.path !== 'effects.reads.Document.title');
        assert.ok(waits.some(d => d.path === 'polls' || (d.change === 'added' && (d.record as any)?.args?.[0]?.operation === 'document.wait')), JSON.stringify(waits.map(d => [d.change, d.path, d.before, d.after])));
        seeded = {text: run.text, differences: result.unlisted};
    } finally { fs.rmSync(tree, {recursive: true, force: true}); }
    assert.equal(compareTraces(baseline, baseline).ok, true);
});

const entry = (deltas: Delta[]): ManifestEntry => ({id: 'seeded', category: 'D1-c', baseline: 'scenario', source: 'seeded test-only reads and polls', provider: 'all', operation: 'all',
    fixture: scenario, explanation: 'seeded test-only change', tests: {positive: ['seeded'], negative: ['unlisted']}, deltas});
/** The exact manifest for a list of differences. */
function manifestFor(list: Difference[]): Delta[] {
    const deltas: Delta[] = [];
    for (const d of list) {
        if (d.change !== 'modified') { deltas.push(d.change === 'added' ? {file: d.file, test: d.test, change: 'added', headSeq: d.headSeq!, record: d.record!} : {file: d.file, test: d.test, change: 'removed', seq: d.seq!, record: d.record!}); continue; }
        let delta = deltas.find(x => x.change === 'modified' && x.file === d.file && x.test === d.test && x.seq === d.seq && x.headSeq === d.headSeq) as Extract<Delta, {change: 'modified'}> | undefined;
        if (!delta) deltas.push(delta = {file: d.file, test: d.test, change: 'modified', seq: d.seq!, headSeq: d.headSeq!, changes: []});
        delta.changes.push({path: d.path!, ...(d.absent === 'before' ? {absent: 'before' as const} : {before: d.before}), ...(d.absent === 'after' ? {absent: 'after' as const} : {after: d.after})});
    }
    return deltas;
}

test('C1b-T expected-delta manifests must be exact leaf changes and full records', () => {
    assert.ok(seeded, 'requires the seeded test');
    const {text: head, differences: list} = seeded;
    const all = manifestFor(list);
    const honoured = compareTraces(baseline, head, {entries: [entry(all)]});
    assert.equal(honoured.ok, true, JSON.stringify(honoured.unlisted.slice(0, 2)) + JSON.stringify(honoured.problems));
    assert.ok(honoured.differences.every(d => d.status === 'allowed' && d.entry === 'seeded'));
    // One undeclared leaf change: exactly that difference is unlisted.
    const first = all.findIndex(d => d.change === 'modified');
    const trimmed = all.map((d, i) => i === first && d.change === 'modified' ? {...d, changes: d.changes.slice(1)} : d).filter(d => d.change !== 'modified' || d.changes.length);
    const partial = compareTraces(baseline, head, {entries: [entry(trimmed)]});
    assert.equal(partial.ok, false); assert.equal(partial.unlisted.length, 1);
    // A wrong after value, a parent path in place of the leaf, or a present value in place of absence does not allow it.
    const swap = (change: (c: any) => any) => all.map((d, i) => i === first && d.change === 'modified' ? {...d, changes: [change(d.changes[0]!), ...d.changes.slice(1)]} : d);
    assert.equal(compareTraces(baseline, head, {entries: [entry(swap(c => ({...c, after: 2})))]}).ok, false);
    assert.equal(compareTraces(baseline, head, {entries: [entry(swap(c => ({...c, path: 'effects.reads'})))]}).ok, false);
    assert.equal(compareTraces(baseline, head, {entries: [entry(swap(c => ({path: c.path, before: '<absent>', after: c.after})))]}).ok, false);
    // A declared change that does not occur fails as absent.
    const absent = compareTraces(baseline, baseline, {entries: [entry(all.slice(0, 1))]});
    assert.equal(absent.ok, false); assert.ok(absent.absent.length >= 1);
    // Malformed, broad or legacy (subtree `paths`) deltas are refused before comparison.
    const legacy = {...all.find(d => d.change === 'modified')!, paths: ['result']} as unknown as Delta;
    assert.match(validateManifest({entries: [entry([legacy])]}).join('\n'), /unexpected field paths/);
    assert.match(validateManifest({entries: [entry([{...all[0]!, test: '*'}])]}).join('\n'), /exact file and test/);
    assert.match(validateManifest({entries: [entry([{file: 'f', test: 't', change: 'modified', seq: 1, headSeq: 1, changes: [{path: 'result'}]}])]}).join('\n'), /exact before and after/);
    assert.match(validateManifest({entries: [entry([{file: 'f', test: 't', change: 'modified', seq: 1, headSeq: 1, changes: [{path: 'r', absent: 'before', before: 1, after: 2}]}])]}).join('\n'), /conflicts with absent/);
    assert.match(validateManifest({entries: [entry([{file: 'f', test: 't', change: 'added', headSeq: 1} as any])]}).join('\n'), /missing record/);
    assert.match(validateManifest({entries: [entry([{file: 'f', test: 't', change: 'modified', seq: 1, changes: [{path: 'a', before: 1, after: 2}]} as any])]}).join('\n'), /missing headSeq/);
});

test('C1b-T manifest identification fields are strictly typed', () => {
    const delta: Delta = {file: 'f', test: 't', change: 'removed', seq: 0, record: {type: 'injection'}};
    const good = entry([delta]);
    assert.deepEqual(validateManifest({entries: [good]}), []);
    const refused = (change: Record<string, unknown>, pattern: RegExp) => assert.match(validateManifest({entries: [{...good, ...change}]}).join('\n'), pattern, JSON.stringify(change));
    refused({id: 7}, /id must be a non-empty string/);
    refused({id: ''}, /id must be a non-empty string/);
    refused({baseline: {rev: 'x'}}, /baseline must be a non-empty string/);
    refused({provider: {name: 'ihg'}}, /provider must be a non-empty string/);
    refused({source: ['document-page.ts']}, /source must be a non-empty string/);
    refused({explanation: ['why']}, /explanation must be a non-empty string/);
    refused({operation: '  '}, /operation must be a non-empty string/);
    refused({fixture: null}, /fixture must be a non-empty string/);
    refused({category: 'D2'}, /category/);
    refused({tests: {positive: [1], negative: ['n']}}, /tests.positive must be a non-empty list of non-empty strings/);
    refused({tests: {positive: ['p'], negative: [{}]}}, /tests.negative must be/);
    refused({tests: {positive: ['p'], negative: []}}, /tests.negative must be/);
    refused({tests: {positive: ['p'], negative: ['n'], extra: ['x']}}, /tests must be \{positive, negative\}/);
    refused({tests: ['p']}, /tests must be/);
    refused({note: 'x'}, /unexpected field note/);
    const {explanation, ...missing} = good;
    assert.match(validateManifest({entries: [missing]}).join('\n'), /explanation must be a non-empty string/);
    assert.match(validateManifest({entries: [good, good]}).join('\n'), /duplicate id/);
});

const digest = 'a'.repeat(64);
const tools = {node: 'v0', esbuild: '0', jsdom: '0', tsx: '0', typescript: '0', lockfileSha256: digest};
const header = (extra: Record<string, unknown> = {}) => JSON.stringify({format: 'hotel-injection-trace', version: 3, files: ['f'], testStatus: 0, toolchain: tools, install: {method: INSTALL_METHOD, lockfileSha256: digest}, ...extra});
const rec = (seq: number, fields: Record<string, unknown>) => JSON.stringify({file: 'f', test: 't', seq, ...fields});
const injection = (seq: number, operation: string, result: unknown, extra: Record<string, unknown> = {}) => rec(seq, {type: 'injection', fixture: 0, kind: 'document', args: [{operation}], result, ...extra});

test('C1b-T reviewer counterexample: a parent path never covers an outcome change, removed error and added click', () => {
    const base = [header(), injection(0, 'public.click', {ok: false, code: 'timeout'}, {error: 'x', effects: {calls: []}})].join('\n');
    const head = [header(), injection(0, 'public.click', {ok: true, result: {effect: 'performed'}}, {effects: {calls: [{call: 'HTMLElement.click', target: 'button'}]}})].join('\n');
    const diffs = compareTraces(base, head).unlisted;
    assert.ok(diffs.length >= 4);
    const parent: Delta = {file: 'f', test: 't', change: 'modified', seq: 0, headSeq: 0, changes: [{path: 'result', before: {ok: false, code: 'timeout'}, after: {ok: true, result: {effect: 'performed'}}}]};
    const refused = compareTraces(base, head, {entries: [entry([parent])]});
    assert.equal(refused.ok, false);
    assert.ok(refused.unlisted.some(d => d.path === 'error' && d.absent === 'after') && refused.unlisted.some(d => d.path === 'effects.calls[0]' && d.absent === 'before'));
    assert.match(validateManifest({entries: [entry([{...parent, paths: ['result']} as unknown as Delta])]}).join('\n'), /unexpected field paths/);
    assert.equal(compareTraces(base, head, {entries: [entry(manifestFor(diffs))]}).ok, true);
});

test('C1b-T absence is an internal marker: {} -> {x: "<absent>"} is a difference', () => {
    const base = [header(), injection(0, 'pin', {})].join('\n');
    const head = [header(), injection(0, 'pin', {x: '<absent>'})].join('\n');
    const result = compareTraces(base, head);
    assert.equal(result.ok, false);
    assert.deepEqual(result.unlisted.map(d => ({path: d.path, absent: d.absent, after: d.after, before: d.before})), [{path: 'result.x', absent: 'before', after: '<absent>', before: undefined}]);
    assert.equal(compareTraces(head, base).unlisted[0]!.absent, 'after');
    // Declaring the string as the before value does not cover a missing key.
    const asString: Delta = {file: 'f', test: 't', change: 'modified', seq: 0, headSeq: 0, changes: [{path: 'result.x', before: '<absent>', after: '<absent>'}]};
    assert.equal(compareTraces(base, head, {entries: [entry([asString])]}).ok, false);
    assert.equal(compareTraces(base, head, {entries: [entry([{...asString, changes: [{path: 'result.x', absent: 'before', after: '<absent>'}]}])]}).ok, true);
});

test('C1b-T alignment uses the injected operation: an inserted wait plus a modified probe stay attached to their records', () => {
    const base = [header(), injection(0, 'pin', 'p'), injection(1, 'document.probe', 'A')].join('\n');
    const head = [header(), injection(0, 'pin', 'p'), injection(1, 'document.wait', 'W'), injection(2, 'document.probe', 'B')].join('\n');
    assert.deepEqual(compareTraces(base, head).differences.map(d => [d.change, d.seq ?? null, d.headSeq ?? null, d.path ?? null, (d.record as any)?.args?.[0]?.operation ?? null]),
        [['added', null, 1, null, 'document.wait'], ['modified', 1, 2, 'result', null]]);
});

test('C1b-T alignment of repeated same-operation records: inserted probe plus modified probe', () => {
    const probe = (seq: number, facts: string[], result: unknown) => rec(seq, {type: 'injection', fixture: 0, kind: 'document', args: [{operation: 'document.probe', params: {facts}}], result});
    const describe = (base: string, head: string) => compareTraces(base, head).differences.map(d => [d.change, d.seq ?? null, d.headSeq ?? null, d.path ?? null]);
    // Different arguments: the new probe is the insertion, the old one the modification.
    let base = [header(), injection(0, 'pin', 'p'), probe(1, ['document.ready'], 'A')].join('\n');
    let head = [header(), injection(0, 'pin', 'p'), probe(1, ['reference-page.present'], 'N'), probe(2, ['document.ready'], 'A2')].join('\n');
    assert.deepEqual(describe(base, head), [['added', null, 1, null], ['modified', 1, 2, 'result']]);
    // Same arguments: an unchanged record is paired exactly in preference to a changed one.
    base = [header(), injection(0, 'pin', 'p'), probe(1, ['document.ready'], 'A'), probe(2, ['document.ready'], 'B')].join('\n');
    head = [header(), injection(0, 'pin', 'p'), probe(1, ['document.ready'], 'X'), probe(2, ['document.ready'], 'A'), probe(3, ['document.ready'], 'B2')].join('\n');
    assert.deepEqual(describe(base, head), [['added', null, 1, null], ['modified', 2, 3, 'result']]);
    // Reviewer reproduction: one exact match outweighs any number of modifications.
    base = [header(), probe(0, ['document.ready'], 'A'), probe(1, ['document.ready'], 'B')].join('\n');
    head = [header(), probe(0, ['document.ready'], 'X'), probe(1, ['document.ready'], 'A')].join('\n');
    assert.deepEqual(describe(base, head), [['added', null, 0, null], ['removed', 1, null, null]]);
    // Longer: [A, B, C] -> [X, Y, A] keeps A -> A rather than two modifications.
    base = [header(), probe(0, ['document.ready'], 'A'), probe(1, ['document.ready'], 'B'), probe(2, ['document.ready'], 'C')].join('\n');
    head = [header(), probe(0, ['document.ready'], 'X'), probe(1, ['document.ready'], 'Y'), probe(2, ['document.ready'], 'A')].join('\n');
    assert.deepEqual(describe(base, head), [['added', null, 0, null], ['added', null, 1, null], ['removed', 1, null, null], ['removed', 2, null, null]]);
    // No identical bodies: positional pairing as modifications.
    base = [header(), probe(0, ['document.ready'], 'A'), probe(1, ['document.ready'], 'B')].join('\n');
    head = [header(), probe(0, ['document.ready'], 'C'), probe(1, ['document.ready'], 'D')].join('\n');
    assert.deepEqual(describe(base, head), [['modified', 0, 0, 'result'], ['modified', 1, 1, 'result']]);
});

test('C1b-T compare refuses empty, incomplete, failing or unverified evidence and mismatched toolchains', () => {
    const good = [header(), injection(0, 'pin', 'p')].join('\n');
    assert.equal(compareTraces(good, good).ok, true);
    const refusal = (base: string, head: string, pattern: RegExp) => { const r = compareTraces(base, head); assert.equal(r.ok, false); assert.match(r.problems.join('\n'), pattern); };
    refusal(header({files: []}), header({files: []}), /declares no suite files/);
    refusal(header({files: []}), header({files: []}), /has no records/);
    refusal(good, [header({files: ['f', 'g']}), injection(0, 'pin', 'p')].join('\n'), /different suite files/);
    refusal(header({files: ['g']}), header({files: ['g']}), /no records for declared suite g/);
    refusal(good, [header({toolchain: {...tools, jsdom: '1'}}), injection(0, 'pin', 'p')].join('\n'), /toolchains differ/);
    refusal(good, [header({install: null}), injection(0, 'pin', 'p')].join('\n'), /install must be \{method, lockfileSha256\}/);
    refusal(good, [header({install: {method: INSTALL_METHOD, lockfileSha256: 'b'.repeat(64)}}), injection(0, 'pin', 'p')].join('\n'), /digests differ/);
    refusal(good, [header({testStatus: 1}), injection(0, 'pin', 'p')].join('\n'), /exit status 1/);
    refusal(good, [header(), injection(0, 'pin', 'p'), rec(1, {type: 'trace-error', reason: 'overlapping tests'})].join('\n'), /trace error/);
    assert.equal((compareTraces as (...args: any[]) => any)(header({testStatus: 1}), header({testStatus: 1}), undefined, {allowFailures: true}).ok, false, 'there is no failure override');
});

test('C1b-T compare validates headers strictly before comparing', () => {
    const one = (extra: Record<string, unknown>) => [header(extra), injection(0, 'pin', 'p')].join('\n');
    const refused = (extra: Record<string, unknown>, pattern: RegExp) => {
        const r = compareTraces(one(extra), one(extra));
        assert.equal(r.ok, false, JSON.stringify(extra)); assert.match(r.problems.join('\n'), pattern, JSON.stringify(extra));
    };
    // Reviewer reproduction: no toolchain and an install without a digest on both sides.
    refused({toolchain: null, install: {method: INSTALL_METHOD}}, /toolchain is missing/);
    refused({toolchain: null, install: {method: INSTALL_METHOD}}, /install must be \{method, lockfileSha256\}/);
    refused({toolchain: undefined}, /toolchain is missing/);
    refused({toolchain: {...tools, jsdom: ''}}, /toolchain.jsdom must be a non-empty string/);
    refused({toolchain: {...tools, node: 23}}, /toolchain.node must be a non-empty string/);
    const {esbuild, ...noEsbuild} = tools;
    refused({toolchain: noEsbuild}, /toolchain must have exactly/);
    refused({toolchain: {...tools, extra: 'x'}}, /toolchain must have exactly/);
    refused({toolchain: {...tools, lockfileSha256: 'abc'}, install: {method: INSTALL_METHOD, lockfileSha256: 'abc'}}, /toolchain.lockfileSha256 must be 64/);
    refused({toolchain: {...tools, lockfileSha256: 'A'.repeat(64)}, install: {method: INSTALL_METHOD, lockfileSha256: 'A'.repeat(64)}}, /must be 64 lowercase hex/);
    refused({install: {method: 'npm install', lockfileSha256: digest}}, /not recorded from a clean/);
    refused({install: {method: INSTALL_METHOD, lockfileSha256: digest, extra: 1}}, /install must be/);
    refused({install: undefined}, /install must be/);
    refused({files: [1]}, /files must be a list of non-empty strings/);
    refused({testStatus: undefined}, /testStatus must be an integer/);
    assert.equal(compareTraces(one({}), one({})).ok, true);
});

test('C1b-T record installs with a clean npm ci verified against lockfile integrity', () => {
    const root = temporary('hotel-trace-integrity-'), cache = path.join(root, 'cache');
    try {
        const run = (cwd: string, args: string[]) => { const r = spawnSync('npm', args, {cwd, encoding: 'utf8'}); assert.equal(r.status, 0, r.stdout + r.stderr); return r; };
        fs.mkdirSync(path.join(root, 'a')); fs.mkdirSync(path.join(root, 't'));
        fs.writeFileSync(path.join(root, 'a/package.json'), JSON.stringify({name: 'trace-fixture-a', version: '1.0.0', main: 'index.js'}));
        fs.writeFileSync(path.join(root, 'a/index.js'), 'module.exports = 1;\n');
        run(path.join(root, 'a'), ['pack', '--silent', '--cache', cache]);
        const tree = path.join(root, 't'), installed = path.join(tree, 'node_modules/trace-fixture-a/index.js');
        fs.writeFileSync(path.join(tree, 'package.json'), JSON.stringify({name: 't', version: '1.0.0', dependencies: {'trace-fixture-a': 'file:../a/trace-fixture-a-1.0.0.tgz'}}));
        run(tree, ['install', '--offline', '--no-audit', '--no-fund', '--cache', cache]);
        assert.match(fs.readFileSync(path.join(tree, 'package-lock.json'), 'utf8'), /"integrity": "sha512-/);
        // Reviewer reproduction: installed index.js modified, version and lockfile unchanged.
        fs.writeFileSync(installed, 'module.exports = 2;\n');
        assert.equal(JSON.parse(fs.readFileSync(path.join(tree, 'node_modules/trace-fixture-a/package.json'), 'utf8')).version, '1.0.0');
        const sourceCache = path.join(cache, '_cacache');
        installModules(tree, {sourceCache});
        assert.equal(fs.readFileSync(installed, 'utf8'), 'module.exports = 1;\n', 'the clean install restores the lockfile-verified bytes');
        const tarball = path.join(root, 'a/trace-fixture-a-1.0.0.tgz'), original = fs.readFileSync(tarball);
        // A tarball whose bytes no longer match the lockfile integrity is refused.
        fs.writeFileSync(path.join(root, 'a/index.js'), 'module.exports = 3;\n');
        run(path.join(root, 'a'), ['pack', '--silent', '--cache', path.join(root, 'cache-pack')]);
        assert.notDeepEqual(fs.readFileSync(tarball), original);
        assert.throws(() => installModules(tree, {sourceCache: path.join(root, 'empty')}), /npm ci failed[\s\S]*integrity/i);
        // With only the cache as a source: corrupted cached content is refused, missing content is refused.
        fs.rmSync(tarball);
        const lock = JSON.parse(fs.readFileSync(path.join(tree, 'package-lock.json'), 'utf8'));
        const integrity = lock.packages['node_modules/trace-fixture-a'].integrity as string, at = integrity.indexOf('-');
        const hex = Buffer.from(integrity.slice(at + 1), 'base64').toString('hex');
        const content = path.join(sourceCache, 'content-v2', integrity.slice(0, at), hex.slice(0, 2), hex.slice(2, 4), hex.slice(4));
        assert.ok(fs.existsSync(content));
        installModules(tree, {sourceCache});
        assert.equal(fs.readFileSync(installed, 'utf8'), 'module.exports = 1;\n', 'installed from the integrity-addressed cache content');
        fs.chmodSync(content, 0o644); const bytes = fs.readFileSync(content); bytes[bytes.length - 1] = bytes[bytes.length - 1]! ^ 0xff; fs.writeFileSync(content, bytes);
        assert.throws(() => installModules(tree, {sourceCache}), /npm ci failed/);
        assert.throws(() => installModules(tree, {sourceCache: path.join(root, 'empty')}), /npm ci failed/);
        // recordTrace refuses a tree that installModules did not install, and the checkout is never reinstalled.
        fs.rmSync(path.join(tree, 'node_modules'), {recursive: true, force: true});
        assert.throws(() => recordTrace({tree, files: [scenario]}), /clean npm ci/);
        assert.throws(() => installModules(repositoryRoot), /refuses to reinstall the reviewing checkout/);
    } finally { fs.rmSync(root, {recursive: true, force: true}); }
});
