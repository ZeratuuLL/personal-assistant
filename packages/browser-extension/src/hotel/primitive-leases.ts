import type {LeaseStore} from '../primitives/executor.js';
import * as s from './connector/schema.js';
import {randomHex} from './connector/transport/wire.js';

/** The browser-primitives build's lease transfer (R8), injected into G0's executor as its
 * `LeaseStore`. One lease per source lane: `retain` binds the retained tab to the installation,
 * the saved profile, the purpose and the retaining grant; `adopt` hands it to exactly one later
 * grant of the same source and profile (single owner). Fencing: a lease another live grant has
 * adopted is never adopted or replaced until that grant settles it (its tab is closed, or it
 * retains again); an unadopted retained lease is replaced by the next retain. A changed document
 * is reported by the executor (`sameDocument: false`), and the harness then needs a fresh binding
 * and a fresh session proof; nothing here infers continuity. Each lane has its own storage key and
 * queue, so a stalled retain or adopt never blocks another source. */
export const primitiveLeaseKey = (lane: string) => `hotelsPrimitiveLeaseV1.${lane}`;
const leaseSchema = s.object({
    lane: s.cleanText(32, 1), purpose: s.cleanText(64, 1), profile: s.cleanText(128, 1), installation: s.cleanText(128, 1), resource: s.id,
    chromeTabId: s.integer(0, 2147483647), windowId: s.optional(s.integer(0, 2147483647)), documentId: s.cleanText(128, 1), origin: s.cleanText(256, 1),
    state: s.enumeration(['retained', 'adopted']), grant: s.cleanText(128, 1),
});
type PrimitiveLease = s.Infer<typeof leaseSchema>;
type RetainRequest = Parameters<LeaseStore['retain']>[0];
type AdoptRequest = Parameters<LeaseStore['adopt']>[0];
interface LeaseStorage {get(key: string): Promise<Record<string, unknown>>; set(value: Record<string, unknown>): Promise<void>}
type TabEvent<A extends unknown[]> = {addListener(listener: (...args: A) => void): void};
export type LeaseTransfer = LeaseStore;

export class PrimitiveLeases implements LeaseStore {
    private readonly queues = new Map<string, Promise<unknown>>();
    /** Lanes whose stored lease names a Chrome tab, so tab events touch only those keys. */
    private readonly known = new Map<string, number>();
    constructor(private readonly storage: LeaseStorage, tabs?: {onRemoved?: TabEvent<[number, unknown]>; onReplaced?: TabEvent<[number, number]>}) {
        tabs?.onRemoved?.addListener(id => { for (const [lane, tab] of this.known) if (tab === id) void this.queued(lane, async () => { const lease = await this.read(lane); if (lease?.chromeTabId === id) await this.write(lane, null); }).catch(() => undefined); });
        tabs?.onReplaced?.addListener((added, removed) => { for (const [lane, tab] of this.known) if (tab === removed) void this.queued(lane, async () => { const lease = await this.read(lane); if (lease?.chromeTabId === removed) await this.write(lane, {...lease, chromeTabId: added}); }).catch(() => undefined); });
    }
    private queued<T>(lane: string, work: () => Promise<T>): Promise<T> {
        const run = (this.queues.get(lane) ?? Promise.resolve()).catch(() => undefined).then(work);
        this.queues.set(lane, run);
        return run;
    }
    private async read(lane: string): Promise<PrimitiveLease | null> {
        const value = (await this.storage.get(primitiveLeaseKey(lane)))[primitiveLeaseKey(lane)];
        const lease = leaseSchema.check(value) && value.lane === lane ? value : null;
        if (lease) this.known.set(lane, lease.chromeTabId); else this.known.delete(lane);
        return lease;
    }
    private async write(lane: string, lease: PrimitiveLease | null): Promise<void> {
        if (lease) { await this.storage.set({[primitiveLeaseKey(lane)]: lease}); this.known.set(lane, lease.chromeTabId); }
        else { await this.storage.set({[primitiveLeaseKey(lane)]: null}); this.known.delete(lane); }
    }
    retain(request: RetainRequest): Promise<{resource: string} | {refused: string}> {
        return this.queued(request.lane, async () => {
            const held = await this.read(request.lane);
            if (held?.state === 'adopted' && held.grant !== request.grant) return {refused: 'lease-held'};
            const lease: PrimitiveLease = {lane: request.lane, purpose: request.purpose, profile: request.profile, installation: request.installation, resource: randomHex(),
                chromeTabId: request.chromeTabId, ...request.windowId !== undefined ? {windowId: request.windowId} : {}, documentId: request.documentId, origin: request.origin,
                state: 'retained', grant: request.grant};
            if (!leaseSchema.check(lease)) return {refused: 'invalid-input'};
            await this.write(request.lane, lease);
            return {resource: lease.resource};
        });
    }
    adopt(request: AdoptRequest): Promise<{chromeTabId: number; windowId?: number; documentId: string; origin: string} | {refused: string}> {
        return this.queued(request.lane, async () => {
            const lease = await this.read(request.lane);
            if (!lease || lease.resource !== request.resource || lease.purpose !== request.purpose || lease.profile !== request.profile || lease.installation !== request.installation) return {refused: 'lease-unknown'};
            if (lease.state === 'adopted' || lease.grant === request.grant) return {refused: 'lease-held'};
            await this.write(request.lane, {...lease, state: 'adopted', grant: request.grant});
            return {chromeTabId: lease.chromeTabId, ...lease.windowId !== undefined ? {windowId: lease.windowId} : {}, documentId: lease.documentId, origin: lease.origin};
        });
    }
}
