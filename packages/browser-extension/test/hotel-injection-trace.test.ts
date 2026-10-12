// C1b-T: the opt-in differential injection trace (C1b-D map §6.3, Ruling 3 item 3).
// Child processes run the fixed scenario fixture with a temporary HOME; a
// scratch copy of this checkout carries the seeded behaviour change.
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {compareTraces, linkModules, parseTrace, recordTrace, repositoryRoot, validateManifest, type Manifest, type ManifestEntry} from './fixtures/hotel-injection-trace.mjs';

const scenario = 'packages/browser-extension/test/fixtures/hotel-injection-trace-scenario.ts';
const temporary = (prefix: string) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));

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
    assert.ok(off.outcome.outcomes.length >= 9);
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
    // No raw opaque IDs, UUIDs or timestamps survive normalization.
    assert.doesNotMatch(baseline, /(?<![0-9a-f])[0-9a-f]{32}(?![0-9a-f])/);
    assert.doesNotMatch(baseline, /"(capturedAt|expiresAt|deadline)":\d/);
    assert.match(baseline, /"deadline":"<time>"/);
});

let seededDifferences: ReturnType<typeof compareTraces>['differences'] = [], seededText = '';
test('C1b-T a seeded behaviour change in a scratch copy is detected', () => {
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
        // Seed: one extra (behaviour-neutral for the tests) title read on every pin.
        const source = path.join(tree, 'packages/browser-extension/src/hotel/connector/primitives/document-page.ts');
        const anchor = "if (request.operation === 'pin') {";
        const text = fs.readFileSync(source, 'utf8');
        assert.equal(text.split(anchor).length, 2);
        fs.writeFileSync(source, text.replace(anchor, anchor + ' void document.title;'));
        const seeded = recordTrace({tree, files: [scenario]});
        assert.equal(seeded.status, 0, seeded.output);
        const result = compareTraces(baseline, seeded.text);
        assert.equal(result.ok, false);
        assert.ok(result.unlisted.length >= 5);
        for (const d of result.unlisted) {
            assert.equal(d.change, 'modified');
            assert.equal(d.path, 'effects.reads.Document.title');
            assert.equal(d.before, '<absent>');
            assert.equal(d.after, 1);
        }
        seededDifferences = result.unlisted; seededText = seeded.text;
    } finally { fs.rmSync(tree, {recursive: true, force: true}); }
    assert.equal(compareTraces(baseline, baseline).ok, true);
});

test('C1b-T expected-delta manifest entries are honoured and anything unlisted fails', () => {
    assert.ok(seededDifferences.length, 'requires the seeded test');
    const head = seededText;
    assert.equal(compareTraces(baseline, head).unlisted.length, seededDifferences.length);
    const entry = (deltas: ManifestEntry['deltas']): ManifestEntry => ({id: 'seeded-title-read', category: 'D1-c', baseline: 'scenario', source: 'document-page.ts pin', provider: 'all', operation: 'pin',
        fixture: scenario, explanation: 'seeded test-only read', tests: {positive: ['seeded'], negative: ['unlisted']}, deltas});
    const all = seededDifferences.map(d => ({file: d.file, test: d.test, change: 'modified' as const, seq: d.seq!, paths: ['effects.reads.Document.title'], values: {'effects.reads.Document.title': {before: '<absent>', after: 1}}}));
    const honoured = compareTraces(baseline, head, {entries: [entry(all)]});
    assert.equal(honoured.ok, true, JSON.stringify(honoured.unlisted.slice(0, 2)));
    assert.ok(honoured.differences.every(d => d.status === 'allowed' && d.entry === 'seeded-title-read'));
    // One delta not declared: that difference alone is unlisted.
    const partial = compareTraces(baseline, head, {entries: [entry(all.slice(1))]});
    assert.equal(partial.ok, false); assert.equal(partial.unlisted.length, 1); assert.equal(partial.unlisted[0]!.seq, all[0]!.seq);
    // A declared path that does not cover the difference does not allow it.
    assert.equal(compareTraces(baseline, head, {entries: [entry(all.map(d => ({...d, paths: ['effects.reads.Document.titl']})))]}).ok, false);
    // A pinned value that differs does not allow it.
    assert.equal(compareTraces(baseline, head, {entries: [entry(all.map(d => ({...d, values: {'effects.reads.Document.title': {before: '<absent>', after: 2}}})))]}).ok, false);
    // A declared delta that does not occur fails as absent.
    const absent = compareTraces(baseline, baseline, {entries: [entry(all.slice(0, 1))]});
    assert.equal(absent.ok, false); assert.equal(absent.absent.length, 1);
    // Malformed or broad manifests are refused before comparison.
    const broad: Manifest = {entries: [entry([{...all[0]!, test: '*'}])]};
    assert.match(validateManifest(broad).join('\n'), /exact file and test/);
    assert.equal(compareTraces(baseline, head, broad).ok, false);
    const {explanation, ...missing} = entry(all);
    assert.match(validateManifest({entries: [missing]}).join('\n'), /missing explanation/);
    assert.match(validateManifest({entries: [{...entry(all), category: 'D2'}]}).join('\n'), /category/);
    assert.match(validateManifest({entries: [{...entry(all), tests: {positive: ['x'], negative: []}}]}).join('\n'), /negative/);
});

test('C1b-T compare aligns inserted and removed records instead of cascading', () => {
    const header = JSON.stringify({format: 'hotel-injection-trace', version: 1, files: ['f'], testStatus: 0});
    const rec = (seq: number, kind: string, result: unknown) => JSON.stringify({file: 'f', test: 't', seq, type: 'injection', kind, result});
    const base = [header, rec(0, 'probe.pin', true), rec(1, 'document', 'a'), rec(2, 'document', 'b')].join('\n');
    const head = [header, rec(0, 'probe.pin', true), rec(1, 'capture', 'x'), rec(2, 'document', 'a'), rec(3, 'document', 'c')].join('\n');
    const result = compareTraces(base, head);
    assert.deepEqual(result.differences.map(d => [d.change, d.seq ?? null, d.headSeq ?? null, d.path ?? null]), [['added', null, 1, null], ['modified', 2, 3, 'result']]);
    const allowed = compareTraces(base, head, {entries: [{id: 'x', category: 'D1-b', baseline: 'b', source: 's', provider: 'ihg', operation: 'o', fixture: 'f', explanation: 'e', tests: {positive: ['p'], negative: ['n']},
        deltas: [{file: 'f', test: 't', change: 'added', headSeq: 1}, {file: 'f', test: 't', change: 'modified', seq: 2, paths: ['result'], values: {result: {before: 'b', after: 'c'}}}]}]});
    assert.equal(allowed.ok, true);
    // A trace recorded from a failing run is refused as a reference.
    const failing = base.replace('"testStatus":0', '"testStatus":1');
    assert.match(compareTraces(failing, failing).problems.join('\n'), /base trace .* exit status 1/);
    assert.equal(compareTraces(failing, failing, undefined, {allowFailures: true}).ok, true);
});
