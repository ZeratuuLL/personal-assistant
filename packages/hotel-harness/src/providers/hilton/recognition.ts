import {createHash, randomBytes} from 'node:crypto';
import type {CredentialFacts, NetworkRecord} from '../../../../browser-extension/src/primitives/wire.js';
import {origins} from '../../connector/compat/policy-schema.js';
import {routeClasses} from '../../connector/compat/security-registry.js';
import {hotelTrace} from '../../connector/trace.js';
import {pointsOf, pointsSelector, text} from './parse.js';
import type {HiltonRow, HiltonTab} from './primitive-page.js';

/** Hilton page recognition for the browser-primitives path: refusal, challenge, signed-in and
 * signed-out pages, the sign-in form and the sign-in response. These were the extension's Hilton
 * modules (document/hilton.ts `hiltonLoginFacts` and the reference-page matcher, capture/hilton.ts
 * page facts and the login observer, credentials/hilton-page.ts, providers/hilton/recovery-page.ts,
 * probe-page.ts `hiltonHumanReadyProbe`); the extension now only reads what is named here.
 *
 * Account text never leaves the page: wording that may sit beside a name (headings, header controls)
 * is compared by salted digest against the fixed public labels below, never read as text. */

/** sha256(salt + NUL + value), the primitives' digest. */
export const digestOf = (salt: string, value: string): string => createHash('sha256').update(salt + '\0' + value).digest('hex');
export const newSalt = (): string => randomBytes(32).toString('hex');
const variants = (...labels: string[]) => [...new Set(labels.flatMap(label => [label, label.toLowerCase(), label.toUpperCase(), label.replace(/\b\w/g, c => c.toUpperCase())]))];
/** The site's refusal headings (legacy: `/^(access denied|forbidden|something went wrong)$/i`). */
export const refusalLabels = variants('Access Denied', 'Forbidden', 'Something went wrong');
/** The header and form sign-in control (legacy: rendered text `/^sign in$/i`). */
export const signInLabels = variants('Sign in');
/** Hilton's refusal page title (the extension's only reference-page matcher). */
export const referenceTitle = 'Hilton Page Reference Code';
/** Visible controls that mean a verification step (legacy page facts and `hiltonLoginFacts`). */
export const challengeSelector = ['input[autocomplete*="one-time-code" i]', 'input[name*="otp" i]', 'input[id*="otp" i]', 'input[name*="verification" i][name*="code" i]', 'input[name*="security" i][name*="code" i]',
    'iframe[title*="captcha" i]', 'iframe[title*="challenge" i]', 'iframe[src*="captcha" i]', 'iframe[src*="challenge" i]', '[id*="captcha" i]', '[class*="captcha" i]', '[id*="recaptcha" i]', '[id*="hcaptcha" i]'].join(', ');
export const loginPath = '/en/hilton-honors/login/';
const controlSelector = 'button, a, [role="button"]';
const noticeSelector = 'h1, h2, [role="alert"]';

export type HiltonPageState = 'signed-in' | 'signed-out' | 'access-denied' | 'challenge' | 'unknown';
/** Value-free reads of one page; `classifyPage` decides. */
/** `complete`: every read covered the whole page (no walk was cut short). `cut`: which reads were cut short, by
 * their fixed names (title, notices, challenges, controls, passwords, points): value-free diagnosis only. */
export interface PageSample {title: string; notices: HiltonRow[]; challenges: HiltonRow[]; controls: HiltonRow[]; passwords: HiltonRow[]; points: HiltonRow[]; salt: string; complete: boolean; cut?: string[]}
export async function samplePage(tab: HiltonTab): Promise<PageSample> {
    const salt = newSalt();
    let complete = true;
    const cut: string[] = [];
    // A cut title read never makes the sample incomplete (brief 173): the title is only compared with the
    // refusal title (`classifyPage`), which a cut title, over 120 characters or one of several, can never equal.
    const read = async (name: string, selector: string, options: Parameters<HiltonTab['covered']>[1]) => {
        const out = await tab.covered(selector, options);
        if (!out.complete) { cut.push(name); if (name !== 'title') complete = false; }
        return out.rows;
    };
    // The document's own title only: a bare `title` also matches every inline SVG <title>, and one such
    // icon cut this limit-1 read short (live so-hilton4, Hilton Miami Downtown: complete 0 on every sample).
    const title = text((await read('title', 'head > title', {text: 120, limit: 1}))[0] ?? {});
    const notices = await read('notices', noticeSelector, {fields: ['visible'], limit: 100, digest: {salt, of: 'text'}});
    // A refusal or a challenge decides the sample as soon as it is read: no later read can turn an
    // observed stop into a page timeout (1.0 regression: a refusal read just before the page end).
    const stop: PageSample = {title, notices, challenges: [], controls: [], passwords: [], points: [], salt, complete, cut: [...cut]};
    if (classifyPage(stop) === 'access-denied') return stop;
    const challenges = await read('challenges', challengeSelector, {fields: ['visible'], limit: 20});
    if (shown(challenges).length) return {...stop, challenges, complete, cut: [...cut]};
    const controls = await read('controls', controlSelector, {fields: ['visible'], limit: 500, digest: {salt, of: 'text'}});
    const passwords = await read('passwords', 'input[type="password"]', {fields: ['visible'], limit: 10});
    // The balance label is read only to test its fixed shape; the number is never kept.
    const points = await read('points', pointsSelector, {text: 40, limit: 4});
    return {title, notices, challenges, controls, passwords, points, salt, complete, cut};
}
const shown = (rows: HiltonRow[]) => rows.filter(row => row.visible === true);
const labelled = (rows: HiltonRow[], salt: string, labels: string[]) => { const wanted = new Set(labels.map(label => digestOf(salt, label))); return rows.some(row => row.digest && wanted.has(row.digest)); };
/** One sample's meaning. Precedence: refusal, challenge, then the header: the balance label alone is
 * signed in; a visible sign-in control or password field is signed out; anything else is unknown.
 * A read whose coverage was cut short decides only a refusal or a challenge it found: the session is
 * then unknown, never signed in or out (connector removal A7). */
export function classifyPage(sample: PageSample): HiltonPageState {
    if (sample.title === referenceTitle || labelled(shown(sample.notices), sample.salt, refusalLabels)) return 'access-denied';
    if (shown(sample.challenges).length) return 'challenge';
    if (!sample.complete) return 'unknown';
    const signIn = labelled(shown(sample.controls), sample.salt, signInLabels) || shown(sample.passwords).length > 0;
    const balance = sample.points.filter(row => pointsOf(text(row)) !== undefined).length === 1;
    if (balance && !signIn) return 'signed-in';
    if (signIn) return 'signed-out';
    return 'unknown';
}

/** An unknown sample a signed-in run may leave a page with, keeping what it read (brief 173, Astra's
 * narrowing): only the title and/or points reads were cut short (so the refusal, challenge, controls and
 * password reads covered the page), and it shows no visible sign-in control and no visible password field.
 * A sample with nothing cut passes too, on purpose: a complete page that shows neither the balance nor a
 * sign-in control (a header not yet drawn) keeps its data the same way, because the run's final proof
 * stays strict and still decides whether the session held. */
export function keepsReadData(sample: PageSample): boolean {
    return (sample.cut ?? []).every(name => name === 'title' || name === 'points') && !labelled(shown(sample.controls), sample.salt, signInLabels) && !shown(sample.passwords).length;
}
/** Why a sample reads as it does, value-free (counts and flags only): whether every read covered the
 * page, how many controls were read and shown, whether a sign-in label was found among the shown or
 * among all controls, shown password fields and notices, and the balance label's shape count. */
export function sampleCounts(sample: PageSample): Record<string, number> {
    const signIn = (rows: HiltonRow[]) => labelled(rows, sample.salt, signInLabels) ? 1 : 0;
    return {complete: sample.complete ? 1 : 0, controls: sample.controls.length, 'controls-shown': shown(sample.controls).length,
        'sign-in-shown': signIn(shown(sample.controls)), 'sign-in-any': signIn(sample.controls), passwords: shown(sample.passwords).length,
        notices: sample.notices.length, 'notices-shown': shown(sample.notices).length, balance: sample.points.filter(row => pointsOf(text(row)) !== undefined).length,
        ...Object.fromEntries((sample.cut ?? []).map(name => [`cut-${name}`, 1]))};
}

// ---------- the sign-in form ----------
const userSelector = ['input[type="text"][name="username"]', 'input[type="email"][name="username"]', 'input[type="text"][autocomplete="username"]', 'input[type="email"][autocomplete="username"]', 'input[type="email"][name="email"]'];
export const loginUserSelector = userSelector.map(part => 'form ' + part).join(', ');
export const loginPasswordSelector = 'form input[type="password"]';
export const loginSubmitSelector = 'form button[type="submit"]';
export type LoginShape = 'combined' | 'identifier-only' | 'password-only' | 'ambiguous' | 'none';
/** The targets credential entry names, once the page shows exactly one combined form. */
export interface LoginTargets {username: string; password: string; submit: string}
export interface LoginForm {shape: LoginShape; targets?: LoginTargets}
const enabledInput = (row: HiltonRow) => row.visible === true && row.attributes?.find(a => a.name === 'disabled') === undefined && row.attributes?.find(a => a.name === 'readonly') === undefined;
/** `hiltonLoginFacts` and the credential page's `find`: one visible form with one enabled user field,
 * one visible password field and one visible "Sign in" submit control. Form membership, action,
 * target and destination are checked on the credential preparation facts (`credentialFactsProblem`). */
export async function readLoginForm(tab: HiltonTab): Promise<LoginForm> {
    const salt = newSalt();
    const users = (await tab.read(loginUserSelector, {fields: ['visible', 'node', 'attributes'], attributes: ['disabled', 'readonly'], limit: 10})).filter(row => row.visible === true);
    const passwords = (await tab.read(loginPasswordSelector, {fields: ['visible', 'node', 'attributes'], attributes: ['disabled', 'readonly'], limit: 10})).filter(row => row.visible === true);
    const allPasswords = (await tab.read('input[type="password"]', {fields: ['visible'], limit: 10})).filter(row => row.visible === true);
    const submits = (await tab.read(loginSubmitSelector, {fields: ['visible', 'node', 'attributes'], attributes: ['disabled', 'aria-label'], limit: 10, digest: {salt, of: 'text'}}))
        .filter(row => row.visible === true && (signInLabels.includes(row.attributes?.find(a => a.name === 'aria-label')?.value ?? '') || labelled([row], salt, signInLabels)));
    const enabledUsers = users.filter(enabledInput), enabledPasswords = passwords.filter(enabledInput);
    if (!users.length && !passwords.length) return {shape: 'none'};
    if (users.length > 1 || enabledUsers.length > 1 || passwords.length > 1 || allPasswords.length > 1 || submits.length !== 1 || submits[0]!.attributes?.some(a => a.name === 'disabled')) return {shape: 'ambiguous'};
    if (enabledUsers.length === 1 && !passwords.length) return {shape: 'identifier-only'};
    if (!enabledUsers.length && enabledPasswords.length === 1) return {shape: 'password-only'};
    if (enabledUsers.length !== 1 || enabledPasswords.length !== 1) return {shape: 'ambiguous'};
    return {shape: 'combined', targets: {username: enabledUsers[0]!.node!, password: enabledPasswords[0]!.node!, submit: submits[0]!.node!}};
}
/** How Hilton's fill is prepared: the native value setter with input and change events in the
 * isolated world, as the incumbent build's fill does (its Hilton credential page fills in the
 * ISOLATED world), then one click on the form's own submit control. The React submit
 * handler is checked before preparation (`submitHandlerReady`). */
export const hiltonCredentialMode = {mode: 'native-set', submit: 'click', world: 'ISOLATED'} as const;
/** The preparation facts must show the one same-origin Hilton form submitting to itself. */
export function credentialFactsProblem(facts: CredentialFacts): string | undefined {
    const origin = 'https://www.hilton.com';
    if (facts.origin !== origin || !facts.top) return 'origin';
    if (!facts.username?.inForm || !facts.password?.inForm || !facts.submitTarget?.sameForm) return 'form';
    if (!facts.form.present || facts.form.actionOrigin !== null && facts.form.actionOrigin !== origin || facts.form.baseOrigin !== origin) return 'form-action';
    if (facts.form.target !== '' && facts.form.target !== '_self') return 'form-target';
    if (facts.destination !== origin) return 'destination';
    return undefined;
}
/** The React submit handler is attached (the credential submit's `check` mode): `props.probe` of the
 * form's own `__reactProps$*.onSubmit`, reported by type only. */
export async function submitHandlerReady(tab: HiltonTab): Promise<boolean> {
    const forms = await tab.read('form', {fields: ['visible', 'node'], limit: 10});
    const form = forms.filter(row => row.visible === true);
    if (form.length !== 1) return false;
    const probe = await tab.call('props.probe', {document: tab.document!, node: form[0]!.node!, ownKeyPrefix: '__reactProps$', path: ['onSubmit'], report: 'type'});
    return probe.result === 'function';
}

// ---------- value-free sign-in trace points ----------
/** A page's class for the sign-in trace, from the registered Hilton routes only (registry/hilton.ts
 * `routes`): `hilton.search` is `search`, `hilton.login` is `login`, `hilton.home` is `account`;
 * any other page, another origin or no address is `other`. Only the route's origin and path pattern
 * decide (the query is not checked, as the harness's own sign-in page checks compare the path only),
 * and only the label is kept: never the address. */
export type HiltonRouteClass = 'search' | 'login' | 'account' | 'other';
const routeLabels = [['hilton.search', 'search'], ['hilton.login', 'login'], ['hilton.home', 'account']] as const;
export function hiltonRouteClass(href: string | null | undefined): HiltonRouteClass {
    if (!href) return 'other';
    try {
        const url = new URL(href);
        if (url.origin !== origins.hilton) return 'other';
        return routeLabels.find(([route]) => new RegExp(routeClasses[route].path).test(url.pathname))?.[1] ?? 'other';
    } catch { return 'other'; }
}
/** One sign-in point with a fixed label as its cause. Stage `sign-in` is never budgeted: only `read`
 * stage primitive and DOM reads are (domain_api/request-trace.ts `budgetedStep`). */
export function signInPoint(step: 'login-classified' | 'post-submit-route' | 'human-route', cause: LoginOutcome | HiltonRouteClass): void {
    hotelTrace({source: 'hilton', stage: 'sign-in', step, phase: 'point', cause});
}

// ---------- the sign-in response ----------
/** The site's own sign-in POST, observed through the policy's sealed `hilton.login` rule. */
export const loginObserveRule = 'hilton.login';
export type LoginOutcome = 'accepted' | 'credential-rejected' | 'challenge' | 'denied' | 'request-observed' | 'no-request-observed';
const rejectedCodes = ['invalid_credentials', 'invalid_password', 'incorrect_password', 'invalid_login', 'invalid_grant'];
/** The legacy observer's classification, from the response status and salted digests of the three
 * fields it read (the body stays sealed; the member number is only shape-checked). */
export interface LoginEvidence {status: number; salt: string; errorStatus: string | null; bodyStatus: string | null; member: 'absent' | 'invalid' | 'valid' | 'conflict'}
export function classifyLogin(evidence: LoginEvidence | undefined): LoginOutcome {
    if (!evidence) return 'no-request-observed';
    const is = (digest: string | null, labels: string[]) => digest !== null && labels.some(label => digestOf(evidence.salt, label) === digest);
    if ([403, 429].includes(evidence.status)) return 'denied';
    if ([200, 400, 401].includes(evidence.status) && is(evidence.errorStatus, rejectedCodes)) return 'credential-rejected';
    if (evidence.status === 200 && is(evidence.bodyStatus, ['CHALLENGE', 'SOL'])) return 'challenge';
    if (evidence.status === 200 && is(evidence.bodyStatus, ['CONTINUE']) && evidence.member === 'valid') return 'accepted';
    return 'request-observed';
}
/** Starts the observer on the bound sign-in document (before the credential is submitted). */
export async function observeLogin(tab: HiltonTab, ms: number): Promise<string> {
    return (await tab.call('network.observe', {document: tab.document!, rule: loginObserveRule, maxRecords: 4, ms})).observer;
}
/** The policy's declared digest fields of `hilton.login`: `error.status`, `status` and
 * `data.userInfo.hhonorsNumber`. */
export const loginDigestFields = {errorStatus: 'error-status', status: 'status', member: 'member'} as const;
/** The observer's evidence: the first recorded response, its status and three sealed digests. */
export async function loginEvidence(tab: HiltonTab, observer: string): Promise<LoginEvidence | undefined> {
    const records: NetworkRecord[] = (await tab.call('network.read', {observer})).records;
    const record = records[0];
    if (!record) return undefined;
    const salt = newSalt();
    const digest = async (field: string, charset: 'digits' | 'printable') =>
        tab.call('network.digest', {observer, record: record.record, field, salt, require: {minLength: charset === 'digits' ? 4 : 1, maxLength: charset === 'digits' ? 32 : 64, charset}});
    const error = await digest(loginDigestFields.errorStatus, 'printable'), body = await digest(loginDigestFields.status, 'printable'), member = await digest(loginDigestFields.member, 'digits');
    return {status: record.status, salt, errorStatus: error.shape === 'valid' ? error.digest : null, bodyStatus: body.shape === 'valid' ? body.digest : null, member: member.shape};
}
