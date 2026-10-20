// Fixed N5 native-form / no-visible-form Gigya alternatives.
export type IhgRecoveryPageState = 'ready' | 'submitted' | 'submission-unknown' | 'challenge' | 'credential-rejected' | 'access-denied' | 'unknown-page';
// Serialized into one pinned, owned IHG top-level document. This adapter is
// deliberately not dispatched by the production worker until its exact form
// shape is confirmed against the current ordinary-Chrome login page.
// `fill-submit` dispatches at most once: Gigya `accounts.login` or one native
// submit click. `submitted` is the site's acknowledgment (callback `errorCode` 0,
// or the click returning). Every other outcome after dispatch started is
// `submission-unknown`; every other state proves no dispatch started.
export async function ihgCredentialPage(href: string, action: 'inspect' | 'fill-submit' | 'clear', credential?: {
    username: string;
    password: string;
}, expiry = 0): Promise<IhgRecoveryPageState> {
    let username: HTMLInputElement | undefined, password: HTMLInputElement | undefined, submitted = false, dispatched = false;
    const visible = (element: Element) => element.isConnected && element.getClientRects().length > 0 && getComputedStyle(element).visibility !== 'hidden';
    const pinned = () => Number.isSafeInteger(expiry) && Date.now() < expiry && window === window.top && location.origin === 'https://www.ihg.com' && location.href === href;
    const set = (input: HTMLInputElement, value: string) => {
        if (value && !pinned()) throw Error();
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
                if (!pinned()) { finish('unknown-page'); return; }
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
            !user.disabled && !user.readOnly && !pass.disabled && !pass.readOnly && !submit.disabled && ![user, pass, submit].some(element => element.matches(':disabled')) && sameOrigin(form.getAttribute('action')) && ownTarget(form.getAttribute('target')) && ownTarget(document.querySelector('base[target]')?.getAttribute('target') ?? null) && sameOrigin(submit.getAttribute('formaction') || form.getAttribute('action')) && ownTarget(submit.getAttribute('formtarget'));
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
        if (!stable()) return 'unknown-page';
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
