import { type HotelAccountStage, type HiltonLoginShape, type HiltonLoginSubmit } from '../../protocol.js';
export type HiltonInspection = {
    state: 'authenticated';
    identity: string;
} | {
    state: 'pending';
    stage: HotelAccountStage;
} | {
    state: 'signed-out' | 'access-denied' | 'challenge' | 'site-changed' | 'network-error';
    stage?: HotelAccountStage;
};
export interface HiltonLoginShapeEvidence {
    shape: HiltonLoginShape;
    submit: HiltonLoginSubmit;
    settled: boolean;
}
// Transitional source alias for the existing tests and callers; both names run
// the same closed classifier and expose no page values.
export type HiltonStableLoginEvidence = HiltonLoginShapeEvidence;
// A closed, value-free classifier used only after the ordinary account reader
// sees Hilton's login application without its JS SDK. Never return field values,
// arbitrary text/title, or URL components.
export function hiltonLoginShape(): HiltonLoginShapeEvidence {
    const visible = (element: Element) => element.isConnected && element.getClientRects().length > 0 && getComputedStyle(element).visibility !== 'hidden' && getComputedStyle(element).display !== 'none';
    const result = (shape: HiltonLoginShape, submit: HiltonLoginSubmit = 'none', settled = true): HiltonLoginShapeEvidence => ({ shape, submit, settled });
    if (document.readyState !== 'complete')
        return result('none', 'none', false);
    const refusal = [...document.querySelectorAll('h1,h2,[role="alert"]')].some(element => visible(element) && /^(Access Denied|SOMETHING WENT WRONG)$/i.test((element.textContent ?? '').trim()));
    if (refusal)
        return result('access-denied');
    const challenge = [...document.querySelectorAll('input,iframe,[id],[class]')].some(element => {
        if (!visible(element))
            return false;
        if (element.matches('input') && (/one-time-code/i.test(element.getAttribute('autocomplete') ?? '') || /(otp|verification|security)[-_ ]?code/i.test((element.getAttribute('name') ?? '') + ' ' + element.id)))
            return true;
        const marker = (element.getAttribute('src') ?? '') + ' ' + element.id + ' ' + element.className;
        return /(captcha|challenge|recaptcha|hcaptcha)/i.test(marker);
    });
    if (challenge)
        return result('challenge');
    let exact = false;
    try {
        exact = location.origin === 'https://www.hilton.com' && location.pathname === '/en/hilton-honors/login/';
    }
    catch { }
    if (!exact || !document.querySelector('script#__NEXT_DATA__,script[src*="/_next/static/"]'))
        return result('none');
    const userSelector = 'input[type="text"][name="username"],input[type="email"][name="username"],input[type="text"][autocomplete="username"],input[type="email"][autocomplete="username"],input[type="email"][name="email"]';
    const candidates = [...document.querySelectorAll<HTMLFormElement>('form')].filter(form => visible(form) && ([...form.querySelectorAll(userSelector)].some(visible) || form.querySelector('input[type="password"]') !== null));
    if (candidates.length === 0)
        return result('none');
    if (candidates.length !== 1)
        return result('ambiguous', 'multiple');
    const form = candidates[0]!;
    const reactSubmitReady = Object.getOwnPropertyNames(form).some(key => {
        if (!key.startsWith('__reactProps$'))
            return false;
        const descriptor = Object.getOwnPropertyDescriptor(form, key);
        return !!descriptor && Object.hasOwn(descriptor, 'value') && !!descriptor.value && typeof descriptor.value === 'object' && typeof (descriptor.value as {
            onSubmit?: unknown;
        }).onSubmit === 'function';
    });
    const sameOrigin = (raw: string | null) => {
        try {
            return new URL(raw || location.href, document.baseURI).origin === 'https://www.hilton.com';
        }
        catch {
            return false;
        }
    };
    const ownTarget = (raw: string | null) => !raw || raw === '_self';
    const controls = [...form.querySelectorAll<HTMLButtonElement | HTMLInputElement>('button[type="submit"],input[type="submit"]')].filter(visible);
    let submit: HiltonLoginSubmit = 'none';
    if (controls.length > 1)
        submit = 'multiple';
    else if (controls.length === 1) {
        const control = controls[0]!, label = (control instanceof HTMLInputElement ? control.value : control.textContent ?? '').replace(/\s+/g, ' ').trim();
        if (control.disabled || control.getAttribute('aria-disabled') === 'true')
            submit = 'disabled';
        else if (/^sign in$/i.test(label))
            submit = 'sign-in';
        else if (/^continue$/i.test(label))
            submit = 'continue';
        else if (/^next$/i.test(label))
            submit = 'next';
        else
            submit = 'other';
        if (!sameOrigin(control.getAttribute('formaction') || form.getAttribute('action')) || !ownTarget(control.getAttribute('formtarget')))
            return result('ambiguous', submit);
    }
    if (!sameOrigin(form.getAttribute('action')) || !ownTarget(form.getAttribute('target')) || !form.getAttribute('target') && !ownTarget(document.querySelector('base[target]')?.getAttribute('target') ?? null))
        return result('ambiguous', submit);
    if (!['sign-in', 'continue', 'next'].includes(submit))
        return result('ambiguous', submit);
    const visibleUsers = [...form.querySelectorAll<HTMLInputElement>(userSelector)].filter(visible);
    const enabledUsers = visibleUsers.filter(input => !input.disabled && !input.readOnly && !input.matches(':disabled'));
    const allText = [...form.querySelectorAll<HTMLInputElement>('input[type="text"],input[type="email"]')].filter(visible);
    const allPasswords = [...form.querySelectorAll<HTMLInputElement>('input[type="password"]')];
    const visiblePasswords = allPasswords.filter(visible), enabledPasswords = visiblePasswords.filter(input => !input.disabled && !input.readOnly && !input.matches(':disabled'));
    if (visibleUsers.length !== allText.length || visibleUsers.length > 1 || enabledUsers.length > 1 || visiblePasswords.length > 1 || enabledPasswords.length > 1)
        return result('ambiguous', submit);
    const allowed = new Set<Element>([...visibleUsers, ...visiblePasswords, ...controls]);
    const extraRequired = [...form.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>('input,select,textarea')].filter(element => visible(element) && element.required && !allowed.has(element) && !(element instanceof HTMLInputElement && element.type === 'checkbox'));
    if (extraRequired.length)
        return result('ambiguous', submit);
    if (enabledUsers.length === 1 && allPasswords.length === 0)
        return result('identifier-only', submit, reactSubmitReady);
    if (enabledUsers.length === 1 && allPasswords.length === 1 && enabledPasswords.length === 1)
        return result('combined', submit, reactSubmitReady);
    if (enabledUsers.length === 0 && visibleUsers.length <= 1 && allPasswords.length === 1 && enabledPasswords.length === 1)
        return result('password-only', submit, reactSubmitReady);
    return result('ambiguous', submit);
}
export const hiltonStableLoginEvidence = hiltonLoginShape;
// Serialized into a pinned MAIN-world document, with no module closure. Hilton's
// observed AuthClient.getGuestInfo() returns its own guestInfoPromise data field.
// Read that current promise directly: never invoke guest/fetch/refresh helpers,
// and never retain an old guest object across inspections (plan 3.4A-r2).
export async function hiltonPage(): Promise<HiltonInspection> {
    if (location.origin !== 'https://www.hilton.com')
        return { state: 'site-changed', stage: 'origin-mismatch' };
    const visible = (element: Element) => element.getClientRects().length > 0 && getComputedStyle(element).visibility !== 'hidden';
    if ([...document.querySelectorAll('h1,h2,[role="alert"]')].some(element => visible(element) && /^(Access Denied|SOMETHING WENT WRONG)$/i.test((element.textContent ?? '').trim())))
        return { state: 'access-denied' };
    // Visible sign-in evidence: a password input or an exact "Sign In" control.
    // Shared by both login-state reads so `false` means signed out only with it.
    // The fixed kind (a password field wins) names the negative branch; callers
    // stabilize it before treating it as signed-out.
    const signInEvidence = (): 'password-field' | 'signin-control' | undefined => {
        const shown = [...document.querySelectorAll('input[type="password"],button,a,[role="button"]')].filter(visible);
        return shown.some(element => element.matches('input[type="password"]')) ? 'password-field' : shown.some(element => /^sign in$/i.test((element.textContent ?? '').trim())) ? 'signin-control' : undefined;
    };
    type Client = {
        getIsLoggedIn?: unknown;
    };
    const scope = window as unknown as {
        authClient?: Client;
    };
    const client = scope.authClient;
    let loggedIn: unknown, loginStage: HotelAccountStage = 'sdk-pending';
    try {
        // Read the same optional method once and preserve its receiver. Missing
        // optional calls stay pending; noncallable values still fail immediately.
        const method = client?.getIsLoggedIn;
        if (method === undefined || method === null)
            loginStage = client == null ? 'sdk-missing' : 'login-state-unavailable';
        else if (typeof method !== 'function')
            return { state: 'site-changed', stage: 'login-state-unavailable' };
        else
            loggedIn = Reflect.apply(method, client, []);
    }
    catch {
        return { state: 'site-changed', stage: 'login-state-error' };
    }
    if (loggedIn !== true) {
        // A false value during SDK startup is not, by itself, an expired session.
        const signIn = signInEvidence();
        if (loggedIn === false && signIn)
            return { state: 'signed-out', stage: signIn === 'password-field' ? 'sdk-false-password-field' : 'sdk-false-signin-control' };
        if (loginStage === 'sdk-missing') {
            // Fixed document facts only: marker presence does not prove script loading,
            // and a reference-page title is not evidence of an HTTP status/challenge.
            const title = document.title;
            if (title === 'Hilton Page Reference Code')
                loginStage = 'sdk-missing-reference-page';
            else {
                const app = !!document.querySelector('script#__NEXT_DATA__,script[src*="/_next/static/"]');
                if (title === 'Hilton Honors Login' && signIn)
                    loginStage = app ? 'sdk-missing-login-app' : 'sdk-missing-login-page';
                else if (app)
                    loginStage = 'sdk-missing-app-shell';
            }
        }
        return { state: 'pending', stage: loginStage };
    }
    if (!client)
        return { state: 'site-changed', stage: 'sdk-missing' };
    const descriptor = Object.getOwnPropertyDescriptor(client, 'guestInfoPromise');
    if (!descriptor)
        return { state: 'site-changed', stage: 'guest-promise-missing' };
    if (!Object.hasOwn(descriptor, 'value'))
        return { state: 'site-changed', stage: 'guest-promise-accessor' };
    const current = descriptor.value as unknown;
    if (current === null)
        return { state: 'pending', stage: 'guest-promise-pending' };
    if (!(current instanceof Promise) || Object.getPrototypeOf(current) !== Promise.prototype)
        return { state: 'site-changed', stage: 'guest-promise-non-native' };
    let guest: unknown, timer: ReturnType<typeof setTimeout> | undefined;
    try {
        // Awaiting the SDK's existing promise performs no new guest/auth requests.
        // Using the native then also avoids invoking a per-instance then accessor.
        const cached = new Promise<unknown>((resolve, reject) => { Promise.prototype.then.call(current, resolve, reject); });
        guest = await Promise.race([cached, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('guest-timeout')), 3000); })]);
    }
    catch {
        return { state: 'network-error', stage: 'guest-promise-error' };
    }
    finally {
        clearTimeout(timer);
    }
    if (location.origin !== 'https://www.hilton.com')
        return { state: 'site-changed', stage: 'origin-mismatch' };
    let verificationStage: HotelAccountStage = 'scripting-failure';
    try {
        if (scope.authClient !== client)
            return { state: 'pending', stage: 'sdk-changed' };
        verificationStage = 'login-state-error';
        // Same rule as the first read: a missing method or a non-boolean is pending,
        // and `false` with visible sign-in evidence is the same named negative branch
        // (stabilized by tabs.inspect before it counts as signed-out).
        const method = client.getIsLoggedIn;
        if (method === undefined || method === null)
            return { state: 'pending', stage: 'login-state-unavailable' };
        if (typeof method !== 'function')
            return { state: 'site-changed', stage: 'login-state-unavailable' };
        const confirmed = Reflect.apply(method, client, []);
        if (confirmed !== true) {
            const evidence = confirmed === false ? signInEvidence() : undefined;
            if (evidence)
                return { state: 'signed-out', stage: evidence === 'password-field' ? 'sdk-false-password-field' : 'sdk-false-signin-control' };
            return { state: 'pending', stage: 'sdk-pending' };
        }
        verificationStage = 'guest-promise-error';
        const after = Object.getOwnPropertyDescriptor(client, 'guestInfoPromise');
        if (!after)
            return { state: 'site-changed', stage: 'guest-promise-missing' };
        if (!Object.hasOwn(after, 'value'))
            return { state: 'site-changed', stage: 'guest-promise-accessor' };
        if (after.value !== current)
            return { state: 'pending', stage: 'guest-promise-changed' };
    }
    catch {
        return { state: 'site-changed', stage: verificationStage };
    }
    const number = (guest as {
        guest?: {
            hhonors?: {
                hhonorsNumber?: unknown;
            };
        };
    } | null)?.guest?.hhonors?.hhonorsNumber;
    if (number === undefined || number === null)
        return { state: 'site-changed', stage: 'member-identity-missing' };
    if ((typeof number !== 'string' && typeof number !== 'number') || !/^\d{4,32}$/.test(String(number)))
        return { state: 'site-changed', stage: 'member-identity-invalid' };
    return { state: 'authenticated', identity: String(number) };
}
// Value-free discovery runs in ISOLATED before every pinned MAIN invocation.
export function hiltonDocument(): 'ready' | 'loading' | 'untrusted' {
    if (location.origin !== 'https://www.hilton.com')
        return 'untrusted';
    return document.readyState === 'interactive' || document.readyState === 'complete' ? 'ready' : 'loading';
}
// Serialized alone: whether the Hilton document finished loading (`complete`),
// used only to stabilize an SDK-false negative. No page value is read.
export function hiltonDocumentComplete(): 'complete' | 'incomplete' | 'untrusted' {
    if (location.origin !== 'https://www.hilton.com')
        return 'untrusted';
    return document.readyState === 'complete' ? 'complete' : 'incomplete';
}
export type HiltonNativeResult = {
    inspection: HiltonInspection;
    attempted: boolean;
};
export type HiltonNativeApplication = 'auth' | 'guests' | 'search';
// Serialized into MAIN. Only public configuration classification crosses worlds.
export function hiltonNativeConfig(): HiltonNativeApplication | 'pending' | 'unsupported' {
    if (location.origin !== 'https://www.hilton.com')
        return 'unsupported';
    const own = (o: unknown, k: string): unknown => {
        if (!o || typeof o !== 'object')
            return undefined;
        const d = Object.getOwnPropertyDescriptor(o, k);
        return d && Object.hasOwn(d, 'value') ? d.value : undefined;
    };
    const env = own(globalThis, '__ENV');
    if (!env || typeof env !== 'object' || Object.getPrototypeOf(env) !== Object.prototype)
        return 'pending';
    const endpoint = own(env, 'DX_GRAPHQL_CLIENT_URI'), app = own(env, 'APP_NAME');
    const customerEndpoint = (value: unknown): boolean => {
        if (typeof value !== 'string' || value.length > 512)
            return false;
        try {
            return new URL(value, location.origin).href === 'https://www.hilton.com/graphql/customer';
        }
        catch {
            return false;
        }
    };
    if (app === 'dx_shop_search_app') {
        const appId = own(env, 'DX_AUTH_API_CUSTOMER_APP_ID');
        return typeof appId === 'string' && appId.length > 0 && appId.length <= 512 && customerEndpoint(endpoint) && customerEndpoint(own(env, 'BROWSER_DX_GQL_URI')) ? 'search' : 'unsupported';
    }
    if (app === 'dx_guests_app') {
        const appId = own(env, 'DX_AUTH_APP_ID_OHW'), customerAppId = own(env, 'DX_AUTH_API_CUSTOMER_APP_ID');
        const validAppId = (value: unknown) => typeof value === 'string' && value.length > 0 && value.length <= 512;
        return customerEndpoint(endpoint) && (validAppId(appId) || validAppId(customerAppId)) ? 'guests' : 'unsupported';
    }
    return customerEndpoint(endpoint) && !!own(env, 'DX_AUTH_APP_ID_OHW') && (app === undefined || app === '' || app === 'dx_auth2_app') ? 'auth' : 'unsupported';
}
// Serialized into the pinned ISOLATED world. Tokens and guest IDs stay here.
// The shared guest query was observed in Hilton's auth app on 2026-09-14; each
// supported app still identifies itself in the request URL. This sends one
// ordinary account read and deliberately omits the SDK's refresh/logout paths.
export async function hiltonNativeAccount(application: HiltonNativeApplication): Promise<HiltonNativeResult> {
    let attempted = false;
    const result = (inspection: HiltonInspection): HiltonNativeResult => ({ inspection: attempted && inspection.state === 'pending' ? { state: 'network-error', stage: 'native-request-failed' } : inspection, attempted });
    if (application !== 'auth' && application !== 'guests' && application !== 'search')
        return result({ state: 'site-changed', stage: 'native-config-unsupported' });
    const validId = (value: unknown): value is string | number => typeof value === 'string' && /^[1-9]\d{0,31}$/.test(value) ||
        typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
    const visible = (e: Element) => e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden';
    if (location.origin !== 'https://www.hilton.com')
        return result({ state: 'site-changed', stage: 'origin-mismatch' });
    if (document.title === 'Hilton Page Reference Code' || [...document.querySelectorAll('h1,h2,[role="alert"]')].some(e => visible(e) && /^(Access Denied|SOMETHING WENT WRONG|Verify you are human|Verify your identity)$/i.test((e.textContent ?? '').trim())))
        return result({ state: 'access-denied' });
    function metadata(): {
        value: Record<string, unknown> | null;
        legacy: boolean;
        invalid: boolean;
    } {
        const raw = document.cookie;
        if (typeof raw !== 'string' || raw.length > 65536)
            return { value: null, legacy: false, invalid: true };
        const matches: string[] = [];
        let legacy = false;
        for (const part of raw.split(';')) {
            const at = part.indexOf('=');
            if (at < 0)
                continue;
            const name = part.slice(0, at).trim();
            if (name === 'webGuestMetadata')
                matches.push(part.slice(at + 1).trim());
            if (name === 'authentication' || name === 'wso2AuthToken')
                legacy = true;
        }
        if (matches.length === 0)
            return { value: null, legacy, invalid: false };
        const encoded = matches[0];
        if (matches.length !== 1 || encoded === undefined || encoded.length > 8192)
            return { value: null, legacy, invalid: true };
        try {
            const value: unknown = JSON.parse(decodeURIComponent(encoded));
            if (!value || typeof value !== 'object' || Array.isArray(value))
                throw Error();
            return { value: value as Record<string, unknown>, legacy, invalid: false };
        }
        catch {
            return { value: null, legacy, invalid: true };
        }
    }
    let before: ReturnType<typeof metadata>;
    try {
        before = metadata();
    }
    catch {
        return result({ state: 'site-changed', stage: 'native-metadata-invalid' });
    }
    if (before.invalid)
        return result({ state: 'site-changed', stage: 'native-metadata-invalid' });
    const value = before.value;
    if (!value) {
        return result(before.legacy ? { state: 'site-changed', stage: 'native-legacy-unsupported' } : { state: 'pending', stage: 'native-session-missing' });
    }
    const guestId = value.guestId;
    if (value.webGuestTokenType !== 'user' || value.userRealm === 'corp' || !validId(guestId)) {
        const signInForm = location.pathname === '/en/hilton-honors/login/' && [...document.querySelectorAll('input[type="password"]')].some(password => {
            const form = password.closest('form');
            return visible(password) && !!form && [...form.querySelectorAll('input[type="text"],input[type="email"]')].some(visible) && [...form.querySelectorAll('button,input[type="submit"]')].some(button => visible(button) && (button.matches('input[type="submit"]') || /^sign in$/i.test((button.textContent ?? '').trim())));
        });
        if (!before.legacy && value.userRealm !== 'corp' && ['app', 'tempLogin'].includes(String(value.webGuestTokenType)) && signInForm)
            return result({ state: 'signed-out' });
        return result({ state: 'site-changed', stage: 'native-session-unsupported' });
    }
    const query = "query guest($guestId: BigInt!, $language: String!) {\n  guest(guestId: $guestId, language: $language) {\n    guestId\n    userName\n    hhonors {\n      hhonorsNumber\n      isFamilyAndFriends\n      isLongTenure10\n      isLTAMember\n      isSMBMember\n      isTeamMember\n      isTeamMemberSpouse\n      isOwner\n      isLongTenure20\n      isOwnerHGV\n      isOwnerHGVNew\n      isB2BMember\n      programAccountsDetail {\n        programAccountSummary(filter: {accountStatus: \"active\"}) {\n          accountId\n          accountName\n          accountType\n          memberId\n        }\n        programAccountEntryUrl {\n          url\n          label\n        }\n      }\n      summary {\n        points: totalPointsFmt\n        tier\n        tierName\n        totalPoints\n        totalPointsFmt\n      }\n      packages {\n        packageName\n      }\n    }\n    personalinfo {\n      name {\n        firstName @toTitleCase\n        lastName @toTitleCase\n        nameFmt @toTitleCase\n        nameLocalizations {\n          firstName\n          lastName\n          nameFmt\n        }\n      }\n      emails(filter: {preferred: true}) {\n        emailAddressHashed\n      }\n    }\n  }\n}";
    const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 15000);
    try {
        attempted = true;
        const appName = application === 'auth' ? 'dx_auth2_app' : application === 'guests' ? 'dx_guests_app' : 'dx_shop_search_app';
        const response = await fetch(`https://www.hilton.com/graphql/customer?appName=${appName}&operationName=guest`, {
            method: 'POST', credentials: 'same-origin', cache: 'no-store', redirect: 'error', signal: controller.signal,
            headers: { 'Content-Type': 'application/json; charset=utf-8', 'Accept': 'application/json; charset=utf-8', 'dx-platform': 'web' },
            body: JSON.stringify({ query, variables: { guestId, language: 'en' }, operationName: 'guest' }),
        });
        if (response.status !== 200) {
            controller.abort();
            return result(response.status === 401 ? { state: 'signed-out' } : response.status === 403 ? { state: 'access-denied' } : { state: 'network-error', stage: 'native-request-failed' });
        }
        if (!/^application\/(?:[a-z0-9.+-]+\+)?json\b/i.test(response.headers.get('content-type') ?? '') || response.headers.get('dx-completeness') === '0' || !response.body) {
            controller.abort();
            return result({ state: 'site-changed', stage: 'native-response-invalid' });
        }
        const reader = response.body.getReader(), chunks: Uint8Array[] = [];
        let length = 0;
        while (true) {
            const part = await reader.read();
            if (part.done)
                break;
            length += part.value.byteLength;
            if (length > 262144) {
                controller.abort();
                void reader.cancel().catch(() => { });
                return result({ state: 'site-changed', stage: 'native-response-invalid' });
            }
            chunks.push(part.value);
        }
        const bytes = new Uint8Array(length);
        let at = 0;
        for (const chunk of chunks) {
            bytes.set(chunk, at);
            at += chunk.byteLength;
        }
        let payload: unknown;
        try {
            payload = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
        }
        catch {
            return result({ state: 'site-changed', stage: 'native-response-invalid' });
        }
        if (!payload || typeof payload !== 'object' || Array.isArray(payload))
            return result({ state: 'site-changed', stage: 'native-response-invalid' });
        const body = payload as {
            errors?: unknown;
            data?: {
                guest?: {
                    guestId?: unknown;
                    hhonors?: {
                        hhonorsNumber?: unknown;
                    };
                };
            };
        };
        if (Object.hasOwn(body, 'errors') && (!Array.isArray(body.errors) || body.errors.length > 0))
            return result({ state: 'site-changed', stage: 'native-response-invalid' });
        const guest = body.data?.guest, member = guest?.hhonors?.hhonorsNumber;
        if (!validId(guest?.guestId) || String(guest.guestId) !== String(guestId))
            return result({ state: 'site-changed', stage: 'native-response-invalid' });
        if (!(typeof member === 'string' && /^\d{4,32}$/.test(member) || typeof member === 'number' && Number.isSafeInteger(member) && member > 0 && /^\d{4,32}$/.test(String(member))))
            return result({ state: 'site-changed', stage: 'member-identity-invalid' });
        const after = metadata();
        if (location.origin !== 'https://www.hilton.com' || after.invalid || after.value?.webGuestTokenType !== 'user' || after.value.userRealm !== value.userRealm || !validId(after.value.guestId) || String(after.value.guestId) !== String(guestId))
            return result({ state: 'site-changed', stage: 'native-session-changed' });
        return result({ state: 'authenticated', identity: String(member) });
    }
    catch {
        return result({ state: 'network-error', stage: 'native-request-failed' });
    }
    finally {
        clearTimeout(timer);
    }
}
