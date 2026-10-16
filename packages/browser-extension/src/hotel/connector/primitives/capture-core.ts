import type {CapturedRead} from './projection.js';
import type {EndpointClass} from '../policy-schema.js';
import type {SdkOperation, EndpointId, configurationContinuations} from '../security-registry.js';
import type {ReadContinuity} from './document-core.js';

export interface PricingCacheSelection {value:string;origin:'existing'|'ephemeral'}
export interface CaptureRequest {
    href: string; origin: string; deadline: number;
    source: SdkOperation | EndpointId;
    fetch?: {rule: Omit<EndpointClass, 'input' | 'projection'>; input: Record<string, unknown>; query?: string; operationName?: string; originalOperationName?: string; maxBytes: number;
        bindings: {sink: string; value: unknown}[]; continuation?:keyof typeof configurationContinuations; configuration?:CapturedRead['configuration']; pricingCache?:PricingCacheSelection};
}
export type CaptureReply = {ok: true; capture: CapturedRead; pricingCache?:PricingCacheSelection} | {ok: false; code: 'document-changed' | 'unauthorized-origin' | 'unauthorized-endpoint' | 'timeout' | 'oversized' | 'network-error' | 'redirect-refused' | 'incomplete'; pricingCache?:PricingCacheSelection};
export type CaptureFailure = Extract<CaptureReply, {ok: false}>['code'];
export type CaptureRule = NonNullable<CaptureRequest['fetch']>['rule'];
export type PageFactMode = 'all' | 'refusal' | 'negative' | 'app' | 'form';
export interface PageFacts {password: boolean; signin: boolean; refusal: boolean; challenge: boolean; app: boolean; negativeForm: boolean; header: 'conflict' | 'sign-out' | 'sign-in' | 'fallback' | 'none'}
/** Header sign-in/sign-out classification of one page-facts walk, set by the provider's headerFacts hook. */
export interface HeaderSeen {signin: boolean; fallback: boolean; signout: boolean}

/** The capture result slots a provider hook may set. Every key is an own
 * property, so the core never reads a page-realm prototype for them. */
export interface CaptureOutput {
    value: unknown; before: unknown; after: unknown;
    configuration: CapturedRead['configuration'];
    /** Returned on every reply once set, failures included (fail() reads it). */
    pricingCache: PricingCacheSelection | undefined;
    /** Rechecked after the read, before the reply. */
    verifyPrivateSources: () => boolean;
}

/** Core helpers handed to a provider module once, before any page read. */
export interface CaptureContext {
    request: CaptureRequest; out: CaptureOutput; facts: CapturedRead['facts']; privateRequestValues: string[]; originalDocument: Document;
    own: (v: unknown, key: string) => any; path: (v: unknown, keys: string[]) => any; registeredMethod: (receiver: unknown, name: string) => unknown;
    fact: (id: string, value: any) => void; truth: (v: unknown) => string; copy: (v: unknown) => any;
    wait: <T>(promise: Promise<T>) => Promise<T>; pageFacts: (mode?: PageFactMode) => PageFacts;
}

/** One SDK read: `run` performs it synchronously up to its single awaited
 * promise (returned, or undefined for a fully synchronous read); the core
 * awaits exactly that promise, then calls `after`. */
export interface CaptureSdkOperation {run: () => Promise<void> | undefined; after: (() => void) | undefined}

/** Hooks a provider module returns. Every key is required (undefined when the
 * provider has none) so that the MAIN-world core reads own properties only.
 * The undefined default is the result the read yields when no provider code runs. */
export interface CaptureHooks {
    /** B3-U: the route rule of this request when its registered source and SDK/fetch
     * shape make it an eligible read; undefined otherwise (exact href). Dispatch only:
     * the worker's comparison and exact rebase decide whether a capture is retained. */
    readContinuity: (() => ReadContinuity | undefined) | undefined;
    /** Whether this read records document.root-same (read before the pin check). */
    rootCheck: (() => boolean) | undefined;
    /** Elements of a page-facts walk whose bounded rendered text is computed (one matches() call per visible element). */
    renderedSelector: string | undefined;
    /** Header sign-in/sign-out classification for one visible element of a page-facts walk. */
    headerFacts: ((el: Element, header: Element | null, label: string | null, normalizedLabel: string | null, renderedText: string | null, seen: HeaderSeen) => void) | undefined;
    /** The provider's negative sign-in form fact (mode 'form'). Default: false. */
    negativeForm: ((formNodes: Element[], rendered: (root: Element) => string | null) => boolean) | undefined;
    /** The registered SDK read for this source, or undefined (unauthorized-endpoint). */
    sdk: ((source: CaptureRequest['source']) => CaptureSdkOperation | undefined) | undefined;
    /** Provider fetch preparation after the generic URL/bindings build; returns a refusal code. */
    prepareFetch: ((rule: CaptureRule, url: URL, headers: Record<string, string>, input: any, operationName: string | undefined) => CaptureFailure | undefined) | undefined;
    /** Whether a response with this completeness header is status-only. */
    statusOnlyCompleteness: ((rule: CaptureRule, completeness: string | null) => boolean) | undefined;
    /** Provider facts after a non-status-only fetch, before the GraphQL envelope facts. */
    afterFetch: ((rule: CaptureRule) => void) | undefined;
    /** Provider response facts after the GraphQL envelope facts. */
    responseFacts: ((value: unknown) => void) | undefined;
}
export type CaptureProvider = (ctx: CaptureContext) => CaptureHooks;
/** Signature of the generated capture dispatcher (the generated module's types
 * reference it; capture-page.ts re-exports the generated function itself). */
export declare const captureHotelEntry: (request: CaptureRequest) => Promise<CaptureReply>;

/** Fixed MAIN-world capture core. Serialized alone and composed with exactly
 * one provider module per invocation (generated dispatcher); keep all helpers
 * inside it. Only connector-built data enters; no function, callable path,
 * arbitrary URL, header or script comes from an ordinary caller. The return
 * travels directly to the extension worker, never to the CLI. `self` is the
 * dispatched entry (capture never re-enters). */
export async function captureHotelCore(request: CaptureRequest, provider: CaptureProvider | null, self: (request: CaptureRequest) => Promise<CaptureReply>): Promise<CaptureReply> {
    void self;
    const own = (v: unknown, key: string): any => { if (!v || !['object', 'function'].includes(typeof v)) return undefined; const d = Object.getOwnPropertyDescriptor(v, key); return d && Object.hasOwn(d, 'value') ? d.value : undefined; };
    const path = (v: unknown, keys: string[]): any => keys.reduce(own, v);
    const registeredMethod = (receiver: unknown, name: string): unknown => {
        let value = receiver;
        for (let depth = 0; value && typeof value === 'object' && depth < 8; depth++, value = Object.getPrototypeOf(value)) {
            const descriptor = Object.getOwnPropertyDescriptor(value, name);
            if (descriptor) return Object.hasOwn(descriptor, 'value') ? descriptor.value : undefined;
        }
        return undefined;
    };
    const facts: CapturedRead['facts'] = [];
    const privateRequestValues:string[]=[];
    const fact = (id: string, value: any) => facts.push({id, value});
    const truth = (v: unknown) => v === true ? 'true' : v === false ? 'false' : v === undefined ? 'absent' : 'other';
    // Copy only own data, with bounded recursion and bytes, before yielding control.
    // Accessors/toJSON/functions/prototypes never enter a captured SDK result.
    let copyBytes = 0, copyNodes = 0;
    const copy = (v: unknown, depth = 0): any => {
        if (++copyNodes > 24000 || depth > 32) throw new Error('incomplete');
        copyBytes += 8; if (copyBytes > 65536) throw new Error('oversized');
        if (v === undefined) return undefined;
        if (v === null || typeof v === 'boolean' || typeof v === 'number') { copyBytes += 24; if (copyBytes > 65536) throw new Error('oversized'); return v; }
        if (typeof v === 'string') { copyBytes += new TextEncoder().encode(JSON.stringify(v)).length + 8; if (copyBytes > 65536) throw new Error('oversized'); return v; }
        if (typeof v !== 'object') return undefined;
        if (Array.isArray(v)) { copyBytes += v.length * 5 + 2; if (copyBytes > 65536) throw new Error('oversized'); if (v.length > 24000) throw new Error('incomplete'); return Array.from({length: v.length}, (_, i) => copy(own(v, String(i)), depth + 1)); }
        copyBytes += 2;
        const output: Record<string, unknown> = Object.create(null);
        const keys = Reflect.ownKeys(v);
        if (keys.length > 1024) throw new Error('incomplete');
        for (const key of keys) if (typeof key === 'string' && /^[A-Za-z_][A-Za-z_0-9-]{0,95}$/.test(key) && !['__proto__', 'constructor', 'prototype'].includes(key)) { copyBytes += new TextEncoder().encode(JSON.stringify(key)).length + 2; if (copyBytes > 65536) throw new Error('oversized'); output[key] = copy(own(v, key), depth + 1); }
        return output;
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const wait = async <T>(promise: Promise<T>): Promise<T> => {
        try { return await Promise.race([promise, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), Math.max(0, request.deadline - Date.now())); })]); }
        finally { clearTimeout(timer); }
    };
    // Value-free visible facts use a bounded walk, never body textContent.
    const pageFacts = (mode: PageFactMode = 'all'): PageFacts => {
        const seen = new Set<Node>(), formNodes: Element[] = [];
        const touch = (node: Node) => { if (Date.now() >= request.deadline) throw new Error('timeout'); if (!seen.has(node)) { if (seen.size >= 12000) throw new Error('incomplete'); seen.add(node); } };
        let password = false, refusal = false, challenge = false, app = false;
        const header: HeaderSeen = {signin: false, fallback: false, signout: false};
        const rendered = (root: Element): string | null => {
            let value = '';
            const visit = (node: Node, depth: number): boolean => {
                touch(node); if (depth > 64) throw new Error('incomplete');
                if (node.nodeType === 3) { const part = node.nodeValue ?? ''; if (value.length + part.length > 512) return false; value += part + ' '; return true; }
                if (node.nodeType !== 1) return true;
                const el = node as Element, style = getComputedStyle(el);
                if (el.hasAttribute('hidden') || el.hasAttribute('inert') || el.getAttribute('aria-hidden') === 'true' || style.display === 'none' || ['hidden', 'collapse'].includes(style.visibility)) return true;
                if (el.matches('script,style,template,noscript,input,textarea,select,iframe,svg')) return false;
                for (const child of el.childNodes) if (!visit(child, depth + 1)) return false;
                return true;
            };
            if (!visit(root, 0)) return null;
            const normalized = value.normalize('NFKC').replace(/\s+/g, ' ').trim();
            return normalized.length <= 512 ? normalized : null;
        };
        const walker = document.createTreeWalker(document, 0xffffffff);
        let node: Node | null;
        while ((node = walker.nextNode())) {
            touch(node);
            if (node.nodeType !== 1) continue;
            const el = node as Element;
            if (mode === 'app') { app ||= el.matches('script#__NEXT_DATA__,script[src*="/_next/static/"]'); continue; }
            if (mode === 'refusal' && !el.matches('h1,h2,[role="alert"]')) continue;
            if (mode === 'negative' && !el.matches('input[type="password"],button,a,[role="button"]')) continue;
            let visible = el.getClientRects().length > 0, depth = 0;
            for (let p: Element | null = el; p && visible; p = p.parentElement) {
                touch(p); if (++depth > 64) throw new Error('incomplete');
                const style = getComputedStyle(p);
                if (p.hasAttribute('hidden') || p.hasAttribute('inert') || p.getAttribute('aria-hidden') === 'true' || style.display === 'none' || style.visibility === 'hidden') visible = false;
            }
            if (!visible) continue;
            if (mode === 'form') { formNodes.push(el); continue; }
            let text = '';
            for (const child of el.childNodes) { touch(child); if (child.nodeType === 3) { const value = child.nodeValue ?? ''; if (value.length + text.length > 512) { text = ''; break; } text += value; } }
            text = text.trim();
            password ||= el.matches('input[type="password"]');
            const banner = el.closest('header,[role="banner"]');
            const label = el.getAttribute('aria-label'), renderedText = hooks.renderedSelector !== undefined && el.matches(hooks.renderedSelector) ? rendered(el) : null;
            const normalizedLabel = label !== null && label.length <= 512 ? label.normalize('NFKC').replace(/\s+/g, ' ').trim() : null;
            if (hooks.headerFacts) hooks.headerFacts(el, banner, label, normalizedLabel, renderedText, header);
            refusal ||= el.matches('h1,h2,[role="alert"]') && /^(access denied|forbidden|something went wrong)$/i.test(text);
            challenge ||= el.matches('input[autocomplete="one-time-code"],iframe[title*="captcha" i],iframe[title*="challenge" i]') || el.matches('h1,h2,[role="alert"]') && /^(verify (?:your identity|you are human)|verification required)/i.test(text);
        }
        const negativeForm = mode === 'form' && !!hooks.negativeForm && hooks.negativeForm(formNodes, rendered);
        const {signin, fallback, signout} = header;
        return {password, signin, refusal, challenge, app, negativeForm, header: signout && (signin || fallback) ? 'conflict' : signout ? 'sign-out' : signin ? 'sign-in' : fallback ? 'fallback' : 'none'};
    };
    const out: CaptureOutput = {value: undefined, before: undefined, after: undefined, configuration: undefined, pricingCache: undefined, verifyPrivateSources: () => true};
    const fail = (code: CaptureFailure): CaptureReply => ({ok: false, code, ...(out.pricingCache?{pricingCache: out.pricingCache}:{})});
    const originalDocument = document;
    const none: CaptureHooks = {readContinuity: undefined, rootCheck: undefined, renderedSelector: undefined, headerFacts: undefined, negativeForm: undefined, sdk: undefined, prepareFetch: undefined, statusOnlyCompleteness: undefined, afterFetch: undefined, responseFacts: undefined};
    // The provider function only defines its hooks; it reads nothing from the page.
    const hooks: CaptureHooks = provider ? provider({request, out, facts, privateRequestValues, originalDocument, own, path, registeredMethod, fact, truth, copy, wait, pageFacts}) : none;
    const checkRoot = !!hooks.rootCheck && hooks.rootCheck();
    const originalRoot=checkRoot?document.documentElement:undefined;
    // B3-U: the MAIN world shares the page's globals and prototypes, so this comparison
    // calls no method and reads no global: only string indexing within bounds, string
    // length, ===, relational comparison of one-unit strings, += and own properties of the
    // provider's object literals (no arrays are built). It is stricter than the worker's
    // comparison and decides dispatch only; the worker independently checks the source's
    // eligibility and the returned href before retaining any capture.
    const continuity = hooks.readContinuity ? hooks.readContinuity() : undefined;
    const equivalentRead = (before: string, after: string): boolean => {
        if (!continuity) return false;
        const d = continuity, hex = '0123456789ABCDEF', lower = '0123456789abcdef';
        const ascii = ' !"#$%&\'()*+,-./0123456789:;<=>?@ABCDEFGHIJKLMNOPQRSTUVWXYZ[\\]^_`abcdefghijklmnopqrstuvwxyz{|}~';
        const nibble = (c: string): number => { for (let i = 0; i < 16; i++) if (c === hex[i] || c === lower[i]) return i; return -1; };
        const listed = (list: readonly string[], key: string) => { for (let i = 0; i < list.length; i++) if (list[i] === key) return true; return false; };
        const pair = (list: readonly (readonly [string, string])[], key: string): string | undefined => { for (let i = 0; i < list.length; i++) if (list[i]![0] === key) return list[i]![1]; return undefined; };
        // One raw key or value as a canonical token string: '+' is a space, printable ASCII
        // other than '%' is itself, every other byte is '%XX' (uppercase). Equal canonical
        // strings mean equal decoded values. A malformed escape or UTF-8 sequence yields
        // undefined. `info` feeds the conservative public-text test of registered values.
        const info = {bytes: 0, plain: true};
        const canonical = (raw: string, from: number, to: number): string | undefined => {
            let out = '', need = 0, low = 0x80, high = 0xbf;
            info.bytes = 0; info.plain = true;
            for (let i = from; i < to; i++) {
                let c = raw[i]!, b = -1;
                if (c === '%') {
                    if (i + 2 >= to) return undefined;
                    const h = nibble(raw[i + 1]!), l = nibble(raw[i + 2]!);
                    if (h < 0 || l < 0) return undefined;
                    b = h * 16 + l; i += 2;
                } else if (c === '+') { b = 0x20; c = ' '; }
                info.bytes++;
                if (need > 0) {
                    if (b < low || b > high) return undefined;
                    need--; low = 0x80; high = 0xbf; out += '%' + hex[b >> 4] + hex[b & 15]; continue;
                }
                if (b < 0) { out += c; if (c === '<' || c === '>' || c === '@' || c === ':' || c === '=') info.plain = false; continue; }
                if (b >= 0x20 && b < 0x7f && b !== 0x25) {
                    const ch = ascii[b - 0x20]!; out += ch;
                    if (ch === '<' || ch === '>' || ch === '@' || ch === ':' || ch === '=') info.plain = false;
                    continue;
                }
                if (b < 0x80) { if (b !== 0x25) info.plain = false; out += '%' + hex[b >> 4] + hex[b & 15]; continue; }
                if (b >= 0xc2 && b <= 0xdf) need = 1;
                else if (b === 0xe0) { need = 2; low = 0xa0; }
                else if (b >= 0xe1 && b <= 0xec || b === 0xee || b === 0xef) need = 2;
                else if (b === 0xed) { need = 2; high = 0x9f; }
                else if (b === 0xf0) { need = 3; low = 0x90; }
                else if (b >= 0xf1 && b <= 0xf3) need = 3;
                else if (b === 0xf4) { need = 3; high = 0x8f; }
                else return undefined;
                out += '%' + hex[b >> 4] + hex[b & 15];
            }
            return need > 0 ? undefined : out;
        };
        // Conservative public text: at most 512 bytes, no control byte, none of < > @ : =, and no 'bearer'.
        const plain = (value: string) => {
            if (!info.plain || info.bytes > 512) return false;
            const word = 'bearer', upper = 'BEARER';
            for (let i = 0; i + 6 <= value.length; i++) { let hit = true; for (let j = 0; j < 6 && hit; j++) hit = value[i + j] === word[j] || value[i + j] === upper[j]; if (hit) return false; }
            return true;
        };
        // The query as `key\u0001value\u0002...` in order (canonical tokens never contain
        // \u0001 or \u0002), or undefined when the href is outside the route rule.
        const parse = (raw: string): string | undefined => {
            if (typeof raw !== 'string' || raw.length === 0 || raw.length > 8192) return undefined;
            const prefix = d.origin + d.path;
            if (raw.length < prefix.length) return undefined;
            for (let i = 0; i < prefix.length; i++) if (raw[i] !== prefix[i]) return undefined;
            for (let i = 0; i < raw.length; i++) if (raw[i]! <= ' ' || raw[i]! > '~') return undefined;
            let end = raw.length;
            for (let i = prefix.length; i < raw.length; i++) if (raw[i] === '#') { end = i; break; }
            if (end < raw.length) {
                if (!d.numberedFragment || end + 3 > raw.length || raw[end + 1] !== '/' || raw[raw.length - 1] !== '/' || raw.length - end < 4) return undefined;
                for (let i = end + 2; i < raw.length - 1; i++) if (raw[i]! < '0' || raw[i]! > '9') return undefined;
            }
            if (prefix.length < end && raw[prefix.length] !== '?') return undefined;
            let out = '', count = 0;
            if (prefix.length + 1 >= end) return out;
            let start = prefix.length + 1;
            for (let i = start; i <= end; i++) {
                if (i < end && raw[i] !== '&') continue;
                if (++count > 128) return undefined;
                let eq = i;
                for (let j = start; j < i; j++) if (raw[j] === '=') { eq = j; break; }
                const key = canonical(raw, start, eq), value = eq < i ? canonical(raw, eq + 1, i) : '';
                if (key === undefined || value === undefined) return undefined;
                const fixed = pair(d.presentation, key);
                if (listed(d.query, key) || fixed !== undefined) {
                    if (eq < i && !plain(value) || fixed !== undefined && fixed !== value) return undefined;
                } else if (d.registeredOnly) return undefined;
                out += key + '\u0001' + value + '\u0002';
                start = i + 1;
            }
            return out;
        };
        // The ordered value list of one key, and how many segments carry it.
        const values = (segments: string, key: string): {list: string; count: number} => {
            let list = '', count = 0, i = 0;
            while (i < segments.length) {
                let k = ''; while (segments[i] !== '\u0001') k += segments[i++]; i++;
                let v = ''; while (segments[i] !== '\u0002') v += segments[i++]; i++;
                if (k === key) { list += v + '\u0002'; count++; }
            }
            return {list, count};
        };
        const keysOf = (segments: string, visit: (key: string) => boolean): boolean => {
            let i = 0;
            while (i < segments.length) {
                let k = ''; while (segments[i] !== '\u0001') k += segments[i++]; i++;
                while (segments[i] !== '\u0002') i++; i++;
                if (!visit(k)) return false;
            }
            return true;
        };
        const a = parse(before), b = parse(after);
        if (a === undefined || b === undefined) return false;
        // Registered keys are singletons in each href.
        const single = (segments: string) => keysOf(segments, key => !(listed(d.query, key) || pair(d.presentation, key) !== undefined) || values(segments, key).count === 1);
        if (!single(a) || !single(b)) return false;
        if (before === after) return true;
        const ignored = (key: string) => d.ignorePresentation && pair(d.presentation, key) !== undefined;
        return keysOf(b, key => {
            if (ignored(key) || values(a, key).count > 0) return true;
            const added = pair(d.addedAfter, key);
            return added !== undefined && values(b, key).list === added + '\u0002';
        }) && keysOf(a, key => ignored(key) || values(a, key).list === values(b, key).list);
    };
    const pinned = () => window === window.top && location.origin === request.origin && (location.href === request.href || equivalentRead(request.href, location.href));
    if (!pinned()) return fail('unauthorized-origin');
    // The dispatcher selects a provider by exact registered origin only.
    if (!provider) return fail('unauthorized-origin');
    if (Date.now() >= request.deadline) return fail('timeout');
    try {
        let bytes = 0;
        if (!request.fetch) {
            const operation = hooks.sdk ? hooks.sdk(request.source) : undefined;
            if (!operation) return fail('unauthorized-endpoint');
            const pending = operation.run();
            if (pending) await pending;
            if (operation.after) operation.after();
            bytes = copyBytes;
        } else {
            const {rule, maxBytes, query, operationName} = request.fetch;
            if (rule.mode !== 'fetch' || rule.pageOrigin !== location.origin || rule.redirect !== 'error') return fail('unauthorized-endpoint');
            const url = new URL(rule.path, rule.origin), headers: Record<string, string> = {...rule.headers};
            const input = JSON.parse(JSON.stringify(request.fetch.input));
            for (const [key, v] of Object.entries(rule.fixedQuery)) url.searchParams.set(key, v);
            for (const binding of request.fetch.bindings) {
                const keys = binding.sink.split('.');
                if (keys.shift() !== 'variables' || keys.some(k => ['__proto__', 'constructor', 'prototype'].includes(k))) return fail('unauthorized-endpoint');
                let target = input;
                while (keys.length > 1) { const key = keys.shift()!; target = target[key] ??= {}; }
                target[keys[0]!] = binding.value;
            }
            if (hooks.prepareFetch) { const refused = hooks.prepareFetch(rule, url, headers, input, operationName); if (refused) return fail(refused); }
            if (rule.method === 'GET') for (const [key, v] of Object.entries(input)) url.searchParams.set(key, String(v));
            if (url.origin !== rule.origin || url.pathname !== rule.path || url.username || url.password || url.hash || [...url.searchParams.keys()].some(k => !rule.queryKeys.includes(k))) return fail('unauthorized-endpoint');
            if (!pinned()) return fail('document-changed');
            if(Date.now()>=request.deadline)return fail('timeout');
            const controller = new AbortController(), onHide = () => controller.abort();
            timer = setTimeout(() => controller.abort(), Math.max(0, request.deadline - Date.now()));
            addEventListener('pagehide', onHide, {once: true});
            let reader: ReadableStreamDefaultReader<Uint8Array> | undefined, response: Response | undefined, responseBody:ReadableStream<Uint8Array>|null|undefined, statusOnly=false;
            try {
                response = await fetch(url.href, {method: rule.method, credentials: rule.credentials, cache: 'no-store', redirect: 'error', headers, signal: controller.signal,
                    ...(rule.method === 'POST' ? {body: JSON.stringify(query ? {query, operationName, variables: input} : input)} : {})});
                if (response.redirected || response.type === 'opaqueredirect' || response.status >= 300 && response.status < 400 || response.url && response.url !== url.href) return fail('redirect-refused');
                const status=response.status;
                fact('http.status',status);
                // Exact native endpoint status gates: no body/header inspection
                // on statuses whose provider reader consumes only status. No
                // response identity or request metadata proof is manufactured.
                statusOnly=rule.bodyStatus==='200'?status!==200:rule.bodyStatus==='2xx'?(status<200||status>=300):false;
                // Fixed MIME class (never the header text), only for endpoints that register the fact.
                const mimeFact=()=>{
                    if(!rule.facts.includes('response.mime'))return;
                    const type=(response!.headers.get('content-type')??'').split(';')[0]!.trim().toLowerCase();
                    fact('response.mime',type===''?'empty':/^application\/(?:[a-z0-9.+-]+\+)?json$/.test(type)?'json':type==='text/html'||type==='application/xhtml+xml'?'html':type.startsWith('text/')?'text':type==='application/octet-stream'?'opaque':'other');
                };
                if(statusOnly){out.value=undefined;out.before=undefined;out.configuration=undefined;fact('response.json','absent');mimeFact();}
                else {
                const declared = rule.contentLength === 'streamed-only' ? null : response.headers.get('content-length');
                if (declared && (!/^[0-9]+$/.test(declared) || Number(declared) > maxBytes)) { controller.abort(); return fail('oversized'); }
                const completeness=response.headers.get('dx-completeness');
                fact('response.complete',completeness==='0'?'false':'true');
                if(hooks.statusOnlyCompleteness&&hooks.statusOnlyCompleteness(rule,completeness)){statusOnly=true;out.value=undefined;out.before=undefined;fact('response.json','absent');}
                else {
                const mime=response.headers.get('content-type');
                mimeFact();
                // Registered `json-or-absent` recipes accept absent MIME; body
                // bytes still require fatal UTF-8 and strict JSON parsing.
                responseBody=response.body;
                if (!responseBody || !/^application\/(?:[a-z0-9.+-]+\+)?json\b/i.test(mime ?? '') && !(rule.responseMime==='json-or-absent'&&(mime===null||mime===''))) {
                    fact('response.json', 'false'); out.value = undefined;
                } else {
                    reader = responseBody.getReader();
                    const decoder = new TextDecoder('utf-8', {fatal: true}); let text = '';
                    while (true) {
                        const part = await reader.read();
                        if (Date.now() >= request.deadline) return fail('timeout');
                        if (part.done) break;
                        bytes += part.value.byteLength;
                        if (bytes > maxBytes) { controller.abort(); void reader.cancel().catch(() => {}); return fail('oversized'); }
                        text += decoder.decode(part.value, {stream: true});
                    }
                    text += decoder.decode();
                    try { out.value = JSON.parse(text); fact('response.json', 'true'); } catch { fact('response.json', 'false'); }
                }
                }
                }
            } finally { clearTimeout(timer); controller.abort(); removeEventListener('pagehide', onHide); if (reader) void reader.cancel().catch(() => {}); else if (responseBody) void responseBody.cancel().catch(() => {}); }
            if (!statusOnly && hooks.afterFetch) hooks.afterFetch(rule);
            if (!statusOnly && query) {
                const errors = own(out.value, 'errors'); fact('graphql.errors', truth(Array.isArray(errors) && errors.length > 0));
                // Fixed envelope/HTTP-equivalent facts. Preserve malformed
                // envelopes and first-error order, never raw messages.
                fact('graphql.errors-shape',errors===undefined?'absent':errors===null?'null':Array.isArray(errors)?'array':typeof errors);
                if (Array.isArray(errors) && errors.length > 24000) return fail('incomplete');
                let status: number | 'none' = 'none';
                if (Array.isArray(errors)) for (const error of errors) {
                    const code = path(error,['extensions','code']);
                    if ([401,403,429,'401','403','429'].includes(code)) { status = Number(code); break; }
                }
                fact('graphql.error-status',status);
                const denied = Array.isArray(errors) && errors.slice(0, 64).some(e => ['UNAUTHENTICATED', 'FORBIDDEN', 'ACCESS_DENIED'].includes(path(e, ['extensions', 'code'])));
                fact('graphql.denial', truth(denied));
            }
            if (!statusOnly && hooks.responseFacts) hooks.responseFacts(out.value);
        }
        if (window !== window.top || document !== originalDocument || location.origin !== request.origin || !out.verifyPrivateSources()) return fail('document-changed');
        if (Date.now() >= request.deadline) return fail('timeout');
        if (location.href.length > 8192 || new TextEncoder().encode(JSON.stringify(location.href)).length > 32768) return fail('oversized');
        if(checkRoot)fact('document.root-same',document.documentElement===originalRoot?'true':'false');
        fact('document.same', 'true');
        const {value, before, after, configuration, pricingCache} = out;
        return {ok: true, ...(pricingCache?{pricingCache}:{}), capture: {value, href: location.href, before, after, ...(configuration?{configuration,configurationExpiresAt:request.deadline}:{}), ...(privateRequestValues.length?{privateRequestValues}:{}), facts, complete: true, limit: null, capturedAt: Date.now(), bytes}};
    } catch (error) {
        // Only our fixed sentinel messages are interpreted; never serialize errors.
        if (Date.now() >= request.deadline) return fail('timeout');
        if (error instanceof Error && error.message === 'oversized') return fail('oversized');
        if (error instanceof Error && error.message === 'incomplete') return fail('incomplete');
        return fail('network-error');
    } finally { clearTimeout(timer); }
}
