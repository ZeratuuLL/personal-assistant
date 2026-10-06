import { MarriottTabAdapter } from './tab-adapter.js';
import { HotelFlowError, hotelBounded, hotelPause, type HotelBrowserApi, type HotelTab } from '../../runtime.js';
import { marriottRecoveryPage, marriottRecoveryShape, type MarriottRecoveryPageState } from './account-page.js';
import { clearRecoveryCredential, recoveryHumanTimeoutMs, validMarriottRecoveryOperation, validMarriottFormShape, type MarriottResponseReason, type MarriottRecoveryOperation, type HiltonRecoveryResult, type HiltonRecoveryProgress, type MarriottFormShape, type MarriottFormStage } from '../../recovery-protocol.js';
const loginUrl = 'https://www.marriott.com/sign-in.mi', cleanupMs = 8000;
// v7: the post-click window in which the pinned login document may read unknown.
export const marriottResponseSettleMs = 8000;
const responseSettleMs = marriottResponseSettleMs;
// After the one acknowledged click only: when the owned tab leaves the pinned login
// document, its navigation is allowed to settle for one absolute window before the
// tab is closed, so a site redirect is not cut off. The result stays unknown.
export const marriottDepartureSettleMs = 10000;
const marriottOrigin = 'https://www.marriott.com';
// A password click never proves authentication. This operation reports only
// known terminal form states or an unknown effect; the native worker performs
// a separate account-proof operation before it may establish a binding.
export async function performMarriottRecovery(request: MarriottRecoveryOperation, api: HotelBrowserApi, signal: AbortSignal, notify: (event: HiltonRecoveryProgress) => void = () => { }): Promise<{
    result: HiltonRecoveryResult;
    cleanupComplete: boolean;
}> {
    if (!validMarriottRecoveryOperation(request)) {
        clearRecoveryCredential(request);
        return { result: { status: 'site-changed' }, cleanupComplete: true };
    }
    const controller = new AbortController(), abort = () => controller.abort();
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted)
        abort();
    let workEnd = Date.now() + request.automaticTimeoutMs - cleanupMs, timer: ReturnType<typeof setTimeout> | undefined, owner: MarriottTabAdapter | undefined, id: number | undefined, documentId: string | undefined, submitted = false;
    let result: HiltonRecoveryResult = { status: 'unknown-page' };
    const arm = () => { clearTimeout(timer); timer = setTimeout(() => controller.abort(), Math.max(1, workEnd - Date.now())); };
    arm();
    const check = () => { if (signal.aborted || controller.signal.aborted)
        throw new HotelFlowError(signal.aborted ? 'cancelled' : 'timeout'); if (Date.now() >= workEnd)
        throw new HotelFlowError('timeout'); };
    const bounded = <T>(promise: Promise<T>, ms: number) => { check(); return hotelBounded(promise, Math.min(ms, Math.max(1, workEnd - Date.now())), controller.signal); };
    // Which existing check made the last pin return null (diagnostic only; the
    // checks and results are unchanged): no committed URL, another origin, another
    // Marriott URL, or no ready document.
    let pinMiss: MarriottResponseReason | null = null;
    const pin = async (original?: string): Promise<{
        href: string;
        documentId: string;
    } | null> => {
        pinMiss = null;
        const tab = await bounded(api.tabs.get(id!), 2000);
        if (!tab || tab.id !== id)
            throw new HotelFlowError('site-changed');
        if (tab.pendingUrl || !tab.url || tab.url === 'about:blank') {
            pinMiss = 'pending';
            return null;
        }
        let url: URL;
        try {
            url = new URL(tab.url);
        }
        catch {
            throw new HotelFlowError('site-changed');
        }
        if (url.origin !== 'https://www.marriott.com') {
            pinMiss = 'origin';
            return null;
        }
        if (url.pathname !== '/sign-in.mi' || url.search || url.hash) {
            pinMiss = 'path';
            return null;
        }
        const rows = await bounded(api.scripting.executeScript({ target: { tabId: id!, ...(original ? { documentIds: [original] } : {}) }, injectImmediately: true, world: 'ISOLATED', func: () => document.readyState, args: [] }), 2500), row = rows.length === 1 ? rows[0] : undefined;
        if (typeof row?.documentId !== 'string' || !row.documentId || !['interactive', 'complete'].includes(String(row.result))) {
            pinMiss = 'document';
            return null;
        }
        if (original && row.documentId !== original)
            throw new HotelFlowError('site-changed');
        return { href: tab.url, documentId: row.documentId };
    };
    // A fill-submit carries one absolute expiry, at most 3500ms after dispatch and
    // a margin before the flow's own end; the page refuses to write or click after
    // it, and this side stops waiting shortly after it.
    const submissionMarginMs = 500;
    const page = async (action: 'inspect' | 'fill-submit' | 'clear', pin: {
        href: string;
        documentId: string;
    }, expiry?: number): Promise<MarriottRecoveryPageState> => {
        check();
        let pending: ReturnType<HotelBrowserApi['scripting']['executeScript']>;
        try {
            pending = api.scripting.executeScript({ target: { tabId: id!, documentIds: [pin.documentId] }, injectImmediately: true, world: 'ISOLATED', func: marriottRecoveryPage, args: action === 'fill-submit' && request.action === 'recover' ? [pin.href, action, request.credential, expiry] : [pin.href, action] });
        }
        finally {
            if (action === 'fill-submit')
                clearRecoveryCredential(request);
        }
        const rows = await bounded(pending, action === 'fill-submit' && expiry !== undefined ? Math.max(1, expiry - Date.now() + submissionMarginMs) : 4000), row = rows.length === 1 ? rows[0] : undefined;
        return row?.documentId === pin.documentId && ['ready', 'submitted', 'submit-unavailable', 'challenge', 'credential-rejected', 'access-denied', 'unknown-page'].includes(String(row.result)) ? row.result as MarriottRecoveryPageState : 'unknown-page';
    };
    // Read-only shape of the pinned document; anything unexpected is undefined.
    const shape = async (pin: {
        href: string;
        documentId: string;
    }): Promise<MarriottFormShape | undefined> => {
        check();
        const rows = await bounded(api.scripting.executeScript({ target: { tabId: id!, documentIds: [pin.documentId] }, injectImmediately: true, world: 'ISOLATED', func: marriottRecoveryShape, args: [pin.href] }), 4000), row = rows.length === 1 ? rows[0] : undefined;
        return row?.documentId === pin.documentId && validMarriottFormShape(row.result) ? row.result : undefined;
    };
    // `response` is this observation loop, entered after the one credential click or
    // for a manual/challenge observation. An unknown-effect exit names only how the
    // loop stopped (`marriott-response-*`), never whether a password was submitted.
    const unknown = (reason: MarriottResponseReason): HiltonRecoveryResult => ({ status: 'password-effect-unknown', phase: 'response', stage: `marriott-response-${reason}` });
    // A committed or pending http(s) URL on another origin; unparseable or non-web
    // addresses (about:blank, browser error pages) are not treated as an origin.
    const foreign = (href: string | undefined) => { if (!href)
        return false; try {
        const url = new URL(href);
        return ['http:', 'https:'].includes(url.protocol) && url.origin !== marriottOrigin;
    }
    catch {
        return false;
    } };
    // One absolute window after the tab left the pinned login document (pending, another
    // path or another document): read-only `tabs.get` samples every 350ms, each capped to
    // the window's remainder, until two consecutive samples show the same committed URL,
    // no pending URL and a complete load. URL changes never extend the window. A foreign
    // pending or committed URL ends it at once as `origin`. Only an exact settled login
    // page gets one read-only reinspection for an existing terminal state; otherwise the
    // original unknown stage is kept. No fill, click, navigation or display happens.
    const settleDeparture = async (reason: 'pending' | 'path' | 'document'): Promise<HiltonRecoveryResult> => {
        const until = Math.min(Date.now() + marriottDepartureSettleMs, workEnd - 1000);
        let previous: string | undefined, settled: string | undefined;
        while (Date.now() < until) {
            check();
            let tab: HotelTab | undefined;
            try {
                tab = await hotelBounded(api.tabs.get(id!), Math.max(1, until - Date.now()), controller.signal);
            }
            catch (error) {
                if (signal.aborted || controller.signal.aborted)
                    throw error;
                if (error instanceof HotelFlowError && error.reason === 'timeout')
                    break;
                return unknown(reason);
            }
            if (!tab || tab.id !== id)
                return unknown(reason);
            if (foreign(tab.pendingUrl) || foreign(tab.url))
                return unknown('origin');
            const key = !tab.pendingUrl && tab.url && tab.url !== 'about:blank' && tab.status === 'complete' ? tab.url : undefined;
            if (key !== undefined && key === previous) {
                settled = key;
                break;
            }
            previous = key;
            const pause = Math.min(350, until - Date.now());
            if (pause <= 0)
                break;
            await hotelPause(pause, controller.signal);
        }
        if (settled !== undefined) {
            let exact = false;
            try {
                const url = new URL(settled);
                exact = url.origin === marriottOrigin && url.pathname === '/sign-in.mi' && !url.search && !url.hash;
            }
            catch { }
            if (exact && workEnd - Date.now() > 1000) {
                const current = await pin().catch(error => { if (signal.aborted)
                    throw error; return null; });
                if (current) {
                    const state = await page('inspect', current).catch(error => { if (signal.aborted)
                        throw error; return 'unknown-page' as const; });
                    if (state === 'credential-rejected' || state === 'access-denied')
                        return { status: state, phase: 'response' };
                    if (state === 'challenge')
                        return observe(current, true);
                }
            }
        }
        return unknown(reason);
    };
    const observe = async (pinValue: {
        href: string;
        documentId: string;
    }, human = false): Promise<HiltonRecoveryResult> => {
        let unknownSince: number | undefined;
        if (human) {
            workEnd = Date.now() + recoveryHumanTimeoutMs;
            arm();
            notify('verification-ready');
            await bounded(owner!.show(id!), 12000);
        }
        // Only after the one acknowledged click (never manual/challenge observation) does a
        // departure from the login document get the bounded settle window above.
        const departed = (reason: 'pending' | 'path' | 'document') => submitted && !human ? settleDeparture(reason) : Promise.resolve(unknown(reason));
        while (Date.now() < workEnd) {
            check();
            let threw = false as boolean;
            const current = await pin().catch(() => { threw = true; return null; });
            if (!current) {
                const reason = threw ? 'pin-error' : pinMiss ?? 'pin-error';
                return reason === 'pending' || reason === 'path' || reason === 'document' ? departed(reason) : unknown(reason);
            }
            if (current.documentId !== pinValue.documentId)
                return departed('document');
            if (current.href !== pinValue.href)
                return departed('path');
            const state = await page('inspect', current);
            if (state === 'challenge') {
                if (human) {
                    await hotelPause(350, controller.signal);
                    continue;
                }
                return observe(current, true);
            }
            if (state === 'credential-rejected' || state === 'access-denied')
                return { status: state, phase: 'response' };
            if (state === 'unknown-page') {
                // v7: after the one click only (never manual/challenge observation), the same
                // pinned login document may read unknown while the site processes the sign-in
                // (disabled fields, spinner). Keep polling read-only for one window of at most
                // 8s from the first unknown, ending at least 1s before this flow's own end.
                // No refill, reclick or other read; a persisting unknown keeps its stage.
                if (submitted && !human) {
                    unknownSince ??= Date.now();
                    if (Date.now() - unknownSince < responseSettleMs && workEnd - Date.now() > 1000) {
                        await hotelPause(350, controller.signal);
                        continue;
                    }
                }
                return unknown('page-unknown');
            }
            await hotelPause(350, controller.signal);
        }
        return submitted ? unknown('deadline') : { status: 'timeout', phase: 'form' };
    };
    try {
        if (request.automaticTimeoutMs <= cleanupMs + 6000)
            result = { status: 'budget-insufficient' };
        else {
            owner = new MarriottTabAdapter(api, controller.signal);
            await bounded(owner.initialize(), 6000);
            id = await bounded(owner.openMarriottLogin(), 8000);
            const settleEnd = Math.min(workEnd, Date.now() + 12000);
            let previous: string | undefined, pinned: {
                href: string;
                documentId: string;
            } | null = null;
            while (Date.now() < settleEnd) {
                const current = await pin();
                if (current && previous === current.documentId) {
                    pinned = current;
                    break;
                }
                previous = current?.documentId;
                await hotelPause(250, controller.signal);
            }
            if (!pinned)
                result = { status: 'unknown-page', phase: 'login-document' };
            else {
                const initial = await page('inspect', pinned);
                if (initial === 'challenge')
                    result = await observe(pinned, true);
                else if (initial === 'credential-rejected' || initial === 'access-denied')
                    result = { status: initial, phase: 'form' };
                // Pre-fill refusal: one read-only shape read names the first failing check.
                else if (initial !== 'ready') {
                    const value = await shape(pinned).catch(() => undefined);
                    result = { status: 'unknown-page', phase: 'form', ...(value && value.reason !== 'ready' ? { stage: `marriott-form-${value.reason}` as MarriottFormStage } : {}) };
                }
                else if (request.action === 'manual')
                    result = await observe(pinned, true);
                else {
                    // Deterministic refusal before the credential leaves this context: the
                    // submission needs at least 1000ms before the flow's own end minus margin.
                    const expiry = Math.min(workEnd - submissionMarginMs, Date.now() + 3500);
                    if (expiry - Date.now() < 1000) {
                        result = { status: 'budget-insufficient', phase: 'submission' };
                    }
                    else {
                        const submittedState = await page('fill-submit', pinned, expiry);
                        submitted = submittedState === 'submitted'; // Filled, but the site never enabled its button: no click happened.
                        result = submitted ? await observe(pinned) : submittedState === 'submit-unavailable' ? { status: 'password-submit-not-ready', phase: 'submission' } : { status: submittedState === 'challenge' ? 'challenge' : submittedState === 'credential-rejected' ? 'credential-rejected' : submittedState === 'access-denied' ? 'access-denied' : 'unknown-page', phase: 'submission' };
                    }
                }
            }
        }
    }
    catch (error) {
        result = { status: signal.aborted ? 'cancelled' : error instanceof HotelFlowError && ['cancelled', 'timeout', 'permission-required', 'browser-required'].includes(error.reason) ? error.reason as 'cancelled' | 'timeout' | 'permission-required' | 'browser-required' : 'network-error' };
    }
    finally {
        clearRecoveryCredential(request);
        clearTimeout(timer);
        signal.removeEventListener('abort', abort);
        controller.abort();
    }
    const cleanupComplete = owner ? await owner.close(cleanupMs) : true;
    if (!cleanupComplete)
        result = { status: 'cleanup-failed', phase: 'cleanup' };
    return { result, cleanupComplete };
}
