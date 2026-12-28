/** The part of a fill that runs in the page's ISOLATED world, copied from the browser extension's
 * `primitives/page.ts` and reduced to what a password needs. Its facts must stay exactly as there,
 * because the signed worker decides on them; `test/page.test.ts` holds both together.
 *
 * Chrome sends the text of these functions into the page, so they use nothing outside themselves.
 * Prepared elements stay in this world under their handle; a page without that handle answers before
 * it looks at the secret. */
import type {CredentialFacts, Fields, FormMethod, PrepareRequest, PrepareRefusal} from './protocol.js';
import type {Secret} from './sealed.js';

export type PageRequest = {origin: string; handle: string} & (
    /** `confirm` is written on the elements found, under the attribute `mark`. */
    | {op: 'prepare'; fields: Fields; mode: PrepareRequest['mode']; submit: PrepareRequest['submit']; world: PrepareRequest['world']; mark: string; confirm: Fields}
    | ({facts: string; submitMethod: FormMethod | null} & (
        /** Sets the values and submits, as the facts say. */
        | {op: 'fill'; secret: Secret}
        /** Around a fill in the MAIN world: `tag` marks the fields for it, under the attribute `mark`;
         * `verify` checks what it did; `submit` submits. */
        | {op: 'tag'; mark: string; tag: string}
        | {op: 'verify'; mark: string; tag: string; secret: Secret}
        | {op: 'submit'}
        /** Empties the fields this fill wrote. `wrote`: the MAIN world wrote them, or may have. `unsent`:
         * nothing was submitted, so a replaced button or a detached field keeps no value either. */
        | {op: 'clear'; wrote: boolean; unsent: boolean})));
export type PageReply = {ok: true; result: unknown} | {ok: false; code: PrepareRefusal};

/** Read in the marked tab's top page before anything else, and again before a fill. */
export const look = (attribute: string, mark: string) => ({marked: document.documentElement.getAttribute(attribute) === mark, origin: location.origin,
    visible: document.visibilityState === 'visible', focused: document.hasFocus()});

export function passwordPage(request: PageRequest): PageReply {
    type Record = {username?: HTMLInputElement; password?: HTMLInputElement; submit?: Element; address: string; written: Set<Element>};
    const g = globalThis as typeof globalThis & {__paPasswordV1?: Map<string, Record>};
    const records = g.__paPasswordV1 ??= new Map();
    const fail = (code: PrepareRefusal): PageReply => ({ok: false, code}), done = (result: unknown): PageReply => ({ok: true, result});
    if (window !== window.top || location.origin !== request.origin) return fail('document-changed');

    const isInput = (el: Element): el is HTMLInputElement => el instanceof HTMLInputElement;
    const native = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!;
    const setValue = (el: Element, value: string) => { native.set!.call(el, value); };
    const originOf = (raw: string | null, base: string): string | null => { try { return new URL(raw || base, base).origin; } catch { return null; } };
    const targetFacts = (el: Element) => ({tag: el.localName, type: (el.getAttribute('type') ?? '').toLowerCase(), autocomplete: (el.getAttribute('autocomplete') ?? '').toLowerCase(),
        inForm: !!(el as HTMLInputElement).form});
    const factsOf = (t: Record, mode: CredentialFacts['mode'], submit: CredentialFacts['submit'], world: CredentialFacts['world']): CredentialFacts => {
        const form = (t.password ?? t.username)!.form;
        const base = document.baseURI;
        const submitter = t.submit ?? null;
        const formAction = form ? form.getAttribute('action') : null;
        const formaction = submitter ? submitter.getAttribute('formaction') : null;
        return {
            origin: location.origin, top: window === window.top, world, mode, submit,
            username: t.username ? targetFacts(t.username) : null, password: t.password ? targetFacts(t.password) : null,
            submitTarget: submitter ? {...targetFacts(submitter), sameForm: !!form && (submitter as HTMLInputElement).form === form} : null,
            form: {present: !!form, actionOrigin: form ? originOf(formAction, base) : null, method: form ? (form.getAttribute('method') ?? 'get').toLowerCase() : '',
                target: form ? (form.getAttribute('target') ?? '') : '', baseOrigin: originOf(null, base) ?? ''},
            destination: originOf(formaction || formAction, base) ?? '',
            check: null,
        };
    };
    /** The browser's own rule for a click on the submit target; an unknown value is GET. */
    const submitMethodOf = (submitter: Element | undefined): FormMethod | null => {
        const form = (submitter as HTMLInputElement | undefined)?.form;
        if (!form) return null;
        const method = (submitter!.getAttribute('formmethod') ?? form.getAttribute('method') ?? '').toLowerCase();
        return method === 'post' || method === 'dialog' ? method : 'get';
    };
    /** Whether everything named belongs to the form the submit target sends. The facts describe one field's
     * form, so another field could still be in the form that a click sends. */
    const oneForm = (t: Record) => { const form = (t.submit as HTMLInputElement | undefined)?.form; return !form || [t.username, t.password].every(el => !el || el.form === form); };
    const canonical = (value: unknown): string => value && typeof value === 'object' ? '{' + Object.keys(value).sort().map(k => JSON.stringify(k) + ':' + canonical((value as {[key: string]: unknown})[k])).join(',') + '}' : JSON.stringify(value);

    if (request.op === 'prepare') {
        const found: {[role: string]: Element} = {};
        for (const [role, selector] of Object.entries(request.fields)) {
            let all: ArrayLike<Element>;
            try { all = document.querySelectorAll(selector); } catch { return fail('field-not-found'); }
            if (all.length !== 1) return fail('field-not-found');
            found[role] = all[0]!;
        }
        const {username, password, submit} = found;
        if (password && (!isInput(password) || password.type !== 'password') || username && (!isInput(username) || username.type === 'password')) return fail('wrong-field-type');
        const record = {username, password, submit, address: location.href, written: new Set()} as Record;
        const facts = factsOf(record, request.mode, request.submit, request.world), submitMethod = submitMethodOf(submit);
        // Without a form the browser sends nothing itself. With one, a GET would put the password into the address.
        if (!oneForm(record) || facts.form.present && !(facts.submitTarget?.sameForm && submitMethod === 'post')) return fail('not-post');
        for (const [role, value] of Object.entries(request.confirm)) found[role]!.setAttribute(request.mark, value);
        records.set(request.handle, record);
        return done({facts: canonical(facts), submitMethod});
    }

    const t = records.get(request.handle);
    if (!t) return done('changed');
    const fields = [t.password, t.username].filter(el => el !== undefined);
    const attached = [...fields, ...t.submit ? [t.submit] : []].every(el => el.isConnected && el.ownerDocument === document);
    const parsed = JSON.parse(request.facts) as CredentialFacts;
    // A page that changes its address without loading is another page, as it is to the browser extension.
    const same = () => attached && location.href === t.address && oneForm(t) && fields.every(el => el.isConnected && !el.disabled && !el.readOnly) && (!t.submit || t.submit.isConnected) && submitMethodOf(t.submit) === request.submitMethod &&
        canonical(factsOf(t, parsed.mode, parsed.submit, parsed.world)) === request.facts;
    const clear = () => { for (const el of fields) setValue(el, ''); };
    if (request.op === 'clear') {
        if (request.unsent || attached) for (const el of fields) if (request.wrote || t.written.has(el)) setValue(el, '');
        return done('cleared');
    }
    if (!same()) return done('changed');
    if (request.op === 'tag') {
        t.password?.setAttribute(request.mark, request.tag + '-p');
        t.username?.setAttribute(request.mark, request.tag + '-u');
        return done('tagged');
    }
    const holds = (secret: Secret) => (!t.password || native.get!.call(t.password) === secret.password) && (!t.username || native.get!.call(t.username) === secret.username);
    if (request.op === 'verify') {
        // The prepared elements, and only they, took the tag and the value, and their facts still match.
        const leftover = document.querySelectorAll(`[${request.mark}^="${request.tag}-"]`);
        if (leftover.length || !holds(request.secret) || !same()) { for (const el of leftover) el.removeAttribute(request.mark); clear(); return done('changed'); }
        return done('verified');
    }
    if (request.op === 'fill') {
        const {secret} = request;
        // One value for each prepared field, none extra.
        if (!!t.password !== !!secret.password || !!t.username !== (secret.username !== undefined)) return done('changed');
        const typeInto = (el: HTMLInputElement, value: string) => {
            el.focus();
            t.written.add(el);
            const fire = (name: string) => el.dispatchEvent(new Event(name, {bubbles: true, composed: true}));
            if (parsed.mode === 'native-set') { setValue(el, value); fire('input'); }
            else {
                let typed = ''; setValue(el, '');
                for (const char of value) {
                    el.dispatchEvent(new KeyboardEvent('keydown', {key: char, bubbles: true, composed: true}));
                    typed += char; setValue(el, typed); fire('input');
                    el.dispatchEvent(new KeyboardEvent('keyup', {key: char, bubbles: true, composed: true}));
                }
            }
            fire('change');
        };
        if (t.username) typeInto(t.username, secret.username!);
        if (t.password) typeInto(t.password, secret.password!);
        if (!holds(secret) || !same()) { clear(); return done('not-filled'); }
    }
    if (parsed.submit === 'none' || !t.submit) return done('filled');
    if (!(t.submit instanceof HTMLElement)) { clear(); return done('changed'); }
    t.submit.click();
    return done('dispatched');
}
