import {errorCodes, methods, type ErrorCode, type Method} from './compat/legacy-contract.js';
import {HotelError} from '../errors.js';
import {callStage, codeSlug, hotelTrace} from './trace.js';
import {scrollEffectCause, scrollEffectCauses} from '../../../browser-extension/src/hotel/connector/transport/host.js';
import {ConnectorError} from '../../../browser-extension/src/hotel/connector/transport/wire.js';

// B5-2: value-free labels for the local connector boundary a failure crossed. The grammar is
// closed (phase, method and error-code enums only). Labels never change an error's class or code.
//   connector-lock-snapshot                           the opening state transaction (PROFILE_BUSY, drift)
//   connector-<connect|admission|cleanup>-<code>      discovery/connect, operation admission, close
//   connector-call-<method>-<code>                    one connector call
const connectorLockPhases = ['snapshot'] as const;
type ConnectorLockPhase = typeof connectorLockPhases[number];
type ConnectorBoundary = {at: 'lock'; phase: ConnectorLockPhase; method?: Method} | {at: 'connect' | 'admission' | 'cleanup'} | {at: 'call'; method: Method};

const boundaries = new WeakMap<object, ConnectorBoundary>();
const attached = new WeakMap<HotelError, string>();
export const humanWaitCancellationCauses = ['human-tab-closed', 'local-abort', 'remote-cancelled'] as const;
type HumanWaitCancellationCause = typeof humanWaitCancellationCauses[number];
const cancellations = new WeakMap<object, HumanWaitCancellationCause>();
/** Local observed provenance only: no error mutation, wire field, or inferred cause.
 * Callers mark the exact failure site; the first cause on an error always wins. */
export function markHumanWaitCancellation(error: unknown, cause: unknown): void {
    if (error instanceof ConnectorError && error.code === 'cancelled' &&
        (humanWaitCancellationCauses as readonly unknown[]).includes(cause) && !cancellations.has(error)) cancellations.set(error, cause as HumanWaitCancellationCause);
}
const dashed = (method: Method) => method.replace('.', '-');

/** Record the boundary an error crossed. The innermost (first) record wins. */
export function markBoundary(error: unknown, boundary: ConnectorBoundary): void {
    if (error && typeof error === 'object' && !boundaries.has(error)) {
        boundaries.set(error, boundary);
        // The boundary a refused connector error crossed, as the trace's cause.
        const cause = boundary.at === 'cleanup' ? 'cleanup' : boundary.at === 'admission' || boundary.at === 'connect' || boundary.at === 'lock' ? 'admission'
            : boundary.at === 'call' && boundary.method === 'human.wait' ? 'human-wait' : 'operation';
        hotelTrace({stage: boundary.at === 'call' ? callStage(boundary.method) : cause === 'cleanup' ? 'cleanup' : 'admission', step: 'connector-boundary', phase: 'point',
            outcome: 'refused', cause, error: error instanceof ConnectorError ? codeSlug(error.code) : 'unknown'});
    }
}
/** `work`, with its failure recorded at `boundary`. */
export const marked = <T>(work: Promise<T>, boundary: ConnectorBoundary): Promise<T> => work.catch(error => { markBoundary(error, boundary); throw error; });
/** The closed step for a recorded boundary, given the connector code (lock steps carry none). */
export function boundaryStep(error: unknown, code?: string): string | undefined {
    const boundary = error && typeof error === 'object' ? boundaries.get(error) : undefined;
    if (!boundary) return undefined;
    if (boundary.at === 'lock') return `connector-lock-${boundary.phase}${boundary.method ? '-' + dashed(boundary.method) : ''}`;
    if (!(errorCodes as readonly string[]).includes(code ?? '')) return undefined;
    const cause = boundary.at === 'call' && boundary.method === 'dom.scroll' && code === 'effect-unknown' ? scrollEffectCause(error)
        : boundary.at === 'call' && boundary.method === 'human.wait' && code === 'cancelled' && error && typeof error === 'object' ? cancellations.get(error) : undefined;
    return boundary.at === 'call' ? `connector-call-${dashed(boundary.method)}-${code}${cause ? '-' + cause : ''}` : `connector-${boundary.at}-${code}`;
}
/** mapConnectorError: keep the mapped error (and its step) as it is and attach the closed step beside it,
 * so a provider's own labelling still sees the bare connector code and its new error wins. */
export function attachConnectorStep(error: HotelError, step: string | undefined): HotelError {
    if (step !== undefined && validConnectorStep(step)) attached.set(error, step);
    return error;
}
/** The error as it leaves the process: an attached connector step replaces only an absent step or a
 * bare connector code. Any provider step wins. */
export function withConnectorStep(error: HotelError): HotelError {
    const step = attached.get(error);
    if (step === undefined || error.step !== undefined && !(errorCodes as readonly string[]).includes(error.step)) return error;
    return new HotelError(error.code, step);
}

const lines = new Map<string, string[]>();
for (const method of Object.keys(methods) as Method[]) {
    for (const code of errorCodes) lines.set(`connector-call-${dashed(method)}-${code}`, ['Connector boundary: call', 'Method: ' + method, 'Error: ' + code]);
}
for (const cause of scrollEffectCauses) lines.set(`connector-call-dom-scroll-effect-unknown-${cause}`, ['Connector boundary: call', 'Method: dom.scroll', 'Error: effect-unknown', 'Observed failure: ' + cause]);
for (const cause of humanWaitCancellationCauses) lines.set(`connector-call-human-wait-cancelled-${cause}`, ['Connector boundary: call', 'Method: human.wait', 'Error: cancelled', 'Observed failure: ' + cause]);
for (const phase of connectorLockPhases) lines.set(`connector-lock-${phase}`, ['Connector boundary: lock ' + phase]);
for (const at of ['connect', 'admission', 'cleanup'] as const) for (const code of errorCodes) lines.set(`connector-${at}-${code}`, ['Connector boundary: ' + at, 'Error: ' + (code as ErrorCode)]);
// The same connector code means different things per phase: at connect nothing reached this
// command's listener; at admission the extension was connected but did not admit the operation.
lines.set('connector-connect-admission-timeout', ['Connector boundary: connect', 'Error: the extension never connected to this command']);
lines.set('connector-admission-admission-timeout', ['Connector boundary: admission', 'Error: connected, but the extension did not admit the operation in time']);
/** Only a complete step of the closed grammar is valid. */
export const validConnectorStep = (step: string | undefined): boolean => step !== undefined && lines.has(step);
/** The display lines of a valid connector step (none for anything else). */
export const connectorStepLines = (step: string | undefined): string[] => step !== undefined ? [...lines.get(step) ?? []] : [];
