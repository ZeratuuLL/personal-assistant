// C1b-1 (revised exit, Ruling 7): the connector's injected page functions, the
// four fixed probes included, are generated at build time
// (generate-hotel-primitives.mjs), built alone into the separately packaged
// injections script through the shared production helper (hotel-build.mjs),
// loaded as importScripts does and constructor-wired into HotelPrimitives,
// whose own bundle contains no entry text. Every function the executor actually
// supplies to executeScript must be byte-identical to its generated reference
// (Function.prototype.toString, no normalization) with the pinned digest, and
// the fixtures execute those observed texts in fresh realms.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import {createHash} from 'node:crypto';
import {JSDOM} from 'jsdom';
import {generate, staleFiles, manifest, probes as probeSpecs, providers as generatorProviders, packageDirectory, primitivesDirectory, generatedDirectory, GenerationError, type KindSpec} from '../generate-hotel-primitives.mjs';
import {bundleHotelScript, hotelBuildOptions, loadHotelScript, packagedInjections} from '../hotel-build.mjs';
import {HotelPrimitives, primitiveCapabilities, type PrimitiveInjections} from '../src/hotel/connector/primitives/executor.js';
import {packagedInjections as readPackaged, packagedInjectionsFile, packagedInjectionsGlobal} from '../src/hotel/connector/primitives/packaged-injections.js';
import {providers, type Provider} from '../src/hotel/connector/policy-schema.js';
import {serializeHotelPage} from './fixtures/hotel-page.js';
import {primitiveFixture, salt, bundledPrimitiveRecords, bundledPrimitiveInjections} from './fixtures/hotel-primitives.js';
import {bundleExecutor, bundleInjections, observeBundledInjections, productionBuildOptions, workerRealm, type BundledInjection, type InlineProbe} from './fixtures/hotel-bundled-primitives.js';

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
const kinds = ['document', 'capture', 'network'] as const;
type Kind = typeof kinds[number];
const probes = ['pin', 'href', 'same', 'ready'] as const;
const legacy = {document: ['document-page', 'hotelDocumentPrimitive'], capture: ['capture-page', 'captureHotelRead'], network: ['network-page', 'hotelNetworkObservation']} as const;

/** C1b-1 exit digests: sha256 of the serialized function text, pinned by C1b-D
 * at ce3038e and re-pinned unchanged on the C1b-1 base d72f4ea (esbuild 0.28.2).
 * Document re-pinned by C1b-3: the generated all-provider dispatcher composing
 * document-core.ts with document/{hilton,ihg,marriott}.ts (disposition C1b-3-1).
 * Capture re-pinned by C1b-4: the generated all-provider dispatcher composing
 * capture-core.ts with capture/{hilton,ihg,marriott}.ts (disposition C1b-3-1).
 * Network unchanged by C1b-4: the observer moved verbatim into capture/hilton.ts.
 * Document re-pinned by S-reg (shared connector corrections: P-M-1, P-M-2, Member-of name suffix).
 * Document and capture re-pinned once by Marriott N1d (Ruling 7) after integrating N1a (sign-in
 * form/notice/recorder facts) and N1c (response MIME, member type/shape).
 * Document and capture re-pinned by B3-U (Ruling 7): the shared cores' invocation-local
 * read-continuity predicate and the provider `readContinuity` hooks. Network and probes unchanged.
 * Capture re-pinned by the B3-U review P1 fix: method-free MAIN-world eligibility and comparison.
 * Document re-pinned by 2.10.1b (Ruling 7): Hilton login facts accept readyState `interactive`;
 * the React-props/settled checks remain the usable signal. Capture, network and probes unchanged. */
const pinned = {
    document: {digest: '1647088de9b01a3ebe82d2e2989e5c1b45bab9ed2dd4577ba297c8d7c9e71275', bytes: 96706},
    capture: {digest: '4a5472aebef5f488f481aac199f6c59f4f6567076d7f3c253da83ffe13c78597', bytes: 59921},
    network: {digest: 'a3de50889cddd4c16dda425578eac38fa5a7ef6346b0201539acb6444d7cf2f4', bytes: 10740},
} as const;
/** Marriott N1d: the Marriott account-auth observer (N1b, capture/marriott-login.ts), Marriott's
 * network entry. Hilton and IHG keep hotelNetworkObservation. */
const marriottNetwork = {entry: 'marriottLoginObservation', digest: 'f7a8e9bab88b93c1ab516ee633cbaa5168606ca939f7baa2f4bbe5cee9ed05ad', bytes: 16381} as const;
const networkEntry = (provider: Provider) => provider === 'marriott' ? marriottNetwork.entry : legacy.network[1];
/** Ruling 7 probe pins: the reviewed 901fbd2 executor-bundle dispatch texts (ruling7/b.md).
 * 2.10.1 adds the generic exact-document readiness probe; the other entries are unchanged. */
const probePins: Record<InlineProbe, {entry: string; text: string; digest: string; bytes: number}> = {
    pin: {entry: 'documentPinProbe', text: '(expected) => window === window.top && location.href === expected', digest: '4e397ec93b6e76da9041e7ae76e48be9bdb69b482b5e9e2aca10772b3919fe8c', bytes: 65},
    href: {entry: 'currentHrefProbe', text: '() => {\n    if (window !== top || location.href.length > 8192 || new TextEncoder().encode(JSON.stringify(location.href)).length > 32768) return null;\n    return location.href;\n  }', digest: '9208873abdf286bc812e7495dfc2884026376ee53ffef963b880961d2ff75e56', bytes: 179},
    same: {entry: 'sameDocumentProbe', text: '(href) => window === top && location.href === href', digest: '457c2962d54b585df08c14ba59b3d28ae20a644812c94d7879a9688381963e2b', bytes: 50},
    ready: {entry: 'documentReadyProbe', text: '(expected) => {\n    if (window !== window.top || location.href !== expected) return null;\n    const ready = document.readyState;\n    return ready === "loading" || ready === "interactive" || ready === "complete" ? ready : null;\n  }', digest: 'e6c3dda35ee89116563080e130bb4c860b65854428f3804f95003225c49df434', bytes: 230},
};

/** Independent copy of the C1b-D §2 global-reference baselines (network adds its
 * documented globalThis observer slot). MAIN entries run beside page script. */
const baselines: Record<Kind, string[]> = {
    document: 'Array Date Event HTMLElement HTMLInputElement JSON Map Math Number Object RegExp Set String TextEncoder URL Uint8Array WeakSet crypto decodeURIComponent document getComputedStyle globalThis innerHeight location performance window'.split(' '),
    capture: 'AbortController Array Date Error JSON Math Number Object Promise Reflect Set String Symbol TextDecoder TextEncoder URL addEventListener clearTimeout crypto decodeURIComponent document fetch getComputedStyle location removeEventListener sessionStorage setTimeout window'.split(' '),
    network: 'Array Date HTMLInputElement JSON Map Math Number Object Promise Reflect Request Set String TextDecoder TextEncoder URL WeakMap XMLHttpRequest clearTimeout document globalThis location setTimeout window'.split(' '),
};
const probeBaselines: Record<InlineProbe, string[]> = {pin: ['location', 'window'], href: ['JSON', 'TextEncoder', 'location', 'top', 'window'], same: ['location', 'top', 'window'], ready: ['document', 'location', 'window']};
const allowedFree: Record<Kind, string[]> = {document: [], capture: ['APIGEE_APIKEY_VALUE', 'APIGEE_ENDPOINT'], network: []};
const helperPattern = /\b__(?:name|defProp|export|toESM|require|commonJS|esm|copyProps|getOwnPropNames|publicField|async|spreadValues|objRest)\b|\brequire\(|\bmodule\.exports\b|\bexports\./;
const entries = (records: BundledInjection[], kind: Kind) => records.filter(r => r.kind === kind);

const verified = generate({verify: true});
/** The generated reference of the entry a record's dispatch site must carry. */
const referenceFor = (r: BundledInjection) => verified.entries[r.kind === 'inline' ? probeSpecs[r.probe!].entry : manifest[r.kind].providers[r.provider]]!;
const pinFor = (r: BundledInjection) => r.kind === 'inline' ? probePins[r.probe!] : r.kind === 'network' && r.provider === 'marriott' ? marriottNetwork : pinned[r.kind];
/** Ruling 7 acceptance: byte identity of every observed function's intrinsic
 * source text with its generated reference, and its digest with the pin. No normalization. */
function mismatches(records: BundledInjection[]): string[] {
    const out: string[] = [];
    for (const r of records) {
        const text = Function.prototype.toString.call(r.func), reference = referenceFor(r).text, label = `${r.kind}${r.probe ? '.' + r.probe : ''} ${r.provider} ${r.path}`;
        if (text !== reference) { let i = 0; while (i < text.length && text[i] === reference[i]) i++; out.push(`${label}: differs at byte offset ${Buffer.byteLength(text.slice(0, i))}`); }
        else if (sha256(text) !== pinFor(r).digest || r.digest !== sha256(text) || r.text !== text) out.push(`${label}: digest`);
    }
    if (!records.length) out.push('nothing dispatched');
    return out;
}
const packagedSet = (realm: vm.Context) => vm.runInContext(`globalThis[${JSON.stringify(packagedInjections.global)}]`, realm) as PrimitiveInjections;

test('C1b-1 references keep the pinned digests and the legacy module serialization; probes carry the Ruling 7 pins', () => {
    for (const kind of kinds) {
        const [file, name] = legacy[kind], entry = verified.entries[name]!;
        assert.equal(entry.digest, pinned[kind].digest, kind); assert.equal(entry.bytes, pinned[kind].bytes, kind); assert.equal(sha256(entry.text), entry.digest);
        assert.equal(entry.text, serializeHotelPage(new URL(`../src/hotel/connector/primitives/${file}.ts`, import.meta.url), name), `${kind} equals today's serialization`);
        if (kind === 'capture') {
            // C1b-4: the dispatcher embeds the async core and every provider part and runs exactly one, chosen by exact request.origin.
            assert.match(entry.text, /^function captureHotelRead\(request\) \{\n    const core = \(async function captureHotelCore\(/);
            for (const p of providers) assert.match(entry.text, new RegExp(`\\n    const ${p} = \\(function ${p}Capture\\(ctx\\) \\{`), p);
            assert.ok(entry.text.endsWith('\n    return core(request, request.origin === "https://www.hilton.com" ? hilton : request.origin === "https://www.ihg.com" ? ihg : request.origin === "https://www.marriott.com" ? marriott : null, captureHotelRead);\n  }'));
        }
        if (kind === 'document') {
            // C1b-3: the dispatcher embeds the core and every provider part and runs exactly one, chosen by exact request.origin.
            assert.match(entry.text, /^function hotelDocumentPrimitive\(request, afterFocus = false\) \{\n    const core = \(function hotelDocumentCore\(/);
            for (const p of providers) assert.match(entry.text, new RegExp(`\\n    const ${p} = \\(function ${p}Document\\(ctx\\) \\{`), p);
            assert.ok(entry.text.endsWith('\n    return core(request, afterFocus, request.origin === "https://www.hilton.com" ? hilton : request.origin === "https://www.ihg.com" ? ihg : request.origin === "https://www.marriott.com" ? marriott : null, hotelDocumentPrimitive);\n  }'));
        }
        for (const provider of providers) assert.equal(manifest[kind].providers[provider], kind === 'network' ? networkEntry(provider) : name, kind === 'network' ? 'network: Hilton\'s observer, except Marriott\'s own' : `${kind}: one dispatcher for every provider`);
    }
    const observer = verified.entries[marriottNetwork.entry]!;
    assert.equal(observer.digest, marriottNetwork.digest); assert.equal(observer.bytes, marriottNetwork.bytes); assert.equal(observer.kind, 'network');
    assert.equal(observer.text, serializeHotelPage(new URL('../src/hotel/connector/primitives/capture/marriott-login.ts', import.meta.url), marriottNetwork.entry), 'Marriott observer equals its source serialization');
    for (const probe of probes) {
        const pin = probePins[probe], entry = verified.entries[pin.entry]!;
        assert.equal(probeSpecs[probe].entry, pin.entry); assert.equal(probeSpecs[probe].world, 'ISOLATED');
        assert.equal(entry.text, pin.text, probe); assert.equal(entry.digest, pin.digest, probe); assert.equal(entry.bytes, pin.bytes, probe);
        assert.equal(sha256(pin.text), pin.digest); assert.equal(Buffer.byteLength(pin.text), pin.bytes);
        assert.equal(entry.text, serializeHotelPage(new URL('../src/hotel/connector/primitives/probe-page.ts', import.meta.url), pin.entry), `${probe} equals its source serialization`);
    }
    assert.deepEqual(Object.keys(verified.entries).sort(), [...kinds.map(k => legacy[k][1]), marriottNetwork.entry, ...probes.map(p => probePins[p].entry)].sort());
    assert.deepEqual([...generatorProviders], [...providers]);
});

test('generated files are current; editing a primitive or probe source without regenerating is stale', () => {
    assert.deepEqual(staleFiles(verified), [], 'run node packages/browser-extension/generate-hotel-primitives.mjs');
    assert.ok(fs.readFileSync(path.join(generatedDirectory, 'injections.mjs'), 'utf8').includes(`export const inputDigest = "${verified.inputDigest}";`));
    // C1b-4: a lane file may export several parts (capture/hilton.ts: the capture hooks and the observer), so each edit targets its part's export.
    const sourcesOf = (kind: Kind): [string, string][] => { const spec = manifest[kind].entries[legacy[kind][1]] as any; return 'dispatch' in spec ? [[spec.core.source, spec.core.export], ...providers.map((p): [string, string] => [spec.dispatch.providers[p].part.source, spec.dispatch.providers[p].part.export])] : [[spec.source, spec.export]]; };
    for (const kind of kinds) for (const [source, name] of sourcesOf(kind)) {
        const text = fs.readFileSync(path.join(packageDirectory, source), 'utf8');
        assert.deepEqual(staleFiles(generate({verify: false, overrides: {[source]: text}})), [], `${kind}: unedited override is current`);
        assert.deepEqual(staleFiles(generate({verify: false, overrides: {[source]: text + '\n// edited\n'}})), ['injections.mjs'], `${kind}: comment-only edit is stale`);
        const body = generate({verify: false, overrides: {[source]: text.replace(new RegExp(`(export (?:async )?function ${name}\\([^)]*\\)[^{]*\\{)`), "$1 if (request === null) throw new Error('edited');")}});
        assert.notEqual(body.entries[legacy[kind][1]]!.digest, pinned[kind].digest, `${kind}: body edit changes the emitted text`);
        assert.deepEqual(staleFiles(body).sort(), ['injections.mjs']);
    }
    const probeSource = probeSpecs.pin.source, probeText = fs.readFileSync(path.join(packageDirectory, probeSource), 'utf8');
    assert.deepEqual(staleFiles(generate({verify: false, overrides: {[probeSource]: probeText + '\n// edited\n'}})), ['injections.mjs'], 'probe source edit is stale');
    const changed = generate({verify: false, overrides: {[probeSource]: probeText.replace('(expected: string) => window === window.top && location.href === expected;', '(expected2: string) => window === window.top && location.href === expected2;')}});
    assert.notEqual(changed.entries.documentPinProbe!.digest, probePins.pin.digest, 'a renamed probe parameter changes the reference');
});

test('free identifiers stay within the allowlist and global references within the pinned baselines', () => {
    for (const kind of kinds) {
        const entry = verified.entries[legacy[kind][1]]!;
        assert.deepEqual(entry.free, allowedFree[kind], kind);
        assert.deepEqual(entry.globals!.filter(name => !baselines[kind].includes(name)), [], `${kind} adds no global lookup`);
        assert.deepEqual(entry.globals, [...baselines[kind]].sort(), `${kind} global set re-pinned`);
        assert.deepEqual([...manifest[kind].globals].sort(), [...baselines[kind]].sort());
        assert.doesNotMatch(entry.text, helperPattern);
    }
    // The Marriott observer reads a subset of the network baseline.
    const observer = verified.entries[marriottNetwork.entry]!;
    assert.deepEqual(observer.free, []); assert.deepEqual(observer.globals!.filter(name => !baselines.network.includes(name)), [], 'Marriott observer adds no global lookup');
    assert.doesNotMatch(observer.text, helperPattern);
    for (const probe of probes) {
        const entry = verified.entries[probePins[probe].entry]!;
        assert.deepEqual(entry.free, [], probe); assert.deepEqual(entry.globals, probeBaselines[probe], probe); assert.deepEqual([...probeSpecs[probe].globals], probeBaselines[probe]);
        assert.doesNotMatch(entry.text, helperPattern);
    }
    const seeded = (kind: Kind, contents: string): Record<string, KindSpec> => {
        const spec = manifest[kind], name = spec.legacyName;
        return {[kind]: {...spec, entries: {[name]: {source: {contents, resolveDir: primitivesDirectory}, export: name}}, providers: {hilton: name, ihg: name, marriott: name}}};
    };
    const refused = (options: Parameters<typeof generate>[0], rule: string, detail: RegExp = /./) => assert.throws(() => generate(options), (error: unknown) => error instanceof GenerationError && error.rule === rule && detail.test(error.message));
    refused({kinds: seeded('network', "import {schema} from '../schema.js';\nexport function hotelNetworkObservation(request: unknown) { return schema(() => true).check(request); }")}, 'free identifier', /schema/);
    refused({kinds: seeded('network', "import {PrimitiveError} from './common.js';\nexport function hotelNetworkObservation(request: unknown) { throw new PrimitiveError('invalid-input'); }")}, 'module evaluation');
    refused({kinds: seeded('document', "const helper = () => 1;\nexport function hotelDocumentPrimitive(request: unknown) { return helper(); }")}, 'free identifier', /helper/);
    refused({kinds: seeded('capture', "export async function captureHotelRead(request: unknown) { return localStorage.getItem('x'); }")}, 'global reference', /localStorage/);
    refused({kinds: seeded('network', "export function hotelNetworkObservation(request: unknown) { return Object.freeze(new BroadcastChannel('x')); }")}, 'global reference', /BroadcastChannel/);
    // The capture allowlist is exactly the two lexical APIGEE probes.
    refused({kinds: seeded('capture', "declare const APIGEE_OTHER: unknown;\nexport async function captureHotelRead(request: unknown) { try { return APIGEE_OTHER; } catch { return null; } }")}, 'free identifier', /APIGEE_OTHER/);
    // Probe entries: baseline globals, arrow shape, fixed set, ISOLATED world.
    const probeFile = probeSpecs.pin.source, probeText = fs.readFileSync(path.join(packageDirectory, probeFile), 'utf8');
    refused({overrides: {[probeFile]: probeText.replace('window === window.top &&', 'localStorage.length === 0 && window === window.top &&')}}, 'global reference', /localStorage/);
    refused({overrides: {[probeFile]: probeText.replace('export const documentPinProbe = (expected: string) =>', 'export const documentPinProbe = function (expected: string) { return 1; };\nconst unusedPin = (expected: string) =>')}}, 'entry shape');
    refused({probes: {...probeSpecs, pin: {...probeSpecs.pin, world: 'MAIN'}} as unknown as typeof probeSpecs}, 'probe world');
    refused({probes: {pin: probeSpecs.pin, href: probeSpecs.href} as unknown as typeof probeSpecs}, 'probe map');
});

test('every generated function is self-contained text: no __name, and it evaluates in an empty context', () => {
    for (const entry of Object.values(verified.entries)) {
        assert.doesNotMatch(entry.text, /__name/);
        const copy = vm.runInContext('(' + entry.text + ')', vm.createContext({}));
        assert.equal(typeof copy, 'function'); assert.equal(copy.toString(), entry.text);
    }
    for (const kind of kinds) assert.equal(vm.runInContext('(' + verified.entries[legacy[kind][1]]!.text + ')', vm.createContext({})).name, legacy[kind][1]);
});

test('packaged injections script: flat name, under 2 MiB, built alone from the generated module, defining one frozen non-writable worker-global', () => {
    assert.equal(packagedInjections.file, 'hotel-injections.js'); assert.match(packagedInjections.file, /^[a-z0-9][a-z0-9._-]{0,63}$/);
    assert.equal(packagedInjectionsFile, packagedInjections.file, 'executor loader and build helper name the same file');
    assert.equal(packagedInjectionsGlobal, packagedInjections.global);
    const built = bundleInjections();
    assert.ok(Buffer.byteLength(built.text) < packagedInjections.maxBytes, `${Buffer.byteLength(built.text)} bytes`);
    assert.ok(built.text.length > 65536, 'exceeds the legacy 65,536-character asset cap: legacy ordinary setup refuses the 1.0 inventory (Ruling 7 item 5)');
    const inputs = built.inputs.map(file => path.relative(packageDirectory, path.resolve(file)).split(path.sep).join('/'));
    assert.deepEqual(inputs, [packagedInjections.source], 'built from the generated module alone');
    assert.ok(built.text.includes(`// packages/browser-extension/${packagedInjections.source}\n`), 'esbuild path comments are repository-relative, independent of the caller cwd');
    assert.doesNotMatch(built.text, /\b__name\b/);
    for (const entry of Object.values(verified.entries)) assert.ok(built.text.includes(entry.text), 'each reference text appears verbatim');
    // Loaded as importScripts does: one frozen, non-writable, non-configurable, non-enumerable global.
    const realm = workerRealm(built.text), descriptor = vm.runInContext(`Object.getOwnPropertyDescriptor(globalThis, ${JSON.stringify(packagedInjections.global)})`, realm);
    assert.deepEqual({writable: descriptor.writable, configurable: descriptor.configurable, enumerable: descriptor.enumerable}, {writable: false, configurable: false, enumerable: false});
    const set = descriptor.value as PrimitiveInjections;
    assert.ok(Object.isFrozen(set)); for (const key of [...kinds, 'probes'] as const) assert.ok(Object.isFrozen(set[key]), key);
    assert.deepEqual(Object.keys(set), [...kinds, 'probes']);
    for (const kind of kinds) for (const provider of providers) { assert.equal(set[kind][provider].toString(), verified.entries[manifest[kind].providers[provider]]!.text); assert.equal(set[kind][provider].name, legacy[kind][1]); }
    for (const probe of probes) assert.equal(set.probes[probe].toString(), probePins[probe].text);
    assert.deepEqual([...vm.runInContext('Object.getOwnPropertyNames(globalThis)', realm)].filter((name: string) => !vm.runInContext('Object.getOwnPropertyNames(globalThis)', workerRealm(null)).includes(name)), [packagedInjections.global], 'no other global is added');
    assert.throws(() => loadHotelScript(realm, built.text), /already loaded/, 'a second load is refused');
    assert.throws(() => vm.runInContext(`'use strict'; globalThis.${packagedInjections.global} = {};`, realm), /read only|Cannot assign/);
    // The executor-side loader reads it, and refuses a missing, replaceable or unfrozen set.
    assert.equal(readPackaged(vm.runInContext('globalThis', realm)), set);
    assert.throws(() => readPackaged({}), /not loaded/);
    assert.throws(() => readPackaged({[packagedInjections.global]: set}), /not loaded/, 'writable data property');
    const unfrozen = {}; Object.defineProperty(unfrozen, packagedInjections.global, {value: {...set}});
    assert.throws(() => readPackaged(unfrozen), /not frozen/);
});

test('build graph separation: the executor bundle contains neither the generated module nor any entry text', () => {
    const executor = bundleExecutor(), inputs = executor.inputs.map(file => path.relative(packageDirectory, path.resolve(file)).split(path.sep).join('/'));
    assert.ok(inputs.includes('src/hotel/connector/primitives/executor.ts') && inputs.includes('src/hotel/connector/primitives/packaged-injections.ts'), inputs.join(','));
    for (const excluded of [packagedInjections.source, 'src/hotel/connector/primitives/document-page.ts', 'src/hotel/connector/primitives/capture-page.ts', 'src/hotel/connector/primitives/network-page.ts', 'src/hotel/connector/primitives/probe-page.ts'])
        assert.ok(!inputs.includes(excluded), `executor graph imports ${excluded}`);
    assert.ok(!inputs.some(file => file.includes('/generated/')), 'no generated input');
    for (const [name, entry] of Object.entries(verified.entries)) {
        assert.ok(!executor.text.includes(entry.text), `${name}: entry text in the executor bundle`);
        assert.ok(!executor.text.includes(entry.text.slice(0, 48)), `${name}: entry prefix in the executor bundle`);
    }
    assert.doesNotMatch(executor.text, /function (?:hotelDocumentPrimitive|captureHotelRead|hotelNetworkObservation)\(|location\.href\.length > 8192|window === window\.top/);
    assert.match(executor.text, /"hotelPrimitiveInjections"/, 'reads the packaged global by name');
});

test('dispatch observation: every function the executor supplies to executeScript is its generated reference byte-for-byte with the pinned digest', t => {
    const records = bundledPrimitiveRecords;
    for (const r of records) t.diagnostic(`${r.kind}${r.probe ? '.' + r.probe : ''} ${r.provider} ${r.world} ${r.path} name=${r.func.name} bytes=${r.bytes} sha256=${r.digest}`);
    assert.deepEqual(mismatches(records), []);
    // Mapping: provider, world and dispatch path for every C1b entry, probes included.
    const paths = (kind: Kind, provider: Provider) => records.filter(r => r.kind === kind && r.provider === provider).map(r => `${r.path}:${r.world}`);
    for (const provider of providers) {
        assert.deepEqual(paths('document', provider), ['documentForTab:ISOLATED', 'document.probe:ISOLATED', 'settle:ISOLATED'], provider);
        assert.deepEqual(paths('capture', provider), ['capture:MAIN'], provider);
        // Hilton and Marriott (N1d) register observe endpoints; IHG is refused before any injection.
        assert.deepEqual(paths('network', provider), provider === 'ihg' ? [] : ['network.observe:MAIN', 'settle:MAIN'], provider);
    }
    for (const probe of probes) {
        const observed = records.filter(r => r.kind === 'inline' && r.probe === probe);
        // The pinning probe runs in every attachment (the new binding and the existing one); the
        // generic readiness probe only in the existing binding's attachment (2.10.1).
        const sites = probe === 'pin' ? ['documentForTab', 'ready'] : probe === 'ready' ? ['ready'] : ['url'];
        assert.deepEqual(observed.map(r => `${r.provider}:${r.path}:${r.world}`), providers.flatMap(p => sites.map(site => `${p}:${site}:ISOLATED`)), probe);
        assert.equal(new Set(observed.map(r => r.func)).size, 1, `${probe}: one packaged probe`);
        assert.equal(bundledPrimitiveInjections.probes[probe], observed[0]!.func);
    }
    assert.deepEqual(records.filter(r => r.kind === 'inline' && !r.probe), [], 'every inline injection is classified');
    for (const kind of kinds) {
        const own = (provider: Provider) => entries(records, kind).filter(r => kind !== 'network' || (provider === 'marriott') === (r.provider === 'marriott'));
        for (const provider of providers) {
            const funcs = new Set(own(provider).map(r => r.func));
            assert.equal(funcs.size, 1, kind === 'document' ? 'document: one packaged dispatcher for every provider' : kind === 'network' ? `network ${provider}: one packaged observer` : `${kind}: one packaged function for every provider`);
            assert.equal([...funcs][0]!.name, legacy[kind][1], `${kind}: dispatch-visible name`);
            assert.equal(bundledPrimitiveInjections[kind][provider], [...funcs][0]);
        }
    }
    assert.notEqual(bundledPrimitiveInjections.network.marriott, bundledPrimitiveInjections.network.hilton, 'Marriott packages its own observer');
});

test('dispatched functions are the packaged worker-realm objects captured by constructor wiring; a missing asset refuses', async () => {
    const realm = workerRealm(), packaged = packagedSet(realm);
    const {records, mapping} = await observeBundledInjections({realm});
    assert.equal(mapping, packaged, 'the executor captured the frozen packaged set itself');
    for (const r of records) assert.equal(r.func, r.kind === 'inline' ? packaged.probes[r.probe!] : packaged[r.kind][r.provider], `${r.kind} ${r.provider} ${r.path}`);
    assert.deepEqual(mismatches(records), []);
    await assert.rejects(observeBundledInjections({realm: workerRealm(null)}), /packaged hotel injections are not loaded/);
});

test('fixtures execute the observed texts in fresh realms', async () => {
    const text = (kind: Kind) => entries(bundledPrimitiveRecords, kind)[0]!.text, probe = (name: InlineProbe) => bundledPrimitiveRecords.find(r => r.probe === name)!.text;
    for (const kind of kinds) {
        // C1b-4: the capture dispatcher is a plain function returning its async core's promise (asserted below).
        assert.match(text(kind), new RegExp(`^function ${legacy[kind][1]}\\(`), `${kind}: printed name and sync/async entry`);
        assert.doesNotMatch(text(kind), helperPattern, `${kind}: no compiler helper or module closure`);
        const copy = vm.runInContext('(' + text(kind) + ')', vm.createContext({}));
        assert.equal(copy.toString(), text(kind)); assert.equal(copy.name, legacy[kind][1]);
    }
    for (const name of probes) { assert.match(probe(name), /^\([a-z]*\) => /, `${name}: arrow entry`); assert.doesNotMatch(probe(name), helperPattern); }
    const dom = new JSDOM('<p>public</p>', {url: 'https://www.hilton.com/en/', runScripts: 'outside-only'});
    try {
        const run = (source: string) => dom.window.eval('(' + source + ')') as (...args: unknown[]) => unknown;
        const network = run(text('network'))({action: 'read', key: 'missing', href: dom.window.location.href, expiresAt: Date.now() + 1000});
        assert.deepEqual(JSON.parse(JSON.stringify(network)), {ok: false, code: 'stale-handle'});
        const released = run(text('document'))({operation: 'release', owner: 'o', document: {kind: 'document', id: 'd'}, href: dom.window.location.href, origin: 'https://www.hilton.com', deadline: Date.now() + 1000, params: {}, maxNodes: 10, maxRows: 10, maxBytes: 1000}) as {ok: unknown};
        assert.ok(!(released instanceof dom.window.Promise) && typeof released.ok === 'boolean', 'document entry is synchronous');
        const captured = run(text('capture'))({href: 'https://www.ihg.com/', origin: 'https://www.ihg.com', deadline: Date.now() - 1, source: 'ihg.account'});
        assert.ok(captured instanceof dom.window.Promise, 'capture entry is async');
        assert.equal(((await captured) as {ok: unknown}).ok, false);
        Object.assign(dom.window, {TextEncoder}); // as the primitives fixture provides
        assert.equal(run(probe('pin'))(dom.window.location.href), true); assert.equal(run(probe('pin'))('https://www.hilton.com/other'), false);
        assert.equal(run(probe('href'))(), dom.window.location.href);
        assert.equal(run(probe('same'))(dom.window.location.href), true); assert.equal(run(probe('same'))('https://www.hilton.com/'), false);
        // 2.10.1: the closed readiness of the exact current document, null for another href.
        assert.equal(run(probe('ready'))(dom.window.location.href), dom.window.document.readyState); assert.equal(run(probe('ready'))('https://www.hilton.com/other'), null);
    } finally { dom.window.close(); }
});

/** The generated module with one textual change: an altered or stale asset. */
const moduleWith = (replace: (mjs: string) => string) => { const mjs = verified.files['injections.mjs'], changed = replace(mjs); assert.notEqual(changed, mjs); return changed; };
const observeModule = async (mjs: string) => (await observeBundledInjections({realm: workerRealm(bundleInjections({contents: mjs}).text)})).records;

test('identity refuses whitespace changes, renaming, stale assets, wrong mappings and top-level collisions on the real dispatch path', async () => {
    const document = verified.entries.hotelDocumentPrimitive!.text, capture = verified.entries.captureHotelRead!.text;
    // Whitespace inside a string literal survives esbuild printing, so the packaged text really differs.
    const spaced = moduleWith(mjs => mjs.replace(document, document.replace('"document-changed"', '"document-changed "')));
    assert.match(mismatches(await observeModule(spaced)).join('\n'), /^document hilton documentForTab: differs at byte offset \d+/m);
    // Renaming: one local, consistently, in the shipped text.
    const local = /\bconst ([a-z][A-Za-z]{3,}) = /.exec(capture)![1]!;
    const renamed = moduleWith(mjs => mjs.replace(capture, capture.replace(new RegExp(`\\b${local}\\b`, 'g'), local + 'Renamed')));
    assert.match(mismatches(await observeModule(renamed)).join('\n'), /^capture hilton capture: differs/m, local);
    // Stale asset: a packaged script generated from an edited source, against the current references.
    const source = (manifest.network.entries.hotelNetworkObservation as {source: string}).source, text = fs.readFileSync(path.join(packageDirectory, source), 'utf8');
    const stale = generate({verify: false, overrides: {[source]: text.replace(/(export function hotelNetworkObservation\([^)]*\)[^{]*\{)/, "$1 if (request === null) throw new Error('older');")}});
    assert.match(mismatches(await observeModule(stale.files['injections.mjs'])).join('\n'), /^network hilton network\.observe: differs/m);
    // Wrong mappings: swapped probe slots, and a provider slot carrying another kind's entry.
    const probeSwap = moduleWith(mjs => mjs.replace('href: currentHrefProbe, same: sameDocumentProbe', 'href: sameDocumentProbe, same: currentHrefProbe'));
    const swapped = mismatches(await observeModule(probeSwap)).join('\n');
    assert.match(swapped, /^inline\.href hilton url: differs/m); assert.match(swapped, /^inline\.same hilton url: differs/m);
    const kindSwap = moduleWith(mjs => mjs.replace('capture: Object.freeze({hilton: captureHotelRead, ihg: captureHotelRead, marriott: captureHotelRead})', 'capture: Object.freeze({hilton: captureHotelRead, ihg: captureHotelRead, marriott: hotelNetworkObservation})'));
    assert.deepEqual(mismatches(await observeModule(kindSwap)), ['capture marriott capture: differs at byte offset 9']);
    // A top-level module binding equal to a nested local renames that local (ruling7/b.md §3).
    const collide = moduleWith(mjs => mjs.replace('export const hotelPrimitiveInjections', 'export const fail = 1, scope = 2;\nexport const hotelPrimitiveInjections'));
    assert.match(mismatches(await observeModule(collide)).join('\n'), /^document hilton documentForTab: differs/m);
});

test('prohibited build options and compiler helpers fail identity; production builds go through the one guarded helper', async () => {
    for (const [label, options] of [['minify', {minify: true}], ['keepNames', {keepNames: true}], ['helper lowering', {target: 'es2016'}]] as const) {
        const {records} = await observeBundledInjections({realm: workerRealm(bundleInjections({options}).text)});
        const failing = new Set(mismatches(records).map(line => line.split(' ')[0]!));
        assert.ok(failing.size > 0, label);
        if (label !== 'helper lowering') assert.deepEqual([...kinds].filter(kind => !failing.has(kind)), [], `${label}: every kind fails`);
        if (label === 'keepNames') assert.ok(records.some(r => /\b__name\b/.test(r.text)));
        if (label === 'helper lowering') { assert.ok(failing.has('capture'), 'lowered async capture'); assert.ok(records.some(r => helperPattern.test(r.text)), 'lowering injects a helper call'); }
    }
    const script = fs.readFileSync(path.join(packageDirectory, 'build-hotel.mjs'), 'utf8'), helper = fs.readFileSync(path.join(packageDirectory, 'hotel-build.mjs'), 'utf8');
    assert.match(script, /fs\.writeFileSync\(path\.join\(output,name\),bundleHotelScript\(path\.join\(directory,source\)\)\.text\)/);
    assert.doesNotMatch(script, /minify|keepNames|mangle|drop|esbuild/);
    assert.doesNotMatch(helper.replace(/^\s*(?:\/\/|\/\*\*|\*).*$/gm, ''), /minify|keepNames|mangle|drop/);
    assert.deepEqual(productionBuildOptions, {bundle: true, platform: 'browser', format: 'iife', target: 'chrome120', logLevel: 'silent', absWorkingDir: path.resolve(packageDirectory, '../..')});
    assert.deepEqual({...hotelBuildOptions}, productionBuildOptions); assert.ok(Object.isFrozen(hotelBuildOptions));
});

test('changing unrelated worker bindings leaves the injection bytes unchanged', async () => {
    const before = bundleInjections().text;
    const prefix = 'const fail = 1, scope = 2, own = 3, text = 4, state = 5, request = 6, kernel = 7;\nglobalThis.__unrelated = [fail, scope, own, text, state, request, kernel];\n';
    const executor = bundleExecutor({}, prefix);
    assert.notEqual(executor.text, bundleExecutor().text, 'the worker-side bundle did change');
    const {records} = await observeBundledInjections({executor: executor.text});
    assert.deepEqual(mismatches(records), []);
    assert.equal(bundleInjections().text, before, 'packaged injections script bytes unchanged');
    assert.deepEqual(records.map(r => r.digest), bundledPrimitiveRecords.map(r => r.digest));
});

test('earlier equivalence counterexamples are byte mismatches', () => {
    // Verdicts 1-4 and the C1b-1-3/4 reproducers: renamings, re-spacings and rewrites the
    // retired checker had to classify. Under Ruling 7 each simply fails identity.
    const rename = (text: string, from = 'own', to = 'own2'): [string, string] => [text, text.replace(new RegExp(`\\b${from}\\b`, 'g'), to)];
    const pairs: [string, string][] = [
        rename('function f() { const a = null; const c = Promise.prototype.catch; return c.call((async () => a())(), (e) => String(e)); }', 'a', 'b'),
        ['function f() { const E = Error; const own = () => { const e = new E("x"); return e.stack.includes("at own ("); }; return own(); }', 'function f() { const E = Error; const own2 = () => { const e = new E("x"); return e.stack.includes("at own ("); }; return own2(); }'],
        ['async function captureHotelRead() { { const own = () => 1; } }', 'async function captureHotelRead() { { const own = () =>  1; } }'],
        rename('function f() { const a = () => 1; return Object.getOwnPropertyDescriptor(a, "name").value; }', 'a', 'b'),
        rename('function f() { class A { constructor() { this.n = new.target.name; } } return new A().n; }', 'A', 'B'),
        rename('function f() { const own = null; try { own(); } catch (e) { return String(e); } }'),
        rename('function f() { const own = () => new Error("x").stack.split("\\n")[1]; return own(); }'),
        ['function f(x) { const __proto__ = x; return { __proto__ }; }', 'function f(x) { const p = x; return { __proto__: p }; }'],
        ['function f(a) {\n  const own = (v) => v.x;\n  return own(a) + 1;\n}', 'function f(a){const own=(v)=>v.x;return own(a)+1;}'],
        ['function f(a) { return a; }', 'function f(a) { return __name(a, "a"); }'],
    ];
    for (const [reference, candidate] of pairs) {
        assert.notEqual(candidate, reference); assert.notEqual(sha256(candidate), sha256(reference));
        assert.notEqual(vm.runInContext('(' + candidate + ')', vm.createContext({})).toString(), reference, 'the fresh-realm source text differs');
    }
});

test('acceptance fixtures inject the packaged functions through the executor path, selected by binding provider and world', async t => {
    const marriott = primitiveFixture({href: 'https://www.marriott.com/', html: ''}); t.after(marriott.close);
    assert.equal((marriott.primitive as unknown as {injections: PrimitiveInjections}).injections, bundledPrimitiveInjections, 'fixture injects the observed packaged functions');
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
    const fresh = (fn: (...args: any[]) => unknown) => vm.runInContext('(' + fn.toString() + ')', vm.createContext({}));
    const copies = {...Object.fromEntries(kinds.map(kind => [kind, Object.freeze(Object.fromEntries(providers.map(p => [p, fresh(bundledPrimitiveInjections[kind][p])])))])),
        probes: Object.freeze(Object.fromEntries(probes.map(probe => [probe, fresh(bundledPrimitiveInjections.probes[probe])])))} as unknown as PrimitiveInjections;
    const copySet = new Set<unknown>([...kinds.flatMap(kind => providers.map(p => copies[kind][p])), ...probes.map(probe => copies.probes[probe])]);
    const probeSet = new Set<unknown>(probes.flatMap(probe => [bundledPrimitiveInjections.probes[probe], copies.probes[probe]]));
    const named = (calls: typeof marriottCalls) => calls.filter(c => (bundledSet.has(c.func) || copySet.has(c.func)) && !probeSet.has(c.func));
    assert.deepEqual(named(marriottCalls).map(c => [c.func, c.world]), [
        [bundledPrimitiveInjections.document.marriott, 'ISOLATED'], [bundledPrimitiveInjections.capture.marriott, 'MAIN'], [bundledPrimitiveInjections.document.marriott, 'ISOLATED']]);
    const references = new Set(Object.values(verified.entries).map(e => e.text));
    for (const call of marriottCalls) {
        assert.ok(bundledSet.has(call.func), 'every injection, probes included, is an observed packaged function');
        assert.ok(references.has(call.func.toString()), 'injected text is a generated reference byte-for-byte');
        if (probeSet.has(call.func)) assert.equal(call.world, 'ISOLATED', 'probes are ISOLATED');
    }
    assert.equal(marriottCalls.filter(c => c.func === bundledPrimitiveInjections.probes.pin).length, 1, 'pinning probe is the packaged one');

    // Constructor injection: distinct per-provider copies of the packaged text; each binding selects its own provider's.
    for (const [provider, href] of [['hilton', 'https://www.hilton.com/en/hilton-honors/login/'], ['ihg', 'https://www.ihg.com/hotels/us/en/reservation']] as const) {
        const f = primitiveFixture({href, provider, html: ''}); t.after(f.close);
        const calls = record(f), primitive = new HotelPrimitives(f.api, {resolve: async () => 5}, primitiveCapabilities, copies);
        const pinnedDocument = await primitive.documentForTab(f.tab, f.context);
        if (provider === 'hilton') {
            f.win.fetch = async () => new Response('{}', {headers: {'content-type': 'application/json'}});
            const execute = (method: string, params: unknown) => primitive.execute({...f.command('network.observe', {} as any), method, params} as any, f.context) as Promise<any>;
            const observed = await execute('network.observe', {document: pinnedDocument, endpoint: 'hilton.login-observer', durationMs: 2000});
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
    // This Node realm never imported the packaged script, so production wiring refuses.
    assert.throws(() => new HotelPrimitives(marriott.api, {resolve: async () => 5}), /packaged hotel injections are not loaded/);
});

test('composed entries keep unique printed names, restore the legacy .name in the worker realm only, and re-enter themselves in a fresh realm', () => {
    const part = (contents: string, name: string) => ({source: {contents, resolveDir: primitivesDirectory}, export: name});
    const core = part("export function toyCore(request: {again?: boolean}, afterFocus: boolean, provider: () => {id: string}, self: (request: unknown, afterFocus: boolean) => unknown): unknown {\n  if (request.again && !afterFocus) return self({}, true);\n  return {provider: provider().id, afterFocus};\n}", 'toyCore');
    const provider = (id: string) => part(`export function toyProvider() { return {id: ${JSON.stringify(id)}}; }`, 'toyProvider');
    const composed = (id: string) => ({core, provider: provider(id), params: 'request, afterFocus = false', args: 'request, afterFocus'});
    const toy: Record<string, KindSpec> = {toy: {legacyName: 'hotelToyPrimitive', world: 'ISOLATED', type: {module: '../document-page.js', export: 'hotelDocumentPrimitive'}, freeAllowlist: [], globals: [],
        entries: {hotelToyPrimitiveMarriott: composed('marriott'), hotelToyPrimitiveIhg: composed('ihg')},
        providers: {hilton: 'hotelToyPrimitiveIhg', ihg: 'hotelToyPrimitiveIhg', marriott: 'hotelToyPrimitiveMarriott'}}};
    const result = generate({kinds: toy});
    // Packaged exactly as production packages the real module, loaded as importScripts does.
    const realm = vm.createContext({});
    loadHotelScript(realm, bundleHotelScript({contents: result.files['injections.mjs'], resolveDir: generatedDirectory, sourcefile: 'injections.mjs'}).text);
    const set = vm.runInContext(`globalThis[${JSON.stringify(packagedInjections.global)}]`, realm) as Record<string, Record<Provider, (...args: unknown[]) => unknown>>;
    const marriott = set.toy!.marriott, ihg = set.toy!.ihg;
    assert.equal(marriott.name, 'hotelToyPrimitive'); assert.equal(ihg.name, 'hotelToyPrimitive');
    assert.match(marriott.toString(), /^function hotelToyPrimitiveMarriott\(request, afterFocus = false\) \{/); assert.doesNotMatch(marriott.toString(), /hotelToyPrimitiveMarriott2|defineProperty|__name/);
    assert.equal(marriott.toString(), result.entries.hotelToyPrimitiveMarriott!.text);
    const fresh = vm.runInContext('(' + marriott.toString() + ')', vm.createContext({})) as (...args: unknown[]) => unknown;
    assert.equal(fresh.name, 'hotelToyPrimitiveMarriott', 'page realm sees only the printed name');
    assert.deepEqual(JSON.parse(JSON.stringify(fresh({again: true}))), {provider: 'marriott', afterFocus: true});
    assert.deepEqual(JSON.parse(JSON.stringify(vm.runInContext('(' + ihg.toString() + ')', vm.createContext({}))({}))), {provider: 'ihg', afterFocus: false});
    assert.throws(() => generate({kinds: {...toy, other: {...toy.toy!, entries: {hotelToyPrimitiveIhg: composed('ihg')}}}}), (error: unknown) => error instanceof GenerationError && error.rule === 'duplicate entry name');
});
