import { HotelFlowError, MarriottDestinationFlowError, hotelBounded, hotelPause, type HotelActivationPin, type HotelBrowserApi, type HotelTabs } from '../../tabs.js';
import { marriottRoomPointsPage, validMarriottRoomPointsPageResult, type MarriottRoomPointsMode, type MarriottRoomPointsPageResult } from './room-points-page.js';
import { marriottRoomExpandMs, type MarriottRoomRatesQuery } from './room-rates-page.js';
import { unverifiedMarriottRoomPoints, type MarriottRoomPointsPart } from './protocol.js';
export const marriottRoomPointsPath = '/reservation/rateListMenu.mi';
// After the cash room step on the same owned tab: the room page `landing` it verified, and
// the proven cash room (name and text) when it has one. Steps, each clipped to `end`:
// two identical read-only inspections with points unchecked; one native click on the
// header's "Edit" (skipped when the search form is already open); two identical
// inspections of the same document proving the form's one submit control ("Update Search"
// or the room page's bound "Update") with points still unchecked; one native click on the
// visible public `useRewardsPoints` box; two identical inspections confirming it checked;
// one native click on that same form submit control;
// then up to 12s for exactly one new site-driven same-origin /reservation/rateListMenu.mi
// document (the unchanged original document never counts), proven by two identical pins
// and inspections with points checked; then one `read` injection on one named reward room.
// A lost acknowledgement is observed, never repeated. Nothing navigates or replays; only
// cancellation throws.
export async function performMarriottRoomPoints(tabs: HotelTabs, api: HotelBrowserApi, id: number, landing: HotelActivationPin, query: MarriottRoomRatesQuery, hotel: string, cash: {
    name: string | null;
    rows: string[] | null;
}, end: number, signal: AbortSignal): Promise<MarriottRoomPointsPart> {
    const stop = unverifiedMarriottRoomPoints;
    const named: Record<string, MarriottRoomPointsPart['reason']> = { 'header-mismatch': 'header-mismatch', 'points-control-unverified': 'points-control-unverified', 'points-mode-active': 'points-mode-unverified', 'points-mode-unverified': 'points-mode-unverified', 'room-missing': 'room-missing', 'room-replaced': 'room-replaced', 'context-changed': 'context-changed' };
    const failure = (outcome: string, fallback: MarriottRoomPointsPart['reason']) => stop(named[outcome] ?? fallback);
    const exact = (a: HotelActivationPin | null, b: HotelActivationPin) => a?.documentId === b.documentId && a.href === b.href;
    const pinned = async (pin: HotelActivationPin) => exact(await tabs.marriottDestinationDocument(id, pin, 'final-pin', undefined, undefined, end), pin);
    // Every injection is pinned to its exact document and address before and after it runs.
    const run = async (pin: HotelActivationPin, mode: MarriottRoomPointsMode, budget: number, deadline = 0): Promise<MarriottRoomPointsPageResult> => {
        if (!await pinned(pin))
            return { outcome: 'context-changed' };
        if (budget <= 0)
            throw new HotelFlowError('timeout');
        const rows = await hotelBounded(api.scripting.executeScript({ target: { tabId: id, documentIds: [pin.documentId] }, injectImmediately: true, world: 'ISOLATED', func: marriottRoomPointsPage, args: [pin.href, query, hotel, mode, cash.name, cash.rows, deadline] }), budget, signal);
        const row = Array.isArray(rows) && rows.length === 1 ? rows[0] : undefined, value: unknown = row?.result;
        if (row?.documentId !== pin.documentId || !validMarriottRoomPointsPageResult(value, mode))
            return { outcome: 'context-changed' };
        return await pinned(pin) ? value : { outcome: 'context-changed' };
    };
    const budget = () => Math.min(2500, end - Date.now());
    let stage: 'ready' | 'edit' | 'form' | 'select' | 'confirm' | 'submit' | 'mode' | 'read' = 'ready';
    // Two identical read-only inspections of the original room page with the wanted box state
    // (and, when `form` is set, the search form's one submit control too).
    const confirmed = async (points: boolean, form = false): Promise<MarriottRoomPointsPageResult | null> => {
        let previous: string | null = null;
        for (const until = Math.min(end, Date.now() + 4000); Date.now() < until;) {
            const now = await run(landing, 'inspect', budget());
            if (now.outcome !== 'ready')
                return now;
            if (now.points !== points) {
                previous = null;
                if (!points)
                    return now;
            }
            else if (form && !now.form)
                previous = null;
            else {
                const key = JSON.stringify(now);
                if (key === previous)
                    return now;
                previous = key;
            }
            if (Date.now() + 250 >= until)
                break;
            await hotelPause(250, signal);
        }
        return null;
    };
    try {
        // 1. The verified cash room page, still in cash mode.
        const ready = await confirmed(false);
        if (!ready)
            return stop('timeout');
        if (ready.outcome !== 'ready')
            return failure(ready.outcome, 'context-changed');
        if (ready.points)
            return stop('points-mode-unverified');
        // 2. One native "Edit" to open the header search form (none if it is already open); a
        // lost acknowledgement is only observed on this same document, never clicked again.
        stage = 'edit';
        let opened: MarriottRoomPointsPageResult | null = null;
        try {
            opened = await run(landing, 'open-search', budget());
        }
        catch (error) {
            if (signal.aborted)
                throw error;
        }
        if (opened && opened.outcome !== 'issued' && opened.outcome !== 'not-needed')
            return failure(opened.outcome, 'points-control-unverified');
        // 3. The same document proves the form's one submit control before the box is touched
        // (present, possibly still disabled; it must be enabled when it is clicked in step 4).
        stage = 'form';
        const form = await confirmed(false, true);
        if (!form)
            return stop('points-control-unverified');
        if (form.outcome !== 'ready')
            return failure(form.outcome, 'points-control-unverified');
        if (form.points)
            return stop('points-mode-unverified');
        // 4. One native click on the box; a lost acknowledgement may still have clicked.
        stage = 'select';
        let issued: MarriottRoomPointsPageResult | null = null;
        try {
            issued = await run(landing, 'select-points', budget());
        }
        catch (error) {
            if (signal.aborted)
                throw error;
        }
        if (issued && issued.outcome !== 'issued')
            return failure(issued.outcome, 'points-actuation-unverified');
        // 3. The same document confirms the box checked before the form is submitted.
        stage = 'confirm';
        const checked = await confirmed(true);
        if (!checked)
            return stop('points-mode-unverified');
        if (checked.outcome !== 'ready')
            return failure(checked.outcome, 'points-mode-unverified');
        // 4. One native click on the form's submit control; a lost acknowledgement may still have submitted.
        stage = 'submit';
        let submitted: MarriottRoomPointsPageResult | null = null;
        try {
            submitted = await run(landing, 'submit-points', budget());
        }
        catch (error) {
            if (signal.aborted)
                throw error;
        }
        if (submitted && submitted.outcome !== 'issued')
            return failure(submitted.outcome, 'points-actuation-unverified');
        // 5. Points mode on exactly one new site-driven room page document. The original
        // document never counts, and changing documents or other paths are refused.
        stage = 'mode';
        const settleEnd = Math.min(end, Date.now() + 12000);
        let candidate: string | null = null, target: HotelActivationPin | null = null, other: string | null = null, last: string | null = null;
        while (Date.now() < settleEnd) {
            let doc: HotelActivationPin | null = null;
            try {
                doc = await tabs.marriottDestinationDocument(id, undefined, 'initial-pin', undefined, undefined, settleEnd);
            }
            catch (error) {
                if (signal.aborted)
                    throw error;
                if (error instanceof HotelFlowError && error.reason === 'timeout')
                    break;
                return stop(error instanceof MarriottDestinationFlowError && error.diagnostic.reason === 'origin-mismatch' ? 'foreign-landing' : 'landing-unverified');
            }
            if (doc) {
                let path = '';
                try {
                    const url = new URL(doc.href);
                    path = url.origin === 'https://www.marriott.com' && !url.username && !url.password ? url.pathname : '';
                }
                catch { }
                if (path !== marriottRoomPointsPath)
                    return stop(path ? 'landing-unverified' : 'foreign-landing');
                // The original document is only "not yet"; at most one new document may follow it.
                if (doc.documentId === landing.documentId) {
                    candidate = null;
                    if (Date.now() + 250 >= settleEnd)
                        break;
                    await hotelPause(250, signal);
                    continue;
                }
                if (other !== null && other !== doc.documentId)
                    return stop('landing-unverified');
                other = doc.documentId;
                let now: MarriottRoomPointsPageResult;
                try {
                    now = await run(doc, 'inspect', budget());
                }
                catch (error) {
                    if (signal.aborted)
                        throw error;
                    if (error instanceof MarriottDestinationFlowError && error.diagnostic.reason === 'origin-mismatch')
                        return stop('foreign-landing');
                    // A read can race the site's own navigation after the one points click.
                    // Re-observe the next document; never repeat the action or relax its checks.
                    // One read-only inspection outlasting its own budget while the site re-renders is
                    // observed again inside the same settle window; nothing is clicked again.
                    const transient = !(error instanceof HotelFlowError) || (error instanceof MarriottDestinationFlowError && ['document-not-ready', 'document-changed', 'url-changed', 'script-failed'].includes(error.diagnostic.reason)) || (error.reason === 'timeout' && Date.now() < settleEnd);
                    if (!transient)
                        throw error;
                    now = { outcome: 'context-changed' };
                }
                if (now.outcome === 'ready' && now.points) {
                    const key = JSON.stringify([doc.documentId, doc.href]);
                    if (key === candidate) {
                        target = doc;
                        break;
                    }
                    candidate = key;
                }
                else {
                    candidate = null;
                    if (now.outcome === 'ready')
                        last = 'points-mode-unverified';
                    else if (now.outcome !== 'context-changed')
                        last = now.outcome;
                }
            }
            else
                candidate = null;
            if (Date.now() + 250 >= settleEnd)
                break;
            await hotelPause(250, signal);
        }
        if (!target)
            return other === null ? stop('landing-unverified') : last ? failure(last, 'points-mode-unverified') : stop(Date.now() >= end ? 'timeout' : 'points-mode-unverified');
        // 6. One named reward room on that page: the proven cash room when present, otherwise the
        // first named room; one click only on "View Rates", none on an already open card.
        stage = 'read';
        // Same observe+1500 host budget as before; the page stops polling 1500ms earlier so its
        // final verified read returns inside the budget even with background-tab timer delays.
        const observe = Math.min(marriottRoomExpandMs, end - Date.now() - 1500);
        if (observe <= 2500)
            return stop('timeout');
        let read: MarriottRoomPointsPageResult;
        try {
            read = await run(target, 'read', observe + 1500, Date.now() + observe - 1500);
        }
        catch (error) {
            if (signal.aborted)
                throw error;
            if (error instanceof HotelFlowError && error.reason === 'timeout')
                return stop('expand-unverified');
            throw error;
        }
        if (read.outcome !== 'rows')
            return failure(read.outcome, 'expand-unverified');
        const room = { name: read.room, match: read.match, mode: 'points-checked' as const, open: read.open, change: read.change, rows: read.rows, omitted: read.omitted, observedAt: Date.now() };
        return { status: 'unverified', reason: read.change === 'changed' ? 'points-unparsed' : 'expand-unverified', room };
    }
    catch (error) {
        if (signal.aborted)
            throw error;
        if (error instanceof HotelFlowError && error.reason === 'timeout')
            return stop(stage === 'edit' || stage === 'select' || stage === 'submit' ? 'points-actuation-unverified' : stage === 'form' ? 'points-control-unverified' : stage === 'confirm' ? 'points-mode-unverified' : stage === 'read' ? 'expand-unverified' : 'timeout');
        return stop('context-changed');
    }
}
