// C1b-1: the connector's injected page functions are generated at build time
// (generate-hotel-primitives.mjs), constructor-injected into HotelPrimitives,
// and exercised as the real emitted text. No core/provider split yet.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import {createHash} from 'node:crypto';
import {buildSync, type BuildOptions} from 'esbuild';
import {JSDOM} from 'jsdom';
import {generate, staleFiles, analyzeIdentifiers, manifest, providers as generatorProviders, packageDirectory, primitivesDirectory, GenerationError, type KindSpec} from '../generate-hotel-primitives.mjs';
import * as generated from '../src/hotel/connector/primitives/generated/injections.mjs';
import {HotelPrimitives, primitiveCapabilities, type PrimitiveInjections} from '../src/hotel/connector/primitives/executor.js';
import {providers, type Provider} from '../src/hotel/connector/policy-schema.js';
import {serializeHotelPage} from './fixtures/hotel-page.js';
import {primitiveFixture, salt} from './fixtures/hotel-primitives.js';

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
const kinds = ['document', 'capture', 'network'] as const;
type Kind = typeof kinds[number];
const legacy = {document: ['document-page', 'hotelDocumentPrimitive'], capture: ['capture-page', 'captureHotelRead'], network: ['network-page', 'hotelNetworkObservation']} as const;
const worlds = {document: 'ISOLATED', capture: 'MAIN', network: 'MAIN'} as const;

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

/** Exactly the options of build-hotel.mjs (asserted against its source below). */
const shippedOptions: BuildOptions = {bundle: true, platform: 'browser', format: 'iife', target: 'chrome120', logLevel: 'silent'};
const executorFile = path.join(primitivesDirectory, 'executor.ts');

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

function bundledInjections(options: BuildOptions): Record<Kind, Record<Provider, string>> {
    const contents = `import {HotelPrimitives} from ${JSON.stringify(executorFile)};\nglobalThis.__probe = new HotelPrimitives({}, {resolve: async () => 0}).injections;`;
    const text = buildSync({...shippedOptions, ...options, write: false, stdin: {contents, loader: 'js', resolveDir: primitivesDirectory, sourcefile: 'probe.js'}}).outputFiles[0]!.text;
    const context = vm.createContext({URL, URLSearchParams, TextEncoder, TextDecoder, crypto: globalThis.crypto, structuredClone, AbortController, setTimeout, clearTimeout, console});
    vm.runInContext(text, context);
    return Object.fromEntries(kinds.map(kind => [kind, Object.fromEntries(providers.map(p => [p, vm.runInContext(`__probe.${kind}.${p}.toString()`, context) as string]))])) as Record<Kind, Record<Provider, string>>;
}
const matchesGenerated = (texts: Record<Kind, Record<Provider, string>>) => kinds.every(kind => providers.every(p => texts[kind][p] === generated.hotelPrimitiveInjections[kind][p].toString()));

test('an executor bundle built with build-hotel.mjs options keeps the injected entries self-contained; minify or keepNames are detected', async t => {
    // Guard: build-hotel.mjs builds with exactly these options (no minify, no keepNames).
    const script = fs.readFileSync(path.join(packageDirectory, 'build-hotel.mjs'), 'utf8');
    assert.match(script, /await build\(\{entryPoints:\[path\.join\(directory,source\)\],outfile:path\.join\(output,name\),bundle:true,platform:'browser',format:'iife',target:'chrome120',logLevel:'silent'\}\)/);
    assert.doesNotMatch(script, /minify|keepNames|mangle|drop/);
    const shipped = bundledInjections({});
    const analysis = analyzeIdentifiers(Object.fromEntries(kinds.map(kind => [kind, shipped[kind].hilton])));
    for (const kind of kinds) {
        for (const p of providers) assert.equal(shipped[kind][p], shipped[kind].hilton, `${kind}.${p}`);
        assert.doesNotMatch(shipped[kind].hilton, /__name/, kind);
        assert.deepEqual(analysis[kind]!.free, allowedFree[kind], `${kind}: bundled entry stays self-contained`);
        assert.deepEqual(analysis[kind]!.globals.filter(name => !baselines[kind].includes(name)), [], `${kind}: bundled entry adds no global lookup`);
    }
    assert.equal(matchesGenerated(bundledInjections({minify: true})), false, 'minify must be detected');
    assert.match(bundledInjections({keepNames: true}).capture.hilton, /__name/, 'keepNames must be detected');
    // Byte identity does not hold yet: esbuild renames entry locals that collide
    // with other modules' top-level names in the executor bundle (own -> own2,
    // fail -> fail2, ...). Open in scope report C1b-1-1; not counted as met.
    await t.test('bundled text is byte-identical to the generated text (C1b-1-1)', {todo: 'scope report C1b-1-1: esbuild collision renaming in the executor bundle'}, () => {
        assert.equal(matchesGenerated(shipped), true);
    });
});

test('the executor injects the generated function for its binding provider, in its fixed world', async t => {
    const copies = () => Object.fromEntries(kinds.map(kind => [kind, Object.freeze(Object.fromEntries(providers.map(p => [p, vm.runInContext('(' + generated.hotelPrimitiveInjections[kind][p].toString() + ')', vm.createContext({}))])))])) as unknown as PrimitiveInjections;
    const marriott = primitiveFixture({href: 'https://www.marriott.com/', html: ''}); t.after(marriott.close);
    assert.equal((marriott.primitive as unknown as {injections: PrimitiveInjections}).injections, generated.hotelPrimitiveInjections, 'default is the generated set');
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
    const generatedSet = new Set<unknown>(kinds.flatMap(kind => providers.map(p => generated.hotelPrimitiveInjections[kind][p])));
    const injections = copies(), copySet = new Set<unknown>(kinds.flatMap(kind => providers.map(p => injections[kind][p])));
    const named = (calls: typeof marriottCalls) => calls.filter(c => generatedSet.has(c.func) || copySet.has(c.func));
    assert.deepEqual(named(marriottCalls).map(c => [c.func, c.world]), [
        [generated.hotelPrimitiveInjections.document.marriott, 'ISOLATED'], [generated.hotelPrimitiveInjections.capture.marriott, 'MAIN'], [generated.hotelPrimitiveInjections.document.marriott, 'ISOLATED']]);
    for (const call of marriottCalls) { assert.doesNotMatch(call.func.toString(), /__name/); if (!generatedSet.has(call.func)) assert.equal(call.world, 'ISOLATED', 'inline probes are ISOLATED'); }

    // Constructor injection: distinct per-provider copies; each binding selects its own provider's.
    for (const [provider, href] of [['hilton', 'https://www.hilton.com/en/hilton-honors/login/'], ['ihg', 'https://www.ihg.com/hotels/us/en/reservation']] as const) {
        const f = primitiveFixture({href, provider, html: ''}); t.after(f.close);
        const calls = record(f), primitive = new HotelPrimitives(f.api, {resolve: async () => 5}, primitiveCapabilities, injections);
        const pinned = await primitive.documentForTab(f.tab, f.context);
        if (provider === 'hilton') {
            f.win.fetch = async () => new Response('{}', {headers: {'content-type': 'application/json'}});
            const execute = (method: string, params: unknown) => primitive.execute({...f.command('network.observe', {} as any), method, params} as any, f.context) as Promise<any>;
            const observed = await execute('network.observe', {document: pinned, endpoint: 'hilton.login-observer', durationMs: 2000});
            await execute('network.stop', {observer: observed.observer});
        }
        assert.equal(await primitive.settle(f.context.owner, Date.now() + 1000), true);
        const expected = provider === 'hilton'
            ? [[injections.document.hilton, 'ISOLATED'], [injections.network.hilton, 'MAIN'], [injections.network.hilton, 'MAIN'], [injections.document.hilton, 'ISOLATED']]
            : [[injections.document.ihg, 'ISOLATED'], [injections.document.ihg, 'ISOLATED']];
        assert.deepEqual(named(calls).map(c => [c.func, c.world]), expected, provider);
    }
    assert.throws(() => new HotelPrimitives(marriott.api, {resolve: async () => 5}, primitiveCapabilities, {...injections, capture: {hilton: injections.capture.hilton}} as unknown as PrimitiveInjections), /missing capture injection/);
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
