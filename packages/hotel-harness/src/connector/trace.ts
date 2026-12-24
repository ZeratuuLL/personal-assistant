import {AsyncLocalStorage} from 'node:async_hooks';
import {performance} from 'node:perf_hooks';
import type {Method} from './compat/legacy-contract.js';
import {ConnectorError} from '../../../browser-extension/src/hotel/connector/transport/wire.js';
import {trace, type TraceStage} from '../../../domain_api/request-trace.js';
import {HotelError} from '../errors.js';
import {boundaryStep, withConnectorStep} from './diagnostics.js';
import type {OperationClient} from './operation.js';
import {currentPage} from './page-budget.js';

/** The always-on request trace of a hotel call (shared contract: packages/domain_api/request-trace.ts).
 * Every record is closed slugs and integers: methods, route classes, page kinds, outcome classes,
 * error codes and closed failure steps; never a URL, name, amount, identifier or page text.
 * Recording never throws and never changes an outcome. */

export type TraceRecord = Parameters<typeof trace>[0];
type Outcome = NonNullable<TraceRecord['outcome']>;
type Entry = Omit<TraceRecord, 'source' | 'operation'> & {source?: string; operation?: string};

/** One section's source and operation (dispatch), and the policy part in progress (recovery). */
interface Scope {source?: string; operation?: string; stage?: TraceStage}
const scope = new AsyncLocalStorage<Scope>();
/** Test seam: sees every record handed to the shared trace. */
export const traceSeams: {observe?: (record: TraceRecord) => void} = {};

const slugPattern = /^[a-z][a-z0-9.-]{0,63}$/;
export const slug = (value: unknown): string | undefined => typeof value === 'string' && slugPattern.test(value) ? value : undefined;
/** `HOTEL_PAGE_TIMEOUT` as `hotel-page-timeout`. */
export const codeSlug = (code: string): string => slug(code.toLowerCase().replace(/_/g, '-')) ?? 'other';
export const elapsedSince = (started: number): number => Math.max(0, Math.round(performance.now() - started));

export function hotelTrace(entry: Entry): void {
    try {
        const active = scope.getStore();
        const record = {...entry, source: entry.source ?? active?.source ?? 'hotel', operation: entry.operation ?? active?.operation ?? 'unknown'} as TraceRecord;
        for (const key of Object.keys(record) as (keyof TraceRecord)[]) if (record[key] === undefined) delete record[key];
        traceSeams.observe?.(record);
        trace(record);
    } catch { /* tracing never changes the call */ }
}
/** The call identity admission spans carry (request-trace.ts `traceGrant`, `traceRelayed`): the
 * given source, else the scope's, and the scope's operation. */
export function traceCall(source?: string): {source: string; operation: string} {
    const active = scope.getStore();
    return {source: source ?? active?.source ?? 'hotel', operation: active?.operation ?? 'unknown'};
}
/** `work` attributed to one section's source and operation. */
export const withTraceScope = <T>(source: string, operation: string, work: () => Promise<T>): Promise<T> => scope.run({source, operation}, work);
/** `work` as part of `stage` (calls outside any page step take it). */
export const withTraceStage = <T>(stage: TraceStage, work: () => Promise<T>): Promise<T> => scope.run({...scope.getStore(), stage}, work);

/** A closed failure step as at most four slugs, split at its own `-` boundaries (the first is the
 * record's `cause`; long closed steps such as Hilton's account steps continue in later records). */
export function stepSlugs(step: string | undefined): string[] {
    if (!step) return [];
    const chunks: string[] = [];
    for (const part of step.toLowerCase().replace(/[^a-z0-9.-]+/g, '-').split('-').filter(Boolean)) {
        const last = chunks.at(-1);
        if (last !== undefined && (last.length + 1 + part.length <= 64 || !/^[a-z]/.test(part))) chunks[chunks.length - 1] = `${last}-${part}`;
        else chunks.push(part);
    }
    return chunks.map(chunk => chunk.slice(0, 64)).filter(chunk => slug(chunk)).slice(0, 4);
}
const timeoutCodes = ['HOTEL_PAGE_TIMEOUT', 'LOGIN_TIMEOUT', 'HOTEL_SEARCH_TIMEOUT', 'timeout'];
const cancelCodes = ['LOGIN_CANCELLED', 'cancelled'];
export const outcomeOfCode = (code: string): Outcome => timeoutCodes.includes(code) ? 'timeout' : cancelCodes.includes(code) ? 'cancelled' : 'failed';
/** The closed class of a thrown value: its outcome, code and closed step (validated by `validate`). */
export interface TracedFailure {outcome: Outcome; error: string; steps: string[]}
/** A failure already reduced to its fixed code and closed step (a section failure). */
export const codeFailure = (code: string, step: string | undefined): TracedFailure => ({outcome: outcomeOfCode(code), error: codeSlug(code), steps: stepSlugs(step)});
export function failureOf(error: unknown, validate: (step: string | undefined) => string | undefined): TracedFailure {
    if (error instanceof ConnectorError) return {outcome: outcomeOfCode(error.code), error: slug(error.code) ?? 'other', steps: stepSlugs(boundaryStep(error, error.code))};
    if (error instanceof HotelError) {
        const safe = withConnectorStep(error);
        return codeFailure(safe.code, validate(safe.step));
    }
    return {outcome: 'failed', error: 'other', steps: []};
}
/** The record of a failure (its step's first slug as `cause`), then the rest of a long closed step
 * as `failure-step` points. */
export function traceFailure(entry: Omit<Entry, 'outcome' | 'error' | 'cause'>, failure: TracedFailure): void {
    const [cause, ...more] = failure.steps;
    hotelTrace({...entry, outcome: failure.outcome, error: failure.error, cause});
    for (const [i, part] of more.entries()) hotelTrace({source: entry.source, operation: entry.operation, stage: entry.stage, step: 'failure-step', phase: 'point', cause: part, counts: {part: i + 2}});
}

const signInKinds: readonly string[] = ['initial-proof', 'final-proof', 'post-submit', 'post-human', 'human-preparation', 'credential-preparation'];
/** The stage a page step belongs to: proofs and sign-in preparation, else the provider's reading pages. */
export const pageStage = (kind: string): TraceStage => signInKinds.includes(kind) ? 'sign-in' : 'search';
const cleanupMethods: readonly string[] = ['operation.close', 'operation.cancel', 'tab.close', 'private.release', 'network.stop'];
export function callStage(method: Method): TraceStage {
    if (method === 'operation.open') return 'admission';
    if (cleanupMethods.includes(method)) return 'cleanup';
    if (method === 'human.wait' || method.startsWith('credentials.')) return 'sign-in';
    const page = currentPage();
    return page ? pageStage(page.kind) : scope.getStore()?.stage ?? 'search';
}
/** Calls that can wait long (site admission, the human window) also record their start. */
const longCalls: readonly string[] = ['operation.open', 'human.wait'];
/** The closed class a call carries: its route class, how a wait ended, its cleanup or its purpose. */
function classOf(params: unknown, result?: unknown): string | undefined {
    try {
        const field = (value: unknown, key: string) => value && typeof value === 'object' ? slug((value as Record<string, unknown>)[key]) : undefined;
        return field(result, 'route') ?? field(params, 'route') ?? field(result, 'ended') ?? field(result, 'cleanup') ?? field(params, 'purpose');
    } catch { return undefined; }
}

/** The always-on connector call record: method, route class, outcome, code and duration. */
export function traceClient(client: OperationClient, source: string): OperationClient {
    const record = async <T>(method: Method, params: unknown, work: () => Promise<T>): Promise<T> => {
        const started = performance.now();
        let stage: TraceStage = 'search';
        try { stage = callStage(method); } catch { /* tracing only */ }
        if (longCalls.includes(method)) hotelTrace({source, stage, step: method, phase: 'start', cause: classOf(params)});
        let value: T;
        try { value = await work(); }
        catch (error) {
            const code = error instanceof ConnectorError ? error.code : undefined;
            hotelTrace({source, stage, step: method, phase: 'end', outcome: code ? outcomeOfCode(code) : 'failed', error: slug(code) ?? 'other', cause: classOf(params), dur: elapsedSince(started)});
            throw error;
        }
        const cleanup = value && typeof value === 'object' ? (value as {cleanup?: unknown}).cleanup : undefined;
        hotelTrace({source, stage, step: method, phase: 'end', outcome: cleanup === undefined || cleanup === 'complete' ? 'completed' : 'partial', cause: classOf(params, value), dur: elapsedSince(started)});
        return value;
    };
    return {
        open: params => record('operation.open', params, () => client.open(params)),
        cancel: operation => record('operation.cancel', {}, () => client.cancel(operation)),
        finish: operation => record('operation.close', {}, () => client.finish(operation)),
        close: () => client.close(),
    } as OperationClient;
}
