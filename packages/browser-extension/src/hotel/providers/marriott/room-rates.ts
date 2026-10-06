import { HotelFlowError, hotelBounded, hotelPause, type HotelActivationPin, type HotelBrowserApi, type HotelTabs } from '../../tabs.js';
import { marriottRoomExpandMs, marriottRoomRatesPage, validMarriottRoomRatesPageResult, type MarriottRoomRatesMode, type MarriottRoomRatesPageResult, type MarriottRoomRatesQuery } from './room-rates-page.js';
import type { MarriottRatesPart, MarriottRoomEvidence } from './protocol.js';
type StopReason = Exclude<MarriottRatesPart['reason'], 'rates-unparsed'>;
export type MarriottRoomStep = {
    reason: StopReason;
    room: null;
} | {
    reason: 'rates-unparsed' | 'expand-unverified';
    room: MarriottRoomEvidence;
};
// On the settled public room page `landing`: verify the hotel, dates and occupancy (two
// identical reads), show taxes and fees with at most one click, then one `expand`
// injection that clicks the first public room's "View Rates" once and observes the room
// card it selected before the click. Every injection is pinned to the same document and
// address before it runs and again after it returns; no action repeats, and only
// cancellation throws. Card text is evidence for a later parser, never a quote.
export async function performMarriottRoomRates(tabs: HotelTabs, api: HotelBrowserApi, id: number, landing: HotelActivationPin, query: MarriottRoomRatesQuery, hotel: string, end: number, signal: AbortSignal): Promise<MarriottRoomStep> {
    const stop = (reason: StopReason): MarriottRoomStep => ({ reason, room: null });
    const named: Record<string, StopReason> = { 'header-mismatch': 'header-mismatch', 'controls-unverified': 'controls-unverified', 'points-mode-active': 'points-mode-active', 'room-missing': 'room-missing', 'room-replaced': 'room-replaced', 'context-changed': 'context-changed', 'taxes-hidden': 'tax-toggle-unverified' };
    const failure = (outcome: string, fallback: StopReason) => stop(named[outcome] ?? fallback);
    let stage: 'ready' | 'taxes' | 'expand' = 'ready';
    const pinned = async () => { const now = await tabs.marriottDestinationDocument(id, landing, 'final-pin', undefined, undefined, end); return now?.documentId === landing.documentId && now.href === landing.href; };
    const run = async (mode: MarriottRoomRatesMode, budget: number, deadline = 0): Promise<MarriottRoomRatesPageResult> => {
        if (!await pinned())
            return { outcome: 'context-changed' };
        if (budget <= 0)
            throw new HotelFlowError('timeout');
        const rows = await hotelBounded(api.scripting.executeScript({ target: { tabId: id, documentIds: [landing.documentId] }, injectImmediately: true, world: 'ISOLATED', func: marriottRoomRatesPage, args: [landing.href, query, hotel, mode, deadline] }), budget, signal);
        const row = Array.isArray(rows) && rows.length === 1 ? rows[0] : undefined, value: unknown = row?.result;
        if (row?.documentId !== landing.documentId || !validMarriottRoomRatesPageResult(value, mode))
            return { outcome: 'context-changed' };
        // The awaited injection's document must still be the pinned one before any output counts.
        return await pinned() ? value : { outcome: 'context-changed' };
    };
    // Read-only readiness: two identical `inspect` results 250ms apart inside a fixed budget.
    const settled = async (ms: number, accept: (taxes: boolean) => boolean): Promise<MarriottRoomRatesPageResult | null> => {
        const until = Math.min(end, Date.now() + ms);
        let previous: string | null = null, last: MarriottRoomRatesPageResult | null = null;
        while (Date.now() < until) {
            last = await run('inspect', Math.min(2500, end - Date.now()));
            if (last.outcome === 'context-changed')
                return last;
            const key = last.outcome === 'ready' && accept(last.taxes) ? JSON.stringify(last) : null;
            if (key !== null && key === previous)
                return last;
            previous = key;
            if (Date.now() + 250 >= until)
                break;
            await hotelPause(250, signal);
        }
        return last?.outcome === 'ready' ? null : last;
    };
    try {
        const ready = await settled(4000, () => true);
        if (!ready)
            return stop('reader-pending');
        if (ready.outcome !== 'ready')
            return failure(ready.outcome, 'reader-pending');
        if (!ready.taxes) {
            stage = 'taxes';
            // One click receipt; a lost acknowledgement may still have clicked, so only verify.
            try {
                const issued = await run('show-taxes', Math.min(2500, end - Date.now()));
                if (!['issued', 'not-needed'].includes(issued.outcome))
                    return failure(issued.outcome, 'tax-toggle-unverified');
            }
            catch (error) {
                if (signal.aborted)
                    throw error;
            }
            const shown = await settled(4000, taxes => taxes);
            if (!shown)
                return stop('tax-toggle-unverified');
            if (shown.outcome !== 'ready')
                return failure(shown.outcome, 'tax-toggle-unverified');
        }
        stage = 'expand';
        // The same 8s the separate read loop used, now inside the one expand injection.
        const observe = Math.min(marriottRoomExpandMs, end - Date.now() - 1500);
        if (observe < 1000)
            return stop('expand-unverified');
        const expanded = await run('expand', observe + 1500, Date.now() + observe);
        if (expanded.outcome !== 'rows')
            return failure(expanded.outcome, 'expand-unverified');
        // Stamped after the awaited injection and its pinned-document recheck returned.
        const room: MarriottRoomEvidence = { name: expanded.room, taxes: 'shown', year: 'cash-search', change: expanded.change, rows: expanded.rows, omitted: expanded.omitted, observedAt: Date.now() };
        return { reason: expanded.change === 'changed' ? 'rates-unparsed' : 'expand-unverified', room };
    }
    catch (error) {
        if (signal.aborted)
            throw error;
        if (error instanceof HotelFlowError && error.reason === 'timeout')
            return stop(stage === 'ready' ? 'reader-pending' : stage === 'taxes' ? 'tax-toggle-unverified' : 'expand-unverified');
        return stop('context-changed');
    }
}
