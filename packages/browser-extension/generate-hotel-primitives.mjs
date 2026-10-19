// Build-time composition of the connector's injected page functions (C1b-1).
//
// Chrome serializes `func.toString()` into a fresh world, so every injected
// function must be self-contained text. This generator prints each entry once
// through esbuild in IIFE position, checks its free identifiers and global
// references, and writes it as plain `.mjs` (tsx and esbuild leave `.mjs`
// function text byte-identical; `.ts`/`.js` would gain tsx `__name` calls).
// The executor receives the generated functions by constructor injection.
//
// Hard constraints (C1b-D map §1): `.mjs` + `.d.mts` output only; canonical
// esbuild IIFE printing; unique entry function names (legacy `.name` restored
// with Object.defineProperty in the worker realm only); no minify and no
// keepNames in any build that ships these functions.
//
// Ruling 7: the generated module, with the four fixed probes as entries, is
// built alone into the separately packaged injections script (hotel-build.mjs
// `packagedInjections`), which the worker loads with one synchronous
// importScripts. That script defines one frozen, non-writable worker-global; the
// executor's own bundle never contains the module or any entry text. Generation
// builds the complete module through the shared production helper and refuses
// unless every packaged function's text equals its reference byte-for-byte.
//
// Output: src/hotel/connector/primitives/generated/ (git-ignored). Run by the
// root precheck/pretest/prebuild hooks, the package pretest hook and
// build-hotel.mjs. `--check` fails when the files on disk are stale.
import {buildSync, version as esbuildVersion} from 'esbuild';
import {bundleHotelScript, loadHotelScript, packagedInjections, hotelBuildOptions, repositoryRoot} from './hotel-build.mjs';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';

const generatorFile = fileURLToPath(import.meta.url);
const buildHelperFile = fileURLToPath(new URL('./hotel-build.mjs', import.meta.url));
export const packageDirectory = path.dirname(generatorFile);
export const primitivesDirectory = path.join(packageDirectory, 'src/hotel/connector/primitives');
export const generatedDirectory = path.join(primitivesDirectory, 'generated');
export const distGeneratedDirectory = path.resolve(packageDirectory, '../../dist/packages/browser-extension/src/hotel/connector/primitives/generated');
export const providers = Object.freeze(['hilton', 'ihg', 'marriott']);

/** Same printing options as build-hotel.mjs (plus the extraction global). */
export const serializeOptions = Object.freeze({...hotelBuildOptions, write: false, keepNames: false, minify: false, globalName: 'kernel'});

/** Global names each entry may read (TypeScript lib declarations or built-in
 * symbols), pinned at C1b-1 from the C1b-D §2 baselines (network adds
 * `globalThis`, its documented observer-state slot, which the §2.3 list omits). MAIN-world entries
 * run beside page script, so composition must never add a global lookup. */
const documentGlobals = ['Array', 'Date', 'Event', 'HTMLElement', 'HTMLInputElement', 'JSON', 'Map', 'Math', 'Number', 'Object', 'RegExp', 'Set', 'String', 'TextEncoder', 'URL', 'Uint8Array', 'WeakSet', 'crypto', 'decodeURIComponent', 'document', 'getComputedStyle', 'globalThis', 'innerHeight', 'location', 'performance', 'window'];
const captureGlobals = ['AbortController', 'Array', 'Date', 'Error', 'JSON', 'Math', 'Number', 'Object', 'Promise', 'Reflect', 'Set', 'String', 'Symbol', 'TextDecoder', 'TextEncoder', 'URL', 'addEventListener', 'clearTimeout', 'crypto', 'decodeURIComponent', 'document', 'fetch', 'getComputedStyle', 'location', 'removeEventListener', 'sessionStorage', 'setTimeout', 'window'];
const networkGlobals = ['Array', 'Date', 'HTMLInputElement', 'JSON', 'Map', 'Math', 'Number', 'Object', 'Promise', 'Reflect', 'Request', 'Set', 'String', 'TextDecoder', 'TextEncoder', 'URL', 'WeakMap', 'XMLHttpRequest', 'clearTimeout', 'document', 'globalThis', 'location', 'setTimeout', 'window'];

/**
 * One kind per injected primitive. `entries` maps a unique entry function name
 * to its spec; `providers` selects the entry each provider's binding injects.
 * Entry specs:
 *   {source, export}            verbatim: the module export, printed alone
 *   {core, provider, params, args}  composed: a wrapper that calls
 *       `core(<args>, provider, <self>)`; each part is {source, export}
 *   {core, dispatch: {select, providers: {<p>: {origin, part}}}, params, args}
 *       all-provider dispatcher (C1b-3, disposition C1b-3-1): embeds the core
 *       and every provider part, and calls `core(<args>, <the one provider part
 *       whose origin equals select exactly, else null>, <self>)`. Only that
 *       provider's code runs; re-entry goes through <self>, the dispatcher.
 * `source` is a path relative to this package or {contents, resolveDir} (tests).
 */
export const manifest = Object.freeze({
    // C1b-3: document-core.ts composed with document/<p>.ts in one dispatcher
    // (disposition C1b-3-1), injected for every provider.
    document: {legacyName: 'hotelDocumentPrimitive', world: 'ISOLATED', type: {module: '../document-core.js', export: 'hotelDocumentEntry'},
        freeAllowlist: [], globals: documentGlobals,
        entries: {hotelDocumentPrimitive: {core: {source: 'src/hotel/connector/primitives/document-core.ts', export: 'hotelDocumentCore'},
            dispatch: {select: 'request.origin', providers: {
                hilton: {origin: 'https://www.hilton.com', part: {source: 'src/hotel/connector/primitives/document/hilton.ts', export: 'hiltonDocument'}},
                ihg: {origin: 'https://www.ihg.com', part: {source: 'src/hotel/connector/primitives/document/ihg.ts', export: 'ihgDocument'}},
                marriott: {origin: 'https://www.marriott.com', part: {source: 'src/hotel/connector/primitives/document/marriott.ts', export: 'marriottDocument'}}}},
            params: 'request, afterFocus = false', args: 'request, afterFocus'}},
        providers: {hilton: 'hotelDocumentPrimitive', ihg: 'hotelDocumentPrimitive', marriott: 'hotelDocumentPrimitive'}},
    capture: {legacyName: 'captureHotelRead', world: 'MAIN', type: {module: '../capture-core.js', export: 'captureHotelEntry'},
        // Intentionally free: read lexically inside try/catch to detect page bindings. Never declared by generated code.
        freeAllowlist: ['APIGEE_APIKEY_VALUE', 'APIGEE_ENDPOINT'], globals: captureGlobals,
        // C1b-4: capture-core.ts composed with capture/<p>.ts in one dispatcher
        // (disposition C1b-3-1), injected for every provider.
        entries: {captureHotelRead: {core: {source: 'src/hotel/connector/primitives/capture-core.ts', export: 'captureHotelCore'},
            dispatch: {select: 'request.origin', providers: {
                hilton: {origin: 'https://www.hilton.com', part: {source: 'src/hotel/connector/primitives/capture/hilton.ts', export: 'hiltonCapture'}},
                ihg: {origin: 'https://www.ihg.com', part: {source: 'src/hotel/connector/primitives/capture/ihg.ts', export: 'ihgCapture'}},
                marriott: {origin: 'https://www.marriott.com', part: {source: 'src/hotel/connector/primitives/capture/marriott.ts', export: 'marriottCapture'}}}},
            params: 'request', args: 'request'}},
        providers: {hilton: 'captureHotelRead', ihg: 'captureHotelRead', marriott: 'captureHotelRead'}},
    network: {legacyName: 'hotelNetworkObservation', world: 'MAIN', type: {module: '../network-page.js', export: 'hotelNetworkObservation'},
        freeAllowlist: [], globals: networkGlobals,
        // C1b-4 (map 3.4): the Hilton login observer, moved verbatim into its lane file; network-page.ts is its facade.
        // Marriott N1d: its own account-auth observer (capture/marriott-login.ts, plan N1b/D3).
        entries: {hotelNetworkObservation: {source: 'src/hotel/connector/primitives/capture/hilton.ts', export: 'hotelNetworkObservation'},
            marriottLoginObservation: {source: 'src/hotel/connector/primitives/capture/marriott-login.ts', export: 'marriottLoginObservation'}},
        providers: {hilton: 'hotelNetworkObservation', ihg: 'hotelNetworkObservation', marriott: 'marriottLoginObservation'}},
});

/** The fixed ISOLATED probes (Ruling 7 item 1): arrow entries in the same
 * packaged boundary, one per dispatch site, with their global baselines. */
export const probes = Object.freeze({
    pin: {entry: 'documentPinProbe', world: 'ISOLATED', source: 'src/hotel/connector/primitives/probe-page.ts', globals: ['URL', 'location', 'window']},
    href: {entry: 'currentHrefProbe', world: 'ISOLATED', source: 'src/hotel/connector/primitives/probe-page.ts', globals: ['JSON', 'TextEncoder', 'location', 'top', 'window']},
    same: {entry: 'sameDocumentProbe', world: 'ISOLATED', source: 'src/hotel/connector/primitives/probe-page.ts', globals: ['location', 'top', 'window']},
    // 2.10.1: the generic exact-document readiness probe (top frame, current href, closed readyState).
    ready: {entry: 'documentReadyProbe', world: 'ISOLATED', source: 'src/hotel/connector/primitives/probe-page.ts', globals: ['URL', 'document', 'location', 'window']},
});
const probeNames = ['pin', 'href', 'same', 'ready'];

export class GenerationError extends Error {
    constructor(rule, detail) { super(`hotel primitive generation refused (${rule}): ${detail}`); this.name = 'GenerationError'; this.rule = rule; }
}

const sha256 = text => createHash('sha256').update(text).digest('hex');
const identifier = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

function bundleText(build) {
    const result = buildSync({...serializeOptions, metafile: true, ...build});
    return {text: result.outputFiles[0].text, inputs: Object.keys(result.metafile.inputs).map(file => file === '<stdin>' ? file : path.resolve(repositoryRoot, file))};
}
function evaluate(text, names) {
    const context = vm.createContext({});
    // A module that cannot even load in an empty realm is not serializable.
    try { vm.runInContext(text, context); } catch (error) { throw new GenerationError('module evaluation', String(error?.message ?? error).slice(0, 200)); }
    return Object.fromEntries(names.map(name => {
        const value = vm.runInContext(`typeof kernel[${JSON.stringify(name)}] === 'function' ? kernel[${JSON.stringify(name)}].toString() : undefined`, context);
        if (typeof value !== 'string') throw new GenerationError('missing export', name);
        return [name, value];
    }));
}

/** Serialize one module export exactly as `test/fixtures/hotel-page.ts` does. */
/** `overrides` (tests only) replaces an entry module's contents under its own
 * path label, as if the file on disk had been edited. */
function serializePart(part, {inputs, overrides}) {
    const label = typeof part.source === 'string' ? part.source : undefined;
    const contents = label !== undefined && Object.hasOwn(overrides, label) ? overrides[label] : typeof part.source === 'string' ? undefined : part.source.contents;
    const sourcefile = label === undefined ? 'seeded.ts' : path.basename(label);
    const build = contents === undefined
        ? {entryPoints: [path.resolve(packageDirectory, label)]}
        : {stdin: {contents, loader: 'ts', resolveDir: label === undefined ? part.source.resolveDir : path.dirname(path.resolve(packageDirectory, label)), sourcefile}};
    if (contents !== undefined) inputs.push([label ?? '<stdin>', sha256(contents)]);
    const {text, inputs: files} = bundleText(build);
    for (const file of files) if (contents === undefined || !(file === '<stdin>' || file.endsWith(sourcefile))) inputs.push([path.relative(packageDirectory, path.resolve(file)).split(path.sep).join('/'), sha256(fs.readFileSync(path.resolve(file)))]);
    return evaluate(text, [part.export])[part.export];
}

function draftEntry(name, spec, context) {
    if (!identifier.test(name)) throw new GenerationError('entry name', name);
    if ('core' in spec && 'dispatch' in spec) {
        for (const key of ['params', 'args']) if (typeof spec[key] !== 'string') throw new GenerationError('composed entry', `${name} needs ${key}`);
        const {select, providers: parts} = spec.dispatch;
        if (typeof select !== 'string' || !/^[A-Za-z_$][A-Za-z0-9_$]*(?:\.[A-Za-z_$][A-Za-z0-9_$]*)*$/.test(select)) throw new GenerationError('dispatcher', `${name} select`);
        if (JSON.stringify(Object.keys(parts ?? {})) !== JSON.stringify([...providers])) throw new GenerationError('dispatcher', `${name} must embed exactly ${providers.join(', ')}`);
        const origins = providers.map(p => parts[p].origin);
        if (!origins.every(o => typeof o === 'string' && /^https:\/\/[a-z0-9.-]+$/.test(o)) || new Set(origins).size !== origins.length) throw new GenerationError('dispatcher', `${name} origins`);
        const core = serializePart(spec.core, context), texts = providers.map(p => serializePart(parts[p].part, context));
        const chosen = providers.map(p => `${select} === ${JSON.stringify(parts[p].origin)} ? ${p} : `).join('') + 'null';
        return `function ${name}(${spec.params}) {\nconst core = (${core});\n${providers.map((p, i) => `const ${p} = (${texts[i]});\n`).join('')}return core(${spec.args}, ${chosen}, ${name});\n}`;
    }
    if ('core' in spec) {
        for (const key of ['params', 'args']) if (typeof spec[key] !== 'string') throw new GenerationError('composed entry', `${name} needs ${key}`);
        const core = serializePart(spec.core, context), provider = serializePart(spec.provider, context);
        return `function ${name}(${spec.params}) {\nconst core = (${core});\nconst provider = (${provider});\nreturn core(${spec.args}, provider, ${name});\n}`;
    }
    return serializePart(spec, context);
}

/** Function entries are declarations (a `const x = function x` form would make
 * esbuild rename the inner function name); probe entries are top-level arrows. */
const shapeOf = (name, arrow) => arrow ? /^\((?:[A-Za-z_$][A-Za-z0-9_$]*)?\) => / : new RegExp(`^(?:async )?function ${name}\\(`);
const declaration = (name, text, arrow) => arrow ? `export const ${name} = ${text};` : `export ${text}`;

/** Print every draft once through esbuild in IIFE position, the position the
 * shipped bundle prints them in, and read back each function's text. */
function canonicalize(drafts, arrows) {
    for (const [name, text] of Object.entries(drafts)) if (!shapeOf(name, arrows.has(name)).test(text)) throw new GenerationError('entry shape', name);
    const contents = Object.entries(drafts).map(([name, text]) => declaration(name, text, arrows.has(name))).join('\n');
    return evaluate(bundleText({stdin: {contents, loader: 'js', resolveDir: packageDirectory, sourcefile: 'entries.js'}}).text, Object.keys(drafts));
}

/** Free identifiers and global references of a function text, classified by the
 * TypeScript binder against the ES2023 + DOM libs (no @types). */
export function analyzeIdentifiers(texts) {
    const require = createRequire(import.meta.url);
    const ts = require('typescript');
    const options = {allowJs: true, noEmit: true, noResolve: true, target: ts.ScriptTarget.ES2022, lib: ['lib.es2023.d.ts', 'lib.dom.d.ts', 'lib.dom.iterable.d.ts'], types: [], skipLibCheck: true};
    const host = ts.createCompilerHost(options), virtual = new Map(Object.entries(texts).map(([name, text]) => [path.resolve(`/__hotel_primitives__/${name}.js`), `(${text});\n`]));
    const {getSourceFile, fileExists, readFile} = host;
    host.getSourceFile = (file, language, ...rest) => virtual.has(path.resolve(file)) ? ts.createSourceFile(file, virtual.get(path.resolve(file)), language, true, ts.ScriptKind.JS) : getSourceFile.call(host, file, language, ...rest);
    host.fileExists = file => virtual.has(path.resolve(file)) || fileExists.call(host, file);
    host.readFile = file => virtual.get(path.resolve(file)) ?? readFile.call(host, file);
    const program = ts.createProgram([...virtual.keys()], options, host), checker = program.getTypeChecker();
    const library = file => program.isSourceFileDefaultLibrary(file);
    const result = {};
    for (const [name] of Object.entries(texts)) {
        const source = program.getSourceFile(path.resolve(`/__hotel_primitives__/${name}.js`)), free = new Set(), globals = new Set();
        const isNamePosition = node => {
            const parent = node.parent;
            return (ts.isPropertyAccessExpression(parent) && parent.name === node) || (ts.isPropertyAssignment(parent) && parent.name === node)
                || ((ts.isMethodDeclaration(parent) || ts.isGetAccessorDeclaration(parent) || ts.isSetAccessorDeclaration(parent) || ts.isPropertyDeclaration(parent)) && parent.name === node)
                || (ts.isBindingElement(parent) && parent.propertyName === node) || (ts.isLabeledStatement(parent) && parent.label === node)
                || ((ts.isBreakStatement(parent) || ts.isContinueStatement(parent)) && parent.label === node) || ts.isMetaProperty(parent) || (ts.isQualifiedName(parent) && parent.right === node);
        };
        const visit = node => {
            if (ts.isIdentifier(node) && !isNamePosition(node)) {
                const symbol = ts.isShorthandPropertyAssignment(node.parent) && node.parent.name === node ? checker.getShorthandAssignmentValueSymbol(node.parent) : checker.getSymbolAtLocation(node);
                const declarations = symbol?.declarations ?? [];
                if (!symbol) free.add(node.text);
                else if (!declarations.length) { if (!['undefined', 'arguments'].includes(node.text)) globals.add(node.text); }
                else if (declarations.every(d => library(d.getSourceFile()))) globals.add(node.text);
            }
            ts.forEachChild(node, visit);
        };
        visit(source);
        result[name] = {free: [...free].sort(), globals: [...globals].sort()};
    }
    return result;
}

function verifyEntries(kinds, probeSpecs, entries) {
    const analysis = analyzeIdentifiers(Object.fromEntries(Object.entries(entries).map(([name, entry]) => [name, entry.text])));
    for (const [name, entry] of Object.entries(entries)) {
        const kind = entry.probe ? {freeAllowlist: [], globals: probeSpecs[entry.probe].globals} : kinds[entry.kind], {free, globals} = analysis[name];
        if (/\b__name\b|\b__defProp\b|\b__export\b|\b__toESM\b|\b__require\b/.test(entry.text)) throw new GenerationError('bundler helper', name);
        const unexpected = free.filter(id => !kind.freeAllowlist.includes(id));
        if (unexpected.length) throw new GenerationError('free identifier', `${name}: ${unexpected.join(', ')}`);
        const extra = globals.filter(id => !kind.globals.includes(id));
        if (extra.length) throw new GenerationError('global reference', `${name}: ${extra.join(', ')}`);
        entry.free = free; entry.globals = globals;
    }
}

/**
 * Produce the generated files in memory. `verify` runs the TypeScript
 * identifier checks (skipped only for in-memory staleness comparisons).
 */
export function generate({kinds = manifest, probes: probeSpecs = probes, verify = true, overrides = {}} = {}) {
    const inputs = [['generate-hotel-primitives.mjs', sha256(fs.readFileSync(generatorFile))], ['hotel-build.mjs', sha256(fs.readFileSync(buildHelperFile))], ['esbuild', esbuildVersion]];
    const drafts = {}, owners = {}, probeOf = {}, arrows = new Set();
    if (JSON.stringify(Object.keys(probeSpecs)) !== JSON.stringify(probeNames)) throw new GenerationError('probe map', Object.keys(probeSpecs).join(','));
    for (const [kindName, kind] of Object.entries(kinds)) {
        if (JSON.stringify(Object.keys(kind.providers).sort()) !== JSON.stringify([...providers])) throw new GenerationError('provider map', kindName);
        for (const [name, spec] of Object.entries(kind.entries)) {
            if (Object.hasOwn(drafts, name)) throw new GenerationError('duplicate entry name', name);
            drafts[name] = draftEntry(name, spec, {inputs, overrides}); owners[name] = kindName;
        }
        for (const [provider, name] of Object.entries(kind.providers)) if (!Object.hasOwn(kind.entries, name)) throw new GenerationError('provider entry', `${kindName}.${provider} -> ${name}`);
    }
    for (const [probe, spec] of Object.entries(probeSpecs)) {
        const name = spec.entry;
        if (!identifier.test(name)) throw new GenerationError('entry name', name);
        if (Object.hasOwn(drafts, name)) throw new GenerationError('duplicate entry name', name);
        if (spec.world !== 'ISOLATED') throw new GenerationError('probe world', probe);
        drafts[name] = serializePart({source: spec.source, export: name}, {inputs, overrides}); owners[name] = 'probe'; probeOf[name] = probe; arrows.add(name);
    }
    const canonical = canonicalize(drafts, arrows), again = canonicalize(canonical, arrows);
    const entries = {};
    for (const [name, text] of Object.entries(canonical)) {
        if (again[name] !== text) throw new GenerationError('canonical printing', `${name} is not a fixed point of esbuild IIFE printing`);
        if (!shapeOf(name, arrows.has(name)).test(text)) throw new GenerationError('entry shape', name);
        entries[name] = {kind: owners[name], ...(probeOf[name] ? {probe: probeOf[name]} : {}), text, digest: sha256(text), bytes: Buffer.byteLength(text)};
    }
    if (verify) verifyEntries(kinds, probeSpecs, entries);
    const inputDigest = sha256(JSON.stringify(inputs.sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)));
    const header = '// GENERATED by packages/browser-extension/generate-hotel-primitives.mjs. Do not edit.\n// Regenerate: node packages/browser-extension/generate-hotel-primitives.mjs\n';
    let mjs = header + `export const inputDigest = ${JSON.stringify(inputDigest)};\n`;
    for (const [name, entry] of Object.entries(entries)) {
        mjs += declaration(name, entry.text, arrows.has(name)) + '\n';
        if (entry.probe) continue;
        const legacy = kinds[entry.kind].legacyName;
        if (name !== legacy) mjs += `Object.defineProperty(${name}, "name", {value: ${JSON.stringify(legacy)}});\n`;
    }
    const global = JSON.stringify(packagedInjections.global);
    mjs += 'export const hotelPrimitiveInjections = Object.freeze({\n' + Object.entries(kinds).map(([kindName, kind]) =>
        `  ${kindName}: Object.freeze({${providers.map(p => `${p}: ${kind.providers[p]}`).join(', ')}})`).join(',\n')
        + `,\n  probes: Object.freeze({${probeNames.map(p => `${p}: ${probeSpecs[p].entry}`).join(', ')}})\n});\n`
        + '// The packaged script (importScripts) defines the frozen set once as a non-writable, non-configurable worker-global.\n'
        + `if (Object.hasOwn(globalThis, ${global})) throw new TypeError("hotel primitive injections are already loaded");\n`
        + `Object.defineProperty(globalThis, ${global}, {value: hotelPrimitiveInjections, enumerable: false, writable: false, configurable: false});\n`;
    checkPackaged(mjs, entries, kinds, probeSpecs);
    let dts = header + "import type {Provider} from '../../policy-schema.js';\n";
    for (const [kindName, kind] of Object.entries(kinds)) dts += `import type {${kind.type.export} as ${kindName}Source} from '${kind.type.module}';\n`;
    dts += "import type * as probeSource from '../probe-page.js';\n";
    dts += 'export declare const inputDigest: string;\n';
    for (const [name, entry] of Object.entries(entries)) dts += entry.probe ? `export declare const ${name}: typeof probeSource.${name};\n` : `export declare const ${name}: typeof ${entry.kind}Source;\n`;
    dts += 'export interface HotelPrimitiveInjections {\n' + Object.keys(kinds).map(kindName => `  readonly ${kindName}: Readonly<Record<Provider, typeof ${kindName}Source>>;`).join('\n')
        + `\n  readonly probes: Readonly<{${probeNames.map(p => `${p}: typeof probeSource.${probeSpecs[p].entry}`).join('; ')}}>;\n}\n`;
    dts += 'export declare const hotelPrimitiveInjections: HotelPrimitiveInjections;\n';
    return {inputDigest, entries, files: {'injections.mjs': mjs, 'injections.d.mts': dts}};
}

/** Build the complete generated module alone through the shared production
 * helper, load it as importScripts would into an empty realm, and refuse unless
 * every packaged function is the reference text byte-for-byte (catches, e.g., a
 * top-level module binding that makes esbuild rename a nested local). */
function checkPackaged(mjs, entries, kinds, probeSpecs) {
    const {text} = bundleHotelScript({contents: mjs, resolveDir: generatedDirectory, sourcefile: 'injections.mjs'});
    const realm = vm.createContext({});
    try { loadHotelScript(realm, text); } catch (error) { throw new GenerationError('packaged evaluation', String(error?.message ?? error).slice(0, 200)); }
    const set = vm.runInContext(`globalThis[${JSON.stringify(packagedInjections.global)}]`, realm);
    const expected = [...Object.entries(kinds).flatMap(([kindName, kind]) => providers.map(p => [`${kindName}.${p}`, set?.[kindName]?.[p], kind.providers[p]])),
        ...Object.entries(probeSpecs).map(([probe, spec]) => [`probes.${probe}`, set?.probes?.[probe], spec.entry])];
    for (const [slot, fn, name] of expected) if (typeof fn !== 'function' || fn.toString() !== entries[name].text) throw new GenerationError('packaged text', `${slot} (${name}) differs from its reference in the packaged script`);
}

/** Names of the generated files that differ from (or are missing on) disk. */
export function staleFiles(result, directory = generatedDirectory) {
    return Object.entries(result.files).filter(([file, text]) => { try { return fs.readFileSync(path.join(directory, file), 'utf8') !== text; } catch { return true; } }).map(([file]) => file);
}

export function writeGenerated(result, directory = generatedDirectory) {
    fs.mkdirSync(directory, {recursive: true});
    for (const [file, text] of Object.entries(result.files)) if (staleFiles({files: {[file]: text}}, directory).length) fs.writeFileSync(path.join(directory, file), text);
}

/** Generate (verifying only when something changed) and write; returns the result. */
export function ensureGenerated({dist = false} = {}) {
    let result = generate({verify: false});
    if (staleFiles(result).length) { result = generate({verify: true}); writeGenerated(result); }
    if (dist) writeGenerated(result, distGeneratedDirectory);
    return result;
}

if (process.argv[1] && path.resolve(process.argv[1]) === generatorFile) {
    const args = process.argv.slice(2);
    try {
        if (args.includes('--check')) {
            const stale = staleFiles(generate({verify: true}));
            if (stale.length) { console.error(`Generated hotel primitives are stale: ${stale.join(', ')}. Run: node packages/browser-extension/generate-hotel-primitives.mjs`); process.exit(1); }
        } else ensureGenerated({dist: args.includes('--dist')});
    } catch (error) { console.error(error instanceof Error ? error.message : error); process.exit(1); }
}
