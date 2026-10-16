/** B2-P: worker-local, value-free refusal recorder (batch2/discovery.md, "Closed branch
 * labels and minimal observer"). Diagnostics only: no wire or CLI field, no durable
 * storage, no Chrome call. One finite record per tagged refusal, at most `perOperation`
 * records per operation, written to the local service-worker console (`refusalSink`).
 *
 * A record holds only registered provider/method/source IDs, closed branch, error,
 * reply and URL-refusal enums, booleans and bounded counts. It never holds a URL, key,
 * value, endpoint string, DOM, raw response, identity, handle, selection, token or
 * exception text: every field is re-validated against its closed set here, whatever a
 * caller passes. `visiblePending: false` records only that Chrome showed no pendingUrl,
 * not that no navigation was pending. Recorder failure never changes execution. */
import {errorCodes, methods, type ErrorCode, type RefusalDiagnostic} from '../contract.js';
import {providers} from '../policy-schema.js';
import {endpoints, sdkOperations} from '../security-registry.js';
import {urlRefusalClasses} from '../url-policy.js';
import {PrimitiveError} from './common.js';

export const refusalBranches = ['contract', 'public-root', 'authority', 'refresh-no-url', 'refresh-pending', 'rebase-inequivalent', 'private-input', 'scope-alternates',
    'slot-pending', 'slot-scope', 'slot-expired', 'slot-uses', 'slot-document-probe', 'slot-route',
    'selection-missing', 'selection-malformed', 'selection-changed', 'selection-expired', 'capture-reply', 'capture-rebase'] as const;
export type RefusalBranch = typeof refusalBranches[number];
export const slotAgeBuckets = ['<1s', '<10s', '<60s', '<240s', '>=240s'] as const;
const flags = ['selectionPresent', 'hrefChangedSinceSlot', 'sameDocumentProbe', 'routeEquivalent', 'tabUrlRebased', 'visiblePending', 'handleReadyInteractive'] as const;
const counts = ['slotUses', 'captureIndex'] as const;
const maxCount = 999;

/** Detail attached at a refusal site; every field is optional and re-validated. */
export interface RefusalDetail {branch: RefusalBranch; reply?: string; refusalClass?: string; selectionPresent?: boolean; hrefChangedSinceSlot?: boolean; sameDocumentProbe?: boolean; routeEquivalent?: boolean; slotUses?: number; slotAgeMs?: number}
/** Per-command facts the executor already holds. `document` is used only to look up
 * `handleReadyInteractive` and never leaves the recorder. */
export interface RefusalFrame {provider?: string; method?: string; source?: string; document?: string; tabUrlRebased?: boolean; visiblePending?: boolean; captureIndex?: number}
export type RefusalRecord = Record<string, string | number | boolean>;

/** The local output. Tests replace it; null switches recording off. */
export let refusalSink: ((record: RefusalRecord) => void) | null = record => console.info('hotel-connector-refusal ' + JSON.stringify(record));
export function setRefusalSink(sink: typeof refusalSink): void { refusalSink = sink; }

const details = new WeakMap<object, RefusalDetail>();
/** A PrimitiveError carrying its refusal branch for the recorder. `exported` (2.7.1) is the
 * separate closed diagnostic that crosses the wire; only executor.ts `rebase()` supplies it,
 * at its failed equivalence check. The recorder never reads it. */
export function refuse(code: ErrorCode, detail: RefusalDetail, exported?: RefusalDiagnostic): PrimitiveError {
    const error = new PrimitiveError(code, exported); details.set(error, detail); return error;
}
/** Tag an already-thrown error (a page or Chrome refusal) with its branch, once. */
export function tagged(error: unknown, detail: RefusalDetail): unknown {
    if (error && typeof error === 'object' && !details.has(error)) details.set(error, detail);
    return error;
}

const member = (set: readonly string[], value: unknown): string | undefined => typeof value === 'string' && set.includes(value) ? value : undefined;
const sources = [...Object.keys(endpoints), ...Object.keys(sdkOperations)];
const bucket = (ms: unknown): string | undefined => typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0 ? undefined
    : slotAgeBuckets[ms < 1000 ? 0 : ms < 10000 ? 1 : ms < 60000 ? 2 : ms < 240000 ? 3 : 4];

export class RefusalRecorder {
    static readonly perOperation = 16;
    static readonly operations = 128;
    static readonly documents = 256;
    private readonly written = new Map<string, number>();
    private readonly ready = new Map<string, boolean>();
    /** C/runtime/executor.ts attach: whether this document handle was first handed out
     * while its own readyState was `interactive` (the tab still loading). */
    documentReady(document: string, interactive: boolean): void {
        try {
            if (typeof document !== 'string' || this.ready.has(document)) return;
            if (this.ready.size >= RefusalRecorder.documents) this.ready.delete(this.ready.keys().next().value!);
            this.ready.set(document, interactive === true);
        } catch { /* diagnostics never affect execution */ }
    }
    /** One record for a tagged refusal; untagged errors are not recorded. */
    record(owner: string, frame: RefusalFrame, error: unknown, code: string): void {
        try {
            const sink = refusalSink;
            if (!sink || !error || typeof error !== 'object') return;
            const detail = details.get(error);
            const branch = member(refusalBranches, detail?.branch);
            if (!detail || !branch) return;
            const n = this.written.get(owner) ?? 0;
            if (n >= RefusalRecorder.perOperation || (!this.written.has(owner) && this.written.size >= RefusalRecorder.operations)) return;
            this.written.set(owner, n + 1);
            const record: RefusalRecord = {provider: member(providers, frame.provider) ?? 'none', method: member(Object.keys(methods), frame.method) ?? 'none',
                source: member(sources, frame.source) ?? 'none', branch, code: member(errorCodes, code) ?? 'internal-error',
                reply: member(['ok', 'absent', ...errorCodes], detail.reply) ?? 'absent', refusalClass: member(urlRefusalClasses, detail.refusalClass) ?? 'none', sequence: n};
            const facts: Record<string, unknown> = {...detail, tabUrlRebased: frame.tabUrlRebased, visiblePending: frame.visiblePending, captureIndex: frame.captureIndex,
                handleReadyInteractive: typeof frame.document === 'string' ? this.ready.get(frame.document) : undefined};
            for (const flag of flags) if (typeof facts[flag] === 'boolean') record[flag] = facts[flag] as boolean;
            for (const count of counts) { const v = facts[count]; if (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0) record[count] = Math.min(v, maxCount); }
            const age = bucket(detail.slotAgeMs); if (age) record.slotAge = age;
            sink(record);
        } catch { /* diagnostics never affect execution */ }
    }
    /** The operation ended: forget its record count. */
    release(owner: string): void { this.written.delete(owner); }
}
