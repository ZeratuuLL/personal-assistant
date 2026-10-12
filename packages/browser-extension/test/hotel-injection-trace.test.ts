// C1b-T: the opt-in differential injection trace (C1b-D map §6.3, Ruling 3 item 3).
// Child processes run the fixed scenario fixture with a temporary HOME; a
// scratch copy of this checkout carries the seeded behaviour change.
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {compareTraces, linkModules, parseTrace, recordTrace, repositoryRoot, validateManifest, verifyModules, type Delta, type Difference, type Manifest, type ManifestEntry} from './fixtures/hotel-injection-trace.mjs';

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
    const first = recordTrace({files: [scenario]}), second = recordTrace({files: [scenario]});
    assert.equal(first.status, 0, first.output); assert.equal(second.status, 0, second.output);
    assert.equal(first.text, second.text);
    baseline = first.text;
    const {header, tests} = parseTrace(baseline);
    assert.deepEqual(header.files, [scenario]); assert.equal(header.testStatus, 0);
    assert.deepEqual(Object.keys(header.toolchain), ['node', 'esbuild', 'jsdom', 'tsx', 'typescript', 'lockfileSha256']);
    assert.equal(header.toolchain.node, process.version);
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
    // No raw opaque IDs, UUIDs or timestamps survive normalization.
    assert.doesNotMatch(baseline, /(?<![0-9a-f])[0-9a-f]{32}(?![0-9a-f])/);
    assert.doesNotMatch(baseline, /"(capturedAt|expiresAt|deadline)":\d/);
    assert.match(baseline, /"deadline":"<time>"/);
});

let seeded: {text: string; differences: Difference[]} | undefined;
test('C1b-T seeded behaviour changes in a scratch copy are detected, including extra polls and new reads on timeouts', () => {
    assert.ok(baseline, 'requires the determinism test');
    const tree = temporary('hotel-trace-seeded-');
    try {
        const listed = spawnSync('git', ['-C', repositoryRoot, 'ls-files', '-z', '--cached', '--others', '--exclude-standard'], {encoding: 'utf8'});
        assert.equal(listed.status, 0);
        for (const file of listed.stdout.split('\0').filter(Boolean)) {
            const from = path.join(repositoryRoot, file);
            if (!fs.existsSync(from) || !fs.statSync(from).isFile()) continue;
            fs.mkdirSync(path.dirname(path.join(tree, file)), {recursive: true});
            fs.copyFileSync(from, path.join(tree, file));
        }
        linkModules(tree);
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
        const run = recordTrace({tree, files: [scenario]});
        assert.equal(run.status, 0, run.output);
        const result = compareTraces(baseline, run.text);
        assert.equal(result.ok, false);
        const base = parseTrace(baseline);
        const record = (d: Difference) => base.tests.get(d.file + '\u0000' + d.test)!.find(r => r.seq === d.seq)!;
        const titles = result.unlisted.filter(d => d.path === 'effects.reads.Document.title');
        assert.ok(titles.filter(d => d.after === 1).length >= 5, 'title reads on successful injections');
        const expired = titles.filter(d => d.after === '<timing>');
        assert.equal(expired.length, 1, 'the new read kind on the timed-out injection is visible');
        assert.deepEqual(record(expired[0]!).result, {ok: false, code: 'timeout'});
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
        delta.changes.push({path: d.path!, before: d.before, after: d.after});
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
    // A wrong after value, or a parent path in place of the leaf, does not allow it.
    const wrong = all.map((d, i) => i === first && d.change === 'modified' ? {...d, changes: [{...d.changes[0]!, after: 2}, ...d.changes.slice(1)]} : d);
    assert.equal(compareTraces(baseline, head, {entries: [entry(wrong)]}).ok, false);
    const parent = all.map((d, i) => i === first && d.change === 'modified' ? {...d, changes: [{...d.changes[0]!, path: 'effects.reads'}, ...d.changes.slice(1)]} : d);
    assert.equal(compareTraces(baseline, head, {entries: [entry(parent)]}).ok, false);
    // A declared change that does not occur fails as absent.
    const absent = compareTraces(baseline, baseline, {entries: [entry(all.slice(0, 1))]});
    assert.equal(absent.ok, false); assert.ok(absent.absent.length >= 1);
    // Malformed, broad or legacy (subtree `paths`) manifests are refused before comparison.
    const legacy = {...all.find(d => d.change === 'modified')!, paths: ['result']} as unknown as Delta;
    assert.match(validateManifest({entries: [entry([legacy])]}).join('\n'), /unexpected field paths/);
    assert.match(validateManifest({entries: [entry([{...all[0]!, test: '*'}])]}).join('\n'), /exact file and test/);
    assert.match(validateManifest({entries: [entry([{file: 'f', test: 't', change: 'modified', seq: 1, headSeq: 1, changes: [{path: 'result'} as any]}])]}).join('\n'), /exact before and after/);
    assert.match(validateManifest({entries: [entry([{file: 'f', test: 't', change: 'added', headSeq: 1} as any])]}).join('\n'), /missing record/);
    assert.match(validateManifest({entries: [entry([{file: 'f', test: 't', change: 'modified', seq: 1, changes: [{path: 'a', before: 1, after: 2}]} as any])]}).join('\n'), /missing headSeq/);
    const {explanation, ...missing} = entry(all);
    assert.match(validateManifest({entries: [missing]}).join('\n'), /missing explanation/);
    assert.match(validateManifest({entries: [{...entry(all), category: 'D2'}]}).join('\n'), /category/);
    assert.match(validateManifest({entries: [{...entry(all), tests: {positive: ['x'], negative: []}}]}).join('\n'), /negative/);
});

const tools = {node: 'v0', esbuild: '0', jsdom: '0', tsx: '0', typescript: '0', lockfileSha256: '0'};
const header = (extra: Record<string, unknown> = {}) => JSON.stringify({format: 'hotel-injection-trace', version: 2, files: ['f'], testStatus: 0, toolchain: tools, ...extra});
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
    assert.ok(refused.unlisted.some(d => d.path === 'error') && refused.unlisted.some(d => d.path === 'effects.calls[0]'));
    assert.match(validateManifest({entries: [entry([{...parent, paths: ['result']} as unknown as Delta])]}).join('\n'), /unexpected field paths/);
    assert.equal(compareTraces(base, head, {entries: [entry(manifestFor(diffs))]}).ok, true);
});

test('C1b-T alignment uses the injected operation: an inserted wait plus a modified probe stay attached to their records', () => {
    const base = [header(), injection(0, 'pin', 'p'), injection(1, 'document.probe', 'A')].join('\n');
    const head = [header(), injection(0, 'pin', 'p'), injection(1, 'document.wait', 'W'), injection(2, 'document.probe', 'B')].join('\n');
    const result = compareTraces(base, head);
    assert.deepEqual(result.differences.map(d => [d.change, d.seq ?? null, d.headSeq ?? null, d.path ?? null, (d.record as any)?.args?.[0]?.operation ?? null]),
        [['added', null, 1, null, 'document.wait'], ['modified', 1, 2, 'result', null]]);
});

test('C1b-T compare refuses incomplete or failing evidence and mismatched toolchains', () => {
    const good = [header(), injection(0, 'pin', 'p')].join('\n');
    assert.equal(compareTraces(good, good).ok, true);
    const refusal = (base: string, head: string, pattern: RegExp) => { const r = compareTraces(base, head); assert.equal(r.ok, false); assert.match(r.problems.join('\n'), pattern); };
    refusal(good, [header({files: ['f', 'g']}), injection(0, 'pin', 'p')].join('\n'), /different suite files/);
    refusal(header({files: ['g']}), header({files: ['g']}), /no records for declared suite g/);
    refusal(good, [header({toolchain: {...tools, jsdom: '1'}}), injection(0, 'pin', 'p')].join('\n'), /toolchains differ/);
    refusal(good, [header({testStatus: 1}), injection(0, 'pin', 'p')].join('\n'), /exit status 1/);
    refusal(good, [header(), injection(0, 'pin', 'p'), rec(1, {type: 'trace-error', reason: 'overlapping tests'})].join('\n'), /trace error/);
    assert.equal((compareTraces as (...args: any[]) => any)(header({testStatus: 1}), header({testStatus: 1}), undefined, {allowFailures: true}).ok, false, 'there is no failure override');
});

test('C1b-T record refuses node_modules that do not match the lockfile exactly', () => {
    const tree = temporary('hotel-trace-modules-');
    try {
        const write = (file: string, value: unknown) => { fs.mkdirSync(path.dirname(path.join(tree, file)), {recursive: true}); fs.writeFileSync(path.join(tree, file), JSON.stringify(value)); };
        write('package-lock.json', {packages: {'': {}, 'node_modules/a': {version: '1.0.0'}, 'node_modules/@s/b': {version: '2.0.0'}, 'node_modules/c': {version: '3.0.0', optional: true}}});
        write('node_modules/a/package.json', {version: '1.0.0'}); write('node_modules/@s/b/package.json', {version: '2.0.0'});
        assert.deepEqual(verifyModules(tree), []);
        write('node_modules/a/package.json', {version: '1.0.1'}); write('node_modules/d/package.json', {version: '0.0.1'});
        assert.deepEqual(verifyModules(tree), ['node_modules/a: installed 1.0.1, lock 1.0.0', 'node_modules/d: installed but not in package-lock.json']);
        fs.rmSync(path.join(tree, 'node_modules/@s'), {recursive: true});
        assert.match(verifyModules(tree).join('\n'), /node_modules\/@s\/b: missing/);
        assert.throws(() => recordTrace({tree, files: [scenario]}), /node_modules do not match/);
    } finally { fs.rmSync(tree, {recursive: true, force: true}); }
    assert.deepEqual(verifyModules(repositoryRoot), [], 'this checkout matches its lockfile');
});
