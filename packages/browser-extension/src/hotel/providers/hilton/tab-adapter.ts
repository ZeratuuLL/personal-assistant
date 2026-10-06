import { HotelFlowError, hotelBounded, hotelPause, type HotelBrowserApi, type HotelTab } from '../../runtime.js';
import { OwnedHotelTabs } from '../../owned-tabs.js';
import { hiltonNativeAccount, hiltonNativeConfig, type HiltonNativeResult } from './account-page.js';
import { hiltonDocument, hiltonDocumentComplete, hiltonPage, hiltonLoginShape, type HiltonInspection, type HiltonLoginShapeEvidence } from './account-page.js';
import { hotelAccountStages } from '../../protocol.js';
import type { HotelAccountStage, HiltonLoginObservation, HiltonLoginObservationRow, HiltonLoginGap } from '../../protocol.js';
export const hiltonLoginURL = 'https://www.hilton.com/en/hilton-honors/login/';
// Account checks start on Hilton's authenticated account application. A signed-
// out visit may redirect to hiltonLoginURL; deliberate login and recovery keep
// using that separate fixed URL.
export const hiltonHomeURL = 'https://www.hilton.com/en/hilton-honors/guest/my-account/';
let hiltonStabilityAlarmSequence = 0;
export async function hiltonStabilityPause(api: HotelBrowserApi, ms: number, signal: AbortSignal): Promise<void> {
    const alarms = api.alarms;
    if (!alarms)
        return hotelPause(ms, signal);
    const name = `hotel-hilton-stability-${Date.now()}-${++hiltonStabilityAlarmSequence}`;
    let wake = () => { }, timer: ReturnType<typeof setTimeout> | undefined, scheduled = false;
    const fired = new Promise<void>(resolve => { wake = resolve; });
    const listener = (alarm: {
        name: string;
    }) => {
        if (alarm.name === name)
            wake();
    };
    alarms.onAlarm.addListener(listener);
    try {
        await alarms.create(name, { when: Date.now() + ms });
        scheduled = true;
        await hotelBounded(Promise.race([fired, new Promise<void>(resolve => { timer = setTimeout(resolve, ms); })]), ms + 1000, signal);
    }
    finally {
        clearTimeout(timer);
        alarms.onAlarm.removeListener(listener);
        if (scheduled)
            await alarms.clear(name);
    }
}
export class HiltonTabAdapter {
    readonly entrySource = 'hilton' as const;
    private readonly lifecycle: OwnedHotelTabs;
    private get windowId() { return this.lifecycle.windowId; }
    check(): void { this.lifecycle.check(); }
    initialize() { return this.lifecycle.initialize(); }
    show(id: number) { return this.lifecycle.show(id); }
    private openOwnedBlank() { return this.lifecycle.openBlank(); }
    private closeOwned(id: number) { return this.lifecycle.closeOwned(id); }
    private readonly nativeDocuments = new Set<string>();
    private humanNativeChecks = 0;
    private readonly loginRows: HiltonLoginObservationRow[] = [];
    private loginTraceTruncated = false;
    private loginDocument: string | undefined;
    private loginEpoch = 0;
    private loginObservedAt = 0;
    constructor(readonly api: HotelBrowserApi, readonly signal: AbortSignal) {
        this.lifecycle = new OwnedHotelTabs(api, signal, 'https://www.hilton.com/*');
    }
    close(timeoutMs = 10000) { return this.lifecycle.close(timeoutMs); }
    private waitForHiltonUpdate(id: number, after: number, ms: number) { return this.lifecycle.waitForUpdate(id, after, ms); }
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
        this.check();
        if (!this.lifecycle.owns(id))
            throw new HotelFlowError('site-changed');
        if (kind === 'login') {
            const tab = await hotelBounded(this.api.tabs.get(id), 2000, this.signal);
            this.check();
            let current: URL | undefined;
            try {
                current = new URL(tab.url ?? '');
            }
            catch { }
            // Preserve the loaded form and any website-selected forward destination.
            if (!tab.pendingUrl && current?.origin === 'https://www.hilton.com' && current.pathname === '/en/hilton-honors/login/')
                return;
        }
        await hotelBounded(this.api.tabs.update(id, { url: kind === 'home' ? hiltonHomeURL : kind === 'login' ? hiltonLoginURL : 'https://www.hilton.com/en/locations/usa/florida/miami/' }), 5000, this.signal);
    }
    private observeHiltonLogin(documentId: string, evidence: HiltonLoginShapeEvidence): void {
        if (this.entrySource !== 'hilton')
            return;
        const now = Date.now(), first = this.loginRows.length === 0, replacement = this.loginDocument !== undefined && this.loginDocument !== documentId;
        if (this.loginDocument === undefined || replacement) {
            this.loginEpoch++;
            this.loginDocument = documentId;
        }
        const transition = first ? 'initial' : replacement ? 'replacement' : 'same-document';
        const elapsed = first ? 0 : Math.max(0, now - this.loginObservedAt);
        const gap: HiltonLoginGap = first ? 'initial' : elapsed < 1000 ? 'lt1s' : elapsed < 5000 ? 'lt5s' : 'gte5s';
        const row: HiltonLoginObservationRow = { epoch: this.loginEpoch, transition, shape: evidence.shape, submit: evidence.submit, settled: evidence.settled, gap };
        const previous = this.loginRows.at(-1);
        if (previous && previous.epoch === row.epoch && previous.shape === row.shape && previous.submit === row.submit && previous.settled === row.settled)
            return;
        if (this.loginRows.length >= 12) {
            this.loginTraceTruncated = true;
            return;
        }
        this.loginRows.push(row);
        this.loginObservedAt = now;
    }
    get loginObservation(): HiltonLoginObservation { return { version: 1, rows: this.loginRows.map(row => ({ ...row })), truncated: this.loginTraceTruncated }; }
    async inspect(id: number, options: {
        human?: boolean;
    } = {}): Promise<HiltonInspection> {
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
        if (tab.pendingUrl || tab.url === 'about:blank' || (!tab.url && tab.status !== 'complete'))
            return { state: 'pending', stage: 'document-changing' };
        if (tab.url?.startsWith('chrome-error:'))
            throw new HotelFlowError('network-error');
        let origin = '';
        try {
            origin = new URL(tab.url ?? '').origin;
        }
        catch { }
        if (origin !== 'https://www.hilton.com')
            throw new HotelFlowError('site-changed', 'origin-mismatch');
        let nativeAttempted = false;
        const changed = (): HiltonInspection => nativeAttempted && !options.human ? { state: 'site-changed', stage: 'native-session-changed' } : { state: 'pending', stage: 'document-changing' };
        try {
            const discovery = await this.lifecycle.inject({ target: { tabId: id }, injectImmediately: true, world: 'ISOLATED', func: hiltonDocument, args: [] }, 2500);
            const document = discovery.length === 1 ? discovery[0] : undefined;
            if (!document?.documentId || !['ready', 'loading'].includes(document.result ?? ''))
                throw new HotelFlowError('site-changed', 'document-discovery');
            const documentId = document.documentId;
            if (document.result === 'loading')
                return { state: 'pending', stage: 'document-changing' };
            this.check();
            const current = await hotelBounded(this.api.tabs.get(id), 2000, this.signal);
            this.check();
            if (current.pendingUrl || current.url !== tab.url)
                return { state: 'pending', stage: 'document-changing' };
            const results = await this.lifecycle.inject({ target: { tabId: id, documentIds: [documentId] }, injectImmediately: true, world: 'MAIN', func: hiltonPage, args: [] }, 4500);
            this.check();
            if (results.length !== 1 || results[0]?.documentId !== documentId || !results[0].result)
                throw new HotelFlowError('site-changed', 'document-discovery');
            let inspection = results[0].result;
            if (inspection.state === 'pending' && ['sdk-missing', 'sdk-missing-login-app', 'sdk-missing-login-page', 'sdk-missing-app-shell'].includes(inspection.stage)) {
                const sdkInspection = inspection;
                const native = await this.nativeInspect(id, documentId, inspection, options.human === true);
                nativeAttempted = native.attempted;
                // Absence of JS-readable metadata is not positive signed-out evidence. Keep
                // the finite SDK stage so callers stop as unknown instead of authorizing
                // Keychain access or a visible human-login fallback.
                inspection = !native.attempted && native.inspection.state === 'pending' && native.inspection.stage === 'native-session-missing' ? sdkInspection : native.inspection;
                if (!['pending', 'signed-out', 'authenticated'].includes(inspection.state))
                    return inspection;
            }
            if (inspection.state === 'pending' && inspection.stage === 'sdk-missing-login-app') {
                const sample = async (): Promise<HiltonInspection | {
                    state: 'eligible';
                    shape: 'identifier-only' | 'combined' | 'password-only';
                }> => {
                    this.check();
                    const current = await hotelBounded(this.api.tabs.get(id), 2000, this.signal);
                    this.check();
                    if (current.pendingUrl || current.url !== tab.url)
                        return { state: 'pending', stage: 'document-changing' };
                    const guard = await this.lifecycle.inject({ target: { tabId: id, documentIds: [documentId] }, injectImmediately: true, world: 'ISOLATED', func: hiltonDocument, args: [] }, 2500);
                    if (guard.length !== 1 || guard[0]?.documentId !== documentId || guard[0].result !== 'ready')
                        return { state: 'pending', stage: 'document-changing' };
                    const [accountRows, evidenceRows] = await Promise.all([
                        this.lifecycle.inject({ target: { tabId: id, documentIds: [documentId] }, injectImmediately: true, world: 'MAIN', func: hiltonPage, args: [] }, 4500),
                        this.lifecycle.inject({ target: { tabId: id, documentIds: [documentId] }, injectImmediately: true, world: 'MAIN', func: hiltonLoginShape, args: [] }, 2500)
                    ]);
                    const account = accountRows.length === 1 && accountRows[0]?.documentId === documentId ? accountRows[0].result : undefined;
                    const evidence = evidenceRows.length === 1 && evidenceRows[0]?.documentId === documentId ? evidenceRows[0].result : undefined;
                    if (!account || !evidence)
                        return { state: 'pending', stage: 'document-changing' };
                    this.observeHiltonLogin(documentId, evidence);
                    if (evidence.shape === 'access-denied')
                        return { state: 'access-denied' };
                    if (evidence.shape === 'challenge')
                        return { state: 'challenge', stage: 'sdk-missing-login-challenge' };
                    if (account.state !== 'pending' || account.stage !== 'sdk-missing-login-app')
                        return account;
                    const shape = evidence.shape;
                    return evidence.settled && (shape === 'identifier-only' || shape === 'combined' || shape === 'password-only') ? { state: 'eligible', shape } : { state: 'pending', stage: 'sdk-missing-login-app' };
                };
                // The first counted sample is deliberately delayed from the initial pin;
                // the second must remain the same complete document and URL.
                await hiltonStabilityPause(this.api, 3000, this.signal);
                const first = await sample();
                if (first.state !== 'eligible')
                    return first;
                await hiltonStabilityPause(this.api, 1500, this.signal);
                const second = await sample();
                if (second.state !== 'eligible')
                    return second;
                if (second.shape !== first.shape)
                    return { state: 'pending', stage: 'sdk-missing-login-app' };
                inspection = { state: 'signed-out', stage: second.shape === 'identifier-only' ? 'sdk-missing-stable-identifier-form' : second.shape === 'password-only' ? 'sdk-missing-stable-password-form' : 'sdk-missing-stable-login-form' };
            }
            // SDK `false` with visible sign-in evidence (a header "Sign In" may render
            // before the SDK settles) is signed-out only after two further samples, 1.5 s
            // and then 3 s later, each of the same committed URL and the same complete
            // document reading the same branch. An authenticated sample becomes the
            // inspection; uncertain samples retain a finite reason (nothing carries over).
            // Either way the final URL/document check below still runs.
            if (inspection.state === 'signed-out' && (inspection.stage === 'sdk-false-password-field' || inspection.stage === 'sdk-false-signin-control')) {
                const branch = inspection.stage;
                const pending = (stage: HotelAccountStage): HiltonInspection => ({ state: 'pending', stage });
                const sample = async (): Promise<HiltonInspection> => {
                    this.check();
                    const current = await hotelBounded(this.api.tabs.get(id), 2000, this.signal);
                    this.check();
                    if (current.pendingUrl || current.url !== tab.url)
                        return pending('document-changing');
                    const guard = await this.lifecycle.inject({ target: { tabId: id, documentIds: [documentId] }, injectImmediately: true, world: 'ISOLATED', func: hiltonDocument, args: [] }, 2500);
                    if (guard.length !== 1 || !guard[0]?.documentId)
                        return pending('document-discovery');
                    if (guard[0].documentId !== documentId || guard[0].result === 'loading')
                        return pending('document-changing');
                    if (guard[0].result !== 'ready')
                        return pending('document-discovery');
                    const complete = await this.lifecycle.inject({ target: { tabId: id, documentIds: [documentId] }, injectImmediately: true, world: 'ISOLATED', func: hiltonDocumentComplete, args: [] }, 2500);
                    if (complete.length !== 1 || complete[0]?.documentId !== documentId)
                        return pending('document-discovery');
                    if (complete[0].result === 'incomplete')
                        return pending('sdk-false-document-incomplete');
                    if (complete[0].result !== 'complete')
                        return pending('document-discovery');
                    const rows = await this.lifecycle.inject({ target: { tabId: id, documentIds: [documentId] }, injectImmediately: true, world: 'MAIN', func: hiltonPage, args: [] }, 4500);
                    this.check();
                    const next = rows.length === 1 && rows[0]?.documentId === documentId ? rows[0].result : undefined;
                    if (!next || !['pending', 'signed-out', 'authenticated', 'challenge', 'access-denied', 'site-changed', 'network-error'].includes(next.state))
                        return pending('document-discovery');
                    if (next.state !== 'authenticated' && next.stage !== undefined && !hotelAccountStages.includes(next.stage))
                        return pending('document-discovery');
                    if (next.state === 'pending' && !hotelAccountStages.includes(next.stage))
                        return pending('document-discovery');
                    return next;
                };
                let stable = true;
                for (const delay of [1500, 3000]) {
                    await hiltonStabilityPause(this.api, delay, this.signal);
                    const next = await sample();
                    if (next.state !== 'signed-out') {
                        inspection = next;
                        stable = false;
                        break;
                    }
                    if (next.stage !== branch) {
                        inspection = pending('sdk-false-branch-changed');
                        stable = false;
                        break;
                    }
                }
                if (stable)
                    inspection = { state: 'signed-out', stage: branch === 'sdk-false-password-field' ? 'sdk-false-stable-password-field' : 'sdk-false-stable-signin-control' };
            }
            const after = await hotelBounded(this.api.tabs.get(id), 2000, this.signal);
            this.check();
            if (after.pendingUrl || after.url !== tab.url)
                return changed();
            // Re-probe the document ID: a same-URL reload can also invalidate the result.
            const final = await this.lifecycle.inject({ target: { tabId: id, documentIds: [documentId] }, injectImmediately: true, world: 'ISOLATED', func: hiltonDocument, args: [] }, 2500);
            if (final.length !== 1 || final[0]?.documentId !== documentId || final[0].result !== 'ready')
                return changed();
            return inspection;
        }
        catch (error) {
            if (error instanceof HotelFlowError)
                throw error;
            if (nativeAttempted)
                return { state: 'network-error', stage: 'native-request-failed' };
            // A lost document during human navigation is retried with a fresh origin/ID.
            return { state: 'pending', stage: 'scripting-failure' };
        }
    }
    private async nativeInspect(id: number, documentId: string, original: HiltonInspection, human: boolean): Promise<HiltonNativeResult> {
        const passive = (inspection: HiltonInspection): HiltonNativeResult => ({ inspection, attempted: false });
        if (human && this.nativeDocuments.has(documentId))
            return passive({ state: 'pending', stage: 'native-awaiting-login' });
        if (human && this.humanNativeChecks >= 2)
            return passive({ state: 'pending', stage: 'native-human-check-limit' });
        const config = await this.lifecycle.inject({ target: { tabId: id, documentIds: [documentId] }, injectImmediately: true, world: 'MAIN', func: hiltonNativeConfig, args: [] }, 2500);
        this.check();
        const configuration = config.length === 1 ? config[0] : undefined;
        if (configuration?.documentId !== documentId)
            throw new HotelFlowError('site-changed', 'document-discovery');
        if (configuration.result === 'pending')
            return passive({ state: 'pending', stage: 'native-config-pending' });
        if (configuration.result === 'unsupported')
            return passive(human ? original : { state: 'site-changed', stage: 'native-config-unsupported' });
        if (configuration.result !== 'auth' && configuration.result !== 'guests' && configuration.result !== 'search')
            throw new HotelFlowError('site-changed', 'document-discovery');
        let read: {
            result?: HiltonNativeResult;
            documentId?: string;
        }[];
        try {
            read = await this.lifecycle.inject({ target: { tabId: id, documentIds: [documentId] }, injectImmediately: true, world: 'ISOLATED', func: hiltonNativeAccount, args: [configuration.result] }, 18000);
        }
        catch (error) {
            // The request may already have reached Hilton. Never replay an unknown result.
            if (error instanceof HotelFlowError) {
                if (error.reason === 'timeout')
                    throw new HotelFlowError('timeout', 'native-request-failed');
                throw error;
            }
            throw new HotelFlowError('network-error', 'native-request-failed');
        }
        this.check();
        const response = read.length === 1 ? read[0] : undefined;
        if (response?.documentId !== documentId || !response.result || typeof response.result.attempted !== 'boolean')
            throw new HotelFlowError('site-changed', 'document-discovery');
        if (response.result.attempted) {
            this.nativeDocuments.add(documentId);
            if (human)
                this.humanNativeChecks++;
        }
        return response.result;
    }
    // Observation-only document pinning; no generic script/navigation primitive.
    async searchDocument(id: number, expected?: string): Promise<string> {
        this.check();
        if (!this.lifecycle.owns(id))
            throw new HotelFlowError('site-changed');
        const tab = await hotelBounded(this.api.tabs.get(id), 2000, this.signal);
        this.check();
        let url: URL;
        try {
            url = new URL(tab.url ?? '');
        }
        catch {
            throw new HotelFlowError('site-changed');
        }
        if (tab.pendingUrl || url.origin !== 'https://www.hilton.com' || !['/en/locations/usa/florida/miami/', '/en/search/'].includes(url.pathname))
            throw new HotelFlowError('site-changed');
        const found = await this.lifecycle.inject({ target: { tabId: id, ...(expected ? { documentIds: [expected] } : {}) }, injectImmediately: true, world: 'ISOLATED', func: hiltonDocument, args: [] }, 2500);
        this.check();
        if (found.length !== 1 || !found[0]?.documentId || found[0].result !== 'ready' || expected && found[0].documentId !== expected)
            throw new HotelFlowError('site-changed');
        return found[0].documentId;
    }
    // Fixed recovery pin: only owned top-level Hilton documents, with a stricter
    // login-path requirement whenever credentials or the login observer are used.
    async recoveryDocument(id: number, expected?: string, login = true): Promise<string | null> {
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
        if (tab.pendingUrl || tab.url === 'about:blank' || !tab.url && tab.status !== 'complete')
            return null;
        if (tab.url?.startsWith('chrome-error:'))
            throw new HotelFlowError('network-error');
        let url: URL;
        try {
            url = new URL(tab.url ?? '');
        }
        catch {
            throw new HotelFlowError('site-changed');
        }
        if (url.origin !== 'https://www.hilton.com' || url.username || url.password)
            throw new HotelFlowError('site-changed', 'origin-mismatch');
        if (login && url.pathname !== '/en/hilton-honors/login/')
            throw new HotelFlowError('site-changed');
        let found: {
            documentId?: string;
            result?: ReturnType<typeof hiltonDocument>;
        }[];
        try {
            found = await this.lifecycle.inject({ target: { tabId: id, ...(expected ? { documentIds: [expected] } : {}) }, injectImmediately: true, world: 'ISOLATED', func: hiltonDocument, args: [] }, 2500);
        }
        catch (error) {
            if (error instanceof HotelFlowError)
                throw error;
            // Chrome rejects a documentIds injection when that exact committed document
            // has just been replaced. Normalize only a pinned read so callers can
            // rediscover the owned tab without treating the native error as success.
            if (expected)
                throw new HotelFlowError('site-changed', 'document-discovery');
            throw error;
        }
        this.check();
        const document = found.length === 1 ? found[0] : undefined;
        if (!document?.documentId || expected && expected !== document.documentId || !['ready', 'loading'].includes(document.result ?? ''))
            throw new HotelFlowError('site-changed', 'document-discovery');
        if (document.result === 'loading')
            return null;
        const after = await hotelBounded(this.api.tabs.get(id), 2000, this.signal);
        this.check();
        return !after.pendingUrl && after.url === tab.url ? document.documentId : null;
    }
    async freshRecoveryDocument(id: number, previous: string, settlementDeadline: number, deadline: number): Promise<{
        documentId: string;
        natural: boolean;
    }> {
        // The response observer runs before Hilton receives the original response.
        // Let the already-armed tab listener wake this loop while Hilton consumes it.
        // A wake never proves navigation; only a different committed document ID does.
        let revision = this.lifecycle.revision(id);
        const candidate = async (): Promise<string | null> => {
            try {
                return await this.recoveryDocument(id, undefined, false);
            }
            catch (error) {
                // A commit can briefly make an otherwise trusted document unavailable to
                // scripting. Neither that nor a cross-origin intermediate is evidence;
                // keep observing within the existing deadline.
                if (!(error instanceof HotelFlowError) || error.reason === 'site-changed' && (error.stage === 'origin-mismatch' || error.stage === 'document-discovery'))
                    return null;
                throw error;
            }
        };
        while (Date.now() < settlementDeadline) {
            const natural = await candidate();
            if (natural && natural !== previous)
                return { documentId: natural, natural: true };
            const remaining = settlementDeadline - Date.now();
            if (remaining <= 0)
                break;
            revision = await this.waitForHiltonUpdate(id, revision, Math.min(150, remaining));
        }
        // Cross-origin or unchanged documents never authorize success. Return to the
        // fixed Hilton origin and witness a distinct committed document before proof.
        const current = await candidate();
        if (current && current !== previous)
            return { documentId: current, natural: true };
        if (Date.now() >= deadline)
            throw new HotelFlowError('timeout');
        await hotelBounded(this.api.tabs.update(id, { url: hiltonLoginURL }), Math.min(5000, deadline - Date.now()), this.signal);
        while (Date.now() < deadline) {
            const fresh = await candidate();
            if (fresh && fresh !== previous && fresh !== current)
                return { documentId: fresh, natural: false };
            const remaining = deadline - Date.now();
            if (remaining <= 0)
                break;
            revision = await this.waitForHiltonUpdate(id, revision, Math.min(150, remaining));
        }
        throw new HotelFlowError('timeout');
    }
}
