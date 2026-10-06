import { HotelFlowError, MarriottDestinationFlowError, hotelBounded, hotelPause, type HotelTabs, type HotelActivationPin } from '../../tabs.js';
import { matchesMarriottRequestedUrl, type MarriottPublicQuery } from './query.js';
import { publicMarriottPath } from './query.js';
import type { MarriottDirectSettlingDiagnostic } from './protocol.js';
type MarriottSettlingTabs = Pick<HotelTabs, 'marriottDestinationDocument'> & Partial<Pick<HotelTabs, 'marriottUpdateRevision' | 'waitForMarriottUpdate'>>;
// Post-action observation only. No submit or navigation is replayed here.
export async function settleMarriottResult(tabs: Pick<HotelTabs, 'marriottDestinationDocument'>, id: number, original: HotelActivationPin, deadline: number, signal: AbortSignal): Promise<{
    pin: HotelActivationPin;
    navigation: 'observed' | 'retained-form';
}> {
    const until = Math.min(deadline, Date.now() + 8000);
    let candidate: HotelActivationPin | null = null, originalSamples = 0, transitionSeen = false;
    while (Date.now() < until) {
        const current = await tabs.marriottDestinationDocument(id);
        if (Date.now() >= until)
            throw new HotelFlowError('timeout');
        if (current) {
            const url = new URL(current.href);
            if (url.origin !== 'https://www.marriott.com' || url.username || url.password || !publicMarriottPath(url.pathname))
                throw new MarriottDestinationFlowError({ stage: 'final-pin', reason: 'context-account' });
            if (current.href === original.href && current.documentId === original.documentId) {
                candidate = null;
                originalSamples++;
            }
            else {
                transitionSeen = true;
                originalSamples = 0;
                if (candidate?.href === current.href && candidate.documentId === current.documentId)
                    return { pin: current, navigation: 'observed' };
                candidate = current;
            }
        }
        else {
            candidate = null;
            originalSamples = 0;
        }
        await hotelPause(Math.min(250, Math.max(1, until - Date.now())), signal);
    }
    if (!transitionSeen && originalSamples >= 2)
        return { pin: original, navigation: 'retained-form' };
    if (!transitionSeen)
        throw new HotelFlowError('timeout');
    throw new HotelFlowError('site-changed');
}
// Direct entry has no native original pin or retained-form outcome.
export async function settleMarriottDirectResult(tabs: MarriottSettlingTabs, id: number, query: MarriottPublicQuery, deadline: number, signal: AbortSignal, observe?: (value: MarriottDirectSettlingDiagnostic) => void): Promise<HotelActivationPin> {
    const until = Math.min(deadline, Date.now() + 8000);
    const observation: MarriottDirectSettlingDiagnostic = { lastState: null, iterations: 0, maxReadMs: 0, maxPauseMs: 0 }, duration = (started: number) => Math.min(120000, Math.max(0, Date.now() - started)), report = () => observe?.({ ...observation });
    report();
    while (Date.now() < until) {
        const revision = tabs.marriottUpdateRevision?.(id);
        // One ready pin gets one immediate confirmation. Never retain a candidate
        // across a polling pause or spin without a pause when documents keep changing.
        let candidate: HotelActivationPin | null = null;
        for (let sample = 0; sample < 2; sample++) {
            if (signal.aborted)
                throw new HotelFlowError('cancelled');
            if (Date.now() >= until)
                throw new HotelFlowError('timeout');
            observation.iterations = Math.min(64, observation.iterations + 1);
            const readStarted = Date.now();
            let reading = true, current: HotelActivationPin | null;
            try {
                current = await hotelBounded(tabs.marriottDestinationDocument(id, undefined, 'initial-pin', state => { if (reading)
                    observation.lastState = state; }), until - Date.now(), signal);
            }
            catch (error) {
                if (error instanceof HotelFlowError && error.reason === 'timeout')
                    observation.lastState = 'read-timeout';
                throw error;
            }
            finally {
                reading = false;
                observation.maxReadMs = Math.max(observation.maxReadMs, duration(readStarted));
                report();
            }
            if (Date.now() >= until)
                throw new HotelFlowError('timeout');
            if (!current)
                break;
            if (!matchesMarriottRequestedUrl(current.href, query.destination, query))
                throw new HotelFlowError('site-changed');
            if (candidate?.href === current.href && candidate.documentId === current.documentId)
                return current;
            candidate = current;
            observation.lastState = 'awaiting-stability';
            report();
        }
        const pauseStarted = Date.now();
        try {
            const pause = Math.min(250, Math.max(1, until - Date.now()));
            if (revision !== undefined && tabs.waitForMarriottUpdate)
                await tabs.waitForMarriottUpdate(id, revision, pause);
            else
                await hotelBounded(hotelPause(pause, signal), until - Date.now(), signal);
        }
        finally {
            observation.maxPauseMs = Math.max(observation.maxPauseMs, duration(pauseStarted));
            report();
        }
        if (Date.now() >= until)
            throw new HotelFlowError('timeout');
    }
    throw new HotelFlowError('timeout');
}
