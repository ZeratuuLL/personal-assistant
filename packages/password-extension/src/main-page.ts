/** The fill in the page's own world, for a page whose fields take a value only from there. Copied from
 * the browser extension's `primitives/main-page.ts`. It finds the fields the ISOLATED world tagged a
 * moment before and holds them to the prepared facts before the first write. The page can see and
 * change this world, so the ISOLATED world checks the result, before any click. Self-contained like
 * `page.ts`. */
import type {CredentialFacts, PrepareRequest} from './protocol.js';
import type {Secret} from './sealed.js';

export interface MainRequest {mark: string; tag: string; mode: PrepareRequest['mode']; facts: string; secret: Secret}
export function passwordMain(request: MainRequest): 'filled' | 'changed' {
    const found = (role: string) => { const all = Array.from(document.querySelectorAll(`[${request.mark}="${request.tag}-${role}"]`)); for (const el of all) el.removeAttribute(request.mark); return all; };
    const passwords = found('p'), usernames = found('u');
    if (passwords.length > 1 || usernames.length > 1) return 'changed';
    const password = passwords[0], username = usernames[0], {secret} = request;
    const wantsPassword = secret.password !== undefined, wantsUsername = secret.username !== undefined;
    if (wantsPassword !== (password instanceof HTMLInputElement) || wantsUsername !== (username instanceof HTMLInputElement) || (!wantsPassword && !wantsUsername)) return 'changed';
    const facts = JSON.parse(request.facts) as CredentialFacts;
    const originOf = (raw: string | null) => { try { return new URL(raw || document.baseURI, document.baseURI).origin; } catch { return null; } };
    const fits = (el: HTMLInputElement | undefined, want: CredentialFacts['password']) => {
        if (!el || !want) return !el && !want;
        const form = el.form;
        return el.isConnected && !el.disabled && !el.readOnly && el.localName === want.tag && (el.getAttribute('type') ?? '').toLowerCase() === want.type &&
            (el.getAttribute('autocomplete') ?? '').toLowerCase() === want.autocomplete && !!form === want.inForm && !!form === facts.form.present &&
            (!form || (originOf(form.getAttribute('action')) === facts.form.actionOrigin && (form.getAttribute('method') ?? 'get').toLowerCase() === facts.form.method && (form.getAttribute('target') ?? '') === facts.form.target));
    };
    if (!fits(password as HTMLInputElement | undefined, facts.password) || !fits(username as HTMLInputElement | undefined, facts.username)) return 'changed';
    if (password && username && (password as HTMLInputElement).form !== (username as HTMLInputElement).form) return 'changed';
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    const typeInto = (el: HTMLInputElement, value: string) => {
        const fire = (name: string) => el.dispatchEvent(new Event(name, {bubbles: true, composed: true}));
        el.focus();
        if (request.mode === 'native-set') { set.call(el, value); fire('input'); }
        else {
            let typed = ''; set.call(el, '');
            for (const char of value) {
                el.dispatchEvent(new KeyboardEvent('keydown', {key: char, bubbles: true, composed: true}));
                typed += char; set.call(el, typed); fire('input');
                el.dispatchEvent(new KeyboardEvent('keyup', {key: char, bubbles: true, composed: true}));
            }
        }
        fire('change');
    };
    if (username instanceof HTMLInputElement) typeInto(username, secret.username!);
    if (password instanceof HTMLInputElement) typeInto(password, secret.password!);
    return 'filled';
}
