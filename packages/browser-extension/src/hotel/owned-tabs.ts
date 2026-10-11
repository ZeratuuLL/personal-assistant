import { HotelFlowError, hotelBounded, type HotelBrowserApi, type HotelTab, type HotelScript } from './runtime.js';
import { LifecycleDeadline, absentTab } from './tab-lifecycle-deadline.js';
export type HotelDocumentObservation = { state: 'changed' } | { state: 'invalid' } | { state: 'ready' | 'loading'; documentId: string };
/** Request-scoped ownership and waits. Provider policy authorizes retained tab adoption. */
export class OwnedHotelTabs {
    private readonly owned = new Set<number>();
    private readonly pending = new Set<Promise<unknown>>();
    private isClosing = false;
    private creationStopped = false;
    private cleanupDeadline: LifecycleDeadline | undefined;
    get closing(): boolean { return this.isClosing; }
    get ownedIds(): ReadonlySet<number> { return new Set(this.owned); }
    owns(id: number): boolean { return this.owned.has(id); }
    requireOwned(id: number): void { this.check(); if (!this.owns(id))
        throw new HotelFlowError('site-changed'); }
    // Only provider-verified retained ownership may be adopted; never discovered user tabs.
    adoptRetained(id: number): void { if (!Number.isSafeInteger(id) || id < 0)
        throw new HotelFlowError('site-changed'); this.owned.add(id); }
    async settleCreations(): Promise<void> { await Promise.allSettled([...this.pending]); }
    beginClose(): void { this.isClosing = true; this.releaseUpdates(); }
    private normalWindowId: number | undefined;
    get windowId(): number | undefined { return this.normalWindowId; }
    private readonly revisions = new Map<number, number>();
    private readonly waiters = new Map<number, Set<() => void>>();
    private listening = true;
    private readonly created = (tab: HotelTab) => {
        if (!Number.isInteger(tab.id) || !this.owned.has(tab.openerTabId ?? -1))
            return;
        this.owned.add(tab.id!);
        if (this.closing) {
            // No new cleanup effects after the operation's absolute deadline.
            if (this.cleanupDeadline) void this.cleanupDeadline.call(() => this.api.tabs.remove(tab.id!)).catch(() => {});
            return;
        }
        this.onDescendant(tab);
    };
    private readonly updated = (id: number) => {
        if (!this.owned.has(id))
            return;
        this.revisions.set(id, (this.revisions.get(id) ?? 0) + 1);
        for (const wake of this.waiters.get(id) ?? [])
            wake();
    };
    constructor(readonly api: HotelBrowserApi, readonly signal: AbortSignal, private readonly origin: 'https://www.hilton.com/*' | 'https://www.ihg.com/*' | 'https://www.marriott.com/*', private readonly onOpen: (id: number) => Promise<void> = async () => { }, private readonly onDescendant: (tab: HotelTab) => void = () => { }) {
        api.tabs.onCreated.addListener(this.created);
        api.tabs.onUpdated?.addListener(this.updated);
        api.tabs.onRemoved?.addListener(this.updated);
    }
    check(): void {
        if (this.signal.aborted || this.closing) {
            throw new HotelFlowError('cancelled');
        }
    }
    releaseCreated(): void { this.api.tabs.onCreated.removeListener(this.created); }
    releaseUpdates(): void {
        if (!this.listening)
            return;
        this.api.tabs.onUpdated?.removeListener(this.updated);
        this.api.tabs.onRemoved?.removeListener(this.updated);
        this.listening = false;
        for (const waiters of this.waiters.values())
            for (const wake of waiters)
                wake();
    }
    revision(id: number): number {
        this.check();
        if (!this.owned.has(id))
            throw new HotelFlowError('site-changed');
        return this.revisions.get(id) ?? 0;
    }
    async waitForUpdate(id: number, after: number, ms: number): Promise<number> {
        const initial = this.revision(id);
        if (!Number.isSafeInteger(after) || after < 0 || !Number.isFinite(ms) || ms <= 0)
            throw new HotelFlowError('site-changed');
        if (initial !== after)
            return initial;
        let timer: ReturnType<typeof setTimeout> | undefined;
        let wake = () => { }, abort = () => { };
        try {
            await new Promise<void>((resolve, reject) => {
                let settled = false;
                const finish = () => {
                    if (settled)
                        return;
                    settled = true;
                    resolve();
                };
                wake = finish;
                abort = () => {
                    if (settled)
                        return;
                    settled = true;
                    reject(new HotelFlowError('cancelled'));
                };
                const waiters = this.waiters.get(id) ?? new Set<() => void>();
                waiters.add(wake);
                this.waiters.set(id, waiters);
                timer = setTimeout(finish, Math.max(1, ms));
                this.signal.addEventListener('abort', abort, { once: true });
                if (this.signal.aborted)
                    abort();
                if ((this.revisions.get(id) ?? 0) !== after)
                    finish();
            });
        }
        finally {
            clearTimeout(timer);
            this.signal.removeEventListener('abort', abort);
            const waiters = this.waiters.get(id);
            waiters?.delete(wake);
            if (waiters?.size === 0)
                this.waiters.delete(id);
        }
        return this.revision(id);
    }
    private permissionOptions(): {
        permissions: string[];
        origins: string[];
    } {
        return { permissions: ['scripting'], origins: [this.origin] };
    }
    async permissionGranted(): Promise<boolean> {
        this.check();
        return hotelBounded(this.api.permissions.contains(this.permissionOptions()), 5000, this.signal);
    }
    async permission(): Promise<void> {
        if (!await this.permissionGranted())
            throw new HotelFlowError('permission-required');
    }
    async initialize(): Promise<void> { await this.permission(); await this.findWindow(); }
    async findWindow(): Promise<void> {
        const normal = (await hotelBounded(this.api.windows.getAll({ windowTypes: ['normal'] }), 5000, this.signal)).find(window => window.type === 'normal' && Number.isInteger(window.id));
        if (!normal)
            throw new HotelFlowError('browser-required');
        this.normalWindowId = normal.id;
    }
    async openBlank(): Promise<number> {
        this.check();
        if (this.creationStopped) throw new HotelFlowError('cleanup-failed');
        if (this.windowId === undefined)
            throw new HotelFlowError('site-changed');
        // Register a blank tab before it can create any opener descendants.
        const opening = this.api.tabs.create({ windowId: this.windowId, url: 'about:blank', active: false }).then(async (tab) => {
            if (!Number.isInteger(tab.id))
                throw new HotelFlowError('browser-required');
            this.owned.add(tab.id!);
            if (this.closing) {
                if (this.cleanupDeadline) await this.cleanupDeadline.call(() => this.api.tabs.remove(tab.id!));
                throw new HotelFlowError('cancelled');
            }
            await this.onOpen(tab.id!);
            return tab.id!;
        });
        this.pending.add(opening);
        void opening.finally(() => this.pending.delete(opening)).catch(() => { });
        const id = await hotelBounded(opening, 5000, this.signal);
        this.check();
        return id;
    }
    // Account entry always registers the blank tab before provider navigation.
    async openAccount(kind: 'home' | 'confirmation', nonce?: string): Promise<number> {
        this.check();
        if (this.windowId === undefined) throw new HotelFlowError('browser-required');
        if (kind === 'confirmation' && !/^[a-f0-9]{64}$/.test(nonce ?? '')) throw new HotelFlowError('site-changed');
        return this.openBlank();
    }
    async confirmation(id: number, nonce: string): Promise<void> {
        this.requireOwned(id);
        if (!/^[a-f0-9]{64}$/.test(nonce)) throw new HotelFlowError('site-changed');
        await hotelBounded(this.api.tabs.update(id, { url: this.api.runtime.getURL('connect.html') + '?nonce=' + nonce }), 5000, this.signal);
        await this.show(id);
    }
    // The initial owned-tab read has the same missing-tab error mapping for
    // account inspection and recovery. Callers retain their post-read checks.
    async readOwned(id: number): Promise<HotelTab> {
        this.requireOwned(id);
        try { return await hotelBounded(this.api.tabs.get(id), 2000, this.signal); }
        catch (error) {
            if (error instanceof HotelFlowError) throw error;
            throw new HotelFlowError('cancelled');
        }
    }
    // Observation only: callers decide whether loading/replacement is pending
    // or an error, and recheck the URL before accepting their provider evidence.
    async documentObservation(id: number, expected: { documentId: string } | undefined, script: Pick<HotelScript<string>, 'func' | 'args'>): Promise<HotelDocumentObservation> {
        const rows = await this.inject({ target: { tabId: id, ...(expected ? { documentIds: [expected.documentId] } : {}) }, injectImmediately: true, world: 'ISOLATED', ...script }, 2500);
        const row = rows.length === 1 ? rows[0] : undefined;
        if (expected && row?.documentId !== expected.documentId) return { state: 'changed' };
        if (!row?.documentId || row.result !== 'ready' && row.result !== 'loading') return { state: 'invalid' };
        return { state: row.result, documentId: row.documentId };
    }
    // Provider code supplies the fixed standalone function and document target.
    // URL/readiness and result classification remain provider-specific.
    async inject<T>(options: HotelScript<T>, timeoutMs: number): Promise<{
        result?: T;
        documentId?: string;
    }[]> {
        this.requireOwned(options.target.tabId);
        const rows = await hotelBounded(this.api.scripting.executeScript(options), timeoutMs, this.signal);
        this.requireOwned(options.target.tabId);
        return rows;
    }
    async closeOwned(id: number, withinMs = 7000): Promise<'removed' | 'already-closed' | 'failed'> {
        if (!this.owned.has(id))
            return 'failed';
        const deadline = new LifecycleDeadline(Math.min(Date.now() + withinMs, this.cleanupDeadline?.end ?? Infinity));
        const failed = () => { this.creationStopped = true; return 'failed' as const; };
        try {
            await deadline.call(() => this.api.tabs.get(id));
        }
        catch (error) {
            if (!(error instanceof Error && error.message === `No tab with id: ${id}.`))
                return failed();
            this.owned.delete(id);
            return 'already-closed';
        }
        try {
            await deadline.call(() => this.api.tabs.remove(id));
        }
        catch {
            return failed();
        }
        try {
            await deadline.call(() => this.api.tabs.get(id));
            return failed();
        }
        catch (error) {
            if (!(error instanceof Error && error.message === `No tab with id: ${id}.`))
                return failed();
            this.owned.delete(id);
            return 'removed';
        }
    }
    // Ported confirmation loop: every get/remove/pause shares one total bound.
    // Any unconfirmed close permanently stops creation, even if final cleanup succeeds.
    async closeOwnedConfirmed(id: number, withinMs = 1000): Promise<boolean> {
        if (!this.owned.has(id)) return false;
        const deadline = new LifecycleDeadline(Math.min(Date.now() + withinMs, this.cleanupDeadline?.end ?? Infinity));
        try {
            for (;;) {
                try { await deadline.call(() => this.api.tabs.get(id)); }
                catch (error) {
                    if (!absentTab(error, id)) throw error;
                    this.owned.delete(id);
                    return true;
                }
                try { await deadline.call(() => this.api.tabs.remove(id)); }
                catch (error) { if (!absentTab(error, id)) throw error; }
                try { await deadline.call(() => this.api.tabs.get(id)); }
                catch (error) {
                    if (!absentTab(error, id)) throw error;
                    this.owned.delete(id);
                    return true;
                }
                await deadline.pause(25);
            }
        } catch { this.creationStopped = true; return false; }
    }
    async close(timeoutMs = 10000): Promise<boolean> {
        const deadline = new LifecycleDeadline(Date.now() + timeoutMs);
        this.cleanupDeadline = deadline;
        this.beginClose();
        try {
                await deadline.call(() => Promise.allSettled([...this.pending]));
                for (let round = 0; round < 4; round++) {
                    const tabs = await deadline.call(() => this.api.tabs.query({}));
                    let changed = true;
                    while (changed) {
                        changed = false;
                        for (const tab of tabs)
                            if (Number.isInteger(tab.id) && this.owned.has(tab.openerTabId ?? -1) && !this.owned.has(tab.id!)) {
                                this.owned.add(tab.id!);
                                changed = true;
                            }
                    }
                    const remaining = tabs.filter(tab => this.owned.has(tab.id ?? -1));
                    if (!remaining.length) {
                        this.releaseCreated();
                        return true;
                    }
                    await deadline.call(() => Promise.allSettled(remaining.map(tab => deadline.call(() => this.api.tabs.remove(tab.id!)))));
                }
                return false;
        }
        catch {
            return false;
        }
        finally { this.releaseCreated(); }
    }
    async show(id: number): Promise<void> {
        this.check();
        if (!this.owned.has(id))
            throw new HotelFlowError('site-changed');
        const tab = await hotelBounded(this.api.tabs.get(id), 2000, this.signal);
        this.check();
        if (!Number.isInteger(tab.windowId))
            throw new HotelFlowError('cancelled');
        await hotelBounded(this.api.tabs.update(id, { active: true }), 5000, this.signal);
        this.check();
        await hotelBounded(this.api.windows.update(tab.windowId!, { focused: true }), 5000, this.signal);
    }
}
