import {bounds, ownerSchema, type OperationOwner, type OperationParams as Params} from '../core-contract.js';
import * as s from '../schema.js';
import {ConnectorError, connectorSites} from './wire.js';
import type {ExtensionAdmissionEvent} from '../../../../../domain_api/request-trace.js';

export type Site = Params<'operation.open'>['provider'];
export type Purpose = Params<'operation.open'>['purpose'];
export const sites: readonly Site[] = connectorSites;
export const leaseJournalSchema = s.object({version: s.literal(1), leases: s.array(s.object({owner: ownerSchema, site: s.enumeration([...sites])}), 3), cooldowns: s.array(s.object({site: s.enumeration([...sites]), until: s.timestamp}), 3)});
export type LeaseJournal = s.Infer<typeof leaseJournalSchema>;
/** A private connector-local store, e.g. chrome.storage.local. No CLI file locks.
 * Persist before dispatch; lost worker state fences each possibly active site.
 * N2 must prove quiescence before clearing a recovered fence. */
export interface LeaseStore {read(): Promise<unknown>; write(journal: LeaseJournal): Promise<void>}
/** T1 admission spans of the extension tier (request-trace.ts). Type only: nothing of
 * request-trace.ts enters the extension bundle. */
export type AdmissionEvent = ExtensionAdmissionEvent;
export type AdmissionObserver = (event: AdmissionEvent) => void;
/** The admission lane of one site: that hotel source's runtime. */
export const siteLane = (site: Site): string => 'hotel-' + site;
type WaitKind = 'site-lease' | 'recovered-fence' | 'cooldown';
interface Ticket {
    owner: OperationOwner; site: Site; purpose: Purpose; deadline: number; signal: AbortSignal;
    resolve(): void; reject(error: ConnectorError): void; abort(): void; timer: ReturnType<typeof setTimeout>;
    observe?: AdmissionObserver; waited?: WaitKind;
}
/** Everything here is per site: admission, the durable write chain, a failed write, the request
 * pacing clock and cooldowns. One site's stalled or failed journal write, held lease or pacing
 * wait never delays another site. The journal stays one storage record: every write carries the
 * whole in-memory journal as it stands when the write is issued (never an older snapshot), so a
 * write issued later, by any site, never regresses an earlier one. */
export class ConnectorScheduler {
    private readonly queue: Ticket[] = [];
    private readonly active = new Map<Site, OperationOwner>();
    private readonly observers = new Map<Site, AdmissionObserver>();
    private readonly releasing = new Set<Site>();
    private readonly recovered = new Map<Site, OperationOwner>();
    private readonly cooldown = new Map<Site, number>();
    private readonly writes = new Map<Site, Promise<void>>();
    private readonly failed = new Set<Site>();
    private stopped = false;
    private cooldownTimer?: ReturnType<typeof setTimeout>;
    private readonly nextRequestAt = new Map<Site, number>();
    private constructor(private readonly store: LeaseStore, private readonly requestIntervalMs: number) {}
    static async create(store: LeaseStore, requestIntervalMs = 100): Promise<ConnectorScheduler> {
        if (!Number.isSafeInteger(requestIntervalMs) || requestIntervalMs < 0 || requestIntervalMs > 60000) throw new ConnectorError('invalid-input');
        const scheduler = new ConnectorScheduler(store, requestIntervalMs), journal = await store.read();
        if (journal !== undefined) {
            if (!leaseJournalSchema.check(journal) || new Set(journal.leases.map(l => l.site)).size !== journal.leases.length || new Set(journal.cooldowns.map(l => l.site)).size !== journal.cooldowns.length) throw new ConnectorError('epoch-unknown');
            for (const lease of journal.leases) scheduler.recovered.set(lease.site, lease.owner);
            for (const cooldown of journal.cooldowns) scheduler.cooldown.set(cooldown.site, cooldown.until);
        }
        return scheduler;
    }
    private journal(): LeaseJournal {
        const leases = [...this.recovered, ...this.active].filter(([site]) => !this.releasing.has(site)).map(([site, owner]) => ({site, owner}));
        const cooldowns = [...this.cooldown].filter(([, until]) => until > Date.now()).map(([site, until]) => ({site, until}));
        return {version: 1, leases, cooldowns};
    }
    /** Durably records `site`'s change, after that site's own earlier writes only. */
    private persist(site: Site): Promise<void> {
        const write = (this.writes.get(site) ?? Promise.resolve()).then(() => this.store.write(this.journal())).catch(() => { this.failed.add(site); throw new ConnectorError('epoch-unknown'); });
        this.writes.set(site, write.catch(() => {}));
        return write;
    }
    private emit(observe: AdmissionObserver | undefined, event: AdmissionEvent): void {
        try { observe?.(event); } catch { /* evidence only */ }
    }
    /** Trusted lifecycle hook; never exposed as a caller assertion on the wire. */
    async settleRecovered(site: Site, quiesce: (owner: OperationOwner) => Promise<boolean>): Promise<boolean> {
        if (this.stopped) throw new ConnectorError('cancelled');
        const owner = this.recovered.get(site);
        if (!owner) return true;
        if (!await quiesce({...owner})) return false;
        this.recovered.delete(site);
        try { await this.persist(site); } catch { this.recovered.set(site, owner); throw new ConnectorError('epoch-unknown'); }
        this.drain(); return true;
    }
    /** `observe` receives this admission's extension-tier spans: an explicit grant (uncontended, or
     * after a recorded wait on this site), the wait with its blocker and end, and the release. */
    acquire(owner: OperationOwner, site: Site, purpose: Purpose, deadline: number, signal: AbortSignal, observe?: AdmissionObserver): Promise<void> {
        if (this.stopped || signal.aborted) return Promise.reject(new ConnectorError('cancelled'));
        if (this.failed.has(site)) return Promise.reject(new ConnectorError('epoch-unknown'));
        if (this.queue.length >= 128) return Promise.reject(new ConnectorError('buffer-exhausted'));
        if (deadline <= Date.now()) return Promise.reject(new ConnectorError('admission-timeout'));
        return new Promise((resolve, reject) => {
            const remove = (code: 'cancelled' | 'admission-timeout') => {
                const index = this.queue.indexOf(ticket);
                if (index < 0) return;
                this.queue.splice(index, 1); clearTimeout(ticket.timer); signal.removeEventListener('abort', ticket.abort);
                this.waitEnd(ticket, code === 'cancelled' ? 'cancelled' : 'timeout');
                reject(new ConnectorError(code)); this.drain();
            };
            const ticket: Ticket = {owner, site, purpose, deadline, signal, resolve, reject, observe,
                abort: () => remove('cancelled'), timer: setTimeout(() => remove('admission-timeout'), Math.max(1, deadline - Date.now()))};
            this.queue.push(ticket); signal.addEventListener('abort', ticket.abort, {once: true}); this.drain();
            const position = this.queue.indexOf(ticket);
            if (position >= 0) {
                ticket.waited = this.active.has(site) || this.queue.some((t, i) => i < position && t.site === site) ? 'site-lease' : this.recovered.has(site) ? 'recovered-fence' : 'cooldown';
                this.emit(observe, {type: 'wait-start', lane: siteLane(site), blocker: {source: site, lane: siteLane(site), kind: ticket.waited}, at: Date.now()});
            }
        });
    }
    private waitEnd(ticket: Ticket, outcome: 'completed' | 'timeout' | 'cancelled'): void {
        if (!ticket.waited) return;
        this.emit(ticket.observe, {type: 'wait-end', lane: siteLane(ticket.site), blocker: {source: ticket.site, lane: siteLane(ticket.site), kind: ticket.waited}, outcome, at: Date.now()});
    }
    private drain(): void {
        if (this.stopped) return;
        clearTimeout(this.cooldownTimer);
        let next = Infinity;
        // FIFO within a site, independent progress across sites. Authentication
        // never jumps over a queued search and never pre-empts an active lease.
        for (const ticket of [...this.queue]) {
            if (this.failed.has(ticket.site) || this.active.has(ticket.site) || this.recovered.has(ticket.site)) continue;
            const until = this.cooldown.get(ticket.site) ?? 0;
            if (until > Date.now()) { next = Math.min(next, until); continue; }
            this.queue.splice(this.queue.indexOf(ticket), 1);
            clearTimeout(ticket.timer); ticket.signal.removeEventListener('abort', ticket.abort);
            this.active.set(ticket.site, ticket.owner);
            void this.persist(ticket.site).then(async () => {
                if (this.stopped || ticket.signal.aborted || ticket.deadline <= Date.now()) {
                    await this.release(ticket.owner, ticket.site);
                    this.waitEnd(ticket, ticket.signal.aborted || this.stopped ? 'cancelled' : 'timeout');
                    ticket.reject(new ConnectorError(ticket.signal.aborted || this.stopped ? 'cancelled' : 'admission-timeout'));
                } else {
                    this.waitEnd(ticket, 'completed');
                    if (ticket.observe) this.observers.set(ticket.site, ticket.observe);
                    this.emit(ticket.observe, {type: 'grant', lane: siteLane(ticket.site), contention: ticket.waited ? 'after-wait' : 'uncontended', at: Date.now()});
                    ticket.resolve();
                }
            }).catch(() => { this.waitEnd(ticket, 'cancelled'); ticket.reject(new ConnectorError('epoch-unknown')); });
        }
        if (next !== Infinity) this.cooldownTimer = setTimeout(() => this.drain(), Math.max(1, next - Date.now()));
    }
    async release(owner: OperationOwner, site: Site): Promise<void> {
        if (this.stopped) return; // A lost worker cannot erase its durable fence.
        const active = this.active.get(site);
        if (!active || JSON.stringify(active) !== JSON.stringify(owner)) return;
        // Keep the site unavailable until the durable release succeeds.
        this.releasing.add(site);
        try { await this.persist(site); } catch { throw new ConnectorError('epoch-unknown'); }
        finally { this.releasing.delete(site); }
        this.active.delete(site);
        const observe = this.observers.get(site);
        this.observers.delete(site);
        this.emit(observe, {type: 'release', lane: siteLane(site), outcome: 'completed', at: Date.now()});
        this.drain();
    }
    async report429(site: Site, retryAfterMs = 30000): Promise<void> {
        const duration = Number.isFinite(retryAfterMs) ? Math.max(100, Math.min(retryAfterMs, bounds.admissionMaxMs)) : 30000;
        this.cooldown.set(site, Math.max(this.cooldown.get(site) ?? 0, Date.now() + Math.ceil(duration))); await this.persist(site); this.drain();
    }
    async beforeRequest(site: Site, deadline: number, signal: AbortSignal): Promise<void> {
        // Reserve at the actual grant, never at a predicted timer wake. After a
        // suspended event loop, expired reservations must not become a burst.
        await delay(0, signal);
        while (true) {
            if (this.stopped || signal.aborted) throw new ConnectorError('cancelled');
            if (this.failed.has(site)) throw new ConnectorError('epoch-unknown');
            const now = Date.now(), until = this.cooldown.get(site) ?? 0;
            if (until >= deadline) throw new ConnectorError('rate-limited');
            const at = Math.max(now, this.nextRequestAt.get(site) ?? 0, until);
            if (at >= deadline) throw new ConnectorError('timeout');
            if (at > now) { await delay(at - now, signal); continue; }
            // This check and reservation have no intervening await. The clock is per site:
            // one site's requests never wait for another site's pacing or cooldown.
            this.nextRequestAt.set(site, now + this.requestIntervalMs);
            return;
        }
    }
    stop(): void {
        this.stopped = true; clearTimeout(this.cooldownTimer);
        for (const ticket of this.queue.splice(0)) {
            clearTimeout(ticket.timer); ticket.signal.removeEventListener('abort', ticket.abort);
            this.waitEnd(ticket, 'cancelled');
            ticket.reject(new ConnectorError('cancelled'));
        }
        // Active entries intentionally survive in the journal across worker loss.
    }
}
export function delay(ms: number, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) return Promise.reject(new ConnectorError('cancelled'));
    return new Promise((resolve, reject) => {
        const abort = () => { clearTimeout(timer); signal?.removeEventListener('abort', abort); reject(new ConnectorError('cancelled')); };
        const timer = setTimeout(() => { signal?.removeEventListener('abort', abort); resolve(); }, Math.max(0, ms));
        signal?.addEventListener('abort', abort, {once: true});
    });
}
