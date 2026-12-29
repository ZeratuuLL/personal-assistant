/** The MAIN-world page function of browser-primitives (g0-contract.md sections 1, 3, 4, 6 and v1.1).
 *
 * Self-contained (serialized by Chrome). It runs beside page script, so nothing it returns is
 * ever authorization evidence: the worker and the ISOLATED world make every check. It holds:
 * - a response recorder for policy rules: response status, mime, method, path and body only;
 *   request bodies, request headers and cookies are never read;
 * - export redaction declared by the rule (`drop`), applied before any body leaves the page;
 * - digest and classify reads of policy-declared body fields, before redaction, returning only a
 *   salted digest or value kinds;
 * - caller-built requests under one policy rule, with bindings resolved here and never returned,
 *   a per-rule credential mode, redirects refused unless the rule lists targets, and the
 *   response headers the rule allowlists;
 * - bounded reads of policy-readable page values over own data properties (no getter, toJSON or
 *   toString is ever invoked);
 * - a mechanical property probe and a credential fill on nodes the ISOLATED world tagged.
 * It knows no source, endpoint, format or page meaning. */

import type {FieldEvent} from './wire.js';

export type Segment = string | number | {table: number};
export interface DropData {keys: string[]; tables?: Segment[][]}
export interface RuleData {origin: string; path: string; methods: string[]; export: 'body' | 'status' | 'sealed'; maxBodyBytes: number; drop?: DropData}
export interface DigestData {paths: Segment[][]; format?: 'json' | 'ndjson'}
export interface ClassifyData {id: string; path: Segment[]; format?: 'json' | 'ndjson'; boolean?: true}
type Scalar = string | number | boolean | null;
export type Binding = {from: {global: string[]} | {sessionStorage: string} | {localStorage: string} | {cookie: string; path?: string[]};
    to: {header: string} | {query: string} | {bodyPath: (string | number)[]}; maxLength: number;
    require?: ({path: string[]} & ({equals: Scalar} | {oneOf: Scalar[]} | {noneOf: Scalar[]}))[]};
export type MainRequest =
    | {op: 'value'; path: string[]}
    | {op: 'probe'; tag: string; ownKeyPrefix: string; path: string[]; report: 'type' | 'equals-native-value'}
    | {op: 'observe'; observer: string; rule: RuleData; maxRecords: number; until: number}
    | {op: 'read'; observer: string; record?: number; offset: number; maxChars: number; maxBytes: number}
    | {op: 'digest'; observer: string; record: number; field: DigestData; salt: string; require: {minLength: number; maxLength: number; charset: 'digits' | 'alnum' | 'printable'}}
    | {op: 'classify'; observer: string; record: number; fields: ClassifyData[]}
    | {op: 'stop'; observer: string}
    | {op: 'finalize'; observer: string}
    | {op: 'request'; sink: string; evict?: string; maxBytes: number; url: string; method: string; headers: Record<string, string>; body?: string; credentials: 'include' | 'omit' | 'same-origin';
        redirects: {origin: string; path: string}[]; rule: RuleData; deadline: number; bind: Binding[];
        responseHeaders: {name: string; charset: 'digits' | 'alnum' | 'token' | 'printable'; maxLength: number}[]}
    | {op: 'fill'; tag: string; secret: {username?: string; password?: string}; mode: 'native-set' | 'keys'; facts: string; events?: FieldEvent[]};
export type MainReply = {ok: true; result: unknown} | {ok: false; code: string};

export async function primitiveMain(request: MainRequest): Promise<MainReply> {
    type Exported = {text: string | null; withheld: boolean; dropped: number; pruned: number};
    type Record_ = {status: number; mime: string; method: string; path: string; body: string | null; bodyChars: number; truncated: boolean; complete: boolean; exported?: Exported};
    type Observer = {rule: RuleData; maxRecords: number; until: number; records: Record_[]; stopped: boolean; saturated: number; installedAt?: number};
    type State = {observers: Map<string, Observer>; installed: boolean; timingFull?: boolean};
    const slot = '__paPrimitivesMainV1';
    const g = globalThis as unknown as Record<string, State | undefined>;
    let state = g[slot];
    if (!state) { state = {observers: new Map(), installed: false}; Object.defineProperty(globalThis, slot, {value: state, enumerable: false, configurable: false, writable: false}); }
    const own = state;
    const fail = (code: string): MainReply => ({ok: false, code});
    const matches = (pattern: string, path: string) => pattern.endsWith('*') ? path.startsWith(pattern.slice(0, -1)) : path === pattern;
    const own_ = (value: unknown, key: string | number): {found: boolean; value: unknown} => {
        if (value === null || (typeof value !== 'object' && typeof value !== 'function')) return {found: false, value: undefined};
        const descriptor = Object.getOwnPropertyDescriptor(value, String(key));
        return descriptor && 'value' in descriptor ? {found: true, value: descriptor.value} : {found: false, value: undefined};
    };
    /** Own data properties only; an accessor or a non-object stops the walk. */
    const dataAt = (root: unknown, path: readonly (string | number)[]): {found: boolean; value: unknown} => {
        let current: {found: boolean; value: unknown} = {found: true, value: root};
        for (const key of path) { current = own_(current.value, key); if (!current.found) return current; }
        return current;
    };
    const isPlain = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
    /** Body path walk (R1): keys, indices, `'*'` over own array indices, and `{table: n}`, after
     * which integers dereference within that table only (negative integers are absent). Bounded:
     * 2,000 visits; revisiting a table entry on one walk is a cycle and fails. */
    const walk = (root: unknown, path: readonly Segment[]): {values: unknown[]; error: boolean} => {
        type Cursor = {value: unknown; table: unknown[] | null; seen: Set<number>};
        let cursors: Cursor[] = [{value: root, table: null, seen: new Set()}], visits = 0, error = false;
        const deref = (c: Cursor, v: unknown, out: Cursor[]) => {
            if (++visits > 2000) { error = true; return; }
            if (c.table && typeof v === 'number' && Number.isInteger(v)) {
                if (v < 0) return;
                if (v >= c.table.length || c.seen.has(v)) { error = true; return; }
                const entry = own_(c.table, v);
                if (entry.found) out.push({value: entry.value, table: c.table, seen: new Set([...c.seen, v])});
                return;
            }
            out.push({value: v, table: c.table, seen: c.seen});
        };
        for (const segment of path) {
            const next: Cursor[] = [];
            for (const c of cursors) {
                if (typeof segment === 'object') {
                    if (!Array.isArray(c.value)) continue;
                    if (segment.table >= c.value.length) { error = true; continue; }
                    const entry = own_(c.value, segment.table);
                    if (entry.found) next.push({value: entry.value, table: c.value, seen: new Set([segment.table])});
                } else if (segment === '*') {
                    if (!Array.isArray(c.value)) continue;
                    for (let i = 0; i < c.value.length && !error; i++) { const item = own_(c.value, i); if (item.found) deref(c, item.value, next); }
                } else {
                    const item = own_(c.value, segment);
                    if (item.found) deref(c, item.value, next);
                }
                if (error) return {values: [], error};
            }
            cursors = next;
        }
        return {values: cursors.map(c => c.value), error};
    };
    const documents = (text: string | null, format: 'json' | 'ndjson' | undefined): unknown[] | null => {
        if (text === null) return null;
        try {
            if (format === 'ndjson') return text.split('\n').filter(line => line.trim()).map(line => JSON.parse(line) as unknown);
            return [JSON.parse(text) as unknown];
        } catch { return null; }
    };
    /** Export redaction (R2), fail closed for a rule that declares `drop`. */
    const exportOf = (entry: Record_, rule: RuleData): Exported => {
        if (entry.exported) return entry.exported;
        if (!rule.drop || rule.export !== 'body') return {text: entry.body, withheld: false, dropped: 0, pruned: 0};
        if (!entry.complete) return {text: null, withheld: true, dropped: 0, pruned: 0};
        const withheld: Exported = {text: null, withheld: true, dropped: 0, pruned: 0};
        if (entry.truncated || entry.body === null) return entry.exported = withheld;
        let format: 'json' | 'ndjson' = 'json', docs = documents(entry.body, 'json');
        if (!docs) { format = 'ndjson'; docs = documents(entry.body, 'ndjson'); }
        if (!docs) return entry.exported = withheld;
        const keys = new Set(rule.drop.keys);
        let dropped = 0, pruned = 0;
        for (const doc of docs) {
            const stack: unknown[] = [doc];
            while (stack.length) {
                const value = stack.pop();
                if (Array.isArray(value)) { for (const item of value) if (item && typeof item === 'object') stack.push(item); continue; }
                if (!isPlain(value)) continue;
                for (const key of Object.keys(value)) {
                    if (keys.has(key)) { delete value[key]; dropped++; continue; }
                    const item = value[key];
                    if (item && typeof item === 'object') stack.push(item);
                }
            }
            for (const tablePath of rule.drop.tables ?? []) {
                const found = walk(doc, tablePath);
                if (found.error || found.values.some(t => !Array.isArray(t))) return entry.exported = withheld;
                for (const table of found.values as unknown[][]) {
                    // Entries unreachable from entry 0 once dropped keys are gone are pruned.
                    const reachable = new Set<number>(table.length ? [0] : []), queue = table.length ? [0] : [];
                    while (queue.length) {
                        const entryValue = table[queue.pop()!];
                        if (!entryValue || typeof entryValue !== 'object') continue;
                        for (const v of Array.isArray(entryValue) ? entryValue : Object.values(entryValue)) {
                            if (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v < table.length && !reachable.has(v)) { reachable.add(v); queue.push(v); }
                        }
                    }
                    for (let i = 0; i < table.length; i++) if (!reachable.has(i) && table[i] !== null) { table[i] = null; pruned++; }
                }
            }
        }
        const text = format === 'json' ? JSON.stringify(docs[0]) : docs.map(d => JSON.stringify(d)).join('\n');
        return entry.exported = {text, withheld: false, dropped, pruned};
    };
    // A capped body is cut by its UTF-8 bytes: a streaming decode of the first `max` bytes, never
    // flushed, keeps only whole characters, so the prefix fits the cap and splits none.
    const readBody = async (response: {body?: ReadableStream<Uint8Array> | null; text?: () => Promise<string>}, max: number): Promise<{text: string; truncated: boolean}> => {
        if (response.body && typeof response.body.getReader === 'function') {
            const reader = response.body.getReader(), decoder = new TextDecoder();
            let text = '', bytes = 0, truncated = false;
            for (;;) {
                const {done, value} = await reader.read();
                if (done) break;
                bytes += value.byteLength;
                if (bytes > max) { truncated = true; text += decoder.decode(value.slice(0, Math.max(0, value.byteLength - (bytes - max))), {stream: true}); await reader.cancel().catch(() => {}); break; }
                text += decoder.decode(value, {stream: true});
            }
            return {text, truncated};
        }
        const text = typeof response.text === 'function' ? await response.text() : '';
        const encoded = new TextEncoder().encode(text);
        return encoded.byteLength > max ? {text: new TextDecoder().decode(encoded.subarray(0, max), {stream: true}), truncated: true} : {text, truncated: false};
    };
    const mimeOf = (raw: string | null) => (raw ?? '').split(';')[0]!.trim().toLowerCase().slice(0, 128);

    if (request.op === 'value') {
        const at = dataAt(globalThis, request.path);
        if (!at.found) return {ok: true, result: {value: null, complete: true}};
        let entries = 0, bytes = 0, complete = true;
        const copy = (value: unknown, depth: number): unknown => {
            if (++entries > 2000) { complete = false; return null; }
            if (value === null || typeof value === 'boolean') return value;
            if (typeof value === 'number') return Number.isFinite(value) ? value : null;
            if (typeof value === 'string') { bytes += value.length; if (bytes > 262144) { complete = false; return null; } return value.length > 8192 ? (complete = false, value.slice(0, 8192)) : value; }
            if (typeof value !== 'object' || depth >= 6) { if (typeof value === 'object') complete = false; return null; }
            if (Array.isArray(value)) {
                const out: unknown[] = [];
                const length = dataAt(value, ['length']).value as number;
                for (let i = 0; i < Math.min(length, 500); i++) { const item = dataAt(value, [i]); out.push(item.found ? copy(item.value, depth + 1) : null); }
                if (length > 500) complete = false;
                return out;
            }
            const out: Record<string, unknown> = {};
            for (const key of Object.keys(value)) {
                const item = dataAt(value, [key]);
                if (item.found && typeof item.value !== 'function') out[key] = copy(item.value, depth + 1);
            }
            return out;
        };
        const value = copy(at.value, 0);
        return {ok: true, result: {value, complete}};
    }
    if (request.op === 'probe') {
        const el = document.querySelector(`[data-pa-primitive="${request.tag}"]`);
        if (!el) return fail('stale-handle');
        el.removeAttribute('data-pa-primitive');
        const key = Object.keys(el).find(k => k.startsWith(request.ownKeyPrefix));
        if (key === undefined) return {ok: true, result: {result: 'absent'}};
        const at = dataAt(el, [key, ...request.path]);
        if (request.report === 'type') return {ok: true, result: {result: at.found ? (at.value === null ? 'null' : typeof at.value) : 'absent'}};
        if (!at.found || (typeof at.value !== 'string' && typeof at.value !== 'number')) return {ok: true, result: {result: 'unknown'}};
        const getter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.get;
        if (!getter || !(el instanceof HTMLInputElement)) return {ok: true, result: {result: 'unknown'}};
        return {ok: true, result: {result: String(at.value) === getter.call(el) ? 'equal' : 'different'}};
    }
    if (request.op === 'fill') {
        // K3: exactly one node per tag, re-checked here against the authorized facts before the
        // secret is written. The ISOLATED world verifies the authorized nodes after this fill. The
        // button's own method is not checked here: a change since the tag is caught by that check, before
        // any click.
        const found = (role: string) => { const all = Array.from(document.querySelectorAll(`[data-pa-primitive="${request.tag}-${role}"]`)); for (const el of all) el.removeAttribute('data-pa-primitive'); return all; };
        const passwords = found('p'), usernames = found('u');
        if (passwords.length > 1 || usernames.length > 1) return {ok: true, result: 'changed'};
        const password = passwords[0], username = usernames[0];
        const wantsPassword = request.secret.password !== undefined, wantsUsername = request.secret.username !== undefined;
        if (wantsPassword !== (password instanceof HTMLInputElement) || wantsUsername !== (username instanceof HTMLInputElement) || (!wantsPassword && !wantsUsername)) return {ok: true, result: 'changed'};
        type Target = {tag: string; type: string; autocomplete: string; inForm: boolean} | null;
        let facts: {username: Target; password: Target; form: {present: boolean; actionOrigin: string | null; method: string; target: string}};
        try { facts = JSON.parse(request.facts); } catch { return {ok: true, result: 'changed'}; }
        const originOf = (raw: string | null) => { try { return new URL(raw || document.baseURI, document.baseURI).origin; } catch { return null; } };
        const fits = (el: HTMLInputElement | undefined, want: Target) => {
            if (!el || !want) return !el && !want;
            const form = el.form;
            return el.isConnected && !el.disabled && !el.readOnly && el.localName === want.tag && (el.getAttribute('type') ?? '').toLowerCase() === want.type &&
                (el.getAttribute('autocomplete') ?? '').toLowerCase() === want.autocomplete && !!form === want.inForm && !!form === facts.form.present &&
                (!form || (originOf(form.getAttribute('action')) === facts.form.actionOrigin && (form.getAttribute('method') ?? 'get').toLowerCase() === facts.form.method && (form.getAttribute('target') ?? '') === facts.form.target));
        };
        if (!fits(password as HTMLInputElement | undefined, facts.password) || !fits(username as HTMLInputElement | undefined, facts.username)) return {ok: true, result: 'changed'};
        if (password && username && (password as HTMLInputElement).form !== (username as HTMLInputElement).form) return {ok: true, result: 'changed'};
        const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
        const events = request.events ?? ['input', 'change'];
        const fire = (el: Element, name: string) => el.dispatchEvent(name === 'blur' ? new FocusEvent('blur') : name === 'focusout' ? new FocusEvent('focusout', {bubbles: true, composed: true}) : new Event(name, {bubbles: true, composed: true}));
        const typeInto = (el: HTMLInputElement, value: string) => {
            el.focus();
            if (request.mode === 'native-set') { set.call(el, value); for (const name of events) fire(el, name); return; }
            let typed = ''; set.call(el, '');
            for (const char of value) {
                el.dispatchEvent(new KeyboardEvent('keydown', {key: char, bubbles: true, composed: true}));
                typed += char; set.call(el, typed); if (events.includes('input')) fire(el, 'input');
                el.dispatchEvent(new KeyboardEvent('keyup', {key: char, bubbles: true, composed: true}));
            }
            for (const name of events) if (name !== 'input') fire(el, name);
        };
        if (username instanceof HTMLInputElement) typeInto(username, request.secret.username!);
        if (password instanceof HTMLInputElement) typeInto(password, request.secret.password!);
        return {ok: true, result: 'filled'};
    }

    // ---------- the recorder ----------
    const record = (method: string, url: string, status: number, mime: string, body: Promise<{text: string; truncated: boolean}> | null) => {
        let parsed: URL;
        try { parsed = new URL(url, location.href); } catch { return; }
        const now = Date.now();
        for (const observer of own.observers.values()) {
            const rule = observer.rule;
            if (observer.stopped || now > observer.until) continue;
            if (parsed.origin !== rule.origin || !matches(rule.path, parsed.pathname) || !rule.methods.includes(method)) continue;
            // Saturation is surfaced, never silent (R6).
            if (observer.records.length >= observer.maxRecords) { observer.saturated++; continue; }
            const entry: Record_ = {status, mime, method, path: parsed.pathname, body: null, bodyChars: 0, truncated: false, complete: rule.export === 'status' || !body};
            observer.records.push(entry);
            // The cap is the rule's UTF-8 byte bound: a body over it (or cut by the read) is exported
            // not at all, never as a prefix, and marked truncated; a body at or under it is exported whole.
            if (rule.export !== 'status' && body) void body.then(read => {
                if (read.truncated || new TextEncoder().encode(read.text).byteLength > rule.maxBodyBytes) { entry.body = null; entry.bodyChars = 0; entry.truncated = true; }
                else { entry.body = read.text; entry.bodyChars = read.text.length; entry.truncated = false; }
                entry.complete = true;
            }, () => { entry.complete = true; entry.truncated = true; });
        }
    };
    /** A2: value-free pre-install coverage from the resource timing buffer. */
    const coverage = (o: Observer): 'missed' | 'unobserved' | 'unknown' => {
        let entries: {name: string; initiatorType: string; startTime: number}[];
        try { entries = performance.getEntriesByType('resource') as unknown as typeof entries; } catch { return 'unknown'; }
        if (!Array.isArray(entries)) return 'unknown';
        const missed = entries.some(e => {
            if ((e.initiatorType !== 'fetch' && e.initiatorType !== 'xmlhttprequest') || !(e.startTime < o.installedAt!)) return false;
            try { const url = new URL(e.name); return url.origin === o.rule.origin && matches(o.rule.path, url.pathname); } catch { return false; }
        });
        return missed ? 'missed' : own.timingFull || entries.length >= 250 ? 'unknown' : 'unobserved';
    };
    const install = () => {
        if (own.installed) return;
        own.installed = true;
        try { performance.addEventListener('resourcetimingbufferfull', () => { own.timingFull = true; }); } catch { own.timingFull = true; }
        const originalFetch = window.fetch;
        if (typeof originalFetch === 'function') {
            window.fetch = async function (this: unknown, input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
                const response = await originalFetch.call(this, input, init);
                try {
                    const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
                    const wanted = [...own.observers.values()].some(o => !o.stopped && o.rule.export !== 'status');
                    record(method, response.url || (input instanceof Request ? input.url : String(input)), response.status, mimeOf(response.headers.get('content-type')),
                        wanted ? readBody(response.clone(), 4 * 1024 * 1024) : null);
                } catch { /* observation never affects the page */ }
                return response;
            } as typeof fetch;
        }
        const proto = XMLHttpRequest.prototype, open = proto.open, send = proto.send;
        const meta = new WeakMap<XMLHttpRequest, {method: string; url: string}>();
        proto.open = function (this: XMLHttpRequest, method: string, url: string | URL, ...rest: unknown[]) {
            try { meta.set(this, {method: String(method).toUpperCase(), url: String(url)}); } catch { /* observation only */ }
            return (open as (...args: unknown[]) => void).call(this, method, url, ...rest);
        } as typeof proto.open;
        proto.send = function (this: XMLHttpRequest, body?: Document | XMLHttpRequestBodyInit | null) {
            const xhr = this;
            xhr.addEventListener('loadend', () => {
                try {
                    const m = meta.get(xhr); if (!m) return;
                    const text = xhr.responseType === '' || xhr.responseType === 'text' ? xhr.responseText : xhr.responseType === 'json' ? JSON.stringify(xhr.response) : '';
                    record(m.method, xhr.responseURL || m.url, xhr.status, mimeOf(xhr.getResponseHeader('content-type')), Promise.resolve({text, truncated: false}));
                } catch { /* observation only */ }
            });
            return send.call(this, body);
        };
    };
    /** One record; its chunk is cut so its JSON-encoded bytes fit the remaining reply budget
     * (escaped quotes and multi-byte text count). The next offset is `offset + chunk.length`. */
    const view = (index: number, entry: Record_, rule: RuleData, offset: number, maxChars: number, budget: {bytes: number}) => {
        const exported = rule.export === 'body' ? exportOf(entry, rule) : {text: null, withheld: false, dropped: 0, pruned: 0};
        let chunk = rule.export === 'body' && exported.text !== null ? exported.text.slice(offset, offset + maxChars) : null;
        if (chunk !== null) {
            const encoded = (text: string) => new TextEncoder().encode(JSON.stringify(text)).byteLength;
            let bytes = encoded(chunk);
            while (bytes > Math.max(0, budget.bytes) && chunk.length) {
                chunk = chunk.slice(0, Math.floor(chunk.length * Math.max(0, budget.bytes) / bytes * 0.95));
                if (/[\uD800-\uDBFF]$/.test(chunk)) chunk = chunk.slice(0, -1);
                bytes = encoded(chunk);
            }
            budget.bytes -= bytes;
        }
        return {record: index, status: entry.status, mime: entry.mime, method: entry.method, path: entry.path,
            bodyChars: rule.drop && rule.export === 'body' ? (exported.text?.length ?? 0) : entry.bodyChars, export: rule.export,
            offset, chunk, complete: entry.complete, truncated: entry.truncated,
            ...exported.withheld ? {withheld: true} : {}, ...rule.drop && rule.export === 'body' && !exported.withheld && entry.complete ? {redaction: {dropped: exported.dropped, pruned: exported.pruned}} : {}};
    };
    if (request.op === 'observe') {
        install();
        const o: Observer = {rule: request.rule, maxRecords: request.maxRecords, until: request.until, records: [], stopped: false, saturated: 0, installedAt: performance.now()};
        own.observers.set(request.observer, o);
        return {ok: true, result: {coverage: coverage(o)}};
    }
    if (request.op === 'stop') { const o = own.observers.get(request.observer); if (o) { o.stopped = true; own.observers.delete(request.observer); } return {ok: true, result: true}; }
    if (request.op === 'finalize') {
        // Counts from the recorder itself, then it stops: a URL change within this document left it recording.
        const o = own.observers.get(request.observer);
        if (!o) return fail('stale-handle');
        o.stopped = true; own.observers.delete(request.observer);
        return {ok: true, result: {count: o.records.length, complete: o.records.filter(r => r.complete).length, saturated: o.saturated, coverage: o.installedAt !== undefined ? coverage(o) : 'unknown'}};
    }
    if (request.op === 'read') {
        const o = own.observers.get(request.observer);
        if (!o) return fail('stale-handle');
        const indices = request.record === undefined ? o.records.map((_, i) => i) : [request.record];
        const budget = {bytes: request.maxBytes};
        const records = indices.filter(i => i < o.records.length).map(i => view(i, o.records[i]!, o.rule, request.offset, request.maxChars, budget));
        return {ok: true, result: {records, active: !o.stopped && Date.now() <= o.until, saturated: o.saturated, ...o.installedAt !== undefined ? {coverage: coverage(o)} : {}}};
    }
    if (request.op === 'digest' || request.op === 'classify') {
        // Declared fields only (the worker passes them from the policy); the body is read before
        // export redaction and never leaves the page.
        const o = own.observers.get(request.observer), entry = o?.records[request.record];
        if (!o || !entry) return fail('stale-handle');
        if (o.rule.export === 'status') return fail('unauthorized-action');
        // A body still arriving gets a short bounded wait, then `limit`.
        for (let i = 0; i < 40 && !entry.complete; i++) await new Promise(resolve => setTimeout(resolve, 50));
        if (!entry.complete) return fail('limit');
        if (request.op === 'classify') {
            const fields: Record<string, string[]> = {};
            for (const field of request.fields) {
                const docs = documents(entry.body, field.format);
                if (!docs) return fail('invalid-input');
                const kinds = new Set<string>();
                for (const doc of docs) {
                    const found = walk(doc, field.path);
                    if (found.error) return fail('invalid-input');
                    for (const v of found.values) {
                        kinds.add(v === null ? 'null' : typeof v === 'boolean' ? (field.boolean ? String(v) : 'boolean') : typeof v === 'number' ? 'number'
                            : typeof v === 'string' ? (v === '' ? 'string-empty' : 'string') : Array.isArray(v) ? 'array' : typeof v === 'object' ? 'object' : 'absent');
                    }
                }
                fields[field.id] = kinds.size ? [...kinds].sort() : ['absent'];
            }
            return {ok: true, result: {status: entry.status, fields}};
        }
        const docs = documents(entry.body, request.field.format);
        if (!docs) return {ok: true, result: {digest: null, shape: 'invalid'}};
        const charset = request.require.charset === 'digits' ? /^[0-9]+$/ : request.require.charset === 'alnum' ? /^[A-Za-z0-9]+$/ : /^[\x21-\x7e]+$/;
        const values: string[] = [];
        let invalid = false;
        for (const doc of docs) for (const path of request.field.paths) {
            const found = walk(doc, path);
            if (found.error) { invalid = true; continue; }
            for (const raw of found.values) {
                if (raw === null || raw === undefined) continue;
                const value = typeof raw === 'number' && Number.isSafeInteger(raw) ? String(raw) : raw;
                if (typeof value !== 'string' || value.length < request.require.minLength || value.length > request.require.maxLength || !charset.test(value)) { invalid = true; continue; }
                values.push(value);
            }
        }
        if (invalid) return {ok: true, result: {digest: null, shape: 'invalid'}};
        if (!values.length) return {ok: true, result: {digest: null, shape: 'absent'}};
        if (values.some(v => v !== values[0])) return {ok: true, result: {digest: null, shape: 'conflict'}};
        const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(request.salt + '\0' + values[0]));
        return {ok: true, result: {digest: Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, '0')).join(''), shape: 'valid'}};
    }
    if (request.op === 'request') {
        if (request.evict !== undefined) own.observers.delete(request.evict);
        // Bindings are write-only into the rule's own destination fields, bounded, never returned.
        // Missing data is `binding-absent`; malformed or oversized data is `invalid-input`.
        const headers: Record<string, string> = {...request.headers};
        let url: URL, body: unknown = request.body === undefined ? undefined : request.body;
        try { url = new URL(request.url); } catch { return fail('invalid-input'); }
        let jsonBody: unknown;
        for (const bind of request.bind) {
            let value: unknown;
            const from = bind.from;
            if ('global' in from) value = dataAt(globalThis, from.global).value;
            else if ('cookie' in from) {
                const getter = Object.getOwnPropertyDescriptor(Document.prototype, 'cookie')?.get;
                const raw = getter ? String(getter.call(document)) : '';
                const pairs = raw.split(';').map(part => part.trim()).filter(part => part.startsWith(from.cookie + '='));
                if (pairs.length > 1) return fail('invalid-input');
                const pair = pairs[0];
                if (pair === undefined) return fail('binding-absent');
                let decoded: string;
                try { decoded = decodeURIComponent(pair.slice(from.cookie.length + 1)); } catch { return fail('invalid-input'); }
                if (decoded.length > 16384) return fail('invalid-input');
                if (from.path) {
                    let parsedCookie: unknown;
                    try { parsedCookie = JSON.parse(decoded); } catch { return fail('invalid-input'); }
                    // H2: value-free predicates on the parsed source; only pass or refuse.
                    for (const check of bind.require ?? []) {
                        const at = dataAt(parsedCookie, check.path), v = at.value;
                        const scalar = at.found && (v === null || typeof v === 'string' || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v)));
                        const pass = 'equals' in check ? scalar && v === check.equals : 'oneOf' in check ? scalar && check.oneOf.includes(v as Scalar) : !scalar || !check.noneOf.includes(v as Scalar);
                        if (!pass) return fail('binding-refused');
                    }
                    value = dataAt(parsedCookie, from.path).value;
                } else value = decoded;
            } else {
                const area = 'sessionStorage' in from ? dataAt(globalThis, ['sessionStorage']).value : dataAt(globalThis, ['localStorage']).value;
                try { value = Storage.prototype.getItem.call(area as Storage, 'sessionStorage' in from ? from.sessionStorage : from.localStorage); } catch { value = undefined; }
            }
            if (value === undefined || value === null || value === '') return fail('binding-absent');
            if (typeof value === 'number' && Number.isFinite(value)) value = String(value);
            if (typeof value !== 'string' || value.length > bind.maxLength) return fail('invalid-input');
            if ('header' in bind.to) headers[bind.to.header] = value;
            else if ('query' in bind.to) url.searchParams.set(bind.to.query, value);
            else {
                if (jsonBody === undefined) { try { jsonBody = JSON.parse(typeof body === 'string' ? body : '{}'); } catch { return fail('invalid-input'); } }
                let target = jsonBody as Record<string | number, unknown>;
                const path = bind.to.bodyPath;
                for (const key of path.slice(0, -1)) {
                    const next = target?.[key];
                    if (!next || typeof next !== 'object') return fail('invalid-input');
                    target = next as Record<string | number, unknown>;
                }
                target[path[path.length - 1]!] = value;
            }
        }
        if (jsonBody !== undefined) body = JSON.stringify(jsonBody);
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), Math.max(1, request.deadline - Date.now()));
        let response: Response;
        try {
            response = await window.fetch(url.href, {method: request.method, headers, body: body as BodyInit | undefined, credentials: request.credentials,
                redirect: request.redirects.length ? 'follow' : 'manual', cache: 'no-store', signal: controller.signal});
        } catch { clearTimeout(timer); return fail(controller.signal.aborted ? 'timeout' : 'network-error'); }
        try {
            // `manual` stops at the first redirect without following it (an opaque redirect).
            if (response.type === 'opaqueredirect') return fail('redirect-refused');
            if (response.redirected || (response.url && response.url !== url.href)) {
                let final: URL;
                try { final = new URL(response.url); } catch { return fail('redirect-refused'); }
                if (!request.redirects.some(r => r.origin === final.origin && matches(r.path, final.pathname))) { await response.body?.cancel().catch(() => {}); return fail('redirect-refused'); }
            }
            const rule = request.rule;
            const read = rule.export === 'status' ? {text: '', truncated: false} : await readBody(response, rule.maxBodyBytes);
            const entry: Record_ = {status: response.status, mime: mimeOf(response.headers.get('content-type')), method: request.method, path: new URL(response.url || url.href).pathname,
                body: rule.export === 'status' ? null : read.text, bodyChars: read.text.length, truncated: read.truncated, complete: true};
            own.observers.set(request.sink, {rule, maxRecords: 1, until: Number.MAX_SAFE_INTEGER, records: [entry], stopped: true, saturated: 0});
            // Allowlisted response headers; a value outside its declared shape is withheld.
            const shapes: Record<string, RegExp> = {digits: /^[0-9]+$/, alnum: /^[A-Za-z0-9]+$/, token: /^[A-Za-z0-9._~=,;:+\/ -]+$/, printable: /^[\x20-\x7e]+$/};
            const responseHeaders: Record<string, string | null> = {};
            for (const h of request.responseHeaders) {
                const value = response.headers.get(h.name);
                responseHeaders[h.name] = value !== null && value.length <= h.maxLength && shapes[h.charset]!.test(value) ? value : null;
            }
            return {ok: true, result: {...view(0, entry, rule, 0, 900_000, {bytes: request.maxBytes}), ...request.responseHeaders.length ? {headers: responseHeaders} : {}}};
        } catch { return fail('network-error'); }
        finally { clearTimeout(timer); }
    }
    return fail('invalid-input');
}
