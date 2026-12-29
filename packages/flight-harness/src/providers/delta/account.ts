/** Delta's account adapter: page recognition for sign-in, the login entry, the credential
 * targets and their form facts, and the account identity, all through generic primitives.
 * The shared sign-in orchestration (when to fill, recovery, the human handoff, tab outcomes)
 * belongs to the account flow; this file only answers what Delta's page shows and performs the
 * one named act. The local successor of the Delta parts of the extension's `account-page.ts`. */
import type {ShownFacts} from '../../account/evidence.js';
import type {IdentityRequirement} from '../../../../browser-extension/src/primitives/wire.js';
import {closedLabel, errorSlug, flightTrace} from '../../flight-trace.js';
import {attr, primitiveFailure, type DeltaDom, type El, type PrimitiveGrantLike} from './dom.js';
import {deltaOrigin} from './page-rules.js';
import type {UnavailableReason} from '../../account/sign-in.js';
import {accessDeniedHeading} from '../../account/site-block.js';

export const deltaAccountOrigins = ['https://www.delta.com', 'https://signin.delta.com'] as const;
export const deltaHomeUrl = 'https://www.delta.com/';
export const deltaLoginUrl = 'https://www.delta.com/skymiles/login';

export type DeltaAccountState = 'unknown' | 'verification-required' | 'credential-rejected' | 'site-error' | 'signed-in' | 'login-entry' | 'login-entry-unavailable' | 'identifier' | 'password' | 'access-denied';
/** Element handles for `credential.prepare`; present only for `identifier` and `password`. */
export interface DeltaCredentialTargets {username?: string; password?: string; submit: string}
/** Why the page reads as `unknown`: a closed reason, with value-free counts for a page with
 * neither field (`no-entry`). Diagnostics only; the state alone decides. */
export type DeltaUnknownReason = 'origin' | 'fields-multiple' | 'field-unusable' | 'no-entry' | 'modal-split' | 'form' | 'submit-count';
/** The visible texts recognition read, for the sign-in evidence (account/evidence.ts): alerts, the
 * headings of the page and its sign-in screen, and the sign-in form's button labels (the page's
 * when there is no form). */
export interface DeltaShownTexts {alerts: string[]; headings: string[]; buttons: string[]}
export interface DeltaAccountPage {shown?: DeltaShownTexts; state: DeltaAccountState; targets?: DeltaCredentialTargets; reason?: DeltaUnknownReason; counts?: Record<string, number>; signals?: DeltaPageSignals}
/** Value-free page signals for diagnostics (real-fl4: what the form showed after the submission).
 * `alertClass`: which alert pattern matched, never the text (`other`: an alert that matches none). `counts`: visible alerts, alert text
 * length, code fields, challenges and, on a form, its buttons (shown, disabled, label-matched). */
export interface DeltaPageSignals {alertClass: DeltaAlertClass; counts: Record<string, number>}

const verificationAlert = /(?:enter|send).{0,30}(?:verification|security|one.time) code|verify (?:it.s|your identity)|complete the captcha/i;
export type DeltaAlertClass = 'none' | 'rejected' | 'site-error' | 'verification' | 'other';
/** Which known kind of message Delta's visible alert text is. */
export function deltaAlertClass(alerts: string): DeltaAlertClass {
    if (/incorrect|invalid (?:password|credentials)|password.{0,20}incorrect|account.{0,20}locked|check your login details/i.test(alerts)) return 'rejected';
    if (/something went wrong|try again later|temporarily unavailable|unable to sign in/i.test(alerts)) return 'site-error';
    if (verificationAlert.test(alerts)) return 'verification';
    return alerts ? 'other' : 'none';
}

const modal = 'idp-login-authentication-screen form #login-content-body ';
const usernameSelector = 'input#userId-input[autocomplete="username"],' + modal + 'idp-input#userId input#userId:not([type]),' + modal + 'idp-input#userId input#userId[type="text"]';
const passwordSelector = 'input[type="password"][autocomplete="current-password"],input#password-input[type="password"],' + modal + 'idp-input#password input#password[type="password"]:not([autocomplete="new-password"])';
const entrySelector = 'idp-login #mach-core-login-button-container button#login-trigger[role="button"][data-acdl-name="log in"]';
const submitText = /^(?:sign in|log in|continue)$/i;

/** What the bound Delta document shows for sign-in. Same rules and order as the legacy
 * `inspectState` for Delta. The prepared targets are checked by the password helper before
 * any value is entered (origin, top frame, world, destination, form action and target, step
 * targets and field types: credential-worker prepared-recovery/policy.ts). */
export async function inspectDeltaAccount(dom: DeltaDom): Promise<DeltaAccountPage> {
    const signals: DeltaPageSignals = {alertClass: 'none', counts: {}};
    const shown: DeltaShownTexts = {alerts: [], headings: [], buttons: []};
    return {...await inspectDeltaPage(dom, signals, shown), signals, shown};
}
const buttonLabel = (e: El) => (e.tag === 'input' ? String(e.props.value ?? '') : e.text || attr(e, 'aria-label') || '') + (e.props.disabled === true ? ' (disabled)' : '');
async function inspectDeltaPage(dom: DeltaDom, signals: DeltaPageSignals, shown: DeltaShownTexts): Promise<DeltaAccountPage> {
    const page = await dom.page();
    if (!(deltaAccountOrigins as readonly string[]).includes(page.origin)) return {state: 'unknown', reason: 'origin'};
    const [alertNodes, otp, challenge, controls, users, passwords, anyPasswords, inputs, entries, loginHost, headings] = await dom.queryMany([
        '[role="alert"],.error-message,[aria-live="assertive"]', 'input[autocomplete="one-time-code"],input[name="otp"]', 'iframe[title*="challenge" i]',
        'button,a,[role="button"]', usernameSelector, passwordSelector, 'input[type="password"]', 'input', '#login-trigger', 'idp-root idp-login-wrapper idp-login', 'h1']);
    const visible = (list: El[] | undefined) => (list ?? []).filter(e => e.visible);
    const alerts = visible(alertNodes).map(e => e.text).join(' ').slice(0, 8000);
    shown.alerts = visible(alertNodes).map(e => e.text);
    shown.headings = visible(headings).map(e => e.text);
    shown.buttons = visible(controls).filter(e => e.tag === 'button' || attr(e, 'role') === 'button').map(buttonLabel);
    signals.alertClass = deltaAlertClass(alerts);
    const verification = visible(challenge).length > 0 || verificationAlert.test(alerts);
    signals.counts = {alerts: Math.min(visible(alertNodes).length, 99), 'alert-chars': alerts.length, otp: Math.min(visible(otp).length, 99), challenges: Math.min(visible(challenge).length, 99)};
    // The standard site block page (account/site-block.ts): its own failure, never the person's.
    // Positive verification evidence (a code field, a challenge or its text) wins over the heading:
    // that page stays with the person (r35 review).
    if (!visible(otp).length && !verification && accessDeniedHeading(visible(headings))) return {state: 'access-denied'};
    // An incorrect OTP remains an interactive verification step: the human can correct it.
    if (visible(otp).length) return {state: 'verification-required'};
    if (signals.alertClass === 'rejected') return {state: 'credential-rejected'};
    if (signals.alertClass === 'site-error') return {state: 'site-error'};
    if (verification) return {state: 'verification-required'};
    const logout = visible(controls).filter(e => /^(?:sign out|log out)$/i.test(e.text));
    const username = visible(users), password = visible(passwords);
    if (username.length > 1 || password.length > 1 || visible(anyPasswords).length !== password.length) return {state: 'unknown', reason: 'fields-multiple'};
    const user = username[0], pass = password[0];
    const unusable = (e: El | undefined) => !!e && (e.props.disabled === true || e.props.readOnly === true);
    if (unusable(user) || unusable(pass)) return {state: 'unknown', reason: 'field-unusable'};
    if (!user && !pass) {
        let entry: El | undefined, matched = false;
        if (page.origin === deltaOrigin && page.pathname === '/' && !logout.length && !visible(inputs).some(e => e.props.type === 'password' || attr(e, 'autocomplete') === 'username')) {
            const shown = visible(entries), candidate = shown[0];
            matched = candidate ? (await dom.query(entrySelector)).some(e => e.node === candidate.node) : false;
            if (shown.length === 1 && candidate && candidate.tag === 'button' && candidate.props.disabled !== true && attr(candidate, 'aria-disabled') !== 'true' && matched &&
                /^log in$/i.test(candidate.text) && /^log in, opens in new popup$/i.test(attr(candidate, 'aria-label') ?? '')) entry = candidate;
        }
        if (logout.length === 1) return {state: 'signed-in'};
        if (entry) return {state: 'login-entry'};
        // Delta's observed homepage can finish loading with an empty login component. This is a
        // broken entry point, never evidence that the account is signed out.
        const host = (loginHost ?? [])[0];
        if (page.origin === deltaOrigin && page.pathname === '/' && page.readyState === 'complete' && host && !host.text && !(await dom.query('*', host)).length) return {state: 'login-entry-unavailable'};
        return {state: 'unknown', reason: 'no-entry', counts: {'home-page': page.origin === deltaOrigin && page.pathname === '/' ? 1 : 0, complete: page.readyState === 'complete' ? 1 : 0,
            logout: Math.min(logout.length, 99), entries: Math.min(visible(entries).length, 99), 'entry-matched': matched ? 1 : 0, 'login-host': host ? 1 : 0}};
    }
    // The modal sign-in requires both fields inside the authentication screen.
    const inModal = async (e: El) => (await dom.query('idp-login-authentication-screen ' + (e === user ? 'input#userId' : 'input#password'))).some(x => x.node === e.node);
    const target = pass ?? user!;
    if (await inModal(target) && (!user || !pass || !await inModal(user) || !await inModal(pass))) return {state: 'unknown', reason: 'modal-split'};
    const forms = (await dom.query('form')).filter(f => f.visible);
    let form: El | undefined;
    for (const f of forms) if ((await dom.query('input', f)).some(e => e.node === target.node)) { form = f; break; }
    if (!form || /create (?:an )?account|reset password|change password/i.test(attr(form, 'aria-label') ?? '') || (await dom.query('input[autocomplete="new-password"]', form)).length) return {state: 'unknown', reason: 'form'};
    const buttons = (await dom.query('button,input[type="submit"]', form)).filter(e => e.visible);
    shown.buttons = buttons.map(buttonLabel);
    const labelled = buttons.filter(e => submitText.test(e.tag === 'input' ? String(e.props.value ?? '') : e.text)), submits = labelled.filter(e => e.props.disabled !== true);
    signals.counts = {...signals.counts, buttons: Math.min(buttons.length, 99), disabled: Math.min(buttons.filter(e => e.props.disabled === true).length, 99), 'label-match': Math.min(labelled.length, 99)};
    if (submits.length !== 1) return {state: 'unknown', reason: 'submit-count'};
    return {state: pass ? 'password' : 'identifier', targets: {...(user ? {username: user.node} : {}), ...(pass ? {password: pass.node} : {}), submit: submits[0]!.node}};
}

/** `shown` with the sign-in popup's own headings, and its buttons in place of the whole page's. For the
 * evidence only: read apart from recognition, which it can neither fail nor change. */
export async function deltaPopupTexts(dom: DeltaDom, shown: ShownFacts): Promise<ShownFacts> {
    const screen = 'idp-login-authentication-screen ', [headings, buttons] = (await dom.queryMany([screen + 'h2,' + screen + 'h3', screen + 'button'])).map(list => list.filter(e => e.visible));
    return {...shown, headings: [...shown.headings ?? [], ...headings!.map(e => e.text)], ...(buttons!.length ? {buttons: buttons!.map(buttonLabel)} : {})};
}

/** Opens Delta's login popup from the homepage entry, once. */
export async function openDeltaLogin(dom: DeltaDom): Promise<'submitted' | 'unknown'> {
    if ((await inspectDeltaAccount(dom)).state !== 'login-entry') return 'unknown';
    const entry = (await dom.query('#login-trigger')).filter(e => e.visible);
    if (entry.length !== 1) return 'unknown';
    await dom.act(entry[0]!, {kind: 'click'});
    return 'submitted';
}

export async function signOutDelta(dom: DeltaDom): Promise<'submitted' | 'unknown'> {
    const page = await dom.page();
    if (!(deltaAccountOrigins as readonly string[]).includes(page.origin)) return 'unknown';
    const logout = (await dom.query('button,a,[role="button"]')).filter(e => e.visible && /^(?:sign out|log out)$/i.test(e.text));
    if (logout.length !== 1) return 'unknown';
    const href = attr(logout[0], 'href');
    if (logout[0]!.tag === 'a' && href && new URL(href, page.origin).origin !== page.origin) return 'unknown';
    await dom.act(logout[0]!, {kind: 'click'});
    return 'submitted';
}

/** Account identity from Delta's dashboard response, disclosed only as a salted digest. The
 * request rule `dashboard` sends Delta's own POST with `{}`; the response stays sealed. */
/** One digest per salt, all read from the same dashboard response. As in the legacy reduction,
 * `loggedIn: true` with a valid `smNumber` is authenticated, `loggedIn: false` is signed-out, and
 * anything else is unavailable. Both fields are declared on the policy rule `dashboard`. */
export type DeltaIdentity = {state: 'authenticated'; digests: string[]} | {state: 'signed-out'} | {state: 'unavailable'; reason?: UnavailableReason};
export const deltaIdentityRequirement: IdentityRequirement = {minLength: 1, maxLength: 256, charset: 'printable'};
export async function deltaIdentity(grant: Pick<PrimitiveGrantLike, 'call'>, document: string, salts: readonly string[]): Promise<DeltaIdentity> {
    // One value-free point per read: the HTTP status (a site constant), the response's mime
    // class, whether classify ran, and the closed reason. Never a body, field value or digest.
    let status: number | null = null, mime: unknown = null, classified = false;
    const done = <T extends DeltaIdentity>(result: T, reason: string): T => {
        flightTrace('sign-in', 'delta-dashboard', 'point', {source: 'delta', outcome: result.state === 'unavailable' ? 'failed' : 'completed', cause: closedLabel(reason),
            counts: {...(status !== null && Number.isSafeInteger(status) && status >= 0 ? {status} : {}), classified: classified ? 1 : 0, ['mime-' + mimeClass(mime)]: 1}});
        return result;
    };
    try {
        const sent = await grant.call('request.send', {document, rule: 'dashboard', url: deltaOrigin + '/login/login/getDashBrdData', method: 'POST', headers: {'content-type': 'application/json'}, body: '{}'});
        const observer = sent.observer; status = sent.status; mime = sent.mime;
        // r35: a 401 says no one is signed in (live: Delta's signed-out dashboard); any other status is a
        // failed request, kept apart so it is never handed to the person as a sign-in.
        if (sent.status !== 200) return done({state: 'unavailable', reason: sent.status === 401 ? 'unauthenticated' : 'network'}, 'status');
        if (!observer) return done({state: 'unavailable'}, 'no-observer');
        classified = true;
        const loggedIn = (await grant.call('network.classify', {observer, record: sent.record, fields: ['logged-in']})).fields['logged-in'] ?? [];
        if (loggedIn.length === 1 && loggedIn[0] === 'false') return done({state: 'signed-out'}, 'signed-out');
        if (loggedIn.length !== 1 || loggedIn[0] !== 'true') return done({state: 'unavailable'}, 'logged-in-' + (loggedIn.length === 1 ? loggedIn[0] : 'count'));
        const digests: string[] = [];
        for (const salt of salts) {
            const {digest, shape} = await grant.call('network.digest', {observer, record: sent.record, field: 'sm-number', salt, require: deltaIdentityRequirement});
            if (shape !== 'valid' || !digest) return done({state: 'unavailable'}, 'digest-' + shape);
            digests.push(digest);
        }
        return done({state: 'authenticated', digests}, 'authenticated');
    } catch (error) {
        done({state: 'unavailable'}, 'error-' + errorSlug(error));
        if (primitiveFailure(error)?.code === 'tab-gone' || primitiveFailure(error)?.code === 'document-changed') throw error;
        return {state: 'unavailable', reason: 'network'};
    }
}
const mimeClass = (mime: unknown) => typeof mime !== 'string' || !mime ? 'none' : /json/i.test(mime) ? 'json' : /html/i.test(mime) ? 'html' : /^text\//i.test(mime) ? 'text' : 'other';

/** After a password submission Delta leaves the document: the login popup or signin.delta.com
 * hands back to www.delta.com, and Chrome may replace the tab's document or the tab itself
 * (C2). Those primitive failures after a submit are navigation, not cancellation; the flow
 * rebinds the tab, or reopens the home page when the tab was replaced, and reads identity. */
export function deltaSubmitNavigated(error: unknown): boolean {
    const code = primitiveFailure(error)?.code;
    return code === 'document-changed' || code === 'tab-gone';
}
