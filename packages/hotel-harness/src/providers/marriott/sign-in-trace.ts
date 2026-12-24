import {hotelTrace, slug, type TraceRecord} from '../../connector/trace.js';
import type {MarriottSubmissionTrace} from './connector-account.js';

/** Value-free trace points of one saved sign-in after its submission: fixed classes, counts and
 * durations only, never an address, page text or account value. They only record: nothing here reads
 * a page, waits, or changes an outcome. */
type Point = Pick<TraceRecord, 'step' | 'cause' | 'counts'>;
const write = (point: Point): void => hotelTrace({source: 'marriott', stage: 'sign-in', phase: 'point', ...point});
/** Builds and writes points; any error is dropped, so a trace point can never fail or change a sign-in. */
export const safely = (work: () => void): void => { try { work(); } catch { /* tracing never changes the sign-in */ } };
/** A fact's closed class; `not-read` when this settlement did not read it. */
const factClass = (value: string | undefined): string => value === undefined ? 'not-read' : slug(value) ?? 'unknown';

/** What the settlement saw, one point per fact, written when it is made: the human phase's landing line
 * later replaces the settlement's summary. A departed settlement reads no page facts, so its notice and
 * click are `not-read`; this build has no page event recorder, so click facts read are `unknown`. */
export function settlementPoints({outcome, seconds, route, facts, observer}: NonNullable<MarriottSubmissionTrace['settlement']>): Point[] {
    return [
        {step: 'saved.settled', cause: `${outcome}.${factClass(route)}`, counts: {seconds}},
        {step: 'saved.settled-notice', cause: factClass(facts['notice-class'])},
        {step: 'saved.settled-click', cause: factClass(facts.click)},
        {step: 'saved.settled-submit', cause: factClass(facts.submit)},
        {step: 'saved.settled-submit-default', cause: factClass(facts['submit-default'])},
        {step: 'saved.settled-observer', cause: factClass(observer['path-class'])},
    ];
}
export const traceSettlement = (settlement: NonNullable<MarriottSubmissionTrace['settlement']>): void => safely(() => { for (const point of settlementPoints(settlement)) write(point); });

/** One userDetails read after the submission: its class, and the time since the submission. */
export function identityPoint(read: {kind: string; remembered?: true}, afterMs: number): Point {
    return {step: 'saved.identity', cause: read.kind === 'nonconfirming' && read.remembered ? 'nonconfirming-remembered' : read.kind, counts: {'after-ms': Math.max(0, Math.round(afterMs))}};
}
export const traceIdentity = (read: {kind: string; remembered?: true}, afterMs: number): void => safely(() => write(identityPoint(read, afterMs)));

/** The document replacements of one page step, by the page guard's own rule (`PageGuard.observe`): every
 * document after the step's first, on any owned tab. `same-tab` 1: that tab had already shown another
 * document in this step (a hop); 0: the first document read from another tab, such as the home tab the
 * proof reads. The guard's `replacements` count adds both. */
export class ReplacementTrail {
    private readonly documents = new Set<string>();
    private readonly tabs = new Set<string>();
    private replaced = 0;
    see(value: unknown): Point | undefined {
        if (!value || typeof value !== 'object' || !('ready' in value)) return undefined;
        const state = value as {document?: {id?: unknown} | null; tab?: {id?: unknown}; route?: unknown};
        const document = state.document?.id, tab = String(state.tab?.id);
        if (typeof document !== 'string' || this.documents.has(document)) return undefined;
        const first = !this.documents.size, same = this.tabs.has(tab);
        this.documents.add(document); this.tabs.add(tab);
        return first ? undefined : {step: 'saved.replacement', cause: slug(state.route) ?? 'unlisted', counts: {replacement: ++this.replaced, 'same-tab': same ? 1 : 0}};
    }
}
const trails = new WeakMap<object, ReplacementTrail>();
/** A tab result of the post-submit page step `page`. */
export function traceReplacement(page: object, value: unknown): void {
    safely(() => {
        let trail = trails.get(page);
        if (!trail) trails.set(page, trail = new ReplacementTrail());
        const point = trail.see(value);
        if (point) write(point);
    });
}
