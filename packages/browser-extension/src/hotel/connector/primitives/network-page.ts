import type {Results, ErrorCode} from '../contract.js';
export interface NetworkRequest {action: 'start' | 'read' | 'stop'; key: string; href: string; expiresAt: number}
export type NetworkReply = {ok: true; result: Results<'network.read'>} | {ok: false; code: ErrorCode};
/** Fixed login observation. Request bodies/headers are never inspected. Bounded
 * response bodies yield only registered value-free facts and are then discarded. */
export function hotelNetworkObservation(request: NetworkRequest): NetworkReply {
    type State = {href: string; expiresAt: number; count: number; status?: number; outcome: string; limit: 'rows' | 'bytes' | 'nodes' | null; akamai: boolean; form: {reset: string; invalid: string}; stop: () => void};
    const scope = globalThis as typeof globalThis & {__hotelConnectorNetworkV1?: Map<string, State>};
    const states = scope.__hotelConnectorNetworkV1 ??= new Map<string, State>();
    if (window !== window.top || location.origin !== 'https://www.hilton.com' || location.href !== request.href) return {ok: false, code: 'document-changed'};
    const own = (v: unknown, key: string): any => { if (!v || typeof v !== 'object') return undefined; const d = Object.getOwnPropertyDescriptor(v, key); return d && Object.hasOwn(d, 'value') ? d.value : undefined; };
    const approved = (url: unknown, method: unknown) => {
        if (typeof url !== 'string' || url.length > 8192 || method !== 'POST') return false;
        try { const u = new URL(url, location.href); return u.origin === location.origin && /^\/en\/auth2\/api\/guest\/login\/[^/]+\/$/.test(u.pathname) && !u.username && !u.password && !u.search && !u.hash; } catch { return false; }
    };
    const formFacts = (state: State) => {
        const walker = document.createTreeWalker(document, 0xffffffff), inputs: HTMLInputElement[] = [];
        let node: Node | null, count = 0;
        while ((node = walker.nextNode())) { if (++count > 12000) { state.limit = 'nodes'; return; } if (node.nodeType === 1 && (node as Element).tagName === 'INPUT') inputs.push(node as HTMLInputElement); }
        // Native recovery-page requires one password in the entire document,
        // including unnamed/other-named controls, before reading either value.
        const passwords = inputs.filter(n => n.type === 'password');
        const users = inputs.filter(n => ['text', 'email'].includes(n.type) && (n.name === 'username' || n.autocomplete === 'username' || n.type === 'email' && n.name === 'email'));
        if (passwords.length !== 1 || passwords[0]!.name !== 'password' || users.length !== 1 || !users[0]!.form || users[0]!.form !== passwords[0]!.form) { state.form = {reset: 'absent', invalid: 'absent'}; return; }
        const getter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.get!;
        state.form = {reset: getter.call(users[0]) === '' || getter.call(passwords[0]) === '' ? 'true' : 'false', invalid: users[0]!.getAttribute('aria-invalid') === 'true' || passwords[0]!.getAttribute('aria-invalid') === 'true' ? 'true' : 'false'};
    };
    let state = states.get(request.key);
    if (request.action === 'start') {
        if (state || states.size >= 64 || request.expiresAt <= Date.now() || request.expiresAt > Date.now() + 30000) return {ok: false, code: 'invalid-input'};
        if (states.size) return {ok: false, code: 'unauthorized-action'};
        const originalFetch = window.fetch, originalOpen = XMLHttpRequest.prototype.open, originalSend = XMLHttpRequest.prototype.send;
        const requests = new WeakMap<XMLHttpRequest, boolean>(), listeners = new Map<XMLHttpRequest, () => void>(), readers = new Set<ReadableStreamDefaultReader<Uint8Array>>();
        const pendingParses = new Set<() => void>();
        const current: State = {href: location.href, expiresAt: request.expiresAt, count: 0, outcome: 'no-request-observed', limit: null, akamai: false, form: {reset: 'absent', invalid: 'absent'}, stop: () => {}};
        let stopped = false;
        const active = () => !stopped && Date.now() < current.expiresAt && location.href === current.href;
        const count = () => { if (current.count >= 64) current.limit = 'rows'; else current.count++; current.outcome = 'response-unfinished'; };
        const classify = (status: number, value: unknown) => {
            if (!active()) return;
            current.status = status;
            const error = own(own(value, 'error'), 'status'), member = own(own(own(value, 'data'), 'userInfo'), 'hhonorsNumber');
            const validMember = typeof member === 'string' && /^[0-9]{4,32}$/.test(member) || typeof member === 'number' && Number.isSafeInteger(member) && member > 0 && /^[0-9]{4,32}$/.test(String(member));
            // 27d525f recovery-page:342; hotel-recovery-page:265. Only the
            // existing HTTP-equivalent codes, never raw errors or messages.
            const errors=own(value,'errors');
            const denied=Array.isArray(errors)&&errors.some(e=>[403,429,'403','429'].includes(own(own(e,'extensions'),'code')));
            current.outcome = [403, 429].includes(status) || denied ? 'denied' : [200, 400, 401].includes(status) && typeof error === 'string' && /^(invalid_credentials|invalid_password|incorrect_password|invalid_login|invalid_grant)$/.test(error) ? 'credential-rejected' : status === 200 && ['CHALLENGE', 'SOL'].includes(own(value, 'status')) ? 'challenge' : status === 200 && own(value, 'status') === 'CONTINUE' && validMember ? 'accepted' : 'request-observed';
        };
        const responseFacts = async (response: Response, url: string) => {
            if (!active() || response.redirected || response.type === 'opaqueredirect' || !approved(response.url || url, 'POST')) return;
            current.status = response.status;
            if (!response.body || !/^application\/(?:[a-z0-9.+-]+\+)?json\b/i.test(response.headers.get('content-type') ?? '')) { classify(response.status, undefined); return; }
            const declared = response.headers.get('content-length');
            if (declared && (!/^[0-9]+$/.test(declared) || Number(declared) > 65536)) { current.limit = 'bytes'; return; }
            let reader: ReadableStreamDefaultReader<Uint8Array> | undefined, finished=false;
            let cancel!:()=>void;
            const interrupted=new Promise<void>(resolve=>{cancel=resolve;});
            pendingParses.add(cancel);
            const timer=setTimeout(cancel,Math.max(0,Math.min(3000,current.expiresAt-Date.now())));
            try {
                reader = response.clone().body!.getReader(); readers.add(reader);
                await Promise.race([interrupted,(async()=>{
                    const decoder = new TextDecoder('utf-8', {fatal: true}); let bytes = 0, text = '';
                    while (active()&&!finished) {
                        const part = await reader!.read(); if (!active()||finished) return;
                        if (part.done) { classify(response.status, JSON.parse(text + decoder.decode())); return; }
                        bytes += part.value.byteLength;
                        if (bytes > 65536) { current.limit = 'bytes'; return; }
                        text += decoder.decode(part.value, {stream: true});
                    }
                })()]);
            } catch { if (active()) classify(response.status, undefined); }
            finally { finished=true;clearTimeout(timer);pendingParses.delete(cancel);if (reader) { readers.delete(reader); void reader.cancel().catch(() => {}); } }
        };
        const wrappedFetch: typeof fetch = function(this: Window, input, init) {
            const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input instanceof Request ? input.url : undefined;
            const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
            let observe = active() && approved(url, method);
            if (observe && current.count >= 64) { current.limit = 'rows'; observe = false; }
            if (observe) count();
            const result = Reflect.apply(originalFetch, this, [input, init]) as Promise<Response>;
            // The site's continuation may replace the Document immediately.
            // Complete only the bounded fixed classification first, returning
            // the same Response and preserving the original rejection reason.
            return observe?result.then(async response=>{try{await responseFacts(response,url!);}catch{/* no response data escapes */}return response;}):result;
        };
        const wrappedOpen = function(this: XMLHttpRequest, method: string, url: string | URL, ...rest: any[]) {
            requests.set(this, active() && approved(typeof url === 'string' ? url : url.href, method));
            return Reflect.apply(originalOpen, this, [method, url, ...rest]);
        } as typeof XMLHttpRequest.prototype.open;
        const wrappedSend: typeof XMLHttpRequest.prototype.send = function(this: XMLHttpRequest, body) {
            if (active() && requests.get(this) && current.count >= 64) current.limit = 'rows';
            else if (active() && requests.get(this)) {
                count();
                const listener = () => {
                    listeners.delete(this);
                    if (!active() || !approved(this.responseURL, 'POST')) return;
                    try {
                        if (!['', 'text'].includes(this.responseType)) { classify(this.status, undefined); return; }
                        const text = this.responseText;
                        if (text.length > 65536 || new TextEncoder().encode(text).length > 65536) { current.limit = 'bytes'; return; }
                        classify(this.status, JSON.parse(text));
                    } catch { classify(this.status, undefined); }
                };
                listeners.set(this, listener); this.addEventListener('loadend', listener, {once: true});
            }
            return Reflect.apply(originalSend, this, [body]);
        };
        const onAkamai = () => { if (active()) current.akamai = true; };
        document.addEventListener('akamai-challenge-noreload', onAkamai);
        let timer: ReturnType<typeof setTimeout>;
        current.stop = () => {
            if (stopped) return;
            formFacts(current); stopped = true; clearTimeout(timer);
            document.removeEventListener('akamai-challenge-noreload', onAkamai);
            if (window.fetch === wrappedFetch) window.fetch = originalFetch;
            if (XMLHttpRequest.prototype.open === wrappedOpen) XMLHttpRequest.prototype.open = originalOpen;
            if (XMLHttpRequest.prototype.send === wrappedSend) XMLHttpRequest.prototype.send = originalSend;
            for (const [xhr, listener] of listeners) xhr.removeEventListener('loadend', listener);
            listeners.clear();for(const cancel of pendingParses)cancel();pendingParses.clear();for (const reader of readers) void reader.cancel().catch(() => {}); readers.clear();
        };
        window.fetch = wrappedFetch; XMLHttpRequest.prototype.open = wrappedOpen; XMLHttpRequest.prototype.send = wrappedSend;
        timer = setTimeout(current.stop, Math.max(0, current.expiresAt - Date.now()));
        states.set(request.key, current); state = current;
    }
    if (!state || state.href !== location.href) return {ok: false, code: 'stale-handle'};
    formFacts(state);
    if (request.action === 'stop') { state.stop(); states.delete(request.key); }
    const outcome = state.count ? state.outcome : state.akamai ? 'akamai-replay' : state.form.invalid === 'true' ? 'rhf-invalid' : state.form.reset === 'true' ? 'rhf-reset' : 'no-request-observed';
    return {ok: true, result: {facts: [{id: 'login.request-count', value: state.count}, {id: 'login.observation', value: outcome as any}, {id: 'login.form-reset', value: state.form.reset as any}, {id: 'login.form-invalid', value: state.form.invalid as any}, {id: 'login.akamai-replay', value: state.akamai ? 'true' : 'false'}, ...(state.status === undefined ? [] : [{id: 'http.status', value: state.status}])], result: null, complete: state.limit === null, limit: state.limit}};
}
