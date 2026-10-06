import { IhgTabAdapter } from './tab-adapter.js';
import { HotelFlowError, hotelBounded, hotelPause, type HotelBrowserApi, type HotelActivationPin } from '../../runtime.js';
import { hotelAccountProof } from '../../proof.js';
import { ihgRecoveryPage, type IhgRecoveryPageState, ihgSiteInactiveIdentity } from './account-page.js';
import { clearRecoveryCredential, recoveryHumanTimeoutMs, validIhgRecoveryRequest, type IhgHumanCompletion, type IhgPasswordSubmission, type IhgRecoveryRequest, type HiltonRecoveryResult, type HiltonRecoveryProgress, type HiltonRecoveryPhase } from '../../recovery-protocol.js';
import { type AccountProof, type HotelAccountStage } from '../../protocol.js';
import { validIhgOwnershipRequest, ihgPreflightOutcomes, type IhgOwnershipRequest, type IhgOwnershipResult, type IhgPreflightOutcome } from './protocol.js';
export const ihgRecoveryBudget = { initial: 28000, loginDocument: 18000, form: 12000, submission: 4000, settlement: 12000, response: 30000, proof: 18000, cleanup: 8000 } as const;
type RecoveryTabs = Pick<IhgTabAdapter, 'initialize' | 'openIhgAccount' | 'navigate' | 'inspect' | 'ihgRecoveryPin' | 'ihgUpdateRevision' | 'waitForIhgUpdate' | 'ensureIhgSessionAnchor' | 'confirmIhgStaleAnchor' | 'confirmIhgStaleAnchorAfterClose' | 'show' | 'close'>;
export interface IhgRecoveryDependencies {
    now: () => number;
    pause: (ms: number, signal: AbortSignal) => Promise<void>;
    tabs: (api: HotelBrowserApi, signal: AbortSignal) => RecoveryTabs;
}
const defaults: IhgRecoveryDependencies = { now: Date.now, pause: hotelPause, tabs: (api, signal) => new IhgTabAdapter(api, signal) };
type Bounded = <T>(operation: Promise<T>, ms: number, end?: number) => Promise<T>;
type AccountScope = {
    source: 'ihg';
    profile: string;
    action: 'check';
    expected: AccountProof;
};
type Verified = (end: number, human?: boolean) => Promise<{
    answer: HiltonRecoveryResult | null;
    state: Awaited<ReturnType<RecoveryTabs['inspect']>>;
}>;
// Shared by recovery and its credential-free preflight, so the preflight runs the
// exact opening path: one fresh owned tab beside any stale-generation anchor,
// whose old record, generation and tabs are never adopted, closed or rewritten.
async function openRecoveryAccount(tabs: RecoveryTabs, scope: AccountScope, bounded: Bounded): Promise<number> {
    await bounded(tabs.initialize(), 10000);
    return bounded(tabs.openIhgAccount(scope, { staleAnchor: 'ephemeral' }), 10000);
}
// The selected identity is verified against the binding before anything is
// treated as authenticated; the digest never leaves this function's caller.
function accountVerifier(tabs: RecoveryTabs, expected: AccountProof, tab: () => number, bounded: Bounded, check: (end: number) => void, onStage: (stage: HotelAccountStage | undefined) => void): Verified {
    return async (end, human = false) => {
        check(end);
        const state = await bounded(tabs.inspect(tab(), { human }), ihgRecoveryBudget.proof, end);
        onStage(state.state === 'authenticated' ? undefined : state.stage);
        if (state.state === 'authenticated') {
            const proof = await hotelAccountProof(expected.salt, state.identity);
            return { answer: proof.identityDigest === expected.identityDigest ? { status: 'authenticated' as const, proof } : { status: 'identity-mismatch' as const }, state };
        }
        // v12: an SDK-only answer for a different registered account stops before any
        // Sign In or credential use, exactly like an authenticated mismatch.
        const sdk = ihgSiteInactiveIdentity(state);
        if (sdk !== undefined && (await hotelAccountProof(expected.salt, sdk)).identityDigest !== expected.identityDigest)
            return { answer: { status: 'identity-mismatch' as const }, state };
        if (state.state === 'access-denied')
            return { answer: state.stage === 'ihg-human-verification' ? { status: 'challenge' as const, stage: state.stage } : { status: 'access-denied' as const }, state };
        if (state.state === 'signed-out' || state.state === 'pending')
            return { answer: null, state };
        return { answer: { status: state.state, ...(state.stage ? { stage: state.stage } : {}) } as HiltonRecoveryResult, state };
    };
}
// The shared initial account read: an answer, positive signed-out, another
// terminal state, or exhaustion of the initial window.
async function initialRecoveryAccount(verified: Verified, now: () => number, pause: (ms: number, signal: AbortSignal) => Promise<void>, signal: AbortSignal, initialEnd: number): Promise<{
    kind: 'answer';
    answer: HiltonRecoveryResult;
} | {
    kind: 'signed-out';
} | {
    kind: 'state';
    result: HiltonRecoveryResult;
} | {
    kind: 'exhausted';
}> {
    while (now() < initialEnd) {
        const { answer, state } = await verified(initialEnd);
        if (answer)
            return { kind: 'answer', answer };
        if (state.state === 'signed-out')
            return { kind: 'signed-out' };
        if (state.state !== 'pending')
            return { kind: 'state', result: { status: state.state, ...('stage' in state && state.stage ? { stage: state.stage } : {}) } as HiltonRecoveryResult };
        const remaining = initialEnd - now();
        if (remaining <= 0)
            break;
        await pause(Math.min(200, remaining), signal);
    }
    return { kind: 'exhausted' };
}
const staleChanged = (error: unknown) => error instanceof HotelFlowError && error.stage === 'ihg-anchor-stale-changed';
// IHG recovery uses one extension-owned ordinary-Chrome tab. A password is
// submitted at most once, and success always requires the independent Gigya
// account proof to match the profile's existing binding.
export async function performIhgRecovery(request: IhgRecoveryRequest, api: HotelBrowserApi, signal: AbortSignal, notify: (event: HiltonRecoveryProgress) => void = () => { }, dependencies: IhgRecoveryDependencies = defaults): Promise<{
    result: HiltonRecoveryResult;
    cleanupComplete: boolean;
}> {
    if (!validIhgRecoveryRequest(request)) {
        clearRecoveryCredential(request);
        return { result: { status: 'site-changed' }, cleanupComplete: true };
    }
    const { now, pause } = dependencies, controller = new AbortController(), abort = () => controller.abort();
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted)
        abort();
    const automaticEnd = now() + request.automaticTimeoutMs, workEnd = automaticEnd - ihgRecoveryBudget.cleanup;
    let timer: ReturnType<typeof setTimeout> | undefined, timedOut = false, effectKnown = false;
    // Sticky evidence for an authenticated result (see IhgPasswordSubmission).
    let passwordSubmission: IhgPasswordSubmission = false, human: IhgHumanCompletion = 'none';
    let phase: HiltonRecoveryPhase = 'initialization', stage: HotelAccountStage | undefined;
    const at = (next: HiltonRecoveryPhase) => { phase = next; stage = undefined; };
    const arm = (end: number) => { clearTimeout(timer); timer = setTimeout(() => { timedOut = true; controller.abort(); }, Math.max(1, end - now())); };
    arm(workEnd);
    const tabs = dependencies.tabs(api, controller.signal);
    let tab: number | undefined;
    let result: HiltonRecoveryResult = { status: 'unknown-page' };
    const check = (end = workEnd) => {
        if (signal.aborted || controller.signal.aborted)
            throw new HotelFlowError(timedOut ? 'timeout' : 'cancelled');
        if (now() >= end)
            throw new HotelFlowError('timeout');
    };
    const bounded = <T>(operation: Promise<T>, ms: number, end = workEnd) => hotelBounded(operation, Math.max(1, Math.min(ms, end - now())), controller.signal);
    const scope: {
        source: 'ihg';
        profile: string;
        action: 'check';
        expected: AccountProof;
    } = { source: 'ihg', profile: request.profile, action: 'check', expected: { ...request.expected } };
    async function page(action: 'inspect' | 'fill-submit' | 'clear', pin: HotelActivationPin, end = workEnd): Promise<IhgRecoveryPageState> {
        check(end);
        if (!await bounded(tabs.ihgRecoveryPin(tab!, pin), 3500, end))
            throw new HotelFlowError('site-changed');
        const submit = action === 'fill-submit';
        // From here a dispatch may start; only a valid reply can prove otherwise.
        if (submit)
            passwordSubmission = 'unknown';
        let pending: ReturnType<HotelBrowserApi['scripting']['executeScript']>, rows: Awaited<ReturnType<HotelBrowserApi['scripting']['executeScript']>>;
        try {
            pending = api.scripting.executeScript({ target: { tabId: tab!, documentIds: [pin.documentId] }, injectImmediately: true, world: 'MAIN', func: ihgRecoveryPage, args: submit ? [pin.href, action, request.credential] : [pin.href, action] });
        }
        finally {
            if (submit)
                clearRecoveryCredential(request);
        }
        try {
            rows = await bounded(pending, ihgRecoveryBudget.submission, end);
        }
        catch (error) {
            // A rejected or expired dispatch reply stays unknown; observation may continue
            // only while the run itself is neither cancelled nor out of budget.
            if (submit && !signal.aborted && !timedOut && now() < workEnd)
                return 'submission-unknown';
            throw error;
        }
        const row = rows.length === 1 ? rows[0] : undefined, valid = ['ready', 'submitted', 'challenge', 'credential-rejected', 'access-denied', 'unknown-page', ...(submit ? ['submission-unknown'] : [])];
        if (row?.documentId !== pin.documentId || !valid.includes(String(row.result)))
            return submit ? 'submission-unknown' : 'unknown-page';
        // A valid reply settles the evidence: acknowledged, still unknown, or no dispatch.
        if (submit)
            passwordSubmission = row.result === 'submitted' ? true : row.result === 'submission-unknown' ? 'unknown' : false;
        return row.result as IhgRecoveryPageState;
    }
    const verified = accountVerifier(tabs, request.expected, () => tab!, bounded, check, value => { stage = value; });
    async function humanCompletion(pin?: HotelActivationPin): Promise<HiltonRecoveryResult> {
        clearRecoveryCredential(request);
        human = 'completed';
        at('verification');
        const end = now() + recoveryHumanTimeoutMs;
        arm(end);
        notify('verification-ready');
        if (pin && passwordSubmission !== false) {
            try {
                await page('clear', pin);
            }
            catch { }
        }
        await bounded(tabs.show(tab!), 12000, end);
        while (now() < end) {
            const { answer } = await verified(end, true);
            if (answer && answer.status !== 'challenge')
                return answer;
            await pause(350, controller.signal);
        }
        return { status: 'timeout' };
    }
    try {
        if (request.automaticTimeoutMs <= ihgRecoveryBudget.cleanup + 1000)
            result = { status: 'budget-insufficient' };
        else {
            // The initial-account phase covers opening, so an ownership refusal keeps its stage.
            at('initial-account');
            tab = await openRecoveryAccount(tabs, scope, bounded);
            const initial = await initialRecoveryAccount(verified, now, pause, controller.signal, Math.min(workEnd, now() + ihgRecoveryBudget.initial)), signedOut = initial.kind === 'signed-out';
            if (initial.kind === 'answer')
                result = initial.answer.status === 'challenge' ? await humanCompletion() : initial.answer;
            else if (initial.kind === 'state')
                result = initial.result;
            if (signedOut) {
                // Opening the observed sign-in control can use two complete document pins
                // around the click.  Its nested fixed bounds total more than six seconds,
                // so the recovery wrapper must not abort an otherwise valid transition.
                at('login-document');
                await bounded(tabs.navigate(tab, 'login'), ihgRecoveryBudget.loginDocument);
                const formEnd = Math.min(workEnd, now() + ihgRecoveryBudget.form);
                let pin: HotelActivationPin | undefined, shape: IhgRecoveryPageState = 'unknown-page';
                while (now() < formEnd) {
                    check(formEnd);
                    pin = await bounded(tabs.ihgRecoveryPin(tab), 3500, formEnd) ?? undefined;
                    if (!pin) {
                        await pause(200, controller.signal);
                        continue;
                    }
                    shape = await page('inspect', pin);
                    if (shape !== 'unknown-page')
                        break;
                    await pause(250, controller.signal);
                }
                at('form');
                if (shape === 'challenge')
                    result = await humanCompletion(pin);
                else if (shape === 'access-denied')
                    result = { status: 'access-denied' };
                else if (shape === 'credential-rejected')
                    result = { status: 'credential-rejected' };
                else if (shape === 'ready' && pin && workEnd - now() < ihgRecoveryBudget.submission + 6000 + ihgRecoveryBudget.response)
                    result = { status: 'budget-insufficient' };
                else if (shape === 'ready' && pin) {
                    // Beside a stale anchor, its record and generation must be unchanged before
                    // the credential is dispatched; a change throws and nothing is filled.
                    await bounded(tabs.confirmIhgStaleAnchor(), 5000);
                    at('submission');
                    let revision = tabs.ihgUpdateRevision(tab);
                    const submission = await page('fill-submit', pin);
                    if (submission === 'challenge')
                        result = await humanCompletion(pin);
                    else if (submission === 'access-denied')
                        result = { status: 'access-denied' };
                    else if (submission === 'credential-rejected')
                        result = { status: 'credential-rejected' };
                    // An unacknowledged dispatch gets the same read-only observation: never
                    // another fill or click, and the evidence stays `unknown`.
                    else if (submission === 'submitted' || submission === 'submission-unknown') {
                        // A Gigya form click can start asynchronous login and IHG session-cookie
                        // exchange work.  Replacing that document immediately can cancel both.
                        // Observe only fixed account/form states and natural tab updates first;
                        // ambiguity remains single-shot and keeps recovery suppression.
                        at('response');
                        const responseEnd = Math.min(workEnd, now() + ihgRecoveryBudget.response), settlementEnd = Math.min(responseEnd, now() + ihgRecoveryBudget.settlement);
                        while (now() < settlementEnd) {
                            let fresh: HotelActivationPin | null = null;
                            try {
                                fresh = await bounded(tabs.ihgRecoveryPin(tab), 3500, settlementEnd);
                            }
                            catch (error) {
                                if (error instanceof HotelFlowError && error.reason === 'timeout' && now() >= settlementEnd)
                                    break;
                                if (!(error instanceof HotelFlowError) || error.reason !== 'site-changed')
                                    throw error;
                            }
                            if (fresh) {
                                let observed: IhgRecoveryPageState = 'unknown-page';
                                try {
                                    observed = await page('inspect', fresh, settlementEnd);
                                }
                                catch (error) {
                                    if (error instanceof HotelFlowError && error.reason === 'timeout' && now() >= settlementEnd)
                                        break;
                                    if (!(error instanceof HotelFlowError) || error.reason !== 'site-changed')
                                        throw error;
                                }
                                if (observed === 'credential-rejected' || observed === 'access-denied') {
                                    effectKnown = true;
                                    result = { status: observed };
                                    break;
                                }
                                if (observed === 'challenge') {
                                    effectKnown = true;
                                    result = await humanCompletion(fresh);
                                    break;
                                }
                            }
                            const remaining = settlementEnd - now();
                            if (remaining <= 0)
                                break;
                            const next = await tabs.waitForIhgUpdate(tab, revision, Math.min(250, remaining));
                            if (next !== revision) {
                                revision = next;
                                const { answer } = await verified(responseEnd);
                                if (answer) {
                                    if (answer.status === 'challenge') {
                                        effectKnown = true;
                                        result = await humanCompletion(fresh ?? pin);
                                    }
                                    else {
                                        effectKnown = true;
                                        result = answer;
                                    }
                                    break;
                                }
                            }
                        }
                        if (!effectKnown) {
                            await bounded(tabs.navigate(tab, 'home'), 6000);
                        }
                        while (now() < responseEnd) {
                            if (effectKnown)
                                break;
                            const { answer } = await verified(responseEnd);
                            if (answer) {
                                if (answer.status === 'challenge') {
                                    effectKnown = true;
                                    result = await humanCompletion(pin);
                                }
                                else {
                                    effectKnown = true;
                                    result = answer;
                                }
                                break;
                            }
                            const fresh = await bounded(tabs.ihgRecoveryPin(tab), 3500, responseEnd);
                            if (fresh) {
                                const observed = await page('inspect', fresh);
                                if (observed === 'credential-rejected' || observed === 'access-denied') {
                                    effectKnown = true;
                                    result = { status: observed };
                                    break;
                                }
                                if (observed === 'challenge') {
                                    effectKnown = true;
                                    result = await humanCompletion(fresh);
                                    break;
                                }
                            }
                            await pause(250, controller.signal);
                        }
                        if (!effectKnown && result.status === 'unknown-page')
                            result = { status: 'password-effect-unknown' };
                    }
                }
            }
        }
    }
    catch (error) {
        if (error instanceof HotelFlowError && error.stage)
            stage = error.stage;
        result = passwordSubmission !== false && !effectKnown ? { status: 'password-effect-unknown' } : { status: signal.aborted ? 'cancelled' : timedOut || now() >= workEnd ? 'timeout' : error instanceof HotelFlowError ? error.reason : 'unknown-page' };
    }
    finally {
        clearRecoveryCredential(request);
        clearTimeout(timer);
        signal.removeEventListener('abort', abort);
    }
    // Every accepted proof (automatic or after human completion) passes here. Beside
    // a stale anchor this confirms the untouched record and generation; a change is
    // never accepted and is not misreported as a cleanup failure.
    if (result.status === 'authenticated') {
        try {
            await tabs.ensureIhgSessionAnchor(tab!, { source: 'ihg', profile: scope.profile, expected: scope.expected });
        }
        catch (error) {
            if (staleChanged(error)) {
                at('final-account');
                stage = 'ihg-anchor-stale-changed';
                result = { status: 'site-changed' };
            }
            else {
                at('cleanup');
                result = { status: 'cleanup-failed', phase: 'cleanup' };
            }
        }
    }
    controller.abort();
    // One cleanup allowance covers both closing the fresh tabs and the final
    // continuity check; no extra window is added.
    const cleanupEnd = now() + ihgRecoveryBudget.cleanup;
    const cleanupComplete = await tabs.close(ihgRecoveryBudget.cleanup).catch(() => false);
    if (cleanupComplete && result.status === 'authenticated' && !await tabs.confirmIhgStaleAnchorAfterClose(Math.max(0, cleanupEnd - now())).catch(() => false)) {
        at('final-account');
        stage = 'ihg-anchor-stale-changed';
        result = { status: 'site-changed' };
    }
    if (result.status !== 'authenticated')
        result = { ...result, phase, ...(stage && (['initial-account', 'final-account', 'verification'] as HiltonRecoveryPhase[]).includes(phase) ? { stage } : {}) };
    else
        result = { status: 'authenticated', proof: result.proof, passwordSubmission, human };
    return { result: cleanupComplete ? result : { status: 'cleanup-failed', phase: 'cleanup' }, cleanupComplete };
}
export const ihgRecoveryPreflightBudget = { work: 52000, cleanup: 8000 } as const;
// Credential-free preflight of recovery's own opening path: the shared opening
// helper, the shared initial account read with the selected identity verified,
// and the stale-anchor continuity check before and after cleanup. It has no
// credential, never navigates to or clicks login, never shows a tab and writes
// no marker. The proof is discarded; only a fixed outcome leaves.
export async function performIhgRecoveryPreflight(request: IhgOwnershipRequest, api: HotelBrowserApi, signal: AbortSignal, dependencies: IhgRecoveryDependencies = defaults): Promise<{
    result: IhgOwnershipResult;
    cleanupComplete: boolean;
}> {
    if (!validIhgOwnershipRequest(request) || request.target !== 'recovery-preflight')
        return { result: { status: 'site-changed' }, cleanupComplete: true };
    const { now, pause } = dependencies, controller = new AbortController(), abort = () => controller.abort();
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted)
        abort();
    const workEnd = now() + ihgRecoveryPreflightBudget.work;
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; controller.abort(); }, Math.max(1, workEnd - now()));
    const tabs = dependencies.tabs(api, controller.signal);
    let tab: number | undefined, stage: HotelAccountStage | undefined;
    const check = (end = workEnd) => {
        if (signal.aborted || controller.signal.aborted)
            throw new HotelFlowError(timedOut ? 'timeout' : 'cancelled');
        if (now() >= end)
            throw new HotelFlowError('timeout');
    };
    const bounded = <T>(operation: Promise<T>, ms: number, end = workEnd) => hotelBounded(operation, Math.max(1, Math.min(ms, end - now())), controller.signal);
    const scope: AccountScope = { source: 'ihg', profile: request.profile, action: 'check', expected: { ...request.expected } };
    const verified = accountVerifier(tabs, request.expected, () => tab!, bounded, check, value => { stage = value; });
    let outcome: IhgPreflightOutcome = 'site-changed';
    try {
        tab = await openRecoveryAccount(tabs, scope, bounded);
        const initial = await initialRecoveryAccount(verified, now, pause, controller.signal, Math.min(workEnd, now() + ihgRecoveryBudget.initial));
        if (initial.kind === 'signed-out')
            outcome = 'signed-out';
        else if (initial.kind === 'exhausted')
            outcome = 'timeout';
        else {
            const value = initial.kind === 'answer' ? initial.answer : initial.result;
            // A verified selected account is accepted only with an unchanged stale anchor.
            if (value.status === 'authenticated') {
                await bounded(tabs.confirmIhgStaleAnchor(), 5000);
                outcome = 'authenticated';
                stage = undefined;
            }
            else
                outcome = (ihgPreflightOutcomes as readonly string[]).includes(value.status) ? value.status as IhgPreflightOutcome : 'site-changed';
        }
    }
    catch (error) {
        if (error instanceof HotelFlowError && error.stage)
            stage = error.stage;
        outcome = signal.aborted ? 'cancelled' : timedOut || now() >= workEnd ? 'timeout' : error instanceof HotelFlowError && (ihgPreflightOutcomes as readonly string[]).includes(error.reason) ? error.reason as IhgPreflightOutcome : 'network-error';
    }
    finally {
        clearTimeout(timer);
        signal.removeEventListener('abort', abort);
    }
    controller.abort();
    const cleanupEnd = now() + ihgRecoveryPreflightBudget.cleanup;
    const cleanupComplete = await tabs.close(ihgRecoveryPreflightBudget.cleanup).catch(() => false);
    if (cleanupComplete && outcome === 'authenticated' && !await tabs.confirmIhgStaleAnchorAfterClose(Math.max(0, cleanupEnd - now())).catch(() => false)) {
        outcome = 'site-changed';
        stage = 'ihg-anchor-stale-changed';
    }
    if (!cleanupComplete)
        return { result: { status: 'preflight', outcome: 'cleanup-failed' }, cleanupComplete };
    return { result: { status: 'preflight', outcome, ...(outcome !== 'authenticated' && stage ? { stage } : {}) }, cleanupComplete };
}
