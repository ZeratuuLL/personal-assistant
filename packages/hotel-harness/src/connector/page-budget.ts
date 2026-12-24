import {AsyncLocalStorage} from 'node:async_hooks';
import {performance} from 'node:perf_hooks';
import {methods, type Handle, type Method, type Params, type Results} from './compat/legacy-contract.js';
import {ConnectorError} from '../../../browser-extension/src/hotel/connector/transport/wire.js';
import {HotelError} from '../errors.js';
import type {RestrictCause} from './path-records.js';
import {hotelTrace, pageStage} from './trace.js';

/** A wait that rejects as `cancelled` on its signal's abort. */
export const delay = (ms: number, signal?: AbortSignal) => new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(new ConnectorError('cancelled'));
    const done = () => { clearTimeout(timer); signal?.removeEventListener('abort', onAbort); };
    const onAbort = () => { done(); reject(new ConnectorError('cancelled')); };
    const timer = setTimeout(() => { done(); resolve(); }, Math.max(0, ms));
    signal?.addEventListener('abort', onAbort, {once: true});
});

/** Contract 4b: the one shared page guard. A page step has one origin, taken before its first local
 * initiation or preparation call, and one fixed end: the earliest of origin + 20,000 ms, the original
 * operation end and any genuine enclosing end. It is never renewed: nested helpers, retries of
 * permitted observations, redirects, replacement and fallback reuse the guard of the outer workflow
 * step. The 10,000 ms usability target is diagnostic only. Provider code keeps every evidence and
 * stability check; the guard owns only the end, call retirement, the first terminal cause and
 * explicit completion. It has no recipe, witness or child state. */
const pageTargetMs = 10000;
export const pageStepMs = 20000;

export const pageKinds = ['initial-proof', 'final-proof', 'post-submit', 'post-human', 'search', 'rooms', 'pricing', 'human-preparation', 'credential-preparation'] as const;
export type PageKind = typeof pageKinds[number];
const pagePhases = ['load', 'usable', 'evidence'] as const;
type PagePhase = typeof pagePhases[number];
export type PageProvider = 'hilton' | 'ihg' | 'marriott';

/** The public timeout step: `page-<kind>-<phase>-timeout`. */
const pageTimeoutStep = (kind: PageKind, phase: PagePhase): string => `page-${kind}-${phase}-timeout`;
const timeoutSteps = new Map(pageKinds.flatMap(kind => pagePhases.map(phase => [pageTimeoutStep(kind, phase), {kind, phase}] as const)));
/** Only a complete step of the closed grammar is valid. */
export const validPageStep = (step: string | undefined): boolean => step !== undefined && timeoutSteps.has(step);
/** The display lines of a valid page step (none for anything else). */
export function pageStepLines(step: string | undefined): string[] {
    const parsed = step === undefined ? undefined : timeoutSteps.get(step);
    return parsed ? ['Page: ' + parsed.kind, 'Page phase: ' + parsed.phase] : [];
}
/** `HOTEL_PAGE_TIMEOUT`: terminal and value-free. Never pending readiness, signed-out or completed
 * unknown evidence, and never authority for a saved or human recovery layer. */
const pageTimeout = (kind: PageKind, phase: PagePhase): HotelError => new HotelError('HOTEL_PAGE_TIMEOUT', pageTimeoutStep(kind, phase));
export const isPageTimeout = (error: unknown): boolean => error instanceof HotelError && error.code === 'HOTEL_PAGE_TIMEOUT';

/** Wall (absolute request ends) and monotonic (every limit check) clocks. */
export interface PageClock {wall(): number; mono(): number}
/** The page clock (a test seam) and the page step: the command's `--page-timeout` (dispatch) or a test sets it. */
export const pageSeams: {clock: PageClock; stepMs: number} = {clock: {wall: () => Date.now(), mono: () => performance.now()}, stepMs: pageStepMs};
/** The command's page step (`--page-timeout`, default 20 s) is `pageSeams.stepMs`. An item over it
 * says so; a repeat is suggested with twice the step, up to the flag's maximum. */
export const maxPageTimeoutS = 120;
export const timedOutReason = (): string => `timed out: a page took over ${pageSeams.stepMs / 1000} s (HOTEL_PAGE_TIMEOUT)`;
export const longerPageTimeout = (): number => Math.min(maxPageTimeoutS, Math.ceil(pageSeams.stepMs / 500));
/** How a timed-out item may be repeated: with a longer step, or (at the maximum) with the same one. */
export const longerPageHint = (): string => pageSeams.stepMs >= maxPageTimeoutS * 1000
    ? `${maxPageTimeoutS} s is the maximum --page-timeout; a repeat can only use it again.`
    : `To allow longer pages, repeat with --page-timeout ${longerPageTimeout()}.`;

/** Mandatory cleanup keeps its own existing bound: never cut, refused or retried by a page end. Its
 * failure is recorded on the guard at the seam (it blocks publication whatever the provider does
 * with the rejection) and the step awaits the attempts it started. */
const pageCleanupMethods: readonly Method[] = ['private.release', 'tab.close', 'network.stop'];
/** Reads whose rejection is a failed evidence read (contract 4b: it sets the saved veto). Context
 * changes (`contextCodes`) before a counted candidate exists are ordinary loading; inside a
 * `counted` scope they are the candidate's lost continuity and restrict at the seam. One other
 * rejection does not restrict: the marked read of `sessionEnded` below. */
const evidenceMethods: readonly Method[] = ['sdk.read', 'fetch.read', 'document.probe', 'document.extract', 'network.observe', 'network.read'];
const contextCodes: readonly string[] = ['document-changed', 'stale-handle', 'node-replaced'];
/** The required reads of a step: evidence reads and the tab observations around them. */
const readMethods: readonly Method[] = [...evidenceMethods, 'tab.state', 'tab.wait'];
/** Rejection codes of a required read whose terminal meaning contract 4b preserves: network, authority,
 * ownership, access, effect uncertainty, cleanup and the operation's own cancellation (its expiry is
 * recognised separately). After one, the step can no longer complete, whatever the provider made of
 * the rejection; it is never a completed unknown or human-selection authority. */
const terminalCodes: readonly string[] = ['network-error', 'unauthorized-action', 'unauthorized-endpoint', 'unauthorized-projection', 'ownership-mismatch', 'epoch-unknown',
    'access-denied', 'rate-limited', 'permission-required', 'effect-unknown', 'cleanup-unconfirmed', 'retained-resource-unresolved', 'cancelled'];
/** Restrictive page facts (contract 4b): an observed challenge or refusal sets the saved veto at the
 * boundary of the call that returned it, before any sibling is awaited and whatever the provider later
 * makes of the page (it is never absence). Provider code still classifies the outcome itself. */
const restrictiveFacts: Readonly<Record<string, readonly string[]>> = {
    'page.challenge': ['true'], 'page.refusal': ['true'], 'login.shape': ['challenge', 'denied'],
    'marriott.login-shape.notice-class': ['challenge', 'access-denied', 'locked', 'rate-limited'],
};
const restrictiveFact = (id: string, value: unknown): boolean => restrictiveFacts[id]?.includes(String(value)) ?? false;
const restrictive = (value: unknown): boolean => {
    const facts = value && typeof value === 'object' ? (value as {facts?: unknown}).facts : undefined;
    return Array.isArray(facts) && facts.some(fact => fact && typeof fact === 'object' && restrictiveFact(String((fact as {id?: unknown}).id), (fact as {value?: unknown}).value));
};

/** What the guard needs from an operation: Marriott's primitive adapter (MarriottPrimitiveOperation)
 * satisfies it. `end` is the absolute request end; the adapter ignores it, and every call is still
 * bounded by the guard's own race. */
export interface PageCallTarget {
    /** `end`: the absolute request end. */
    call<M extends Method>(method: M, params: Params<M>, options?: {timeoutMs?: number; end?: number}): Promise<Results<M>>;
    /** The operation's own cancellation and original deadline, checked around every call. */
    readonly signal?: AbortSignal;
    remaining?(): number;
}
/** Cancellation, then the original operation's expiry: both terminal with their existing codes. */
export function operationLive(op: Pick<PageCallTarget, 'signal' | 'remaining'>): void {
    if (op.signal?.aborted) throw new ConnectorError('cancelled');
    if (op.remaining && op.remaining() <= 0) throw new ConnectorError('timeout');
}
interface PageGuardOptions {
    kind: PageKind;
    provider: PageProvider;
    /** The original operation end (absolute wall time). */
    operationEnd: number;
    /** A genuine enclosing task end (absolute) and the error that end keeps. */
    enclosing?: {end: number; error: () => Error};
    /** The invocation's saved veto (contract 4b): called on every restriction. */
    onRestrict?: (cause: RestrictCause) => void;
}
type PageOutcome = 'completed' | 'page-timeout' | 'operation-timeout' | 'cancelled' | 'stopped' | 'cleanup-failed';
/** One closed, value-free record per page step. Durations are bounded integers; unobserved
 * milestones are absent, never estimated. */
interface PageRecord {
    provider: PageProvider; kind: PageKind; outcome: PageOutcome; phase?: PagePhase;
    /** To completion or cutoff; the cleanup/reporting tail after it is `tailMs`, kept apart. */
    elapsedMs: number; tailMs: number; targetMiss: boolean; interactiveMs?: number; usableMs?: number; replacements: number;
}

const scope = new AsyncLocalStorage<PageGuard>();
/** The page step the current work belongs to, if any. */
export const currentPage = (): PageGuard | undefined => scope.getStore();

export class PageGuard {
    readonly kind: PageKind;
    readonly provider: PageProvider;
    /** The absolute wall end that is sent as every request end. */
    readonly end: number;
    private readonly monoEnd: number;
    private readonly wallOrigin: number;
    private readonly monoOrigin: number;
    /** The page's own 20 s end governs (otherwise an earlier or tied operation/enclosing end does). */
    private readonly own: boolean;
    private readonly enclosing?: PageGuardOptions['enclosing'];
    private readonly operationEnd: number;
    private readonly onRestrict?: (cause: RestrictCause) => void;
    state: 'open' | 'completed' | 'stopped' = 'open';
    private first?: unknown;
    private cleanupError?: unknown;
    /** The first required read rejected for a terminal reason: the step cannot complete after it. */
    private terminalRead?: unknown;
    private unresolved = 0;
    private readonly halted: Array<(error: unknown) => void> = [];
    private interactiveAt?: number;
    private usableAt?: number;
    private finishedAt?: number;
    private documents = new Set<string>();
    /** Mandatory cleanup attempts this step started (its own releases of late captures and the
     * provider's cleanup calls through the seam); the step awaits them before it returns. */
    private readonly releases = new Set<Promise<unknown>>();
    /** The documents of the counted candidates currently under `counted` (innermost last). */
    private readonly candidates: string[] = [];
    private replaced = 0;
    restricted = false;
    /** The read its provider marked as `sessionEndProbe` was refused with a redirect during an initial
     * proof (contract 4b's one exemption). Live 2026-12-22 (Marriott): 1 of 145 account reads in 28 runs
     * was refused this way, right after a positive first sample, while the 9 other runs that started
     * signed out all answered normally. Live 2026-12-24: the first read of a session that had just
     * expired was refused this way, and a fresh proof about 7 s later read it normally as signed out.
     * The redirect therefore suggests, but does not prove, that the session was ending; an
     * already signed-out session does not answer this way. It is no evidence: the read stays rejected
     * and the proof stays unknown. It only leaves the saved layer to a fresh proof
     * (`HotelRecoveryPolicy.proveStep`). */
    sessionEnded = false;
    constructor(options: PageGuardOptions) {
        const clock = pageSeams.clock;
        this.kind = options.kind; this.provider = options.provider; this.enclosing = options.enclosing; this.onRestrict = options.onRestrict;
        this.operationEnd = options.operationEnd;
        this.wallOrigin = clock.wall(); this.monoOrigin = clock.mono();
        const ownEnd = this.wallOrigin + pageSeams.stepMs, limit = Math.min(options.operationEnd, options.enclosing?.end ?? Infinity);
        // An operation or enclosing end wins an exact tie with the local page end.
        this.own = ownEnd < limit;
        this.end = Math.min(ownEnd, limit);
        this.monoEnd = this.monoOrigin + (this.end - this.wallOrigin);
    }
    /** Whole milliseconds left, by the earlier clock. A wall rollback cannot extend it. */
    left(): number {
        const clock = pageSeams.clock;
        return Math.floor(Math.min(this.end - clock.wall(), this.monoEnd - clock.mono()));
    }
    expired(): boolean { return this.left() <= 0; }
    elapsed(): number { return Math.max(0, Math.round(pageSeams.clock.mono() - this.monoOrigin)); }
    phase(): PagePhase { return this.usableAt !== undefined ? 'evidence' : this.interactiveAt !== undefined ? 'usable' : 'load'; }
    /** The terminal error of reaching the fixed end: the page timeout, or the earlier/tied
     * operation or enclosing end's existing code. */
    private endError(): Error {
        if (this.own) return pageTimeout(this.kind, this.phase());
        if (this.enclosing && this.enclosing.end < this.operationEnd) return this.enclosing.error();
        return new ConnectorError('timeout');
    }
    /** The first terminal cause; later causes never replace it (cleanup failure is kept apart). */
    stop(error: unknown): unknown {
        if (this.state === 'open') {
            this.state = 'stopped'; this.first = error; this.finishedAt = this.elapsed();
            for (const halt of this.halted.splice(0)) halt(error);
        }
        return this.state === 'stopped' ? this.first : error;
    }
    /** Stops at the fixed end (if not already stopped) and returns the governing cause. */
    expire(): unknown { return this.stop(this.endError()); }
    /** A provider stop classified from results received before the end stays the first validated
     * cause even when the page end was recorded while a sibling was still outstanding. Both are
     * terminal and forbid every recovery layer. */
    classified(error: unknown): void {
        if (this.state === 'stopped' && isPageTimeout(this.first) && error !== this.first && !isPageTimeout(error) &&
            !(error instanceof ConnectorError && (error.code === 'timeout' || error.code === 'cancelled'))) this.first = error;
    }
    /** A restriction (contract 4b): the invocation's saved veto, set synchronously. */
    restrict(cause: RestrictCause): void {
        this.restricted = true;
        try { this.onRestrict?.(cause); } catch { /* the veto sink never throws; a failure keeps the local flag */ }
    }
    /** Throws unless the guard is open and its end has not passed. */
    live(): void {
        if (this.state === 'stopped') throw this.first;
        if (this.state === 'completed') throw new HotelError('UNEXPECTED_RESPONSE');
        if (this.expired()) throw this.expire();
    }
    /** The step's usable content was positively observed (diagnostic only; never authority). */
    usable(): void { if (this.state === 'open' && !this.expired()) { this.interactiveAt ??= this.elapsed(); this.usableAt ??= this.elapsed(); } }
    /** The provider's explicit, synchronous completion after all required evidence and validation and
     * before mandatory final cleanup. It requires an open guard, no unresolved call and an unexpired
     * end. A completed step is not invalidated by its timer; publication still needs cleanup. */
    complete(): void {
        if (this.state === 'completed') return;
        this.live();
        // A required read that failed for a terminal reason stops the step with that failure as its
        // first cause: a provider's later classification cannot complete over it (contract 4b).
        if (this.terminalRead !== undefined) throw this.stop(this.terminalRead);
        if (this.unresolved > 0) throw this.stop(new HotelError('UNEXPECTED_RESPONSE'));
        this.state = 'completed'; this.finishedAt = this.elapsed();
    }
    /** Settles every mandatory cleanup attempt this step started so far. */
    async settled(): Promise<void> { while (this.releases.size) await Promise.allSettled([...this.releases]); }
    private track(attempt: Promise<unknown>): void { this.releases.add(attempt); void attempt.finally(() => this.releases.delete(attempt)).catch(() => undefined); }
    /** After a stop: lets the halted work unwind (it reaches its mandatory releases within a macrotask)
     * and awaits the cleanup attempts it started, until none is outstanding. */
    private async drained(): Promise<void> {
        for (;;) {
            await new Promise<void>(resolve => setImmediate(resolve));
            if (!this.releases.size) return;
            await this.settled();
        }
    }
    /** A mandatory cleanup failure: it supersedes every cause and blocks publication. */
    cleanupFailed(error: unknown): void { this.cleanupError ??= error; }
    get cleanupFailure(): unknown { return this.cleanupError; }
    get cause(): unknown { return this.first; }
    /** A counted candidate on `document` (contract 4b): while `work` runs, every tab observation through
     * this guard must show that same document at interactive-or-better readiness, and no read may be
     * refused for a changed context; otherwise the candidate lost its required continuity and the
     * saved veto is set at the seam, whatever `work` later makes of the sample. Work that escapes
     * with an error leaves the candidate unconfirmed and restricts too. The provider still decides
     * what the candidate means and when it is confirmed; it cannot lose the restriction. */
    async counted<T>(document: {id: string}, work: () => Promise<T>): Promise<T> {
        this.candidates.push(document.id);
        try { return await work(); }
        catch (error) { this.restrict('candidate-work-failed'); throw error; }
        finally { this.candidates.pop(); }
    }
    /** A full stability delay inside the step, or the step stops now: never a shortened delay. */
    async hold(ms: number, sleep: (ms: number, signal: AbortSignal) => Promise<void> = delay, signal?: AbortSignal): Promise<void> {
        this.live();
        if (ms >= this.left()) throw this.expire();
        await this.race(sleep(ms, signal!));
        this.live();
    }
    /** A sparse poll pause, clamped to the end; the next call then meets the end. */
    async pause(ms: number, sleep: (ms: number, signal: AbortSignal) => Promise<void> = delay, signal?: AbortSignal): Promise<void> {
        this.live();
        await this.race(sleep(Math.max(0, Math.min(ms, this.left())), signal!));
        if (this.state === 'stopped') throw this.first;
    }
    /** Resolves with `work`, or rejects with the governing cause at the fixed end or on an earlier
     * stop. `work` stays subscribed: its late fulfilment or rejection is inert. */
    private race<T>(work: Promise<T>, onLate?: (value: T) => void): Promise<T> {
        let lost = false, timer: ReturnType<typeof setTimeout> | undefined, halt!: (error: unknown) => void;
        work.then(value => { if (lost) onLate?.(value); }, () => undefined);
        const stopped = new Promise<never>((_resolve, reject) => {
            halt = error => { lost = true; reject(error); };
            this.halted.push(halt);
            timer = setTimeout(() => { lost = true; reject(this.expire()); }, Math.max(0, this.left()));
        });
        stopped.catch(() => undefined);
        return Promise.race([work, stopped]).finally(() => {
            clearTimeout(timer);
            const index = this.halted.indexOf(halt);
            if (index >= 0) this.halted.splice(index, 1);
        });
    }
    /** The bounded call seam. Before dispatch: open guard and unexpired end. The request carries the
     * fixed end; a caller timeout is clamped to it. After the awaited result: the end is checked
     * again, and a late result is rejected (a delivered private capture gets its release attempt).
     * Rejections of evidence reads set the saved veto before any caller can catch them. Cleanup
     * methods keep their own bounds. */
    async call<M extends Method>(op: PageCallTarget, method: M, params: Params<M>, options: {timeoutMs?: number; navigationProbe?: boolean; sessionEndProbe?: boolean} = {}): Promise<Results<M>> {
        const {navigationProbe = false, sessionEndProbe = false, ...callOptions} = options;
        if (pageCleanupMethods.includes(method)) {
            // Mandatory cleanup: its own bound, its failure recorded here, and the step awaits it.
            const attempt = op.call(method, params, callOptions).catch((error: unknown) => { this.cleanupFailed(error); throw error; });
            this.track(attempt);
            return attempt;
        }
        operationLive(op);
        this.live();
        const left = this.left();
        if (left < 1) throw this.expire();
        // The page's 20 s budget is the only real limit: a call without its own timeout gets the time
        // left in this step, capped only by the contract's per-method maximum (extension-side ceiling).
        const timeoutMs = Math.floor(Math.min(callOptions.timeoutMs ?? methods[method].maxTimeoutMs, left));
        if (timeoutMs < 1) throw this.expire();
        this.unresolved++;
        // A delivered capture that arrives late (or after a stop) still gets its release attempt; a
        // failed release is a cleanup failure that blocks publication.
        const release = (value: unknown): Promise<void> => {
            const result = value && typeof value === 'object' ? (value as {result?: Handle}).result : undefined;
            if (result?.kind !== 'private-result') return Promise.resolve();
            const attempt = op.call('private.release', {result: result as Params<'private.release'>['result']}).then(() => undefined, (error: unknown) => { this.cleanupFailed(error); });
            this.track(attempt);
            return attempt;
        };
        try {
            const request = op.call(method, params, {timeoutMs, end: this.end});
            const value = await this.race(request, late => { void release(late); });
            try { operationLive(op); } catch (error) { await release(value); throw error; }
            if (this.state !== 'open' || this.expired()) {
                const cause = this.state === 'open' ? this.expire() : this.state === 'stopped' ? this.first : new HotelError('UNEXPECTED_RESPONSE');
                await release(value);
                throw cause;
            }
            if (restrictive(value)) this.restrict('restrictive-fact');
            this.observe(value);
            return value;
        } catch (error) {
            if (this.state === 'stopped') throw this.first;
            const code = error instanceof ConnectorError ? error.code : undefined;
            const dead = op.remaining !== undefined && (op.signal?.aborted || op.remaining() <= 0);
            // A required read refused for a terminal reason (or by the operation's own end) forbids completion.
            if (code !== undefined && readMethods.includes(method) && (terminalCodes.includes(code) || code === 'timeout' && dead)) this.terminalRead ??= error;
            if ((code === 'cancelled' || code === 'timeout') && dead) throw error;
            if (this.state === 'open' && this.expired()) throw this.expire();
            // A post-submit probe explicitly identified by its provider as a navigation observation
            // can race the commit after tab.state: the old document then refuses as unauthorized-origin.
            // That one refusal is changed context, not an authority result. Every unmarked origin
            // refusal, and every method outside this exact post-submit probe, remains restrictive.
            const navigation = navigationProbe && this.kind === 'post-submit' && method === 'document.probe' && code === 'unauthorized-origin';
            const context = code !== undefined && (contextCodes.includes(code) || navigation);
            // A read its provider marked (Marriott: identity 1, or identity 2 after a positive first),
            // refused with a redirect: the session was ending. Any other read, code, page kind or a
            // counted candidate restricts.
            const sessionEnd = sessionEndProbe && this.kind === 'initial-proof' && method === 'fetch.read' && code === 'redirect-refused' && !this.candidates.length;
            if (sessionEnd) this.sessionEnded = true;
            else if (evidenceMethods.includes(method) && !context) this.restrict('evidence-read-refused');
            // A counted candidate whose read is refused for a changed context lost its continuity.
            if (context && this.candidates.length) this.restrict('candidate-read-context-changed');
            throw error;
        } finally { this.unresolved--; }
    }
    /** Interactive-or-better tab results are milestones only; a different document is a replacement.
     * Inside a `counted` scope a result that does not show the candidate's document at
     * interactive-or-better readiness is its lost or inconclusive continuity: it restricts. */
    private observe(value: unknown): void {
        if (!value || typeof value !== 'object' || !('ready' in value)) return;
        const state = value as {ready?: unknown; document?: {id?: unknown} | null};
        const candidate = this.candidates.at(-1);
        if (candidate !== undefined && !(state.document?.id === candidate && (state.ready === 'interactive' || state.ready === 'complete'))) this.restrict('candidate-continuity-lost');
        if (!state.document || typeof state.document.id !== 'string') return;
        if (!this.documents.has(state.document.id)) {
            // A replacement starts a new timing segment: milestones never compare different documents.
            if (this.documents.size) { this.replaced = Math.min(9999, this.replaced + 1); this.interactiveAt = undefined; this.usableAt = undefined; }
            this.documents.add(state.document.id);
        }
        if (state.ready === 'interactive' || state.ready === 'complete') this.interactiveAt ??= this.elapsed();
    }
    /** Any other awaited page work (for example a lifecycle acquisition that issues its own calls):
     * the same checks before and after, and it retires at the fixed end or on a stop. */
    async bounded<T>(work: () => Promise<T>): Promise<T> {
        this.live();
        this.unresolved++;
        try {
            const value = await this.race(work());
            this.live();
            return value;
        } finally { this.unresolved--; }
    }
    /** The outer work of a step. It retires at the fixed end or on a stop while the guard is open: the
     * work's guarded calls are halted, it is given a macrotask to unwind to its mandatory releases,
     * those are awaited, and only then does the governing cause reject (the work's own settlement
     * during that unwind still wins). After that the work's late settlement is inert. A completed
     * step is never cut by the page timer: its closing validation runs under the operation's end. */
    retire<T>(work: () => Promise<T>): Promise<T> {
        return new Promise<T>((resolve, reject) => {
            let outcome: {value: T} | {error: unknown} | undefined, settled = false, retiring = false, timer: ReturnType<typeof setTimeout> | undefined;
            const finish = () => {
                if (settled || !outcome) return;
                settled = true; clearTimeout(timer);
                const index = this.halted.indexOf(halt);
                if (index >= 0) this.halted.splice(index, 1);
                if ('value' in outcome) resolve(outcome.value); else reject(outcome.error);
            };
            const retire = (error: unknown) => {
                if (settled || retiring) return;
                retiring = true;
                // After the unwind, the guard's first cause governs: a stop the work classified from
                // results received before the end (`classified`) has replaced the recorded page end.
                void this.drained().then(() => { outcome ??= {error: this.state === 'stopped' ? this.first : error}; finish(); });
            };
            const halt = (error: unknown) => retire(error);
            this.halted.push(halt);
            timer = setTimeout(() => { if (this.state === 'open') retire(this.expire()); }, Math.max(0, this.left()));
            let promise: Promise<T>;
            try { promise = work(); } catch (error) { promise = Promise.reject(error); }
            promise.then(value => { outcome ??= {value}; finish(); }, (error: unknown) => { outcome ??= {error}; finish(); });
        });
    }
    /** An operation view whose every call passes this guard and whose other asynchronous methods are
     * admitted and bounded by it. A method runs on this view, so the calls it makes itself (for
     * example an adoption's `tab.adopt`) pass the seam too and carry the fixed end: nothing it holds
     * before dispatch can dispatch after the end. */
    bind<T extends PageCallTarget>(op: T): T {
        const guard = this;
        const view: T = new Proxy(op, {get(target, key, receiver) {
            if (key === 'call') return (method: Method, params: Params<Method>, options?: {timeoutMs?: number}) => guard.call(target, method, params, options);
            const value = Reflect.get(target, key, receiver);
            if (typeof value !== 'function') return value;
            return (...args: unknown[]) => {
                operationLive(target); guard.live();
                const result = value.apply(view, args);
                return result instanceof Promise ? guard.bounded(() => result) : result;
            };
        }});
        return view;
    }
    record(outcome: PageOutcome): PageRecord {
        const now = this.elapsed(), elapsedMs = Math.min(3600000, this.finishedAt ?? now);
        return {provider: this.provider, kind: this.kind, outcome, ...outcome === 'page-timeout' ? {phase: this.phase()} : {},
            elapsedMs, tailMs: Math.min(3600000, Math.max(0, now - elapsedMs)), targetMiss: (this.usableAt ?? elapsedMs) >= pageTargetMs,
            ...this.interactiveAt !== undefined ? {interactiveMs: Math.min(3600000, this.interactiveAt)} : {},
            ...this.usableAt !== undefined ? {usableMs: Math.min(3600000, this.usableAt)} : {}, replacements: this.replaced};
    }
}

/** The closed outcome class of a finished step. */
function outcomeOf(guard: PageGuard, error: unknown): PageOutcome {
    if (guard.cleanupFailure !== undefined) return 'cleanup-failed';
    if (guard.state === 'completed') return 'completed';
    if (isPageTimeout(error)) return 'page-timeout';
    if (error instanceof ConnectorError && error.code === 'timeout') return 'operation-timeout';
    if (error instanceof ConnectorError && error.code === 'cancelled') return 'cancelled';
    return 'stopped';
}

/** Bounded, in-memory, value-free page records of this process (failure diagnostics only). */
const maxPageRecords = 64;
const records: PageRecord[] = [];
export const pageRecords = (): PageRecord[] => records.map(record => ({...record}));
function keep(record: PageRecord): void {
    try {
        records.push(record); if (records.length > maxPageRecords) records.shift();
        hotelTrace({source: record.provider, stage: pageStage(record.kind), step: 'page-' + record.kind, phase: 'end',
            outcome: record.outcome === 'completed' ? 'completed' : record.outcome === 'page-timeout' || record.outcome === 'operation-timeout' ? 'timeout' : record.outcome === 'cancelled' ? 'cancelled' : 'failed',
            // `cause`: the phase the page reached (as `PageGuard.phase`), the timeout's own phase included.
            ...record.outcome === 'completed' ? {} : {error: record.outcome}, cause: record.phase ?? (record.usableMs !== undefined ? 'evidence' : record.interactiveMs !== undefined ? 'usable' : 'load'), dur: record.elapsedMs,
            counts: {'tail-ms': record.tailMs, 'target-miss': record.targetMiss ? 1 : 0, replacements: record.replacements,
                ...record.interactiveMs !== undefined ? {'interactive-ms': record.interactiveMs} : {}, ...record.usableMs !== undefined ? {'usable-ms': record.usableMs} : {}}});
    } catch { /* recording never changes an outcome */ }
}

/** Runs `work` as the outer page step of `guard`. Work must complete the guard explicitly; a return
 * without completion is not accepted. Open work retires at the fixed end or on a stop (`retire`),
 * whatever it is awaiting. On failure the first terminal cause is kept; a recorded cleanup failure
 * supersedes it. A completed step's later error (for example a cleanup failure or a typed
 * preparation outcome) is propagated unchanged. */
export async function withPage<T>(guard: PageGuard, work: (guard: PageGuard) => Promise<T>): Promise<T> {
    let failure: unknown;
    hotelTrace({source: guard.provider, stage: pageStage(guard.kind), step: 'page-' + guard.kind, phase: 'start'});
    try {
        let value: T;
        try { value = await scope.run(guard, () => guard.retire(() => work(guard))); }
        finally { await guard.settled(); }
        if (guard.cleanupFailure !== undefined) throw guard.cleanupFailure;
        if (guard.state !== 'completed') throw guard.state === 'stopped' ? guard.cause : guard.expired() ? guard.expire() : guard.stop(new HotelError('UNEXPECTED_RESPONSE'));
        return value;
    } catch (error) {
        // A local request timeout at the fixed end is that end's own expiry.
        if (guard.state === 'open' && error instanceof ConnectorError && error.code === 'timeout' && guard.expired()) guard.expire();
        guard.classified(error);
        failure = guard.cleanupFailure ?? (guard.state === 'completed' ? error : guard.stop(error));
        throw failure;
    } finally { keep(guard.record(outcomeOf(guard, failure))); }
}
/** The current page when one exists (nested helpers reuse it); otherwise `work` becomes its own outer
 * step of `kind` (a provider entry point called directly). `output`: the work's returned value is
 * that own step's completed output (a prepared tab or document, with no cleanup after it), so the
 * step completes synchronously on return; a nested call never completes its caller's step. */
export function inPage<T>(options: PageGuardOptions, work: (guard: PageGuard) => Promise<T>, output = false): Promise<T> {
    const current = currentPage();
    if (current) return work(current);
    return withPage(new PageGuard(options), async guard => { const value = await work(guard); if (output) guard.complete(); return value; });
}
/** Completes the current page, if any (a test double's explicit completion). */
export function completePage<T>(value: T): T { currentPage()?.complete(); return value; }
