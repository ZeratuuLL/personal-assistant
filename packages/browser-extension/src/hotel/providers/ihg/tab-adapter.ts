import { HotelFlowError, hotelBounded, hotelPause, type HotelActivationPin, type HotelBrowserApi, type HotelTab, type HotelMessageListener } from '../../runtime.js';
import { OwnedHotelTabs } from '../../owned-tabs.js';
import { findIhgHumanOwnership, saveIhgHumanOwnership, saveIhgSessionAnchor, pruneIhgSessionAnchor, currentIhgHumanOwnership, includeIhgOwnedTab, clearIhgHumanOwnership, trackIhgHumanTabCreated, isIhgStaleAnchor, ihgStaleAnchorUnchanged, IhgOwnershipError, type IhgHumanOwnership, type IhgStaleAnchor } from './ownership.js';
import { ihgHomeURL, ihgAccountDocument, ihgAccountPage, validIhgAccountPageResult, ihgSiteInactiveIdentity, type IhgAccountInspection, type IhgAccountPageResult } from './account-page.js';
import type { AccountProof } from '../../protocol.js';
import type { HotelAccountRequest, HotelAccountStage } from '../../protocol.js';
export class IhgTabAdapter {
    readonly entrySource = 'ihg' as const;
    private readonly lifecycle: OwnedHotelTabs;
    private get owned(): ReadonlySet<number> { return this.lifecycle.ownedIds; }
    private get windowId() { return this.lifecycle.windowId; }
    check(): void { this.lifecycle.check(); }
    initialize() { return this.lifecycle.initialize(); }
    show(id: number) { return this.lifecycle.show(id); }
    private openOwnedBlank() { return this.lifecycle.openBlank(); }
    private closeOwned(id: number) { return this.lifecycle.closeOwned(id); }
    // Latest member-profile `profile: null` read (no value, only identity of the document).
    private ihgHumanRecord: IhgHumanOwnership | undefined;
    private ihgRetained = false;
    private ihgSessionAnchor = false;
    // Snapshot of an untouched stale-generation anchor; never adopted or rewritten.
    private ihgStaleAnchor: IhgStaleAnchor | undefined;
    private ihgPinStage: HotelAccountStage = 'document-changing';
    constructor(readonly api: HotelBrowserApi, readonly signal: AbortSignal) {
        this.lifecycle = new OwnedHotelTabs(api, signal, 'https://www.ihg.com/*', async (id) => {
            if (this.ihgHumanRecord)
                await includeIhgOwnedTab(api, this.ihgHumanRecord, id);
        }, tab => { void trackIhgHumanTabCreated(api, tab).catch(() => { }); });
    }
    private get closing() { return this.lifecycle.closing; }
    private set closing(value: boolean) {
        if (value)
            this.lifecycle.beginClose();
    }
    private permissionGranted() { return this.lifecycle.permissionGranted(); }
    private permission() { return this.lifecycle.permission(); }
    private findWindow() { return this.lifecycle.findWindow(); }
    ihgUpdateRevision(id: number) { return this.lifecycle.revision(id); }
    waitForIhgUpdate(id: number, after: number, ms: number) { return this.lifecycle.waitForUpdate(id, after, ms); }
    inspect(id: number, _options: {
        human?: boolean;
    } = {}) { return this.inspectIhg(id); }
    close(timeoutMs = 10000) { return this.closeIhg(timeoutMs); }
    async open(kind: 'home' | 'confirmation', nonce?: string): Promise<number> {
        this.check();
        if (this.windowId === undefined)
            throw new HotelFlowError('browser-required');
        if (kind === 'confirmation' && (!/^[a-f0-9]{64}$/.test(nonce ?? '')))
            throw new HotelFlowError('site-changed');
        const id = await this.openOwnedBlank();
        if (kind === 'home')
            await this.navigate(id, 'home');
        return id;
    }
    async confirmation(id: number, nonce: string): Promise<void> {
        this.check();
        if (!this.lifecycle.owns(id) || !/^[a-f0-9]{64}$/.test(nonce))
            throw new HotelFlowError('site-changed');
        await hotelBounded(this.api.tabs.update(id, { url: this.api.runtime.getURL('connect.html') + '?nonce=' + nonce }), 5000, this.signal);
        await this.show(id);
    }
    async navigate(id: number, kind: 'home' | 'login' | 'search-entry'): Promise<void> {
        this.lifecycle.requireOwned(id);
        if (kind === 'login') {
            await this.openIhgLogin(id);
            return;
        }
        if (kind !== 'home')
            throw new HotelFlowError('site-changed');
        await hotelBounded(this.api.tabs.update(id, { url: ihgHomeURL }), 5000, this.signal);
    }
    async initializeInteractivePermission(): Promise<void> {
        if (this.entrySource !== 'ihg')
            throw new HotelFlowError('site-changed');
        await this.findWindow();
        if (await this.permissionGranted())
            return;
        const id = await this.openOwnedBlank(), url = this.api.runtime.getURL('sites.html') + '?source=ihg';
        type Choice = 'granted' | 'denied' | 'closed';
        let choose: (choice: Choice) => void = () => { }, settled = false;
        const choice = new Promise<Choice>(resolve => {
            choose = value => {
                if (!settled) {
                    settled = true;
                    resolve(value);
                }
            };
        });
        const listener: HotelMessageListener = (message, sender) => {
            if (sender.id !== this.api.runtime.id || sender.tab?.id !== id || sender.url !== url || sender.origin !== 'chrome-extension://' + this.api.runtime.id || sender.frameId !== 0 || !message || typeof message !== 'object' || Array.isArray(message))
                return;
            const value = message as Record<string, unknown>, keys = Object.keys(value);
            if (keys.length === 3 && keys.includes('type') && keys.includes('source') && keys.includes('granted') && value.type === 'hotel-site-permission-result' && value.source === 'ihg' && typeof value.granted === 'boolean')
                choose(value.granted ? 'granted' : 'denied');
        };
        this.api.runtime.onMessage.addListener(listener);
        const watching = new AbortController();
        const observed = (async (): Promise<Choice> => {
            while (!watching.signal.aborted) {
                await hotelPause(250, watching.signal);
                try {
                    await this.api.tabs.get(id);
                }
                catch (error) {
                    if (error instanceof Error && error.message === `No tab with id: ${id}.`)
                        return 'closed';
                    throw error;
                }
                if (await this.permissionGranted())
                    return 'granted';
            }
            throw new HotelFlowError('cancelled');
        })();
        void observed.catch(() => { });
        let outcome: Choice | undefined, failure: unknown;
        try {
            await hotelBounded(this.api.tabs.update(id, { url }), 5000, this.signal);
            await this.show(id);
            outcome = await hotelBounded(Promise.race([choice, observed]), 15 * 60 * 1000, this.signal);
        }
        catch (error) {
            failure = error;
        }
        finally {
            watching.abort();
            this.api.runtime.onMessage.removeListener(listener);
            const cleanup = await this.closeOwned(id);
            if (cleanup === 'failed')
                failure = new HotelFlowError('cleanup-failed');
            else if (outcome === 'granted' && cleanup === 'already-closed')
                failure = new HotelFlowError('cancelled', 'site-permission-page-closed');
        }
        if (failure)
            throw failure;
        if (outcome === 'closed')
            throw new HotelFlowError('cancelled', 'site-permission-page-closed');
        if (outcome === 'denied')
            throw new HotelFlowError('permission-required', 'site-permission-denied');
        this.check();
        await this.permission();
    }
    get hasIhgHumanOwnership(): boolean { return this.ihgRetained; }
    private async ihgOwnership<T>(operation: Promise<T>): Promise<T> {
        try {
            return await hotelBounded(operation, 5000, this.signal);
        }
        catch (error) {
            if (error instanceof IhgOwnershipError) {
                if (error.stage !== 'ihg-ownership-storage-failed')
                    this.ihgRetained = true;
                throw new HotelFlowError('site-changed', error.stage);
            }
            if (error instanceof HotelFlowError)
                throw error;
            throw new HotelFlowError('site-changed', 'ihg-ownership-storage-failed');
        }
    }
    async openIhgAccount(request: HotelAccountRequest, options: {
        staleAnchor?: 'ephemeral';
    } = {}): Promise<number> {
        this.check();
        if (request.source !== 'ihg')
            throw new HotelFlowError('site-changed');
        const record = await this.ihgOwnership(findIhgHumanOwnership(this.api, request, options));
        // A stale anchor stays untouched: none of its IDs join this owner, nothing is
        // retained, and the check proceeds in one fresh owned tab closed at cleanup.
        if (isIhgStaleAnchor(record)) {
            this.ihgStaleAnchor = record;
            return this.open('home');
        }
        if (!record)
            return this.open('home');
        this.ihgHumanRecord = record;
        this.ihgRetained = true;
        this.ihgSessionAnchor = record.version === 2 && record.kind === 'session-anchor';
        const read = async (id: number): Promise<HotelTab | null> => {
            try {
                return await hotelBounded(this.api.tabs.get(id), 2000, this.signal);
            }
            catch (error) {
                if (error instanceof Error && error.message === `No tab with id: ${id}.`)
                    return null;
                throw new HotelFlowError('site-changed', 'ihg-owned-tab-unavailable');
            }
        };
        const root = await read(record.root);
        this.check();
        if (!root) {
            // Only a fixed Chrome no-such-tab result proves absence. Unknown API errors
            // cannot erase a record or authorize a fresh tab. Never query user tabs.
            const current = await this.ihgOwnership(currentIhgHumanOwnership(this.api, record));
            for (const id of current.owned)
                if (id !== record.root && await read(id))
                    throw new HotelFlowError('site-changed', 'ihg-owned-tab-unavailable');
            await this.ihgOwnership(clearIhgHumanOwnership(this.api, current));
            this.ihgHumanRecord = undefined;
            this.ihgRetained = false;
            throw new HotelFlowError('signed-out', 'ihg-owned-tab-unavailable');
        }
        if (root.id !== record.root || !Number.isInteger(root.windowId))
            throw new HotelFlowError('site-changed', 'ihg-owned-tab-unavailable');
        for (const id of record.owned)
            this.lifecycle.adoptRetained(id);
        if (request.action !== 'check')
            return record.root;
        // A completed Gigya login can leave the original owned root on a transient
        // callback document while authentication lands in a descendant. Prove the
        // shared everyday-Chrome cookies in a fresh inactive tab. Keep that tab out
        // of the durable human-ownership record so a failed probe can be discarded
        // without losing the original human login context.
        const retained = this.ihgHumanRecord;
        this.ihgHumanRecord = undefined;
        let probe: number;
        try {
            probe = await this.openOwnedBlank();
        }
        finally {
            this.ihgHumanRecord = retained;
        }
        await hotelBounded(this.api.tabs.update(probe, { url: ihgHomeURL }), 5000, this.signal);
        return probe;
    }
    async ihgHumanHandoff(id: number, request: HotelAccountRequest): Promise<void> {
        this.check();
        if (request.source !== 'ihg')
            return;
        const pin = await this.ihgAccountPin(id);
        if (!pin)
            throw new HotelFlowError('site-changed', 'document-changing');
        // Set before the write: a cancelled/unknown storage completion must never
        // cause a foreground login tab to be removed by generic cleanup.
        this.ihgRetained = true;
        this.ihgHumanRecord = await this.ihgOwnership(saveIhgHumanOwnership(this.api, request, id, pin.documentId, [...this.owned]));
    }
    async ensureIhgSessionAnchor(id: number, scope: {
        source: 'ihg';
        profile: string;
        expected: AccountProof;
    }): Promise<void> {
        this.check();
        if (scope.source !== 'ihg' || !this.lifecycle.owns(id))
            throw new HotelFlowError('site-changed');
        // Beside a stale anchor no new anchor or generation is written; only exact
        // continuity of the untouched record is confirmed.
        if (this.ihgStaleAnchor) {
            await this.confirmIhgStaleAnchor();
            return;
        }
        if (this.ihgSessionAnchor) {
            if (!this.ihgHumanRecord)
                throw new HotelFlowError('site-changed', 'ihg-owned-tab-unavailable');
            this.ihgHumanRecord = await this.ihgOwnership(currentIhgHumanOwnership(this.api, this.ihgHumanRecord));
            return;
        }
        const root = this.ihgHumanRecord?.root ?? id, pin = await this.ihgAccountPin(root);
        if (!pin)
            throw new HotelFlowError('site-changed', 'document-changing');
        this.ihgRetained = true;
        this.ihgHumanRecord = await this.ihgOwnership(saveIhgSessionAnchor(this.api, scope, root, pin.documentId, [...this.owned]));
        this.ihgSessionAnchor = true;
    }
    // No-op unless a stale anchor was observed. Any change to that stored record or
    // to the ownership generation fails closed; cleanup still closes only this
    // owner's fresh tabs because the stale anchor is never retained.
    async confirmIhgStaleAnchor(): Promise<void> {
        this.check();
        const snapshot = this.ihgStaleAnchor;
        if (!snapshot)
            return;
        // Unreadable storage counts as changed; cancellation is reported by check().
        let unchanged = false;
        try {
            unchanged = await hotelBounded(ihgStaleAnchorUnchanged(this.api, snapshot), 5000, this.signal);
        }
        catch { }
        this.check();
        if (!unchanged)
            throw new HotelFlowError('site-changed', 'ihg-anchor-stale-changed');
    }
    // After cleanup (the controller may already be aborted, so this never calls
    // check()): true outside stale mode; otherwise the read-only continuity check,
    // bounded by the caller's remaining cleanup allowance. No time left, an error or
    // any change is false, so no proof may be accepted.
    async confirmIhgStaleAnchorAfterClose(timeoutMs: number): Promise<boolean> {
        const snapshot = this.ihgStaleAnchor;
        if (!snapshot)
            return true;
        if (timeoutMs <= 0)
            return false;
        try {
            return await hotelBounded(ihgStaleAnchorUnchanged(this.api, snapshot), timeoutMs);
        }
        catch {
            return false;
        }
    }
    async retainIhgHuman(): Promise<void> {
        this.closing = true;
        this.lifecycle.releaseUpdates();
        this.lifecycle.releaseCreated();
        const retained = new Set(this.ihgHumanRecord?.owned ?? []);
        for (const id of [...this.owned])
            if (!retained.has(id))
                await this.closeOwned(id);
    }
    private async closeIhg(timeoutMs: number): Promise<boolean> {
        this.closing = true;
        this.lifecycle.releaseUpdates();
        const removed = new Set<number>(), deadline = Date.now() + timeoutMs;
        const confirmRemoved = async (id: number): Promise<boolean> => {
            // Chrome can resolve tabs.remove before tabs.get observes the removal. Only
            // its fixed no-such-tab result proves absence; a still-present tab is polled
            // for a short bounded interval and every other API failure remains fatal.
            const end = Math.min(deadline, Date.now() + 1000);
            let retryAt = Date.now() + 200;
            for (;;) {
                try {
                    await this.api.tabs.get(id);
                }
                catch (error) {
                    if (error instanceof Error && error.message === `No tab with id: ${id}.`)
                        return true;
                    throw error;
                }
                const remaining = end - Date.now();
                if (remaining <= 0)
                    return false;
                if (Date.now() >= retryAt) {
                    try {
                        await this.api.tabs.remove(id);
                    }
                    catch (error) {
                        if (!(error instanceof Error && error.message === `No tab with id: ${id}.`))
                            throw error;
                    }
                    retryAt = Date.now() + 200;
                }
                const pause = Math.min(50, remaining);
                // Cleanup must still finish after the search controller is cancelled.
                await hotelBounded(new Promise<void>(resolve => setTimeout(resolve, pause)), pause + 100);
            }
        };
        try {
            return await hotelBounded((async () => {
                await this.lifecycle.settleCreations();
                for (let round = 0; round < 4; round++) {
                    if (this.ihgRetained && !this.ihgHumanRecord)
                        return false;
                    if (this.ihgHumanRecord) {
                        const record = await currentIhgHumanOwnership(this.api, this.ihgHumanRecord);
                        this.ihgHumanRecord = record;
                        for (const id of record.owned)
                            this.lifecycle.adoptRetained(id);
                    }
                    const anchor = this.ihgSessionAnchor ? this.ihgHumanRecord?.root : undefined;
                    const remaining = [...this.owned].filter(id => id !== anchor && !removed.has(id));
                    if (!remaining.length) {
                        if (this.ihgSessionAnchor && this.ihgHumanRecord) {
                            this.ihgHumanRecord = await pruneIhgSessionAnchor(this.api, this.ihgHumanRecord, this.ihgHumanRecord.documentId);
                            this.lifecycle.releaseCreated();
                            return true;
                        }
                        if (this.ihgHumanRecord)
                            await clearIhgHumanOwnership(this.api, this.ihgHumanRecord);
                        this.ihgHumanRecord = undefined;
                        this.ihgRetained = false;
                        this.lifecycle.releaseCreated();
                        return true;
                    }
                    for (const id of remaining) {
                        if (this.ihgHumanRecord)
                            await currentIhgHumanOwnership(this.api, this.ihgHumanRecord);
                        try {
                            await this.api.tabs.remove(id);
                        }
                        catch (error) {
                            if (!(error instanceof Error && error.message === `No tab with id: ${id}.`))
                                throw error;
                        }
                        if (!await confirmRemoved(id))
                            return false;
                        removed.add(id);
                    }
                }
                return false;
            })(), timeoutMs);
        }
        catch {
            return false;
        }
        finally {
            this.lifecycle.releaseCreated();
        }
    }
    private async ihgAccountPin(id: number, expected?: HotelActivationPin): Promise<HotelActivationPin | null> {
        this.check();
        if (!this.lifecycle.owns(id))
            throw new HotelFlowError('site-changed');
        let tab: HotelTab;
        try {
            tab = await hotelBounded(this.api.tabs.get(id), 2000, this.signal);
        }
        catch (error) {
            if (error instanceof HotelFlowError)
                throw error;
            throw new HotelFlowError('cancelled');
        }
        this.check();
        this.ihgPinStage = 'document-changing';
        if (tab.pendingUrl) {
            this.ihgPinStage = 'ihg-pending-navigation';
            return null;
        }
        if (tab.url === 'about:blank' || !tab.url && tab.status !== 'complete') {
            this.ihgPinStage = 'ihg-document-blank';
            return null;
        }
        if (tab.url?.startsWith('chrome-error:'))
            throw new HotelFlowError('network-error');
        let url: URL;
        try {
            url = new URL(tab.url ?? '');
        }
        catch {
            throw new HotelFlowError('site-changed', 'origin-mismatch');
        }
        if (url.origin !== 'https://www.ihg.com' || url.username || url.password)
            throw new HotelFlowError('site-changed', 'origin-mismatch');
        const reads = await this.lifecycle.inject({ target: { tabId: id, ...(expected ? { documentIds: [expected.documentId] } : {}) }, injectImmediately: true, world: 'ISOLATED', func: ihgAccountDocument, args: [tab.url] }, 2500);
        this.check();
        const row = reads.length === 1 ? reads[0] : undefined;
        if (expected && row?.documentId !== expected.documentId) {
            this.ihgPinStage = 'ihg-document-replacement-repeated';
            return null;
        }
        if (!row?.documentId || !['ready', 'loading'].includes(row.result ?? ''))
            throw new HotelFlowError('site-changed', 'document-discovery');
        // A committed IHG document can remain in readyState=loading while optional
        // resources stream. The pinned account readers already classify incomplete
        // controls/SDK state as pending and the document/URL continuity checks below
        // still prevent accepting evidence across navigation or replacement.
        const current = await hotelBounded(this.api.tabs.get(id), 2000, this.signal);
        this.check();
        if (current.pendingUrl) {
            this.ihgPinStage = 'ihg-pending-navigation';
            return null;
        }
        if (current.url !== tab.url) {
            this.ihgPinStage = 'ihg-same-document-href-churn';
            return null;
        }
        return { documentId: row.documentId, href: tab.url! };
    }
    async ihgRecoveryPin(id: number, expected?: HotelActivationPin): Promise<HotelActivationPin | null> {
        return this.ihgAccountPin(id, expected);
    }
    private async inspectIhg(id: number): Promise<IhgAccountInspection> {
        try {
            let pin = await this.ihgAccountPin(id);
            if (!pin)
                return { state: 'pending', stage: this.ihgPinStage };
            const read = async (target: HotelActivationPin): Promise<IhgAccountInspection> => {
                const reads = await this.lifecycle.inject({ target: { tabId: id, documentIds: [target.documentId] }, injectImmediately: true, world: 'MAIN', func: ihgAccountPage, args: [target.href, 'inspect'] }, 11500);
                this.check();
                const row = reads.length === 1 ? reads[0] : undefined;
                if (row?.documentId !== target.documentId || !validIhgAccountPageResult(row?.result, 'inspect'))
                    throw new HotelFlowError('site-changed', 'document-discovery');
                return row.result as IhgAccountInspection;
            };
            let first: IhgAccountInspection | undefined;
            for (let attempt = 0; attempt < 2 && !first; attempt++) {
                const result = await read(pin);
                const current = await this.ihgAccountPin(id, pin);
                if (!current)
                    return { state: 'pending', stage: this.ihgPinStage };
                if (current.href === pin.href)
                    first = result;
                else
                    pin = current;
            }
            if (!first)
                return { state: 'pending', stage: 'ihg-same-document-href-churn' };
            if (first.state !== 'signed-out')
                return first;
            // A signed-out read counts only if a second read of the same pinned document,
            // 1.5s later, gives the same fixed reason. Terminal refusals keep their
            // meaning; authenticated passes the same post-read continuity pin; pending, a
            // different reason or any document/URL change is uncertain.
            const unconfirmed: IhgAccountInspection = { state: 'pending', stage: 'ihg-signed-out-unconfirmed' };
            await hotelPause(1500, this.signal);
            this.check();
            const before = await this.ihgAccountPin(id, pin);
            if (!before || before.href !== pin.href)
                return unconfirmed;
            const second = await read(pin);
            const after = await this.ihgAccountPin(id, pin);
            if (!after || after.href !== pin.href)
                return unconfirmed;
            // v12: an SDK-only answer also needs the same registered identity both times.
            if (second.state === 'signed-out')
                return second.stage === first.stage && ihgSiteInactiveIdentity(second) === ihgSiteInactiveIdentity(first) ? second : unconfirmed;
            if (second.state === 'pending')
                return unconfirmed;
            return second;
        }
        catch (error) {
            if (error instanceof HotelFlowError)
                throw error;
            return { state: 'pending', stage: 'scripting-failure' };
        }
    }
    // One pinned `ihgAccountPage(href,'login')` injection: it clicks at most the one
    // observed native Sign In control. With `expected`, only that document is used.
    // `beforeDispatch` runs immediately before the injection is dispatched.
    private async ihgLoginOnce(id: number, expected?: HotelActivationPin, beforeDispatch?: () => void): Promise<{
        pin: HotelActivationPin;
        result: IhgAccountPageResult;
    }> {
        const pin = await this.ihgAccountPin(id, expected);
        if (!pin || expected && (pin.documentId !== expected.documentId || pin.href !== expected.href))
            throw new HotelFlowError('site-changed', 'document-changing');
        beforeDispatch?.();
        const reads = await this.lifecycle.inject({ target: { tabId: id, documentIds: [pin.documentId] }, injectImmediately: true, world: 'ISOLATED', func: ihgAccountPage, args: [pin.href, 'login'] }, 3500);
        this.check();
        const row = reads.length === 1 ? reads[0] : undefined;
        if (row?.documentId !== pin.documentId || !validIhgAccountPageResult(row?.result, 'login'))
            throw new HotelFlowError('site-changed', 'document-discovery');
        return { pin, result: row.result as IhgAccountPageResult };
    }
    private async openIhgLogin(id: number): Promise<void> {
        const { pin, result } = await this.ihgLoginOnce(id);
        if (result.state === 'login-opened')
            return; // Site-directed navigation may replace this document.
        if (!await this.ihgAccountPin(id, pin))
            throw new HotelFlowError('site-changed', 'document-changing');
        if (result.state === 'login-ready')
            return;
        const inspection = result as IhgAccountInspection;
        throw new HotelFlowError(inspection.state === 'access-denied' ? 'access-denied' : 'site-changed', 'stage' in inspection ? inspection.stage : undefined);
    }
    // Developer IHG site-session activation: the same single native Sign In
    // injection on the caller's pinned document, returning the validated reply.
    async ihgSignIn(id: number, pin: HotelActivationPin, beforeDispatch: () => void): Promise<IhgAccountPageResult> {
        this.check();
        if (!this.lifecycle.owns(id))
            throw new HotelFlowError('site-changed');
        return (await this.ihgLoginOnce(id, pin, beforeDispatch)).result;
    }
}
