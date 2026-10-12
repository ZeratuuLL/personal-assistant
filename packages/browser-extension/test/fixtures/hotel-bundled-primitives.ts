// Ruling 4 artifact harness (pre-integration): bundle executor.ts from the
// current dependency graph with the production build-hotel.mjs options, run the
// bundle in its own realm with mocked browser APIs, drive its normal dispatch,
// and record exactly the functions it supplies to chrome.scripting.executeScript.
// The connector is not yet in hotel-bundle.json; N10b repeats this against the
// untouched built worker artifact.
import vm from 'node:vm';
import path from 'node:path';
import {createHash, randomBytes, webcrypto} from 'node:crypto';
import {buildSync, type BuildOptions} from 'esbuild';
import {primitivesDirectory} from '../../generate-hotel-primitives.mjs';
import type {PrimitiveInjections} from '../../src/hotel/connector/primitives/executor.js';
import type {Provider} from '../../src/hotel/connector/policy-schema.js';

/** Exactly the build-hotel.mjs options (a test asserts its source still matches). */
export const productionBuildOptions: BuildOptions = {bundle: true, platform: 'browser', format: 'iife', target: 'chrome120', logLevel: 'silent'};
export type InjectedKind = 'document' | 'capture' | 'network' | 'inline';
export interface BundledInjection {kind: InjectedKind; provider: Provider; world: 'MAIN' | 'ISOLATED'; path: string; func: (...args: any[]) => any; text: string; digest: string; bytes: number}

const owner = {clientId: '1'.repeat(32), operationId: '2'.repeat(32), epoch: '3'.repeat(32)};
const salt = 'a'.repeat(64);
const pages: Record<Provider, string> = {hilton: 'https://www.hilton.com/en/hilton-honors/login/', ihg: 'https://www.ihg.com/hotels/us/en/reservation', marriott: 'https://www.marriott.com/'};
const captures: Record<Provider, {method: 'sdk.read' | 'fetch.read'; params: Record<string, unknown>}> = {
    hilton: {method: 'sdk.read', params: {operation: 'hilton.session', salt}},
    ihg: {method: 'sdk.read', params: {operation: 'ihg.account', salt}},
    marriott: {method: 'fetch.read', params: {endpoint: 'marriott.session', input: {}, salt}},
};

export function bundleExecutor(options: BuildOptions = {}): string {
    // Only the executor's own exports: the harness adds no module to the graph.
    const contents = `import {HotelPrimitives, primitiveCapabilities} from ${JSON.stringify(path.join(primitivesDirectory, 'executor.ts'))};\nglobalThis.__hotelBundle = {HotelPrimitives, primitiveCapabilities};`;
    return buildSync({...productionBuildOptions, ...options, write: false, stdin: {contents, loader: 'js', resolveDir: primitivesDirectory, sourcefile: 'artifact-harness.js'}}).outputFiles[0]!.text;
}

/** Drive the bundled executor's own injection paths and record every func. */
export async function observeBundledInjections(bundle = bundleExecutor()): Promise<{records: BundledInjection[]; mapping: Record<'document' | 'capture' | 'network', Record<Provider, unknown>>}> {
    const realm = vm.createContext({URL, URLSearchParams, TextEncoder, TextDecoder, crypto: webcrypto, structuredClone, AbortController, setTimeout, clearTimeout, console});
    vm.runInContext(bundle, realm);
    const {HotelPrimitives, primitiveCapabilities} = vm.runInContext('__hotelBundle', realm) as {HotelPrimitives: new (...args: any[]) => any; primitiveCapabilities: string[]};
    // Wire data is created in the bundle's realm, as Chrome/N1 would deliver it.
    const local = <T>(value: T): T => (vm.runInContext('JSON', realm) as JSON).parse(JSON.stringify(value));
    const opaqueHandle = (kind: string) => local({kind, id: randomBytes(16).toString('hex')});
    const records: BundledInjection[] = [];
    let mapping: Record<'document' | 'capture' | 'network', Record<Provider, unknown>> | undefined;
    for (const provider of ['hilton', 'ihg', 'marriott'] as const) {
        let step = 'documentForTab';
        const api = {tabs: {get: async () => ({id: 5, url: pages[provider]})}, scripting: {executeScript: async (script: any) => {
            const inline = !!script.target.frameIds || step === 'url';
            const kind: InjectedKind = inline ? 'inline' : script.world === 'MAIN' ? (step === 'capture' ? 'capture' : 'network') : 'document';
            const text = String(script.func.toString());
            records.push({kind, provider, world: script.world, path: step, func: script.func, text, digest: createHash('sha256').update(text).digest('hex'), bytes: Buffer.byteLength(text)});
            if (script.target.frameIds) return [{documentId: 'harness-document', result: true}];
            return [{documentId: 'harness-document', result: {ok: true, result: {}, handles: []}}];
        }}};
        const primitive = new HotelPrimitives(api, {resolve: async () => 5}, primitiveCapabilities);
        mapping ??= primitive.injections; // structural cross-check only; acceptance inputs are the observed funcs
        const context = {owner: local(owner), provider, deadline: Date.now() + 60000, signal: new AbortController().signal, bindHandle() {}, capture() {}, retainPrivateBytes() {}, report429: async () => {}};
        const execute = (method: string, params: Record<string, unknown>) => primitive.execute(local({protocol: 1, owner, requestId: opaqueHandle('node').id, method, params, deadline: context.deadline}), context).catch((error: any) => { if (process.env.HARNESS_DEBUG) console.log(step, method, error?.code ?? error); });
        const document = await primitive.documentForTab(opaqueHandle('tab'), context);
        step = 'document.probe'; await execute('document.probe', {document, facts: ['document.ready']});
        step = 'capture'; await execute(captures[provider].method, {document, ...captures[provider].params});
        step = 'network.observe'; await execute('network.observe', {document, endpoint: 'hilton.login-observer', durationMs: 2000});
        step = 'settle'; await primitive.settle(owner, Date.now() + 1000);
    }
    return {records, mapping: mapping!};
}

/** The bundled functions as constructor injections. Only Hilton has an observe
 * endpoint; the other providers' network slot is the bundle's own mapping. */
export function injectionsFrom(records: BundledInjection[], bundle?: {network: Record<Provider, unknown>}): PrimitiveInjections {
    const pick = (kind: InjectedKind, provider: Provider) => {
        const funcs = [...new Set(records.filter(r => r.kind === kind && r.provider === provider).map(r => r.func))];
        if (funcs.length !== 1) throw new Error(`bundled ${kind}.${provider}: expected one observed function, saw ${funcs.length}`);
        return funcs[0]!;
    };
    const network = pick('network', 'hilton');
    if (bundle && (bundle.network.ihg !== network || bundle.network.marriott !== network)) throw new Error('bundled network mapping differs per provider');
    return Object.freeze({
        document: Object.freeze({hilton: pick('document', 'hilton'), ihg: pick('document', 'ihg'), marriott: pick('document', 'marriott')}),
        capture: Object.freeze({hilton: pick('capture', 'hilton'), ihg: pick('capture', 'ihg'), marriott: pick('capture', 'marriott')}),
        network: Object.freeze({hilton: network, ihg: network, marriott: network}),
    }) as unknown as PrimitiveInjections;
}
