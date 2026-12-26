/** Value-free request trace: one private JSON-lines file per tool call.
 *
 * Every record names where a call is (admission, sign-in, search, read, cleanup,
 * result) with closed fields, slugs and integers only. Anything else is dropped and
 * replaced by one `invalid-record` point. Writing never throws into the caller.
 * The dispatcher passes its call ID as `PA_TRACE_ID`; a direct CLI run makes one.
 * Admission grants and waits have their own helpers (`traceGrant`, `traceRelease`, `traceWait`,
 * and `traceRelayed` for the extension's events), and child-tab ancestry its own (`traceChildTab`),
 * at the end of this file.
 * Python twin and reader: request_trace.py. Filesystem and home lookups happen only
 * inside `trace()`, so importing this module touches neither (tests mock both). */
import fs from 'node:fs';
import {randomBytes} from 'node:crypto';
import os from 'node:os';
import path from 'node:path';

export type TraceStage = 'admission'|'sign-in'|'search'|'read'|'cleanup'|'result';
export type TraceOutcome = 'completed'|'failed'|'timeout'|'cancelled'|'partial'|'skipped'|'refused';
export type TraceRecord = {
    source: string; operation: string; stage: TraceStage; step: string;
    phase: 'start'|'end'|'point';
    outcome?: TraceOutcome;
    error?: string; cause?: string; dur?: number;
    coverage?: {returned?: number; total?: number};
    counts?: Record<string, number>;
    /** The tier the event happened in; absent means the harness. */
    tier?: TraceTier;
    /** The admission lane the record concerns: an airline lane, a hotel source runtime, a saved profile. */
    lane?: string;
    /** What a wait waited on: the holder's source, its lane and the kind of resource. */
    blocker?: TraceBlocker;
    /** When the event happened (epoch ms) if it is written later, such as one relayed from the
     * extension; `t` stays the write time. */
    at?: number;
    /** A child tab's random per-run token (`traceChildTab`), never a Chrome tab id or URL. */
    child?: string;
};
export type TraceTier = 'harness'|'extension';
export type TraceBlocker = {source: string; lane: string; kind: string};

const STAGES = new Set(['admission','sign-in','search','read','cleanup','result']);
const PHASES = new Set(['start','end','point']);
const OUTCOMES = new Set(['completed','failed','timeout','cancelled','partial','skipped','refused']);
const SLUG = /^[a-z][a-z0-9.-]{0,63}$/, CHILD = /^[a-f0-9]{32}$/, CALL_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const TIERS = new Set(['harness','extension']);
const KEYS = new Set(['source','operation','stage','step','phase','outcome','error','cause','dur','coverage','counts','tier','lane','blocker','at','child']);
export const RECORD_BYTES = 512, CALL_RECORDS = 2000;

const slug = (value: unknown): value is string => typeof value === 'string' && SLUG.test(value);
const count = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const plain = (value: unknown): value is Record<string, unknown> =>
    !!value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype;

/** `<application folder>/runs/trace`; tests point `PA_TRACE_HOME` (the private trace store) or HOME elsewhere. */
export function traceDirectory(): string {
    const store = process.env.PA_TRACE_HOME;
    return store ? path.join(path.dirname(store), 'runs', 'trace')
        : path.join(os.homedir(), 'Library', 'Application Support', 'Personal Assistant', 'runs', 'trace');
}

let call: string | undefined, sequence = 0, written = 0, truncated = false, ready = false;

/** This call's ID: the dispatcher's, or one made here for a direct CLI run. */
export function callId(): string {
    if (call === undefined) {
        const given = process.env.PA_TRACE_ID;
        call = given && CALL_ID.test(given) ? given : 'c-' + randomBytes(8).toString('hex');
        process.env.PA_TRACE_ID = call;
    }
    return call;
}

/** The checked line, or undefined when any field is not exactly the closed contract. */
function line(r: unknown, id: string): string | undefined {
    if (!plain(r) || Object.keys(r).some(key => !KEYS.has(key))) return undefined;
    if (!slug(r.source) || !slug(r.operation) || !slug(r.step) || typeof r.stage !== 'string' || !STAGES.has(r.stage) ||
        typeof r.phase !== 'string' || !PHASES.has(r.phase)) return undefined;
    if (r.outcome !== undefined && (typeof r.outcome !== 'string' || !OUTCOMES.has(r.outcome))) return undefined;
    if ((r.error !== undefined && !slug(r.error)) || (r.cause !== undefined && !slug(r.cause)) || (r.dur !== undefined && !count(r.dur))) return undefined;
    let coverage: {returned?: number; total?: number} | undefined, counts: Record<string, number> | undefined;
    if (r.coverage !== undefined) {
        const c = r.coverage;
        if (!plain(c) || Object.keys(c).some(key => key !== 'returned' && key !== 'total') ||
            (c.returned !== undefined && !count(c.returned)) || (c.total !== undefined && !count(c.total))) return undefined;
        coverage = {...c.returned !== undefined ? {returned: c.returned as number} : {}, ...c.total !== undefined ? {total: c.total as number} : {}};
    }
    if (r.counts !== undefined) {
        if (!plain(r.counts) || Object.entries(r.counts).some(([key, value]) => !slug(key) || !count(value))) return undefined;
        counts = {...r.counts as Record<string, number>};
    }
    if ((r.tier !== undefined && (typeof r.tier !== 'string' || !TIERS.has(r.tier))) || (r.lane !== undefined && !slug(r.lane)) ||
        (r.at !== undefined && !count(r.at)) || (r.child !== undefined && (typeof r.child !== 'string' || !CHILD.test(r.child)))) return undefined;
    let blocker: TraceBlocker | undefined;
    if (r.blocker !== undefined) {
        const b = r.blocker;
        if (!plain(b) || Object.keys(b).length !== 3 || !slug(b.source) || !slug(b.lane) || !slug(b.kind)) return undefined;
        blocker = {source: b.source, lane: b.lane, kind: b.kind};
    }
    const record = {t: Date.now(), call: id, seq: sequence + 1, pid: process.pid, source: r.source, operation: r.operation,
        stage: r.stage, step: r.step, phase: r.phase, ...r.outcome !== undefined ? {outcome: r.outcome} : {},
        ...r.error !== undefined ? {error: r.error} : {}, ...r.cause !== undefined ? {cause: r.cause} : {},
        ms: Math.floor(performance.now()), ...r.dur !== undefined ? {dur: r.dur} : {},
        ...coverage ? {coverage} : {}, ...counts ? {counts} : {},
        ...r.tier !== undefined ? {tier: r.tier} : {}, ...r.lane !== undefined ? {lane: r.lane} : {},
        ...blocker ? {blocker} : {}, ...r.at !== undefined ? {at: r.at} : {}, ...r.child !== undefined ? {child: r.child} : {}};
    const text = JSON.stringify(record);
    return Buffer.byteLength(text) <= RECORD_BYTES ? text + '\n' : undefined;
}

/** Appends one record to this call's file. Never throws, never waits on another writer. */
export function trace(r: TraceRecord): void {
    try {
        // Under node's test runner only an explicit test store is written: a test file run on its
        // own (without npm test's isolated PA_TRACE_HOME) never adds records to the real trace folder.
        if (truncated || process.env.NODE_TEST_CONTEXT && !process.env.PA_TRACE_HOME) return;
        if (budgeted(r)) return;
        append(r);
    } catch { /* Tracing never alters execution. */ }
}

function append(r: TraceRecord): void {
    const id = callId();
    let text = line(r, id);
    const checked = text !== undefined;
    if (text === undefined) {
        const raw: Record<string, unknown> = plain(r) ? r : {};
        text = line({source: slug(raw.source) ? raw.source : 'unknown', operation: slug(raw.operation) ? raw.operation : 'unknown',
            stage: typeof raw.stage === 'string' && STAGES.has(raw.stage) ? raw.stage : 'result', step: 'invalid-record', phase: 'point'}, id)!;
    }
    if (written >= CALL_RECORDS) {
        truncated = true;
        text = line({source: 'trace', operation: 'trace', stage: 'result', step: 'truncated', phase: 'point'}, id)!;
    }
    const directory = traceDirectory();
    if (!ready) { fs.mkdirSync(directory, {recursive: true, mode: 0o700}); ready = true; }
    fs.appendFileSync(path.join(directory, id + '.jsonl'), text, {mode: 0o600});
    sequence++; written++;
    // Only a record of the closed contract reaches the evidence file.
    if (checked) noteSignInStep(r);
}

/* The sign-in steps this process traced, for the evidence record (sign-in-evidence.ts). Single page
 * reads and span starts are left out; a repeated step is counted, not repeated. */
export const SIGN_IN_STEPS = 60;
type SignInStep = {source: string; at: number; text: string; times: number};
const signInSteps: SignInStep[] = [], PAGE_READ = /^(?:prim|sdk|tab|document|proof)\.|\.dom\./;
function noteSignInStep(r: TraceRecord): void {
    if (!plain(r) || r.stage !== 'sign-in' || r.phase === 'start' && r.step !== 'account-recover' || typeof r.step !== 'string' || PAGE_READ.test(r.step)) return;
    const counts = Object.entries(r.counts ?? {}).map(([key, value]) => `${key}=${value}`).join(' ');
    const text = [r.step, ...r.phase === 'start' ? ['start'] : [], r.outcome, r.error, r.cause, counts].filter(Boolean).join(' '), last = signInSteps.at(-1);
    if (last && last.source === r.source && last.text === text) { last.times++; return; }
    signInSteps.push({source: r.source, at: r.at ?? Date.now(), text, times: 1});
    if (signInSteps.length > SIGN_IN_STEPS) signInSteps.shift();
}
/** Takes the source's steps noted since the last call, oldest first, as `<UTC time> <step> <facts>`. */
export function takeSignInSteps(source: string): string[] {
    const taken = signInSteps.filter(step => step.source === source);
    signInSteps.splice(0, signInSteps.length, ...signInSteps.filter(step => step.source !== source));
    return taken.map(({at, text, times}) => `${new Date(at).toISOString().slice(11)} ${text}${times > 1 ? ` (${times} times)` : ''}`);
}

/* Record budget for routine reads.
 *
 * Live Delta polls write about 170 records each, mostly routine page reads, and reached the
 * per-call cap in under half a minute, losing the outcome after it. Only the read-stage steps
 * named here are budgeted: after `BUDGET_CALLS` of one step (per source, in this process) its
 * completed records are counted instead of written. Its failures are always written. One
 * `trace.budget-start` point marks where counting began, so suppression is never mistaken for
 * silence, and one `trace.budget-summary` point per budgeted step gives its calls, duration and
 * outcomes when the process exits (or `traceBudgetSummary()` is called). Admission, sign-in,
 * credential, act, recovery, cleanup and result records are never budgeted. The last
 * `RESERVED_RECORDS` under the cap of the call's file, counted across all its writers, are kept from
 * routine reads, for summaries and everything else. */
export const BUDGET_CALLS = 50, RESERVED_RECORDS = 200;
const BUDGET_PRIMITIVES = new Set(['prim.tab.state', 'prim.document.bind', 'prim.network.read']);
const BUDGET_DOM = /^[a-z][a-z0-9-]*\.dom\.(?:read|batch|scan)$/;
/** A routine read-only step: the only steps whose completed records may be counted instead of written. */
export const budgetedStep = (stage: unknown, step: unknown): boolean =>
    stage === 'read' && typeof step === 'string' && (BUDGET_PRIMITIVES.has(step) || BUDGET_DOM.test(step));

// Per source and step: starts written, written and counted starts still open, single records written,
// and the counted totals.
type Budget = {source: string; operation: string; step: string; starts: number; open: number; skipped: number; points: number;
    counting: boolean; calls: number; dur: number; suppressed: number; outcomes: Record<string, number>};
const budgets = new Map<string, Budget>();
let summaryHook = false;

/** Whether this record is counted instead of written; writes the budget-start point when counting begins. */
function budgeted(r: TraceRecord): boolean {
    if (!plain(r) || !budgetedStep(r.stage, r.step) || !slug(r.source) || !slug(r.operation)) return false;
    const key = `${r.source} ${r.step}`;
    let b = budgets.get(key);
    if (!b) budgets.set(key, b = {source: r.source, operation: r.operation, step: r.step, starts: 0, open: 0, skipped: 0, points: 0,
        counting: false, calls: 0, dur: 0, suppressed: 0, outcomes: {}});
    if (r.phase !== 'start') {
        b.calls++;
        if (count(r.dur)) b.dur += r.dur;
        const outcome = typeof r.outcome === 'string' && OUTCOMES.has(r.outcome) ? r.outcome : 'none';
        b.outcomes[outcome] = (b.outcomes[outcome] ?? 0) + 1;
    }
    // A failure is always written; an end whose start was written is written, so no span is left open.
    const failure = r.outcome !== undefined && r.outcome !== 'completed';
    if (r.phase === 'end' && b.open > 0) { b.open--; return false; }
    // The end of a start that was counted is counted too, unless it failed.
    if (r.phase === 'end' && b.skipped > 0) { b.skipped--; if (failure) return false; b.suppressed++; return true; }
    if (failure) return false;
    // Otherwise a start, or a single record (a point, or an end-only call with its duration).
    const within = r.phase === 'start' ? b.starts < BUDGET_CALLS : b.points < BUDGET_CALLS;
    const room = within && fileRecords() < CALL_RECORDS - RESERVED_RECORDS;
    if (room) {
        if (r.phase === 'start') { b.starts++; b.open++; } else b.points++;
        return false;
    }
    if (!b.counting) {
        b.counting = true;
        append({source: b.source, operation: b.operation, stage: 'read', step: 'trace.budget-start', phase: 'point', cause: b.step,
            counts: {calls: b.starts + b.points, ...within ? {reserve: 1} : {}}});
        if (!summaryHook) { summaryHook = true; process.once('exit', traceBudgetSummary); }
    }
    b.suppressed++;
    if (r.phase === 'start') b.skipped++;
    return true;
}

// The reserve is shared: every writer of a call (the harness, the credential worker) appends to one file,
// so the routine-read allowance is measured on that file, not on this process's own records. The file only
// grows, so each check reads just the bytes appended since the last one. No lock, no waiting on a writer.
let fileLines = 0, fileBytes = 0;
function fileRecords(): number {
    let descriptor: number | undefined;
    try {
        descriptor = fs.openSync(path.join(traceDirectory(), callId() + '.jsonl'), 'r');
        const size = fs.fstatSync(descriptor).size;
        if (size > fileBytes) {
            const added = Buffer.alloc(size - fileBytes);
            fs.readSync(descriptor, added, 0, added.length, fileBytes);
            for (let index = added.indexOf(10); index !== -1; index = added.indexOf(10, index + 1)) fileLines++;
            fileBytes = size;
        }
    } catch { /* No file yet: nothing written. */ }
    finally { if (descriptor !== undefined) try { fs.closeSync(descriptor); } catch { /* reading only */ } }
    return Math.max(fileLines, written);
}

/** Writes one summary point per budgeted step that began counting, then starts new totals. */
export function traceBudgetSummary(): void {
    try {
        for (const b of budgets.values()) {
            if (!b.counting || truncated) continue;
            append({source: b.source, operation: b.operation, stage: 'read', step: 'trace.budget-summary', phase: 'point', cause: b.step,
                dur: b.dur, counts: {calls: b.calls, suppressed: b.suppressed, ...b.outcomes}});
            Object.assign(b, {counting: false, calls: 0, dur: 0, suppressed: 0, outcomes: {}});
        }
    } catch { /* Tracing never alters execution. */ }
}

/* Admission grants and waits, for UX-3: after admission every source proceeds on its own.
 *
 * A grant is a span on one lane. `admission/grant` starts when the lane is granted and ends when it
 * is released, and its `cause` always says `uncontended` or `after-wait`. A wait is an
 * `admission/wait` span on the lane that names its blocker's source, lane and kind. The reader's
 * `--cross-source-waits` mode derives each call's admitted interval, the interval all calls share,
 * and every wait on another source. */
type Lane = {source: string; operation: string; lane: string; tier?: TraceTier; at?: number};
const laneNames = (r: Lane): Pick<TraceRecord, 'source'|'operation'|'lane'|'tier'|'at'> =>
    ({source: r.source, operation: r.operation, lane: r.lane, ...r.tier ? {tier: r.tier} : {}, ...r.at !== undefined ? {at: r.at} : {}});

/** The lane was granted: at once (`uncontended`) or after a recorded wait (`after-wait`). */
export function traceGrant(r: Lane & {contention: 'uncontended'|'after-wait'}): void {
    trace({...laneNames(r), stage: 'admission', step: 'grant', phase: 'start', cause: r.contention});
}
/** The granted lane was released (completed), or lost with the call (any other outcome). */
export function traceRelease(r: Lane & {outcome?: TraceOutcome}): void {
    trace({...laneNames(r), stage: 'admission', step: 'grant', phase: 'end', outcome: r.outcome ?? 'completed'});
}
/** A wait for the lane began, or ended (completed when it gave way to a grant). */
export function traceWait(r: Lane & {phase: 'start'|'end'; blocker: TraceBlocker; outcome?: TraceOutcome}): void {
    trace({...laneNames(r), stage: 'admission', step: 'wait', phase: r.phase, blocker: r.blocker,
        ...r.phase === 'end' ? {outcome: r.outcome ?? 'completed'} : {}});
}

/** An admission event the extension reports for its own lanes; the harness relays it with `traceRelayed`.
 * `at` is the extension's clock at the event, the same system clock as the harness's. */
export type ExtensionAdmissionEvent =
    | {type: 'grant'; lane: string; contention: 'uncontended'|'after-wait'; at: number}
    | {type: 'release'; lane: string; outcome?: TraceOutcome; at: number}
    | {type: 'wait-start'|'wait-end'; lane: string; blocker: TraceBlocker; outcome?: TraceOutcome; at: number}
    /** Where the extension placed a primitive tab, sent after Chrome returned it (W1). */
    | ({type: 'placement'; lane: string; at: number} & TabPlacement);
/** An inactive tab always goes into an existing user window; an own-window tab into the lane's
 * own window, reused or created. */
export type TabPlacement = {placement: 'inactive-tab'; window: 'existing'} | {placement: 'own-window'; window: 'reused'|'created'};

/** The closed `cause` set of a relayed placement: `<placement>.<window>`. */
export const placementCauses: readonly string[] = ['inactive-tab.existing', 'own-window.reused', 'own-window.created'];

/** Records one admission event the extension reported for this call, as the extension tier at the
 * extension's own time. Source and operation are the harness's call, not the event's. An event
 * outside the contract becomes the usual `invalid-record` point. A placement is an
 * `admission/tab-placement` point whose cause is derived from its validated placement and window. */
export function traceRelayed(call: {source: string; operation: string}, event: unknown): void {
    const e: Record<string, unknown> = plain(event) ? event : {};
    const lane = {source: call.source, operation: call.operation, lane: e.lane as string, tier: 'extension' as const, at: e.at as number};
    const outcome = e.outcome !== undefined ? {outcome: e.outcome as TraceOutcome} : {};
    if (e.type === 'grant') traceGrant({...lane, contention: e.contention as 'uncontended'});
    else if (e.type === 'release') traceRelease({...lane, ...outcome});
    else if (e.type === 'wait-start' || e.type === 'wait-end')
        traceWait({...lane, phase: e.type === 'wait-start' ? 'start' : 'end', blocker: e.blocker as TraceBlocker, ...outcome});
    else if (e.type === 'placement' && placementCauses.includes(`${String(e.placement)}.${String(e.window)}`))
        trace({...laneNames(lane), stage: 'admission', step: 'tab-placement', phase: 'point', cause: `${e.placement as string}.${e.window as string}`});
    else trace({source: call.source, operation: call.operation, stage: 'admission', step: 'invalid-record', phase: 'point', tier: 'extension'});
}

/* Child-tab ancestry (G0 v1.4), the one record shape for every tool that receives grant events:
 * an `admission/child-tab` point of the extension tier with the event's lane, its random per-run
 * `child` token and its kind as `cause`. Its time is the record's own `t` (when the harness
 * received the event). The reader (request_trace.py `child_tabs`) matches, per source, every
 * `child-created` with a `child-removed` or an `open-at-grant-end.handoff` of the same token. */
/** The closed `cause` set of a child-tab point: the event kind, and `open-at-grant-end.handoff`
 * for a child still open at the grant's end whose opener was presented to the user. */
export const childTabCauses: readonly string[] = ['child-created', 'child-removed', 'open-at-grant-end', 'open-at-grant-end.handoff'];
const childKinds: readonly string[] = ['child-created', 'child-removed', 'open-at-grant-end'];

/** Records one grant event for this call when it is a child-tab event; any other grant event
 * (`tab.updated` and the like) is not recorded. A child-tab event outside the contract becomes the
 * usual `invalid-record` point. */
export function traceChildTab(call: {source: string; operation: string}, event: unknown): void {
    const e: Record<string, unknown> = plain(event) ? event : {};
    if (typeof e.kind !== 'string' || !childKinds.includes(e.kind)) return;
    const cause = e.kind === 'open-at-grant-end' && e.handoff === true ? 'open-at-grant-end.handoff' : e.kind;
    trace({source: call.source, operation: call.operation, stage: 'admission', step: 'child-tab', phase: 'point', cause,
        tier: 'extension', lane: e.lane as string, child: e.child as string});
}
