// Fixed N5 recipe, ported from the combined-form implementation.
import { type HiltonSubmitCheckReason } from '../../recovery-protocol.js';
// v12 submit results are neutral: `submit-dispatched` only means the exact form's
// submit event was seen and our scoped guard cancelled its native default. It
// never means the site handled the event or that a login request was sent.
export type HiltonRecoveryPageState = 'ready' | 'not-ready' | 'filled' | 'submitted' | 'native-invalid' | 'submit-not-reached' | 'submit-unhandled' | 'submit-dispatched' | 'submit-dispatched-error' | 'challenge' | 'access-denied' | 'unknown-page';
// Serialized only into the top-level pinned ISOLATED document. The credential is
// used by this one invocation and is never put in a page-global object or result.
export function hiltonCredentialPage(action: 'inspect' | 'fill' | 'clear', credential?: null | {
    username: string;
    password: string;
}, expiry = 0): HiltonRecoveryPageState {
    let username: HTMLInputElement | undefined, password: HTMLInputElement | undefined, filled = false;
    const visible = (e: Element) => e.isConnected && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden';
    const trusted = () => (action === 'clear' || Number.isSafeInteger(expiry) && Date.now() < expiry) && window === window.top && location.origin === 'https://www.hilton.com' && location.pathname === '/en/hilton-honors/login/';
    const set = (input: HTMLInputElement, value: string) => {
        if (value && !trusted()) throw Error();
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
        if (!setter)
            throw Error();
        Reflect.apply(setter, input, [value]);
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.dispatchEvent(new Event('change', { bubbles: true }));
    };
    const pageState = (): 'challenge' | 'access-denied' | null => {
        const notices = [...document.querySelectorAll('h1,h2,[role="alert"]')].filter(visible);
        if (document.title === 'Hilton Page Reference Code' || notices.some(e => /^(?:Access Denied|SOMETHING WENT WRONG)$/i.test((e.textContent ?? '').trim())))
            return 'access-denied';
        if ([...document.querySelectorAll('input[autocomplete="one-time-code"],iframe[title*="challenge" i],iframe[title*="captcha" i]')].some(visible) || notices.some(e => /^(?:enter (?:your |the )?(?:verification|security) code|verify your identity|security check)(?:[.!:]|$)/i.test((e.textContent ?? '').trim())))
            return 'challenge';
        return null;
    };
    try {
        if (!trusted())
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
        if (action !== 'inspect' && action !== 'fill')
            return 'unknown-page';
        const sameOrigin = (raw: string | null) => {
            try {
                return new URL(raw || location.href, document.baseURI).origin === 'https://www.hilton.com';
            }
            catch {
                return false;
            }
        };
        const ownTarget = (raw: string | null) => !raw || raw === '_self';
        const forms = [...document.querySelectorAll<HTMLFormElement>('form')].filter(form => visible(form) && !!form.querySelector('input[type="text"][name="username"],input[type="email"][name="username"],input[type="text"][autocomplete="username"],input[type="email"][autocomplete="username"],input[type="email"][name="email"]'));
        if (forms.length !== 1)
            return 'unknown-page';
        const form = forms[0]!;
        const find = () => {
            if (!trusted() || pageState() || !visible(form) || !sameOrigin(form.getAttribute('action')) || !ownTarget(form.getAttribute('target')))
                return null;
            // A base target also governs an otherwise target-less form.
            if (!form.getAttribute('target') && !ownTarget(document.querySelector('base[target]')?.getAttribute('target') ?? null))
                return null;
            const users = [...form.querySelectorAll<HTMLInputElement>('input[type="text"][name="username"],input[type="email"][name="username"],input[type="text"][autocomplete="username"],input[type="email"][autocomplete="username"],input[type="email"][name="email"]')].filter(visible);
            const passwords = [...form.querySelectorAll<HTMLInputElement>('input[type="password"]')].filter(visible);
            const buttons = [...form.querySelectorAll<HTMLButtonElement>('button[type="submit"]')].filter(e => visible(e) && /^sign in$/i.test((e.getAttribute('aria-label') ?? e.textContent ?? '').replace(/\s+/g, ' ').trim()));
            if (users.length !== 1 || passwords.length !== 1 || buttons.length !== 1 || [...document.querySelectorAll('input[type="password"]')].filter(visible).length !== 1)
                return null;
            const user = users[0]!, pass = passwords[0]!, button = buttons[0]!;
            if (user.form !== form || pass.form !== form || button.form !== form || user.disabled || user.readOnly || pass.disabled || pass.readOnly || button.disabled || user.matches(':disabled') || pass.matches(':disabled') || button.matches(':disabled'))
                return null;
            if (!sameOrigin(button.getAttribute('formaction') || form.getAttribute('action')) || !ownTarget(button.getAttribute('formtarget')))
                return null;
            if ([...document.querySelectorAll<HTMLFormElement>('form')].filter(f => visible(f) && !!f.querySelector('input[type="text"][name="username"],input[type="email"][name="username"],input[type="text"][autocomplete="username"],input[type="email"][autocomplete="username"],input[type="email"][name="email"]')).length !== 1)
                return null;
            return { user, pass, button };
        };
        const elements = find();
        if (!elements)
            return 'unknown-page';
        if (action === 'inspect')
            return 'ready';
        if (!credential || typeof credential.username !== 'string' || !credential.username || credential.username.length > 1024 || typeof credential.password !== 'string' || !credential.password || credential.password.length > 4096)
            return 'unknown-page';
        username = elements.user;
        password = elements.pass;
        const stable = () => { const current = find(); return !!current && current.user === username && current.pass === password && current.button === elements.button; };
        if (!stable())
            return 'unknown-page';
        set(username, credential.username);
        if (!stable() || username.value !== credential.username)
            return pageState() ?? 'unknown-page';
        set(password, credential.password);
        if (!stable() || username.value !== credential.username || password.value !== credential.password)
            return pageState() ?? 'unknown-page';
        // The immediate second extension invocation performs the ordinary submit.
        filled = true;
        return 'filled';
    }
    catch {
        return 'unknown-page';
    }
    finally {
        if (!filled) {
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
// MAIN receives no credential argument. It revalidates only the already-filled
// owned Hilton form. `check` is read-only readiness: the same exact form with
// React's onSubmit attached. `submit` performs the single native prototype click
// with a window-capture guard scoped to this form: it cancels only the browser's
// native form submission, so the page's own handlers still run. The guard is not
// absolute: an earlier window-capture listener that stops immediate propagation,
// or page code calling form.submit(), bypasses it. A window `error` event during
// the click is counted without reading its message.
// v16: `check` names the first failed precondition with a fixed reason (see
// `hiltonSubmitCheckReasons`); `submit` keeps exactly its earlier results.
export function hiltonCredentialSubmit(mode: 'check', expiry: number): 'ready' | HiltonSubmitCheckReason;
export function hiltonCredentialSubmit(mode: 'submit', expiry: number): HiltonRecoveryPageState;
export function hiltonCredentialSubmit(mode: 'check' | 'submit' = 'submit', expiry = 0): HiltonRecoveryPageState | HiltonSubmitCheckReason {
    const visible = (e: Element) => e.isConnected && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden';
    const trusted = () => Number.isSafeInteger(expiry) && Date.now() < expiry && window === window.top && location.origin === 'https://www.hilton.com' && location.pathname === '/en/hilton-honors/login/';
    const sameOrigin = (raw: string | null) => {
        try {
            return new URL(raw || location.href, document.baseURI).origin === 'https://www.hilton.com';
        }
        catch {
            return false;
        }
    };
    const ownTarget = (raw: string | null) => !raw || raw === '_self';
    // Check mode reports the reason; submit mode keeps its former `unknown-page`.
    const fail = (reason: HiltonSubmitCheckReason): HiltonRecoveryPageState | HiltonSubmitCheckReason => mode === 'check' ? reason : 'unknown-page';
    try {
        if (!trusted())
            return fail('route');
        const forms = [...document.querySelectorAll<HTMLFormElement>('form')].filter(form => visible(form) && !!form.querySelector('input[type="text"][name="username"],input[type="email"][name="username"],input[type="text"][autocomplete="username"],input[type="email"][autocomplete="username"],input[type="email"][name="email"]'));
        if (forms.length !== 1)
            return fail('form-count');
        const form = forms[0]!;
        if (!sameOrigin(form.getAttribute('action')) || !ownTarget(form.getAttribute('target')) || !form.getAttribute('target') && !ownTarget(document.querySelector('base[target]')?.getAttribute('target') ?? null))
            return fail('form-target');
        const users = [...form.querySelectorAll<HTMLInputElement>('input[type="text"][name="username"],input[type="email"][name="username"],input[type="text"][autocomplete="username"],input[type="email"][autocomplete="username"],input[type="email"][name="email"]')].filter(visible), passwords = [...form.querySelectorAll<HTMLInputElement>('input[type="password"]')].filter(visible);
        const buttons = [...form.querySelectorAll<HTMLButtonElement>('button[type="submit"]')].filter(e => visible(e) && /^sign in$/i.test((e.getAttribute('aria-label') ?? e.textContent ?? '').replace(/\s+/g, ' ').trim()));
        if (users.length !== 1 || passwords.length !== 1 || buttons.length !== 1 || [...document.querySelectorAll('input[type="password"]')].filter(visible).length !== 1)
            return fail('control-count');
        const user = users[0]!, pass = passwords[0]!, button = buttons[0]!;
        if (user.form !== form || pass.form !== form || button.form !== form)
            return fail('control-form');
        if (user.disabled || user.readOnly || pass.disabled || pass.readOnly || button.disabled || user.matches(':disabled') || pass.matches(':disabled') || button.matches(':disabled'))
            return fail('control-disabled');
        if (!sameOrigin(button.getAttribute('formaction') || form.getAttribute('action')) || !ownTarget(button.getAttribute('formtarget')))
            return fail('button-target');
        if (Object.hasOwn(form, 'requestSubmit') || Object.hasOwn(button, 'click') || Object.hasOwn(user, 'validity') || Object.hasOwn(pass, 'validity'))
            return fail('own-override');
        const input = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.get, validity = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'validity')?.get;
        const click = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'click')?.value, events = EventTarget.prototype;
        const add = Object.getOwnPropertyDescriptor(events, 'addEventListener')?.value, remove = Object.getOwnPropertyDescriptor(events, 'removeEventListener')?.value;
        if (typeof input !== 'function' || typeof validity !== 'function' || typeof click !== 'function' || typeof add !== 'function' || typeof remove !== 'function')
            return fail('prototype');
        if (Reflect.apply(input, user, []) === '' || Reflect.apply(input, pass, []) === '')
            return fail('empty-value');
        const userValidity = Reflect.apply(validity, user, []) as ValidityState, passValidity = Reflect.apply(validity, pass, []) as ValidityState;
        if (!userValidity?.valid || !passValidity?.valid)
            return 'native-invalid';
        const handler = Object.getOwnPropertyNames(form).some(key => {
            if (!key.startsWith('__reactProps$'))
                return false;
            const descriptor = Object.getOwnPropertyDescriptor(form, key);
            return !!descriptor && Object.hasOwn(descriptor, 'value') && !!descriptor.value && typeof descriptor.value === 'object' && typeof (descriptor.value as {
                onSubmit?: unknown;
            }).onSubmit === 'function';
        });
        if (mode === 'check')
            return handler ? 'ready' : 'handler-pending';
        if (mode !== 'submit' || !handler)
            return 'unknown-page';
        const prevent = Object.getOwnPropertyDescriptor(Event.prototype, 'preventDefault')?.value, ErrorType = ErrorEvent;
        if (typeof prevent !== 'function' || typeof ErrorType !== 'function')
            return 'unknown-page';
        let seen = false, errors = 0;
        const guard = (event: Event) => {
            if (event.target !== form)
                return;
            seen = true;
            if (event.cancelable)
                Reflect.apply(prevent, event, []);
        };
        const counter = (event: Event) => {
            if (event.target === window && event instanceof ErrorType)
                errors++;
        };
        try {
            Reflect.apply(add, window, ['submit', guard, true]);
            Reflect.apply(add, window, ['error', counter, true]);
            if (!trusted()) return 'unknown-page';
            Reflect.apply(click, button, []);
        }
        finally {
            Reflect.apply(remove, window, ['submit', guard, true]);
            Reflect.apply(remove, window, ['error', counter, true]);
        }
        return !seen ? 'submit-not-reached' : errors ? 'submit-dispatched-error' : 'submit-dispatched';
    }
    catch {
        return fail('exception');
    }
}
