import { errorCodes,methods,type Method } from '../../../../browser-extension/src/hotel/connector/contract.js';
import { HotelError } from '../../errors.js';

// Value-free step labels for the Marriott account proof and connect path. The
// grammar is closed: phase, method, error-code and class enums only. Never a member
// number, email, URL, cookie or token.
const proofPhases = ['home-create','home-ready','route-check','identity-1','login-create','login-ready','login-shape-1','gap','identity-2','login-shape-2','document-same','session-read'] as const;
// `human-wait` covers the sign-in wait; with saved credentials it also covers their dispatch
// until `credential-submitted`.
const otherPhases = ['human-create','human-ready','human-wait','credential-submitted','consent','cleanup','post-proof'] as const;
export const marriottAccountPhases = [...proofPhases,...proofPhases.map(phase => 'reproof-' + phase),...otherPhases] as const;
export type MarriottAccountPhase = typeof marriottAccountPhases[number];
export const marriottHttpClasses = ['2xx','4xx','5xx','none'] as const;
export const marriottIdentityStatuses = ['absent','success','other'] as const;
export const marriottMemberClasses = ['absent','null','empty','string','other','number'] as const;
type Listed<T extends readonly string[]> = T[number];
const inList = <T extends readonly string[]>(list: T, value: unknown): value is Listed<T> => typeof value === 'string' && (list as readonly string[]).includes(value);
const prefix = 'marriott-account-';

export const marriottHttpClass = (status: unknown): Listed<typeof marriottHttpClasses> =>
    typeof status !== 'number' ? 'none' : status >= 200 && status < 300 ? '2xx' : status >= 400 && status < 500 ? '4xx' : status >= 500 && status < 600 ? '5xx' : 'none';

/** How far one account run got. The driver records into it; the connect path reads it once on failure. */
export class MarriottAccountTrace {
    phase?: MarriottAccountPhase;
    method?: Method;
    code?: Listed<typeof errorCodes>;
    http?: Listed<typeof marriottHttpClasses>;
    identity?: Listed<typeof marriottIdentityStatuses>;
    member?: Listed<typeof marriottMemberClasses>;
    private proofs = 0;
    beginProof(): void { this.proofs++; this.http = this.identity = this.member = undefined; }
    enter(phase: typeof proofPhases[number] | typeof otherPhases[number]): void {
        this.phase = (proofPhases as readonly string[]).includes(phase) && this.proofs > 1 ? 'reproof-' + phase as MarriottAccountPhase : phase;
        this.method = undefined; this.code = undefined;
    }
    call(method: Method): void { this.method = method; this.code = undefined; }
    /** Remember the connector code of a failed call, including one the driver turns into an observation. */
    failed(error: unknown): void {
        const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
        if (inList(errorCodes, code)) this.code = code;
    }
    observer(): { call: (method: Method) => void; fail: (error: unknown) => void } { return { call: method => this.call(method), fail: error => this.failed(error) }; }
    /** A call outside the browser helper: record its method and any failure, and return it unchanged. */
    watch<T>(method: Method, result: Promise<T>): Promise<T> { this.call(method); result.then(undefined, error => this.failed(error)); return result; }
    fetching(): void { this.http = 'none'; }
    fetched(status: unknown, identity?: unknown, member?: unknown): void {
        this.http = marriottHttpClass(status);
        if (inList(marriottIdentityStatuses, identity)) this.identity = identity;
        if (inList(marriottMemberClasses, member)) this.member = member;
    }
    /** The step for a failure, optionally with the connector error code. */
    step(code?: string): string | undefined {
        if (!this.phase) return undefined;
        const step = prefix + this.phase + (this.method ? '-at-' + this.method.replace('.', '-') : '') + (inList(errorCodes, code ?? this.code) ? '-code-' + (code ?? this.code) : '') +
            (this.http ? '-http-' + this.http : '') + (this.identity ? '-identity-' + this.identity : '') + (this.member ? '-member-' + this.member : '');
        // A tampered field collapses to no step, never a retained string.
        return marriottErrorDisplay(step).length ? step : undefined;
    }
}

/** Give a failed account run its step. Failures before the driver ran, and failures that already
 * carry their own step, are unchanged. A connector code survives as the mapped error's step. */
export function labelMarriottAccountError(error: unknown, trace: MarriottAccountTrace): unknown {
    try {
        if (!(error instanceof HotelError)) return error;
        // A malformed Marriott account step collapses to no step; only a complete step of the closed grammar is retained.
        if (error.step?.startsWith(prefix)) return marriottErrorDisplay(error.step).length ? error : new HotelError(error.code);
        if (error.step !== undefined && !inList(errorCodes, error.step)) return error;
        const code = error.step ?? (error.code === 'LOGIN_TIMEOUT' || error.code === 'HOTEL_SEARCH_TIMEOUT' ? 'timeout' : undefined);
        const step = trace.step(code);
        return step ? new HotelError(error.code, step) : error;
    // Labelling is diagnostics only: a failing trace keeps the original error.
    } catch { return error; }
}

const any = (values: readonly string[]) => '(?:' + values.join('|') + ')';
const dashed = new Map(Object.keys(methods).map(method => [method.replace('.', '-'), method] as const));
const suffix = new RegExp('^(?:-at-(' + any([...dashed.keys()]) + '))?(?:-code-(' + any(errorCodes) + '))?(?:-http-(' + any(marriottHttpClasses) + '))?' +
    '(?:-identity-(' + any(marriottIdentityStatuses) + '))?(?:-member-(' + any(marriottMemberClasses) + '))?$');
/** Only a complete step of the closed grammar is printed; anything else yields no lines. */
export function marriottErrorDisplay(step: string | undefined): string[] {
    if (!step || step.length > 256 || !step.startsWith(prefix)) return [];
    const matches: string[][] = [];
    for (const phase of marriottAccountPhases) {
        const head = prefix + phase;
        if (!step.startsWith(head)) continue;
        const match = suffix.exec(step.slice(head.length));
        if (!match) continue;
        const [, method, code, http, identity, member] = match;
        matches.push(['Stage: ' + phase, ...method ? ['Method: ' + dashed.get(method)!] : [], ...code ? ['Error: ' + code] : [], ...http ? ['HTTP: ' + http] : [],
            ...identity ? ['Identity status: ' + identity] : [], ...member ? ['Member class: ' + member] : []]);
    }
    return matches.length === 1 ? matches[0]! : [];
}
