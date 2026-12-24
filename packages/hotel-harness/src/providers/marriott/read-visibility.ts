import {trace, type TraceRecord} from '../../../../domain_api/request-trace.js';
import type {MarriottBrowser, TabHandle} from './connector-browser.js';

/** Tab-conflict step 1: whether another source's present hid this tab while its cards were read. One
 * `tab.state` sample (b.visibility) at the start of each read round and one when the read ends, value-free:
 * `visible`, `hidden` or `unknown`, the round's index and the cards it had. */
export interface ReadSample {operation: 'search' | 'open' | 'rooms'; round: number; cards: number; end?: boolean}
/** The longest one sample may take; never past the read's own end. */
export const visibilitySampleMs = 2000;
export function visibilityRecord(state: string, sample: ReadSample): TraceRecord {
    const cause = state === 'visible' || state === 'hidden' ? state : 'unknown';
    return {source: 'marriott', operation: sample.operation, stage: 'read', step: sample.end ? 'read-visibility-end' : 'read-visibility', phase: 'point', cause,
        counts: {round: sample.round, cards: sample.cards}};
}
/** One sample, recorded; with no time left before `until` it is `unknown` without a call. */
export async function sampleVisibility(b: MarriottBrowser, tab: TabHandle, sample: ReadSample, until: number): Promise<string> {
    const ms = Math.min(visibilitySampleMs, until - Date.now());
    const state = ms >= 1 ? await b.visibility(tab, ms) : 'unknown';
    trace(visibilityRecord(state, sample));
    return state;
}
