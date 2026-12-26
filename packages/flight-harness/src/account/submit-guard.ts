/** Whether pressing a sign-in button can make the browser itself send the password in an address.
 *
 * A form without `method="post"` relies on the page's own script to take the submission over. Pressed
 * before that script is attached, the browser sends the form as a GET, with every named field in the
 * URL. So such a form is submitted only when the script is seen attached to that very form; a delay is
 * no proof. Airlines and hotels share this check. It runs before `credential.prepare`, so a refusal
 * leaves nothing filled and nothing sent.
 *
 * What it proves: a submit handler is attached to the form whose password field was named. Not that the
 * handler stops the browser's own submission: only the extension could see that, at the click. */
import {pause} from '../extension-runtime/account-tabs.js';
import type {BoundPage} from './sign-in.js';

/** The framework's own mark of a submit handler on a form element, by type only (`props.probe`):
 * React's current props (seen live on United), and the listener list of zone.js, which Angular uses (Delta). */
const handlers = [
    {proof: 'react', ownKeyPrefix: '__reactProps$', path: ['onSubmit'], type: 'function'},
    {proof: 'angular', ownKeyPrefix: '__zone_symbol__submitfalse', path: [], type: 'object'},
] as const;
/** `post`: the browser would send the form's body, never an address. `no-form`: nothing to send. `none`: not safe. */
export interface SubmitGuard {proof: 'post' | 'no-form' | typeof handlers[number]['proof'] | 'none'; waitedMs: number}

/** Looks again and again until `until` (Date.now() time), which the caller sets well inside its own page
 * limit. A handler found after it does not count. */
export async function submitGuard(page: Pick<BoundPage, 'document'> & {grant: Pick<BoundPage['grant'], 'call'>}, fields: {password: string; submit: string}, until: number, signal: AbortSignal): Promise<SubmitGuard> {
    const {document, grant} = page, started = Date.now(), done = (proof: SubmitGuard['proof']): SubmitGuard => ({proof, waitedMs: Date.now() - started});
    const read = async (root: string, closest: string, name: string) => {
        const row = (await grant.call('dom.read', {document, root, path: [{closest}], fields: ['node', 'attributes'], attributes: [name]})).rows[0];
        return row && {node: row.node!, value: row.attributes?.find(a => a.name === name)?.value ?? null};
    };
    const form = await read(fields.password, 'form', 'method');
    // A `form` attribute ties the field to a form elsewhere, which is not looked at: not safe.
    if (!form) return done((await read(fields.password, 'input', 'form'))?.value == null ? 'no-form' : 'none');
    const method = (await read(fields.submit, 'button,input', 'formmethod'))?.value ?? form.value;
    if (method?.toLowerCase() === 'post') return done('post');
    for (;;) {
        for (const {proof, ownKeyPrefix, path, type} of handlers)
            if ((await grant.call('props.probe', {document, node: form.node, ownKeyPrefix, path: [...path], report: 'type'})).result === type && Date.now() <= until) return done(proof);
        if (Date.now() >= until) return done('none');
        await pause(250, signal);
    }
}
