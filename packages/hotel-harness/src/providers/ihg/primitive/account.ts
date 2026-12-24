import type {CredentialFacts} from '../../../../../browser-extension/src/primitives/wire.js';
import type {HotelAccountStage} from '../../../connector/compat/account-stages.js';
import {attribute, clean, type IhgRow} from '../parse.js';
import type {IhgPage} from './session.js';

/** IHG's account page over primitives: the facts the extension used to compute in the page
 * (document/ihg.ts ihgHeader and ihgSigninKind, capture-core pageFacts, credentials/ihg-page.ts form
 * and notice checks), read as plain rows and decided here. The account check itself (paired reads,
 * the page budget, sign-in orchestration) belongs to the shared sign-in interfaces; this module answers
 * what one look at the page shows.
 *
 * Proof on this path: the gigya `accounts.getAccountInfo` call (a page-method call with a callback) has
 * no browser-primitives v1 equivalent. Its UID was only checked for shape, never compared; the session
 * is shown by the native header's sign-out control, with no sign-in control, password field,
 * refusal or challenge beside it. */
export const ihgHomeURL = 'https://www.ihg.com/hotels/us/en/reservation';
export type IhgHeader = 'conflict' | 'sign-out' | 'sign-in' | 'fallback' | 'none';
const norm = (text: string) => text.normalize('NFKC').replace(/\s+/g, ' ').trim();
const signInWords = /^sign in(?: \/ join for free)?$/i;
/** A header Sign In control's kind: its accessible name is Sign In; or it is the "Account Home" anchor
 * whose rendered wording is exactly Sign In. */
export function ihgSigninKind(row: IhgRow): 'sign-in' | 'fallback' | 'none' {
    const label = attribute(row, 'aria-label');
    if (label !== undefined && label !== null && label.length > 256) return 'none';
    if (signInWords.test(label === undefined || label === null ? clean(row) : norm(label))) return 'sign-in';
    if (label === undefined || label === null || norm(label) !== 'Account Home') return 'none';
    return signInWords.test(clean(row)) ? 'fallback' : 'none';
}
const classes = (row: IhgRow) => (attribute(row, 'class') ?? '').split(/\s+/);
/** The native header's controls (visible header anchors with the site's sign-in/sign-out hooks). */
export function ihgHeader(rows: IhgRow[]): IhgHeader {
    let signin = false, fallback = false, signout = false;
    for (const row of rows) {
        if (row.visible === false) continue;
        if (classes(row).includes('login-signin')) { const kind = ihgSigninKind(row); signin ||= kind === 'sign-in'; fallback ||= kind === 'fallback'; }
        if (classes(row).includes('login-signout')) {
            const label = attribute(row, 'aria-label');
            if (label === undefined || label === null || label.length <= 256) signout ||= /^(sign out|log out)$/i.test(norm(label ?? clean(row)));
        }
    }
    return signout && (signin || fallback) ? 'conflict' : signout ? 'sign-out' : signin ? 'sign-in' : fallback ? 'fallback' : 'none';
}
const headerControls = ':is(header, [role="banner"]) :is(a.login-signin, a.login-signout)';
/** The header controls' wording is their rendered text, as the incumbent read it: IHG's hydrated
 * "Account Home" Sign In carries hidden duplicate and member-name spans (live r5c 2026-12-20). */
const headerText = 'rendered' as const;
const notices = 'h1, h2, [role="alert"]';
const challengeControls = 'input[autocomplete="one-time-code"], iframe[title*="captcha" i], iframe[title*="challenge" i]';
/** `complete`: every read of the look covered the whole document. A partial look decides nothing.
 * `controls`: the header's sign-in and sign-out rows by visibility (diagnostics only, value-free). */
export interface IhgPageFacts {header: IhgHeader; password: boolean; refusal: boolean; challenge: boolean; complete: boolean; controls: Record<string, number>}
/** Value-free page facts from the rows of one look. */
export function ihgPageFacts(rows: {header: IhgRow[]; password: IhgRow[]; notices: IhgRow[]; challenge: IhgRow[]}, complete = true): IhgPageFacts {
    const shown = (list: IhgRow[]) => list.filter(row => row.visible !== false);
    const texts = shown(rows.notices).map(clean);
    const controls: Record<string, number> = {'signin-visible': 0, 'signin-hidden': 0, 'signout-visible': 0, 'signout-hidden': 0};
    for (const row of rows.header) for (const kind of ['signin', 'signout'] as const)
        if (classes(row).includes(`login-${kind}`)) controls[`${kind}-${row.visible === false ? 'hidden' : 'visible'}`]!++;
    return {
        complete, controls, header: ihgHeader(rows.header), password: shown(rows.password).length > 0,
        refusal: texts.some(text => /^(access denied|forbidden|something went wrong)$/i.test(text)),
        challenge: shown(rows.challenge).length > 0 || texts.some(text => /^(verify (?:your identity|you are human)|verification required)/i.test(text)),
    };
}
export async function readIhgPageFacts(page: IhgPage, document: string): Promise<IhgPageFacts> {
    let complete = true;
    const read = (css: string, fields: ('text' | 'attributes' | 'visible')[], attributes?: string[], text?: 'rendered') => page.rows(document, css, fields, {limit: 50, maxText: 512, ...attributes ? {attributes} : {}, ...text ? {text} : {}})
        .then(r => { complete &&= r.complete && r.rows.length === r.total; return r.rows; });
    const rows = {
        header: await read(headerControls, ['text', 'attributes', 'visible'], ['class', 'aria-label'], headerText),
        password: await read('input[type="password"]', ['visible']),
        notices: await read(notices, ['text', 'visible']),
        challenge: await read(challengeControls, ['visible']),
    };
    return ihgPageFacts(rows, complete);
}
export type IhgDomInspection =
    | {state: 'authenticated'}
    | {state: 'pending' | 'signed-out'; stage: HotelAccountStage}
    | {state: 'access-denied' | 'site-changed' | 'network-error'; stage?: HotelAccountStage};
/** One look's account state. A stop (refusal, challenge) wins; a visible password field is a sign-in
 * form (or a conflict beside a sign-out control); otherwise the native header decides. */
export function interpretIhgPage(facts: IhgPageFacts): IhgDomInspection {
    // A proof moved from the SDK to DOM facts never reads a partial look as signed in or signed out.
    if (!facts.complete) return {state: 'pending', stage: 'ihg-site-session-unverified'};
    if (facts.refusal) return {state: 'access-denied'};
    if (facts.challenge) return {state: 'access-denied', stage: 'ihg-human-verification'};
    const closed = facts.header === 'sign-out' || facts.header === 'conflict';
    if (facts.password) return closed ? {state: 'pending', stage: 'ihg-signin-signout-conflict'} : {state: 'signed-out', stage: 'ihg-password-visible'};
    if (facts.header === 'conflict') return {state: 'pending', stage: 'ihg-signin-signout-conflict'};
    if (facts.header === 'sign-out') return {state: 'authenticated'};
    if (facts.header === 'sign-in' || facts.header === 'fallback') return {state: 'signed-out', stage: 'ihg-sdk-site-inactive'};
    return {state: 'pending', stage: 'ihg-site-session-unverified'};
}

/** The site's own header Sign In control (the former `ihg.sign-in-entry` authority): a visible,
 * enabled `a.login-signin` in the header, outside any form, targeting this tab, linking to the
 * reservation or login page (or the site's `javascript:void(0)` hook). The Sign In wording is preferred
 * over the "Account Home" fallback. */
export function ihgSignInEntry(rows: IhgRow[]): unknown {
    const allowed = (row: IhgRow) => {
        const target = attribute(row, 'target'), href = (attribute(row, 'href') ?? '').trim();
        if (row.visible === false || !classes(row).includes('login-signin') || attribute(row, 'disabled') !== undefined || attribute(row, 'aria-disabled') === 'true') return false;
        if (target && target !== '_self') return false;
        if (/^javascript:void\(0\);?$/.test(href)) return true;
        try {
            const url = new URL(href, 'https://www.ihg.com/hotels/us/en/reservation');
            return url.origin === 'https://www.ihg.com' && !url.username && !url.password && /^(?:\/hotels\/us\/en\/(?:reservation|login)|\/rewardsclub\/us\/en\/login)(?:[/?#]|$)/.test(url.pathname);
        } catch { return false; }
    };
    const candidates = rows.filter(row => allowed(row) && ihgSigninKind(row) !== 'none');
    candidates.sort((a, b) => Number(ihgSigninKind(a) === 'fallback') - Number(ihgSigninKind(b) === 'fallback'));
    return candidates[0]?.node;
}
/** Header anchors outside forms (the form check is the `:not(form *)` part of the selector). */
export const signInEntrySelector = ':is(header, [role="banner"]) a.login-signin:not(form *):not([form])';
export async function readIhgSignInEntry(page: IhgPage, document: string): Promise<unknown> {
    const {rows} = await page.rows(document, signInEntrySelector, ['text', 'attributes', 'visible', 'node'], {attributes: ['class', 'aria-label', 'href', 'target', 'disabled', 'aria-disabled'], limit: 20, maxText: 512, text: headerText});
    return ihgSignInEntry(rows);
}

/** What a notice on the sign-in page says, if anything decisive. */
export type IhgSignInNotice = 'challenge' | 'credential-rejected' | 'access-denied' | null;
export function ihgSignInNotice(rows: {notices: IhgRow[]; challenge: IhgRow[]}): IhgSignInNotice {
    const texts = rows.notices.filter(row => row.visible !== false).map(clean);
    if (texts.some(value => /^(?:Access Denied|Forbidden)(?:[.!:]|$)/i.test(value))) return 'access-denied';
    if (rows.challenge.some(row => row.visible !== false) || texts.some(value => /^(?:verify your identity|verification required|enter (?:the )?(?:verification|security) code)(?:[.!:]|$)/i.test(value))) return 'challenge';
    if (texts.some(value => /^(?:Incorrect|Invalid) (?:email|username|password|credentials)(?:[.!:]|$)/i.test(value) || /^(?:Email|Username|Password|Credentials) (?:is|are) incorrect(?:[.!:]|$)/i.test(value))) return 'credential-rejected';
    return null;
}
export async function readIhgSignInNotice(page: IhgPage, document: string): Promise<IhgSignInNotice> {
    const read = (css: string, fields: ('text' | 'visible')[]) => page.rows(document, css, fields, {limit: 50, maxText: 512}).then(r => r.rows);
    return ihgSignInNotice({notices: await read(notices, ['text', 'visible']), challenge: await read('input[autocomplete="one-time-code"], iframe[title*="challenge" i], iframe[title*="captcha" i]', ['visible'])});
}

/** The native sign-in form's targets (the former ihgCredentialPage shape): exactly one visible
 * `form#gigya-login-form` with one visible text username, one visible password and one visible
 * "Sign In"/"Log In" submit, and no other visible password field on the page. Otherwise none: this
 * path has no no-visible-form alternative (the gigya `accounts.login` call is a page-method call). */
export function ihgCredentialTargets(rows: {forms: IhgRow[]; usernames: IhgRow[]; passwords: IhgRow[]; submits: IhgRow[]; allPasswords: IhgRow[]}): {username: string; password: string; submit: string} | undefined {
    const shown = (list: IhgRow[]) => list.filter(row => row.visible !== false);
    const submits = shown(rows.submits).filter(row => /^(?:sign in|log in)$/i.test((attribute(row, 'value') ?? '').trim()));
    if (shown(rows.forms).length !== 1 || shown(rows.usernames).length !== 1 || shown(rows.passwords).length !== 1 || submits.length !== 1 || shown(rows.allPasswords).length !== 1) return undefined;
    const [username, password, submit] = [shown(rows.usernames)[0]!.node, shown(rows.passwords)[0]!.node, submits[0]!.node];
    return username && password && submit ? {username: String(username), password: String(password), submit: String(submit)} : undefined;
}
export async function readIhgCredentialTargets(page: IhgPage, document: string): Promise<{username: string; password: string; submit: string} | undefined> {
    const form = 'form#gigya-login-form';
    const read = (css: string, attributes?: string[]) => page.rows(document, css, ['visible', 'node', ...attributes ? ['attributes' as const] : []], {limit: 20, ...attributes ? {attributes} : {}}).then(r => r.rows);
    return ihgCredentialTargets({forms: await read(form), usernames: await read(`${form} input[name="username"][type="text"]`), passwords: await read(`${form} input[name="password"][type="password"]`),
        submits: await read(`${form} input[type="submit"]`, ['value']), allPasswords: await read('input[type="password"]')});
}
/** The prepared facts IHG accepts before a fill: the same-origin native form on the top document,
 * submitted by its own button in this tab. */
export function ihgCredentialFactsAccepted(facts: CredentialFacts): boolean {
    const own = (origin: string | null) => origin === null || origin === 'https://www.ihg.com';
    return facts.origin === 'https://www.ihg.com' && facts.top && facts.world === 'MAIN' && facts.submit === 'click' && facts.form.present && own(facts.form.actionOrigin)
        && (facts.form.target === '' || facts.form.target === '_self') && facts.destination === 'https://www.ihg.com' && !!facts.submitTarget?.sameForm
        && facts.password?.type === 'password' && facts.username?.type === 'text';
}
