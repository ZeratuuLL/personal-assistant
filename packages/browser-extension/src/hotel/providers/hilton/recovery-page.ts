export type HiltonRecoveryObservation = 'installed' | 'pending' | 'accepted' | 'challenge' | 'credential-rejected' | 'access-denied' | 'unknown-page' | 'no-request-observed' | 'akamai-replay' | 'rhf-invalid' | 'rhf-reset' | 'submit-no-request' | 'response-unfinished';
type HiltonRecoveryTerminal = Exclude<HiltonRecoveryObservation, 'installed' | 'pending'>;
type HiltonRecoveryMessage = HiltonRecoveryTerminal | 'request-observed';
// A fixed, value-reduced bridge keeps the observed outcome across the site's
// immediate navigation. Only ISOLATED has access to extension runtime messaging.
export function hiltonRecoveryBridge(action: 'install' | 'stop', key: string): 'installed' | 'unknown-page' {
    if (window !== window.top || location.origin !== 'https://www.hilton.com' || !/^[a-f0-9]{32}$/.test(key))
        return 'unknown-page';
    const scope = globalThis as unknown as {
        chrome?: {
            runtime?: {
                sendMessage: (message: unknown) => Promise<unknown>;
            };
        };
        __personalAssistantHiltonRecoveryBridge?: {
            key: string;
            listener: EventListener;
        };
    };
    if (action === 'stop') {
        const current = scope.__personalAssistantHiltonRecoveryBridge;
        if (current?.key === key) {
            window.removeEventListener('hotel-hilton-recovery-observation-v1', current.listener);
            delete scope.__personalAssistantHiltonRecoveryBridge;
            return 'installed';
        }
        return 'unknown-page';
    }
    if (action !== 'install' || scope.__personalAssistantHiltonRecoveryBridge || !scope.chrome?.runtime?.sendMessage)
        return 'unknown-page';
    const listener: EventListener = event => {
        try {
            const raw = (event as CustomEvent<unknown>).detail;
            if (typeof raw !== 'string' || raw.length > 256)
                return;
            const value = JSON.parse(raw) as {
                key?: unknown;
                state?: unknown;
            };
            if (!value || Object.keys(value).sort().join(',') !== 'key,state' || value.key !== key || !['request-observed', 'accepted', 'challenge', 'credential-rejected', 'access-denied', 'unknown-page', 'no-request-observed', 'akamai-replay', 'rhf-invalid', 'rhf-reset', 'submit-no-request', 'response-unfinished'].includes(String(value.state)))
                return;
            void scope.chrome!.runtime!.sendMessage({ type: 'hotel-hilton-recovery-observation-v1', key, state: value.state }).catch(() => { });
        }
        catch { }
    };
    window.addEventListener('hotel-hilton-recovery-observation-v1', listener);
    scope.__personalAssistantHiltonRecoveryBridge = { key, listener };
    return 'installed';
}
// MAIN receives only an operation and random nonsecret correlation key. This
// observes the site's one normal POST; it never constructs an auth request.
export function hiltonRecoveryObserver(action: 'install' | 'read' | 'stop', key: string): HiltonRecoveryObservation {
    if (window !== window.top || location.origin !== 'https://www.hilton.com' || !/^[a-f0-9]{32}$/.test(key))
        return 'unknown-page';
    type State = {
        key: string;
        read: () => HiltonRecoveryObservation;
        stop: () => HiltonRecoveryObservation;
    };
    const scope = globalThis as unknown as {
        __personalAssistantHiltonRecoveryV1?: State;
    };
    const descriptor = Object.getOwnPropertyDescriptor(scope, '__personalAssistantHiltonRecoveryV1');
    const current = descriptor && Object.hasOwn(descriptor, 'value') ? descriptor.value as State | undefined : undefined;
    if (action === 'read' || action === 'stop') {
        if (!current || current.key !== key || typeof current.read !== 'function' || typeof current.stop !== 'function')
            return 'unknown-page';
        const result = action === 'stop' ? current.stop() : current.read();
        if (action === 'stop')
            delete scope.__personalAssistantHiltonRecoveryV1;
        return result;
    }
    if (action !== 'install' || descriptor || location.pathname !== '/en/hilton-honors/login/')
        return 'unknown-page';
    let capturedUser: HTMLInputElement, capturedPass: HTMLInputElement;
    try {
        const forms = [...document.querySelectorAll<HTMLFormElement>('form')].filter(form => !!form.querySelector('input[name="username"][type="text"]'));
        if (forms.length !== 1)
            return 'unknown-page';
        const capturedUsers = forms[0]!.querySelectorAll<HTMLInputElement>('input[name="username"][type="text"]'), capturedPasswords = forms[0]!.querySelectorAll<HTMLInputElement>('input[name="password"][type="password"]');
        if (capturedUsers.length !== 1 || capturedPasswords.length !== 1 || document.querySelectorAll('input[type="password"]').length !== 1)
            return 'unknown-page';
        capturedUser = capturedUsers[0]!;
        capturedPass = capturedPasswords[0]!;
    }
    catch {
        return 'unknown-page';
    }
    let state: HiltonRecoveryObservation = 'pending', count = 0, stopped = false, akamaiReplay = false;
    const fetchOriginal = window.fetch, xhr = XMLHttpRequest.prototype, openOriginal = xhr.open, sendOriginal = xhr.send;
    const requests = new WeakMap<XMLHttpRequest, boolean>(), listeners = new Map<XMLHttpRequest, () => void>(), readers = new Set<ReadableStreamDefaultReader<Uint8Array>>();
    const matches = (url: string, method: string) => {
        try {
            const u = new URL(url, location.href);
            return method === 'POST' && u.origin === 'https://www.hilton.com' && !u.username && !u.password && !u.search && !u.hash && /^\/en\/auth2\/api\/guest\/login\/[^/]+\/$/.test(u.pathname);
        }
        catch {
            return false;
        }
    };
    const classify = (status: number, body: unknown): HiltonRecoveryTerminal => {
        if (status === 403 || status === 429)
            return 'access-denied';
        if (!body || typeof body !== 'object' || Array.isArray(body))
            return 'unknown-page';
        const v = body as {
            status?: unknown;
            data?: {
                userInfo?: {
                    hhonorsNumber?: unknown;
                };
            };
            error?: {
                status?: unknown;
            };
            errors?: {
                extensions?: {
                    code?: unknown;
                };
            }[];
        };
        if (Array.isArray(v.errors) && v.errors.some(e => e && ['403', '429'].includes(String(e.extensions?.code))))
            return 'access-denied';
        if ((status === 200 || status === 400 || status === 401) && typeof v.error?.status === 'string' && /^(?:invalid_credentials|invalid_password|incorrect_password|invalid_login|invalid_grant)$/.test(v.error.status))
            return 'credential-rejected';
        if (status !== 200)
            return 'unknown-page';
        if (v.status === 'CHALLENGE' || v.status === 'SOL')
            return 'challenge';
        const member = v.data?.userInfo?.hhonorsNumber;
        if (v.status === 'CONTINUE' && (typeof member === 'string' && /^\d{4,32}$/.test(member) || typeof member === 'number' && Number.isSafeInteger(member) && member > 0 && /^\d{4,32}$/.test(String(member))))
            return 'accepted';
        return 'unknown-page';
    };
    const report = (value: HiltonRecoveryMessage) => { window.dispatchEvent(new CustomEvent('hotel-hilton-recovery-observation-v1', { detail: JSON.stringify({ key, state: value }) })); };
    const begin = () => {
        count++;
        if (count === 1 && !stopped) {
            report('request-observed');
            return true;
        }
        if (count !== 1) {
            state = 'unknown-page';
            report(state);
        }
        return false;
    };
    const finish = (next: HiltonRecoveryTerminal) => {
        if (!stopped && count === 1 && state === 'pending') {
            state = next;
            report(next);
        }
    };
    async function response(response: Response): Promise<void> {
        let reader: ReadableStreamDefaultReader<Uint8Array> | undefined, timer: ReturnType<typeof setTimeout> | undefined;
        try {
            if (response.status === 403 || response.status === 429) {
                finish('access-denied');
                return;
            }
            if (response.redirected || !/^application\/(?:[a-z0-9.+-]+\+)?json\b/i.test(response.headers.get('content-type') ?? '') || !response.body) {
                finish('unknown-page');
                return;
            }
            reader = response.clone().body!.getReader();
            readers.add(reader);
            const parsed = (async () => {
                const chunks: Uint8Array[] = [];
                let length = 0;
                while (true) {
                    const part = await reader!.read();
                    if (part.done)
                        break;
                    length += part.value.byteLength;
                    if (length > 65536)
                        throw Error();
                    chunks.push(part.value);
                }
                const bytes = new Uint8Array(length);
                let at = 0;
                for (const chunk of chunks) {
                    bytes.set(chunk, at);
                    at += chunk.byteLength;
                }
                return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) as unknown;
            })();
            const body = await Promise.race([parsed, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(Error()), 3000); })]);
            finish(classify(response.status, body));
        }
        catch {
            finish('unknown-page');
        }
        finally {
            clearTimeout(timer);
            if (reader) {
                readers.delete(reader);
                void reader.cancel().catch(() => { });
            }
        }
    }
    const fetchWrapped: typeof fetch = function (this: unknown, input, init) {
        let selected = false;
        try {
            selected = matches(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, String(init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase());
        }
        catch { }
        const observing = selected && begin();
        let pending: Promise<Response>;
        try {
            pending = Reflect.apply(fetchOriginal, this, [input, init]);
        }
        catch (error) {
            if (observing)
                finish('unknown-page');
            throw error;
        }
        // Complete the bounded classification before delivering this response to the
        // site's handler, which can immediately replace the document after success.
        return observing ? pending.then(async (value) => { await response(value); return value; }, error => { finish('unknown-page'); throw error; }) : pending;
    };
    const openWrapped = function (this: XMLHttpRequest, method: string, url: string | URL, ...rest: unknown[]) { requests.set(this, matches(String(url), String(method).toUpperCase())); return Reflect.apply(openOriginal, this, [method, url, ...rest]); } as typeof xhr.open;
    const sendWrapped = function (this: XMLHttpRequest, ...args: unknown[]) {
        if (requests.get(this) && begin()) {
            const request = this;
            const listener = () => {
                listeners.delete(request);
                request.removeEventListener('loadend', listener);
                try {
                    if (request.status === 403 || request.status === 429) {
                        finish('access-denied');
                        return;
                    }
                    if (!matches(request.responseURL, 'POST') || !['', 'text'].includes(request.responseType) || !/^application\/(?:[a-z0-9.+-]+\+)?json\b/i.test(request.getResponseHeader('content-type') ?? '') || request.responseText.length > 65536) {
                        finish('unknown-page');
                        return;
                    }
                    finish(classify(request.status, JSON.parse(request.responseText)));
                }
                catch {
                    finish('unknown-page');
                }
            };
            listeners.set(request, listener);
            request.addEventListener('loadend', listener, { once: true });
        }
        try {
            return Reflect.apply(sendOriginal, this, args);
        }
        catch (error) {
            finish('unknown-page');
            throw error;
        }
    } as typeof xhr.send;
    const onAkamai = () => { akamaiReplay = true; };
    document.addEventListener('akamai-challenge-noreload', onAkamai);
    const noRequest = (): HiltonRecoveryTerminal => {
        if (akamaiReplay)
            return 'akamai-replay';
        try {
            if (location.pathname !== '/en/hilton-honors/login/')
                return 'no-request-observed';
            // Prefer the exact controls validated before fill. If React replaced them,
            // accept only one same-form replacement pair with the expected names and
            // safe input types; this preserves value-free validation/reset evidence.
            if (document.querySelectorAll('input[type="password"]').length !== 1)
                return 'no-request-observed';
            let user = capturedUser, pass = capturedPass;
            if (!user.isConnected || !pass.isConnected) {
                const userSelector = 'input[type="text"][name="username"],input[type="email"][name="username"],input[type="text"][autocomplete="username"],input[type="email"][autocomplete="username"],input[type="email"][name="email"]';
                const currentForms = [...document.querySelectorAll<HTMLFormElement>('form')].filter(form => !!form.querySelector(userSelector));
                if (currentForms.length !== 1)
                    return 'no-request-observed';
                const current = currentForms[0]!;
                const users = current.querySelectorAll<HTMLInputElement>(userSelector), passwords = current.querySelectorAll<HTMLInputElement>('input[name="password"]');
                if (users.length !== 1 || passwords.length !== 1)
                    return 'no-request-observed';
                user = users[0]!;
                pass = passwords[0]!;
                if (!user.isConnected || !pass.isConnected || user.form !== current || pass.form !== current || !['text', 'email'].includes(user.type) || pass.type !== 'password')
                    return 'no-request-observed';
            }
            const getter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.get;
            if (typeof getter !== 'function')
                return 'no-request-observed';
            if (user.getAttribute('aria-invalid') === 'true' || pass.getAttribute('aria-invalid') === 'true')
                return 'rhf-invalid';
            if (Reflect.apply(getter, user, []) === '' || Reflect.apply(getter, pass, []) === '')
                return 'rhf-reset';
            return 'submit-no-request';
        }
        catch {
            return 'no-request-observed';
        }
    };
    const stop = (): HiltonRecoveryObservation => {
        if (stopped)
            return state;
        if (state === 'pending') {
            state = count === 0 ? noRequest() : 'response-unfinished';
            report(state);
        }
        stopped = true;
        clearTimeout(timer);
        document.removeEventListener('akamai-challenge-noreload', onAkamai);
        if (window.fetch === fetchWrapped)
            window.fetch = fetchOriginal;
        if (xhr.open === openWrapped)
            xhr.open = openOriginal;
        if (xhr.send === sendWrapped)
            xhr.send = sendOriginal;
        for (const [request, listener] of listeners)
            request.removeEventListener('loadend', listener);
        listeners.clear();
        for (const reader of readers)
            void reader.cancel().catch(() => { });
        readers.clear();
        return state;
    };
    const timer = setTimeout(stop, 15000);
    try {
        window.fetch = fetchWrapped;
        xhr.open = openWrapped;
        xhr.send = sendWrapped;
        if (window.fetch !== fetchWrapped || xhr.open !== openWrapped || xhr.send !== sendWrapped)
            throw Error();
        Object.defineProperty(scope, '__personalAssistantHiltonRecoveryV1', { value: { key, read: () => state, stop }, configurable: true });
        return 'installed';
    }
    catch {
        stop();
        return 'unknown-page';
    }
}
