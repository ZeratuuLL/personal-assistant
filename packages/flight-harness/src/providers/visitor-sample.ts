/** The one account-state sample a signed-out airline search takes (signed-out spec, live lesson
 * so-hilton3). It is read once on the page the search already loaded, never in a loop and never
 * waited on: a signed-out page and an unknown one both let the search go on, a page that shows
 * an account signed in only marks the result, and a site block or challenge stops the run.
 * Its trace is value-free: the closed page class and counts, never text. */
import type {AccountCheck} from '../../../flight-transport/src/account-protocol.js';
import {flightTrace} from '../flight-trace.js';

export type VisitorPage = 'signed-in' | 'signed-out' | 'unknown' | 'blocked' | 'challenge';
/** One visible-or-hidden control of the sampled page: only whether it shows and its label class. */
export interface VisitorControl {visible: boolean; label: 'sign-in' | 'sign-out' | 'other'}
export interface VisitorSample {page: VisitorPage; complete: boolean; controls: readonly VisitorControl[]}

const signedOutPages = new Set(['login-entry', 'identifier', 'password', 'credentials']);
/** The airline recogniser's page state as the sample's closed class. */
export function visitorPage(state: string, blocked = false): VisitorPage {
    if (blocked || state === 'access-denied') return 'blocked';
    if (state === 'verification-required') return 'challenge';
    if (state === 'signed-in') return 'signed-in';
    return signedOutPages.has(state) ? 'signed-out' : 'unknown';
}
/** A control's label class, from its visible text (never recorded). */
export function visitorControl(text: string | null | undefined, visible: boolean): VisitorControl {
    const label = (text ?? '').replace(/\s+/g, ' ').trim();
    return {visible, label: /^(?:sign in|log in)$/i.test(label) ? 'sign-in' : /^(?:sign out|log out)$/i.test(label) ? 'sign-out' : 'other'};
}
/** Value-free counts: whether the page was complete, how many controls showed, and where a
 * sign-in or sign-out label was found (shown or hidden). */
export function visitorCounts(sample: VisitorSample): Record<string, number> {
    const count = (label: VisitorControl['label'], visible: boolean) => sample.controls.filter(c => c.label === label && c.visible === visible).length;
    return {complete: sample.complete ? 1 : 0, controls: sample.controls.filter(c => c.visible).length,
        'sign-in-visible': count('sign-in', true), 'sign-in-hidden': count('sign-in', false),
        'sign-out-visible': count('sign-out', true), 'sign-out-hidden': count('sign-out', false)};
}
export type VisitorOutcome = {refusal: Exclude<AccountCheck, {status: 'authenticated'}>} | {refusal?: undefined; siteShowsSignedIn: boolean};
/** The search's answer to its one sample, traced. A block or a challenge is the site's refusal
 * (ACCESS_CHALLENGE), never a sign-in to start; everything else goes on. */
export function visitorOutcome(source: 'alaska' | 'delta' | 'united', sample: VisitorSample): VisitorOutcome {
    flightTrace('read', 'visitor-sample', 'point', {source, cause: sample.page, counts: visitorCounts(sample)});
    if (sample.page === 'blocked' || sample.page === 'challenge')
        return {refusal: {status: 'access-blocked', stage: 'identity', lastPageState: sample.page === 'challenge' ? 'verification-required' : 'unknown'}};
    return {siteShowsSignedIn: sample.page === 'signed-in'};
}
/** A sample that could not be read at all is unknown: it never stops the search. */
export async function sampleOrUnknown(read: () => Promise<VisitorSample>): Promise<VisitorSample> {
    try { return await read(); } catch { return {page: 'unknown', complete: false, controls: []}; }
}
