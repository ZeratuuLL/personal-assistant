/** Alaska's account adapter on browser-primitives (requirement 0): local recognition
 * of its sign-in and signed-in pages, the one sign-out control, and the account
 * identity proof. It is the local successor of browser-extension/src/alaska-account-page.ts.
 *
 * Credentials are never handled here: filling and submitting belong to the credential
 * lane (`credential.prepare`), which takes the targets this adapter recognises.
 *
 * The identity is personId from GET /search/__data.json, as before. Its raw value never
 * reaches local code: the request rule exports the body sealed, and only a salted digest
 * per stored proof comes back, compared here with that proof. */
import type {AccountProof, FormShape, PageState} from '../../../../flight-transport/src/account-protocol.js';
import type {IdentityRequirement, NetworkRecord} from '../../../../browser-extension/src/primitives/wire.js';
import {confirmAlaskaIdentity} from '../../account/flow.js';
import type {SignInPage} from '../../account/sign-in.js';
import {flightTrace} from '../../flight-trace.js';
import {accessDeniedHeading} from '../../account/site-block.js';
import {AlaskaTab, clean, css, primitiveFailure, routeClass} from './page.js';
import {visitorControl, visitorPage, type VisitorSample} from '../visitor-sample.js';

const origins = ['https://www.alaskaair.com', 'https://auth0.alaskaair.com'];
const usernameSelector = 'input[autocomplete="username"]';
const passwordSelector = 'input[type="password"][autocomplete="current-password"]';
const submitName = /^(?:sign in|log in|continue)$/i;

/** Rows of `selector` that are visible, with the facts recognition needs. */
async function visible(tab: AlaskaTab, selector: string, extra: string[] = []) {
    const rows = await tab.read([css(selector)], ['node', 'tag', 'text', 'visible', 'attributes', 'props'],
        {attributes: ['type', 'autocomplete', 'aria-hidden', 'value', 'href', 'form', ...extra], props: ['disabled', 'readOnly', 'value', 'type'], limit: 200});
    return rows.filter(r => r.visible === true);
}
const attr = (row: {attributes?: {name: string; value: string | null}[]}, name: string) => row.attributes?.find(a => a.name === name)?.value ?? null;

/** `shown`: the visible texts recognition read, for the sign-in evidence (account/evidence.ts). */
export type AlaskaPageReading = {shown?: {alerts: string[]; headings: string[]; buttons: string[]}; state: PageState; formShape: FormShape | null; blocked?: true; submit?: string; username?: string; password?: string; counts?: Record<string, number>};

export const alaskaHeadings = async (tab: AlaskaTab): Promise<string[]> => (await visible(tab, 'h1')).map(r => clean(r.text));

/** The page state, as the extension's recogniser reported it for `inspect`. Off the
 * two Alaska origins nothing is read. */
export async function alaskaAccountState(tab: AlaskaTab): Promise<AlaskaPageReading> {
    if (!tab.origin || !origins.includes(tab.origin)) return {state: 'unknown', formShape: null};
    const alertTexts = (await visible(tab, '[role="alert"],[aria-live="assertive"],[aria-live="polite"],.error,.ulp-input-error-message')).map(r => clean(r.text)), alerts = alertTexts.join(' ').slice(0, 8000);
    const page = clean((await tab.read([css('body')], ['text'], {limit: 1, maxText: 8192}))[0]?.text);
    const challenge = await visible(tab, 'input[autocomplete="one-time-code"],input[name="otp"],input[name="code"],#capInput,iframe[title*="captcha" i],iframe[title*="challenge" i]');
    const verification = challenge.length > 0 || /verify (?:your identity|you(?:'|’)re human)|confirm you(?:'|’)re human|enter (?:the )?(?:verification|security) code/i.test(alerts + ' ' + page);
    // The standard site block page (account/site-block.ts): its own failure, never the person's.
    // Positive verification evidence wins over the heading: that page stays with the person (r35 review).
    // There the heading is evidence only: read when a record is written (account.ts `signInTexts`).
    const headings = verification ? [] : await visible(tab, 'h1');
    const shown = {alerts: alertTexts, headings: headings.map(r => clean(r.text)), buttons: [] as string[]};
    if (!verification && accessDeniedHeading(headings)) return {state: 'unknown', formShape: null, blocked: true, shown};
    const users = await visible(tab, usernameSelector), passwords = await visible(tab, passwordSelector), anyPasswords = await visible(tab, 'input[type="password"]');
    // Submit controls inside an accessibility-hidden container never count.
    const hidden = new Set((await tab.read([css('[aria-hidden="true"] button,[aria-hidden="true"] input[type="submit"]')], ['node'], {limit: 200})).map(r => r.node));
    const submits = (await visible(tab, 'form button,form input[type="submit"],button[form],input[type="submit"][form]'))
        .filter(r => (attr(r, 'type') ?? 'submit') === 'submit' && !hidden.has(r.node) && submitName.test(clean((r.tag ?? '').toLowerCase() === 'input' ? attr(r, 'value') : r.text)));
    const invalid = (await visible(tab, 'input[aria-invalid="true"]')).length;
    const controls = await visible(tab, 'button,a,[role="button"]');
    shown.buttons = submits.length ? submits.map(r => clean((r.tag ?? '').toLowerCase() === 'input' ? attr(r, 'value') : r.text) + (r.props?.disabled === true ? ' (disabled)' : ''))
        : controls.filter(r => (r.tag ?? '').toLowerCase() === 'button').map(r => clean(r.text));
    const logout = controls.filter(r => /^(?:sign out|log out)$/i.test(clean(r.text))), signIn = controls.filter(r => /^sign in$/i.test(clean(r.text)));
    // Value-free recogniser counts, for the trace of a page left unrecognized.
    const counts = {users: users.length, passwords: passwords.length, 'any-passwords': anyPasswords.length, submits: submits.length, invalid,
        challenges: challenge.length, alerts: alerts ? 1 : 0, 'sign-in': signIn.length, 'sign-out': logout.length};
    const shape = (providerError: FormShape['providerError']): FormShape => ({
        usernameSelector: users.length > 1 ? 'multiple' : users.length === 1 ? 'matched' : 'absent',
        passwordSelector: passwords.length > 1 ? 'multiple' : passwords.length === 1 ? 'matched' : anyPasswords.length ? 'type-only' : 'absent',
        submit: submits.length > 1 ? 'multiple' : submits.length === 0 ? 'missing' : submits[0]!.props?.disabled === true ? 'disabled' : 'ready',
        requiredInvalid: Math.min(8, invalid), providerError,
    });
    const state = await (async (): Promise<Omit<AlaskaPageReading, 'formShape'>> => {
        if (verification) return {state: 'verification-required'};
        if (/(?:wrong|incorrect|invalid) (?:email|username) or password|your password is incorrect/i.test(alerts)) return {state: 'credential-rejected'};
        if (/something went wrong|we(?:'|’)re unable to log you in/i.test(alerts)) return {state: 'site-error'};
        if (users.length > 1 || passwords.length > 1 || anyPasswords.length !== passwords.length) return {state: 'unknown'};
        const user = users[0], password = passwords[0];
        // A sign-in control or form beside a visible "Sign out" is conflicting evidence, never
        // a signed-out page.
        if (!user && !password) {
            if (logout.length === 1 && signIn.length === 0) return {state: 'signed-in'};
            return {state: signIn.length && !logout.length ? 'login-entry' : 'unknown'};
        }
        if (logout.length) return {state: 'unknown'};
        if ([user, password].some(r => r && (r.props?.disabled === true || r.props?.readOnly === true))) return {state: 'unknown'};
        if (submits.length !== 1) return {state: 'unknown'};
        // Both fields in one form is 'credentials': the identifier is typed with the password.
        return {state: password ? (user ? 'credentials' : 'password') : 'identifier', submit: submits[0]!.node!,
            ...user ? {username: user.node!} : {}, ...password ? {password: password.node!} : {}};
    })();
    const providerError = state.state === 'credential-rejected' ? 'credential-rejected' : state.state === 'site-error' ? 'site-error' : state.state === 'verification-required' ? 'verification' : 'none';
    return {...state, formShape: shape(providerError), counts, shown};
}

/** The one account-state sample of a signed-out search (visitor-sample.ts): the recogniser's
 * state once, and every control's label class, shown or hidden. */
export async function alaskaVisitorSample(tab: AlaskaTab): Promise<VisitorSample> {
    const reading = await alaskaAccountState(tab);
    const {status, pending} = await tab.grant.call('tab.state', {tab: tab.tab});
    const controls = await tab.read([css('button,a,[role="button"]')], ['text', 'visible'], {limit: 200});
    return {page: visitorPage(reading.state, reading.blocked === true), complete: status === 'complete' && !pending,
        controls: controls.map(r => visitorControl(clean(r.text), r.visible === true))};
}

/** Clicks the one same-origin sign-out control; 'unknown' when there is not exactly one. */
export async function alaskaSignOut(tab: AlaskaTab): Promise<'submitted' | 'unknown'> {
    if (!tab.origin || !origins.includes(tab.origin)) return 'unknown';
    const logout = (await visible(tab, 'button,a,[role="button"]')).filter(r => /^(?:sign out|log out)$/i.test(clean(r.text)));
    if (logout.length !== 1) return 'unknown';
    const href = attr(logout[0]!, 'href');
    if (href !== null && new URL(href, tab.origin).origin !== tab.origin) return 'unknown';
    return (await tab.act(logout[0]!.node!, {kind: 'click'}, [{label: 'visible', visible: true}])).performed ? 'submitted' : 'unknown';
}

/** One value-free point for a page left unrecognized: its route class and the recognizer counts. */
export async function alaskaTraceUnrecognized(tab: AlaskaTab, reading?: AlaskaPageReading): Promise<void> {
    const counts = (reading ?? await alaskaAccountState(tab)).counts ?? {};
    const {href} = await tab.grant.call('tab.state', {tab: tab.tab});
    flightTrace('sign-in', 'alaska-page-unrecognized', 'point', {source: 'alaska', cause: routeClass(href), counts});
}

/** personId in the sealed /search/__data.json body is the policy's `person` digest field on
 * the `account-data` rule (browser-policy/sources/alaska.json): every node's data table,
 * from entry 0, through its references to `user.personId`. The `user` classify field on the
 * same rule says first whether that reference is there at all. */
const identityField = 'person', userField = 'user';
const identityRequirement: IdentityRequirement = {minLength: 1, maxLength: 256, charset: 'printable'};
const readRefusals = ['invalid-input', 'unauthorized-action', 'limit'];

/** `signed-out` here is only "the data names no user" (an explicit null): a candidate for
 * `confirmAlaskaIdentity`, never signed out on its own. */
export type AlaskaIdentity = {state: 'authenticated'; digests: string[]} | {state: 'signed-out' | 'unavailable'};
/** One sealed read of the identity data: the `user` field classified first, then one salted
 * digest per salt when it is an object. Missing, mixed or changed data is unavailable. */
export async function alaskaIdentityDigests(tab: AlaskaTab, salts: string[]): Promise<AlaskaIdentity> {
    if (tab.origin !== 'https://www.alaskaair.com' || !tab.document) return {state: 'unavailable'};
    let record: NetworkRecord & {observer?: string};
    try {
        record = await tab.grant.call('request.send', {document: tab.document, rule: 'account-data', url: 'https://www.alaskaair.com/search/__data.json', method: 'GET'},
            {stage: 'sign-in', step: 'account-data'});
    } catch { return {state: 'unavailable'}; }
    if (record.status !== 200 || !record.observer) return {state: 'unavailable'};
    const digests: string[] = [];
    try {
        const {fields} = await tab.grant.call('network.classify', {observer: record.observer, record: record.record, fields: [userField]}, {stage: 'sign-in', step: 'account-user'});
        const kinds = fields[userField] ?? [];
        if (kinds.length === 1 && kinds[0] === 'null') return {state: 'signed-out'};
        if (kinds.length !== 1 || kinds[0] !== 'object') return {state: 'unavailable'};
        for (const salt of salts) {
            const found = await tab.grant.call('network.digest', {observer: record.observer, record: record.record, field: identityField, salt, require: identityRequirement},
                {stage: 'sign-in', step: 'account-digest'});
            if (found.shape !== 'valid' || !found.digest) return {state: 'unavailable'};
            digests.push(found.digest);
        }
    } catch (error) {
        // The executor refusing the declared read (the body does not parse as the rule's format,
        // a path it cannot walk, the rule's field, the size limit) is data this check cannot
        // read, never a transport failure. Live r1: an undeclared NDJSON format refused here.
        if (readRefusals.includes(primitiveFailure(error)?.code as string)) return {state: 'unavailable'};
        throw error;
    } finally { try { await tab.grant.call('network.stop', {observer: record.observer}); } catch { /* the sink is evicted with the document */ } }
    return {state: 'authenticated', digests};
}

/** The stored proofs against the identity confirmed over Alaska's check window
 * (`confirmAlaskaIdentity`), with the same outcomes as classifyAccountProofs: both proofs
 * must match when a second one is kept. `wait` is the caller's cancellable pause. */
export async function alaskaAccountCheck(tab: AlaskaTab, expected: AccountProof, secondary: AccountProof | undefined,
    wait: (ms: number) => Promise<void>): Promise<'match' | 'identity-mismatch' | 'binding-conflict' | 'signed-out' | 'unavailable'> {
    const proofs = secondary ? [expected, secondary] : [expected];
    const identity = await confirmAlaskaIdentity(() => alaskaIdentityDigests(tab, proofs.map(p => p.salt)), async () => (await alaskaAccountState(tab)).state as SignInPage, wait);
    if (identity.state !== 'authenticated') return identity.state;
    const matches = proofs.map((p, i) => identity.digests[i] === p.identityDigest);
    if (!secondary) return matches[0] ? 'match' : 'identity-mismatch';
    return matches.every(Boolean) ? 'match' : matches.some(Boolean) ? 'binding-conflict' : 'identity-mismatch';
}
