import { hotelAccountProof as proof } from '../../proof.js';
import { confirmed } from '../../account-consent.js';
import { HotelFlowError, hotelPause, type HotelBrowserApi } from '../../runtime.js';
import { validHotelRequest, type HotelAccountRequest, type HotelAccountResult, type HotelOperationOutcome, type HotelProgress } from '../../protocol.js';
import { IhgTabAdapter } from './tab-adapter.js';
import { ihgSiteInactiveIdentity, type IhgAccountInspection } from './account-page.js';
export async function performIhgAccount(request: HotelAccountRequest, api: HotelBrowserApi, signal: AbortSignal, notify: (event: HotelProgress) => void = () => { }): Promise<HotelOperationOutcome> {
    if (!validHotelRequest(request) || request.source !== 'ihg')
        return { result: { status: 'site-changed' }, cleanupComplete: true };
    const controller = new AbortController();
    let timedOut = false;
    const abort = () => controller.abort();
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted)
        abort();
    const deadline = Date.now() + (request.action === 'check' ? 35000 : 15 * 60 * 1000);
    const timer = setTimeout(() => { timedOut = true; controller.abort(); }, deadline - Date.now());
    const tabs = new IhgTabAdapter(api, controller.signal);
    let result: HotelAccountResult = { status: 'site-changed' };
    let state: IhgAccountInspection | undefined;
    try {
        if (request.action !== 'check')
            await tabs.initializeInteractivePermission();
        else
            await tabs.initialize();
        // Only the credential-free check may run beside a stale-generation anchor.
        const root = await tabs.openIhgAccount(request, request.action === 'check' ? { staleAnchor: 'ephemeral' } : {});
        let human = false, silentIhgRestoreAttempted = false, silentIhgRestorePending = false;
        const initialDeadline = Math.min(deadline, Date.now() + 20000);
        while (Date.now() < deadline) {
            tabs.check();
            state = await tabs.inspect(root, { human });
            if (state.state === 'authenticated') {
                if (request.action === 'check' && silentIhgRestorePending) {
                    silentIhgRestorePending = false;
                    await tabs.navigate(root, 'home');
                    await hotelPause(350, controller.signal);
                    continue;
                }
                const identity = state.identity;
                const accountProof = await proof(request.action === 'attach' ? request.salt : request.expected.salt, identity);
                if (request.action === 'attach') {
                    if (!await confirmed(request, identity, tabs, deadline, notify)) {
                        result = { status: 'cancelled' };
                        break;
                    }
                    // Consent does not authorize a different account or an expired session.
                    const rechecked = await tabs.inspect(root);
                    if (rechecked.state !== 'authenticated') {
                        result = { status: rechecked.state === 'pending' ? 'site-changed' : rechecked.state, ...(rechecked.stage ? { stage: rechecked.stage } : {}) };
                        break;
                    }
                    if (rechecked.identity !== identity) {
                        result = { status: 'identity-mismatch' };
                        break;
                    }
                    await tabs.ensureIhgSessionAnchor(root, { source: 'ihg', profile: request.profile, expected: accountProof });
                    result = { status: 'authenticated', proof: accountProof, confirmation: request.nonce };
                    break;
                }
                if (accountProof.identityDigest === request.expected.identityDigest) {
                    await tabs.ensureIhgSessionAnchor(root, { source: 'ihg', profile: request.profile, expected: request.expected });
                    result = { status: 'authenticated', proof: accountProof, confirmation: null };
                    break;
                }
                if (request.action === 'check') {
                    result = { status: 'identity-mismatch' };
                    break;
                }
                // Let the human correct the signed-in account on the owned page.
                if (!human) {
                    await tabs.ihgHumanHandoff(root, request);
                    await tabs.show(root);
                    human = true;
                    notify('login-required');
                }
            }
            else if (state.state === 'signed-out') {
                // v12: a check never clicks Sign In for a different registered SDK account.
                // A human login still completes only with the bound account (see above).
                const sdk = request.action === 'check' ? ihgSiteInactiveIdentity(state) : undefined;
                if (sdk !== undefined && request.action === 'check' && (await proof(request.expected.salt, sdk)).identityDigest !== request.expected.identityDigest) {
                    result = { status: 'identity-mismatch' };
                    break;
                }
                if (request.action === 'check') {
                    if (!silentIhgRestoreAttempted) {
                        silentIhgRestoreAttempted = true;
                        silentIhgRestorePending = true;
                        await tabs.navigate(root, 'login');
                        await hotelPause(350, controller.signal);
                        continue;
                    }
                    result = { status: 'signed-out', ...(state.stage ? { stage: state.stage } : {}) };
                    break;
                }
                if (!human) {
                    await tabs.ihgHumanHandoff(root, request);
                    await tabs.navigate(root, 'login');
                    await tabs.show(root);
                    human = true;
                    notify('login-required');
                }
            }
            else if (request.action !== 'check' && state.state === 'access-denied' && state.stage === 'ihg-human-verification') {
                if (!human) {
                    await tabs.ihgHumanHandoff(root, request);
                    await tabs.show(root);
                    human = true;
                    notify('login-required');
                }
            }
            else if (state.state !== 'pending') {
                result = { status: state.state, ...(state.stage ? { stage: state.stage } : {}) };
                break;
            }
            else if (!human && Date.now() >= initialDeadline) {
                // Only current missing-session evidence can prompt an explicitly requested login.
                if (request.action !== 'check' && (state.stage === 'native-session-missing' || state.stage === 'sdk-missing-login-app')) {
                    await tabs.navigate(root, 'login');
                    await tabs.show(root);
                    human = true;
                    notify('login-required');
                }
                else {
                    result = { status: 'site-changed', stage: state.stage };
                    break;
                }
            }
            await hotelPause(350, controller.signal);
        }
        if (Date.now() >= deadline)
            result = { status: 'timeout', ...(state?.state === 'pending' ? { stage: state.stage } : {}) };
    }
    catch (error) {
        const status = timedOut ? 'timeout' : error instanceof HotelFlowError ? error.reason : 'network-error';
        const stage = (error instanceof HotelFlowError ? error.stage : undefined) ?? (status === 'timeout' && state?.state === 'pending' ? state.stage : undefined);
        result = { status, ...(stage ? { stage } : {}) };
    }
    finally {
        clearTimeout(timer);
        signal.removeEventListener('abort', abort);
    }
    if (tabs.hasIhgHumanOwnership && result.status !== 'authenticated') {
        await tabs.retainIhgHuman();
        return { result, cleanupComplete: false, humanTabRetained: true };
    }
    const cleanupComplete = await tabs.close();
    return { result: cleanupComplete ? result : { status: 'cleanup-failed' }, cleanupComplete };
}
