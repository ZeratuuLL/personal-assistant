/** Whether pressing a sign-in button can make the browser itself send the password in an address.
 *
 * A form without `method="post"` relies on the page's own script to take the submission over. Pressed
 * before that script is attached, the browser sends the form as a GET, with every named field in the
 * URL. So such a form is submitted only when the script is seen attached to that very form; a delay is
 * no proof. Airlines and hotels share this check. It runs before `credential.prepare`, so a refusal
 * leaves nothing filled and nothing sent.
 *
 * What `submitGuard` proves: a submit handler is attached to the form whose password field was named. Not
 * that the handler stops the browser's own submission. So `submitByPost` then makes that form a POST form:
 * whatever the handler does, the browser has no way left to put a field in an address. */
import {pause} from '../extension-runtime/account-tabs.js';
import type {CommandResults} from '../../../browser-extension/src/primitives/wire.js';
import type {BoundPage} from './sign-in.js';

/** The framework's own mark of a submit handler on a form element, by type only (`props.probe`):
 * React's current props (seen live on United), and the listener list of zone.js, which Angular uses (Delta). */
const handlers = [
    {proof: 'react', ownKeyPrefix: '__reactProps$', path: ['onSubmit'], type: 'function'},
    {proof: 'angular', ownKeyPrefix: '__zone_symbol__submitfalse', path: [], type: 'object'},
] as const;
/** `post`: the browser would send the form's body, never an address. `no-form`: nothing to send. `none`: not safe. */
export interface SubmitGuard {proof: 'post' | 'no-form' | typeof handlers[number]['proof'] | 'none'; waitedMs: number}

type Page = Pick<BoundPage, 'document'> & {grant: Pick<BoundPage['grant'], 'call'>};
/** One attribute of a node's nearest element of a kind (the node itself included). */
const reader = ({document, grant}: Page) => async (root: string, closest: string, name: string) => {
    const row = (await grant.call('dom.read', {document, root, path: [{closest}], fields: ['node', 'attributes'], attributes: [name]})).rows[0];
    return row && {node: row.node!, value: row.attributes?.find(a => a.name === name)?.value ?? null};
};
const formKey = (document: string, form: string): string => `${document}:${form}`;

/** Looks again and again until `until` (Date.now() time), which the caller sets well inside its own page
 * limit. A handler found after it does not count. `made`: the forms `submitByPost` changed, which are judged
 * as the page made them. */
export async function submitGuard(page: Page, fields: {password: string; submit: string}, until: number, signal: AbortSignal, made?: ReadonlySet<string>): Promise<SubmitGuard> {
    const {document, grant} = page, started = Date.now(), done = (proof: SubmitGuard['proof']): SubmitGuard => ({proof, waitedMs: Date.now() - started});
    const read = reader(page);
    const form = await read(fields.password, 'form', 'method');
    // A `form` attribute ties the field to a form elsewhere, which is not looked at: not safe.
    if (!form) return done((await read(fields.password, 'input', 'form'))?.value == null ? 'no-form' : 'none');
    const method = (await read(fields.submit, 'button,input', 'formmethod'))?.value ?? (made?.has(formKey(document, form.node)) ? null : form.value);
    if (method?.toLowerCase() === 'post') return done('post');
    for (;;) {
        for (const {proof, ownKeyPrefix, path, type} of handlers)
            if ((await grant.call('props.probe', {document, node: form.node, ownKeyPrefix, path: [...path], report: 'type'})).result === type && Date.now() <= until) return done(proof);
        if (Date.now() >= until) return done('none');
        await pause(250, signal);
    }
}

/** `post`: the page's own form is one, left untouched. `no-form`: nothing to send. `set`: the extension was
 * asked to make it one. `unsupported`: this extension cannot, so the check above is all there is, as before. */
export type SubmitMethod = 'post' | 'no-form' | 'set' | 'unsupported';

/** Makes the form of `field` a POST form, after `submitGuard` judged it as the page made it and before
 * `credential.prepare`, whose answer shows whether it holds (`preparedByPost`).
 *
 * `known`: whether the extension has the action. Undefined on a flight lane, which does not say: there an
 * older build answers `invalid-input`, and only that answer falls back. */
export async function submitByPost(page: Page, {field, submit}: {field: string; submit: string}, made: Set<string>, known?: boolean): Promise<SubmitMethod> {
    const read = reader(page), form = await read(field, 'form', 'method');
    if (!form) return 'no-form';
    // The browser's own rule: the button's formmethod, else the form's; anything but `post` and `dialog` is GET.
    if (((await read(submit, 'button,input', 'formmethod'))?.value ?? form.value)?.toLowerCase() === 'post') return 'post';
    if (known === false) return 'unsupported';
    try { await page.grant.call('dom.act', {document: page.document, node: form.node, action: {kind: 'attribute', name: 'method', value: 'post'}}); }
    catch (error) {
        const code = (error as {code?: unknown} | null)?.code;
        if (code === 'invalid-input' && known === undefined) return 'unsupported';
        // Any other failure ends the entry as itself. A refusal leaves the form as it was, which `preparedByPost` sees.
        if (code !== 'unauthorized-action') throw error;
    }
    made.add(formKey(page.document, form.node));
    return 'set';
}

/** The last word before a secret is released: what `credential.prepare` registered, whatever the reads before
 * it said. The button belongs to the field's own form (`form` attributes included), and the browser would send
 * that form by POST. The extension then holds the page to both, after the fill and right before the click.
 * An older extension reports the form's method only, and holds the page to that; where it could not make the
 * form POST, the page's own handler is all there is. */
export function preparedByPost(method: SubmitMethod, {facts, submitMethod}: Pick<CommandResults['credential.prepare'], 'facts' | 'submitMethod'>): boolean {
    if (!facts.form.present) return true;
    return !!facts.submitTarget?.sameForm && (submitMethod === undefined ? method === 'unsupported' || facts.form.method === 'post' : submitMethod === 'post');
}
