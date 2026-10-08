import { hotelAccountProof as proof } from '../../proof.js';
import { confirmed } from '../../account-consent.js';
import { HotelFlowError, hotelPause, type HotelBrowserApi } from '../../runtime.js';
import { validHotelRequest, type HotelAccountRequest, type HotelAccountResult, type HotelOperationOutcome, type HotelProgress } from '../../protocol.js';
import { HiltonTabAdapter } from './tab-adapter.js';
import type { HiltonInspection } from './account-page.js';
export async function performHiltonAccount(request: HotelAccountRequest, api: HotelBrowserApi, signal: AbortSignal, notify: (event: HotelProgress) => void = () => { }): Promise<HotelOperationOutcome> {
    if (!validHotelRequest(request) || request.source !== 'hilton')
        return { result: { status: 'site-changed' }, cleanupComplete: true };
    const controller = new AbortController();
    let timedOut = false;
    const abort = () => controller.abort();
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted)
        abort();
    const deadline = Date.now() + (request.action === 'check' ? 35000 : 15 * 60 * 1000);
    const timer = setTimeout(() => { timedOut = true; controller.abort(); }, deadline - Date.now());
    const tabs = new HiltonTabAdapter(api, controller.signal);
    let result: HotelAccountResult = { status: 'site-changed' };
    let state: HiltonInspection | undefined;
    try {
        await tabs.initialize();
        const root = await tabs.open('home');
        let human = false;
        const initialDeadline = Math.min(deadline, Date.now() + 20000);
        while (Date.now() < deadline) {
            tabs.check();
            state = await tabs.inspect(root, { human });
            if (state.state === 'authenticated') {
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
                    result = { status: 'authenticated', proof: accountProof, confirmation: request.nonce };
                    break;
                }
                if (accountProof.identityDigest === request.expected.identityDigest) {
                    result = { status: 'authenticated', proof: accountProof, confirmation: null };
                    break;
                }
                if (request.action === 'check') {
                    result = { status: 'identity-mismatch' };
                    break;
                }
                // Let the human correct the signed-in account on the owned page.
                if (!human) {
                    await tabs.show(root);
                    human = true;
                    notify('login-required');
                }
            }
            else if (state.state === 'signed-out') {
                if (request.action === 'check') {
                    result = { status: 'signed-out', ...(state.stage ? { stage: state.stage } : {}) };
                    break;
                }
                if (!human) {
                    await tabs.navigate(root, 'login');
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
    if ((request.action === 'manual' || request.action === 'check'))
        result = { ...result, loginObservation: tabs.loginObservation };
    const cleanupComplete = await tabs.close();
    return { result: cleanupComplete ? result : (request.action === 'manual' || request.action === 'check') ? { status: 'cleanup-failed', loginObservation: tabs.loginObservation } : { status: 'cleanup-failed' }, cleanupComplete };
}
