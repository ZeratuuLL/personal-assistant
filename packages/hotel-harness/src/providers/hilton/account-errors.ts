import {errorCodes, methods, type Method} from '../../../../browser-extension/src/hotel/connector/contract.js';
import {hotelAccountStages, type HotelAccountStage} from '../../../../browser-extension/src/hotel/protocol.js';
import {HotelError} from '../../errors.js';

// Value-free step labels for the Hilton account proof (B1). The grammar is closed:
// phase, method, error-code, account-stage and document-class enums plus one bounded
// count. Never a member number, guest id, cookie, token, query or URL.
//
// A proof is `initial` (the first proof of an operation), `reproof` (after a human
// sign-in, a saved-credential submission or consent) or `final` (after the account
// resources were settled once: the proof that follows the original work).
export const hiltonProofKinds = ['initial', 'reproof', 'final'] as const;
const proofPhases = ['tab-create', 'tab-navigate', 'tab-ready', 'session-read', 'native-read', 'login-sample', 'false-sample', 'document-sample', 'pause', 'expired'] as const;
const otherPhases = ['human-tab', 'human-wait', 'credential-form', 'credential-submitted', 'consent', 'cleanup', 'post-proof'] as const;
type ProofPhase = typeof proofPhases[number];
type OtherPhase = typeof otherPhases[number];
export const hiltonAccountPhases = [...hiltonProofKinds.flatMap(kind => proofPhases.map(phase => `${kind}-${phase}` as const)), ...otherPhases] as const;
export type HiltonAccountPhase = typeof hiltonAccountPhases[number];
/** What the driver last saw of the tab it reads: Chrome's ready state with a document, `none`
 * (a tab result without a document) or `replaced` (a different document than the one read). */
export const hiltonDocumentClasses = ['none', 'loading', 'interactive', 'complete', 'unavailable', 'replaced'] as const;
export type HiltonDocumentClass = typeof hiltonDocumentClasses[number];
/** Inspections in one proof; the count saturates. */
export const hiltonPollCap = 99;
type ErrorCode = typeof errorCodes[number];
const inList = <T extends readonly string[]>(list: T, value: unknown): value is T[number] => typeof value === 'string' && (list as readonly string[]).includes(value);
const prefix = 'hilton-account-';

/** How far one Hilton account run got. The driver records into it; the entrypoint reads it once on failure. */
export class HiltonAccountTrace {
    phase?: HiltonAccountPhase;
    method?: Method;
    code?: ErrorCode;
    stage?: HotelAccountStage;
    document?: HiltonDocumentClass;
    polls = 0;
    private proofs = 0;
    private settled = 0;
    beginProof(): void { this.proofs++; this.stage = undefined; this.document = undefined; this.polls = 0; }
    private kind(): typeof hiltonProofKinds[number] { return this.settled > 0 ? 'final' : this.proofs > 1 ? 'reproof' : 'initial'; }
    enter(phase: ProofPhase | OtherPhase): void {
        this.phase = (proofPhases as readonly string[]).includes(phase) ? `${this.kind()}-${phase as ProofPhase}` : phase as OtherPhase;
        // A poll pause and the expiry keep the failed call (method and code) the inspection turned into its pending stage.
        if (phase !== 'pause' && phase !== 'expired') { this.method = undefined; this.code = undefined; }
    }
    /** Cleanup finished: later proofs are final proofs. */
    settledOnce(): void { this.settled++; this.enter('post-proof'); }
    poll(): void { this.polls = Math.min(hiltonPollCap, this.polls + 1); }
    /** The account stage of the last inspection (none for a stageless outcome). */
    inspected(stage: HotelAccountStage | undefined): void { this.stage = inList(hotelAccountStages, stage) ? stage : undefined; }
    /** A connector call in flight; cleared when it succeeds. */
    call(method: Method): void { this.method = method; this.code = undefined; }
    succeeded(method: Method, result: unknown): void {
        if (this.method === method) this.method = undefined;
        if (method.startsWith('tab.') && result && typeof result === 'object' && 'ready' in result) {
            const ready = (result as {ready?: unknown}).ready, document = (result as {document?: unknown}).document;
            this.document = !document ? 'none' : inList(hiltonDocumentClasses, ready) ? ready : undefined;
        }
    }
    failed(error: unknown): void {
        const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
        if (inList(errorCodes, code)) this.code = code;
    }
    replaced(): void { this.document = 'replaced'; }
    /** The step for a failure, optionally with the connector error code and the account stage the error carried. */
    step(code?: string, stage?: HotelAccountStage): string | undefined {
        if (!this.phase) return undefined;
        const errorCode = inList(errorCodes, code) ? code : this.code, accountStage = stage ?? this.stage;
        const step = prefix + this.phase + (this.method ? '-at-' + this.method.replace('.', '-') : '') + (errorCode ? '-code-' + errorCode : '') +
            (accountStage ? '-stage-' + accountStage : '') + (this.document ? '-document-' + this.document : '') + (this.polls ? '-polls-' + this.polls : '');
        // A tampered field collapses to no step, never a retained string.
        return hiltonAccountErrorDisplay(step).length ? step : undefined;
    }
}

/** The account stage an earlier driver step names: `hilton-account` alone, or followed by a stage. */
function driverStage(step: string): {stage?: HotelAccountStage} | undefined {
    if (step === 'hilton-account' || step === prefix + 'login-form-unavailable') return {};
    const stage = step.slice(prefix.length);
    return step.startsWith(prefix) && inList(hotelAccountStages, stage) ? {stage} : undefined;
}

/** Give a failed Hilton account run its step. Failures before the driver ran and foreign steps
 * (pricing, catalog, credential document) are unchanged. A driver step keeps its account stage;
 * a connector code survives as part of the step. Labelling never changes the error code. */
export function labelHiltonAccountError(error: unknown, trace: HiltonAccountTrace | undefined): unknown {
    try {
        if (!(error instanceof HotelError) || !trace) return error;
        const step = error.step;
        if (step !== undefined && (step === 'hilton-account' || step.startsWith(prefix))) {
            if (hiltonAccountErrorDisplay(step).length) return error;
            const driver = driverStage(step);
            // A malformed Hilton account step collapses to no step.
            if (!driver) return new HotelError(error.code);
            return new HotelError(error.code, trace.step(undefined, driver.stage) ?? step);
        }
        if (step !== undefined && !inList(errorCodes, step)) return error;
        const code = step ?? (['LOGIN_TIMEOUT', 'HOTEL_SEARCH_TIMEOUT'].includes(error.code) ? 'timeout' : undefined);
        const labelled = trace.step(code);
        return labelled ? new HotelError(error.code, labelled) : error;
    } catch { return error; }
}

const any = (values: readonly string[]) => '(?:' + [...values].sort((a, b) => b.length - a.length).join('|') + ')';
const dashed = new Map(Object.keys(methods).map(method => [method.replace('.', '-'), method] as const));
const suffix = new RegExp('^(?:-at-(' + any([...dashed.keys()]) + '))?(?:-code-(' + any(errorCodes) + '))?(?:-stage-(' + any(hotelAccountStages) + '))?' +
    '(?:-document-(' + any(hiltonDocumentClasses) + '))?(?:-polls-([1-9][0-9]?))?$');
/** Only a complete step of the closed grammar is printed; anything else yields no lines. */
export function hiltonAccountErrorDisplay(step: string | undefined): string[] {
    if (!step || step.length > 256 || !step.startsWith(prefix)) return [];
    const matches: string[][] = [];
    for (const phase of hiltonAccountPhases) {
        const head = prefix + phase;
        if (!step.startsWith(head)) continue;
        const match = suffix.exec(step.slice(head.length));
        if (!match) continue;
        const [, method, code, stage, document, polls] = match;
        matches.push(['Stage: ' + phase, ...method ? ['Method: ' + dashed.get(method)!] : [], ...code ? ['Error: ' + code] : [], ...stage ? ['Account stage: ' + stage] : [],
            ...document ? ['Document: ' + document] : [], ...polls ? ['Polls: ' + polls] : []]);
    }
    return matches.length === 1 ? matches[0]! : [];
}
