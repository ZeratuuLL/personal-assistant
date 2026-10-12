// C1b-1 (revised exit, Ruling 4): the connector's injected page functions are
// generated at build time (generate-hotel-primitives.mjs) with the pinned
// reference text, constructor-injected into HotelPrimitives, and the functions
// the production-option executor bundle actually supplies to executeScript are
// verified (scope-aware equivalence, serialization) and executed by fixtures.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import {createHash} from 'node:crypto';
import {JSDOM} from 'jsdom';
import {generate, staleFiles, analyzeIdentifiers, manifest, providers as generatorProviders, packageDirectory, primitivesDirectory, GenerationError, type KindSpec} from '../generate-hotel-primitives.mjs';
import * as generated from '../src/hotel/connector/primitives/generated/injections.mjs';
import {HotelPrimitives, primitiveCapabilities, type PrimitiveInjections} from '../src/hotel/connector/primitives/executor.js';
import {providers, type Provider} from '../src/hotel/connector/policy-schema.js';
import {serializeHotelPage} from './fixtures/hotel-page.js';
import {primitiveFixture, salt, bundledPrimitiveRecords, bundledPrimitiveInjections} from './fixtures/hotel-primitives.js';
import {bundleExecutor, observeBundledInjections, productionBuildOptions, type BundledInjection, type InlineProbe} from './fixtures/hotel-bundled-primitives.js';
import ts from 'typescript';
import {hotelBuildOptions} from '../hotel-build.mjs';
import {transformSync} from 'esbuild';
import {compareFunctionText, type ObservationPin, type ObservationSite} from './fixtures/hotel-function-equivalence.js';

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
const kinds = ['document', 'capture', 'network'] as const;
type Kind = typeof kinds[number];
const legacy = {document: ['document-page', 'hotelDocumentPrimitive'], capture: ['capture-page', 'captureHotelRead'], network: ['network-page', 'hotelNetworkObservation']} as const;

/** C1b-1 exit digests: sha256 of the serialized function text, pinned by C1b-D
 * at ce3038e and re-pinned unchanged on the C1b-1 base d72f4ea (esbuild 0.28.2). */
const pinned = {
    document: {digest: 'b7ea3b7e3784ff1c48c1dfe938a25cdb0f5d95bd864dadf2f079ac666da4bf97', bytes: 75582},
    capture: {digest: '565cdaf4e01acb82e48643a79872678173eeb891ecdebd08f4072509fe1b1496', bytes: 44219},
    network: {digest: 'a3de50889cddd4c16dda425578eac38fa5a7ef6346b0201539acb6444d7cf2f4', bytes: 10740},
} as const;

/** Independent copy of the C1b-D §2 global-reference baselines (network adds its
 * documented globalThis observer slot). MAIN entries run beside page script. */
const baselines: Record<Kind, string[]> = {
    document: 'Array Date Event HTMLElement HTMLInputElement JSON Map Math Number Object RegExp Set String TextEncoder URL Uint8Array WeakSet crypto decodeURIComponent document getComputedStyle globalThis innerHeight location performance window'.split(' '),
    capture: 'AbortController Array Date Error JSON Math Number Object Promise Reflect Set String Symbol TextDecoder TextEncoder URL addEventListener clearTimeout crypto decodeURIComponent document fetch getComputedStyle location removeEventListener sessionStorage setTimeout window'.split(' '),
    network: 'Array Date HTMLInputElement JSON Map Math Number Object Promise Reflect Request Set String TextDecoder TextEncoder URL WeakMap XMLHttpRequest clearTimeout document globalThis location setTimeout window'.split(' '),
};
const allowedFree: Record<Kind, string[]> = {document: [], capture: ['APIGEE_APIKEY_VALUE', 'APIGEE_ENDPOINT'], network: []};


const verified = generate({verify: true});

test('C1b-1 emitted text equals the pinned serialization digests and the legacy module serialization', () => {
    for (const kind of kinds) {
        const fn = generated.hotelPrimitiveInjections[kind];
        assert.deepEqual(Object.keys(fn), [...providers]);
        for (const provider of providers) assert.equal(fn[provider], fn.hilton, `${kind}: one entry for every provider until the split`);
        const text = fn.hilton.toString();
        assert.equal(sha256(text), pinned[kind].digest, kind); assert.equal(Buffer.byteLength(text), pinned[kind].bytes, kind);
        assert.equal(fn.hilton.name, legacy[kind][1]);
        const [file, name] = legacy[kind];
        assert.equal(text, serializeHotelPage(new URL(`../src/hotel/connector/primitives/${file}.ts`, import.meta.url), name), `${kind} equals today's serialization`);
        assert.equal(verified.entries[name]!.text, text);
    }
    assert.deepEqual([...generatorProviders], [...providers]);
});

test('generated files are current; editing a primitive source without regenerating is stale', () => {
    assert.deepEqual(staleFiles(verified), [], 'run node packages/browser-extension/generate-hotel-primitives.mjs');
    assert.equal(generated.inputDigest, verified.inputDigest);
    for (const kind of kinds) {
        const source = (manifest[kind].entries[legacy[kind][1]] as {source: string}).source, text = fs.readFileSync(path.join(packageDirectory, source), 'utf8');
        assert.deepEqual(staleFiles(generate({verify: false, overrides: {[source]: text}})), [], `${kind}: unedited override is current`);
        assert.deepEqual(staleFiles(generate({verify: false, overrides: {[source]: text + '\n// edited\n'}})), ['injections.mjs'], `${kind}: comment-only edit is stale`);
        const body = generate({verify: false, overrides: {[source]: text.replace(/(export (?:async )?function \w+\([^)]*\)[^{]*\{)/, "$1 if (request === null) throw new Error('edited');")}});
        assert.notEqual(body.entries[legacy[kind][1]]!.digest, pinned[kind].digest, `${kind}: body edit changes the emitted text`);
        assert.deepEqual(staleFiles(body).sort(), ['injections.mjs']);
    }
});

test('free identifiers stay within the allowlist and global references within the pinned baselines', () => {
    for (const kind of kinds) {
        const entry = verified.entries[legacy[kind][1]]!;
        assert.deepEqual(entry.free, allowedFree[kind], kind);
        assert.deepEqual(entry.globals!.filter(name => !baselines[kind].includes(name)), [], `${kind} adds no global lookup`);
        assert.deepEqual(entry.globals, [...baselines[kind]].sort(), `${kind} global set re-pinned`);
        assert.deepEqual([...manifest[kind].globals].sort(), [...baselines[kind]].sort());
        assert.doesNotMatch(entry.text, /\b__(?:name|defProp|export|toESM|require|commonJS)\b/);
    }
    const seeded = (kind: Kind, contents: string): Record<string, KindSpec> => {
        const spec = manifest[kind], name = spec.legacyName;
        return {[kind]: {...spec, entries: {[name]: {source: {contents, resolveDir: primitivesDirectory}, export: name}}}};
    };
    const refused = (kinds: Record<string, KindSpec>, rule: string, detail: RegExp) => assert.throws(() => generate({kinds}), (error: unknown) => error instanceof GenerationError && error.rule === rule && detail.test(error.message));
    refused(seeded('network', "import {schema} from '../schema.js';\nexport function hotelNetworkObservation(request: unknown) { return schema(() => true).check(request); }"), 'free identifier', /schema/);
    refused(seeded('network', "import {PrimitiveError} from './common.js';\nexport function hotelNetworkObservation(request: unknown) { throw new PrimitiveError('invalid-input'); }"), 'module evaluation', /./);
    refused(seeded('document', "const helper = () => 1;\nexport function hotelDocumentPrimitive(request: unknown) { return helper(); }"), 'free identifier', /helper/);
    refused(seeded('capture', "export async function captureHotelRead(request: unknown) { return localStorage.getItem('x'); }"), 'global reference', /localStorage/);
    refused(seeded('network', "export function hotelNetworkObservation(request: unknown) { return Object.freeze(new BroadcastChannel('x')); }"), 'global reference', /BroadcastChannel/);
    // The capture allowlist is exactly the two lexical APIGEE probes.
    refused(seeded('capture', "declare const APIGEE_OTHER: unknown;\nexport async function captureHotelRead(request: unknown) { try { return APIGEE_OTHER; } catch { return null; } }"), 'free identifier', /APIGEE_OTHER/);
});

test('every generated function is self-contained text: no __name under tsx, and it evaluates in an empty context and a fresh page realm', async () => {
    for (const kind of kinds) {
        const fn = generated.hotelPrimitiveInjections[kind].hilton, text = fn.toString();
        assert.doesNotMatch(text, /__name/, `${kind}: tsx leaves the generated .mjs verbatim`);
        const copy = vm.runInContext('(' + text + ')', vm.createContext({}));
        assert.equal(typeof copy, 'function'); assert.equal(copy.toString(), text); assert.equal(copy.name, legacy[kind][1]);
    }
    // Fresh realm: a JSDOM page evaluates only the text and runs it there.
    const dom = new JSDOM('<p>public</p>', {url: 'https://www.hilton.com/en/', runScripts: 'outside-only'});
    try {
        const network = dom.window.eval('(' + generated.hotelPrimitiveInjections.network.hilton.toString() + ')') as (...args: unknown[]) => unknown;
        assert.deepEqual(JSON.parse(JSON.stringify(network({action: 'read', key: 'missing', href: dom.window.location.href, expiresAt: Date.now() + 1000}))), {ok: false, code: 'stale-handle'});
        const document = dom.window.eval('(' + generated.hotelPrimitiveInjections.document.hilton.toString() + ')') as (...args: unknown[]) => {ok: unknown};
        const reply = document({operation: 'release', owner: 'o', document: {kind: 'document', id: 'd'}, href: dom.window.location.href, origin: 'https://www.hilton.com', deadline: Date.now() + 1000, params: {}, maxNodes: 10, maxRows: 10, maxBytes: 1000});
        assert.equal(typeof reply.ok, 'boolean');
    } finally { dom.window.close(); }
});

/** The observation-site inventory (Ruling 4 item 2): one table of exact pins,
 * each with its written justification, for every site the checker reports on
 * the real entries. The test asserts it equals the sites found, exactly, and the
 * strict default (no pins) refuses. Two pins are the accepted page-visible
 * residuals of the C1b-1-4 disposition option (A)
 * (scope-reports/C1b-1-4.disposition.md), and their justification cites it:
 * capture's Gigya getAccountInfo callback (own -> own2) and network's
 * XMLHttpRequest.prototype.send wrapper (text -> text2). C1b-4 and N10b inherit
 * the inventory and must keep it exact or shrink it. */
type InventoryPin = ObservationPin & {entry: Kind};
const inventory = (JSON.parse(fs.readFileSync(new URL('./hotel-connector-observation-inventory.json', import.meta.url), 'utf8')) as {pins: InventoryPin[]}).pins;
const pinsFor = (kind: Kind): ObservationPin[] => inventory.filter(pin => pin.entry === kind).map(({entry: _entry, ...pin}) => pin);
const siteOf = ({justification: _justification, ...site}: ObservationPin): ObservationSite => site;
const residualCitation = 'Accepted residual, C1b-1-4 disposition option (A) (scope-reports/C1b-1-4.disposition.md)';
const helperPattern = /\b__(?:name|defProp|export|toESM|require|commonJS|esm|copyProps|getOwnPropNames|publicField|async|spreadValues|objRest)\b|\brequire\(|\bmodule\.exports\b|\bexports\./;
const entries = (records: BundledInjection[], kind: Kind) => records.filter(r => r.kind === kind);
const probes = ['pin', 'href', 'same'] as const;
const probeBaselines: Record<InlineProbe, string[]> = {pin: ['location', 'window'], href: ['JSON', 'TextEncoder', 'location', 'top', 'window'], same: ['location', 'top', 'window']};

test('artifact harness: the production-option executor bundle supplies one recorded entry per kind, provider and world', t => {
    // Guard: build-hotel.mjs builds with exactly these options (no minify, no keepNames).
    const script = fs.readFileSync(path.join(packageDirectory, 'build-hotel.mjs'), 'utf8');
    assert.match(script, /fs\.writeFileSync\(path\.join\(output,name\),bundleHotelScript\(path\.join\(directory,source\)\)\.text\)/);
    assert.doesNotMatch(script, /minify|keepNames|mangle|drop|esbuild/);
    assert.deepEqual(productionBuildOptions, {bundle: true, platform: 'browser', format: 'iife', target: 'chrome120', logLevel: 'silent'});
    assert.deepEqual(hotelBuildOptions, productionBuildOptions);
    const records = bundledPrimitiveRecords;
    for (const r of records) t.diagnostic(`${r.kind} ${r.provider} ${r.world} ${r.path} name=${r.func.name} bytes=${r.bytes} sha256=${r.digest}`);
    const paths = (kind: Kind, provider: Provider) => records.filter(r => r.kind === kind && r.provider === provider).map(r => `${r.path}:${r.world}`);
    for (const provider of providers) {
        assert.deepEqual(paths('document', provider), ['documentForTab:ISOLATED', 'document.probe:ISOLATED', 'settle:ISOLATED'], provider);
        assert.deepEqual(paths('capture', provider), ['capture:MAIN'], provider);
        // Only Hilton registers an observe endpoint; the others are refused before any injection.
        assert.deepEqual(paths('network', provider), provider === 'hilton' ? ['network.observe:MAIN', 'settle:MAIN'] : [], provider);
        assert.ok(records.filter(r => r.kind === 'inline' && r.provider === provider).every(r => r.world === 'ISOLATED'));
    }
    for (const kind of kinds) {
        const funcs = new Set(entries(records, kind).map(r => r.func));
        assert.equal(funcs.size, 1, `${kind}: one bundled function for every provider until the split`);
        assert.equal(entries(records, kind)[0]!.func.name, legacy[kind][1], `${kind}: dispatch-visible name`);
        for (const provider of providers) assert.equal(bundledPrimitiveInjections[kind][provider], [...funcs][0]);
    }
    for (const probe of probes) {
        const observed = records.filter(r => r.kind === 'inline' && r.probe === probe);
        assert.deepEqual(observed.map(r => `${r.provider}:${r.path}:${r.world}`), providers.map(p => `${p}:${probe === 'pin' ? 'documentForTab' : 'url'}:ISOLATED`), probe);
        assert.equal(new Set(observed.map(r => r.func)).size, 1, `${probe}: one bundled probe`);
        assert.equal(bundledPrimitiveInjections.probes[probe], observed[0]!.func);
    }
    assert.deepEqual(records.filter(r => r.kind === 'inline' && !r.probe), [], 'every inline injection is classified');
});

/** Reviewed inline probe source in executor.ts, printed by esbuild (types stripped). */
function sourceProbes(): Record<InlineProbe, string> {
    const file = path.join(primitivesDirectory, 'executor.ts'), source = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
    const names: Record<InlineProbe, string> = {pin: 'documentPinProbe', href: 'currentHrefProbe', same: 'sameDocumentProbe'}, found: Partial<Record<InlineProbe, string>> = {};
    for (const statement of source.statements) if (ts.isVariableStatement(statement)) for (const d of statement.declarationList.declarations)
        for (const probe of probes) if (ts.isIdentifier(d.name) && d.name.text === names[probe] && d.initializer && ts.isArrowFunction(d.initializer))
            found[probe] = transformSync(d.initializer.getText(source), {loader: 'ts', target: 'chrome120'}).code.replace(/;\s*$/, '');
    assert.deepEqual(Object.keys(found).sort(), [...probes].sort());
    return found as Record<InlineProbe, string>;
}

test('bundled inline probes pass the equivalence and serialization checks against the reviewed executor source', () => {
    const texts = Object.fromEntries(probes.map(probe => [probe, bundledPrimitiveRecords.find(r => r.probe === probe)!.text])) as Record<InlineProbe, string>;
    const reference = sourceProbes(), analysis = analyzeIdentifiers(texts);
    const dom = new JSDOM('<p>public</p>', {url: 'https://www.marriott.com/search/findHotels.mi?x=1', runScripts: 'outside-only'});
    try {
        for (const probe of probes) {
            const equivalence = compareFunctionText(reference[probe], texts[probe]);
            assert.equal(equivalence.ok, true, `${probe}: ${equivalence.reason}`);
            assert.deepEqual(equivalence.sites, [], `${probe}: no observation site (formatting-only differences, nothing renamed)`);
            assert.deepEqual(analysis[probe]!.free, [], `${probe}: no free identifiers`);
            assert.deepEqual(analysis[probe]!.globals.filter(name => !probeBaselines[probe].includes(name)), [], `${probe}: no added global reference`);
            assert.deepEqual(analysis[probe]!.globals, probeBaselines[probe], `${probe}: global set pinned`);
            assert.doesNotMatch(texts[probe], helperPattern);
            assert.match(texts[probe], /^\([a-z]*\) => /, `${probe}: arrow entry`);
            assert.equal(vm.runInContext('(' + texts[probe] + ')', vm.createContext({})).toString(), texts[probe]);
        }
        Object.assign(dom.window, {TextEncoder}); // as the primitives fixture provides
        const run = (probe: InlineProbe) => dom.window.eval('(' + texts[probe] + ')') as (...args: unknown[]) => unknown;
        assert.equal(run('pin')(dom.window.location.href), true); assert.equal(run('pin')('https://www.marriott.com/other'), false);
        assert.equal(run('href')(), dom.window.location.href);
        assert.equal(run('same')(dom.window.location.href), true); assert.equal(run('same')('https://www.marriott.com/'), false);
    } finally { dom.window.close(); }
});

test('bundled entries pass the Ruling 4 equivalence and serialization checks on their own text', async () => {
    const texts = Object.fromEntries(kinds.map(kind => [kind, entries(bundledPrimitiveRecords, kind)[0]!.text])) as Record<Kind, string>;
    const analysis = analyzeIdentifiers(texts);
    const dom = new JSDOM('<p>public</p>', {url: 'https://www.hilton.com/en/', runScripts: 'outside-only'});
    try {
        for (const kind of kinds) {
            const text = texts[kind], reference = generated.hotelPrimitiveInjections[kind].hilton.toString(), pins = pinsFor(kind);
            assert.equal(sha256(reference), pinned[kind].digest, `${kind}: pins are described on the pinned reference text`);
            const equivalence = compareFunctionText(reference, text, {pins});
            assert.equal(equivalence.ok, true, `${kind}: ${equivalence.reason}`);
            assert.deepEqual(equivalence.sites, pins.map(siteOf), `${kind}: the inventory equals the observation sites exactly (no extra, no missing)`);
            const strict = compareFunctionText(reference, text);
            assert.equal(strict.ok, pins.length === 0, `${kind}: strict default (no pins) refuses every site`);
            if (pins.length) assert.match(strict.reason!, new RegExp(`^observability: ${pins.length} unpinned observation site`));
            for (const pin of pins) assert.ok(pin.justification.trim().length > 40, `${kind}: every pin carries a written justification: ${JSON.stringify(pin)}`);
            assert.ok(!equivalence.renames.some(r => allowedFree[kind].some(name => r.startsWith(name + '->'))), `${kind}: free identifiers are never renamed`);
            assert.deepEqual(analysis[kind]!.free, allowedFree[kind], `${kind}: approved free identifiers only`);
            assert.deepEqual(analysis[kind]!.globals.filter(name => !baselines[kind].includes(name)), [], `${kind}: no added global reference`);
            assert.doesNotMatch(text, helperPattern, `${kind}: no compiler helper or module closure`);
            assert.match(text, new RegExp(`^${kind === 'capture' ? 'async ' : ''}function ${legacy[kind][1]}\\(`), `${kind}: printed name and sync/async entry`);
            const copy = vm.runInContext('(' + text + ')', vm.createContext({}));
            assert.equal(copy.toString(), text); assert.equal(copy.name, legacy[kind][1]);
        }
        // Fresh page realm: evaluate only the bundled text and run it there.
        const run = (kind: Kind) => dom.window.eval('(' + texts[kind] + ')') as (...args: unknown[]) => unknown;
        const network = run('network')({action: 'read', key: 'missing', href: dom.window.location.href, expiresAt: Date.now() + 1000});
        assert.deepEqual(JSON.parse(JSON.stringify(network)), {ok: false, code: 'stale-handle'});
        const released = run('document')({operation: 'release', owner: 'o', document: {kind: 'document', id: 'd'}, href: dom.window.location.href, origin: 'https://www.hilton.com', deadline: Date.now() + 1000, params: {}, maxNodes: 10, maxRows: 10, maxBytes: 1000}) as {ok: unknown};
        assert.ok(!(released instanceof dom.window.Promise) && typeof released.ok === 'boolean', 'document entry is synchronous');
        const captured = run('capture')({href: 'https://www.ihg.com/', origin: 'https://www.ihg.com', deadline: Date.now() - 1, source: 'ihg.account'});
        assert.ok(captured instanceof dom.window.Promise, 'capture entry is async');
        assert.equal(((await captured) as {ok: unknown}).ok, false);
    } finally { dom.window.close(); }
});

test('the observation inventory is one exact table; only the two C1b-1-4 residuals cite that disposition', () => {
    assert.deepEqual([...new Set(inventory.map(pin => pin.entry))].sort(), ['capture', 'document', 'network']);
    const fields = ['entry', 'rule', 'chain', 'statement', 'subject', 'context', 'occurrence', 'justification'];
    for (const pin of inventory) assert.deepEqual(Object.keys(pin), fields, 'every pin is a full structural path plus its justification');
    const keys = inventory.map(pin => JSON.stringify(siteOf(pin)) + pin.entry);
    assert.equal(new Set(keys).size, keys.length, 'no duplicate pin');
    const residuals = inventory.filter(pin => pin.justification.startsWith(residualCitation)).map(pin => [pin.entry, pin.subject, pin.context]);
    assert.deepEqual(residuals, [
        ['capture', 'arrow callback', 'property callback of object / element 0 of array / argument 2 of Reflect.apply(…)'],
        ['network', 'binding wrappedSend', 'assigned (=) to XMLHttpRequest.prototype.send'],
    ]);
    assert.ok(inventory.every(pin => pin.justification.includes(residualCitation) === pin.justification.startsWith(residualCitation)));
});

test('builds with minify or keepNames fail the equivalence and serialization checks', async () => {
    for (const options of [{minify: true}, {keepNames: true}] as const) {
        const {records} = await observeBundledInjections(bundleExecutor(options));
        const failures = kinds.filter(kind => { const text = entries(records, kind)[0]!.text; return !compareFunctionText(generated.hotelPrimitiveInjections[kind].hilton.toString(), text).ok || helperPattern.test(text); });
        assert.deepEqual(failures, [...kinds], JSON.stringify(options));
    }
});

test('the equivalence checker accepts only formatting and scope-consistent local renaming', () => {
    const accepts = (reference: string, candidate: string, renames?: string[]) => { const r = compareFunctionText(reference, candidate); assert.equal(r.ok, true, `${candidate}: ${r.reason}`); if (renames) assert.deepEqual(r.renames, renames); };
    const rejects = (reference: string, candidate: string, reason: RegExp) => { const r = compareFunctionText(reference, candidate); assert.equal(r.ok, false, candidate); assert.match(r.reason!, reason, candidate); };
    const base = 'function f(a) {\n  const own = (v) => v.x;\n  return own(a) + 1;\n}';
    accepts(base, 'function f(a){const own=(v)=>v.x;return own(a)+1;}', []);
    // Token-level rewrites such as dropping arrow parameter parentheses are unclassified, not formatting.
    rejects(base, 'function f(a){const own=v=>v.x;return own(a)+1;}', /shape changed/);
    accepts(base, 'function f(a) {\n  const own2 = (v) => v.x;\n  return own2(a) + 1;\n}', ['own->own2']);
    accepts('function f(a) { return f(a - 1); }', 'function f2(a) { return f2(a - 1); }', ['f->f2']);
    accepts('function f() { const key = 1; return { key }; }', 'function f() { const key2 = 1; return { key: key2 }; }', ['key->key2']);
    accepts('function f(o) { const { key } = o; return key; }', 'function f(o) { const { key: key2 } = o; return key2; }', ['key->key2']);
    accepts('function f(o) { const [own] = o; return own; }', 'function f(o) { const [own2] = o; return own2; }', ['own->own2']);
    accepts('function f() { const text = 1, text2 = 2; return text + text2; }', 'function f() { const text2 = 1, text22 = 2; return text2 + text22; }', ['text->text2', 'text2->text22']);
    // Wrong binding / capture.
    rejects('function f() { const a = 1, b = 2; return a + b; }', 'function f() { const a = 1, b = 2; return a + a; }', /non-injective name renaming|inconsistent local binding/);
    rejects('function f() { const own = 1; return own + Object; }', 'function f() { const Object = 1; return Object + Object; }', /non-injective|binding class|inconsistent/);
    // Merging two names is refused even where scoping would make it harmless (conservative: esbuild never does it).
    rejects('function f(x) { { const x2 = 1; } return x; }', 'function f(x2) { { const x2 = 1; } return x2; }', /non-injective name renaming/);
    rejects('function f(x) { { const x2 = 1; return x; } }', 'function f(x2) { { const x2 = 1; return x2; } }', /non-injective name renaming|inconsistent local binding/);
    rejects('function f() { return APIGEE_ENDPOINT; }', 'function f() { return APIGEE_ENDPOINT2; }', /free\/global identifier renamed/);
    rejects('function f() { return window; }', 'function f() { return self; }', /free\/global identifier renamed/);
    rejects('function f(a) { const own = 1; return own; }', 'function f(a) { const own = 1; return a; }', /non-injective name renaming|inconsistent local binding|binding class/);
    // Property keys and literals.
    rejects('function f(o) { return o.a; }', 'function f(o) { return o.b; }', /property key/);
    rejects('function f() { return { a: 1 }; }', 'function f() { return { b: 1 }; }', /property key/);
    rejects('function f() { const a = 1; return { a }; }', 'function f() { const a2 = 1; return { a2 }; }', /shorthand key renamed/);
    rejects('function f() { const a = 1; return { a }; }', 'function f() { const a2 = 1; return { b: a2 }; }', /shorthand key changed/);
    rejects('function f(o) { const { a } = o; return a; }', 'function f(o) { const { b: a2 } = o; return a2; }', /binding shorthand key changed/);
    rejects('function f() { return "x"; }', 'function f() { return "y"; }', /literal changed/);
    rejects('function f() { return 1; }', 'function f() { return 2; }', /literal changed/);
    rejects('function f(a) { return /a/.test(a); }', 'function f(a) { return /b/.test(a); }', /literal changed/);
    // Operators, effect order, receivers, async boundaries.
    rejects('function f(a, b) { return a + b; }', 'function f(a, b) { return a - b; }', /syntax/);
    rejects('function f(a, b) { a(); b(); }', 'function f(a, b) { b(); a(); }', /non-injective name renaming|inconsistent local binding/);
    rejects('function f(o) { return o.m(); }', 'function f(o) { return (0, o.m)(); }', /syntax|shape/);
    rejects('async function f(p) { return await p; }', 'async function f(p) { return p; }', /syntax|shape/);
    rejects('async function f(p) { return p; }', 'function f(p) { return p; }', /shape|syntax/);
    // Added globals and external helpers.
    rejects('function f(a) { return a; }', 'function f(a) { return Object.freeze(a); }', /syntax|shape/);
    rejects('function f(a) { return a; }', 'function f(a) { return __name(a, "a"); }', /syntax|shape/);
    rejects('function f() { const g = () => 1; return g; }', 'function f() { const g = __name(() => 1, "g"); return g; }', /syntax|shape/);
    // Review C1b-1 (131a934) reproducers: binder-unsound constructs are refused, not guessed.
    rejects('function f() { try { throw 1; } catch (a) { var b = 2; } return b; }', 'function f() { try { throw 1; } catch (a) { var a = 2; } return a; }', /var redeclares a catch parameter/);
    rejects('function f() { try { throw 1; } catch (a) { var a = 2; } return a; }', 'function f() { try { throw 1; } catch (a) { var a = 2; } return a; }', /var redeclares a catch parameter/);
    rejects('function f() { var a; return a; }', 'function f() { var arguments; return arguments; }', /binding named arguments|arguments\/eval/);
    rejects('function f() { return arguments; }', 'function f() { return arguments2; }', /arguments\/eval|free\/global|binding class/);
    rejects('function f() { var a = 1; return a; }', 'function f() { var eval = 1; return eval; }', /binding named eval|arguments\/eval|eval reference|invalid program/);
    rejects('function f(o) { var a = 1; with (o) { return a; } }', 'function f(o) { var b = 1; with (o) { return b; } }', /with statement/);
    rejects('function f() { var a = 1; return eval("a"); }', 'function f() { var b = 1; return eval("a"); }', /eval reference/);
    // Review 2 (7406c3f) reproducers.
    rejects('function f(a = () => a) { function b() { return 2; } return a() === a; }', 'function f(a = () => a) { function a() { return 2; } return a() === a; }', /non-injective name renaming|parameter redeclared in the body/);
    // Same reproducer with the reference itself redeclaring: refused by the environment guard alone.
    rejects('function f(a = () => a) { function a() { return 2; } return a() === a; }', 'function f(b = () => b) { function b() { return 2; } return b() === b; }', /parameter redeclared in the body/);
    rejects('function f() { const a = 1; return (eval)("typeof a"); }', 'function f() { const b = 1; return (eval)("typeof a"); }', /eval reference/);
    rejects('function f() { const a = 1; return (((eval)))("typeof a"); }', 'function f() { const b = 1; return (((eval)))("typeof a"); }', /eval reference/);
    rejects('function f() { const a = 1; return (0, eval)("typeof a"); }', 'function f() { const b = 1; return (0, eval)("typeof a"); }', /eval reference/);
    rejects('function f() { const a = 1, e = eval; return e("1"); }', 'function f() { const b = 1, e = eval; return e("1"); }', /eval reference/);
    // Own adversarial pairs: any rename that merges two names is refused, whatever the scope structure.
    rejects('function f() { const a = 1; function g() { const b = 2; return a + b; } return g(); }', 'function f() { const a = 1; function g() { const a = 2; return a + a; } return g(); }', /non-injective name renaming/);
    rejects('function f() { class A { m() { return B; } } const B = 1; return new A().m(); }', 'function f() { class A { m() { return A; } } const A2 = 1; return new A().m(); }', /non-injective|inconsistent|binding/);
    rejects('function f() { const g = function h() { return k; }; const k = 1; return g(); }', 'function f() { const g = function h() { return h; }; const h2 = 1; return g(); }', /non-injective|inconsistent|binding/);
    rejects('function f() { const e = 1; try { throw 2; } catch (c) { return e; } }', 'function f() { const e = 1; try { throw 2; } catch (e) { return e; } }', /non-injective name renaming/);
    rejects('function f() { const fs = []; for (let i = 0; i < 2; i++) { const j = i * 10; fs.push(() => i + j); } return fs; }', 'function f() { const fs = []; for (let i = 0; i < 2; i++) { const i2 = i * 10; fs.push(() => i + i); } return fs; }', /non-injective|inconsistent/);
    rejects('function f(a) { return function (b) { return a + b; }; }', 'function f(a) { return function (a) { return a + a; }; }', /non-injective name renaming/);
    rejects('function f(a = () => a) { var a = 1; return a; }', 'function f(b = () => b) { var b = 1; return b; }', /parameter redeclared in the body/);
    // Simultaneous injective renaming (esbuild chains such as text->text2, text2->text22) stays accepted; strict freshness refuses it.
    accepts('function f() { const text = 1, text2 = 2; return text - text2; }', 'function f() { const text2 = 1, text22 = 2; return text2 - text22; }', ['text->text2', 'text2->text22']);
    accepts('function f(a, b) { return a - b; }', 'function f(b, a) { return b - a; }', ['a->b', 'b->a']);
    assert.match(compareFunctionText('function f() { const text = 1, text2 = 2; return text - text2; }', 'function f() { const text2 = 1, text22 = 2; return text2 - text22; }', {fresh: true}).reason!, /not fresh: text->text2, text2->text22/);
    assert.equal(compareFunctionText('function f() { const own = 1; return own; }', 'function f() { const own2 = 1; return own2; }', {fresh: true}).ok, true);
    rejects('function f() { { function g() { return 1; } } return g; }', 'function f() { { function g2() { return 1; } } return g2; }', /block-level function declaration/);
    // {__proto__} (own property) vs {__proto__: v} (sets the prototype), both directions, and destructuring.
    rejects('function f(x) { const __proto__ = x; return { __proto__ }; }', 'function f(x) { const p = x; return { __proto__: p }; }', /__proto__/);
    rejects('function f(x) { const p = x; return { __proto__: p }; }', 'function f(x) { const __proto__ = x; return { __proto__ }; }', /__proto__/);
    rejects('function f(o) { const { __proto__ } = o; return __proto__; }', 'function f(o) { const { __proto__: p } = o; return p; }', /__proto__/);
    rejects('function f(x) { return { __proto__: x }; }', 'function f(x) { return { "__proto__": x }; }', /syntax|literal|key/);
    rejects('function f(x) { return { __proto__: x }; }', 'function f(x) { return { ["__proto__"]: x }; }', /syntax|shape/);
    // Unsupported syntax or shape.
    rejects('function f() { return 1; }', 'function f() { return 1; ', /unsupported syntax/);
    rejects('function f() { return 1; }', '1 + 1', /unsupported syntax|not a single function/);
});

test('observability: the checker refuses by default and accepts a site only through an exact pin', () => {
    /** A real counterexample: the two texts produce different fresh-realm results. */
    const observable = (reference: string, candidate: string, args: unknown[]) => {
        const run = (text: string) => { try { return JSON.stringify(vm.runInNewContext(`(${text})`)(...args)); } catch (error) { return 'throws ' + String((error as Error)?.message); } };
        assert.notEqual(run(reference), run(candidate), `${candidate}: the pair is observably different`);
    };
    /** Refused with at least one unpinned observation site (and optionally a specific site). */
    const refused = (reference: string, candidate: string, {args, differs = true, site}: {args?: unknown[]; differs?: boolean; site?: RegExp} = {}) => {
        if (differs) observable(reference, candidate, args ?? []);
        const r = compareFunctionText(reference, candidate);
        assert.equal(r.ok, false, candidate);
        assert.match(r.reason!, /^observability: \d+ unpinned observation site/, candidate);
        if (site) assert.ok(r.sites!.some(s => site.test(`${s.rule} ${s.subject} | ${s.context}`)), `${candidate}: expected site ${site} in ${JSON.stringify(r.sites)}`);
        return r;
    };
    const accepted = (reference: string, candidate: string) => { const r = compareFunctionText(reference, candidate); assert.equal(r.ok, true, `${candidate}: ${r.reason}`); assert.deepEqual(r.sites, []); };
    const pair = (text: string, from = 'own', to = 'own2'): [string, string] => [text, text.replace(new RegExp(`\\b${from}\\b`, 'g'), to)];

    // Verdict 3 (b01e3c1), findings 1-5: each is refused with an unpinned site.
    refused(...pair('function f() { const a = () => 1; return Object.getOwnPropertyDescriptor(a, "name").value; }', 'a', 'b'), {site: /^reference binding a \| argument 0 of Object\.getOwnPropertyDescriptor/});
    refused(...pair('function f() { const a = () => 1; return Reflect.apply(Function.prototype.toString, a, []); }', 'a', 'b'), {differs: false, site: /^reference binding a \| argument 1 of Reflect\.apply/});
    refused(...pair('function f() { const a = () => 1; const o = { ["m"]: (h) => h.name }; return o.m(a); }', 'a', 'b'), {site: /^reference binding a \| argument 0 of o\.m/});
    refused(...pair('function f() { const a = () => 1; const o = { k: a, m() { return this.k.name; } }; return o.m(); }', 'a', 'b'), {site: /^reflection this \|/});
    refused(...pair('function f() { class A { constructor() { this.n = this.constructor.name; } } return new A().n; }', 'A', 'B'), {site: /^reflection \.constructor \|/});
    refused(...pair('function f() { class A { constructor() { this.n = new.target.name; } } return new A().n; }', 'A', 'B'), {site: /^reflection new\.target \|/});
    refused('function f() { const a = () => a(); return a == "() => a()"; }', 'function f() { const b = () => b(); return b == "() => a()"; }', {site: /^reflection == \|/});
    refused('function f() { const a = null; try { a(); } catch (e) { return e.message === "a is not a function"; } }', 'function f() { const b = null; try { b(); } catch (e) { return e.message === "a is not a function"; } }', {site: /^error-text \.message \|/});
    refused(...pair('function f() { const a = 1; return f.toString(); }', 'a', 'b'), {site: /^reference binding f \| property \.toString/});
    refused('function f() { const g = () => 1; return g.toString(); }', 'function f() { const g = () =>  1; return g.toString(); }', {site: /^reference binding g \| property \.toString/});
    // Verdict 3 finding 6: an unrelated local observer does not match the real capture pin.
    const capturePin = inventory.find(pin => pin.entry === 'capture' && pin.subject === 'arrow callback')!;
    const attack = pair('function f() { const own = () => 1; let called = false, callback; const reader = { read(o) { return o.callback.toString(); } }; return reader.read({ callback: (raw) => { if (called) return; called = true; callback = "fulfilled"; return own(); } }); }');
    observable(...attack, []);
    const attacked = compareFunctionText(...attack, {pins: [siteOf(capturePin)]});
    assert.equal(attacked.ok, false); assert.match(attacked.reason!, /^observability: 1 unpinned observation site/);
    assert.deepEqual(attacked.sites!.map(s => [s.chain, s.subject, s.context]), [['f', 'arrow callback', 'property callback of object / argument 0 of reader.read(…)']]);
    // Only the exact pin of a site accepts it: a truncated statement or any other changed field does not.
    const [own] = attacked.sites!;
    assert.equal(compareFunctionText(...attack, {pins: [own!]}).ok, true, 'the exact pin of the attack site would accept it');
    for (const inexact of [{...own!, statement: own!.statement.slice(0, 60)}, {...own!, chain: 'g'}, {...own!, context: 'property callback of object'}, {...own!, occurrence: 2}, {...own!, subject: 'arrow#1'}, {...own!, rule: 'reflection' as const}])
        assert.match(compareFunctionText(...attack, {pins: [inexact]}).reason!, /^observability: 1 unpinned observation site/);
    assert.match(compareFunctionText(...attack, {pins: [own!, own!]}).reason!, /pin\(s\) match no single site/, 'a duplicate pin fails');
    assert.match(compareFunctionText(...attack, {pins: [own!, siteOf(capturePin)]}).reason!, /pin\(s\) match no single site/, 'an extra pin fails');

    // C1b-1-3 disposition reproducers: names, source text and engine/stack text.
    const named = (body: string) => pair(`function f(x) { const own = () => 1; ${body} }`);
    for (const body of ['return own.name;', 'return own["name"];', 'return String(own);', 'return `${own}`;', 'return own + "";', 'return own.toString();', 'return own;', 'return [own];',
        'const g = (h) => h.name; return g(own);', 'const o = { m: (h) => h.name }; return o.m(own);', 'const g = own; return g.name;', 'return typeof own + own;', 'const { name } = own; return name;', 'return (x ? own : null).name;'])
        refused(...named(body), {differs: false});
    refused(...pair('function f() { function own() {} return own.name; }'), {site: /binding own \| property \.name/});
    refused(...pair('function f() { class own {} return own.name; }'), {site: /binding own \| property \.name/});
    refused(...pair('function f() { const h = function own() { return 1; }; return h.name; }'), {site: /binding h \| property \.name/});
    refused(...pair('function f() { let own; own = () => 1; return own.name; }'), {site: /binding own \| property \.name/});
    refused('function f({ own = () => 1 }) { return own.name; }', 'function f({ own: own2 = () => 1 }) { return own2.name; }', {args: [{}], site: /binding own \| property \.name/});
    refused(...named('try { own(); null.x; } catch (e) { return e.stack; }'), {differs: false, site: /^error-text \.stack/});
    refused(...pair('function f() { const own = function () { return arguments.callee.name; }; return own(); }'), {site: /^reflection arguments \|/});
    refused(...named('return Error.captureStackTrace;'), {differs: false, site: /^reflection \.captureStackTrace/});
    refused(...named('const prepareStackTrace = (e, frames) => frames; return prepareStackTrace;'), {differs: false, site: /^reflection prepareStackTrace/});
    refused(...named('return Error["prepareStackTrace"];'), {differs: false, site: /^reflection \.prepareStackTrace/});
    refused(...pair('function f() { const own = null; try { own(); } catch (e) { return String(e); } }'), {site: /^error-text caught e \| argument 0 of String/});
    refused(...pair('function f(x) { const own = null; try { own(); } catch (e) { return `${x || e}`; } }'), {site: /^error-text caught e \| right operand of \|\|/});
    refused(...pair('function f() { const own = null; return Promise.resolve().then(() => own()).catch((e) => `${e}`); }'), {differs: false, site: /^error-text caught e \| substitution 0 of template/});
    // Implicit routes the rules must also close: sloppy caller, fresh stack text, try blocks without a renamed name, errors passed on, instances, members.
    refused(...pair('function f() { const own = () => g(); function g() { return g.caller; } return own().name; }'), {site: /^reflection \.caller/});
    refused(...pair('function f() { const own = () => g(); function g() { return Reflect.get(g, "caller"); } return own().name; }'), {site: /^reflection "caller" literal/});
    refused(...pair('function f(k) { const own = () => g(); function g() { return h(g); } function h(fn) { return fn[k]; } return own().name; }'), {args: ['caller'], site: /^reflection binding g \(function keyword: exposes caller\/arguments\) \| argument 0 of h/});
    refused(...pair('function f() { const own = () => new Error("x").stack.split("\\n")[1].trim().split(" ")[1]; return own(); }'), {site: /^error-text \.stack/});
    refused(...pair('function f(k) { const own = () => { const e = new Error("x"); return String(e[k]).split("\\n")[1].trim().split(" ")[1]; }; return own(); }'), {args: ['stack'], site: /^error-text constructed-error alias e \| element \[k\]/});
    refused(...pair('function f(k) { const own = () => { const e = new window.Error("x"); return String(e[k]).split("\\n")[1].trim().split(" ")[1]; }; return own(); }'), {differs: false, args: ['stack'], site: /^error-text constructed-error alias e \| element \[k\]/});
    refused(...pair('function f(k) { const own = () => { const e = Reflect.construct(Error, ["x"]); return String(e[k]).split("\\n")[1].trim().split(" ")[1]; }; return own(); }'), {args: ['stack'], site: /^error-text constructed-error alias e \| element \[k\]/});
    refused(...pair('function f() { const own = null; const g = () => own(); try { g(); } catch (e) { return e.message; } }'), {site: /^error-text \.message/});
    refused(...pair('function f() { const own = null; const fail = (x) => String(x); try { own(); } catch (e) { return fail(e); } }'), {site: /^error-text caught e \| argument 0 of fail/});
    refused(...pair('function f() { try { own; } catch (e) { return `${e}`; } const own = 1; }'), {site: /^error-text caught e \|/});
    refused(...pair('function f(k) { const own = 1; class A { constructor() { own; } } const a = new A(); return a[k].toString(); }'), {args: ['constructor'], site: /^reference binding a \| element \[k\]/});
    refused(...pair('function f() { const own = 1; const o = { m() { return own; } }; return o.m.toString(); }'), {site: /^reference method m \|/});
    refused(...pair('function f() { const own = 1; const o = { get x() { return own; } }; return Object.getOwnPropertyDescriptor(o, "x").get.toString(); }'), {site: /^reference getter get x \|/});
    refused(...pair('async function f() { const own = null; const [r] = await Promise.allSettled([(async () => own())()]); return String(r.reason); }'), {differs: false, site: /^error-text allSettled/});
    refused(...pair('function f() { const own = null; return Promise.resolve().then(() => own()).then(null, (e) => e.message); }'), {differs: false, site: /^error-text \.message/});
    refused(...pair('function f(h) { const own = null; return Promise.resolve().then(() => own()).catch(h); }'), {differs: false, site: /^error-text rejection handler/});
    refused(...pair('function f() { const own = () => 1; addEventListener("error", (event) => event.message); return own(); }'), {differs: false, site: /^error-text error event/});
    // Rule 3: inside a tainted body, == and != are sites even against null.
    refused(...pair('function f(v) { const own = () => 1; return own() && v == null; }'), {differs: false, site: /^reflection == \| v == null/});

    // Former heuristic "safe" contexts are sites now; only their exact pins accept them.
    for (const body of ['return own() + [1].map(own).length;', 'const values = { k: own }; return values.k();',
        'try { own(); } catch (e) { if (e instanceof Error && e.message === "oversized") return 1; throw e; }',
        'try { own(); } catch (e) { return typeof e === "string" && ["a", "b"].includes(e) ? e : "internal"; }']) {
        const texts = named(body), strict = refused(...texts, {differs: false});
        assert.equal(compareFunctionText(...texts, {pins: strict.sites!}).ok, true, `${body}: accepted only with its exact pins`);
    }
    // Allowed without a pin: direct and optional calls, plain aliases, ===/!== against an identifier or
    // literal, overwriting, reflection-free construction, caught errors compared, typeof, instanceof or rethrown.
    accepted(...pair('function f(a) { const own = (v) => v.x; return own(a) + (own?.(a) ?? 0); }'));
    accepted(...pair('function f() { const own = () => 1; const g = own; let h; h = own; return g() + h() + (g === own ? 1 : 0) + (h !== undefined ? 1 : 0); }'));
    accepted(...pair('function f() { let own = () => 1; own = () => 2; return own(); }'));
    accepted(...pair('function f() { const own = 1; function C() { own; } new C(); return 1; }'));
    accepted(...pair('function f() { const own = () => { throw "x"; }; try { own(); } catch (e) { if (e === "x" || typeof e === "number" || e instanceof Error) return 1; throw e; } }'));
    accepted('function f() {\n  const own = () => 1;\n  return own();\n}', 'function f() { const own = () => 1; return own(); }');
});

test('acceptance fixtures execute the bundled text through the executor injection path, selected by binding provider and world', async t => {
    const marriott = primitiveFixture({href: 'https://www.marriott.com/', html: ''}); t.after(marriott.close);
    assert.equal((marriott.primitive as unknown as {injections: PrimitiveInjections}).injections, bundledPrimitiveInjections, 'fixture injects the bundled entries');
    const record = (f: typeof marriott) => {
        const calls: {func: (...args: any[]) => unknown; world: string | undefined}[] = [], original = f.api.scripting.executeScript;
        f.api.scripting.executeScript = (async (script: any) => { calls.push({func: script.func, world: script.world}); return original(script); }) as typeof original;
        return calls;
    };
    const marriottCalls = record(marriott);
    const document = await marriott.pin();
    marriott.win.fetch = async () => new Response(JSON.stringify({authenticated: false}), {headers: {'content-type': 'application/json'}});
    await marriott.execute('fetch.read', {document, endpoint: 'marriott.session', input: {}, salt}).catch(() => undefined);
    assert.equal(await marriott.primitive.settle(marriott.context.owner, Date.now() + 1000), true);
    const bundledSet = new Set<unknown>([...kinds.flatMap(kind => providers.map(p => bundledPrimitiveInjections[kind][p])), ...probes.map(probe => bundledPrimitiveInjections.probes[probe])]);
    const generatedSet = new Set<unknown>(kinds.flatMap(kind => providers.map(p => generated.hotelPrimitiveInjections[kind][p])));
    const fresh = (fn: (...args: any[]) => unknown) => vm.runInContext('(' + fn.toString() + ')', vm.createContext({}));
    const copies = {...Object.fromEntries(kinds.map(kind => [kind, Object.freeze(Object.fromEntries(providers.map(p => [p, fresh(bundledPrimitiveInjections[kind][p])])))])),
        probes: Object.freeze(Object.fromEntries(probes.map(probe => [probe, fresh(bundledPrimitiveInjections.probes[probe])])))} as unknown as PrimitiveInjections;
    const copySet = new Set<unknown>([...kinds.flatMap(kind => providers.map(p => copies[kind][p])), ...probes.map(probe => copies.probes[probe])]);
    const probeSet = new Set<unknown>(probes.flatMap(probe => [bundledPrimitiveInjections.probes[probe], copies.probes[probe]]));
    const named = (calls: typeof marriottCalls) => calls.filter(c => (bundledSet.has(c.func) || copySet.has(c.func)) && !probeSet.has(c.func));
    assert.deepEqual(named(marriottCalls).map(c => [c.func, c.world]), [
        [bundledPrimitiveInjections.document.marriott, 'ISOLATED'], [bundledPrimitiveInjections.capture.marriott, 'MAIN'], [bundledPrimitiveInjections.document.marriott, 'ISOLATED']]);
    const recordedTexts = new Set(bundledPrimitiveRecords.map(r => r.text));
    for (const call of marriottCalls) {
        assert.ok(!generatedSet.has(call.func), 'no generated-source substitution');
        assert.doesNotMatch(call.func.toString(), /__name/);
        assert.ok(bundledSet.has(call.func), 'every injection, inline probes included, is an observed bundled entry');
        assert.ok(recordedTexts.has(call.func.toString()), 'injected text is the recorded bundled text');
        if (probeSet.has(call.func)) assert.equal(call.world, 'ISOLATED', 'inline probes are ISOLATED');
    }
    assert.equal(marriottCalls.filter(c => c.func === bundledPrimitiveInjections.probes.pin).length, 1, 'pinning probe is the bundled one');

    // Constructor injection: distinct per-provider copies of the bundled text; each binding selects its own provider's.
    for (const [provider, href] of [['hilton', 'https://www.hilton.com/en/hilton-honors/login/'], ['ihg', 'https://www.ihg.com/hotels/us/en/reservation']] as const) {
        const f = primitiveFixture({href, provider, html: ''}); t.after(f.close);
        const calls = record(f), primitive = new HotelPrimitives(f.api, {resolve: async () => 5}, primitiveCapabilities, copies);
        const pinned = await primitive.documentForTab(f.tab, f.context);
        if (provider === 'hilton') {
            f.win.fetch = async () => new Response('{}', {headers: {'content-type': 'application/json'}});
            const execute = (method: string, params: unknown) => primitive.execute({...f.command('network.observe', {} as any), method, params} as any, f.context) as Promise<any>;
            const observed = await execute('network.observe', {document: pinned, endpoint: 'hilton.login-observer', durationMs: 2000});
            await execute('network.stop', {observer: observed.observer});
        }
        assert.equal(await primitive.settle(f.context.owner, Date.now() + 1000), true);
        const expected = provider === 'hilton'
            ? [[copies.document.hilton, 'ISOLATED'], [copies.network.hilton, 'MAIN'], [copies.network.hilton, 'MAIN'], [copies.document.hilton, 'ISOLATED']]
            : [[copies.document.ihg, 'ISOLATED'], [copies.document.ihg, 'ISOLATED']];
        assert.deepEqual(named(calls).map(c => [c.func, c.world]), expected, provider);
        assert.ok(calls.every(c => copySet.has(c.func)), `${provider}: every injection comes from the injected map`);
    }
    assert.throws(() => new HotelPrimitives(marriott.api, {resolve: async () => 5}, primitiveCapabilities, {...copies, capture: {hilton: copies.capture.hilton}} as unknown as PrimitiveInjections), /missing capture injection/);
});

test('composed entries keep unique printed names, restore the legacy .name in the worker realm only, and re-enter themselves in a fresh realm', async () => {
    const part = (contents: string, name: string) => ({source: {contents, resolveDir: primitivesDirectory}, export: name});
    const core = part("export function toyCore(request: {again?: boolean}, afterFocus: boolean, provider: () => {id: string}, self: (request: unknown, afterFocus: boolean) => unknown): unknown {\n  if (request.again && !afterFocus) return self({}, true);\n  return {provider: provider().id, afterFocus};\n}", 'toyCore');
    const provider = (id: string) => part(`export function toyProvider() { return {id: ${JSON.stringify(id)}}; }`, 'toyProvider');
    const composed = (id: string) => ({core, provider: provider(id), params: 'request, afterFocus = false', args: 'request, afterFocus'});
    const toy: Record<string, KindSpec> = {toy: {legacyName: 'hotelToyPrimitive', world: 'ISOLATED', type: {module: '../document-page.js', export: 'hotelDocumentPrimitive'}, freeAllowlist: [], globals: [],
        entries: {hotelToyPrimitiveMarriott: composed('marriott'), hotelToyPrimitiveIhg: composed('ihg')},
        providers: {hilton: 'hotelToyPrimitiveIhg', ihg: 'hotelToyPrimitiveIhg', marriott: 'hotelToyPrimitiveMarriott'}}};
    const result = generate({kinds: toy});
    const module = await import('data:text/javascript,' + encodeURIComponent(result.files['injections.mjs'])) as {hotelPrimitiveInjections: Record<string, Record<Provider, (...args: unknown[]) => unknown>>};
    const marriott = module.hotelPrimitiveInjections.toy!.marriott, ihg = module.hotelPrimitiveInjections.toy!.ihg;
    assert.equal(marriott.name, 'hotelToyPrimitive'); assert.equal(ihg.name, 'hotelToyPrimitive');
    assert.match(marriott.toString(), /^function hotelToyPrimitiveMarriott\(request, afterFocus = false\) \{/); assert.doesNotMatch(marriott.toString(), /hotelToyPrimitiveMarriott2|defineProperty|__name/);
    assert.equal(marriott.toString(), result.entries.hotelToyPrimitiveMarriott!.text);
    const fresh = vm.runInContext('(' + marriott.toString() + ')', vm.createContext({})) as (...args: unknown[]) => unknown;
    assert.equal(fresh.name, 'hotelToyPrimitiveMarriott', 'page realm sees only the printed name');
    assert.deepEqual(JSON.parse(JSON.stringify(fresh({again: true}))), {provider: 'marriott', afterFocus: true});
    assert.deepEqual(JSON.parse(JSON.stringify(vm.runInContext('(' + ihg.toString() + ')', vm.createContext({}))({}))), {provider: 'ihg', afterFocus: false});
    assert.throws(() => generate({kinds: {...toy, other: {...toy.toy!, entries: {hotelToyPrimitiveIhg: composed('ihg')}}}}), (error: unknown) => error instanceof GenerationError && error.rule === 'duplicate entry name');
});
