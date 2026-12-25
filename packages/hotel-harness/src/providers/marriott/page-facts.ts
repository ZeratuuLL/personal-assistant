/** Marriott page recognition for the browser-primitives build (requirement 0), moved from the
 * extension's document/marriott.ts: the results page's refusal state and the sign-in page's form
 * shape and notice class. Each reads only generic `dom.read` rows and classifies them here; no value,
 * label or notice text leaves this module (only the closed classes below). */
import type {CommandParams, CommandResults, ReadRow} from '../../../../browser-extension/src/primitives/wire.js';
import {createHash, randomBytes} from 'node:crypto';
import {marriottOrigin} from './site.js';

/** One generic read on a bound document (a `PrimitiveGrant.call` narrowed to `dom.read`). */
export type DomRead = (params: CommandParams['dom.read']) => Promise<CommandResults['dom.read']>;
/** A read that notes whether any answer missed part of its match (`complete: false`): facts built
 * from such reads are partial evidence, never positive absence (hotel connector removal, A7). */
export function coveredRead(read: DomRead): {read: DomRead; partial: () => boolean} {
    let partial = false;
    return {read: async params => { const result = await read(params); if (!result.complete) partial = true; return result; }, partial: () => partial};
}
/** Sign-in notices that refuse the sign-in (a challenge is its own class, `challenge`). */
export const refusalNotices: readonly string[] = ['access-denied', 'locked', 'rate-limited'];
const norm = (text: string | null | undefined) => (text ?? '').normalize('NFKC').replace(/‌/g, '').replace(/\s+/g, ' ').trim();
const attr = (row: ReadRow, name: string) => row.attributes?.find(a => a.name === name)?.value ?? null;
/** Whether each visible text input under `root` holds a value, from salted digests only: the
 * remembered username is never read as a value (before this build the extension checked it in the page). */
async function textValues(read: DomRead, document: string, root: string): Promise<boolean[]> {
    const salt = randomBytes(32).toString('hex'), empty = createHash('sha256').update(salt + '\0').digest('hex');
    const rows = (await read({document, root, path: [{css: 'input[type="text"]'}], fields: ['visible'], digest: {salt, of: 'value'}, limit: 50})).rows;
    return rows.filter(row => row.visible !== false).map(row => row.digest !== empty);
}

/** The results page's exact public refusal markers (document/marriott.ts `resultsState`). */
export function resultsState(rows: readonly ReadRow[]): 'denied' | 'challenge' | 'rate-limited' | 'none' {
    for (const row of rows) {
        const named = [attr(row, 'aria-label'), attr(row, 'title')].find(value => value !== null && value.trim() !== '');
        const value = norm(named ?? row.text);
        if (!value || value.length > 240) continue;
        if (/^(?:access denied|forbidden|request (?:was )?(?:blocked|rejected))[.!]?$/i.test(value)) return 'denied';
        if (/^(?:verify (?:that )?you are (?:a )?human|security (?:check|verification)|checking your browser)[.!]?$/i.test(value)) return 'challenge';
        if (/^(?:too many requests|rate limit(?:ed| exceeded)?)[.!]?$/i.test(value)) return 'rate-limited';
    }
    return 'none';
}
export const resultsStateRead: Omit<CommandParams['dom.read'], 'document'> = {path: [{css: 'h1,h2,h3,[role="alert"]'}], fields: ['text', 'attributes'], attributes: ['aria-label', 'title'], limit: 50, maxText: 400};

/** A site's message that the account is locked (every hotel chain): the saved login is not sent again. */
export const accountLocked = /\baccount (?:is |has been )?(?:locked|suspended|disabled|deactivated)\b|\blocked out\b/i;
/** The notice classes after a submission that hold the saved login (flight-harness saved-login.ts). */
export const savedLoginRefusals: readonly unknown[] = ['credential-rejected', 'locked'];
/** Sign-in notices, highest precedence first (document/marriott.ts `noticeClass`). */
const noticeClasses: [string, RegExp][] = [['access-denied', /^(?:access denied|forbidden|request (?:was )?(?:blocked|rejected))(?:[.!:]|$)/i],
    ['challenge', /^(?:enter (?:your |the )?(?:verification|security) code|verify your identity|security check|verify (?:that )?you are (?:a )?human|checking your browser)(?:[.!:]|$)/i],
    ['locked', accountLocked],
    ['rate-limited', /too many (?:requests|attempts|tries)|rate limit|try again (?:later|in \d)/i],
    ['credential-rejected', /(?:incorrect|invalid).*(?:email|member number|password)|(?:email|member number|password).*(?:incorrect|invalid)|we (?:don.t|do not) recognize/i],
    ['cannot-sign-in', /\b(?:can(?:no|.)?t|can not|unable to|could(?:n.t| not))\b.{0,40}\b(?:log|sign)(?:\s+(?:you|me))?\s*(?:in|on)\b/i],
    ['validation', /\b(?:is required|are required|required field|please (?:enter|provide|fill)|enter a valid|must (?:be|contain|include))\b/i]];
const alerting = (row: ReadRow) => attr(row, 'role') === 'alert' || attr(row, 'aria-live') === 'assertive' || /(?:^|[\s_-])(?:error|alert)(?:$|[\s_-])/i.test(attr(row, 'class') ?? '');
export function noticeClass(rows: readonly ReadRow[], challengeMarker: boolean): string {
    let best = challengeMarker ? 1 : noticeClasses.length + 1;
    for (const row of rows) {
        if (row.visible === false) continue;
        const value = norm(row.text);
        if (!value || value.length > 2048) continue;
        const found = noticeClasses.findIndex(([, pattern]) => pattern.test(value));
        if (found >= 0) best = Math.min(best, found); else if (alerting(row)) best = Math.min(best, noticeClasses.length);
    }
    return best < noticeClasses.length ? noticeClasses[best]![0] : best === noticeClasses.length ? 'other-alert' : 'none';
}

const noticeSelector = 'h1,h2,[role="alert"],[role="status"],[aria-live="assertive"],[aria-live="polite"],[class*="error" i],[class*="alert" i]';
const challengeSelector = 'input[autocomplete="one-time-code"],iframe[title*="challenge" i],iframe[title*="captcha" i]';
/** The sign-in page's closed form facts (document/marriott.ts `marriottLoginShape`): the single form
 * holding a password, its one text username, one password and one "Sign in" submit, same-origin
 * action and own target, and the notice class. A filled password is redacted by the extension, so
 * `password-fill` reads `unknown` on this build. */
export async function readLoginShape(read: DomRead, document: string, href: string): Promise<Record<string, string>> {
    const shape: Record<string, string> = {reason: 'untrusted', forms: 'none', 'username-text': 'none', 'username-email': 'none', 'username-other': 'none', passwords: 'none', submits: 'none', 'sign-in-submits': 'none',
        'username-disabled': 'false', 'password-disabled': 'false', 'submit-disabled': 'false', 'action-same-origin': 'false', 'target-own': 'false', 'notice-class': 'none', 'submit-label-source': 'none',
        'form-method': 'none', 'effective-action': 'none', 'effective-target': 'none', 'username-state': 'none', 'username-prefill': 'none', 'hidden-identifier': 'unknown', 'password-role': 'none',
        'password-fill': 'unknown', 'username-validity': 'none', 'password-validity': 'none', 'submit-enabled': 'none'};
    const url = new URL(href);
    if (url.origin !== marriottOrigin || url.pathname !== '/sign-in.mi') return {...shape, reason: 'untrusted'};
    const count = (n: number) => n === 0 ? 'none' : n === 1 ? 'one' : 'many', result = (reason: string) => ({...shape, reason});
    const challenge = (await read({document, path: [{css: challengeSelector}], fields: ['visible'], limit: 8})).rows.some(row => row.visible !== false);
    const notices = (await read({document, path: [{css: noticeSelector}], fields: ['text', 'attributes', 'visible'], attributes: ['role', 'aria-live', 'class'], limit: 100, maxText: 2048})).rows;
    shape['notice-class'] = noticeClass(notices, challenge);
    if (shape['notice-class'] !== 'none' && shape['notice-class'] !== 'other-alert' && shape['notice-class'] !== 'validation') return result('notice');
    const forms = (await read({document, path: [{css: 'form'}], fields: ['node', 'attributes'], attributes: ['action', 'target', 'method'], limit: 20})).rows;
    const withPassword: {form: ReadRow; inputs: ReadRow[]}[] = [];
    for (const form of forms) {
        if (!form.node) continue;
        const inputs = (await read({document, root: form.node, path: [{css: 'input'}], fields: ['node', 'attributes', 'props', 'visible'], attributes: ['type', 'autocomplete'], props: ['type', 'disabled', 'readOnly', 'valid'], limit: 50, maxText: 1})).rows;
        if (inputs.some(input => (input.props?.type ?? attr(input, 'type')) === 'password')) withPassword.push({form, inputs});
    }
    shape.forms = count(withPassword.length);
    if (withPassword.length !== 1) return result(withPassword.length ? 'forms-many' : 'forms-none');
    const {form, inputs} = withPassword[0]!;
    const type = (row: ReadRow) => String(row.props?.type ?? attr(row, 'type') ?? 'text').toLowerCase();
    const texts = inputs.filter(row => attr(row, 'type') === 'text'), emails = inputs.filter(row => type(row) === 'email'), passwords = inputs.filter(row => type(row) === 'password');
    const others = inputs.filter(row => attr(row, 'type') !== 'text' && !['email', 'password', 'hidden', 'submit', 'button', 'checkbox', 'radio', 'image', 'reset', 'file'].includes(type(row)));
    const submits = (await read({document, root: form.node!, path: [{css: 'button[type="submit"],input[type="submit"]'}], fields: ['node', 'text', 'attributes', 'props', 'tag'],
        attributes: ['aria-label', 'aria-disabled', 'formaction', 'formtarget', 'formmethod'], props: ['disabled', 'value'], limit: 20, maxText: 200})).rows;
    const label = (row: ReadRow) => row.tag === 'input' ? String(row.props?.value ?? '') : norm(row.text) || attr(row, 'aria-label') || '';
    const signin = submits.filter(row => /^sign in$/i.test(norm(label(row))));
    Object.assign(shape, {'username-text': count(texts.length), 'username-email': count(emails.length), 'username-other': count(others.length), passwords: count(passwords.length), submits: count(submits.length), 'sign-in-submits': count(signin.length)});
    const username = texts.length === 1 ? texts[0] : undefined, password = passwords.length === 1 ? passwords[0] : undefined, button = signin.length === 1 ? signin[0] : undefined;
    const sameOrigin = (raw: string | null) => { try { return new URL(raw || href, href).origin === marriottOrigin; } catch { return false; } };
    const ownTarget = (raw: string | null) => !raw || raw === '_self';
    const off = (row: ReadRow | undefined) => !!row && (row.props?.disabled === true || row.props?.readOnly === true);
    shape['username-disabled'] = String(off(username)); shape['password-disabled'] = String(off(password)); shape['submit-disabled'] = String(!!button && button.props?.disabled === true);
    const action = button && attr(button, 'formaction') !== null ? attr(button, 'formaction') : attr(form, 'action');
    shape['action-same-origin'] = String(sameOrigin(attr(form, 'action')) && (!button || sameOrigin(action)));
    shape['target-own'] = String(ownTarget(attr(form, 'target')) && (!button || ownTarget(attr(button, 'formtarget'))));
    const keyword = (raw: string | null) => { const v = (raw ?? '').trim().toLowerCase(); return ['get', 'post', 'dialog'].includes(v) ? v : null; };
    shape['submit-label-source'] = signin.length === 1 ? (signin[0]!.tag === 'input' ? 'value' : norm(signin[0]!.text) ? 'inner-text' : 'aria-label') : signin.length ? 'many' : 'none';
    shape['form-method'] = (button && attr(button, 'formmethod') !== null ? keyword(attr(button, 'formmethod')) : keyword(attr(form, 'method'))) ?? 'get';
    shape['effective-action'] = sameOrigin(action) ? 'same-origin' : 'foreign';
    const target = (button && attr(button, 'formtarget') || attr(form, 'target') || '').toLowerCase();
    shape['effective-target'] = target === '' || target === '_self' ? 'own' : 'other';
    if (username) {
        shape['username-state'] = username.props?.disabled === true ? 'disabled' : username.props?.readOnly === true ? 'readonly' : 'editable';
        const filled = await textValues(read, document, form.node!);
        shape['username-prefill'] = filled.length === 1 ? filled[0] ? 'prefilled' : 'empty' : 'unknown';
        shape['username-validity'] = username.props?.valid === false ? 'invalid' : 'valid';
    }
    if (password) {
        const role = attr(password, 'autocomplete');
        shape['password-role'] = role === 'current-password' || role === 'new-password' ? role : 'unspecified';
        shape['password-validity'] = password.props?.valid === false ? 'invalid' : 'valid';
    }
    if (button) shape['submit-enabled'] = button.props?.disabled !== true && attr(button, 'aria-disabled') !== 'true' ? 'enabled' : 'disabled';
    const locked = !!username && shape['username-state'] !== 'editable' && shape['username-prefill'] === 'prefilled';
    if (!username) return result('username-count');
    if (!password) return result('password-count');
    if (!button) return result('submit-count');
    if (shape['username-disabled'] === 'true' && !locked || shape['password-disabled'] === 'true') return result('field-disabled');
    if (shape['submit-disabled'] === 'true') return result('submit-disabled');
    if (shape['action-same-origin'] !== 'true') return result('action-foreign');
    if (shape['target-own'] !== 'true') return result('target-foreign');
    return result('ready');
}
/** The sign-in page's facts over coverage-checked reads: when a read missed part of its match, only a
 * found stopping notice (challenge or refusal) is kept and every other fact reads `unknown`, so a
 * truncated page never shows the stable sign-in form (D1) or a notice-free page. */
export async function readCoveredLoginShape(read: DomRead, document: string, href: string): Promise<Record<string, string>> {
    const covered = coveredRead(read), shape = await readLoginShape(covered.read, document, href);
    if (!covered.partial()) return shape;
    const notice = shape['notice-class']!, stopping = notice === 'challenge' || refusalNotices.includes(notice);
    return Object.fromEntries(Object.keys(shape).map(key => [key, key === 'notice-class' && stopping ? notice : 'unknown']));
}
/** The sign-in form's credential targets for `credential.prepare` (the fill resolver of the
 * extension's providers/marriott/account-page.ts): the single password form's one text username,
 * one password and one "Sign in" submit. The fill runs in the ISOLATED world with the native setter,
 * then one click; a locked prefilled username is left untouched (no username target). */
export async function marriottCredentialTargets(read: DomRead, document: string): Promise<CommandParams['credential.prepare'] | null> {
    const forms = (await read({document, path: [{css: 'form'}], fields: ['node'], limit: 20})).rows;
    const found: CommandParams['credential.prepare'][] = [];
    for (const form of forms) {
        if (!form.node) continue;
        const inputs = (await read({document, root: form.node, path: [{css: 'input'}], fields: ['node', 'attributes', 'props', 'visible'], attributes: ['type'], props: ['disabled', 'readOnly'], limit: 50, maxText: 1})).rows.filter(row => row.visible !== false);
        const passwords = inputs.filter(row => attr(row, 'type') === 'password');
        if (!passwords.length) continue;
        const texts = inputs.filter(row => attr(row, 'type') === 'text');
        const submits = (await read({document, root: form.node, path: [{css: 'button[type="submit"],input[type="submit"]'}], fields: ['node', 'text', 'attributes', 'props', 'tag', 'visible'], attributes: ['aria-label'], props: ['value'], limit: 20, maxText: 200})).rows
            .filter(row => row.visible !== false && /^sign in$/i.test(norm(row.tag === 'input' ? String(row.props?.value ?? '') : norm(row.text) || attr(row, 'aria-label'))));
        if (passwords.length !== 1 || texts.length !== 1 || submits.length !== 1) return null;
        const locked = (texts[0]!.props?.disabled === true || texts[0]!.props?.readOnly === true) && (await textValues(read, document, form.node))[0] === true;
        found.push({document, targets: {...locked ? {} : {username: texts[0]!.node!}, password: passwords[0]!.node!, submit: submits[0]!.node!}, mode: 'native-set', submit: 'click', world: 'ISOLATED'});
    }
    return found.length === 1 ? found[0]! : null;
}
