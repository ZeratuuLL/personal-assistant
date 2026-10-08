import { type HotelAccountStage } from '../../protocol.js';
export const ihgHomeURL = 'https://www.ihg.com/hotels/us/en/reservation';
// `ihg-sdk-site-inactive` keeps the registered SDK identity inside the extension
// (like `authenticated`) so callers can refuse a different account before any
// Sign In or credential use; it never crosses to the host.
export type IhgAccountInspection = {
    state: 'authenticated';
    identity: string;
} | {
    state: 'pending';
    stage: HotelAccountStage;
} | {
    state: 'signed-out';
    stage: 'ihg-sdk-site-inactive';
    identity: string;
} | {
    state: 'signed-out' | 'access-denied' | 'site-changed' | 'network-error';
    stage?: HotelAccountStage;
};
export type IhgAccountPageResult = IhgAccountInspection | {
    state: 'login-opened' | 'login-ready';
};
// The registered SDK identity behind a signed-out `ihg-sdk-site-inactive` answer.
export const ihgSiteInactiveIdentity = (state: {
    state: string;
    stage?: string;
    identity?: unknown;
}): string | undefined => state.state === 'signed-out' && state.stage === 'ihg-sdk-site-inactive' && typeof state.identity === 'string' ? state.identity : undefined;
// Serialized into one pinned document. A Gigya UID alone can describe implicit
// sign-in, so SDK identity proves the account only when Gigya also marks it as an
// explicitly registered account. v12: a registered SDK identity is still not an
// IHG site session; the site's own header must agree before and after the SDK
// read (see the classification below); v13 scopes those controls to the site's
// hooked header anchors (see `controls`). No form values, SDK response objects,
// page text or exceptions leave this reader.
export async function ihgAccountPage(href: string, operation: 'inspect' | 'login'): Promise<IhgAccountPageResult> {
    const pinned = () => location.origin === 'https://www.ihg.com' && location.href === href;
    if (!pinned())
        return { state: 'site-changed', stage: 'origin-mismatch' };
    const visible = (element: Element) => element.getClientRects().length > 0 && getComputedStyle(element).visibility !== 'hidden';
    const name = (element: Element) => (element.getAttribute('aria-label') ?? element.textContent ?? '').replace(/\s+/g, ' ').trim();
    // v13: only the site's own account anchors count: visible, inside a visible
    // header/banner, carrying IHG's native hook and the exact public name (observed
    // live: `a.login-signin` "Sign In" signed out, `a.login-signout` "Sign Out"
    // signed in). Controls elsewhere (body, footer, dialogs) are ignored; password,
    // refusal and challenge stay page-wide.
    const controls = () => {
        const headers = [...document.querySelectorAll('header,[role="banner"]')].filter(visible);
        const inHeader = (element: Element) => headers.some(root => root.contains(element));
        const signOut = [...document.querySelectorAll('a.login-signout')].some(element => inHeader(element) && visible(element) && /^(?:sign out|log out)$/i.test(name(element)));
        const signIn = [...document.querySelectorAll('a.login-signin')].filter(element => inHeader(element) && visible(element) && /^sign in(?: \/ join for free)?$/i.test(name(element)));
        // v14 fallback candidate (observed live after sign-out): the same hooked header
        // anchor named exactly "Account Home" whose rendered text is exactly the Sign In
        // wording. It never proves a session; it only corroborates the SDK's anonymous
        // answer and is a native entry for the login operation. Raw text stays here.
        const fallback = [...document.querySelectorAll('a.login-signin')].filter(element => !signIn.includes(element) && inHeader(element) && visible(element) &&
            (element.getAttribute('aria-label') ?? '').replace(/\s+/g, ' ').trim() === 'Account Home' && typeof (element as HTMLElement).innerText === 'string' &&
            /^sign in(?: \/ join for free)?$/i.test((element as HTMLElement).innerText.replace(/\s+/g, ' ').trim()));
        const password = [...document.querySelectorAll('input[type="password"]')].some(visible);
        return { signOut, signIn, fallback, password };
    };
    const refusal = () => [...document.querySelectorAll('h1,h2,[role="alert"]')].some(element => visible(element) && /^(?:access denied|forbidden)(?:\b|$)/i.test((element.textContent ?? '').trim()));
    const challenge = () => [...document.querySelectorAll('h1,h2,[role="alert"]')].some(element => visible(element) && /^(?:verify (?:your identity|you are human)|verification required|enter (?:the )?(?:verification|security) code)(?:\b|$)/i.test((element.textContent ?? '').trim())) ||
        [...document.querySelectorAll('iframe[title*="captcha" i],iframe[title*="challenge" i],input[autocomplete="one-time-code"]')].some(visible);
    if (refusal())
        return { state: 'access-denied' };
    if (challenge())
        return { state: 'access-denied', stage: 'ihg-human-verification' };
    const before = controls();
    if (operation === 'login') {
        if (before.signOut || before.password)
            return { state: 'login-ready' };
        // Open only the site's own hooked header Sign In anchor (strict name first, then
        // the v14 rendered fallback), outside forms. Never submit a login form or
        // replace the current page with a guessed URL.
        const entry = [...before.signIn, ...before.fallback].find(element => element.matches('a') && !element.closest('form') && !element.hasAttribute('form') && !element.hasAttribute('disabled') && element.getAttribute('aria-disabled') !== 'true' &&
            (!element.matches('a') || !element.getAttribute('target') || element.getAttribute('target') === '_self'));
        if (!entry || !pinned())
            return { state: 'site-changed', stage: 'ihg-login-control-unavailable' };
        (entry as HTMLElement).click();
        return { state: 'login-opened' };
    }
    // A visible password field is negative evidence only without a conflicting
    // sign-out control. Every signed-out answer names its fixed reason; the
    // inspection confirms it with a second read of the same document.
    if (before.password)
        return before.signOut ? { state: 'pending', stage: 'ihg-signin-signout-conflict' } : { state: 'signed-out', stage: 'ihg-password-visible' };
    // The SDK's anonymous answer may be corroborated by a strict or fallback Sign In.
    const visibleSignIn = before.signIn.length > 0 || before.fallback.length > 0;
    type Accounts = {
        getAccountInfo?: unknown;
    };
    const scope = window as unknown as {
        gigya?: {
            accounts?: Accounts;
        };
    };
    let sdk: typeof scope.gigya, accounts: Accounts | undefined, method: unknown;
    try {
        sdk = scope.gigya;
        accounts = sdk?.accounts;
        method = accounts?.getAccountInfo;
    }
    catch {
        return { state: 'site-changed', stage: 'ihg-sdk-error' };
    }
    // A missing SDK is never signed-out, whatever controls are visible: the page may
    // still be loading it. Fixed facts only name what is missing.
    if (method == null)
        return { state: 'pending', stage: sdk != null ? 'ihg-sdk-accounts-missing' : document.readyState === 'complete' ? 'ihg-sdk-missing-complete' : 'ihg-sdk-missing-loading' };
    if (typeof method !== 'function')
        return { state: 'site-changed', stage: 'ihg-sdk-error' };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const expired = Symbol('timeout'), failed = Symbol('failed'), unregistered = Symbol('unregistered'), unauthorized = Symbol('unauthorized');
    let value: unknown;
    try {
        value = await new Promise<unknown>(resolve => {
            timer = setTimeout(() => resolve(expired), 10000);
            try {
                Reflect.apply(method, accounts, [{ callback: (response: unknown) => {
                            try {
                                const result = response as {
                                    errorCode?: unknown;
                                    UID?: unknown;
                                    isRegistered?: unknown;
                                } | null;
                                // Only an explicit `false` is negative evidence; a missing or non-boolean
                                // flag is unknown (never signed-out, never authenticated).
                                if (result?.errorCode === 0 && result.isRegistered === false) {
                                    resolve(unregistered);
                                    return;
                                }
                                if (result?.errorCode === 0 && result.isRegistered !== true) {
                                    resolve(failed);
                                    return;
                                }
                                if (result?.errorCode === 403005 && visibleSignIn && !before.signOut) {
                                    resolve(unauthorized);
                                    return;
                                }
                                resolve(result?.errorCode === 0 && result.isRegistered === true && typeof result.UID === 'string' && result.UID.length > 0 && result.UID.length <= 256 ? result.UID : failed);
                            }
                            catch {
                                resolve(failed);
                            }
                        } }]);
            }
            catch {
                resolve(failed);
            }
        });
    }
    finally {
        clearTimeout(timer);
    }
    if (!pinned())
        return { state: 'site-changed', stage: 'origin-mismatch' };
    if (refusal())
        return { state: 'access-denied' };
    if (challenge())
        return { state: 'access-denied', stage: 'ihg-human-verification' };
    const after = controls();
    if (after.password)
        return { state: 'pending', stage: 'ihg-controls-changed' };
    try {
        if (scope.gigya !== sdk || sdk?.accounts !== accounts || accounts?.getAccountInfo !== method)
            return { state: 'pending', stage: 'sdk-changed' };
    }
    catch {
        return { state: 'site-changed', stage: 'ihg-sdk-error' };
    }
    if (value === expired)
        return { state: 'network-error', stage: 'ihg-identity-timeout' };
    // An explicit unregistered answer beside a visible sign-out control is contradictory.
    if (value === unregistered)
        return before.signOut || after.signOut ? { state: 'pending', stage: 'ihg-signin-signout-conflict' } : { state: 'signed-out', stage: 'ihg-sdk-unregistered' };
    if (value === unauthorized)
        return (after.signIn.length > 0 || after.fallback.length > 0) && !after.signOut ? { state: 'signed-out', stage: 'ihg-sdk-unauthorized' } : { state: 'site-changed', stage: 'member-identity-invalid' };
    if (value === failed || typeof value !== 'string')
        return { state: 'site-changed', stage: 'member-identity-invalid' };
    // A registered SDK identity is a site session only when the site's own header
    // shows it, unchanged around the SDK read: a visible sign-out with no Sign In
    // (a visible password was already excluded). A stable visible Sign In with no
    // sign-out is SDK-only; both, a change, or neither stays pending. Missing
    // controls are never read as a session. A fallback Sign In conflicts with a
    // sign-out like a strict one. v15: a stable fallback-only header (observed live
    // beside a hidden signed-in container) is the same SDK-only signed-out class as a
    // strict Sign In; it never authenticates, and the class must not change.
    const header = (value: ReturnType<typeof controls>) => {
        const anySignIn = value.signIn.length > 0 || value.fallback.length > 0;
        return value.signOut && anySignIn ? 'conflict' : value.signOut ? 'sign-out' : value.signIn.length > 0 ? 'sign-in' : anySignIn ? 'fallback' : 'none';
    };
    const was = header(before), now = header(after);
    if (was === 'conflict' || now === 'conflict')
        return { state: 'pending', stage: 'ihg-signin-signout-conflict' };
    if (was !== now)
        return { state: 'pending', stage: 'ihg-controls-changed' };
    if (now === 'sign-out')
        return { state: 'authenticated', identity: value };
    if (now === 'sign-in' || now === 'fallback')
        return { state: 'signed-out', stage: 'ihg-sdk-site-inactive', identity: value };
    return { state: 'pending', stage: 'ihg-site-session-unverified' };
}
// An isolated, value-free guard also detects replacement at the same URL.
export function ihgAccountDocument(href?: string): 'ready' | 'loading' | 'untrusted' {
    if (location.origin !== 'https://www.ihg.com' || href !== undefined && location.href !== href)
        return 'untrusted';
    return document.readyState === 'interactive' || document.readyState === 'complete' ? 'ready' : 'loading';
}
export function validIhgAccountPageResult(value: unknown, operation: 'inspect' | 'login'): value is IhgAccountPageResult {
    if (!value || typeof value !== 'object' || Array.isArray(value))
        return false;
    const v = value as Record<string, unknown>, keys = Object.keys(v).sort().join(',');
    if (operation === 'login' && (v.state === 'login-ready' || v.state === 'login-opened'))
        return keys === 'state';
    if (v.state === 'authenticated')
        return operation === 'inspect' && keys === 'identity,state' && typeof v.identity === 'string' && v.identity.length > 0 && v.identity.length <= 256;
    // A signed-out page answer always names one fixed reason.
    if (v.state === 'signed-out' && v.stage === 'ihg-sdk-site-inactive')
        return operation === 'inspect' && keys === 'identity,stage,state' && typeof v.identity === 'string' && v.identity.length > 0 && v.identity.length <= 256;
    if (v.state === 'signed-out')
        return operation === 'inspect' && keys === 'stage,state' && ['ihg-password-visible', 'ihg-sdk-unregistered', 'ihg-sdk-unauthorized'].includes(String(v.stage));
    if (v.state === 'access-denied')
        return keys === 'state' || keys === 'stage,state' && v.stage === 'ihg-human-verification';
    const stages = ['origin-mismatch', 'ihg-controls-unavailable', 'ihg-controls-changed', 'ihg-identity-timeout', 'ihg-sdk-error', 'ihg-login-control-unavailable', 'sdk-missing', 'sdk-changed', 'member-identity-invalid',
        'ihg-sdk-missing-loading', 'ihg-sdk-missing-complete', 'ihg-sdk-accounts-missing', 'ihg-signin-signout-conflict', 'ihg-site-session-unverified'];
    return typeof v.state === 'string' && ['pending', 'site-changed', 'network-error'].includes(v.state) && keys === 'stage,state' && typeof v.stage === 'string' && stages.includes(v.stage);
}
export type IhgRecoveryPageState = 'ready' | 'submitted' | 'submission-unknown' | 'challenge' | 'credential-rejected' | 'access-denied' | 'unknown-page';
// Serialized into one pinned, owned IHG top-level document. This adapter is
// deliberately not dispatched by the production worker until its exact form
// shape is confirmed against the current ordinary-Chrome login page.
// `fill-submit` dispatches at most once: Gigya `accounts.login` or one native
// submit click. `submitted` is the site's acknowledgment (callback `errorCode` 0,
// or the click returning). Every other outcome after dispatch started is
// `submission-unknown`; every other state proves no dispatch started.
export async function ihgRecoveryPage(href: string, action: 'inspect' | 'fill-submit' | 'clear', credential?: {
    username: string;
    password: string;
}): Promise<IhgRecoveryPageState> {
    let username: HTMLInputElement | undefined, password: HTMLInputElement | undefined, submitted = false, dispatched = false;
    const visible = (element: Element) => element.isConnected && element.getClientRects().length > 0 && getComputedStyle(element).visibility !== 'hidden';
    const pinned = () => window === window.top && location.origin === 'https://www.ihg.com' && location.href === href;
    const set = (input: HTMLInputElement, value: string) => {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
        if (!setter)
            throw Error();
        Reflect.apply(setter, input, [value]);
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.dispatchEvent(new Event('change', { bubbles: true }));
    };
    const pageState = (): 'challenge' | 'credential-rejected' | 'access-denied' | null => {
        const notices = [...document.querySelectorAll('h1,h2,[role="alert"]')].filter(visible).map(element => (element.textContent ?? '').replace(/\s+/g, ' ').trim());
        if (notices.some(value => /^(?:Access Denied|Forbidden)(?:[.!:]|$)/i.test(value)))
            return 'access-denied';
        if ([...document.querySelectorAll('input[autocomplete="one-time-code"],iframe[title*="challenge" i],iframe[title*="captcha" i]')].some(visible) || notices.some(value => /^(?:verify your identity|verification required|enter (?:the )?(?:verification|security) code)(?:[.!:]|$)/i.test(value)))
            return 'challenge';
        if (notices.some(value => /^(?:Incorrect|Invalid) (?:email|username|password|credentials)(?:[.!:]|$)/i.test(value) || /^(?:Email|Username|Password|Credentials) (?:is|are) incorrect(?:[.!:]|$)/i.test(value)))
            return 'credential-rejected';
        return null;
    };
    try {
        if (!pinned())
            return 'unknown-page';
        if (action === 'clear') {
            for (const input of document.querySelectorAll<HTMLInputElement>('input[type="password"]'))
                if (visible(input) && !input.disabled && !input.readOnly)
                    set(input, '');
            return 'ready';
        }
        const state = pageState();
        if (state)
            return state;
        let accounts: unknown, login: unknown;
        try {
            accounts = (window as unknown as {
                gigya?: {
                    accounts?: unknown;
                };
            }).gigya?.accounts;
            login = (accounts as {
                login?: unknown;
            } | undefined)?.login;
        }
        catch {
            return 'unknown-page';
        }
        const forms = [...document.querySelectorAll<HTMLFormElement>('form#gigya-login-form')].filter(visible);
        if (forms.length === 0) {
            const surface = [...document.querySelectorAll('form,input[type="text"],input[type="email"],input[type="password"],input[autocomplete="username"],input[autocomplete="current-password"]')].some(visible);
            if (surface || typeof login !== 'function')
                return 'unknown-page';
            if (action === 'inspect')
                return 'ready';
            if (action !== 'fill-submit' || !credential || typeof credential.username !== 'string' || credential.username.length < 1 || credential.username.length > 1024 || typeof credential.password !== 'string' || credential.password.length < 1 || credential.password.length > 4096)
                return 'unknown-page';
            const payload: {
                loginID: string;
                password: string;
                callback: (response: unknown) => void;
            } = { loginID: credential.username, password: credential.password, callback: () => { } };
            let timer: ReturnType<typeof setTimeout> | undefined;
            const answer = await new Promise<IhgRecoveryPageState>(resolve => {
                let settled = false;
                const finish = (value: IhgRecoveryPageState) => {
                    if (settled)
                        return;
                    settled = true;
                    clearTimeout(timer);
                    payload.loginID = '';
                    payload.password = '';
                    resolve(value);
                };
                payload.callback = response => {
                    try {
                        const code = (response as {
                            errorCode?: unknown;
                        } | null)?.errorCode;
                        if (code === 0) {
                            submitted = true;
                            finish('submitted');
                        }
                        else
                            finish('submission-unknown');
                    }
                    catch {
                        finish('submission-unknown');
                    }
                };
                timer = setTimeout(() => finish('submission-unknown'), 3000);
                dispatched = true;
                try {
                    Reflect.apply(login, accounts, [payload]);
                }
                catch {
                    finish('submission-unknown');
                }
            });
            return answer;
        }
        if (forms.length !== 1)
            return 'unknown-page';
        const form = forms[0]!;
        const users = [...form.querySelectorAll<HTMLInputElement>('input[name="username"][type="text"]')].filter(visible);
        const passwords = [...form.querySelectorAll<HTMLInputElement>('input[name="password"][type="password"]')].filter(visible);
        const submits = [...form.querySelectorAll<HTMLInputElement>('input[type="submit"]')].filter(element => visible(element) && /^(?:sign in|log in)$/i.test(element.value.trim()));
        if (users.length !== 1 || passwords.length !== 1 || submits.length !== 1 || [...document.querySelectorAll<HTMLInputElement>('input[type="password"]')].filter(visible).length !== 1)
            return 'unknown-page';
        const user = users[0]!, pass = passwords[0]!, submit = submits[0]!;
        const sameOrigin = (raw: string | null) => {
            try {
                return new URL(raw || location.href, document.baseURI).origin === 'https://www.ihg.com';
            }
            catch {
                return false;
            }
        };
        const ownTarget = (raw: string | null) => !raw || raw === '_self';
        const stable = () => pinned() && !pageState() && form.isConnected && user.isConnected && pass.isConnected && submit.isConnected && user.form === form && pass.form === form && submit.form === form &&
            !user.disabled && !user.readOnly && !pass.disabled && !pass.readOnly && !submit.disabled && ![user, pass, submit].some(element => element.matches(':disabled')) && sameOrigin(form.getAttribute('action')) && ownTarget(form.getAttribute('target')) && sameOrigin(submit.getAttribute('formaction') || form.getAttribute('action')) && ownTarget(submit.getAttribute('formtarget'));
        if (!stable())
            return 'unknown-page';
        if (typeof login !== 'function')
            return 'unknown-page';
        if (action === 'inspect')
            return 'ready';
        if (action !== 'fill-submit' || !credential || typeof credential.username !== 'string' || credential.username.length < 1 || credential.username.length > 1024 || typeof credential.password !== 'string' || credential.password.length < 1 || credential.password.length > 4096)
            return 'unknown-page';
        username = user;
        password = pass;
        set(username, credential.username);
        if (!stable() || username.value !== credential.username)
            return pageState() ?? 'unknown-page';
        set(password, credential.password);
        if (!stable() || username.value !== credential.username || password.value !== credential.password)
            return pageState() ?? 'unknown-page';
        submitted = true;
        dispatched = true;
        HTMLElement.prototype.click.call(submit);
        return 'submitted';
    }
    catch {
        return dispatched ? 'submission-unknown' : 'unknown-page';
    }
    finally {
        if (!submitted) {
            try {
                if (username?.isConnected)
                    set(username, '');
                if (password?.isConnected)
                    set(password, '');
            }
            catch { }
        }
        if (credential) {
            credential.username = '';
            credential.password = '';
        }
        username = undefined;
        password = undefined;
    }
}
