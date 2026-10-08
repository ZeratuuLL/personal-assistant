import { MarriottTabAdapter, hotelEntryDocument } from './tab-adapter.js';
import { HotelFlowError, hotelBounded, type HotelBrowserApi } from '../../runtime.js';
import { marriottAccountPage, validMarriottAccountPageResult, type MarriottAccountPageResult } from './account-page.js';
import { validMarriottAccountDocumentURL, validMarriottAccountProofCommand, marriottAccountProofCleanupMs, type MarriottAccountProofCommand, type MarriottAccountProofResult, type MarriottAccountProofOutcome } from './account-protocol.js';
class MarriottAccountFailure extends Error {
    constructor(readonly outcome: MarriottAccountProofOutcome) { super(outcome); }
}
// The host-derived budget covers the whole operation; cleanup is reserved inside
// it, so the flow deadline is budget - cleanup and the caller is never overrun.
export async function performMarriottAccountProof(request: MarriottAccountProofCommand, api: HotelBrowserApi, signal: AbortSignal): Promise<MarriottAccountProofResult> {
    if (!validMarriottAccountProofCommand(request))
        throw new HotelFlowError('site-changed');
    const cleanupMs = marriottAccountProofCleanupMs(request.budgetMs), flowMs = request.budgetMs - cleanupMs;
    const started = Date.now(), deadline = started + flowMs, controller = new AbortController(), abort = () => controller.abort();
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted)
        abort();
    const watchdog = setTimeout(abort, flowMs);
    const result: MarriottAccountProofResult = { kind: 'marriott-account-proof-v1', source: 'marriott', profile: request.profile, outcome: 'network-error', stage: 'initialize', elapsedMs: 0, settleObservation: 'none', proof: null, cleanupComplete: false, branch: null, unavailable: null };
    // Diagnostic only: name which proof read and which fixed endpoint read was
    // signed-out, or (v8) which fixed read and failure class was unavailable.
    const signedOutBranch = (read: 'first-read' | 'second-read', value: MarriottAccountPageResult) => { if (value.state === 'signed-out' && value.reason)
        result.branch = `${read}:${value.reason}`; if (value.state === 'unavailable' && value.failure)
        result.unavailable = { proofRead: read, ...value.failure }; };
    let owner: MarriottTabAdapter | undefined, id: number | undefined;
    const check = (end = deadline) => { if (signal.aborted)
        throw new MarriottAccountFailure('cancelled'); if (controller.signal.aborted || Date.now() >= Math.min(end, deadline))
        throw new MarriottAccountFailure('timeout'); };
    const bounded = async <T>(operation: () => Promise<T>, budget: number, end = deadline): Promise<T> => {
        check(end);
        const operationEnd = Math.min(end, deadline, Date.now() + budget), limit = operationEnd - Date.now();
        if (limit <= 0)
            throw new MarriottAccountFailure('timeout');
        const value = await hotelBounded(operation(), limit, controller.signal);
        check(operationEnd);
        return value;
    };
    const pause = async (milliseconds: number, end = deadline) => {
        check(end);
        let timer: ReturnType<typeof setTimeout> | undefined;
        const delay = Math.min(milliseconds, Math.max(1, end - Date.now()));
        try {
            await hotelBounded(new Promise<void>(resolve => { timer = setTimeout(resolve, delay); }), delay + 1000, controller.signal);
        }
        finally {
            clearTimeout(timer);
        }
        if (signal.aborted)
            throw new MarriottAccountFailure('cancelled');
        if (controller.signal.aborted)
            throw new MarriottAccountFailure('timeout');
    };
    type Pin = {
        href: string;
        documentId: string;
    };
    const tab = async (end: number) => { const value = await bounded(() => api.tabs.get(id!), 2000, end); if (!value || value.id !== id)
        throw new MarriottAccountFailure('context-changed'); return value; };
    const pin = async (original?: Pin, end = deadline): Promise<Pin | null> => {
        const before = await tab(end);
        if (before.pendingUrl) {
            result.settleObservation = 'pending';
            if (original)
                throw new MarriottAccountFailure('context-changed');
            return null;
        }
        if (!before.url || before.url === 'about:blank') {
            result.settleObservation = 'blank';
            if (original)
                throw new MarriottAccountFailure('context-changed');
            return null;
        }
        if (!validMarriottAccountDocumentURL(before.url) || original && before.url !== original.href) {
            try {
                result.settleObservation = new URL(before.url).origin === 'https://www.marriott.com' ? 'same-origin-other' : 'other-origin';
            }
            catch {
                result.settleObservation = 'other-origin';
            }
            throw new MarriottAccountFailure('context-changed');
        }
        const rows = await bounded(() => api.scripting.executeScript({ target: { tabId: id!, ...(original ? { documentIds: [original.documentId] } : {}) }, injectImmediately: true, world: 'ISOLATED', func: hotelEntryDocument, args: ['marriott'] }), 2500, end);
        const row = Array.isArray(rows) && rows.length === 1 ? rows[0] : undefined;
        if (typeof row?.documentId !== 'string' || !row.documentId || !['ready', 'loading'].includes(String(row.result))) {
            result.settleObservation = 'script-unavailable';
            throw new MarriottAccountFailure('context-changed');
        }
        if (original && row.documentId !== original.documentId)
            throw new MarriottAccountFailure('context-changed');
        result.settleObservation = row.result === 'ready' ? 'exact-ready' : 'exact-loading';
        const after = await tab(end);
        if (after.pendingUrl || after.url !== before.url || row.result !== 'ready') {
            if (original)
                throw new MarriottAccountFailure('context-changed');
            return null;
        }
        return { href: before.url, documentId: row.documentId };
    };
    // One read within [now, end]: a closing-pin reserve proportional to the window
    // (1.5s..6.5s, the pin's worst case) is withheld from the page. Pins run
    // bounded by the window rather than requiring their worst case to start; an
    // overrun is a truthful timeout, never a proof.
    const readProof = async (original: Pin, end: number) => {
        const reserve = Math.min(6500, Math.max(1500, Math.floor((end - Date.now()) / 4)));
        await pin(original, end);
        const pageEnd = end - reserve, pageBudget = Math.floor(pageEnd - Date.now()) - 250;
        if (pageBudget < 1000)
            throw new MarriottAccountFailure('timeout');
        const rows = await bounded(() => api.scripting.executeScript({ target: { tabId: id!, documentIds: [original.documentId] }, injectImmediately: true, world: 'ISOLATED', func: marriottAccountPage, args: [original.href, request.salt, Math.min(60000, pageBudget)] }), pageBudget + 250, pageEnd);
        const row = Array.isArray(rows) && rows.length === 1 ? rows[0] : undefined;
        if (row?.documentId !== original.documentId)
            throw new MarriottAccountFailure('context-changed');
        if (!validMarriottAccountPageResult(row.result))
            throw new MarriottAccountFailure('invalid-response');
        await pin(original, end);
        return row.result;
    };
    try {
        owner = new MarriottTabAdapter(api, controller.signal);
        await bounded(() => owner!.initialize(), 6000);
        result.stage = 'navigation';
        id = await bounded(() => owner!.openMarriottHome(), 8000);
        result.stage = 'settle';
        const settleEnd = Math.min(deadline, Date.now() + 12000);
        let previous: Pin | null = null, original: Pin | null = null;
        while (Date.now() < settleEnd) {
            const found = await pin(undefined, settleEnd);
            if (found && previous && found.href === previous.href && found.documentId === previous.documentId) {
                original = found;
                break;
            }
            previous = found;
            await pause(250, settleEnd);
        }
        if (!original)
            throw new MarriottAccountFailure('timeout');
        // Split what is left: the first read may use half of it after the fixed 3s
        // wait, so it can never consume the second read's share.
        result.stage = 'first-read';
        const first = await readProof(original, Date.now() + Math.floor((deadline - 1000 - Date.now() - 3000) / 2));
        if (first.state !== 'ready') {
            signedOutBranch('first-read', first);
            throw new MarriottAccountFailure(first.state);
        }
        // The full 3s gap is required; a shortened wait is a timeout, not a proof.
        result.stage = 'wait';
        if (deadline - 1000 - Date.now() < 3000 + 1000)
            throw new MarriottAccountFailure('timeout');
        await pause(3000, deadline - 1000);
        result.stage = 'second-read';
        const second = await readProof(original, deadline - 1000);
        if (second.state !== 'ready') {
            signedOutBranch('second-read', second);
            throw new MarriottAccountFailure(second.state);
        }
        if (second.candidate !== first.candidate)
            throw new MarriottAccountFailure('context-changed');
        // No account proof is returned once the flow deadline has passed.
        check();
        result.proof = { salt: request.salt, identityDigest: second.candidate! };
        result.outcome = 'authenticated';
    }
    catch (error) {
        result.outcome = signal.aborted ? 'cancelled' : Date.now() >= deadline ? 'timeout' : error instanceof MarriottAccountFailure ? error.outcome :
            error instanceof HotelFlowError && ['permission-required', 'browser-required', 'cancelled', 'timeout'].includes(error.reason) ? error.reason as MarriottAccountProofOutcome : 'network-error';
    }
    finally {
        clearTimeout(watchdog);
        signal.removeEventListener('abort', abort);
        controller.abort();
        result.cleanupComplete = owner ? await owner.close(cleanupMs) : true;
    }
    if (!result.cleanupComplete) {
        result.outcome = 'cleanup-failed';
        result.stage = 'cleanup';
        result.proof = null;
    }
    else if (signal.aborted) {
        result.outcome = 'cancelled';
        result.stage = 'cleanup';
        result.proof = null;
    }
    else if (['authenticated', 'signed-out', 'access-denied', 'unavailable'].includes(result.outcome))
        result.stage = 'complete';
    if (result.outcome !== 'authenticated')
        result.proof = null;
    // A branch describes only a final signed-out outcome; the unavailable detail only
    // a final unavailable outcome.
    if (result.outcome !== 'signed-out')
        result.branch = null;
    if (result.outcome !== 'unavailable')
        result.unavailable = null;
    result.elapsedMs = Math.min(70000, Math.max(0, Math.round(Date.now() - started)));
    return result;
}
