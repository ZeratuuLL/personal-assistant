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
// Output: src/hotel/connector/primitives/generated/ (git-ignored). Run by the
// root precheck/pretest/prebuild hooks, the package pretest hook and
// build-hotel.mjs. `--check` fails when the files on disk are stale.
import {buildSync, version as esbuildVersion} from 'esbuild';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';

const generatorFile = fileURLToPath(import.meta.url);
export const packageDirectory = path.dirname(generatorFile);
export const primitivesDirectory = path.join(packageDirectory, 'src/hotel/connector/primitives');
export const generatedDirectory = path.join(primitivesDirectory, 'generated');
export const distGeneratedDirectory = path.resolve(packageDirectory, '../../dist/packages/browser-extension/src/hotel/connector/primitives/generated');
export const providers = Object.freeze(['hilton', 'ihg', 'marriott']);

/** Same printing options as build-hotel.mjs (plus the extraction global). */
export const serializeOptions = Object.freeze({bundle: true, write: false, platform: 'browser', format: 'iife', target: 'chrome120', keepNames: false, minify: false, globalName: 'kernel', logLevel: 'silent'});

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
 *   {core, provider, params, args}  composed (C1b-3/C1b-4): a wrapper that
 *       calls `core(<args>, provider, <self>)`; each part is {source, export}
 * `source` is a path relative to this package or {contents, resolveDir} (tests).
 */
export const manifest = Object.freeze({
    document: {legacyName: 'hotelDocumentPrimitive', world: 'ISOLATED', type: {module: '../document-page.js', export: 'hotelDocumentPrimitive'},
        freeAllowlist: [], globals: documentGlobals,
        entries: {hotelDocumentPrimitive: {source: 'src/hotel/connector/primitives/document-page.ts', export: 'hotelDocumentPrimitive'}},
        providers: {hilton: 'hotelDocumentPrimitive', ihg: 'hotelDocumentPrimitive', marriott: 'hotelDocumentPrimitive'}},
    capture: {legacyName: 'captureHotelRead', world: 'MAIN', type: {module: '../capture-page.js', export: 'captureHotelRead'},
        // Intentionally free: read lexically inside try/catch to detect page bindings. Never declared by generated code.
        freeAllowlist: ['APIGEE_APIKEY_VALUE', 'APIGEE_ENDPOINT'], globals: captureGlobals,
        entries: {captureHotelRead: {source: 'src/hotel/connector/primitives/capture-page.ts', export: 'captureHotelRead'}},
        providers: {hilton: 'captureHotelRead', ihg: 'captureHotelRead', marriott: 'captureHotelRead'}},
    network: {legacyName: 'hotelNetworkObservation', world: 'MAIN', type: {module: '../network-page.js', export: 'hotelNetworkObservation'},
        freeAllowlist: [], globals: networkGlobals,
        entries: {hotelNetworkObservation: {source: 'src/hotel/connector/primitives/network-page.ts', export: 'hotelNetworkObservation'}},
        providers: {hilton: 'hotelNetworkObservation', ihg: 'hotelNetworkObservation', marriott: 'hotelNetworkObservation'}},
});

export class GenerationError extends Error {
    constructor(rule, detail) { super(`hotel primitive generation refused (${rule}): ${detail}`); this.name = 'GenerationError'; this.rule = rule; }
}

const sha256 = text => createHash('sha256').update(text).digest('hex');
const identifier = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

function bundleText(build) {
    const result = buildSync({...serializeOptions, metafile: true, ...build});
    return {text: result.outputFiles[0].text, inputs: Object.keys(result.metafile.inputs)};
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
    if ('core' in spec) {
        for (const key of ['params', 'args']) if (typeof spec[key] !== 'string') throw new GenerationError('composed entry', `${name} needs ${key}`);
        const core = serializePart(spec.core, context), provider = serializePart(spec.provider, context);
        return `function ${name}(${spec.params}) {\nconst core = (${core});\nconst provider = (${provider});\nreturn core(${spec.args}, provider, ${name});\n}`;
    }
    return serializePart(spec, context);
}

/** Print every draft once through esbuild in IIFE position, the position the
 * shipped bundle prints them in, and read back each function's text. */
function canonicalize(drafts) {
    // Declarations, as in the generated module: a `const x = function x` form
    // would make esbuild rename the inner function name.
    for (const [name, text] of Object.entries(drafts)) if (!new RegExp(`^(?:async )?function ${name}\\(`).test(text)) throw new GenerationError('entry shape', name);
    const contents = Object.values(drafts).map(text => `export ${text}`).join('\n');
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

function verifyEntries(kinds, entries) {
    const analysis = analyzeIdentifiers(Object.fromEntries(Object.entries(entries).map(([name, entry]) => [name, entry.text])));
    for (const [name, entry] of Object.entries(entries)) {
        const kind = kinds[entry.kind], {free, globals} = analysis[name];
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
export function generate({kinds = manifest, verify = true, overrides = {}} = {}) {
    const inputs = [['generate-hotel-primitives.mjs', sha256(fs.readFileSync(generatorFile))], ['esbuild', esbuildVersion]];
    const drafts = {}, owners = {};
    for (const [kindName, kind] of Object.entries(kinds)) {
        if (JSON.stringify(Object.keys(kind.providers).sort()) !== JSON.stringify([...providers])) throw new GenerationError('provider map', kindName);
        for (const [name, spec] of Object.entries(kind.entries)) {
            if (Object.hasOwn(drafts, name)) throw new GenerationError('duplicate entry name', name);
            drafts[name] = draftEntry(name, spec, {inputs, overrides}); owners[name] = kindName;
        }
        for (const [provider, name] of Object.entries(kind.providers)) if (!Object.hasOwn(kind.entries, name)) throw new GenerationError('provider entry', `${kindName}.${provider} -> ${name}`);
    }
    const canonical = canonicalize(drafts), again = canonicalize(canonical);
    const entries = {};
    for (const [name, text] of Object.entries(canonical)) {
        if (again[name] !== text) throw new GenerationError('canonical printing', `${name} is not a fixed point of esbuild IIFE printing`);
        if (!new RegExp(`^(?:async )?function ${name}\\(`).test(text)) throw new GenerationError('entry shape', name);
        entries[name] = {kind: owners[name], text, digest: sha256(text), bytes: Buffer.byteLength(text)};
    }
    if (verify) verifyEntries(kinds, entries);
    const inputDigest = sha256(JSON.stringify(inputs.sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)));
    const header = '// GENERATED by packages/browser-extension/generate-hotel-primitives.mjs. Do not edit.\n// Regenerate: node packages/browser-extension/generate-hotel-primitives.mjs\n';
    let mjs = header + `export const inputDigest = ${JSON.stringify(inputDigest)};\n`;
    for (const [name, entry] of Object.entries(entries)) {
        mjs += `export ${entry.text}\n`;
        const legacy = kinds[entry.kind].legacyName;
        if (name !== legacy) mjs += `Object.defineProperty(${name}, "name", {value: ${JSON.stringify(legacy)}});\n`;
    }
    mjs += 'export const hotelPrimitiveInjections = Object.freeze({\n' + Object.entries(kinds).map(([kindName, kind]) =>
        `  ${kindName}: Object.freeze({${providers.map(p => `${p}: ${kind.providers[p]}`).join(', ')}})`).join(',\n') + '\n});\n';
    let dts = header + "import type {Provider} from '../../policy-schema.js';\n";
    for (const [kindName, kind] of Object.entries(kinds)) dts += `import type {${kind.type.export} as ${kindName}Source} from '${kind.type.module}';\n`;
    dts += 'export declare const inputDigest: string;\n';
    for (const [name, entry] of Object.entries(entries)) dts += `export declare const ${name}: typeof ${entry.kind}Source;\n`;
    dts += 'export declare const hotelPrimitiveInjections: {\n' + Object.keys(kinds).map(kindName => `  readonly ${kindName}: Readonly<Record<Provider, typeof ${kindName}Source>>;`).join('\n') + '\n};\n';
    return {inputDigest, entries, files: {'injections.mjs': mjs, 'injections.d.mts': dts}};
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
