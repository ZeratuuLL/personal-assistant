// Opt-in differential injection trace (C1b-T; C1b-D map §6.3, Ruling 3 item 3).
//
// Off unless HOTEL_INJECTION_TRACE=<directory> is set. When off, nothing here
// registers hooks, patches a realm or wraps a fixture: `tracer` is null and the
// primitive fixture takes exactly its untraced path.
//
// When on, every function the executor supplies to the fixture's
// chrome.scripting.executeScript is recorded per test file / test / sequence:
// kind (by identity in the injected set), provider (execution context), world,
// target, normalized arguments, result or error, completeness/limit fields,
// page-state transitions (`__hotelConnector*V1`) and the effects the fixture
// can observe without changing identity-sensitive behaviour: counted DOM reads,
// focus/click/value-setter/submit calls, dispatched events, DOM mutations,
// location and focus changes. Worker-side effects the fixture owns are recorded
// in the same sequence: executor commands and their results, handle binding,
// captures, retained private bytes, 429 reports, registered navigation and
// scrolls. Page `fetch` and provider SDK objects are not wrapped: the network
// observer restores `window.fetch` by identity and the SDK paths inspect
// descriptors, so wrapping them would change the traced behaviour. Their
// effects reach the trace through results, captures and state.
//
// Normalization (only explicitly identified nondeterminism): 32-hex opaque
// handle/owner IDs are renamed by first occurrence within a test (`H1`, `H2`,
// ...), randomUUID values likewise (`U1`, ...), the values of the timestamp
// keys in TIME_KEYS are masked, a run of identical consecutive document.wait
// polls is recorded once with its exact `polls` count, and for an injection
// that returns `timeout` (deadline passed mid-scan) each DOM-read kind is kept
// with its count masked.
// Identity relationships survive; security outcomes, action counts and
// deadline behaviour are not masked.
//
// Each test-file process writes one shard, `<dir>/<repo-relative file with
// '/' as '__'>.jsonl`, at exit. hotel-injection-trace.mjs merges shards into one
// canonical file and compares two traces.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {afterEach, beforeEach} from 'node:test';

export const traceDirectory = process.env.HOTEL_INJECTION_TRACE || undefined;
const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
/** Timestamp-valued keys whose values are masked (Date.now()-derived). */
export const TIME_KEYS: ReadonlySet<string> = new Set(['capturedAt', 'expiresAt', 'configurationExpiresAt', 'deadline', 'endValue']);
const HANDLE = /(?<![0-9a-f])[0-9a-f]{32}(?![0-9a-f])/g;
const UUID = /(?<![0-9a-f])[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?![0-9a-f])/g;
const MAX_LIST = 200;

type Json = null | boolean | number | string | Json[] | {[key: string]: Json};
interface TestState {seq: number; handles: Map<string, string>; uuids: Map<string, string>; fixtures: number; last: string; lastRecord?: Record<string, Json>}

const relative = (file: string | undefined) => file ? path.relative(repositoryRoot, path.resolve(file.startsWith('file:') ? fileURLToPath(file) : file)).split(path.sep).join('/') : '(unknown)';
const testFile = relative(process.argv[1]);
const records: Record<string, Json>[] = [];
const tests = new Map<string, TestState>();
const stack: string[] = [];
let overlapping = false;

const currentTest = () => stack.at(-1) ?? '(module)';
function state(test = currentTest()): TestState {
    let value = tests.get(test);
    if (!value) tests.set(test, value = {seq: 0, handles: new Map(), uuids: new Map(), fixtures: 0, last: ''});
    return value;
}
function emit(type: string, fields: Record<string, Json>, test = currentTest()): void {
    const s = state(test), body = JSON.stringify({type, ...fields});
    // A run of identical consecutive document.wait polls is one record whose
    // `polls` field keeps the exact number of injections (compared like any
    // other value; nothing is deleted).
    if (fields.polls !== undefined && body === s.last && s.lastRecord) { (s.lastRecord as {polls: number}).polls++; return; }
    s.last = body;
    const record: Record<string, Json> = {file: testFile, test, seq: s.seq++, type, ...fields};
    s.lastRecord = record;
    records.push(record);
}

if (traceDirectory) {
    beforeEach(t => { stack.push(t.fullName); emit('test', {}); });
    afterEach(t => {
        // Tests in one file run sequentially here; an out-of-order end means
        // concurrent tests, whose interleaving the trace would misattribute.
        if (stack.pop() !== t.fullName && !overlapping) { overlapping = true; emit('trace-error', {reason: 'overlapping tests'}, t.fullName); }
    });
    process.on('exit', () => {
        if (!records.length) return;
        fs.mkdirSync(traceDirectory, {recursive: true});
        fs.writeFileSync(path.join(traceDirectory, testFile.replaceAll('/', '__') + '.jsonl'), records.map(r => JSON.stringify(r)).join('\n') + '\n');
    });
}

const tag = (value: object) => Object.prototype.toString.call(value).slice(8, -1);
function renameAll(text: string, s: TestState): string {
    return text.replace(UUID, id => { let v = s.uuids.get(id); if (!v) s.uuids.set(id, v = 'U' + (s.uuids.size + 1)); return v; })
        .replace(HANDLE, id => { let v = s.handles.get(id); if (!v) s.handles.set(id, v = 'H' + (s.handles.size + 1)); return v; });
}

/** Deterministic, JSON-safe form. Insertion order is kept (it is observable). */
export function normalize(value: unknown, s: TestState = state(), describeNode?: (node: any) => string, key?: string, seen = new Set<object>()): Json {
    if (value === null || typeof value === 'boolean') return value;
    if (typeof value === 'number') {
        if (key !== undefined && TIME_KEYS.has(key)) return '<time>';
        return Number.isFinite(value) ? (Object.is(value, -0) ? '<-0>' : value) : `<${value}>`;
    }
    if (typeof value === 'string') return key !== undefined && TIME_KEYS.has(key) ? '<time>' : renameAll(value, s);
    if (value === undefined) return '<undefined>';
    if (typeof value === 'bigint') return `<bigint ${value}>`;
    if (typeof value === 'symbol') return `<symbol ${String(value.description)}>`;
    if (typeof value === 'function') return `<function ${renameAll(String((value as {name?: unknown}).name ?? ''), s)}>`;
    const object = value as Record<string, unknown>;
    if (seen.has(object)) return '<cycle>';
    seen.add(object);
    try {
        if (typeof (object as {nodeType?: unknown}).nodeType === 'number' && describeNode) return {$node: describeNode(object)};
        const t = tag(object);
        const recur = (v: unknown, k?: string) => normalize(v, s, describeNode, k, seen);
        if (Array.isArray(object)) return object.map(v => recur(v));
        if (t === 'Map') return {$map: [...(object as unknown as Map<unknown, unknown>)].map(([k, v]) => [recur(k), recur(v, typeof k === 'string' ? k : undefined)])};
        if (t === 'Set') return {$set: [...(object as unknown as Set<unknown>)].map(v => recur(v))};
        if (t === 'WeakSet' || t === 'WeakMap' || t === 'Promise') return `<${t}>`;
        if (t === 'Error' || object instanceof Error) {
            const e = object as unknown as Error & {code?: unknown};
            return {$error: recur(e.name), message: recur(e.message), ...(e.code === undefined ? {} : {code: recur(e.code)})};
        }
        const out: {[key: string]: Json} = {};
        for (const k of Object.keys(object)) out[renameAll(k, s)] = recur(object[k], k);
        return out;
    } finally { seen.delete(object); }
}

/** Completeness and limit fields wherever they occur in a result. */
function bounds(value: Json, at = 'result', out: Record<string, Json> = {}): Record<string, Json> {
    if (value && typeof value === 'object') {
        for (const [k, v] of Array.isArray(value) ? value.map((v, i) => [String(i), v] as const) : Object.entries(value)) {
            const p = Array.isArray(value) ? `${at}[${k}]` : `${at}.${k}`;
            if (['complete', 'completeness', 'limit', 'limits', 'truncated'].includes(k)) out[p] = v;
            else bounds(v, p, out);
        }
    }
    return out;
}

export interface InjectionSet {document: Record<string, unknown>; capture: Record<string, unknown>; network: Record<string, unknown>; probes: Record<string, unknown>}
interface Effects {reads: Record<string, number>; calls: Json[]; events: Json[]; mutations: Json[]; dropped: number}
interface Page {active: Effects[]; describe: (node: any) => string; pending: unknown[]; observer: {takeRecords(): unknown[]}}

const READS: [string, string, 'get' | 'value'][] = [
    ['Document', 'title', 'get'], ['Node', 'textContent', 'get'], ['Element', 'getAttribute', 'value'], ['Element', 'hasAttribute', 'value'],
    ['Element', 'querySelector', 'value'], ['Element', 'querySelectorAll', 'value'], ['Document', 'querySelector', 'value'], ['Document', 'querySelectorAll', 'value'],
    ['Document', 'getElementById', 'value'], ['Element', 'closest', 'value'], ['Element', 'matches', 'value'], ['Element', 'getBoundingClientRect', 'value'],
    ['HTMLElement', 'getClientRects', 'value'], ['Element', 'getClientRects', 'value'], ['HTMLInputElement', 'value', 'get'], ['HTMLInputElement', 'checked', 'get'],
];
const CALLS: [string, string, 'set' | 'value'][] = [
    ['HTMLElement', 'click', 'value'], ['HTMLElement', 'focus', 'value'], ['HTMLElement', 'blur', 'value'], ['HTMLInputElement', 'value', 'set'],
    ['HTMLInputElement', 'checked', 'set'], ['HTMLFormElement', 'submit', 'value'], ['HTMLFormElement', 'requestSubmit', 'value'],
];
const EVENTS = ['click', 'dblclick', 'mousedown', 'mouseup', 'pointerdown', 'pointerup', 'focus', 'blur', 'focusin', 'focusout', 'keydown', 'keyup', 'keypress', 'beforeinput', 'input', 'change', 'submit', 'reset', 'scroll'];

const expired = (outcome: Record<string, Json>) => {
    const result = outcome.result as {ok?: unknown; code?: unknown} | null | undefined;
    return !!result && typeof result === 'object' && result.ok === false && result.code === 'timeout';
};
const pages = new WeakMap<object, Page>();
/** Instrument one page realm once. Wrappers forward `this` and arguments
 * unchanged and count only while an injection is running. */
function instrument(win: any): Page {
    const existing = pages.get(win);
    if (existing) return existing;
    const native = (owner: string, name: string) => Object.getOwnPropertyDescriptor(win[owner].prototype, name)?.get as ((this: unknown) => any) | undefined;
    const parentNode = native('Node', 'parentNode')!, nodeName = native('Node', 'nodeName')!, previous = native('Element', 'previousElementSibling')!;
    const idOf = native('Element', 'id')!;
    let describing = false;
    const describe = (node: any): string => {
        describing = true;
        try {
            const parts: string[] = [];
            for (let n = node, i = 0; n && i < 64; n = parentNode.call(n), i++) {
                const name = String(nodeName.call(n)).toLowerCase();
                if (name === '#document') { parts.push('#document'); break; }
                if (n.nodeType !== 1) { parts.push(name); continue; }
                let index = 0; for (let p = previous.call(n); p; p = previous.call(p)) index++;
                const id = idOf.call(n);
                parts.push(`${name}${id ? '#' + id : ''}:${index}`);
            }
            return parts.reverse().join('>');
        } finally { describing = false; }
    };
    const page: Page = {active: [], describe, pending: [], observer: {takeRecords: () => []}};
    const current = () => describing ? undefined : page.active.at(-1);
    const wrap = (owner: string, name: string, kind: 'get' | 'set' | 'value', record: (effects: Effects, self: unknown, args: unknown[]) => void) => {
        const proto = win[owner]?.prototype;
        const descriptor = proto && Object.getOwnPropertyDescriptor(proto, name);
        if (!descriptor || !descriptor.configurable) return;
        const original = descriptor[kind] as ((...args: unknown[]) => unknown) | undefined;
        if (typeof original !== 'function') return;
        const replacement = {[name](this: unknown, ...args: unknown[]) { const effects = current(); if (effects) record(effects, this, args); return Reflect.apply(original, this, args); }}[name]!;
        Object.defineProperty(proto, name, {...descriptor, [kind]: replacement});
    };
    for (const [owner, name, kind] of READS) wrap(owner, name, kind, effects => { const k = `${owner}.${name}`; effects.reads[k] = (effects.reads[k] ?? 0) + 1; });
    for (const [owner, name, kind] of CALLS) wrap(owner, name, kind, (effects, self, args) => {
        if (effects.calls.length >= MAX_LIST) { effects.dropped++; return; }
        effects.calls.push({call: `${owner}.${name}${kind === 'set' ? '=' : ''}`, target: self && typeof self === 'object' ? describe(self) : String(self), ...(kind === 'set' ? {value: typeof args[0] === 'string' || typeof args[0] === 'boolean' ? args[0] : String(args[0])} : {})});
    });
    for (const type of EVENTS) win.addEventListener(type, (event: any) => {
        const effects = current(); if (!effects) return;
        if (effects.events.length >= MAX_LIST) { effects.dropped++; return; }
        effects.events.push({type, target: event.target && typeof event.target === 'object' && 'nodeType' in event.target ? describe(event.target) : '#window'});
    }, true);
    if (typeof win.MutationObserver === 'function') {
        const observer = new win.MutationObserver((list: unknown[]) => { if (page.active.length) page.pending.push(...list); });
        observer.observe(win.document, {subtree: true, childList: true, attributes: true, characterData: true});
        page.observer = observer;
    }
    pages.set(win, page);
    return page;
}

export interface FixtureTracer {
    executeScript<F extends (script: any) => Promise<any>>(run: F): F;
    context(context: Record<string, any>): void;
    navigate<F extends (...args: any[]) => any>(navigate: F): F;
    primitive(primitive: Record<string, any>): void;
    window(win: any): void;
}

/** One fixture's tracer, or null when tracing is off. */
export function fixtureTracer(win: any, injections: InjectionSet): FixtureTracer | null {
    if (!traceDirectory) return null;
    const page = instrument(win);
    const test = currentTest(), s = state(test), fixture = s.fixtures++;
    const n = (value: unknown, key?: string) => normalize(value, s, page.describe, key);
    const record = (type: string, fields: Record<string, Json>) => emit(type, {fixture, ...fields}, test);
    const kindOf = (func: unknown, provider: string): string => {
        for (const [name, probe] of Object.entries(injections.probes)) if (probe === func) return `probe.${name}`;
        for (const kind of ['document', 'capture', 'network'] as const) {
            if (injections[kind][provider] === func) return kind;
            if (Object.values(injections[kind]).includes(func)) return `${kind}(other-provider)`;
        }
        return `foreign:${String((func as {name?: unknown})?.name ?? '')}`;
    };
    const stateKeys = ['__hotelConnectorDocumentsV1', '__hotelConnectorWritesV1', '__hotelConnectorEchoWritesV1', '__hotelConnectorNetworkV1'];
    let lastState = '';
    let provider = (): string => 'unknown';
    const take = (effects: Effects) => {
        const list = [...page.pending, ...page.observer.takeRecords()]; page.pending.length = 0;
        for (const m of list as any[]) {
            if (effects.mutations.length >= MAX_LIST) { effects.dropped++; continue; }
            effects.mutations.push({type: m.type, target: page.describe(m.target), ...(m.attributeName ? {attribute: m.attributeName} : {}), ...(m.addedNodes?.length ? {added: m.addedNodes.length} : {}), ...(m.removedNodes?.length ? {removed: m.removedNodes.length} : {})});
        }
    };
    return {
        executeScript(run) {
            return (async (script: any) => {
                const fields: Record<string, Json> = {kind: kindOf(script.func, provider()), provider: provider(), world: script.world ?? '<default>',
                    target: n(script.target), injectImmediately: script.injectImmediately ?? '<undefined>', args: n(JSON.parse(JSON.stringify(script.args ?? null)))}; // as the page receives them
                const effects: Effects = {reads: {}, calls: [], events: [], mutations: [], dropped: 0};
                const before = {href: String(win.location.href), focus: win.document.activeElement ? page.describe(win.document.activeElement) : null};
                take({reads: {}, calls: [], events: [], mutations: [], dropped: 0}); // discard mutations made outside injections
                page.active.push(effects);
                let outcome: Record<string, Json>;
                let reply: unknown, failure: unknown, failed = false;
                try { reply = await run(script); } catch (error) { failed = true; failure = error; }
                finally {
                    take(effects);
                    const index = page.active.lastIndexOf(effects); if (index >= 0) page.active.splice(index, 1);
                }
                if (failed) outcome = {error: n(failure)};
                else {
                    const frames = Array.isArray(reply) ? reply : [];
                    const result = frames.length === 1 ? n((frames[0] as {result?: unknown}).result) : null;
                    outcome = {frames: frames.length, result, bounds: result === null ? {} : bounds(result)};
                }
                const after = {href: String(win.location.href), focus: win.document.activeElement ? page.describe(win.document.activeElement) : null};
                const snapshot = JSON.stringify(n(Object.fromEntries(stateKeys.map(k => [k, win[k]]))));
                const changed = snapshot !== lastState; lastState = snapshot;
                const poll = (script.args?.[0] as {operation?: unknown} | undefined)?.operation === 'document.wait';
                record('injection', {...fields, ...(poll ? {polls: 1} : {}), ...outcome,
                    // An injection that returns `timeout` stopped when its page-side
                    // Date.now() check passed the deadline, so how many reads of each kind
                    // it did is wall-clock dependent: the kinds are kept, only counts masked.
                    effects: {reads: Object.fromEntries(Object.entries(effects.reads).sort(([a], [b]) => a < b ? -1 : 1).map(([k, v]) => [k, expired(outcome) ? '<timing>' : v])), calls: effects.calls, events: effects.events, mutations: effects.mutations, dropped: effects.dropped,
                        ...(before.href !== after.href ? {navigation: {from: n(before.href), to: n(after.href)}} : {}), ...(before.focus !== after.focus ? {focus: {from: before.focus, to: after.focus}} : {})},
                    state: changed ? JSON.parse(snapshot) as Json : '<unchanged>'});
                if (failed) throw failure;
                return reply;
            }) as typeof run;
        },
        context(context) {
            provider = () => String(context.provider);
            for (const name of ['bindHandle', 'capture', 'retainPrivateBytes', 'report429'] as const) {
                const original = context[name] as (...args: unknown[]) => unknown;
                context[name] = (...args: unknown[]) => {
                    const fields: Record<string, Json> = {name, args: n(args)};
                    try { const value = original(...args); if (value && typeof (value as Promise<unknown>).then === 'function') { record('context', {...fields, async: true}); return value; } record('context', fields); return value; }
                    catch (error) { record('context', {...fields, error: n(error)}); throw error; }
                };
            }
        },
        navigate(navigate) {
            return (async (...args: unknown[]) => {
                record('navigate', {args: n(args)});
                try { const value = await navigate(...args); record('navigate-result', {result: n(value)}); return value; }
                catch (error) { record('navigate-result', {error: n(error)}); throw error; }
            }) as unknown as typeof navigate;
        },
        primitive(primitive) {
            for (const name of ['execute', 'documentForTab', 'settle', 'confirmClosedTabs'] as const) {
                const original = primitive[name] as (...args: unknown[]) => unknown;
                if (typeof original !== 'function') continue;
                primitive[name] = function(this: unknown, ...args: unknown[]) {
                    const call: Record<string, Json> = name === 'execute' ? {method: n((args[0] as {method?: unknown})?.method), params: n((args[0] as {params?: unknown})?.params), timeoutMs: n((args[0] as {timeoutMs?: unknown})?.timeoutMs)} : {args: n(args.slice(0, 1))};
                    record('call', {name, ...call});
                    let value: unknown;
                    try { value = Reflect.apply(original, this, args); }
                    catch (error) { record('call-result', {name, error: n(error)}); throw error; }
                    if (value && typeof (value as Promise<unknown>).then === 'function') return (value as Promise<unknown>).then(v => { record('call-result', {name, result: n(v)}); return v; }, error => { record('call-result', {name, error: n(error)}); throw error; });
                    record('call-result', {name, result: n(value)});
                    return value;
                };
            }
        },
        window(target) {
            const scroll = target.scrollBy;
            target.scrollBy = (...args: unknown[]) => { record('scroll', {args: n(args)}); return scroll(...args); };
        },
    };
}

/** The executor-bundle dispatch observation (module setup), recorded once per file. */
export function traceDispatch(observed: readonly {kind: string; probe?: string; provider: string; world: string; path: string}[]): void {
    if (!traceDirectory) return;
    for (const r of observed) emit('dispatch', {kind: r.kind, probe: r.probe ?? null, provider: r.provider, world: r.world, path: r.path}, '(module)');
}
