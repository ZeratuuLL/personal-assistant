/** The airline sign-in orchestration on the new build. It runs the same account state machine as
 * legacy installations (extension-runtime/account-flow.ts `runAccountFlowTracked`), but its driver
 * drives the page only through browser-primitives: the source's `AirlineAccountAdapter` supplies
 * every source-specific decision, `PrimitiveAccountTab` owns the tab, and credentials go through
 * the signed worker (`CredentialEntries`). The harness never holds the secret or the identifier.
 *
 * Selection is by installation capability: an installation advertising `browser-primitives.v1`
 * runs this path; any other keeps `performAccount` over its legacy port. Neither path ever sends
 * the other's commands. */
import {createHash, randomBytes} from 'node:crypto';
import {PrimitiveError, type PrimitiveClient} from '../../../browser-extension/src/primitives/client.js';
import {primitiveCapability, type Placement} from '../../../browser-extension/src/primitives/wire.js';
import type {AccountCheck, AccountDiagnostic, AccountFailure, AccountProof, AccountRecoveryMetadata, AccountRequest, PageState} from '../../../flight-transport/src/account-protocol.js';
import {newId, type Id} from '../../../flight-transport/src/wire.js';
import {createFence, type Fence, type PasswordSide, type Unavailable} from '../../../password-extension/src/local/index.js';
import {AccountTabError, pause, requestCancelled} from '../extension-runtime/account-tabs.js';
import {diagnoseAccount, humanLoginWindowMs, signInHandoffCapMs, recoveryMetadata, recoveryProgress, restoreReadMs, runAccountFlowTracked, waitForHumanVerification, type AccountDriver, type ObservedIdentity} from '../extension-runtime/account-flow.js';
import type {AccountOutcome} from '../extension-runtime/account-result.js';
import type {ProofOutcome} from '../extension-runtime/port.js';
import {AssociationRefusal, observeAssociation, type AssociationInput, type AssociationProof} from '../extension-runtime/associate-account.js';
import {CredentialEntries, preDispatchRefusal, type CredentialChannel, type EntryOutcome, type PasswordExtensionEntry} from './credential-entry.js';
import {SignInWatch} from './evidence.js';
import {holdSavedLogin, releaseSavedLogin, savedLoginHold} from './saved-login.js';
import {profiles} from '../profile.js';
import {PrimitiveAccountTab} from './primitive-tab.js';
import {flightTrace} from '../flight-trace.js';
import {frontTurns, type FrontTurn} from '../../../domain_api/front-turn.js';
import {signInNotice, signInNoticeDeadline} from '../extension-runtime/sign-in-notice.js';
import {sameDigest, type PrimitiveClass, type AirlineAccountAdapter, type BoundPage, type CredentialStep, type IdentityObservation, type SignInPage, type SubmissionOutcome} from './sign-in.js';

/** Which account path an installation runs. */
export const accountPath = (capabilities: readonly string[]): 'primitive' | 'legacy' => capabilities.includes(primitiveCapability) ? 'primitive' : 'legacy';

/** A recovery on the new build carries no credential: the signed worker supplies it per entry. */
type Recover = Extract<AccountRequest, {action: 'recover'}>;
export type PrimitiveAccountRequest = Exclude<AccountRequest, {action: 'recover'}> | Omit<Recover, 'credential'>;
/** How the flow reaches the password extension on a site that is switched on. */
export interface PasswordExtensionRoute {
    /** Never throws. The flow opens it once, inside its lane, and closes it before it returns. */
    open(signal: AbortSignal): Promise<PasswordSide | Unavailable>;
    channel(side: PasswordSide, fence: Fence): CredentialChannel;
}
export interface PrimitiveAccountOptions {
    /** Names the operation for the signed worker's offer. */
    operation: string;
    /** Ask for a new proof of the account (a recovery without a saved binding). */
    bind?: boolean;
    /** The person-facing readiness notice; without it the flow never hands off. */
    onVerificationReady?: () => void;
    placement?: Placement;
    /** The site is switched on: a recovery enters through this and is given no `channel`. */
    password?: PasswordExtensionRoute;
}

/** Alaska's account check window. Live L1 (c-e5c080295df81adf): the identity data said "no user"
 * 289 ms after the search page loaded while the everyday Chrome was signed in, and that one read
 * was taken as signed out. */
export const alaskaIdentityCheck = {windowMs: 10_000, cadenceMs: 3_000, retryMs: 400};
const signInForms: readonly SignInPage[] = ['identifier', 'password', 'credentials'];
/** Alaska's account check over one fixed window. `read` is one identity read, in which
 * 'signed-out' means only that the data explicitly names no user; `recognize` is the page.
 * - A null is re-read at the cadence; a later identity ends the check with it.
 * - Signed out needs affirmative evidence: a recognized sign-in form after a null read, or an
 *   explicit null on every read of the window with a login-entry page (a "Sign in" control, no
 *   "Sign out") at the end. After any unavailable read, or on any other page, the check stays
 *   unconfirmed ('unavailable').
 * - Missing or changed data is re-read once after `retryMs`, then is 'unavailable'.
 * - A read or recognition still running at the end of the window decides nothing: the check is
 *   unconfirmed at the deadline.
 * Neither re-read extends the window. */
export async function confirmAlaskaIdentity(read: () => Promise<IdentityObservation>, recognize: () => Promise<SignInPage>,
    wait: (ms: number) => Promise<void>): Promise<IdentityObservation> {
    const {windowMs, cadenceMs, retryMs} = alaskaIdentityCheck, end = Date.now() + windowMs;
    let retried = false, reads = 0, nulls = 0;
    const done = (observation: IdentityObservation, cause: string) => {
        flightTrace('sign-in', 'alaska-identity-check', 'point', {source: 'alaska', cause, counts: {reads, nulls, retries: retried ? 1 : 0}});
        return observation;
    };
    /** `work`'s result, or undefined when the window ends first (its later result is ignored). */
    const within = async <T>(work: Promise<T>): Promise<T | undefined> => {
        work.catch(() => {});
        let timer: ReturnType<typeof setTimeout> | undefined;
        const late = new Promise<undefined>(resolve => { timer = setTimeout(resolve, Math.max(0, end - Date.now()), undefined); });
        try { return await Promise.race([work, late]); } finally { clearTimeout(timer); }
    };
    for (;;) {
        const started = Date.now(); reads++;
        const observed = await within(read());
        if (!observed) return done({state: 'unavailable'}, 'deadline');
        if (observed.state === 'authenticated') return done(observed, 'authenticated');
        if (observed.state === 'unavailable') {
            if (retried || Date.now() + retryMs >= end) return done(observed, 'unavailable');
            retried = true; await wait(retryMs); continue;
        }
        nulls++;
        const page = await within(recognize());
        if (page === undefined) return done({state: 'unavailable'}, 'deadline');
        if (signInForms.includes(page)) return done({state: 'signed-out'}, 'sign-in-form');
        const next = started + cadenceMs;
        if (next >= end) {
            if (nulls !== reads) return done({state: 'unavailable'}, 'no-user-after-unavailable');
            return page === 'login-entry' ? done({state: 'signed-out'}, 'login-entry') : done({state: 'unavailable'}, 'no-user-unconfirmed');
        }
        await wait(Math.max(0, next - Date.now()));
    }
}

const hex = () => randomBytes(32).toString('hex');
const failureOf = (error: unknown): AccountFailure => error instanceof AccountTabError ? error.reason : 'injection-failed';

/** One account request over one grant and one owned tab, closed at every ending. */
export async function performPrimitiveAccount(request: PrimitiveAccountRequest, client: PrimitiveClient, adapter: AirlineAccountAdapter,
    channel: CredentialChannel | undefined, signal: AbortSignal, options: PrimitiveAccountOptions): Promise<AccountOutcome | AccountCheck | AccountDiagnostic> {
    if (adapter.source !== request.source || client.source !== request.source) throw new AccountTabError('contract-unobserved');
    const routed = request.action === 'recover' && request.humanPolicy !== undefined, progress = recoveryProgress();
    const failed = (status: AccountFailure): AccountOutcome | AccountDiagnostic => request.action === 'diagnose'
        ? {lastPageState: 'unobserved', readyOutcome: 'failed', failureCause: status, formShape: null, observation: null}
        : {status, stage: 'browser', passwordAttempted: routed ? progress.passwordAttempted : false, lastPageState: 'unobserved', ...(routed ? recoveryMetadata(progress) : {})};
    let result: AccountOutcome | AccountDiagnostic, grant: Awaited<ReturnType<PrimitiveClient['open']>> | undefined;
    const owned: {tab?: PrimitiveAccountTab; uncertain?: boolean} = {};
    let cleanup: AccountRecoveryMetadata['cleanup'] = 'unknown';
    // A front turn the driver still holds at the end (Delta's shown saved submit) is given back.
    const turns: {release?: () => Promise<void>} = {};
    // A typed pre-dispatch refusal from the channel ends the flow at once, like a cancellation, so
    // no person is asked; after cleanup the caller receives the refusal itself.
    const run = new AbortController(), stop = () => run.abort();
    signal.addEventListener('abort', stop, {once: true});
    if (signal.aborted) run.abort();
    let refusal: unknown;
    // A human-only recovery has no credential channel and no credential grant: the person signs in.
    const humanOnly = request.action === 'recover' && request.humanPolicy === 'human-only';
    const entry: CredentialChannel | undefined = !humanOnly && channel ? {
        enter: async (entryRequest, entrySignal) => {
            try { return await channel.enter(entryRequest, entrySignal); }
            catch (error) { if (preDispatchRefusal(error)) { refusal = error; run.abort(); } throw error; }
        },
    } : undefined;
    // The password extension's side. It starts to connect with the flow, so that an entry seldom waits for
    // it. The fence is on the one grant that everything below uses.
    const password = humanOnly ? undefined : options.password, ended = new AbortController();
    let side: Promise<PasswordSide | Unavailable> | undefined, through: PasswordExtensionEntry | undefined;
    try {
        // The flow's own classes, with any the adapter's reads need (e.g. observe, request).
        const classes = [...new Set<PrimitiveClass>(['tab', 'read', 'act', ...humanOnly || password ? [] : ['credential' as const], ...adapter.classes ?? []])];
        grant = await client.open({classes, ttlMs: signInHandoffCapMs + 5 * 60_000});
        if (password) {
            const fence = createFence(() => new PrimitiveError('effect-unknown', 'none')), opening = side = password.open(AbortSignal.any([run.signal, ended.signal]));
            grant = fence.wrap(grant);
            through = {ready: async () => { const opened = await opening; return 'unavailable' in opened ? opened : {side: opened, channel: password.channel(opened, fence)}; }};
        }
        const tab = await PrimitiveAccountTab.open(grant, request.source, adapter.urls.entry, run.signal, options.placement, owned);
        const driver = primitiveDriver(request, adapter, tab, through ?? entry, run.signal, options, false, turns);
        if (request.action === 'diagnose') result = await diagnoseAccount(driver, run.signal);
        else {
            // The shared state machine reads a credential only to pass it to `page`, which ignores it here.
            const flowRequest = request.action === 'recover' ? {...request, credential: {username: '', password: ''}} : request;
            result = await runAccountFlowTracked(flowRequest, driver, run.signal, 45000, false, progress, options.bind && request.action === 'recover' ? {bind: true} : {});
        }
        // A flow that ended on an unrecognized page leaves the adapter's value-free description of it.
        const last = tab.page();
        if (adapter.traceUnrecognized && 'lastPageState' in result && result.lastPageState === 'unknown' && last) await adapter.traceUnrecognized(last).catch(() => {});
    } catch (error) {
        result = failed(failureOf(error));
        if (request.action === 'recover' || request.action === 'manual') await new SignInWatch(request.source).write('sign-in-end', failureOf(error), ['ended before the sign-in flow could run']);
    }
    finally {
        signal.removeEventListener('abort', stop);
        await turns.release?.().catch(() => {});
        const closed = owned.tab ? await owned.tab.close() : {confirmed: !owned.uncertain};
        const released = grant ? await grant.close().catch(() => ({cleanup: 'unconfirmed' as const})) : {cleanup: 'confirmed' as const};
        if (closed.confirmed && released.cleanup === 'confirmed') cleanup = 'confirmed';
        else if (request.action !== 'diagnose') result = failed('browser-required');
        ended.abort();
        const opened = await side;
        if (opened && !('unavailable' in opened)) await opened.close();
    }
    if (refusal) throw refusal;
    if (request.action === 'diagnose') return result;
    if (!('status' in result)) throw new AccountTabError('contract-unobserved');
    if (request.action === 'check' || request.action === 'manual')
        return result.status === 'authenticated' ? {status: 'authenticated', verified: true} : {status: result.status, stage: result.stage, lastPageState: result.lastPageState};
    return routed ? {...result, ...recoveryMetadata(progress, cleanup)} : result;
}

/** A joint association on the new build (joint-association.ts), credential-free, over one grant and
 * one owned tab. The account is read by the shared check: the same state machine and identity reads
 * as `check` (Alaska's confirmed window included), comparing both saved anchors. Only the handle that
 * check matched may receive one new proof (`observeAssociation`, which re-compares the same handle
 * against the new proof and the primary anchor). The document the match was read on must still be
 * the tab's live document, and the proof is returned only after confirmed tab and grant cleanup.
 * A mismatch or any doubt ends with no proof. */
export async function performPrimitiveAssociation(input: AssociationInput, client: PrimitiveClient, adapter: AirlineAccountAdapter, signal: AbortSignal): Promise<AssociationProof> {
    if (adapter.source !== input.source || client.source !== input.source) throw new AccountTabError('contract-unobserved');
    const run = new AbortController(), stop = () => run.abort();
    signal.addEventListener('abort', stop, {once: true});
    if (signal.aborted) run.abort();
    let grant: Awaited<ReturnType<PrimitiveClient['open']>> | undefined, proof: AssociationProof | undefined, failure: unknown;
    const owned: {tab?: PrimitiveAccountTab; uncertain?: boolean} = {};
    try {
        const classes = [...new Set<PrimitiveClass>(['tab', 'read', 'act', ...adapter.classes ?? []])];
        grant = await client.open({classes, ttlMs: 5 * 60_000});
        const tab = await PrimitiveAccountTab.open(grant, input.source, adapter.urls.entry, run.signal, undefined, owned);
        const request = {action: 'check' as const, source: input.source, profile: input.profile, expected: input.primary, ...(input.secondary ? {secondaryExpected: input.secondary} : {})};
        const driver = primitiveDriver(request, adapter, tab, undefined, run.signal, {operation: 'account'}, true);
        // Each handle's document, and the one handle the check matched against both anchors.
        const documents = new Map<Id, string | undefined>();
        let matched: Id | undefined;
        const checked = await runAccountFlowTracked(request, {...driver,
            identity: async () => { const observed = await driver.identity(); if (observed.state === 'authenticated') documents.set(observed.identity, tab.page()?.document); return observed; },
            classify: async (primary, second, handle) => {
                const outcome = await driver.classify(primary, second, handle);
                if (outcome === 'match' && primary === input.primary && second === input.secondary) matched = handle;
                return outcome;
            }}, run.signal, 45000, false, recoveryProgress(), {});
        if (run.signal.aborted) throw new AssociationRefusal('cancelled');
        if (checked.status !== 'authenticated' || !matched) {
            if (checked.status === 'signed-out') throw new AssociationRefusal('signed-out');
            if (checked.status === 'identity-mismatch' || checked.status === 'binding-conflict') throw new AssociationRefusal('mismatch');
            if (checked.status === 'contract-unobserved' || checked.status === 'authenticated') throw new AssociationRefusal('unconfirmed');
            const tabFailures = ['browser-required', 'cancelled', 'network-error', 'ready-timeout', 'flow-timeout', 'injection-failed', 'permission-required'] as const;
            if ((tabFailures as readonly string[]).includes(checked.status)) throw new AccountTabError(checked.status as typeof tabFailures[number]);
            throw new AssociationRefusal('unconfirmed');
        }
        const document = documents.get(matched), token = (value: string | undefined) => value ? createHash('sha256').update(value).digest('hex').slice(0, 32) : undefined;
        proof = await observeAssociation(input, {
            observe: async () => ({state: 'authenticated', identity: matched!}),
            document: () => token(tab.page()?.document === document ? document : undefined),
            classify: (identity, primary, secondary) => driver.classify(primary, secondary, identity),
            bind: identity => driver.bind!(identity),
        }, run.signal);
        // The match must still be the tab's live document.
        if ((await tab.ready(10000)).document !== document) throw new AssociationRefusal('document');
    } catch (error) { failure = error; proof = undefined; }
    finally {
        signal.removeEventListener('abort', stop);
        const closed = owned.tab ? await owned.tab.close() : {confirmed: !owned.uncertain};
        const released = grant ? await grant.close().catch(() => ({cleanup: 'unconfirmed' as const})) : {cleanup: 'confirmed' as const};
        if (!failure && !(closed.confirmed && released.cleanup === 'confirmed')) failure = new AssociationCleanupUnconfirmed();
    }
    if (failure) throw signal.aborted && !(failure instanceof AssociationCleanupUnconfirmed) ? new AssociationRefusal('cancelled') : failure;
    return proof!;
}
/** A joint association's tab or grant cleanup was not confirmed: no proof is published. */
export class AssociationCleanupUnconfirmed extends Error { constructor() { super('association-cleanup-unconfirmed'); } }

/** How long a sign-in page may take to attach its submit handler: the flow's own page limit (`tab.ready`). */
const submitReadyMs = 10_000;
/** The state machine's driver over one adapter and one owned tab. */
function primitiveDriver(request: PrimitiveAccountRequest, adapter: AirlineAccountAdapter, tab: PrimitiveAccountTab,
    channel: CredentialChannel | PasswordExtensionEntry | undefined, signal: AbortSignal, options: PrimitiveAccountOptions,
    /** A joint association: the check may grant one new proof (`performPrimitiveAssociation`). */
    association = false,
    /** Where the driver leaves the release of a turn it still holds, for the flow's end. */
    turns: {release?: () => Promise<void>} = {}): AccountDriver {
    const expected = request.action === 'diagnose' ? undefined : request.expected ?? undefined;
    const secondary = request.action === 'check' || request.action === 'recover' ? request.secondaryExpected : undefined;
    // A fresh salt for a new proof, read with the comparison salts in the same observation.
    const bindSalt = options.bind && request.action === 'recover' || association && request.action === 'check' ? hex() : undefined;
    const salts = [expected?.salt, secondary?.salt, bindSalt].filter((salt): salt is string => !!salt);
    // Identity handles: the digests of one observation. A new proof is granted once, only for a
    // handle that matched a saved proof or was read after a dispatched password.
    const identities = new Map<Id, {digests: Map<string, string>; afterPassword: boolean; matched: boolean}>();
    let passwordDispatched = false, proofGranted = false, lastState: PageState = 'unknown';
    let submittedStep: CredentialStep | undefined;
    const entries = channel ? new CredentialEntries(channel, {source: request.source, profile: request.profile, operation: options.operation}) : undefined;
    const current = async (): Promise<BoundPage> => tab.page() ?? tab.ready(10000);
    const directory = () => profiles.directory(request.source, request.profile);
    const watch = new SignInWatch(request.source, adapter.signInTexts);
    /** One adapter read of a page: when it throws, that page is the one the evidence shows. */
    const watched = <T>(page: BoundPage, work: () => Promise<T>) => watch.on(page, () => tab.shown, work);
    const look = async (page: BoundPage, state: PageState, after = passwordDispatched ? 'after-password' as const : undefined): Promise<PageState> => {
        if (after === 'after-password' && state === 'credential-rejected') holdSavedLogin(directory(), 'rejected');
        await watch.seen(page, state, tab.shown, after);
        return lastState = state;
    };
    // Delta's shown saved submit (r37): its front turn, and the call's sign-in notice deadline.
    const noticeBy = signInNoticeDeadline(Date.now());
    let submitTurn: FrontTurn | undefined;
    const releaseSubmitTurn = async () => { const held = submitTurn; submitTurn = undefined; await held?.release(); };
    turns.release = releaseSubmitTurn;

    // One provider identity request per read (on Delta, the dashboard request), when it starts.
    const requests: number[] = [];
    const read = async () => { const page = await current(); requests.push(Date.now()); return watched(page, () => adapter.identity(page, salts)); };
    // Alaska: the flow's first identity read is its account check, confirmed over one window.
    let alaskaCheck = request.source === 'alaska';
    const identity = async (): Promise<ObservedIdentity> => {
        const confirm = alaskaCheck; alaskaCheck = false;
        const observed = confirm ? await confirmAlaskaIdentity(read, async () => { const page = await current(); return watched(page, () => adapter.recognize(page)); }, ms => pause(ms, signal)) : await read();
        if (observed.state !== 'authenticated') return observed;
        if (observed.digests.length !== salts.length) throw new AccountTabError('contract-unobserved');
        const handle = newId();
        identities.set(handle, {digests: new Map(salts.map((salt, i) => [salt, observed.digests[i]!])), afterPassword: passwordDispatched, matched: false});
        return {state: 'authenticated', identity: handle};
    };
    const matches = (proof: AccountProof, digests: Map<string, string>) => { const digest = digests.get(proof.salt); return !!digest && sameDigest(digest, proof.identityDigest); };
    const classify = async (primary: AccountProof, second: AccountProof | undefined, handle: Id): Promise<ProofOutcome> => {
        const known = identities.get(handle);
        if (!known) throw new AccountTabError('contract-unobserved');
        const first = matches(primary, known.digests), other = second === undefined ? undefined : matches(second, known.digests);
        const outcome = other === undefined ? (first ? 'match' : 'identity-mismatch') : first && other ? 'match' : first || other ? 'binding-conflict' : 'identity-mismatch';
        if (outcome === 'match') known.matched = true;
        return outcome;
    };
    /** One credential entry; a dispatched submission is followed, an uncertain one ends the flow. */
    const enter = async (page: BoundPage, step: CredentialStep): Promise<PageState> => {
        if (!entries) throw new AccountTabError('contract-unobserved');
        tab.markSubmitted();
        // Held before the password leaves, so no later search repeats it when the answer is lost.
        if (step !== 'identifier') holdSavedLogin(directory(), 'unclear');
        let outcome: EntryOutcome | undefined;
        try { outcome = await watched(page, () => entries.enter(page, {targets: (bound, at) => adapter.targets(bound, at, expected)}, step, signal, Math.min(Date.now() + submitReadyMs, noticeBy))); }
        finally {
            if (outcome === 'dispatched' && step !== 'identifier') passwordDispatched = true;
            // Nothing was sent (the page changed, a refusal before dispatch): the saved login stays usable.
            if (step !== 'identifier' && !passwordDispatched && !entries.ambiguous) releaseSavedLogin(directory());
        }
        if (outcome === 'dispatched') { submittedStep = step; return 'submitted'; }
        if (outcome === 'unknown') throw new AccountTabError('injection-failed');
        return outcome === 'changed' ? 'unknown' : 'credential-field-unusable';
    };
    const settled: Record<Exclude<SubmissionOutcome, 'next-step'>, PageState> = {
        'signed-in': 'signed-in', pending: 'submitted', 'verification-required': 'verification-required', 'credential-rejected': 'credential-rejected', 'site-error': 'site-error', unknown: 'unknown',
    };
    return {
        identity, identityRequests: () => requests, classify,
        bind: async handle => {
            const known = identities.get(handle);
            if (!bindSalt || proofGranted || !known || !known.afterPassword && !known.matched) return null;
            proofGranted = true;
            return {salt: bindSalt, identityDigest: known.digests.get(bindSalt)!};
        },
        page: async (action, _credential, pageOptions) => {
            if (action === 'inspect') {
                const page = await tab.ready(10000);
                // After a submission the adapter classifies the result until the site settles.
                if (submittedStep) {
                    const step = submittedStep, outcome = await watched(page, () => adapter.classifySubmission(page, step));
                    if (outcome !== 'pending') { submittedStep = undefined; await releaseSubmitTurn(); }
                    if (outcome !== 'next-step') return look(page, settled[outcome]);
                }
                return look(page, await watched(page, () => adapter.recognize(page)));
            }
            if (action === 'identifier') return enter(await current(), 'identifier');
            if (action === 'password') return enter(await current(), lastState === 'credentials' ? 'credentials' : 'password');
            const page = await current();
            if (action === 'open-login') {
                if (await adapter.control?.(page, 'open-login') === 'performed') return 'submitted';
                if (pageOptions?.controlOnly) return 'unknown';
                await tab.navigate(adapter.urls.login); return 'submitted';
            }
            if (action === 'sign-out') return await adapter.control?.(page, action) === 'performed' ? 'submitted' : 'unknown';
            throw new AccountTabError('contract-unobserved');
        },
        ...(adapter.shownAccount ? {shownAccount: async () => { const page = await current(); return watched(page, () => adapter.shownAccount!(page, expected)); }} : {}),
        formShape: () => null,
        // r37, Delta only (live real-fl4: its saved password went into a hidden tab and the form came
        // back unrecognised): the saved submit is shown. A priority front turn, waited for no longer than
        // the call's notice budget less its saved-attempt reserve (a handoff after it still comes in time),
        // then the tab is presented and the one attempt goes
        // in. The turn is given back when the submission's classification leaves 'pending', at the
        // handoff, or at its own hold limit. With no turn in time the flow hands off instead
        // ('handoff', account-flow.ts), and nothing is entered.
        beforePassword: (async () => {
            if (request.source !== 'delta') return;
            await releaseSubmitTurn();
            const turn = await frontTurns.take({source: request.source, operation: 'sign-in', stage: 'sign-in'},
                {priority: true, waitMs: Math.max(0, noticeBy - signInNotice.reserveMs - Date.now()), signal});
            if (!turn.got) {
                flightTrace('sign-in', 'saved-submit-turn', 'point', {source: request.source, outcome: 'refused', cause: turn.cause});
                return 'handoff' as const;
            }
            try { await tab.present(); }
            catch (error) { await turn.release(); throw error; }
            submitTurn = turn;
            flightTrace('sign-in', 'saved-submit-turn', 'point', {source: request.source, outcome: 'completed'});
        }) as AccountDriver['beforePassword'],
        ...(options.onVerificationReady ? {
            verifyWithHuman: async (want: AccountProof | null | undefined, onReady?: () => void) => {
                // The notice goes out first, once: the tab follows in its front turn, at most one held
                // turn (about 21 s) later, so the person hears within the handoff's own time. The human
                // phase counts as begun (`onReady`: progress.human 'incomplete') only once the tab is
                // shown: a present that fails (browser-required) is that failure, not a login timeout.
                options.onVerificationReady!();
                // Delta's shown saved submit gives its turn back first: the handoff takes its own.
                await releaseSubmitTurn();
                // The whole handoff ends 180 s after it starts (presentInTurn's own end), so the wait
                // below, 120 s from the show, never outlasts it.
                const handoffEnd = Date.now() + signInHandoffCapMs;
                // r37: while the turn is held elsewhere, the account is read between attempts; the
                // saved identity already signed in ends the handoff without showing the tab.
                const protection = await presentInTurn(request.source, () => tab.present(), signal, () => settledWhileWaiting({identity, classify}, want ?? undefined, secondary));
                // Nobody acted: the flow records it as signed in at the show (trace human-already-signed-in).
                if (protection.settled) return {...protection.settled, alreadySignedIn: true};
                onReady?.();
                try {
                    return await waitForHumanVerification({
                        ready: async () => !!await tab.humanPageReady(),
                        inspect: async () => { const page = await current(), state = await watched(page, () => adapter.recognize(page)); await watch.seen(page, state, tab.shown, 'human-wait'); return state; },
                        identity, classify, wait: () => pause(1000, signal), source: request.source,
                    }, signal, humanWaitMs(handoffEnd), want ?? undefined, secondary);
                } finally { await protection.release(); }
            },
        } : {}),
        wait: async () => { await pause(400, signal); await tab.ready(10000); },
        savedLoginHeld: () => request.action === 'recover' && !!savedLoginHold(directory()),
        evidence: (step, reason, details) => watch.write(step, reason, details),
    };
}
/** The sign-in turn's longest wait (r30 shared contract): any holder's hold limit is 20 s
 * (`frontTurnTiming.holdMs`), so the sign-in gets the next turn after at most one held one. */
export const signInTurnWaitMs = 21_000;
/** The person's sign-in wait, counted from the show (user decision 2026-12-23: 2 minutes): the full
 * window however long the front turn took, cut only by the whole handoff's end (`signInHandoffCapMs`
 * from its start). Nothing left still gets the wait's one poll. */
export const humanWaitMs = (handoffEnd: number, now = Date.now()): number => Math.max(0, Math.min(humanLoginWindowMs, handoffEnd - now));
/** The joint handoff's one show (r30 shared contract), as the hotel sign-in's (connector/operation.ts
 * `presentInTurn`): a priority front turn, then `frontTurns.signIn` keeps the front from the first show
 * until the returned protection is released (the human wait's end). With no turn (its wait ran out,
 * or another sign-in holds the front: `human`), or a show that was not protected, it takes again, one
 * attempt per second, while the sign-in window lasts; it never presents without a turn.
 * r37 (live real-fl4: United waited 57 s for the turn while already signed in): between attempts
 * `settled` reads the account; an identity it returns ends the wait with nothing shown. The reads
 * keep recovery's re-read spacing (`restoreReadMs`), counted from the start: the flow's own read
 * right before the handoff (r35) has just been made, so on Delta no dashboard requests bunch up. */
export async function presentInTurn(source: string, present: () => Promise<void>, signal: AbortSignal,
    settled?: () => Promise<{state: 'authenticated'; identity: Id} | undefined>): Promise<{release(): Promise<void>; settled?: {state: 'authenticated'; identity: Id}}> {
    const end = Date.now() + signInHandoffCapMs;
    let readAt = Date.now();
    for (;;) {
        if (signal.aborted) throw requestCancelled();
        if (Date.now() >= end) throw new AccountTabError('flow-timeout');
        const turn = await frontTurns.take({source, operation: 'sign-in', stage: 'sign-in'}, {priority: true, waitMs: Math.min(signInTurnWaitMs, end - Date.now()), signal});
        if (turn.got) {
            // Not protected: nothing was shown (another protection, or the turn was gone); take again.
            const show = await frontTurns.signIn(turn, present);
            if (show.protected) return show;
        }
        const due = settled && Date.now() - readAt >= restoreReadMs;
        if (due) readAt = Date.now();
        const found = due ? await settled() : undefined;
        if (found) {
            flightTrace('sign-in', 'turn-wait-account', 'point', {source, outcome: 'completed'});
            return {settled: found, release: async () => {}};
        }
        await pause(1000, signal);
    }
}
/** One account read while the handoff waits for its turn (r37). The saved identity proven by
 * `classify` ends the wait; so does a binding conflict, which the handoff's own comparison then
 * fails, as it does today. A different account, a page with no readable identity or a document that
 * is changing does not count: the wait goes on. Nothing is entered or clicked. */
export async function settledWhileWaiting(read: {identity(): Promise<ObservedIdentity>; classify(primary: AccountProof, second: AccountProof | undefined, handle: Id): Promise<ProofOutcome>},
    want: AccountProof | undefined, secondary: AccountProof | undefined): Promise<{state: 'authenticated'; identity: Id} | undefined> {
    if (!want) return undefined;
    let observed: ObservedIdentity;
    try { observed = await read.identity(); }
    catch (error) {
        if (error instanceof AccountTabError && ['injection-failed', 'ready-timeout'].includes(error.reason)) return undefined;
        throw error;
    }
    if (observed.state !== 'authenticated') return undefined;
    const proof = await read.classify(want, secondary, observed.identity);
    return proof === 'match' || proof === 'binding-conflict' ? {state: 'authenticated', identity: observed.identity} : undefined;
}
