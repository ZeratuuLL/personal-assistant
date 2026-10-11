import {bounds, ownerSchema, type OperationOwner, type Params} from '../contract.js';
import * as s from '../schema.js';
import {ConnectorError} from './wire.js';

export type Site = Params<'operation.open'>['provider'];
export type Purpose = Params<'operation.open'>['purpose'];
const sites: Site[] = ['hilton', 'ihg', 'marriott'];
export const leaseJournalSchema = s.object({version: s.literal(1), leases: s.array(s.object({owner: ownerSchema, site: s.enumeration(sites)}), 3), cooldowns: s.array(s.object({site: s.enumeration(sites), until: s.timestamp}), 3)});
export type LeaseJournal = s.Infer<typeof leaseJournalSchema>;
/** A private connector-local store, e.g. chrome.storage.local. No CLI file locks.
 * Persist before dispatch; lost worker state fences each possibly active site.
 * N2 must prove quiescence before clearing a recovered fence. */
export interface LeaseStore {read(): Promise<unknown>; write(journal: LeaseJournal): Promise<void>}
interface Ticket {
    owner: OperationOwner; site: Site; purpose: Purpose; deadline: number; signal: AbortSignal;
    resolve(): void; reject(error: ConnectorError): void; abort(): void; timer: ReturnType<typeof setTimeout>;
}
export class ConnectorScheduler {
    private readonly queue: Ticket[] = [];
    private readonly active = new Map<Site, OperationOwner>();
    private readonly releasing = new Set<Site>();
    private readonly recovered = new Map<Site, OperationOwner>();
    private readonly cooldown = new Map<Site, number>();
    private writes = Promise.resolve();
    private failure = false;
    private stopped = false;
    private cooldownTimer?: ReturnType<typeof setTimeout>;
    private nextRequestAt = 0;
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
    private persist(): Promise<void> {
        const leases = [...this.recovered, ...this.active].filter(([site]) => !this.releasing.has(site)).map(([site, owner]) => ({site, owner}));
        const cooldowns = [...this.cooldown].filter(([, until]) => until > Date.now()).map(([site, until]) => ({site, until}));
        this.writes = this.writes.then(() => this.store.write({version: 1, leases, cooldowns})).catch(() => { this.failure = true; throw new ConnectorError('epoch-unknown'); });
        return this.writes;
    }
    /** Trusted lifecycle hook; never exposed as a caller assertion on the wire. */
    async settleRecovered(site: Site, quiesce: (owner: OperationOwner) => Promise<boolean>): Promise<boolean> {
        if (this.stopped) throw new ConnectorError('cancelled');
        const owner = this.recovered.get(site);
        if (!owner) return true;
        if (!await quiesce({...owner})) return false;
        this.recovered.delete(site);
        try { await this.persist(); } catch { this.recovered.set(site, owner); throw new ConnectorError('epoch-unknown'); }
        this.drain(); return true;
    }
    acquire(owner: OperationOwner, site: Site, purpose: Purpose, deadline: number, signal: AbortSignal): Promise<void> {
        if (this.stopped || signal.aborted) return Promise.reject(new ConnectorError('cancelled'));
        if (this.failure) return Promise.reject(new ConnectorError('epoch-unknown'));
        if (this.queue.length >= 128) return Promise.reject(new ConnectorError('buffer-exhausted'));
        if (deadline <= Date.now()) return Promise.reject(new ConnectorError('admission-timeout'));
        return new Promise((resolve, reject) => {
            const remove = (code: 'cancelled' | 'admission-timeout') => {
                const index = this.queue.indexOf(ticket);
                if (index < 0) return;
                this.queue.splice(index, 1); clearTimeout(ticket.timer); signal.removeEventListener('abort', ticket.abort);
                reject(new ConnectorError(code)); this.drain();
            };
            const ticket: Ticket = {owner, site, purpose, deadline, signal, resolve, reject,
                abort: () => remove('cancelled'), timer: setTimeout(() => remove('admission-timeout'), Math.max(1, deadline - Date.now()))};
            this.queue.push(ticket); signal.addEventListener('abort', ticket.abort, {once: true}); this.drain();
        });
    }
    private drain(): void {
        if (this.stopped || this.failure) return;
        clearTimeout(this.cooldownTimer);
        let next = Infinity;
        // FIFO within a site, independent progress across sites. Authentication
        // never jumps over a queued search and never pre-empts an active lease.
        for (const ticket of [...this.queue]) {
            if (this.active.has(ticket.site) || this.recovered.has(ticket.site)) continue;
            const until = this.cooldown.get(ticket.site) ?? 0;
            if (until > Date.now()) { next = Math.min(next, until); continue; }
            this.queue.splice(this.queue.indexOf(ticket), 1);
            clearTimeout(ticket.timer); ticket.signal.removeEventListener('abort', ticket.abort);
            this.active.set(ticket.site, ticket.owner);
            void this.persist().then(async () => {
                if (this.stopped || ticket.signal.aborted || ticket.deadline <= Date.now()) {
                    await this.release(ticket.owner, ticket.site);
                    ticket.reject(new ConnectorError(ticket.signal.aborted || this.stopped ? 'cancelled' : 'admission-timeout'));
                } else ticket.resolve();
            }).catch(() => ticket.reject(new ConnectorError('epoch-unknown')));
        }
        if (next !== Infinity) this.cooldownTimer = setTimeout(() => this.drain(), Math.max(1, next - Date.now()));
    }
    async release(owner: OperationOwner, site: Site): Promise<void> {
        if (this.stopped) return; // A lost worker cannot erase its durable fence.
        const active = this.active.get(site);
        if (!active || JSON.stringify(active) !== JSON.stringify(owner)) return;
        // Keep the site unavailable until the durable release succeeds.
        this.releasing.add(site);
        try { await this.persist(); } catch { throw new ConnectorError('epoch-unknown'); }
        finally { this.releasing.delete(site); }
        this.active.delete(site);
        this.drain();
    }
    async report429(site: Site, retryAfterMs = 30000): Promise<void> {
        const duration = Number.isFinite(retryAfterMs) ? Math.max(100, Math.min(retryAfterMs, bounds.admissionMaxMs)) : 30000;
        this.cooldown.set(site, Math.max(this.cooldown.get(site) ?? 0, Date.now() + Math.ceil(duration))); await this.persist(); this.drain();
    }
    async beforeRequest(site: Site, deadline: number, signal: AbortSignal): Promise<void> {
        if (this.stopped || signal.aborted) throw new ConnectorError('cancelled');
        if (this.failure) throw new ConnectorError('epoch-unknown');
        const until = this.cooldown.get(site) ?? 0;
        if (until > Date.now()) {
            if (until >= deadline) throw new ConnectorError('rate-limited');
            await delay(until - Date.now(), signal);
            return this.beforeRequest(site, deadline, signal);
        }
        const at = Math.max(Date.now(), this.nextRequestAt);
        if (at >= deadline) throw new ConnectorError('timeout');
        this.nextRequestAt = at + this.requestIntervalMs;
        await delay(at - Date.now(), signal);
        if (this.stopped || signal.aborted) throw new ConnectorError('cancelled');
        if (Date.now() >= deadline) throw new ConnectorError('timeout');
        // Throttling may have arrived while this request was waiting.
        if ((this.cooldown.get(site) ?? 0) > Date.now()) return this.beforeRequest(site, deadline, signal);
    }
    stop(): void {
        this.stopped = true; clearTimeout(this.cooldownTimer);
        for (const ticket of this.queue.splice(0)) {
            clearTimeout(ticket.timer); ticket.signal.removeEventListener('abort', ticket.abort); ticket.reject(new ConnectorError('cancelled'));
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
