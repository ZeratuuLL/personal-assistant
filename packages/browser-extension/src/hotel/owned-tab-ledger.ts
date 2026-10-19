import type { HotelBrowserApi } from './runtime.js';
import { bounds, ownerSchema, type OperationOwner, type RetainedResourceBinding, type TabCreationIntent } from './connector/contract.js';
import * as s from './connector/schema.js';
import { providerSchema } from './connector/policy-schema.js';
import { routeClasses } from './connector/security-registry.js';
import { LifecycleDeadline, TabLifecycleError, lifecycleId } from './tab-lifecycle-deadline.js';

// Separate from the 0.3 ledger/anchor formats. Legacy records are never adopted.
export const ownedTabLedgerKey = 'hotelsConnectorTabLedgerV1';
export const ownedTabSessionKey = 'hotelsConnectorTabSessionV1';
export interface DurableTabIntent extends TabCreationIntent {
    tabId: number | null;
    stagingToken: string;
    quarantined: boolean;
    closed: boolean;
    closing: boolean;
    humanUntil: number | null;
    openerIntentId: string | null;
    /** `false` only on an intent created by tabs.create, until the durable checkpoint before
     * its first provider navigation sets `true`. Absent (any other or older record) means
     * "has navigated": only `false` grants the hidden-staging exception (N9b-fix review). */
    providerNavigation?: boolean;
}
export interface TabOperation {
    owner: OperationOwner;
    provider: 'hilton' | 'ihg' | 'marriott';
    stopped: boolean;
    ended: boolean;
    intents: DurableTabIntent[];
}
/** Extension-private provenance (never on the wire). `documentId` is the top-level Chrome
 * document the owned anchor tab showed at retention, captured by a value-free probe.
 * `recoverable` is set only by an epoch invalidation that found a cleanly retained anchor
 * (see `recoveryEligible`); records without these fields are never recovered, only abandoned. */
export interface AnchorRecord extends RetainedResourceBinding { owner: OperationOwner; intentId: string; documentId?: string; recoverable?: boolean }
export interface TabLedgerState {
    version: 1;
    installationId: string;
    epoch: string;
    operations: TabOperation[];
    anchor: AnchorRecord | null;
}
const tabHandle = s.object({kind: s.literal('tab'), id: s.id});
const intentSchema = s.object({
    intentId: s.id, owner: ownerSchema, provider: providerSchema,
    // Null: an intent opened on an unregistered https path of the provider origin.
    route: s.nullable(s.enumeration(Object.keys(routeClasses) as (keyof typeof routeClasses)[])),
    stage: s.enumeration(['intent-recorded', 'staging-created', 'ledger-recorded', 'navigated']),
    tab: s.nullable(tabHandle), tabId: s.nullable(s.integer(0, 2147483647)), stagingToken: s.id,
    quarantined: s.boolean, closed: s.boolean, closing: s.boolean, humanUntil: s.nullable(s.timestamp),
    openerIntentId: s.nullable(s.id),
    providerNavigation: s.optional(s.boolean),
});
const anchorSchema = s.object({
    resource: s.object({kind: s.literal('retained-resource'), id: s.id}), installationId: s.installationId,
    epoch: s.id, provider: s.literal('ihg'), purpose: s.literal('ihg-anchor'),
    state: s.enumeration(['retained', 'claimed', 'quarantined', 'close-unconfirmed']),
    continuityProven: s.boolean, previousLeaseEnded: s.boolean, owner: ownerSchema, intentId: s.id,
    documentId: s.optional(s.cleanText(128, 1)), recoverable: s.optional(s.boolean),
});
const stateSchema = s.bounded(s.object({
    version: s.literal(1), installationId: s.installationId, epoch: s.id,
    operations: s.array(s.object({owner: ownerSchema, provider: providerSchema, stopped: s.boolean, ended: s.boolean, intents: s.array(intentSchema, bounds.handlesPerOperation)}), 256),
    anchor: s.nullable(anchorSchema),
}), 2 * 1024 * 1024);
/** A retained anchor that a later epoch may recover by document provenance: retained under
 * proven continuity, its lease ended, its operation ended and not stopped, its root open and
 * settled, and every other intent of that operation closed. Evaluated BEFORE an epoch
 * invalidation overwrites the stop/quarantine flags. */
function recoveryEligible(state: TabLedgerState): boolean {
    const a = state.anchor;
    if (!a || a.state !== 'retained' || !a.continuityProven || !a.previousLeaseEnded) return false;
    const op = state.operations.find(o => sameTabOwner(o.owner, a.owner)), root = op?.intents.find(i => i.intentId === a.intentId);
    return !!op && !!root && op.ended && !op.stopped && !root.closed && !root.closing && !root.quarantined && op.intents.every(i => i === root || i.closed);
}
export const sameTabOwner = (a: OperationOwner, b: OperationOwner): boolean => a.clientId === b.clientId && a.operationId === b.operationId && a.epoch === b.epoch;
function validState(value: unknown): value is TabLedgerState {
    if (!stateSchema.check(value)) return false;
    const owners = new Set<string>(), handles = new Set<string>(), tokens = new Set<string>(), ids = new Set<number>();
    for (const op of value.operations) {
        const key = JSON.stringify(op.owner);
        if (owners.has(key)) return false;
        owners.add(key);
        const intents = new Set<string>();
        for (const item of op.intents) {
            if (!sameTabOwner(item.owner, op.owner) || item.provider !== op.provider || item.route !== null && routeClasses[item.route].provider !== op.provider || intents.has(item.intentId) || tokens.has(item.stagingToken)) return false;
            intents.add(item.intentId); tokens.add(item.stagingToken);
            if ((item.tab === null) !== (item.tabId === null) || item.stage !== 'intent-recorded' && item.tab === null) return false;
            if (item.tab) {
                if (handles.has(item.tab.id)) return false;
                handles.add(item.tab.id);
            }
            if (!item.closed && !item.quarantined && item.owner.epoch === value.epoch && item.tabId !== null) {
                if (ids.has(item.tabId)) return false;
                ids.add(item.tabId);
            }
        }
    }
    if (value.anchor) {
        const a = value.anchor, op = value.operations.find(o => sameTabOwner(o.owner, a.owner));
        if (a.installationId !== value.installationId || a.epoch !== a.owner.epoch || op?.provider !== 'ihg' || !op.intents.some(i => i.intentId === a.intentId)) return false;
    }
    return true;
}

/** One instance per worker, constructed at top level. Only storage.session proves
 * continuity across a worker wake. onInstalled and event timing prove NOTHING.
 * Missing/mismatched session evidence quarantines all previous records. A cleanly
 * retained IHG anchor is marked `recoverable`; the lifecycle may later recover it only by
 * exact-document provenance (tab.adopt), and otherwise retires expired IHG metadata at the
 * next IHG tab.create without touching the tab. Other providers' records stay quarantined.
 * Ruling 6: persisted ledger/anchor state that is malformed (including a 32-hex
 * installationId) or bound to another installation value is `epoch-unknown`; a
 * missing/malformed/mismatched session marker only advances the epoch and
 * quarantines. Neither path changes the installation value or adopts records.
 * The transport owns admission/leases; socket loss is not an orphan declaration. */
export class HotelTabLedger {
    readonly ready: Promise<void>;
    private queue: Promise<unknown> = Promise.resolve();
    private state: TabLedgerState | undefined;
    private faulted = false;
    private revision = 0;
    private epochValue: string | undefined;
    constructor(readonly api: HotelBrowserApi, readonly installationId: string) {
        // Ruling 6: the exact stored 64-hex hotelInstallationIdV1, supplied by composition.
        if (!s.installationId.check(installationId)) throw new TabLifecycleError('invalid-input');
        const deadline = new LifecycleDeadline(Date.now() + bounds.cleanupDefaultMs);
        this.ready = this.enqueue(deadline, () => this.initialize(false, deadline));
        // Worker startup failure is exposed by every operation, never an unhandled rejection.
        void this.ready.catch(() => {});
    }
    get epoch(): string | undefined { return this.faulted ? undefined : this.epochValue; }
    installed(_reason?: string): void { /* Absence of onStartup never proves continuity. */ }
    startup(): Promise<void> {
        // Invalidate BEFORE the first await, including a late event after onInstalled.
        this.epochValue = undefined;
        this.revision++;
        const deadline = new LifecycleDeadline(Date.now() + bounds.cleanupDefaultMs);
        return this.enqueue(deadline, () => this.initialize(true, deadline));
    }
    private enqueue<T>(deadline: LifecycleDeadline, run: () => Promise<T>): Promise<T> {
        const task = this.queue.then(() => { deadline.check(); return run(); });
        this.queue = task.catch(() => {});
        return deadline.call(() => task);
    }
    private async initialize(forceNew: boolean, deadline: LifecycleDeadline): Promise<void> {
        const revision = this.revision;
        try {
            if (this.faulted || !this.api.storage) throw new TabLifecycleError('epoch-unknown');
            const storage = this.api.storage;
            const saved = (await deadline.call(() => storage.local.get(ownedTabLedgerKey)))[ownedTabLedgerKey];
            const marker = (await deadline.call(() => storage.session.get(ownedTabSessionKey)))[ownedTabSessionKey];
            if (saved !== undefined && (!validState(saved) || saved.installationId !== this.installationId)) throw new TabLifecycleError('epoch-unknown');
            const old = saved as TabLedgerState | undefined;
            const continuous = !forceNew && old && s.object({installationId: s.installationId, epoch: s.id}).check(marker) && marker.installationId === this.installationId && marker.epoch === old.epoch;
            const next: TabLedgerState = old ? structuredClone(old) : {version: 1, installationId: this.installationId, epoch: lifecycleId(), operations: [], anchor: null};
            if (!continuous) {
                // An unresolved candidate from an earlier invalidation stays one; nothing else
                // becomes one merely because this initializer sets every stop flag below.
                const recoverable = next.anchor && (next.anchor.recoverable === true && next.anchor.state === 'quarantined' || recoveryEligible(next));
                next.epoch = lifecycleId();
                for (const op of next.operations) {
                    op.stopped = true;
                    for (const item of op.intents) if (!item.closed) item.quarantined = true;
                }
                if (next.anchor) Object.assign(next.anchor, {state: 'quarantined', continuityProven: false, recoverable: !!recoverable});
                await deadline.call(() => storage.local.set({[ownedTabLedgerKey]: next}));
                await deadline.call(() => storage.session.set({[ownedTabSessionKey]: {installationId: this.installationId, epoch: next.epoch}}));
            }
            else if (next.operations.some(op => !op.ended)) {
                // A worker can die before an admitted close reaches its first write.
                // Recover ownership for reads/cleanup, but never assume that unfinished
                // operations still have permission to create. N1 must end their lease.
                for (const op of next.operations) if (!op.ended) op.stopped = true;
                await deadline.call(() => storage.local.set({[ownedTabLedgerKey]: next}));
            }
            this.state = next;
            if (revision === this.revision) this.epochValue = next.epoch;
        } catch {
            this.faulted = true;
            throw new TabLifecycleError('epoch-unknown');
        }
    }
    /** Event-time ownership capture; never discover ownership from provider URLs. */
    parent(tabId: number): {owner: OperationOwner; intent: DurableTabIntent} | undefined {
        if (!this.epoch || !this.state) return;
        for (const op of this.state.operations) for (const intent of op.intents) {
            if (op.owner.epoch === this.epoch && intent.tabId === tabId && !intent.closed && !intent.quarantined) return structuredClone({owner: op.owner, intent});
        }
    }
    /** The transaction includes its browser effects. Each checkpoint is durable
     * before the next effect. A failed/late write disables this worker's lifecycle;
     * it cannot race a newer write or authorize more tabs. */
    transact<T>(deadline: LifecycleDeadline, run: (draft: TabLedgerState, save: () => Promise<void>, check: () => void) => Promise<T>): Promise<T> {
        const revision = this.revision;
        return this.enqueue(deadline, async () => {
            const check = () => {
                deadline.check();
                if (this.faulted || !this.state || !this.epoch || revision !== this.revision) throw new TabLifecycleError('epoch-unknown');
            };
            check();
            const draft = structuredClone(this.state!);
            const save = async () => {
                check();
                if (!validState(draft)) throw new TabLifecycleError('buffer-exhausted');
                try { await deadline.call(() => this.api.storage!.local.set({[ownedTabLedgerKey]: structuredClone(draft)})); }
                catch { this.faulted = true; throw new TabLifecycleError('cleanup-unconfirmed'); }
                check();
                this.state = structuredClone(draft);
            };
            return run(draft, save, check);
        });
    }
}
