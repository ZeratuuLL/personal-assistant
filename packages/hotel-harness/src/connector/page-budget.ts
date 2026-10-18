import {AsyncLocalStorage} from 'node:async_hooks';
import {performance} from 'node:perf_hooks';
import type {Handle, Method, Params, Results} from '../../../browser-extension/src/hotel/connector/contract.js';
import {ConnectorError} from '../../../browser-extension/src/hotel/connector/transport/wire.js';
import {HotelError} from '../errors.js';

/** Contract 4b: the one shared page guard. A page step has one origin, taken before its first local
 * initiation or preparation call, and one fixed end: the earliest of origin + 20,000 ms, the original
 * operation end and any genuine enclosing end. It is never renewed: nested helpers, retries of
 * permitted observations, redirects, replacement and fallback reuse the guard of the outer workflow
 * step. The 10,000 ms usability target is diagnostic only. Provider code keeps every evidence and
 * stability check; the guard owns only the end, call retirement, the first terminal cause and
 * explicit completion. It has no recipe, witness or child state. */
export const pageTargetMs = 10000;
export const pageStepMs = 20000;

export const pageKinds = ['initial-proof', 'final-proof', 'post-submit', 'post-human', 'search', 'rooms', 'pricing', 'human-preparation', 'credential-preparation'] as const;
export type PageKind = typeof pageKinds[number];
export const pagePhases = ['load', 'usable', 'evidence'] as const;
export type PagePhase = typeof pagePhases[number];
export type PageProvider = 'hilton' | 'ihg' | 'marriott';

/** The public timeout step: `page-<kind>-<phase>-timeout`. */
export const pageTimeoutStep = (kind: PageKind, phase: PagePhase): string => `page-${kind}-${phase}-timeout`;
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
export const pageTimeout = (kind: PageKind, phase: PagePhase): HotelError => new HotelError('HOTEL_PAGE_TIMEOUT', pageTimeoutStep(kind, phase));
export const isPageTimeout = (error: unknown): boolean => error instanceof HotelError && error.code === 'HOTEL_PAGE_TIMEOUT';

/** Wall (absolute request ends) and monotonic (every limit check) clocks. */
export interface PageClock {wall(): number; mono(): number}
/** Test seams only; production never changes them. */
export const pageSeams: {clock: PageClock; stepMs: number} = {clock: {wall: () => Date.now(), mono: () => performance.now()}, stepMs: pageStepMs};

/** Mandatory cleanup keeps its own existing bound: never cut, refused or retried by a page end. */
export const pageCleanupMethods: readonly Method[] = ['private.release', 'tab.close', 'network.stop'];
/** Reads whose rejection is a failed evidence read (contract 4b: it sets the saved veto). Context
 * changes (`contextCodes`) are left to the provider: before a counted candidate exists they are
 * ordinary loading, afterwards the provider records the lost continuity itself. */
const evidenceMethods: readonly Method[] = ['sdk.read', 'fetch.read', 'document.probe', 'document.extract', 'network.observe', 'network.read'];
const contextCodes: readonly string[] = ['document-changed', 'stale-handle', 'node-replaced'];
/** Restrictive page facts (contract 4b): an observed challenge or refusal sets the saved veto at the
 * boundary of the call that returned it, before any sibling is awaited and whatever the provider later
 * makes of the page (it is never absence). Provider code still classifies the outcome itself. */
const restrictiveFacts: Readonly<Record<string, readonly string[]>> = {
    'page.challenge': ['true'], 'page.refusal': ['true'], 'login.shape': ['challenge', 'denied'],
    'marriott.login-shape.notice-class': ['challenge', 'access-denied', 'locked', 'rate-limited'],
};
export const restrictiveFact = (id: string, value: unknown): boolean => restrictiveFacts[id]?.includes(String(value)) ?? false;
const restrictive = (value: unknown): boolean => {
    const facts = value && typeof value === 'object' ? (value as {facts?: unknown}).facts : undefined;
    return Array.isArray(facts) && facts.some(fact => fact && typeof fact === 'object' && restrictiveFact(String((fact as {id?: unknown}).id), (fact as {value?: unknown}).value));
};

/** What the guard needs from an operation: LocalHotelOperation and the provider fixtures both
 * satisfy it. `end` is the absolute request end (LocalHotelOperation sends it as the command
 * deadline); an operation that ignores it is still bounded by the guard's own race. */
export interface PageCallTarget {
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
export interface PageGuardOptions {
    kind: PageKind;
    provider: PageProvider;
    /** The original operation end (absolute wall time). */
    operationEnd: number;
    /** A genuine enclosing task end (absolute) and the error that end keeps. */
    enclosing?: {end: number; error: () => Error};
    /** The invocation's saved veto (contract 4b): called on every restriction. */
    onRestrict?: () => void;
}
export type PageOutcome = 'completed' | 'page-timeout' | 'operation-timeout' | 'cancelled' | 'stopped' | 'cleanup-failed';
/** One closed, value-free record per page step. Durations are bounded integers; unobserved
 * milestones are absent, never estimated. */
export interface PageRecord {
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
    private readonly onRestrict?: () => void;
    state: 'open' | 'completed' | 'stopped' = 'open';
    private first?: unknown;
    private cleanupError?: unknown;
    private unresolved = 0;
    private readonly halted: Array<(error: unknown) => void> = [];
    private interactiveAt?: number;
    private usableAt?: number;
    private finishedAt?: number;
    private documents = new Set<string>();
    /** Release attempts for captures that arrived after their call retired; the step awaits them. */
    private readonly releases = new Set<Promise<void>>();
    private replaced = 0;
    restricted = false;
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
    /** A restriction (contract 4b): the invocation's saved veto, set synchronously. */
    restrict(): void {
        this.restricted = true;
        try { this.onRestrict?.(); } catch { /* the veto sink never throws; a failure keeps the local flag */ }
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
        if (this.unresolved > 0) throw this.stop(new HotelError('UNEXPECTED_RESPONSE'));
        this.state = 'completed'; this.finishedAt = this.elapsed();
    }
    /** Settles the release attempts of captures that arrived after their call retired. */
    async settled(): Promise<void> { while (this.releases.size) await Promise.allSettled([...this.releases]); }
    /** A mandatory cleanup failure: it supersedes every cause and blocks publication. */
    cleanupFailed(error: unknown): void { this.cleanupError ??= error; }
    get cleanupFailure(): unknown { return this.cleanupError; }
    get cause(): unknown { return this.first; }
    /** A full stability delay inside the step, or the step stops now: never a shortened delay. */
    async hold(ms: number, sleep: (ms: number, signal: AbortSignal) => Promise<void>, signal: AbortSignal): Promise<void> {
        this.live();
        if (ms >= this.left()) throw this.expire();
        await this.race(sleep(ms, signal));
        this.live();
    }
    /** A sparse poll pause, clamped to the end; the next call then meets the end. */
    async pause(ms: number, sleep: (ms: number, signal: AbortSignal) => Promise<void>, signal: AbortSignal): Promise<void> {
        this.live();
        await this.race(sleep(Math.max(0, Math.min(ms, this.left())), signal));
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
    async call<M extends Method>(op: PageCallTarget, method: M, params: Params<M>, options: {timeoutMs?: number} = {}): Promise<Results<M>> {
        if (pageCleanupMethods.includes(method)) return op.call(method, params, options);
        operationLive(op);
        this.live();
        const left = this.left();
        if (left < 1) throw this.expire();
        const timeoutMs = options.timeoutMs === undefined ? undefined : Math.floor(Math.min(options.timeoutMs, left));
        if (timeoutMs !== undefined && timeoutMs < 1) throw this.expire();
        this.unresolved++;
        // A delivered capture that arrives late (or after a stop) still gets its release attempt; a
        // failed release is a cleanup failure that blocks publication.
        const release = async (value: unknown): Promise<void> => {
            const result = value && typeof value === 'object' ? (value as {result?: Handle}).result : undefined;
            if (result?.kind !== 'private-result') return;
            try { await op.call('private.release', {result: result as Params<'private.release'>['result']}); }
            catch (error) { this.cleanupFailed(error); }
        };
        try {
            const request = op.call(method, params, {...timeoutMs === undefined ? {} : {timeoutMs}, end: this.end});
            const value = await this.race(request, late => { const pending = release(late); this.releases.add(pending); void pending.finally(() => this.releases.delete(pending)); });
            try { operationLive(op); } catch (error) { await release(value); throw error; }
            if (this.state !== 'open' || this.expired()) {
                const cause = this.state === 'open' ? this.expire() : this.state === 'stopped' ? this.first : new HotelError('UNEXPECTED_RESPONSE');
                await release(value);
                throw cause;
            }
            if (restrictive(value)) this.restrict();
            this.observe(value);
            return value;
        } catch (error) {
            if (this.state === 'stopped') throw this.first;
            if (error instanceof ConnectorError && (error.code === 'cancelled' || error.code === 'timeout') && op.remaining && (op.signal?.aborted || op.remaining() <= 0)) throw error;
            if (this.state === 'open' && this.expired()) throw this.expire();
            if (evidenceMethods.includes(method) && !(error instanceof ConnectorError && contextCodes.includes(error.code))) this.restrict();
            throw error;
        } finally { this.unresolved--; }
    }
    /** Interactive-or-better tab results are milestones only; a different document is a replacement. */
    private observe(value: unknown): void {
        if (!value || typeof value !== 'object' || !('ready' in value)) return;
        const state = value as {ready?: unknown; document?: {id?: unknown} | null};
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
    /** An operation view whose every call passes this guard and whose other asynchronous methods are
     * bounded by it. */
    bind<T extends PageCallTarget>(op: T): T {
        const guard = this;
        return new Proxy(op, {get(target, key, receiver) {
            if (key === 'call') return (method: Method, params: Params<Method>, options?: {timeoutMs?: number}) => guard.call(target, method, params, options);
            const value = Reflect.get(target, key, receiver);
            if (typeof value !== 'function') return value;
            return (...args: unknown[]) => {
                const result = value.apply(target, args);
                return result instanceof Promise ? guard.bounded(() => result) : result;
            };
        }});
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
export const maxPageRecords = 64;
const records: PageRecord[] = [];
export const pageRecords = (): PageRecord[] => records.map(record => ({...record}));
function keep(record: PageRecord): void {
    try { records.push(record); if (records.length > maxPageRecords) records.shift(); } catch { /* recording never changes an outcome */ }
}

/** Runs `work` as the outer page step of `guard`. Work must complete the guard explicitly; a return
 * without completion is not accepted. On failure the first terminal cause is kept; a recorded
 * cleanup failure supersedes it. A completed step's later error (for example a cleanup failure or
 * a typed preparation outcome) is propagated unchanged. */
export async function withPage<T>(guard: PageGuard, work: (guard: PageGuard) => Promise<T>): Promise<T> {
    let failure: unknown;
    try {
        let value: T;
        try { value = await scope.run(guard, () => work(guard)); }
        finally { await guard.settled(); }
        if (guard.cleanupFailure !== undefined) throw guard.cleanupFailure;
        if (guard.state !== 'completed') throw guard.state === 'stopped' ? guard.cause : guard.expired() ? guard.expire() : guard.stop(new HotelError('UNEXPECTED_RESPONSE'));
        return value;
    } catch (error) {
        // A local request timeout at the fixed end is that end's own expiry.
        if (guard.state === 'open' && error instanceof ConnectorError && error.code === 'timeout' && guard.expired()) guard.expire();
        // A provider stop the work classified from results fulfilled before the end stays the first
        // validated cause even when the page end was recorded while a sibling was still outstanding.
        // Both are terminal and forbid every recovery layer.
        const classified = guard.state === 'stopped' && isPageTimeout(guard.cause) && error !== guard.cause && !isPageTimeout(error) &&
            !(error instanceof ConnectorError && (error.code === 'timeout' || error.code === 'cancelled'));
        failure = guard.cleanupFailure ?? (guard.state === 'completed' || classified ? error : guard.stop(error));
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
/** Runs `work` outside any page step (human interaction, delivery mechanics, settlement). */
export const outsidePage = <T>(work: () => Promise<T>): Promise<T> => scope.exit(work);
/** Completes the current page, if any (a test double's explicit completion). */
export function completePage<T>(value: T): T { currentPage()?.complete(); return value; }
