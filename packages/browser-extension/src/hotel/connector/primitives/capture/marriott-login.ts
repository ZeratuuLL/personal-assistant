import type {ErrorCode} from '../../contract.js';
import type {NetworkRequest} from '../network-page.js';

/** Marriott N1b fact vocabulary, handed to N1d for registration. The observer
 * below hardcodes the same strings, because it is serialized alone; the
 * focused test checks that the two stay equal. */
export const marriottLoginClasses = ['userdetails', 'other-auth', 'unknown'] as const;
export const marriottLoginObserverFacts = ['login.path-class',
    ...marriottLoginClasses.flatMap(c => ['count', 'method', 'transport', 'outcome', 'http', 'mime'].map(f => `login.${c}-${f}`)),
    'login.userdetails-response-status', 'login.identifier', 'login.password', 'login.public-key', 'login.preprocessing', 'login.endpoint-known', 'login.window', 'login.pending'] as const;
export const marriottLoginObserverValues: Readonly<Record<string, readonly string[]>> = Object.freeze({
    'path-class': ['none', 'userdetails', 'other-account-auth', 'unknown'],
    count: ['none', 'one', 'many'],
    method: ['none', 'get', 'post', 'other'],
    transport: ['none', 'fetch', 'xhr', 'navigation', 'unknown'],
    outcome: ['none', 'pending', 'response', 'network-error', 'timeout', 'observation-lost'],
    http: ['none', '2xx', '3xx', '401', '403', '429', '4xx', '5xx', 'other'],
    mime: ['none', 'json', 'html', 'text', 'empty', 'opaque', 'other'],
    'response-status': ['none', 'pending', 'success', 'other', 'absent', 'unknown'],
    identifier: ['none', 'absent', 'equal', 'different', 'unknown'],
    password: ['none', 'absent', 'equal', 'transformed', 'unknown'],
    'public-key': ['true', 'false', 'unknown'],
    preprocessing: ['observed', 'unknown'],
    // D3: whether the login endpoint is identified. N5a discovers it; until then the prefix observer reports no.
    'endpoint-known': ['yes', 'no'],
    // The observation window itself: a page departure loses it even with no captured request.
    window: ['intact', 'observation-lost'],
    // N4: whether any captured account-auth request is still outstanding (the private pending
    // set, all classes), unlike the per-class outcomes, which describe each class's last request.
    pending: ['no', 'yes'],
});
export interface MarriottLoginFact {id: string; value: string}
export type MarriottLoginReply = {ok: true; result: {facts: MarriottLoginFact[]; result: null; complete: boolean; limit: 'rows' | 'bytes' | null}} | {ok: false; code: ErrorCode};

/** Marriott account-auth observer (plan N1b, D3), MAIN world, same request
 * shape as the Hilton observer. It counts same-origin fetch/XHR/native-form
 * traffic under `/mi/phoenix-account-auth/` per path class and exports only
 * closed enums. Request bodies are classified privately at call time against
 * the page's username/password controls and never retained. Only a userDetails
 * JSON response is read (bounded clone) for its `status` and key presence;
 * other classes get metadata only. The site gets the original promise and
 * arguments: no replay, no changed request. Serialized alone. */
export function marriottLoginObservation(request: NetworkRequest): MarriottLoginReply {
    type Kind = 'userdetails' | 'other-auth' | 'unknown';
    type Entry = {method: string; transport: string; outcome: string; http: string; mime: string; responseStatus: string};
    type State = {href: string; expiresAt: number; total: number; departed: boolean; latest: Kind | null; counts: Record<Kind, number>; last: Record<Kind, Entry | null>;
        identifier: string; password: string; publicKey: string; limit: 'rows' | 'bytes' | null; pending: Set<Entry>; stop: () => void};
    const scope = globalThis as typeof globalThis & {__hotelConnectorNetworkV1?: Map<string, State>};
    const states = scope.__hotelConnectorNetworkV1 ??= new Map<string, State>();
    if (window !== window.top || location.origin !== 'https://www.marriott.com' || location.href !== request.href) return {ok: false, code: 'document-changed'};
    const own = (v: unknown, key: string): any => { if (!v || typeof v !== 'object') return undefined; const d = Object.getOwnPropertyDescriptor(v, key); return d && Object.hasOwn(d, 'value') ? d.value : undefined; };
    const kindOf = (url: unknown): Kind | null => {
        if (typeof url !== 'string' || url.length > 8192) return null;
        try {
            const u = new URL(url, location.href);
            if (u.origin !== location.origin || !u.pathname.startsWith('/mi/phoenix-account-auth/')) return null;
            if (u.pathname === '/mi/phoenix-account-auth/v2/userDetails') return 'userdetails';
            return !u.search && !u.hash && !u.username && !u.password && /^\/mi\/phoenix-account-auth(?:\/[A-Za-z0-9._-]+)+\/?$/.test(u.pathname) ? 'other-auth' : 'unknown';
        } catch { return null; }
    };
    const methodOf = (m: unknown) => { const v = typeof m === 'string' ? m.toUpperCase() : 'GET'; return v === 'GET' ? 'get' : v === 'POST' ? 'post' : 'other'; };
    const httpOf = (s: number) => s === 401 || s === 403 || s === 429 ? String(s) : s >= 200 && s < 300 ? '2xx' : s >= 300 && s < 400 ? '3xx' : s >= 400 && s < 500 ? '4xx' : s >= 500 && s < 600 ? '5xx' : 'other';
    const mimeOf = (type: string | null, empty: boolean) => empty ? 'empty' : !type ? 'other' : /^application\/(?:[a-z0-9.+-]+\+)?json\b/i.test(type) ? 'json' : /^text\/html\b/i.test(type) ? 'html' : /^text\//i.test(type) ? 'text' : 'other';
    const statusOf = (value: unknown) => { const s = own(value, 'status'); return s === undefined ? 'absent' : typeof s === 'string' && s.toLowerCase() === 'success' ? 'success' : 'other'; };
    // The page's own controls, read through the native getter. Values are only
    // compared here and dropped; neither operand nor result detail is kept.
    const controls = () => {
        const passwords = [...document.querySelectorAll('input[type="password"]')] as HTMLInputElement[];
        if (passwords.length !== 1 || !passwords[0]!.form) return null;
        const users = [...passwords[0]!.form.querySelectorAll('input[type="text"],input[type="email"]')] as HTMLInputElement[];
        const getter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.get!;
        return {user: users.length === 1 ? getter.call(users[0]) as string : null, password: getter.call(passwords[0]) as string};
    };
    const identifierKeys = ['userid', 'username', 'email', 'emailaddress', 'loginid', 'membernumber', 'memberid', 'accountnumber'];
    const passwordKeys = ['password', 'pwd', 'passwd', 'userpassword', 'encryptedpassword'];
    const classifyBody = (state: State, body: unknown) => {
        if (body === undefined || body === null) return;
        let pairs: [string, unknown][] | null = null;
        try {
            if (typeof body === 'string') {
                if (body.length <= 65536 && /^\s*\{/.test(body)) {
                    const value = JSON.parse(body);
                    if (value && typeof value === 'object' && !Array.isArray(value)) {
                        pairs = [];
                        for (const [k, v] of Object.entries(value)) { pairs.push([k, v]); if (v && typeof v === 'object' && !Array.isArray(v)) for (const [k2, v2] of Object.entries(v)) pairs.push([k2, v2]); }
                    }
                }
            } else {
                const tag = Object.prototype.toString.call(body);
                if (tag === '[object FormData]' || tag === '[object URLSearchParams]') { pairs = []; for (const pair of (body as {entries(): Iterable<[string, unknown]>}).entries()) { if (pairs.length >= 256) { pairs = null; break; } pairs.push(pair); } }
            }
        } catch { pairs = null; }
        if (!pairs) { state.identifier = 'unknown'; state.password = 'unknown'; return; }
        const page = controls();
        const pick = (keys: string[]) => pairs!.filter(([k]) => keys.includes(k.toLowerCase())).map(([, v]) => v);
        const ids = pick(identifierKeys), secrets = pick(passwordKeys);
        state.identifier = !ids.length ? 'absent' : !page || page.user === null || !page.user || ids.some(v => typeof v !== 'string') ? 'unknown' : ids.every(v => v === page.user) ? 'equal' : 'different';
        state.password = !secrets.length ? 'absent' : !page || !page.password || secrets.some(v => typeof v !== 'string') ? 'unknown' : secrets.every(v => v === page.password) ? 'equal' : 'transformed';
    };
    let state = states.get(request.key);
    if (request.action === 'start') {
        if (state || states.size >= 64 || request.expiresAt <= Date.now() || request.expiresAt > Date.now() + 30000) return {ok: false, code: 'invalid-input'};
        if (states.size) return {ok: false, code: 'unauthorized-action'};
        const originalFetch = window.fetch, originalOpen = XMLHttpRequest.prototype.open, originalSend = XMLHttpRequest.prototype.send;
        const opened = new WeakMap<XMLHttpRequest, {kind: Kind; method: string}>(), listeners = new Map<XMLHttpRequest, () => void>(), readers = new Set<ReadableStreamDefaultReader<Uint8Array>>();
        const current: State = {href: location.href, expiresAt: request.expiresAt, total: 0, departed: false, latest: null, counts: {userdetails: 0, 'other-auth': 0, unknown: 0}, last: {userdetails: null, 'other-auth': null, unknown: null},
            identifier: 'none', password: 'none', publicKey: 'unknown', limit: null, pending: new Set(), stop: () => {}};
        let stopped = false;
        const active = () => !stopped && Date.now() < current.expiresAt && location.href === current.href;
        const record = (kind: Kind, method: string, transport: string): Entry | null => {
            if (current.total >= 64) { current.limit = 'rows'; return null; }
            current.total++; current.counts[kind]++; current.latest = kind;
            const entry: Entry = {method, transport, outcome: 'pending', http: 'none', mime: 'none', responseStatus: kind === 'userdetails' ? 'pending' : 'none'};
            current.last[kind] = entry; current.pending.add(entry);
            return entry;
        };
        const settle = (entry: Entry, outcome: string) => { if (!current.pending.has(entry)) return; current.pending.delete(entry); entry.outcome = outcome; if (entry.responseStatus === 'pending' && outcome !== 'response') entry.responseStatus = 'none'; };
        const userDetails = (entry: Entry, value: unknown) => {
            entry.responseStatus = statusOf(value);
            const key = own(value, 'pwdPublicKey');
            current.publicKey = typeof key === 'string' && key.length > 0 ? 'true' : 'false';
        };
        const readJson = async (entry: Entry, response: Response) => {
            const declared = response.headers.get('content-length');
            if (!response.body || declared && (!/^[0-9]+$/.test(declared) || Number(declared) > 65536)) { entry.responseStatus = 'unknown'; if (declared && Number(declared) > 65536) current.limit = 'bytes'; return; }
            let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
            try {
                reader = response.clone().body!.getReader(); readers.add(reader);
                const decoder = new TextDecoder('utf-8', {fatal: true}); let bytes = 0, text = '';
                for (;;) {
                    const part = await reader.read();
                    if (!active()) { entry.responseStatus = 'unknown'; return; }
                    if (part.done) { userDetails(entry, JSON.parse(text + decoder.decode())); return; }
                    bytes += part.value.byteLength;
                    if (bytes > 65536) { current.limit = 'bytes'; entry.responseStatus = 'unknown'; return; }
                    text += decoder.decode(part.value, {stream: true});
                }
            } catch { entry.responseStatus = 'unknown'; }
            finally { if (reader) { readers.delete(reader); void reader.cancel().catch(() => {}); } }
        };
        const wrappedFetch: typeof fetch = function(this: Window, input, init) {
            const result = Reflect.apply(originalFetch, this, arguments as unknown as unknown[]) as Promise<Response>;
            if (!active()) return result;
            let url: unknown, method: unknown;
            try {
                url = typeof input === 'string' ? input : input && typeof (input as URL).href === 'string' ? (input as URL).href : input && typeof (input as Request).url === 'string' ? (input as Request).url : undefined;
                method = init?.method ?? (input && typeof input === 'object' && 'method' in input ? (input as Request).method : 'GET');
            } catch { return result; }
            const kind = kindOf(url);
            if (!kind) return result;
            const entry = record(kind, methodOf(method), 'fetch');
            if (!entry) return result;
            if (init && Object.hasOwn(init, 'body')) classifyBody(current, init.body);
            else if (methodOf(method) !== 'get') { current.identifier = 'unknown'; current.password = 'unknown'; }
            // Our handler is registered before the site's, so the clone happens
            // before the site can consume the body. The site keeps `result`.
            result.then(response => {
                if (!current.pending.has(entry) || !active()) return;
                const opaque = response.type === 'opaque' || response.type === 'opaqueredirect';
                entry.http = httpOf(response.status);
                entry.mime = opaque ? 'opaque' : mimeOf(response.headers.get('content-type'), response.body === null || response.headers.get('content-length') === '0' || [204, 205, 304].includes(response.status));
                settle(entry, 'response');
                if (kind === 'userdetails') { if (entry.mime === 'json') void readJson(entry, response); else entry.responseStatus = 'unknown'; }
            }, () => { if (active()) settle(entry, 'network-error'); }).catch(() => {});
            return result;
        };
        const wrappedOpen = function(this: XMLHttpRequest, method: string, url: string | URL) {
            const kind = active() ? kindOf(typeof url === 'string' ? url : url && typeof url.href === 'string' ? url.href : undefined) : null;
            if (kind) opened.set(this, {kind, method: methodOf(method)}); else opened.delete(this);
            return Reflect.apply(originalOpen, this, arguments as unknown as unknown[]);
        } as typeof XMLHttpRequest.prototype.open;
        const wrappedSend: typeof XMLHttpRequest.prototype.send = function(this: XMLHttpRequest, body) {
            const meta = active() ? opened.get(this) : undefined;
            const entry = meta ? record(meta.kind, meta.method, 'xhr') : null;
            if (entry) {
                if (body !== undefined && body !== null) classifyBody(current, body);
                let timedOut = false;
                const onTimeout = () => { timedOut = true; };
                const listener = () => {
                    listeners.delete(this); this.removeEventListener('timeout', onTimeout);
                    if (!active()) return;
                    if (!this.status) { settle(entry, timedOut ? 'timeout' : 'network-error'); return; }
                    entry.http = httpOf(this.status);
                    let empty = false;
                    try { empty = ['', 'text'].includes(this.responseType) ? this.responseText.length === 0 : this.response === null; } catch { empty = false; }
                    entry.mime = mimeOf(this.getResponseHeader('content-type'), empty);
                    settle(entry, 'response');
                    if (meta!.kind !== 'userdetails') return;
                    if (entry.mime !== 'json') { entry.responseStatus = 'unknown'; return; }
                    try {
                        if (this.responseType === 'json') userDetails(entry, this.response);
                        else if (['', 'text'].includes(this.responseType) && this.responseText.length <= 65536) userDetails(entry, JSON.parse(this.responseText));
                        else { if (this.responseText.length > 65536) current.limit = 'bytes'; entry.responseStatus = 'unknown'; }
                    } catch { entry.responseStatus = 'unknown'; }
                };
                listeners.set(this, listener);
                this.addEventListener('timeout', onTimeout, {once: true}); this.addEventListener('loadend', listener, {once: true});
            }
            return Reflect.apply(originalSend, this, arguments as unknown as unknown[]);
        };
        // Native form submission is a document departure: its response is never
        // observable here. It counts as a navigation request that stays pending
        // until pagehide marks it lost. Checked on window bubble, after the site.
        const onSubmit = (event: Event) => {
            if (!active() || event.defaultPrevented) return;
            const form = event.target as HTMLFormElement | null;
            if (!form || form.tagName !== 'FORM') return;
            // The effective action/method, as N1a resolves them (document/marriott.ts): a present
            // submitter formaction/formmethod overrides the form's; an empty action is the document
            // URL and an unrecognized method keyword is get.
            let action: unknown, method: unknown;
            try {
                const submitter = (event as SubmitEvent).submitter as Element | null | undefined;
                const own = (name: string) => !!submitter && typeof submitter.hasAttribute === 'function' && submitter.hasAttribute(name);
                const keyword = (raw: string | null) => { const v = (raw ?? '').trim().toLowerCase(); return ['get', 'post', 'dialog'].includes(v) ? v : 'get'; };
                action = new URL((own('formaction') ? submitter!.getAttribute('formaction') : form.getAttribute('action')) || location.href, document.baseURI).href;
                method = keyword(own('formmethod') ? submitter!.getAttribute('formmethod') : form.getAttribute('method'));
            } catch { return; }
            const kind = kindOf(action);
            if (kind) record(kind, methodOf(method), 'navigation');
        };
        // Departure loses the window whether or not a request is pending; no request is invented.
        const onPagehide = () => { if (!stopped) current.departed = true; for (const entry of [...current.pending]) settle(entry, 'observation-lost'); };
        let timer: ReturnType<typeof setTimeout>;
        current.stop = () => {
            if (stopped) return;
            stopped = true; clearTimeout(timer);
            window.removeEventListener('submit', onSubmit); window.removeEventListener('pagehide', onPagehide);
            if (window.fetch === wrappedFetch) window.fetch = originalFetch;
            if (XMLHttpRequest.prototype.open === wrappedOpen) XMLHttpRequest.prototype.open = originalOpen;
            if (XMLHttpRequest.prototype.send === wrappedSend) XMLHttpRequest.prototype.send = originalSend;
            for (const [xhr, listener] of listeners) xhr.removeEventListener('loadend', listener);
            listeners.clear(); for (const reader of readers) void reader.cancel().catch(() => {}); readers.clear();
        };
        window.fetch = wrappedFetch; XMLHttpRequest.prototype.open = wrappedOpen; XMLHttpRequest.prototype.send = wrappedSend;
        window.addEventListener('submit', onSubmit); window.addEventListener('pagehide', onPagehide);
        timer = setTimeout(() => { for (const entry of [...current.pending]) settle(entry, 'timeout'); current.stop(); }, Math.max(0, current.expiresAt - Date.now()));
        states.set(request.key, current); state = current;
    }
    if (!state || state.href !== location.href) return {ok: false, code: 'stale-handle'};
    if (request.action === 'stop') { state.stop(); states.delete(request.key); }
    const facts: MarriottLoginFact[] = [{id: 'login.path-class', value: state.latest === null ? 'none' : state.latest === 'other-auth' ? 'other-account-auth' : state.latest}];
    for (const kind of ['userdetails', 'other-auth', 'unknown'] as const) {
        const n = state.counts[kind], e = state.last[kind];
        facts.push({id: `login.${kind}-count`, value: n === 0 ? 'none' : n === 1 ? 'one' : 'many'},
            {id: `login.${kind}-method`, value: e ? e.method : 'none'}, {id: `login.${kind}-transport`, value: e ? e.transport : 'none'},
            {id: `login.${kind}-outcome`, value: e ? e.outcome : 'none'}, {id: `login.${kind}-http`, value: e ? e.http : 'none'}, {id: `login.${kind}-mime`, value: e ? e.mime : 'none'});
    }
    const ud = state.last.userdetails;
    facts.push({id: 'login.userdetails-response-status', value: ud ? ud.responseStatus : 'none'}, {id: 'login.identifier', value: state.identifier}, {id: 'login.password', value: state.password},
        {id: 'login.public-key', value: state.publicKey}, {id: 'login.preprocessing', value: state.password === 'transformed' ? 'observed' : 'unknown'}, {id: 'login.endpoint-known', value: 'no'}, {id: 'login.window', value: state.departed ? 'observation-lost' : 'intact'}, {id: 'login.pending', value: state.pending.size ? 'yes' : 'no'});
    return {ok: true, result: {facts, result: null, complete: state.limit === null, limit: state.limit}};
}
