import { HiltonTabAdapter } from './tab-adapter.js';
import { HotelFlowError, hotelBounded, hotelPause, type HotelBrowserApi, type HotelMessageListener } from '../../runtime.js';
import { hotelAccountProof } from '../../proof.js';
import { type HotelAccountStage } from '../../protocol.js';
import { hiltonRecoveryPage, hiltonRecoverySubmit, type HiltonRecoveryPageState, hiltonRecoveryObserver, hiltonRecoveryBridge, type HiltonRecoveryObservation } from './recovery-page.js';
import { clearRecoveryCredential, validHiltonRecoveryRequest, recoveryHumanTimeoutMs, hiltonSubmitCheckReasons, hiltonSubmitCheckBucket, type HiltonSubmitCheckReason, type HiltonSubmitReadiness, type HiltonSubmitReadinessReason, type HiltonRecoveryRequest, type HiltonRecoveryResult, type HiltonRecoveryProgress, type HiltonRecoveryPhase, type IhgPasswordSubmission, type IhgHumanCompletion } from '../../recovery-protocol.js';
// Independent allowances, all reserved before either credential field is filled.
export const hiltonRecoveryBudget = { submission: 3000, observation: 12000, navigation: 8000, proof: 18000, cleanup: 8000 } as const;
// Readiness polling before the click has its own reservation so it can never
// consume the response, navigation or proof allowances.
export const hiltonRecoveryReadinessMs = 2000;
const fillBudget = Object.values(hiltonRecoveryBudget).reduce((sum, n) => sum + n, 0) + hiltonRecoveryReadinessMs;
type RecoveryTabs = Pick<HiltonTabAdapter, 'initialize' | 'open' | 'inspect' | 'recoveryDocument' | 'freshRecoveryDocument' | 'show' | 'close'>;
export interface HiltonRecoveryDependencies {
    now: () => number;
    pause: (ms: number, signal: AbortSignal) => Promise<void>;
    tabs: (api: HotelBrowserApi, signal: AbortSignal) => RecoveryTabs;
}
const defaults: HiltonRecoveryDependencies = { now: Date.now, pause: hotelPause, tabs: (api, signal) => new HiltonTabAdapter(api, signal) };
export async function performHiltonRecovery(request: HiltonRecoveryRequest, api: HotelBrowserApi, signal: AbortSignal, notify: (event: HiltonRecoveryProgress) => void = () => { }, dependencies: HiltonRecoveryDependencies = defaults): Promise<{
    result: HiltonRecoveryResult;
    cleanupComplete: boolean;
}> {
    if (!validHiltonRecoveryRequest(request)) {
        clearRecoveryCredential(request);
        return { result: { status: 'site-changed' }, cleanupComplete: true };
    }
    const { now, pause } = dependencies, controller = new AbortController(), abort = () => controller.abort();
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted)
        abort();
    const automaticEnd = now() + request.automaticTimeoutMs;
    let workEnd = automaticEnd - hiltonRecoveryBudget.cleanup, timedOut = false, submittedOnce = false, effectKnown = false;
    // Evidence for an authenticated result (v17): `'unknown'` from the moment the one
    // click may start; `true` only for the observer's single `accepted` login
    // response; `human` once human completion is entered.
    let passwordSubmission: IhgPasswordSubmission = false, human: IhgHumanCompletion = 'none', acceptedResponse = false;
    let phase: HiltonRecoveryPhase = 'initialization', stage: HotelAccountStage | undefined;
    const at = (next: HiltonRecoveryPhase) => { phase = next; stage = undefined; };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const arm = () => { clearTimeout(timer); timer = setTimeout(() => { timedOut = true; controller.abort(); }, Math.max(1, workEnd - now())); };
    arm();
    const tabs = dependencies.tabs(api, controller.signal);
    let tab: number | undefined, documentId: string | undefined, observing = false;
    let observed: HiltonRecoveryObservation = 'pending', requestObserved = false;
    const key = [...crypto.getRandomValues(new Uint8Array(16))].map(n => n.toString(16).padStart(2, '0')).join('');
    let result: HiltonRecoveryResult = { status: 'unknown-page' }, readiness: HiltonSubmitReadiness | null = null;
    const check = () => {
        if (signal.aborted || controller.signal.aborted)
            throw new HotelFlowError(timedOut ? 'timeout' : 'cancelled');
        if (now() >= workEnd)
            throw new HotelFlowError('timeout');
    };
    const bounded = <T>(operation: Promise<T>, ms: number) => hotelBounded(operation, Math.min(ms, workEnd - now()), controller.signal);
    const listener: HotelMessageListener = (message, sender) => {
        if (!observing || !message || typeof message !== 'object' || Array.isArray(message) || sender.id !== api.runtime.id || sender.tab?.id !== tab || sender.frameId !== 0 || sender.documentId !== documentId || sender.origin !== 'https://www.hilton.com')
            return;
        let url: URL;
        try {
            url = new URL(sender.url ?? '');
        }
        catch {
            return;
        }
        if (url.origin !== 'https://www.hilton.com')
            return;
        const value = message as Record<string, unknown>;
        if (Object.keys(value).sort().join(',') !== 'key,state,type' || value.type !== 'hotel-hilton-recovery-observation-v1' || value.key !== key || !['request-observed', 'accepted', 'challenge', 'credential-rejected', 'access-denied', 'unknown-page', 'no-request-observed', 'akamai-replay', 'rhf-invalid', 'rhf-reset', 'submit-no-request', 'response-unfinished'].includes(String(value.state)))
            return;
        if (value.state === 'request-observed') {
            requestObserved = true;
            return;
        }
        // A duplicate conflicting observation cannot replace a known outcome with a
        // more permissive one. Account proof remains independently required.
        observed = observed === 'pending' ? value.state as HiltonRecoveryObservation : observed === value.state ? observed : 'unknown-page';
    };
    api.runtime.onMessage.addListener(listener);
    async function page(action: 'inspect' | 'fill' | 'clear', doc: string): Promise<HiltonRecoveryPageState> {
        check();
        if (await bounded(tabs.recoveryDocument(tab!, doc), 6500) !== doc)
            throw new HotelFlowError('site-changed');
        check();
        if (action === 'fill' && automaticEnd - now() < fillBudget)
            return 'unknown-page';
        // Chrome serializes these args at executeScript entry. Clear our copy as soon
        // as transmission starts; no credential remains in the asynchronous flow.
        let pending: ReturnType<HotelBrowserApi['scripting']['executeScript']>;
        try {
            pending = api.scripting.executeScript({ target: { tabId: tab!, documentIds: [doc] }, injectImmediately: true, world: 'ISOLATED', func: hiltonRecoveryPage, args: action === 'fill' ? [action, request.credential] : [action] });
        }
        finally {
            if (action === 'fill')
                clearRecoveryCredential(request);
        }
        const found = await bounded(pending, hiltonRecoveryBudget.submission);
        if (found.length !== 1 || found[0]?.documentId !== doc || !['ready', 'filled', 'challenge', 'access-denied', 'unknown-page'].includes(String(found[0].result)))
            return 'unknown-page';
        check();
        return found[0].result as HiltonRecoveryPageState;
    }
    // Read-only, credential-free readiness before the single click: the same exact
    // filled form with the page's React onSubmit attached. Bounded inside the
    // already reserved submission allowance; it never clicks.
    // `null` means ready. Otherwise the finite first and last non-ready reasons and a
    // bucketed check count. Decisions are unchanged: only `handler-pending` keeps
    // polling inside the same 2 s budget; every other reason stops at once.
    async function readyForSubmit(doc: string): Promise<HiltonSubmitReadiness | null> {
        const end = Math.min(workEnd, now() + hiltonRecoveryReadinessMs);
        let first: HiltonSubmitReadinessReason | undefined, last: HiltonSubmitReadinessReason = 'deadline', checks = 0;
        const done = (reason: HiltonSubmitReadinessReason): HiltonSubmitReadiness => { first ??= reason; last = reason; return { first, last, checks: hiltonSubmitCheckBucket(checks) }; };
        while (now() < end) {
            check();
            const found = await bounded(api.scripting.executeScript({ target: { tabId: tab!, documentIds: [doc] }, injectImmediately: true, world: 'MAIN', func: hiltonRecoverySubmit, args: ['check'] }), Math.min(2500, end - now()));
            checks++;
            const row = found.length === 1 && found[0]?.documentId === doc ? found[0].result as unknown : undefined;
            const state: HiltonSubmitReadinessReason | 'ready' = row === undefined ? 'document-mismatch' : row === 'ready' ? 'ready' : (hiltonSubmitCheckReasons as readonly unknown[]).includes(row) ? row as HiltonSubmitCheckReason : 'exception';
            if (state === 'ready')
                return null;
            if (state !== 'handler-pending')
                return done(state);
            first ??= state;
            last = state;
            await pause(Math.min(200, Math.max(1, end - now())), controller.signal);
        }
        return done('deadline');
    }
    // Only `native-invalid` is decided before the click. Any other answer, and a
    // rejected or timed-out injection, may follow a click whose page handler sent a
    // request, so it is `dispatch-uncertain`: fields stay for the bounded
    // observation and the same fresh identity proof decides.
    async function submit(doc: string): Promise<HiltonRecoveryPageState | 'dispatch-uncertain'> {
        check();
        submittedOnce = true;
        passwordSubmission = 'unknown';
        let answer: HiltonRecoveryPageState | 'dispatch-uncertain' = 'dispatch-uncertain';
        try {
            const pending = api.scripting.executeScript({ target: { tabId: tab!, documentIds: [doc] }, injectImmediately: true, world: 'MAIN', func: hiltonRecoverySubmit, args: ['submit'] });
            const found = await bounded(pending, hiltonRecoveryBudget.submission);
            if (found.length === 1 && found[0]?.documentId === doc && ['submit-dispatched', 'submit-dispatched-error', 'native-invalid', 'submit-not-reached'].includes(String(found[0].result)))
                answer = found[0].result as HiltonRecoveryPageState;
        }
        catch (error) {
            if (signal.aborted || controller.signal.aborted)
                throw error;
        }
        // The page refuses native-invalid fields before its click: proven no dispatch.
        if (answer === 'native-invalid') {
            passwordSubmission = false;
            try {
                await page('clear', doc);
            }
            catch { }
        }
        return answer;
    }
    async function observer(action: 'install' | 'read' | 'stop', doc: string): Promise<HiltonRecoveryObservation> {
        check();
        if (await bounded(tabs.recoveryDocument(tab!, doc, action === 'install'), 6500) !== doc)
            throw new HotelFlowError('site-changed');
        const found = await bounded(api.scripting.executeScript({ target: { tabId: tab!, documentIds: [doc] }, injectImmediately: true, world: 'MAIN', func: hiltonRecoveryObserver, args: [action, key] }), 2500);
        if (found.length !== 1 || found[0]?.documentId !== doc || !['installed', 'pending', 'accepted', 'challenge', 'credential-rejected', 'access-denied', 'unknown-page', 'no-request-observed', 'akamai-replay', 'rhf-invalid', 'rhf-reset', 'submit-no-request', 'response-unfinished'].includes(String(found[0].result)))
            return 'unknown-page';
        return found[0].result as HiltonRecoveryObservation;
    }
    async function bridge(doc: string): Promise<boolean> {
        const found = await bounded(api.scripting.executeScript({ target: { tabId: tab!, documentIds: [doc] }, injectImmediately: true, world: 'ISOLATED', func: hiltonRecoveryBridge, args: ['install', key] }), 2500);
        return found.length === 1 && found[0]?.documentId === doc && found[0].result === 'installed';
    }
    async function verified(doc: string, humanCheck = false): Promise<HiltonRecoveryResult | null> {
        const state = await bounded(tabs.inspect(tab!, { human: humanCheck }), hiltonRecoveryBudget.proof);
        stage = state.state === 'authenticated' ? undefined : state.stage;
        check();
        if (await bounded(tabs.recoveryDocument(tab!, doc, false), 6500) !== doc)
            throw new HotelFlowError('site-changed');
        if (state.state === 'authenticated') {
            const proof = await hotelAccountProof(request.expected.salt, state.identity);
            return proof.identityDigest === request.expected.identityDigest ? { status: 'authenticated', proof } : { status: 'identity-mismatch' };
        }
        if (state.state === 'signed-out')
            return humanCheck ? null : { status: 'signed-out' };
        if (state.state === 'pending')
            return null;
        return { status: state.state };
    }
    async function humanCompletion(): Promise<HiltonRecoveryResult> {
        clearRecoveryCredential(request);
        human = 'completed';
        check();
        at('verification');
        workEnd = now() + recoveryHumanTimeoutMs;
        arm();
        // Renew the host/helper deadline before any awaited page operation. The
        // genuine challenge is already known and no request credential remains.
        notify('verification-ready');
        // Best-effort removal of the site's remaining autofilled password uses only
        // the original pinned login document, never a human's newly entered fields.
        if (documentId && submittedOnce) {
            try {
                await page('clear', documentId);
            }
            catch { }
        }
        await bounded(tabs.show(tab!), 12000);
        check();
        while (now() < workEnd) {
            check();
            let doc: string | null;
            try {
                doc = await bounded(tabs.recoveryDocument(tab!, undefined, false), 6500);
            }
            catch (error) {
                if (error instanceof HotelFlowError && error.stage === 'origin-mismatch') {
                    await pause(350, controller.signal);
                    continue;
                }
                throw error;
            }
            if (doc) {
                const answer = await verified(doc, true);
                if (answer)
                    return answer;
            }
            await pause(350, controller.signal);
        }
        return { status: 'timeout' };
    }
    try {
        if (request.automaticTimeoutMs <= hiltonRecoveryBudget.cleanup) {
            result = { status: signal.aborted ? 'cancelled' : 'budget-insufficient' };
        }
        else {
            check();
            await bounded(tabs.initialize(), 10000);
            tab = await bounded(tabs.open('home'), 10000);
            at('initial-account');
            const initialEnd = Math.min(workEnd, now() + 18000);
            let recoverable = false;
            while (now() < initialEnd) {
                check();
                const doc = await bounded(tabs.recoveryDocument(tab, undefined, false), 6500);
                if (!doc) {
                    await pause(150, controller.signal);
                    continue;
                }
                const state = await bounded(tabs.inspect(tab), Math.min(hiltonRecoveryBudget.proof, initialEnd - now()));
                stage = state.state === 'authenticated' ? undefined : state.stage;
                if (await bounded(tabs.recoveryDocument(tab, doc, false), 6500) !== doc)
                    throw new HotelFlowError('site-changed');
                if (state.state === 'authenticated') {
                    const proof = await hotelAccountProof(request.expected.salt, state.identity);
                    result = proof.identityDigest === request.expected.identityDigest ? { status: 'authenticated', proof } : { status: 'identity-mismatch' };
                    break;
                }
                if (state.state === 'signed-out' && (state.stage === 'sdk-missing-stable-identifier-form' || state.stage === 'sdk-missing-stable-password-form')) {
                    result = { status: 'unknown-page' };
                    break;
                }
                if (state.state === 'signed-out' || state.state === 'pending' && state.stage === 'native-session-missing') {
                    documentId = doc;
                    recoverable = true;
                    break;
                }
                if (state.state !== 'pending') {
                    result = { status: state.state };
                    break;
                }
                // Settling stages keep waiting inside the existing absolute window. An SDK-false
                // sample of a not-yet-complete document is never signed-out evidence; the next
                // inspection repeats the full stabilization. A late inspection may time out.
                if (!['document-changing', 'sdk-pending', 'native-config-pending', 'sdk-missing-login-app', 'sdk-false-document-incomplete'].includes(state.stage))
                    break;
                await pause(150, controller.signal);
            }
            if (recoverable && documentId) {
                at('login-document');
                const form = await page('inspect', documentId);
                at('form');
                if (form === 'challenge')
                    result = await humanCompletion();
                else if (form === 'access-denied')
                    result = { status: 'access-denied' };
                else if (form === 'ready') {
                    if (automaticEnd - now() < fillBudget)
                        result = { status: 'budget-insufficient' };
                    else if (!await bridge(documentId) || await observer('install', documentId) !== 'installed')
                        result = { status: 'unknown-page' };
                    else {
                        observing = true;
                        // Recheck after observer setup, then again after the final document pin.
                        if (automaticEnd - now() < fillBudget)
                            result = { status: 'budget-insufficient' };
                        else {
                            at('submission');
                            const filled = await page('fill', documentId);
                            if (filled === 'challenge')
                                result = await humanCompletion();
                            else if (filled === 'access-denied')
                                result = { status: 'access-denied' };
                            else if (filled !== 'filled')
                                result = { status: automaticEnd - now() < fillBudget ? 'budget-insufficient' : 'unknown-page' };
                            else if ((readiness = await readyForSubmit(documentId))) {
                                // The credential was placed in the page but never submitted. Clear it and
                                // stay conservative: the worker suppresses this status.
                                try {
                                    await page('clear', documentId);
                                }
                                catch { }
                                result = { status: 'password-submit-not-ready', readiness };
                            }
                            else {
                                const submitted = await submit(documentId);
                                const dispatched = submitted === 'submit-dispatched' || submitted === 'submit-dispatched-error';
                                if (submitted === 'native-invalid')
                                    result = { status: 'password-native-invalid' };
                                else if (submitted === 'submit-not-reached')
                                    result = { status: 'password-submit-not-reached' };
                                else if (!dispatched)
                                    result = { status: 'password-effect-unknown' };
                                // Everything except a pre-click validity refusal shares one bounded
                                // observation and the same fresh account proof; no retry or extension.
                                if (submitted !== 'native-invalid') {
                                    at('response');
                                    const observationEnd = Math.min(workEnd, now() + hiltonRecoveryBudget.observation);
                                    while (now() < observationEnd && observed === 'pending') {
                                        check();
                                        try {
                                            const value = await bounded(observer('read', documentId), observationEnd - now());
                                            if (observed === 'pending' && value !== 'installed')
                                                observed = value;
                                        }
                                        catch (error) {
                                            // A successful or challenged login can replace the form before the
                                            // fixed response observer is read. The replacement is not success;
                                            // it only moves this one click to the independent fresh proof path.
                                            if (observed === 'pending' && error instanceof HotelFlowError && error.reason === 'site-changed') {
                                                observed = requestObserved ? 'response-unfinished' : 'no-request-observed';
                                                break;
                                            }
                                            // Global cancellation or the work deadline still fails. Any other read
                                            // failure is a finite unavailable observation; the same fresh proof
                                            // decides, with no retry of the read or the submit.
                                            if (signal.aborted || controller.signal.aborted || now() >= workEnd)
                                                throw error;
                                            if (observed === 'pending') {
                                                observed = requestObserved ? 'response-unfinished' : 'unknown-page';
                                                break;
                                            }
                                        }
                                        if (observed === 'pending')
                                            await pause(150, controller.signal);
                                    }
                                    if (observed === 'pending') {
                                        try {
                                            const terminal = await bounded(observer('stop', documentId), 2500);
                                            observed = terminal === 'pending' || terminal === 'installed' ? (requestObserved ? 'response-unfinished' : 'no-request-observed') : terminal;
                                        }
                                        catch {
                                            observed = requestObserved ? 'response-unfinished' : 'no-request-observed';
                                        }
                                    }
                                    // The single classified login response at the end of the observation
                                    // window; it must still be `accepted` when the result is returned.
                                    acceptedResponse = observed === 'accepted';
                                    // Fields were retained for the page handler; clear them now that the
                                    // observation window has ended. A challenge clears them inside the human
                                    // handoff, after its notification, so it is not cleared twice here.
                                    if (observed !== 'challenge') {
                                        try {
                                            await page('clear', documentId);
                                        }
                                        catch { }
                                    }
                                    if (observed === 'challenge') {
                                        effectKnown = true;
                                        result = await humanCompletion();
                                    }
                                    else if (observed === 'credential-rejected' || observed === 'access-denied') {
                                        effectKnown = true;
                                        result = { status: observed };
                                    }
                                    else {
                                        // A login request seen from the page outranks a handler error; only the
                                        // later fresh identity proof can turn either into success. Uncertain and
                                        // not-reached dispatches keep their conservative labels.
                                        if (submitted === 'submit-dispatched-error' && !requestObserved && (observed === 'no-request-observed' || observed === 'submit-no-request'))
                                            result = { status: 'password-submit-handler-error' };
                                        else if (dispatched) {
                                            if (observed === 'no-request-observed')
                                                result = { status: 'password-request-unobserved' };
                                            else if (observed === 'akamai-replay')
                                                result = { status: 'password-akamai-replay' };
                                            else if (observed === 'rhf-invalid')
                                                result = { status: 'password-rhf-invalid' };
                                            else if (observed === 'rhf-reset')
                                                result = { status: 'password-rhf-reset' };
                                            else if (observed === 'submit-no-request')
                                                result = { status: 'password-submit-no-request' };
                                            else if (observed === 'response-unfinished')
                                                result = { status: 'password-response-unfinished' };
                                            else if (observed === 'unknown-page')
                                                result = { status: 'password-response-unrecognized' };
                                        }
                                        at('fresh-document');
                                        let fresh: {
                                            documentId: string;
                                            natural: boolean;
                                        } | undefined;
                                        const navigationEnd = now() + hiltonRecoveryBudget.navigation;
                                        const settlementEnd = observed === 'accepted' ? Math.min(navigationEnd, now() + 2000) : now();
                                        try {
                                            fresh = await bounded(tabs.freshRecoveryDocument(tab, documentId, settlementEnd, navigationEnd), hiltonRecoveryBudget.navigation);
                                        }
                                        catch (error) {
                                            if (error instanceof HotelFlowError && ['timeout', 'site-changed'].includes(error.reason)) {
                                                if (result.status === 'unknown-page')
                                                    result = { status: 'password-effect-unknown' };
                                            }
                                            else
                                                throw error;
                                        }
                                        if (fresh?.documentId === documentId) {
                                            if (result.status === 'unknown-page')
                                                result = { status: 'password-effect-unknown' };
                                            fresh = undefined;
                                        }
                                        if (fresh) {
                                            at('final-account');
                                            const proofEnd = Math.min(workEnd, now() + hiltonRecoveryBudget.proof);
                                            let proofDocument = fresh.documentId;
                                            const currentProofDocument = async (): Promise<string | null> => {
                                                try {
                                                    return await bounded(tabs.recoveryDocument(tab!, undefined, false), Math.min(6500, proofEnd - now()));
                                                }
                                                catch (error) {
                                                    if (error instanceof HotelFlowError && error.stage === 'origin-mismatch')
                                                        throw error;
                                                    if (now() < proofEnd && (!(error instanceof HotelFlowError) || error.reason === 'site-changed'))
                                                        return null;
                                                    throw error;
                                                }
                                            };
                                            while (now() < proofEnd) {
                                                let answer: HiltonRecoveryResult | null;
                                                try {
                                                    answer = await bounded(verified(proofDocument), proofEnd - now());
                                                }
                                                catch (error) {
                                                    if (!(error instanceof HotelFlowError && error.reason === 'site-changed'))
                                                        throw error;
                                                    const replacement = await currentProofDocument();
                                                    if (replacement && replacement !== proofDocument)
                                                        proofDocument = replacement;
                                                    if (now() < proofEnd)
                                                        await pause(Math.min(150, proofEnd - now()), controller.signal);
                                                    continue;
                                                }
                                                if (now() >= proofEnd)
                                                    break;
                                                if (answer?.status === 'authenticated' || answer?.status === 'identity-mismatch' || answer?.status === 'access-denied' || answer?.status === 'challenge') {
                                                    result = answer;
                                                    break;
                                                }
                                                const replacement = await currentProofDocument();
                                                if (replacement && replacement !== proofDocument) {
                                                    proofDocument = replacement;
                                                    continue;
                                                }
                                                if (now() < proofEnd)
                                                    await pause(Math.min(150, proofEnd - now()), controller.signal);
                                            }
                                            if (result.status === 'unknown-page')
                                                result = { status: 'password-effect-unknown' };
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
    catch (error) {
        if (error instanceof HotelFlowError && error.stage)
            stage = error.stage;
        result = submittedOnce && !effectKnown ? { status: 'password-effect-unknown' } : { status: signal.aborted ? 'cancelled' : timedOut || now() >= workEnd ? 'timeout' : error instanceof HotelFlowError ? error.reason : 'unknown-page' };
    }
    finally {
        clearRecoveryCredential(request);
        observing = false;
        clearTimeout(timer);
        signal.removeEventListener('abort', abort);
        api.runtime.onMessage.removeListener(listener);
        controller.abort();
        // Closing the owned document removes both observers and any site input state.
        // Cleanup remains bounded even after cancellation or the human window ends.
    }
    const cleanupComplete = await tabs.close(hiltonRecoveryBudget.cleanup).catch(() => false);
    if (result.status !== 'authenticated')
        result = { ...result, phase, ...(stage && (['initial-account', 'final-account', 'verification'] as HiltonRecoveryPhase[]).includes(phase) ? { stage } : {}) };
    // A later conflicting observation downgrades `accepted` (the listener stops at finally).
    else
        result = { status: 'authenticated', proof: result.proof, passwordSubmission: passwordSubmission !== false && acceptedResponse && observed === 'accepted' ? true : passwordSubmission === false ? false : 'unknown', human };
    return { result: cleanupComplete ? result : { status: 'cleanup-failed', phase: 'cleanup' }, cleanupComplete };
}
