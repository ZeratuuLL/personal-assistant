import { type MarriottFormShape, type MarriottLoginControls } from '../../recovery-protocol.js';
// `timeout`: the caller's page budget ran out before the fixed reads finished.
// A signed-out result also names which fixed read produced it (diagnostic only;
// every one of these remains signed-out exactly as before).
export const marriottSignedOutReasons = ['session-1-false', 'session-1-401', 'identity-401', 'session-2-false', 'session-2-401'] as const;
export type MarriottSignedOutReason = typeof marriottSignedOutReasons[number];
// v8: an `unavailable` result also names the fixed read in progress and one fixed
// failure class (diagnostic only; it stays unavailable exactly as before). No
// value, URL, header, identifier or body is carried.
export const marriottUnavailableReads = ['session-1', 'identity', 'session-2', 'digest'] as const;
// v10 adds the consumerID identity checks; `member-number` stays valid for older
// receipts but is no longer produced.
export const marriottUnavailableFailures = ['pin', 'response-url', 'http-4xx', 'http-5xx', 'http-other', 'mime', 'body-absent', 'declared-length', 'oversize', 'body-empty', 'json', 'shape', 'fetch-timeout', 'fetch-failed', 'authenticated-field', 'member-number', 'exception',
    'consumer-id', 'consumer-conflict', 'consumer-changed', 'identity-status', 'mem-state-unauthenticated'] as const;
export type MarriottUnavailableRead = typeof marriottUnavailableReads[number];
export type MarriottUnavailableFailure = typeof marriottUnavailableFailures[number];
// v9: the detail also carries the finite shape of the JSON bodies already read
// before the failure (`unobserved` for a read not reached or not JSON). The
// session classes follow the site's own session-data paths
// (`cacheData.data`/`data` `consumerID` and `AriesCommon.memState`); the identity
// class follows the site's own `status` check. No value, key name or length.
export const marriottConsumerClasses = ['absent', 'null', 'empty', 'string', 'number', 'other'] as const;
// The site's own memState values (`authenticated`, REMEMBERED_STATE, UNAUTHENTICATED).
export const marriottMemStateClasses = ['authenticated', 'remembered', 'unauthenticated', 'other', 'absent'] as const;
export const marriottIdentityStatusClasses = ['success', 'other', 'absent', 'unobserved'] as const;
export type MarriottConsumerClass = typeof marriottConsumerClasses[number];
export type MarriottMemStateClass = typeof marriottMemStateClasses[number];
export interface MarriottSessionShape {
    cacheConsumer: MarriottConsumerClass;
    dataConsumer: MarriottConsumerClass;
    cacheMemState: MarriottMemStateClass;
    dataMemState: MarriottMemStateClass;
}
export interface MarriottReadShape {
    session1: MarriottSessionShape | 'unobserved';
    identityStatus: typeof marriottIdentityStatusClasses[number];
    session2: MarriottSessionShape | 'unobserved';
}
export interface MarriottUnavailableDetail {
    read: MarriottUnavailableRead;
    failure: MarriottUnavailableFailure;
    shape: MarriottReadShape;
}
export interface MarriottAccountPageResult {
    state: 'ready' | 'signed-out' | 'access-denied' | 'unavailable' | 'context-changed' | 'timeout';
    candidate: string | null;
    reason?: MarriottSignedOutReason;
    failure?: MarriottUnavailableDetail;
}
const plain = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
function validSessionShape(value: unknown): boolean {
    if (value === 'unobserved')
        return true;
    return plain(value) && Object.keys(value).sort().join(',') === 'cacheConsumer,cacheMemState,dataConsumer,dataMemState' && [value.cacheConsumer, value.dataConsumer].every(entry => marriottConsumerClasses.includes(entry as MarriottConsumerClass)) && [value.cacheMemState, value.dataMemState].every(entry => marriottMemStateClasses.includes(entry as MarriottMemStateClass));
}
export function validMarriottReadShape(value: unknown): value is MarriottReadShape {
    return plain(value) && Object.keys(value).sort().join(',') === 'identityStatus,session1,session2' && validSessionShape(value.session1) && validSessionShape(value.session2) && marriottIdentityStatusClasses.includes(value.identityStatus as typeof marriottIdentityStatusClasses[number]);
}
export function validMarriottUnavailableDetail(value: unknown): value is MarriottUnavailableDetail {
    if (!plain(value))
        return false;
    return Object.keys(value).sort().join(',') === 'failure,read,shape' && marriottUnavailableReads.includes(value.read as MarriottUnavailableRead) && marriottUnavailableFailures.includes(value.failure as MarriottUnavailableFailure) && validMarriottReadShape(value.shape);
}
export function validMarriottAccountPageResult(value: unknown): value is MarriottAccountPageResult {
    if (!value || typeof value !== 'object' || Array.isArray(value))
        return false;
    const record = value as Record<string, unknown>, reason = Object.hasOwn(record, 'reason'), failure = Object.hasOwn(record, 'failure');
    if (Object.keys(record).sort().join(',') !== ['candidate', ...(failure ? ['failure'] : []), ...(reason ? ['reason'] : []), 'state'].join(',') || !['ready', 'signed-out', 'access-denied', 'unavailable', 'context-changed', 'timeout'].includes(String(record.state)))
        return false;
    if (reason && (record.state !== 'signed-out' || !marriottSignedOutReasons.includes(record.reason as MarriottSignedOutReason)))
        return false;
    if (failure && (record.state !== 'unavailable' || !validMarriottUnavailableDetail(record.failure)))
        return false;
    return record.state === 'ready' ? typeof record.candidate === 'string' && /^[a-f0-9]{64}$/.test(record.candidate) : record.candidate === null;
}
// Serialized alone into one pinned, owned Marriott document. It performs only
// the fixed same-origin reads: session, userDetails, session. The identity is the
// site's own customer identifier, `consumerID`, from both session reads:
// - each session read needs top-level `authenticated === true` (false is
//   signed-out) and must not report memState `unauthenticated` on either path;
// - `data.consumerID` is used, falling back to `cacheData.data.consumerID` only
//   when the first is absent; any present path must be a 1-64 character string
//   without control characters (never coerced or trimmed), and two present paths
//   must be equal;
// - the same identifier must appear in both session reads;
// - userDetails corroborates sign-in only: its `status` must be `success`
//   (case-insensitive), as the site's own signed-in check. Its member number is
//   not used.
// Raw bodies and the identifier remain in this page; only
// SHA-256(salt + NUL + consumerID) may cross the extension boundary.
// Every fetch is also bounded by `budgetMs` from the flow; exhausting that
// budget is `timeout`, while a fetch's own 20s limit stays `unavailable`.
export async function marriottAccountPage(href: string, salt: string, budgetMs: number): Promise<MarriottAccountPageResult> {
    const empty = (state: MarriottAccountPageResult['state']): MarriottAccountPageResult => ({ state, candidate: null });
    const allowedHref = (value: string) => { try {
        const url = new URL(value);
        return url.origin === 'https://www.marriott.com' && !url.username && !url.password && !url.search && !url.hash && (['/', '/default.mi'].includes(url.pathname) || /^\/[a-z]{2}[-_][a-z]{2}\/default\.mi$/i.test(url.pathname));
    }
    catch {
        return false;
    } };
    const pinned = () => allowedHref(href) && location.href === href;
    const sessionPath = '/mi/phoenix-gateway/session', identityPath = '/mi/phoenix-account-auth/v2/userDetails', maximumBytes = 65536, fixedReadTimeoutMs = 20000;
    if (!Number.isSafeInteger(budgetMs) || budgetMs < 1000 || budgetMs > 60000)
        return empty('context-changed');
    // Checked after every response is processed and after the digest, so a result
    // finishing past the budget is `timeout` (no candidate), never a late answer.
    const pageDeadline = Date.now() + budgetMs, expired = () => Date.now() >= pageDeadline;
    // An unavailable fixed read carries one fixed failure class (checks and their
    // order unchanged; the class only names which existing check failed).
    type Failure = MarriottUnavailableFailure;
    type FixedResult = {
        kind: 'json';
        body: Record<string, unknown>;
    } | {
        kind: 'unavailable';
        failure: Failure;
    } | {
        kind: 'signed-out' | 'access-denied' | 'timeout';
    };
    const unavailable = (failure: Failure): FixedResult => ({ kind: 'unavailable', failure });
    const read = async (path: string): Promise<FixedResult> => {
        if (!pinned())
            return unavailable('pin');
        const left = pageDeadline - Date.now();
        if (left <= 0)
            return { kind: 'timeout' };
        const budgetLimited = left < fixedReadTimeoutMs, controller = new AbortController(), timer = setTimeout(() => controller.abort(), Math.min(fixedReadTimeoutMs, left));
        let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
        try {
            const response = await fetch(path, { credentials: 'include', redirect: 'error', cache: 'no-store', signal: controller.signal });
            if (!pinned())
                return unavailable('pin');
            if (response.url !== location.origin + path)
                return unavailable('response-url');
            if (response.status === 401)
                return { kind: 'signed-out' };
            if (response.status === 403 || response.status === 429)
                return { kind: 'access-denied' };
            const mime = (response.headers.get('content-type') ?? '').split(';', 1)[0]!.trim().toLowerCase();
            if (response.status !== 200)
                return unavailable(response.status >= 400 && response.status < 500 ? 'http-4xx' : response.status >= 500 && response.status < 600 ? 'http-5xx' : 'http-other');
            if (!(mime === 'application/json' || mime.endsWith('+json')))
                return unavailable('mime');
            if (!response.body)
                return unavailable('body-absent');
            const declared = response.headers.get('content-length');
            if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > maximumBytes))
                return unavailable('declared-length');
            reader = response.body.getReader();
            const chunks: Uint8Array[] = [];
            let length = 0;
            while (true) {
                const part = await reader.read();
                if (part.done)
                    break;
                length += part.value.byteLength;
                if (length > maximumBytes) {
                    controller.abort();
                    void reader.cancel().catch(() => { });
                    return unavailable('oversize');
                }
                chunks.push(part.value);
            }
            if (length === 0)
                return unavailable('body-empty');
            const bytes = new Uint8Array(length);
            let offset = 0;
            for (const chunk of chunks) {
                bytes.set(chunk, offset);
                offset += chunk.byteLength;
            }
            let body: unknown;
            try {
                body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
            }
            catch {
                return unavailable('json');
            }
            if (!body || typeof body !== 'object' || Array.isArray(body))
                return unavailable('shape');
            return { kind: 'json', body: body as Record<string, unknown> };
        }
        catch {
            return budgetLimited && controller.signal.aborted ? { kind: 'timeout' } : unavailable(controller.signal.aborted ? 'fetch-timeout' : 'fetch-failed');
        }
        finally {
            clearTimeout(timer);
        }
    };
    // The fixed read in progress, for an unavailable answer (`digest` after the reads).
    let current: MarriottUnavailableRead = 'session-1';
    // v9 shape of bodies already read (classes only; values never leave this page).
    type Session = MarriottSessionShape;
    const field = (owner: unknown, path: string[]): unknown => { let value: unknown = owner; for (const key of path) {
        if (!value || typeof value !== 'object' || Array.isArray(value) || !Object.hasOwn(value, key))
            return undefined;
        value = (value as Record<string, unknown>)[key];
    } return value; };
    const consumer = (value: unknown): Session['cacheConsumer'] => value === undefined ? 'absent' : value === null ? 'null' : typeof value === 'string' ? value === '' ? 'empty' : value.length <= 64 && !/[\x00-\x1f\x7f]/.test(value) ? 'string' : 'other' : typeof value === 'number' ? 'number' : 'other';
    const memState = (value: unknown): Session['cacheMemState'] => value === undefined ? 'absent' : value === 'authenticated' || value === 'remembered' || value === 'unauthenticated' ? value : 'other';
    // v10 identity: one present-path-validated consumerID per session read.
    const validId = (value: unknown): value is string => typeof value === 'string' && value.length >= 1 && value.length <= 64 && !/[\x00-\x1f\x7f]/.test(value);
    const contradiction = (body: Record<string, unknown>) => field(body, ['data', 'AriesCommon', 'memState']) === 'unauthenticated' || field(body, ['cacheData', 'data', 'AriesCommon', 'memState']) === 'unauthenticated';
    const consumerId = (body: Record<string, unknown>): {
        id: string;
    } | {
        failure: 'consumer-id' | 'consumer-conflict';
    } => {
        const primary = field(body, ['data', 'consumerID']), fallback = field(body, ['cacheData', 'data', 'consumerID']);
        if (primary !== undefined && !validId(primary) || fallback !== undefined && !validId(fallback))
            return { failure: 'consumer-id' };
        if (primary !== undefined && fallback !== undefined && primary !== fallback)
            return { failure: 'consumer-conflict' };
        const id = primary ?? fallback;
        return validId(id) ? { id } : { failure: 'consumer-id' };
    };
    const session = (body: Record<string, unknown>): Session => ({ cacheConsumer: consumer(field(body, ['cacheData', 'data', 'consumerID'])), dataConsumer: consumer(field(body, ['data', 'consumerID'])), cacheMemState: memState(field(body, ['cacheData', 'data', 'AriesCommon', 'memState'])), dataMemState: memState(field(body, ['data', 'AriesCommon', 'memState'])) });
    const shape: MarriottReadShape = { session1: 'unobserved', identityStatus: 'unobserved', session2: 'unobserved' };
    const lost = (failure: Failure): MarriottAccountPageResult => ({ state: 'unavailable', candidate: null, failure: { read: current, failure, shape: { ...shape } } });
    const settled = (value: FixedResult): MarriottAccountPageResult => value.kind === 'unavailable' ? lost(value.failure) : empty(value.kind as 'access-denied' | 'timeout');
    try {
        if (!pinned() || !/^[a-f0-9]{64}$/.test(salt))
            return empty('context-changed');
        // A signed-out answer carries the fixed read that produced it (values repeated
        // literally: this function is serialized alone).
        const out = (reason: 'session-1-false' | 'session-1-401' | 'identity-401' | 'session-2-false' | 'session-2-401'): MarriottAccountPageResult => ({ state: 'signed-out', candidate: null, reason });
        const first = await read(sessionPath);
        if (!pinned())
            return empty('context-changed');
        if (expired())
            return empty('timeout');
        if (first.kind === 'signed-out')
            return out('session-1-401');
        if (first.kind !== 'json')
            return settled(first);
        shape.session1 = session(first.body);
        if (first.body.authenticated === false)
            return out('session-1-false');
        if (first.body.authenticated !== true)
            return lost('authenticated-field');
        if (contradiction(first.body))
            return lost('mem-state-unauthenticated');
        const firstId = consumerId(first.body);
        if ('failure' in firstId)
            return lost(firstId.failure);
        current = 'identity';
        const identity = await read(identityPath);
        if (!pinned())
            return empty('context-changed');
        if (expired())
            return empty('timeout');
        if (identity.kind === 'signed-out')
            return out('identity-401');
        if (identity.kind !== 'json')
            return settled(identity);
        {
            const status = field(identity.body, ['status']);
            shape.identityStatus = status === undefined ? 'absent' : typeof status === 'string' && status.toLowerCase() === 'success' ? 'success' : 'other';
        }
        if (shape.identityStatus !== 'success')
            return lost('identity-status');
        current = 'session-2';
        const second = await read(sessionPath);
        if (!pinned())
            return empty('context-changed');
        if (expired())
            return empty('timeout');
        if (second.kind === 'signed-out')
            return out('session-2-401');
        if (second.kind !== 'json')
            return settled(second);
        shape.session2 = session(second.body);
        if (second.body.authenticated === false)
            return out('session-2-false');
        if (second.body.authenticated !== true)
            return lost('authenticated-field');
        if (contradiction(second.body))
            return lost('mem-state-unauthenticated');
        const secondId = consumerId(second.body);
        if ('failure' in secondId)
            return lost(secondId.failure);
        if (secondId.id !== firstId.id)
            return lost('consumer-changed');
        current = 'digest';
        const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(salt + '\0' + firstId.id));
        if (!pinned())
            return empty('context-changed');
        if (expired())
            return empty('timeout');
        return { state: 'ready', candidate: [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('') };
    }
    catch {
        return lost('exception');
    }
}
// `submit-unavailable`: both fields were filled but the site never enabled the
// same button within the wait; nothing was clicked and the fields were cleared.
// `filled` (N4 `fill` only): both values were written, the same button is enabled
// and the fill is held for one `submit`; `cleared` (N4 `clear`): any held fill is gone.
export type MarriottRecoveryPageState = 'ready' | 'filled' | 'cleared' | 'submitted' | 'submit-unavailable' | 'challenge' | 'credential-rejected' | 'access-denied' | 'unknown-page';
// Serialized into one pinned, owned Marriott sign-in document. Credential
// values stay inside this invocation. Only fields this invocation wrote are
// cleared on a non-submit path; inspect and refused fills leave the page's own
// values and events untouched. The credential argument is always scrubbed.
// v4: readiness is structural. A disabled "Sign In" button does not block
// inspect or the fill; after both values match, the page's own enabling of the
// same button is awaited for at most 1500ms, then exactly one click or none.
// `expiry` (fill-submit, fill and submit) is the caller's absolute submission
// deadline in epoch ms. It is checked before and after every write, on every poll
// and immediately before the click, so a late-running script can never click.
// N4 splits `fill-submit` around the MAIN-world pre-click control read: `fill`
// performs the same writes and enable wait and holds the captured controls (node
// references and the locked state only, never a value it wrote) in this extension's
// ISOLATED world under `key`; one `submit` with the same credential, expiry and key
// rechecks everything and clicks at most once; `clear` (no credential) drops the
// hold and clears what the fill wrote. A hold is single-use and bound to its
// document and its expiry, which a later call cannot renew.
export function marriottRecoveryPage(href: string, action: 'shape'): Promise<MarriottFormShape>;
export function marriottRecoveryPage(href: string, action: 'inspect' | 'fill-submit' | 'fill' | 'submit' | 'clear', credential?: { username: string; password: string } | null, expiry?: number, key?: string): Promise<MarriottRecoveryPageState>;
export async function marriottRecoveryPage(href: string, action: 'inspect' | 'fill-submit' | 'fill' | 'submit' | 'clear' | 'shape', credential?: {
    username: string;
    password: string;
} | null, expiry?: number, key?: string): Promise<MarriottRecoveryPageState | MarriottFormShape> {
    let submitted = false, held = false;
    let touched: HTMLInputElement[] = [];
    const capturedDocument = document;
    const visible = (element: Element) => element.isConnected && element.getClientRects().length > 0 && getComputedStyle(element).visibility !== 'hidden';
    const trusted = () => { try {
        const url = new URL(href);
        return (action === 'shape' || document === capturedDocument) && window === window.top && location.href === href && url.origin === 'https://www.marriott.com' && url.pathname === '/sign-in.mi' && !url.username && !url.password && !url.search && !url.hash;
    }
    catch {
        return false;
    } };
    const normalize = (value: string) => (value ?? '').replace(/\s+/g, ' ').trim();
    const visibleForms = () => [...document.querySelectorAll<HTMLFormElement>('form')].filter(form => visible(form) && [...form.querySelectorAll('input[type="password"]')].some(visible));
    const notices = () => [...document.querySelectorAll('h1,h2,[role="alert"]')].filter(visible).map(element => normalize(element.textContent ?? ''));
    // Shape is a second, read-only observation with its distinct diagnostic policy.
    // It deliberately differs from action readiness for disabled submits and targets.
    if (action === 'shape') {
        const shape: MarriottFormShape = { reason: 'untrusted', forms: 'none', usernameText: 'none', usernameEmail: 'none', usernameOther: 'none', passwords: 'none', submits: 'none', signInSubmits: 'none', usernameDisabled: false, passwordDisabled: false, submitDisabled: false, actionSameOrigin: false, targetOwn: false };
        const count = (value: number) => value === 0 ? 'none' as const : value === 1 ? 'one' as const : 'many' as const;
        try {
            if (!trusted())
                return shape;
            const messages = notices();
            if (messages.some(value => /^(?:Access Denied|Forbidden|Request (?:was )?(?:blocked|rejected))(?:[.!:]|$)/i.test(value) || /^(?:enter (?:your |the )?(?:verification|security) code|verify your identity|security check|verify (?:that )?you are human)(?:[.!:]|$)/i.test(value) || /(?:incorrect|invalid).*(?:email|member number|password)|(?:email|member number|password).*(?:incorrect|invalid)|we (?:don.t|do not) recognize/i.test(value)) ||
                [...document.querySelectorAll('input[autocomplete="one-time-code"],iframe[title*="challenge" i],iframe[title*="captcha" i]')].some(visible))
                return { ...shape, reason: 'notice' };
            const forms = visibleForms();
            shape.forms = count(forms.length);
            if (forms.length !== 1)
                return { ...shape, reason: forms.length === 0 ? 'forms-none' : 'forms-many' };
            const form = forms[0]!, inputs = [...form.querySelectorAll<HTMLInputElement>('input')].filter(visible);
            const texts = inputs.filter(input => input.matches('input[type="text"]')), emails = inputs.filter(input => input.type === 'email');
            const others = inputs.filter(input => !input.matches('input[type="text"]') && !['email', 'password', 'hidden', 'submit', 'button', 'checkbox', 'radio', 'image', 'reset', 'file'].includes(input.type));
            const passwords = [...form.querySelectorAll<HTMLInputElement>('input[type="password"]')].filter(visible);
            const submits = [...form.querySelectorAll<HTMLElement>('button[type="submit"],input[type="submit"]')].filter(visible);
            const signIn = submits.filter(element => /^sign in$/i.test(normalize(element instanceof HTMLInputElement ? element.value : element.textContent ?? '')));
            Object.assign(shape, { usernameText: count(texts.length), usernameEmail: count(emails.length), usernameOther: count(others.length), passwords: count(passwords.length), submits: count(submits.length), signInSubmits: count(signIn.length) });
            const sameOrigin = (raw: string | null) => { try {
                return new URL(raw || location.href, document.baseURI).origin === 'https://www.marriott.com';
            }
            catch {
                return false;
            } };
            const ownTarget = (raw: string | null) => !raw || raw === '_self';
            const username = texts.length === 1 ? texts[0]! : undefined, password = passwords.length === 1 ? passwords[0]! : undefined, button = signIn.length === 1 ? signIn[0]! : undefined;
            shape.usernameDisabled = !!username && (username.disabled || username.readOnly || username.matches(':disabled'));
            shape.passwordDisabled = !!password && (password.disabled || password.readOnly || password.matches(':disabled'));
            shape.submitDisabled = !!button && button.matches(':disabled');
            shape.actionSameOrigin = sameOrigin(form.getAttribute('action')) && (!button || sameOrigin(button.getAttribute('formaction') || form.getAttribute('action')));
            shape.targetOwn = ownTarget(form.getAttribute('target')) && (!button || ownTarget(button.getAttribute('formtarget')));
            if (!username)
                return { ...shape, reason: 'username-count' };
            if (!password)
                return { ...shape, reason: 'password-count' };
            if (!button)
                return { ...shape, reason: 'submit-count' };
            if (!username.isConnected || !password.isConnected || !button.isConnected || username.form !== form || password.form !== form || (button as HTMLButtonElement).form !== form)
                return { ...shape, reason: 'detached' };
            if (shape.usernameDisabled || shape.passwordDisabled)
                return { ...shape, reason: 'field-disabled' };
            if (shape.submitDisabled)
                return { ...shape, reason: 'submit-disabled' };
            if (!shape.actionSameOrigin)
                return { ...shape, reason: 'action-foreign' };
            if (!shape.targetOwn)
                return { ...shape, reason: 'target-foreign' };
            return { ...shape, reason: 'ready' };
        }
        catch {
            return { ...shape, reason: 'read-failed' };
        }
    }
    const set = (input: HTMLInputElement, value: string) => { const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set; if (!setter)
        throw Error(); Reflect.apply(setter, input, [value]); input.dispatchEvent(new Event('input', { bubbles: true })); input.dispatchEvent(new Event('change', { bubbles: true })); };
    const pageState = (): 'challenge' | 'credential-rejected' | 'access-denied' | null => {
        const messages = notices();
        if (messages.some(value => /^(?:Access Denied|Forbidden|Request (?:was )?(?:blocked|rejected))(?:[.!:]|$)/i.test(value)))
            return 'access-denied';
        if ([...document.querySelectorAll('input[autocomplete="one-time-code"],iframe[title*="challenge" i],iframe[title*="captcha" i]')].some(visible) || messages.some(value => /^(?:enter (?:your |the )?(?:verification|security) code|verify your identity|security check|verify (?:that )?you are human)(?:[.!:]|$)/i.test(value)))
            return 'challenge';
        if (messages.some(value => /(?:incorrect|invalid).*(?:email|member number|password)|(?:email|member number|password).*(?:incorrect|invalid)|we (?:don.t|do not) recognize/i.test(value)))
            return 'credential-rejected';
        return null;
    };
    type Controls = {
        form: HTMLFormElement;
        username: HTMLInputElement;
        password: HTMLInputElement;
        button: HTMLElement;
    };
    type Captured = Controls & {
        action: string;
        target: string;
        locked: boolean;
        // The locked value, compared only within one invocation; a hold never keeps it.
        lockedValue?: string;
    };
    type Hold = {
        document: Document;
        expiry: number;
        captured: Captured;
        touched: HTMLInputElement[];
        // A locked field's continuity without its raw value: a fresh per-hold salt and
        // SHA-256(salt + NUL + value), both dropped with the single-use hold.
        lockedSalt?: string;
        lockedDigest?: string;
    };
    // N4 holds live only in this extension's ISOLATED world, never on the page.
    const scope = globalThis as typeof globalThis & {
        __hotelMarriottFillV1?: Map<string, Hold>;
    };
    const holdKey = typeof key === 'string' && /^[a-f0-9]{32}$/.test(key) ? key : null;
    const digest = async (salt: string, value: string) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(salt + '\0' + value)))].map(byte => byte.toString(16).padStart(2, '0')).join('');
    const take = (): Hold | undefined => { if (!holdKey)
        return undefined; const hold = scope.__hotelMarriottFillV1?.get(holdKey); scope.__hotelMarriottFillV1?.delete(holdKey); return hold; };
    try {
        if (action === 'clear') {
            // Cleanup carries no credential and may run after expiry: it never fills or clicks.
            const hold = take();
            if (hold && hold.document === document)
                touched = hold.touched;
            return 'cleared';
        }
        const validCredential = !!credential && typeof credential.username === 'string' && credential.username.length >= 1 && credential.username.length <= 1024 && typeof credential.password === 'string' && credential.password.length >= 1 && credential.password.length <= 4096;
        // The shared absolute expiry: absent, invalid, past or implausibly far is
        // refused before any write. Every later step re-checks it.
        const validExpiry = typeof expiry === 'number' && Number.isSafeInteger(expiry) && expiry > Date.now() && expiry - Date.now() <= 4000;
        // A submit consumes its hold first, so it is single-use whatever happens next.
        const hold = action === 'submit' ? take() : undefined;
        if (hold && hold.document === document)
            touched = hold.touched;
        if (!trusted())
            return 'unknown-page';
        // Resolved from scratch each time: exactly one visible password form with one
        // visible text username, one password and one exact "Sign In" submit.
        const resolve = (): Controls | null => {
            const forms = visibleForms();
            if (forms.length !== 1)
                return null;
            const form = forms[0]!, texts = [...form.querySelectorAll<HTMLInputElement>('input[type="text"]')].filter(visible), passwords = [...form.querySelectorAll<HTMLInputElement>('input[type="password"]')].filter(visible), buttons = [...form.querySelectorAll<HTMLElement>('button[type="submit"],input[type="submit"]')].filter(element => visible(element) && /^sign in$/i.test((element instanceof HTMLInputElement ? element.value : (element.innerText || element.getAttribute('aria-label') || element.textContent) ?? '').replace(/\s+/g, ' ').trim()));
            return texts.length === 1 && passwords.length === 1 && buttons.length === 1 ? { form, username: texts[0]!, password: passwords[0]!, button: buttons[0]! } : null;
        };
        // The effective submission (button formaction over form action; empty means
        // the document URL), resolved against the current base URI, and the effective
        // target (button formtarget, then form target, then an inherited <base target>).
        // Never returned or logged.
        const effective = (controls: Controls): {
            action: string;
            target: string;
        } | null => {
            try {
                const { form, button } = controls, override = button.getAttribute('formaction'), raw = override !== null ? override : form.getAttribute('action');
                const url = new URL(raw || location.href, document.baseURI);
                if (url.origin !== 'https://www.marriott.com')
                    return null;
                const base = [...document.querySelectorAll('base[target]')][0], target = (button.getAttribute('formtarget') ?? form.getAttribute('target') ?? base?.getAttribute('target') ?? '').toLowerCase();
                return target === '' || target === '_self' ? { action: url.href, target: '_self' } : null;
            }
            catch {
                return null;
            }
        };
        const editable = (input: HTMLInputElement) => !input.disabled && !input.readOnly && !input.matches(':disabled');
        // Observed live: a remembered Marriott account shows its member number prefilled in a
        // locked field; only the password is entered. The final account proof still decides.
        const remembered = (input: HTMLInputElement) => !editable(input) && input.value.length > 0;
        // Structural safety only, never submit readiness: same document and route, no
        // notice, the freshly resolved unique controls are the captured nodes, both
        // fields editable (including fieldset inheritance), and the effective action and
        // own target exactly equal to those captured at the start.
        const structural = (captured: Captured) => {
            if (!trusted() || pageState())
                return false;
            const current = resolve();
            if (!current || current.form !== captured.form || current.username !== captured.username || current.password !== captured.password || current.button !== captured.button)
                return false;
            const { form, username, password, button } = captured, now = effective(captured);
            return username.form === form && password.form === form && (button as HTMLButtonElement).form === form && (captured.locked ? remembered(username) && (captured.lockedValue === undefined || username.value === captured.lockedValue) : editable(username)) && editable(password) && !!now && now.action === captured.action && now.target === captured.target;
        };
        const enabled = (button: HTMLElement) => !button.matches(':disabled') && button.getAttribute('aria-disabled') !== 'true';
        // matches-fill: the password (and an unlocked username) still equal what was written.
        const filled = (captured: Captured) => (captured.locked || captured.username.value === credential!.username) && captured.password.value === credential!.password;
        // Immediately before the single click, everything is checked once more, and
        // the deadline again after that (possibly slow) final structural read.
        const click = (captured: Captured, deadline: number): MarriottRecoveryPageState => {
            if (Date.now() >= deadline)
                return 'submit-unavailable';
            if (!structural(captured) || !filled(captured) || !enabled(captured.button))
                return pageState() ?? 'unknown-page';
            if (Date.now() >= deadline)
                return 'submit-unavailable';
            submitted = true;
            HTMLElement.prototype.click.call(captured.button);
            return 'submitted';
        };
        if (action === 'submit') {
            if (!hold || hold.document !== document || !validCredential || hold.expiry !== expiry)
                return 'unknown-page';
            // Past the hold's own expiry nothing is clicked.
            if (!validExpiry)
                return 'submit-unavailable';
            // The locked value is read once here and compared, via the hold's salted digest, with
            // the value at the fill; the click's structural check then requires that same value.
            const captured: Captured = { ...hold.captured };
            if (captured.locked) {
                const current = captured.username.value;
                if (!hold.lockedSalt || !hold.lockedDigest || await digest(hold.lockedSalt, current) !== hold.lockedDigest)
                    return 'unknown-page';
                captured.lockedValue = current;
            }
            return click(captured, expiry!);
        }
        const state = pageState();
        if (state)
            return state;
        const resolved = resolve(), initial = resolved && effective(resolved);
        if (!resolved || !initial)
            return 'unknown-page';
        const locked = remembered(resolved.username);
        const captured: Captured = { ...resolved, ...initial, locked, lockedValue: locked ? resolved.username.value : '' };
        if (!structural(captured))
            return 'unknown-page';
        if (action === 'inspect')
            return 'ready';
        if (action !== 'fill-submit' && action !== 'fill' || !validCredential || !validExpiry || action === 'fill' && !holdKey)
            return 'unknown-page';
        const end = expiry!, live = () => Date.now() < end;
        const { username, password, button } = captured;
        // Mark before writing so a write that throws part-way is still cleaned up.
        if (!live())
            return 'unknown-page';
        if (!locked) {
            touched.push(username);
            set(username, credential!.username);
            if (!live())
                return 'submit-unavailable';
            if (!structural(captured) || username.value !== credential!.username)
                return pageState() ?? 'unknown-page';
        }
        if (!live())
            return 'submit-unavailable';
        touched.push(password);
        set(password, credential!.password);
        if (!live())
            return 'submit-unavailable';
        if (!structural(captured) || !filled(captured))
            return pageState() ?? 'unknown-page';
        // Bounded wait for the site to enable the same button: min(1500ms, expiry).
        // The deadline is checked before readiness on every poll.
        const deadline = Math.min(Date.now() + 1500, end);
        for (;;) {
            if (Date.now() >= deadline)
                return 'submit-unavailable';
            if (!structural(captured) || !filled(captured))
                return pageState() ?? 'unknown-page';
            if (enabled(button))
                break;
            await new Promise<void>(resolve => setTimeout(resolve, Math.max(1, Math.min(100, deadline - Date.now()))));
        }
        if (action === 'fill') {
            if (Date.now() >= deadline)
                return 'submit-unavailable';
            if (!structural(captured) || !filled(captured) || !enabled(button))
                return pageState() ?? 'unknown-page';
            const holds = scope.__hotelMarriottFillV1 ??= new Map<string, Hold>();
            // The hold keeps node references and booleans only, plus a per-hold salted digest of a
            // locked value (never the raw value).
            const { lockedValue, ...kept } = captured;
            const lockedSalt = locked ? [...crypto.getRandomValues(new Uint8Array(16))].map(byte => byte.toString(16).padStart(2, '0')).join('') : undefined;
            const lockedDigest = locked ? await digest(lockedSalt!, lockedValue!) : undefined;
            if (Date.now() >= deadline)
                return 'submit-unavailable';
            if (!structural(captured) || !filled(captured) || !enabled(button))
                return pageState() ?? 'unknown-page';
            holds.set(holdKey!, { document, expiry: end, captured: kept, touched, ...(locked ? { lockedSalt, lockedDigest } : {}) });
            held = true;
            return 'filled';
        }
        return click(captured, deadline);
    }
    catch {
        return 'unknown-page';
    }
    finally {
        if (!submitted && !held)
            for (const input of touched) {
                try {
                    if (input.isConnected)
                        set(input, '');
                }
                catch { }
            }
        if (credential) {
            credential.username = '';
            credential.password = '';
        }
    }
}
// N1a: serialized alone into the owned Marriott sign-in document, MAIN world,
// synchronously and read-only. It resolves the same controls as the fill (one
// visible password form, one visible text username, one password) and compares
// the site's rendered React props with the DOM, privately: only the closed classes
// leave. No value is retained, written, dispatched or returned. Absent internals
// are `unknown`, never "unhydrated"; the result never authenticates anything.
export function marriottLoginControlsPage(href: string): MarriottLoginControls {
    const unknown: MarriottLoginControls = { usernameHandler: 'unknown', usernameValue: 'unknown', passwordHandler: 'unknown', passwordValue: 'unknown' };
    try {
        const url = new URL(href);
        if (window !== window.top || location.href !== href || url.origin !== 'https://www.marriott.com' || url.pathname !== '/sign-in.mi' || url.username || url.password || url.search || url.hash)
            return unknown;
        const visible = (element: Element) => element.isConnected && element.getClientRects().length > 0 && getComputedStyle(element).visibility !== 'hidden';
        const forms = [...document.querySelectorAll<HTMLFormElement>('form')].filter(form => visible(form) && [...form.querySelectorAll('input[type="password"]')].some(visible));
        if (forms.length !== 1)
            return unknown;
        const texts = [...forms[0]!.querySelectorAll<HTMLInputElement>('input[type="text"]')].filter(visible), passwords = [...forms[0]!.querySelectorAll<HTMLInputElement>('input[type="password"]')].filter(visible);
        const native = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.get!;
        const props = (input: HTMLInputElement): Record<string, unknown> | undefined => {
            for (const key of Object.keys(input))
                if (key.startsWith('__reactProps$') || key.startsWith('__reactEventHandlers$')) {
                    const value = (input as unknown as Record<string, unknown>)[key];
                    return value && typeof value === 'object' ? value as Record<string, unknown> : undefined;
                }
            return undefined;
        };
        const classify = (input: HTMLInputElement | undefined): [MarriottLoginControls['usernameHandler'], MarriottLoginControls['usernameValue']] => {
            const own = input && props(input);
            if (!input || !own)
                return ['unknown', 'unknown'];
            const handler = typeof own.onChange === 'function' || typeof own.onInput === 'function' ? 'present' : 'absent';
            if (!Object.hasOwn(own, 'value'))
                return [handler, 'uncontrolled'];
            const rendered = own.value;
            return [handler, (typeof rendered === 'string' || typeof rendered === 'number') && String(rendered) === native.call(input) ? 'equal' : 'different'];
        };
        const [usernameHandler, usernameValue] = classify(texts.length === 1 ? texts[0] : undefined), [passwordHandler, passwordValue] = classify(passwords.length === 1 ? passwords[0] : undefined);
        return { usernameHandler, usernameValue, passwordHandler, passwordValue };
    }
    catch {
        return unknown;
    }
}
// N4: the one call site of the MAIN-world control read, used by the sealed Marriott
// submission (connector/credentials/submission.ts) between the held fill and the single
// click. A confirmed `different` controlled value prevents the click; `unknown` does not.
export const marriottLoginControlsInjection = (href: string) => ({ world: 'MAIN' as const, func: marriottLoginControlsPage, args: [href] as [string] });
