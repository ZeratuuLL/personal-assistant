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
import {transformSync} from 'esbuild';
import {compareFunctionText} from './fixtures/hotel-function-equivalence.js';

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

/** Accepted residuals, C1b-1-4 disposition option (A) (scope-reports/C1b-1-4.disposition.md):
 * exactly two MAIN-world functions whose source differs by a renamed local and
 * that our code hands to page script, so page script could read their source.
 * capture: the Gigya getAccountInfo callback (own -> own2); network: the
 * XMLHttpRequest.prototype.send wrapper (text -> text2). No data flows through
 * the names. The inventory is asserted exactly, so any new exposure fails, and
 * the strict checker default (no pins) still refuses both. */
const pageExposedEscapes: Record<Kind, string[]> = {
    document: [],
    capture: ['text-changed function PropertyAssignment: callback: (raw) => { if (called) return; called = true; callback = "fulf'],
    network: ['tainted binding BinaryExpression: XMLHttpRequest.prototype.send = wrappedSend'],
};
const helperPattern = /\b__(?:name|defProp|export|toESM|require|commonJS|esm|copyProps|getOwnPropNames|publicField|async|spreadValues|objRest)\b|\brequire\(|\bmodule\.exports\b|\bexports\./;
const entries = (records: BundledInjection[], kind: Kind) => records.filter(r => r.kind === kind);
const probes = ['pin', 'href', 'same'] as const;
const probeBaselines: Record<InlineProbe, string[]> = {pin: ['location', 'window'], href: ['JSON', 'TextEncoder', 'location', 'top', 'window'], same: ['location', 'top', 'window']};

test('artifact harness: the production-option executor bundle supplies one recorded entry per kind, provider and world', t => {
    // Guard: build-hotel.mjs builds with exactly these options (no minify, no keepNames).
    const script = fs.readFileSync(path.join(packageDirectory, 'build-hotel.mjs'), 'utf8');
    assert.match(script, /await build\(\{entryPoints:\[path\.join\(directory,source\)\],outfile:path\.join\(output,name\),bundle:true,platform:'browser',format:'iife',target:'chrome120',logLevel:'silent'\}\)/);
    assert.doesNotMatch(script, /minify|keepNames|mangle|drop/);
    assert.deepEqual(productionBuildOptions, {bundle: true, platform: 'browser', format: 'iife', target: 'chrome120', logLevel: 'silent'});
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
            const text = texts[kind], reference = generated.hotelPrimitiveInjections[kind].hilton.toString();
            const equivalence = compareFunctionText(reference, text, {escapes: pageExposedEscapes[kind]});
            assert.equal(equivalence.ok, true, `${kind}: ${equivalence.reason}`);
            assert.deepEqual(equivalence.escapes, pageExposedEscapes[kind], `${kind}: exact escape inventory`);
            assert.equal(compareFunctionText(reference, text).ok, pageExposedEscapes[kind].length === 0, `${kind}: strict default refuses any escape`);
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
    // C1b-1-3 disposition: renaming must not be observable through function/class names, source text or engine/stack text.
    const named = (body: string, own = 'own') => `function f(x) { const ${own} = () => 1; ${body.replaceAll('OWN', own)} }`;
    rejects(named('return OWN.name;'), named('return OWN.name;', 'own2'), /name observability/);
    rejects(named('return OWN["name"];'), named('return OWN["name"];', 'own2'), /name observability/);
    rejects(named('return String(OWN);'), named('return String(OWN);', 'own2'), /name observability/);
    rejects(named('return `${OWN}`;'), named('return `${OWN}`;', 'own2'), /name observability/);
    rejects(named('return OWN + "";'), named('return OWN + "";', 'own2'), /name observability/);
    rejects(named('return OWN.toString();'), named('return OWN.toString();', 'own2'), /name observability/);
    rejects(named('return OWN;'), named('return OWN;', 'own2'), /name observability/);
    rejects(named('return [OWN];'), named('return [OWN];', 'own2'), /name observability/);
    rejects(named('const g = (h) => h.name; return g(OWN);'), named('const g = (h) => h.name; return g(OWN);', 'own2'), /name observability/);
    rejects(named('const o = { m: (h) => h.name }; return o.m(OWN);'), named('const o = { m: (h) => h.name }; return o.m(OWN);', 'own2'), /name observability/);
    rejects(named('const g = OWN; return g.name;'), named('const g = OWN; return g.name;', 'own2'), /renamed\/text-changed function g/);
    rejects('function f() { function g() {} return g.name; }', 'function f() { function g2() {} return g2.name; }', /name observability/);
    rejects('function f() { class A {} return A.name; }', 'function f() { class A2 {} return A2.name; }', /name observability/);
    rejects('function f() { const h = function g() { return 1; }; return h.name; }', 'function f() { const h = function g2() { return 1; }; return h.name; }', /name observability/);
    rejects('function f() { let own; own = () => 1; return own.name; }', 'function f() { let own2; own2 = () => 1; return own2.name; }', /name observability/);
    rejects('function f({ own = () => 1 }) { return own.name; }', 'function f({ own: own2 = () => 1 }) { return own2.name; }', /name observability/);
    rejects(named('try { OWN(); null.x; } catch (e) { return e.stack; }'), named('try { OWN(); null.x; } catch (e) { return e.stack; }', 'own2'), /stack introspection/);
    rejects(named('return arguments.callee.name;'), named('return arguments.callee.name;', 'own2'), /callee introspection/);
    rejects(named('return Error.captureStackTrace;'), named('return Error.captureStackTrace;', 'own2'), /stack introspection/);
    rejects(named('try { OWN(); } catch (e) { return String(e); }'), named('try { OWN(); } catch (e) { return String(e); }', 'own2'), /caught error e may expose engine text/);
    rejects(named('try { OWN(); } catch (e) { return e.message; }'), named('try { OWN(); } catch (e) { return e.message; }', 'own2'), /caught error/);
    rejects(named('try { OWN(); } catch (e) { return x || e; }'), named('try { OWN(); } catch (e) { return x || e; }', 'own2'), /caught error/);
    rejects(named('return Promise.resolve().then(OWN).catch((e) => `${e}`);'), named('return Promise.resolve().then(OWN).catch((e) => `${e}`);', 'own2'), /caught error/);
    // Escapes out of the text's own analysis are refused unless pinned.
    rejects(named('window.fetch = OWN;'), named('window.fetch = OWN;', 'own2'), /unpinned escape tainted binding/);
    rejects(named('XMLHttpRequest.prototype.send = function () { return OWN(); };'), named('XMLHttpRequest.prototype.send = function () { return OWN(); };', 'own2'), /unpinned escape text-changed function/);
    rejects(named('return gigya.accounts.getAccountInfo({ callback: () => OWN() });'), named('return gigya.accounts.getAccountInfo({ callback: () => OWN() });', 'own2'), /unpinned escape text-changed function/);
    rejects(named('const o = { k: OWN }; return Object.keys(o).length + o.k.name;'), named('const o = { k: OWN }; return Object.keys(o).length + o.k.name;', 'own2'), /unpinned escape/);
    const pinned = compareFunctionText(named('window.fetch = OWN;'), named('window.fetch = OWN;', 'own2'), {escapes: ['tainted binding BinaryExpression: window.fetch = own']});
    assert.equal(pinned.ok, true, pinned.reason); assert.deepEqual(pinned.escapes, ['tainted binding BinaryExpression: window.fetch = own']);
    accepts(named('const values = { k: OWN }; values.j = () => OWN(); return values.k() + values[x]();'), named('const values = { k: OWN }; values.j = () => OWN(); return values.k() + values[x]();', 'own2'), ['own->own2']);
    // Accepted controls: called only, passed to a platform method, errors compared or allowlisted.
    accepts(named('return OWN() + [1].map(OWN).length;'), named('return OWN() + [1].map(OWN).length;', 'own2'), ['own->own2']);
    accepts(named('try { OWN(); } catch (e) { if (e === "x" || (e instanceof Error && e.message === "oversized")) return 1; throw e; }'), named('try { OWN(); } catch (e) { if (e === "x" || (e instanceof Error && e.message === "oversized")) return 1; throw e; }', 'own2'), ['own->own2']);
    accepts(named('try { OWN(); } catch (e) { return typeof e === "string" && ["a", "b"].includes(e) ? e : "internal"; }'), named('try { OWN(); } catch (e) { return typeof e === "string" && ["a", "b"].includes(e) ? e : "internal"; }', 'own2'), ['own->own2']);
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
