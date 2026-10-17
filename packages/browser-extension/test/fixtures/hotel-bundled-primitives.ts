// Ruling 7 artifact harness (pre-integration): build the packaged injections
// script from the generated module alone and the executor bundle from its own
// dependency graph, both through the shared production helper (hotel-build.mjs,
// the build-hotel.mjs code path). Load the injections script into a fresh worker
// realm as importScripts does, run the executor bundle there, construct the
// executor with its production constructor wiring, drive its normal dispatch
// with mocked browser APIs, and record exactly the functions it supplies to
// chrome.scripting.executeScript. N10b repeats this against the untouched final
// packaged worker and imported files.
import vm from 'node:vm';
import path from 'node:path';
import {createHash, randomBytes, webcrypto} from 'node:crypto';
import {buildSync, type BuildOptions} from 'esbuild';
import {packageDirectory, primitivesDirectory} from '../../generate-hotel-primitives.mjs';
import {bundleHotelScript, hotelBuildOptions, loadHotelScript, packagedInjections, repositoryRoot} from '../../hotel-build.mjs';
import type {PrimitiveInjections} from '../../src/hotel/connector/primitives/executor.js';
import type {Provider} from '../../src/hotel/connector/policy-schema.js';

/** Independent copy of the production options (a test asserts hotel-build.mjs still matches). */
export const productionBuildOptions: BuildOptions = {bundle: true, platform: 'browser', format: 'iife', target: 'chrome120', logLevel: 'silent', absWorkingDir: repositoryRoot};
export type InjectedKind = 'document' | 'capture' | 'network' | 'inline';
export type InlineProbe = 'pin' | 'href' | 'same' | 'ready';
export interface BundledInjection {kind: InjectedKind; probe?: InlineProbe; provider: Provider; world: 'MAIN' | 'ISOLATED'; path: string; func: (...args: any[]) => any; text: string; digest: string; bytes: number}

const owner = {clientId: '1'.repeat(32), operationId: '2'.repeat(32), epoch: '3'.repeat(32)};
const salt = 'a'.repeat(64);
// Marriott uses a search page so url.observe(current-document) reaches both URL probes.
const pages: Record<Provider, string> = {hilton: 'https://www.hilton.com/en/hilton-honors/login/', ihg: 'https://www.ihg.com/hotels/us/en/reservation', marriott: 'https://www.marriott.com/search/findHotels.mi?destinationAddress.destination=Miami&fromDate=2026-11-23&toDate=2026-11-25&numAdultsPerRoom=2&roomCount=1'};
const captures: Record<Provider, {method: 'sdk.read' | 'fetch.read'; params: Record<string, unknown>}> = {
    hilton: {method: 'sdk.read', params: {operation: 'hilton.session', salt}},
    ihg: {method: 'sdk.read', params: {operation: 'ihg.account', salt}},
    marriott: {method: 'fetch.read', params: {endpoint: 'marriott.session', input: {}, salt}},
};

export interface Bundle {text: string; inputs: string[]}
/** The executor bundle from its actual dependency graph. `prefix` adds unrelated
 * worker-side top-level bindings (tests); `options` are prohibited variants (tests). */
export function bundleExecutor(options: BuildOptions = {}, prefix = ''): Bundle {
    // Only the executor's own exports: the harness adds no module to the graph.
    const contents = `${prefix}import {HotelPrimitives, primitiveCapabilities} from ${JSON.stringify(path.join(primitivesDirectory, 'executor.ts'))};\nglobalThis.__hotelBundle = {HotelPrimitives, primitiveCapabilities};`;
    const entry = {contents, loader: 'js' as const, resolveDir: primitivesDirectory, sourcefile: 'artifact-harness.js'};
    if (!Object.keys(options).length) return bundleHotelScript(entry);
    const result = buildSync({...hotelBuildOptions, ...options, write: false, metafile: true, stdin: entry});
    return {text: result.outputFiles[0]!.text, inputs: Object.keys(result.metafile!.inputs).map(file => file === '<stdin>' ? file : path.resolve(repositoryRoot, file))};
}

/** The packaged injections script, built from the generated module alone exactly
 * as build-hotel.mjs builds its hotel-bundle.json entry. `contents` replaces the
 * module text (stale or altered variants); `options` are prohibited variants. */
export function bundleInjections({contents, options = {}}: {contents?: string; options?: BuildOptions} = {}): Bundle {
    const source = path.join(packageDirectory, packagedInjections.source);
    const entry = contents === undefined ? source : {contents, resolveDir: path.dirname(source), sourcefile: path.basename(source)};
    if (!Object.keys(options).length) return bundleHotelScript(entry);
    const result = buildSync({...hotelBuildOptions, ...options, write: false, metafile: true, ...(typeof entry === 'string' ? {entryPoints: [entry]} : {stdin: {loader: 'js', ...entry}})});
    return {text: result.outputFiles[0]!.text, inputs: Object.keys(result.metafile!.inputs).map(file => file === '<stdin>' ? file : path.resolve(repositoryRoot, file))};
}

/** A fresh worker realm with the packaged injections script loaded as importScripts does (`null`: not loaded). */
export function workerRealm(injections: string | null = bundleInjections().text): vm.Context {
    const realm = vm.createContext({URL, URLSearchParams, TextEncoder, TextDecoder, crypto: webcrypto, structuredClone, AbortController, setTimeout, clearTimeout, console});
    if (injections !== null) loadHotelScript(realm, injections);
    return realm;
}

/** Drive the bundled executor's own injection paths and record every func. */
export async function observeBundledInjections({executor = bundleExecutor().text, realm = workerRealm()}: {executor?: string; realm?: vm.Context} = {}): Promise<{records: BundledInjection[]; mapping: Record<'document' | 'capture' | 'network', Record<Provider, unknown>>; packaged: unknown}> {
    vm.runInContext(executor, realm);
    const {HotelPrimitives, primitiveCapabilities} = vm.runInContext('__hotelBundle', realm) as {HotelPrimitives: new (...args: any[]) => any; primitiveCapabilities: string[]};
    // Wire data is created in the bundle's realm, as Chrome/N1 would deliver it.
    const local = <T>(value: T): T => (vm.runInContext('JSON', realm) as JSON).parse(JSON.stringify(value));
    const opaqueHandle = (kind: string) => local({kind, id: randomBytes(16).toString('hex')});
    const records: BundledInjection[] = [];
    let mapping: Record<'document' | 'capture' | 'network', Record<Provider, unknown>> | undefined;
    for (const provider of ['hilton', 'ihg', 'marriott'] as const) {
        let step = 'documentForTab';
        const api = {tabs: {get: async () => ({id: 5, url: pages[provider]})}, scripting: {executeScript: async (script: any) => {
            // Classified by dispatch site: the pinning probe targets frameIds; during
            // url.observe the bounded href read takes no args and the same-document check one;
            // the existing binding's generic readiness read (2.10.1) is the attachment's documentIds read.
            const probe: InlineProbe | undefined = script.target.frameIds ? 'pin' : step === 'url' ? (script.args.length ? 'same' : 'href') : step === 'ready' ? 'ready' : undefined;
            const kind: InjectedKind = probe ? 'inline' : script.world === 'MAIN' ? (step === 'capture' ? 'capture' : 'network') : 'document';
            const text = String(script.func.toString());
            records.push({kind, ...(probe ? {probe} : {}), provider, world: script.world, path: step, func: script.func, text, digest: createHash('sha256').update(text).digest('hex'), bytes: Buffer.byteLength(text)});
            if (probe === 'pin' || probe === 'same') return [{documentId: 'harness-document', result: true}];
            if (probe === 'href') return [{documentId: 'harness-document', result: pages[provider]}];
            if (probe === 'ready') return [{documentId: 'harness-document', result: 'interactive'}];
            return [{documentId: 'harness-document', result: {ok: true, result: {}, handles: []}}];
        }}};
        // Production constructor wiring: no injections argument, so the executor reads the packaged set.
        const primitive = new HotelPrimitives(api, {resolve: async () => 5}, primitiveCapabilities);
        mapping ??= primitive.injections; // structural cross-check only; acceptance inputs are the observed funcs
        const context = {owner: local(owner), provider, deadline: Date.now() + 60000, signal: new AbortController().signal, bindHandle() {}, capture() {}, retainPrivateBytes() {}, report429: async () => {}};
        const execute = (method: string, params: Record<string, unknown>) => primitive.execute(local({protocol: 1, owner, requestId: opaqueHandle('node').id, method, params, deadline: context.deadline}), context).catch((error: any) => { if (process.env.HARNESS_DEBUG) console.log(step, method, error?.code ?? error); });
        const tab = opaqueHandle('tab');
        const document = await primitive.documentForTab(tab, context);
        step = 'ready'; await primitive.attachDocument(tab, context, {readiness: () => true});
        step = 'document.probe'; await execute('document.probe', {document, facts: ['document.ready']});
        step = 'url'; await execute('url.observe', {document, source: 'current-document'});
        step = 'capture'; await execute(captures[provider].method, {document, ...captures[provider].params});
        // Each provider's own observe endpoint (IHG registers none and is refused before injection).
        step = 'network.observe'; await execute('network.observe', {document, endpoint: provider === 'marriott' ? 'marriott.login-observer' : 'hilton.login-observer', durationMs: 2000});
        step = 'settle'; await primitive.settle(owner, Date.now() + 1000);
    }
    return {records, mapping: mapping!, packaged: vm.runInContext(`globalThis[${JSON.stringify(packagedInjections.global)}]`, realm)};
}

/** The bundled functions as constructor injections. Hilton and Marriott (N1d)
 * have observe endpoints; IHG's network slot is the bundle's mapping, Hilton's function. */
export function injectionsFrom(records: BundledInjection[], bundle?: {network: Record<Provider, unknown>}): PrimitiveInjections {
    const pick = (kind: InjectedKind, provider: Provider) => {
        const funcs = [...new Set(records.filter(r => r.kind === kind && r.provider === provider).map(r => r.func))];
        if (funcs.length !== 1) throw new Error(`bundled ${kind}.${provider}: expected one observed function, saw ${funcs.length}`);
        return funcs[0]!;
    };
    const network = pick('network', 'hilton'), marriottNetwork = pick('network', 'marriott');
    const probe = (name: InlineProbe) => {
        const funcs = [...new Set(records.filter(r => r.kind === 'inline' && r.probe === name).map(r => r.func))];
        if (funcs.length !== 1) throw new Error(`bundled ${name} probe: expected one observed function, saw ${funcs.length}`);
        return funcs[0]!;
    };
    if (bundle && (bundle.network.ihg !== network || bundle.network.marriott !== marriottNetwork)) throw new Error('bundled network mapping differs from the observed observers');
    return Object.freeze({
        document: Object.freeze({hilton: pick('document', 'hilton'), ihg: pick('document', 'ihg'), marriott: pick('document', 'marriott')}),
        capture: Object.freeze({hilton: pick('capture', 'hilton'), ihg: pick('capture', 'ihg'), marriott: pick('capture', 'marriott')}),
        network: Object.freeze({hilton: network, ihg: network, marriott: marriottNetwork}),
        probes: Object.freeze({pin: probe('pin'), href: probe('href'), same: probe('same'), ready: probe('ready')}),
    }) as unknown as PrimitiveInjections;
}
