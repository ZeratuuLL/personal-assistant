/** The extension side of browser-primitives (g0-contract.md): one executor per source lane per
 * authenticated session. It enforces the grant model, the lane's accepted policy, the reply
 * bounds and the effect fence, and runs the fixed generic page functions. It holds no source
 * knowledge. Lanes share nothing but the Chrome API: each executor has its own grants, queues,
 * handles, observers, action journal, events and cleanup, so one lane's stall or disconnect
 * never holds another.
 *
 * F1 (flight transport) and H1 (connector) construct it after their handshake and route
 * `primitive` frames to `execute`; K calls `fillPrepared` with an unsealed secret. */
import {commandActs, errorCodes, frameBytes, parseCommand, primitiveLimits, commandNames,
    type CommandFrame, type CommandName, type Effect, type ExtensionAdmissionEvent, type HiddenSummary, type PrimitiveErrorCode, type PrimitiveEvent, type ReplyFrame, type ReplyMeta, type VisibilityState} from './wire.js';
import {deniedHeaderName, isVerifiedPolicy, pathMatches, sha256Hex, type ObserveRule, type RequestRule, type VerifiedPolicy} from './policy.js';
import {isAuthenticated, type AuthenticatedSession} from './handshake.js';
import {admitCommand, documentOriginAllowed, grantClasses, originOf, pageValueAllowed, type BoundDocument, type Grant, type OwnedObserver, type OwnedTab} from './grant.js';
import {runCredentialFill, type FillRequest, type FillResult, type SuppressionStore} from './credential.js';
import {HiddenLives} from './hidden-life.js';
import {primitivePage, type PageReply} from './page.js';
import {primitiveMain, type MainReply} from './main-page.js';
import {attributeRefused, type Action, type BatchStep, type FieldEvent, type FormMethod} from './wire.js';

type Listener<A extends unknown[]> = {addListener(l: (...args: A) => void): void; removeListener(l: (...args: A) => void): void};
export interface PrimitiveChromeTab {id?: number; windowId?: number; openerTabId?: number; url?: string; pendingUrl?: string; status?: string; active?: boolean; frozen?: boolean; discarded?: boolean}
export interface PrimitiveChrome {
    tabs: {
        create(options: {windowId?: number; url: string; active: false}): Promise<PrimitiveChromeTab>;
        update(id: number, options: {url?: string; active?: boolean}): Promise<unknown>;
        get(id: number): Promise<PrimitiveChromeTab>;
        remove(id: number): Promise<void>;
        onUpdated?: Listener<[number, {url?: string; status?: string}, PrimitiveChromeTab]>;
        onRemoved?: Listener<[number, unknown]>;
        onActivated?: Listener<[{tabId: number; windowId?: number}]>;
        /** (addedTabId, removedTabId); F1 passes its shared hub event. */
        onReplaced?: Listener<[number, number]>;
        /** Child-tab ancestry: a created tab's `openerTabId`. */
        onCreated?: Listener<[PrimitiveChromeTab]>;
    };
    windows: {
        create(options: {url: string; focused: false; type: 'normal'}): Promise<{id?: number; tabs?: PrimitiveChromeTab[]}>;
        getAll(options: {windowTypes: ['normal']}): Promise<{id?: number; type?: string}[]>;
        update(id: number, options: {focused: true}): Promise<unknown>;
    };
    scripting: {executeScript(options: {target: {tabId: number; documentIds?: string[]; frameIds?: number[]}; injectImmediately: true; world: 'ISOLATED' | 'MAIN';
        func: (...args: any[]) => unknown; args: unknown[]}): Promise<{result?: unknown; documentId?: string; frameId?: number}[]>};
    /** Focus emulation; without it an emulated tab is refused. */
    debugger?: {
        attach(target: {tabId: number}, version: '1.3'): Promise<void>;
        sendCommand(target: {tabId: number}, method: 'Emulation.setFocusEmulationEnabled', params: {enabled: true}): Promise<unknown>;
        detach(target: {tabId: number}): Promise<void>;
        onDetach: Listener<[{tabId?: number}, string]>;
    };
}
/** H1's lease-transfer store (R8), injected. It binds a retained tab to the installation, the
 * saved profile and the retaining lease; it owns single ownership, fencing of the old lease until
 * it settles, and provenance records. The executor checks the tab itself on adopt. */
export interface LeaseStore {
    retain(request: {lane: string; purpose: string; profile: string; installation: string; epoch: string; session: string; grant: string;
        chromeTabId: number; windowId?: number; documentId: string; origin: string}): Promise<{resource: string} | {refused: string}>;
    adopt(request: {lane: string; purpose: string; profile: string; installation: string; epoch: string; session: string; grant: string; resource: string}):
        Promise<{chromeTabId: number; windowId?: number; documentId: string; origin: string} | {refused: string}>;
}
export type ExecutorFrame = {type: 'event'; event: PrimitiveEvent} | {type: 'admission'; event: ExtensionAdmissionEvent};
export interface ExecutorOptions {
    chrome: PrimitiveChrome; session: AuthenticatedSession; policy: VerifiedPolicy; suppression: SuppressionStore;
    /** The transport's encoded frame bound minus its envelope allowance. */
    maxReplyBytes: number;
    /** Pushes an event or admission frame; `false` when it could not be delivered. */
    emit(frame: ExecutorFrame): boolean | void;
    /** W1's placement implementation; the default creates an inactive tab or an unfocused window.
     * `existingOnly` (emulated tabs): undefined, and nothing created, when no window can hold it. */
    openTab?(placement: 'inactive-tab' | 'own-window', url: string, existingOnly?: boolean): Promise<{tabId: number; windowId?: number; ownWindow: boolean; active?: boolean} | undefined>;
    now?(): number; newId?(): string;
    /** H1's lease store; without it `tab.retain` and `tab.adopt` are refused. */
    leases?: LeaseStore;
    /** Test seam: the functions handed to executeScript (default: the packaged page functions). */
    pages?: {isolated: (...args: any[]) => unknown; main: (...args: any[]) => unknown};
}
export interface PrimitiveExecutor {
    readonly lane: string;
    execute(frame: unknown): Promise<ReplyFrame>;
    fillPrepared(request: FillRequest): Promise<FillResult>;
    dispose(): Promise<void>;
}

/** Bound on the tab.state visibility read. */
const visibilityProbeMs = 1000;
class Refusal extends Error { constructor(readonly code: PrimitiveErrorCode, readonly effect?: Effect) { super(code); } }
/** Which lane minted a grant ID, for the `wrong-lane` answer only. */
const grantLanes = new Map<string, string>();
const randomId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('');
const isId = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{32}$/.test(value);
const knownCode = (code: unknown): PrimitiveErrorCode => typeof code === 'string' && (errorCodes as readonly string[]).includes(code) ? code as PrimitiveErrorCode : 'internal-error';
/** Sets `meta.bytes` to the encoded size of the whole frame, that field included. */
function sizeFrame(frame: ReplyFrame): void {
    frame.meta.bytes = 0;
    for (let i = 0; i < 3; i++) { const bytes = frameBytes(frame); if (bytes === frame.meta.bytes) return; frame.meta.bytes = bytes; }
}
interface Step {grant: Grant; frame: CommandFrame; acts: boolean; dispatched: boolean; deadline: number}

export function createPrimitiveExecutor(options: ExecutorOptions): PrimitiveExecutor {
    if (!isAuthenticated(options.session) || !isVerifiedPolicy(options.policy) || options.policy.session !== options.session) throw new Error('unauthenticated executor');
    const {chrome, session, policy} = options;
    const lane = session.lane;
    const now = options.now ?? Date.now, newId = options.newId ?? randomId;
    const pages = options.pages ?? {isolated: primitivePage, main: primitiveMain};
    const grants = new Map<string, Grant>();
    const byChrome = new Map<number, {grant: Grant; tab: OwnedTab}>();
    const actions = new Set<string>();
    const timers = new Map<string, ReturnType<typeof setTimeout>>();
    let disposed = false;
    /** Body bytes a reply may carry: the reply bound minus room for record and frame metadata. */
    const chunkBytes = Math.max(0, options.maxReplyBytes - 8192 - primitiveLimits.recordsPerObserver * 512);

    const emit = (frame: ExecutorFrame): boolean => { try { return options.emit(frame) !== false; } catch { return false; } };
    const admission = (event: ExtensionAdmissionEvent) => { emit({type: 'admission', event}); };
    const pushEvent = (grant: Grant, event: Omit<PrimitiveEvent, 'grant' | 'dropped'>) => {
        if (emit({type: 'event', event: {...event, grant: grant.id, dropped: grant.dropped}})) grant.dropped = 0; else grant.dropped++;
    };
    /** Documents of a tab that navigated, was replaced or closed: later use is `document-changed`. */
    const retireTab = (grant: Grant, tab: OwnedTab) => {
        for (const [handle, doc] of grant.documents) if (doc.tab === tab) { grant.documents.delete(handle); grant.retired.add(handle); }
        while (grant.retired.size > 4096) grant.retired.delete(grant.retired.values().next().value!);
    };
    /** Tabs opened by an owned tab of a live grant, keyed by Chrome tab id; only the random `child`
     * token and the opener's handle ever leave the executor. */
    const children = new Map<number, {child: string; grant: Grant; opener: OwnedTab}>();
    const lives = new HiddenLives();
    /** Tabs holding this executor's debugger session after their first navigation. */
    const emulated = new Set<OwnedTab>();
    /** Every tab created for emulation, from before the debugger is attached. Only a removal Chrome
     * confirmed or reported (`onRemoved`) closes one. */
    const hiddenTabs = new WeakSet<OwnedTab>();
    /** Ends a tab's debugger session early; it is never attached again. */
    const detach = (tab: OwnedTab) => {
        emulated.delete(tab); lives.detached(tab.chromeId);
        void chrome.debugger!.detach({tabId: tab.chromeId}).catch(() => {});
    };
    /** Ends the debugger session, if there still is one, of an emulated tab that could not be removed. */
    const endSession = async (tab: OwnedTab) => {
        emulated.delete(tab);
        await chrome.debugger!.detach({tabId: tab.chromeId}).then(() => lives.detached(tab.chromeId), () => {});
    };
    const onDetach = (source: {tabId?: number}, reason: string) => {
        if (source.tabId === undefined || reason === 'target_closed') return;
        lives.detached(source.tabId);
        const entry = byChrome.get(source.tabId); if (entry) emulated.delete(entry.tab);
    };
    const onCreated = (value: PrimitiveChromeTab) => {
        lives.opened(value);
        const id = value.id, opener = value.openerTabId === undefined ? undefined : byChrome.get(value.openerTabId);
        if (!Number.isSafeInteger(id) || !opener || opener.grant.closed || opener.tab.state !== 'open' || byChrome.has(id!) || children.has(id!)) return;
        const entry = {child: newId(), grant: opener.grant, opener: opener.tab};
        children.set(id!, entry);
        pushEvent(entry.grant, {kind: 'child-created', lane, child: entry.child, tab: entry.opener.handle});
    };
    const onUpdated = (id: number, change: {url?: string; status?: string}, value: PrimitiveChromeTab) => {
        const entry = byChrome.get(id);
        // The debugger stays only on the lane's own pages; Chrome gives no URL for a site this extension may not read.
        if (entry && emulated.has(entry.tab) && !value.pendingUrl && !(value.url && documentOriginAllowed(policy, value.url))) detach(entry.tab);
        if (!entry || entry.grant.closed || (!change.url && !change.status)) return;
        if (change.url) retireTab(entry.grant, entry.tab);
        pushEvent(entry.grant, {kind: 'tab.updated', tab: entry.tab.handle, ...change.status ? {status: change.status === 'loading' || change.status === 'complete' ? change.status : 'other'} : {}, urlChanged: !!change.url});
    };
    const onRemoved = (id: number) => {
        lives.removed(id);
        const child = children.get(id);
        if (child) { children.delete(id); if (!child.grant.closed) pushEvent(child.grant, {kind: 'child-removed', lane, child: child.child, tab: child.opener.handle}); }
        const entry = byChrome.get(id); if (!entry) return;
        entry.tab.state = 'closed'; byChrome.delete(id);
        retireTab(entry.grant, entry.tab);
        if (!entry.grant.closed) pushEvent(entry.grant, {kind: 'tab.removed', tab: entry.tab.handle});
    };
    const onActivated = (info: {tabId: number}) => { lives.activated(info.tabId); const entry = byChrome.get(info.tabId); if (entry && !entry.grant.closed) pushEvent(entry.grant, {kind: 'tab.activated', tab: entry.tab.handle}); };
    /** Only a tab this executor owns moves to its replacement; ownership evidence is the executor's own map. */
    const onReplaced = (added: number, removed: number) => {
        lives.replaced(added, removed);
        const child = children.get(removed);
        if (child && !children.has(added)) { children.delete(removed); children.set(added, child); }
        const entry = byChrome.get(removed);
        if (!entry || entry.tab.state === 'closed' || byChrome.has(added)) return;
        byChrome.delete(removed); entry.tab.chromeId = added; byChrome.set(added, entry);
        retireTab(entry.grant, entry.tab);
        if (!entry.grant.closed) pushEvent(entry.grant, {kind: 'tab.replaced', tab: entry.tab.handle});
    };
    chrome.tabs.onUpdated?.addListener(onUpdated); chrome.tabs.onRemoved?.addListener(onRemoved); chrome.tabs.onActivated?.addListener(onActivated);
    chrome.tabs.onReplaced?.addListener(onReplaced);
    chrome.tabs.onCreated?.addListener(onCreated);
    chrome.debugger?.onDetach.addListener(onDetach);

    type Cleanup = {cleanup: 'confirmed' | 'unconfirmed'; hidden?: HiddenSummary};
    /** The running or finished close of each grant that asked for an emulated tab. */
    const closings = new WeakMap<Grant, Promise<Cleanup>>();
    /** A close during another one gets that one's result. A grant with only ordinary tabs keeps no
     * result: its second close is `confirmed` at once. */
    function closeGrant(grant: Grant, outcome: 'completed' | 'cancelled' | 'timeout'): Promise<Cleanup> {
        if (grant.closed) return closings.get(grant) ?? Promise.resolve({cleanup: 'confirmed'});
        const emulates = lives.has(grant.id), closing = endGrant(grant, outcome);
        if (emulates) closings.set(grant, closing);
        return closing;
    }
    async function endGrant(grant: Grant, outcome: 'completed' | 'cancelled' | 'timeout'): Promise<Cleanup> {
        grant.closed = true;
        clearTimeout(timers.get(grant.id)); timers.delete(grant.id);
        // Handoff is judged as the grant ends, before its own cleanup: the opener is still open and
        // was presented to the person. A child whose opener closed, or was never presented, is left open.
        const handedOff = new Set([...children.values()].filter(c => c.grant === grant && c.opener.presented && c.opener.state === 'open').map(c => c.child));
        let confirmed = true;
        for (const tab of grant.tabs.values()) {
            if (tab.state === 'closed') continue;
            try { await chrome.tabs.remove(tab.chromeId); closed(tab); }
            catch { tab.state = 'uncertain'; confirmed = false; if (hiddenTabs.has(tab)) await endSession(tab); }
        }
        if (!lives.allRemoved(grant.id)) confirmed = false;
        const hidden = lives.end(grant.id);
        for (const [id, child] of children) {
            if (child.grant !== grant) continue;
            children.delete(id);
            pushEvent(grant, {kind: 'open-at-grant-end', lane, child: child.child, tab: child.opener.handle, ...handedOff.has(child.child) ? {handoff: true} : {}});
        }
        grant.documents.clear(); grant.observers.clear(); grant.prepared.clear();
        for (const wake of grant.waiters.splice(0)) wake();
        grants.delete(grant.id); grantLanes.delete(grant.id);
        admission({type: 'release', lane, outcome: confirmed ? outcome : 'failed', at: now()});
        return {cleanup: confirmed ? 'confirmed' : 'unconfirmed', ...hidden ? {hidden} : {}};
    }
    const closed = (tab: OwnedTab) => { tab.state = 'closed'; byChrome.delete(tab.chromeId); emulated.delete(tab); lives.removed(tab.chromeId); };
    /** Removes one owned tab; `false` when it may still be open. A failed lookup is enough to call an
     * ordinary tab gone, never an emulated one (`hiddenTabs`); grant close tries that one again. */
    async function removeTab(tab: OwnedTab): Promise<boolean> {
        try { await chrome.tabs.remove(tab.chromeId); }
        catch {
            const gone = hiddenTabs.has(tab) ? tab.state === 'closed' : !await chrome.tabs.get(tab.chromeId).catch(() => undefined);
            if (!gone) { tab.state = 'uncertain'; return false; }
        }
        closed(tab);
        return true;
    }
    /** Turns Chrome's focus emulation on for a new tab still on about:blank. On any failure, or when
     * the command or grant ended meanwhile, the tab is removed, and the debugger session with it. A
     * failed removal still ends the session: the grant may already be closed. */
    async function emulateFocus(step: Step, tab: OwnedTab): Promise<void> {
        const target = {tabId: tab.chromeId}, live = () => { if (step.grant.closed || now() >= step.deadline) throw new Refusal('timeout'); };
        try {
            live(); await chrome.debugger!.attach(target, '1.3');
            live(); await chrome.debugger!.sendCommand(target, 'Emulation.setFocusEmulationEnabled', {enabled: true});
            live();
        } catch {
            const gone = await removeTab(tab);
            if (!gone) await endSession(tab);
            throw new Refusal('internal-error', gone ? 'none' : 'unknown');
        }
    }

    const ownedTab = (grant: Grant, handle: string): OwnedTab => {
        const tab = grant.tabs.get(handle);
        if (!tab) throw new Refusal('stale-handle');
        if (tab.state === 'closed') throw new Refusal('tab-gone');
        return tab;
    };
    const boundDocument = (grant: Grant, handle: string): BoundDocument => {
        const doc = grant.documents.get(handle);
        if (!doc) throw new Refusal(grant.retired.has(handle) ? 'document-changed' : 'stale-handle');
        if (doc.tab.state === 'closed') throw new Refusal('tab-gone');
        return doc;
    };
    const observerOf = (grant: Grant, handle: string): OwnedObserver => {
        const o = grant.observers.get(handle);
        if (!o) throw new Refusal('stale-handle');
        // Records live in their document: a retired document's records are lost (R6).
        if (grant.retired.has(o.document.handle)) throw new Refusal('document-changed');
        return o;
    };
    const ruleData = (rule: ObserveRule | RequestRule, maxBodyBytes = rule.maxBodyBytes) =>
        ({origin: rule.origin, path: rule.path, methods: rule.methods, export: rule.export, maxBodyBytes, ...rule.drop ? {drop: rule.drop} : {}});
    /** The current top-frame document of a tab, through the generic bind probe. */
    async function probeDocument(chromeId: number, origin: string): Promise<{documentId: string; responseStatus: number | null; readyState: 'loading' | 'interactive' | 'complete'; visibilityState: VisibilityState}> {
        let rows: {result?: unknown; documentId?: string}[];
        try { rows = await chrome.scripting.executeScript({target: {tabId: chromeId, frameIds: [0]}, injectImmediately: true, world: 'ISOLATED', func: pages.isolated, args: [{op: 'bind', origin}]}); }
        catch { throw new Refusal('document-changed'); }
        const row = rows[0], reply = row?.result as PageReply | undefined;
        if (rows.length !== 1 || !row || typeof row.documentId !== 'string' || !row.documentId || !reply) throw new Refusal('document-changed');
        if (!reply.ok) throw new Refusal(knownCode(reply.code));
        const result = reply.result as {origin: string; readyState: 'loading' | 'interactive' | 'complete'; responseStatus?: unknown; visibilityState?: unknown};
        if (result.origin !== origin) throw new Refusal('unauthorized-origin');
        const status = typeof result.responseStatus === 'number' && Number.isSafeInteger(result.responseStatus) && result.responseStatus > 0 && result.responseStatus < 1000 ? result.responseStatus : null;
        const visibility = result.visibilityState;
        return {documentId: row.documentId, responseStatus: status, readyState: result.readyState,
            visibilityState: visibility === 'visible' || visibility === 'hidden' || visibility === 'prerender' ? visibility : 'unknown'};
    }
    /** MAIN is never evidence of completeness: anything other than the three labels reads unknown. */
    const coverageOf = (value: unknown) => value === 'missed' || value === 'unobserved' ? value : 'unknown';
    const chromeTab = async (tab: OwnedTab) => { try { return await chrome.tabs.get(tab.chromeId); } catch { if (!hiddenTabs.has(tab)) tab.state = 'closed'; throw new Refusal('tab-gone'); } };
    /** Checks 3 to 6 in the worker, then one injection at exactly the bound document. */
    async function inject(step: Step, doc: BoundDocument, world: 'ISOLATED' | 'MAIN', request: Record<string, unknown>, acting: boolean): Promise<unknown> {
        // No saved password goes into an emulated tab: `fillPrepared` refuses it too.
        if (request.op === 'cred.prepare' && hiddenTabs.has(doc.tab)) throw new Refusal('unauthorized-action', 'none');
        const current = await chromeTab(doc.tab);
        if (current.pendingUrl) throw new Refusal('document-changed');
        if (originOf(current.url) !== doc.origin) throw new Refusal('document-changed');
        if (now() >= Math.min(step.grant.deadline, step.deadline)) throw new Refusal('timeout');
        if (disposed || step.grant.closed) throw new Refusal('epoch-lost');
        if (acting) step.dispatched = true;
        let rows: {result?: unknown; documentId?: string}[];
        try {
            rows = await chrome.scripting.executeScript({target: {tabId: doc.tab.chromeId, documentIds: [doc.chromeDocument]}, injectImmediately: true, world,
                func: world === 'ISOLATED' ? pages.isolated : pages.main, args: [world === 'ISOLATED' ? {...request, origin: doc.origin, scope: step.grant.id + ':' + doc.handle} : request]});
        } catch (error) {
            // Chrome refuses an unknown document before anything runs.
            if (/no document with id/i.test(String((error as {message?: unknown})?.message ?? error))) { if (acting) step.dispatched = false; throw new Refusal('document-changed', 'none'); }
            throw new Refusal('document-changed');
        }
        if (rows.length !== 1 || rows[0]?.documentId !== doc.chromeDocument) throw new Refusal('document-changed');
        const reply = rows[0].result as PageReply | MainReply | undefined;
        if (!reply || typeof reply !== 'object' || typeof reply.ok !== 'boolean') throw new Refusal('internal-error');
        if (!reply.ok) throw new Refusal(knownCode(reply.code), (reply as {effects?: number}).effects ? 'unknown' : acting && reply.code === 'effect-unknown' ? 'unknown' : 'none');
        return reply.result;
    }

    /** A refused name is answered as such, never as an unknown frame (`invalid-input`). */
    const permitted = (action: Action) => { if (action.kind === 'attribute' && attributeRefused(action.name)) throw new Refusal('unauthorized-action', 'none'); };
    const handlers: {[C in Exclude<CommandName, 'grant.open'>]: (step: Step, params: any) => Promise<unknown>} = {
        'grant.close': step => closeGrant(step.grant, 'completed'),
        'tab.create': async (step, p: {url: string; placement: 'inactive-tab' | 'own-window'; focus?: 'emulated'}) => {
            if (!documentOriginAllowed(policy, p.url)) throw new Refusal('unauthorized-origin');
            if ([...step.grant.tabs.values()].filter(t => t.state !== 'closed').length >= primitiveLimits.tabsPerGrant) throw new Refusal('limit');
            const openTab = options.openTab;
            if (p.focus && !(chrome.debugger && openTab)) throw new Refusal('unauthorized-action');
            step.dispatched = true;
            let opened: {tabId: number; windowId?: number; ownWindow: boolean} | undefined;
            if (openTab) {
                opened = p.focus ? await lives.create(step.grant.id, () => openTab(p.placement, 'about:blank', true)) : await openTab(p.placement, p.url);
                if (!opened) throw new Refusal('tab-gone', 'none');
            } else if (p.placement === 'own-window') {
                const window = await chrome.windows.create({url: p.url, focused: false, type: 'normal'});
                const id = window.tabs?.[0]?.id;
                if (!Number.isSafeInteger(id)) throw new Refusal('internal-error');
                opened = {tabId: id!, ...window.id !== undefined ? {windowId: window.id} : {}, ownWindow: true};
            } else {
                const window = (await chrome.windows.getAll({windowTypes: ['normal']})).find(w => w.type === 'normal' && Number.isSafeInteger(w.id));
                if (!window) throw new Refusal('tab-gone', 'none');
                const tab = await chrome.tabs.create({windowId: window.id!, url: p.url, active: false});
                if (!Number.isSafeInteger(tab.id)) throw new Refusal('internal-error');
                opened = {tabId: tab.id!, windowId: window.id!, ownWindow: false};
            }
            const owned: OwnedTab = {handle: newId(), chromeId: opened.tabId, ...opened.windowId !== undefined ? {windowId: opened.windowId} : {}, ownWindow: opened.ownWindow, state: 'open'};
            step.grant.tabs.set(owned.handle, owned); byChrome.set(owned.chromeId, {grant: step.grant, tab: owned});
            if (p.focus) {
                hiddenTabs.add(owned);
                await emulateFocus(step, owned);
                await chrome.tabs.update(owned.chromeId, {url: p.url});
                emulated.add(owned);
            }
            if (step.grant.closed) void chrome.tabs.remove(owned.chromeId).catch(() => {});
            return {tab: owned.handle};
        },
        'tab.navigate': async (step, p: {tab: string; url: string}) => {
            const tab = ownedTab(step.grant, p.tab);
            if (!documentOriginAllowed(policy, p.url)) throw new Refusal('unauthorized-origin');
            retireTab(step.grant, tab);
            step.dispatched = true;
            await chrome.tabs.update(tab.chromeId, {url: p.url});
            return {};
        },
        'tab.state': async (step, p: {tab: string}) => {
            const tab = ownedTab(step.grant, p.tab), value = await chromeTab(tab);
            const origin = originOf(value.url);
            const page = !value.url ? 'none' : value.url === 'about:blank' ? 'blank' : value.url.startsWith('chrome-error:') ? 'error' : origin && policy.policy.documents.includes(origin) ? 'policy' : 'other';
            const flag = (v: unknown) => typeof v === 'boolean' ? v : null;
            // The document's own visibility, through the bind probe; never waits on a frozen,
            // discarded or slow document.
            let visibilityState: VisibilityState = 'unknown';
            if (page === 'policy' && value.frozen !== true && value.discarded !== true) {
                let timer: ReturnType<typeof setTimeout> | undefined;
                const slow = new Promise<'unknown'>(resolve => { timer = setTimeout(() => resolve('unknown'), visibilityProbeMs); });
                visibilityState = await Promise.race([probeDocument(tab.chromeId, origin!).then(r => r.visibilityState, () => 'unknown' as const), slow]);
                clearTimeout(timer);
            }
            return {status: value.status === 'loading' || value.status === 'complete' || value.status === 'unloaded' ? value.status : 'other', pending: !!value.pendingUrl, page,
                href: page === 'policy' ? value.url! : null, frozen: flag(value.frozen), discarded: flag(value.discarded), visibilityState};
        },
        'tab.present': async (step, p: {tab: string}) => {
            const tab = ownedTab(step.grant, p.tab), value = await chromeTab(tab);
            step.dispatched = true;
            lives.presented(tab.chromeId);
            await chrome.tabs.update(tab.chromeId, {active: true});
            tab.presented = true;
            if (Number.isSafeInteger(value.windowId)) await chrome.windows.update(value.windowId!, {focused: true});
            return {};
        },
        'tab.close': async (step, p: {tab: string}) => {
            const tab = ownedTab(step.grant, p.tab);
            retireTab(step.grant, tab);
            return {confirmed: await removeTab(tab)};
        },
        'document.bind': async (step, p: {tab: string}) => {
            const tab = ownedTab(step.grant, p.tab), value = await chromeTab(tab);
            if (value.pendingUrl) throw new Refusal('document-changed');
            if (!value.url || !documentOriginAllowed(policy, value.url)) throw new Refusal('unauthorized-origin');
            const origin = originOf(value.url)!;
            const probe = await probeDocument(tab.chromeId, origin);
            let doc = [...step.grant.documents.values()].find(d => d.chromeDocument === probe.documentId && d.tab === tab);
            if (!doc) { doc = {handle: newId(), tab, chromeDocument: probe.documentId, origin}; step.grant.documents.set(doc.handle, doc); }
            return {document: doc.handle, origin, readyState: probe.readyState, responseStatus: probe.responseStatus};
        },
        'tab.retain': async (step, p: {tab: string; purpose: string; profile: string}) => {
            if (!options.leases) throw new Refusal('unauthorized-action', 'none');
            const tab = ownedTab(step.grant, p.tab), value = await chromeTab(tab);
            // Adopted later, an emulated tab would pass for an ordinary one.
            if (hiddenTabs.has(tab)) throw new Refusal('unauthorized-action', 'none');
            if (value.pendingUrl || !value.url || !documentOriginAllowed(policy, value.url)) throw new Refusal('document-changed', 'none');
            const origin = originOf(value.url)!, probe = await probeDocument(tab.chromeId, origin);
            step.dispatched = true;
            const kept = await options.leases.retain({lane, purpose: p.purpose, profile: p.profile, installation: session.installation, epoch: session.epoch, session: session.session,
                grant: step.grant.id, chromeTabId: tab.chromeId, ...tab.windowId !== undefined ? {windowId: tab.windowId} : {}, documentId: probe.documentId, origin});
            if ('refused' in kept || !isId(kept.resource)) throw new Refusal('unauthorized-action', 'none');
            // The tab leaves this grant: grant close no longer closes it.
            retireTab(step.grant, tab); step.grant.tabs.delete(tab.handle); byChrome.delete(tab.chromeId);
            return {resource: kept.resource};
        },
        'tab.adopt': async (step, p: {resource: string; purpose: string; profile: string}) => {
            if (!options.leases) throw new Refusal('unauthorized-action', 'none');
            if ([...step.grant.tabs.values()].filter(t => t.state !== 'closed').length >= primitiveLimits.tabsPerGrant) throw new Refusal('limit', 'none');
            step.dispatched = true;
            const found = await options.leases.adopt({lane, purpose: p.purpose, profile: p.profile, installation: session.installation, epoch: session.epoch, session: session.session,
                grant: step.grant.id, resource: p.resource});
            if ('refused' in found || !Number.isSafeInteger(found.chromeTabId)) throw new Refusal('unauthorized-action', 'none');
            if (byChrome.has(found.chromeTabId)) throw new Refusal('unauthorized-action', 'none');
            let value;
            try { value = await chrome.tabs.get(found.chromeTabId); } catch { throw new Refusal('tab-gone', 'none'); }
            if (value.pendingUrl || !value.url || !documentOriginAllowed(policy, value.url) || originOf(value.url) !== found.origin) throw new Refusal('unauthorized-origin', 'none');
            const probe = await probeDocument(found.chromeTabId, found.origin);
            const owned: OwnedTab = {handle: newId(), chromeId: found.chromeTabId, ...found.windowId !== undefined ? {windowId: found.windowId} : {}, ownWindow: false, state: 'open'};
            step.grant.tabs.set(owned.handle, owned); byChrome.set(owned.chromeId, {grant: step.grant, tab: owned});
            return {tab: owned.handle, sameDocument: probe.documentId === found.documentId};
        },
        'dom.read': async (step, p: {document: string}) => {
            const {document, ...params} = p as Record<string, unknown> & {document: string};
            return inject(step, boundDocument(step.grant, document), 'ISOLATED', {op: 'read', params}, false);
        },
        'dom.act': async (step, p: {document: string; node: string; action: Action}) => {
            permitted(p.action);
            return inject(step, boundDocument(step.grant, p.document), 'ISOLATED', {op: 'act', params: {node: p.node, action: p.action}}, true);
        },
        'dom.batch': async (step, p: {document: string; steps: BatchStep[]}) => {
            for (const entry of p.steps) if (entry.op === 'act') permitted(entry.action);
            const result = await inject(step, boundDocument(step.grant, p.document), 'ISOLATED', {op: 'batch', params: {steps: p.steps}}, step.acts) as {effects: number};
            if (!result.effects) step.dispatched = false;
            return result;
        },
        'page.value': async (step, p: {document: string; path: string[]}) => {
            if (!pageValueAllowed(policy, p.path)) throw new Refusal('unauthorized-action');
            return inject(step, boundDocument(step.grant, p.document), 'MAIN', {op: 'value', path: p.path}, false);
        },
        'props.probe': async (step, p: {document: string; node: string; ownKeyPrefix: string; path: string[]; report: 'type' | 'equals-native-value'}) => {
            const doc = boundDocument(step.grant, p.document), tag = newId();
            await inject(step, doc, 'ISOLATED', {op: 'tag', node: p.node, tag, compare: p.report === 'equals-native-value'}, false);
            const result = await inject(step, doc, 'MAIN', {op: 'probe', tag, ownKeyPrefix: p.ownKeyPrefix, path: p.path, report: p.report}, false) as {result?: unknown};
            const allowed = p.report === 'type' ? ['absent', 'null', 'string', 'number', 'boolean', 'object', 'function', 'undefined', 'bigint', 'symbol'] : ['equal', 'different', 'unknown', 'absent'];
            if (typeof result?.result !== 'string' || !allowed.includes(result.result)) throw new Refusal('internal-error');
            return {result: result.result};
        },
        'network.observe': async (step, p: {document: string; rule: string; maxRecords?: number; ms: number}) => {
            const rule = policy.policy.observe.find(r => r.id === p.rule);
            if (!rule) throw new Refusal('unauthorized-action');
            if ([...step.grant.observers.values()].filter(o => !o.sink).length >= primitiveLimits.observersPerGrant) throw new Refusal('limit');
            const doc = boundDocument(step.grant, p.document), observer = newId(), expiresAt = now() + p.ms;
            const installed = await inject(step, doc, 'MAIN', {op: 'observe', observer, rule: ruleData(rule), maxRecords: p.maxRecords ?? primitiveLimits.recordsPerObserver, until: expiresAt}, false) as {coverage?: unknown};
            step.grant.observers.set(observer, {handle: observer, document: doc, export: rule.export, rule});
            return {observer, expiresAt, coverage: coverageOf(installed?.coverage)};
        },
        'network.read': async (step, p: {observer: string; record?: number; offset?: number; maxChars?: number}) => {
            const o = observerOf(step.grant, p.observer);
            const result = await inject(step, o.document, 'MAIN', {op: 'read', observer: o.handle, ...p.record !== undefined ? {record: p.record} : {}, offset: p.offset ?? 0, maxChars: p.maxChars ?? primitiveLimits.chunkChars, maxBytes: chunkBytes}, false);
            if (o.sink) return result;
            const read = result as {coverage?: unknown};
            return {...read, coverage: coverageOf(read.coverage)};
        },
        // R3: only fields the rule declares; the caller supplies its proof salt, never a path.
        'network.digest': async (step, p: {observer: string; record: number; field: string; salt: string; require: unknown}) => {
            const o = observerOf(step.grant, p.observer);
            const field = o.rule.digests?.find(d => d.id === p.field);
            if (o.export === 'status' || !field) throw new Refusal('unauthorized-action');
            return inject(step, o.document, 'MAIN', {op: 'digest', observer: o.handle, record: p.record, field: {paths: field.paths, ...field.format ? {format: field.format} : {}}, salt: p.salt, require: p.require}, false);
        },
        'network.classify': async (step, p: {observer: string; record: number; fields: string[]}) => {
            const o = observerOf(step.grant, p.observer);
            const fields = p.fields.map(id => o.rule.classify?.find(c => c.id === id));
            if (o.export === 'status' || fields.some(f => !f) || new Set(p.fields).size !== p.fields.length) throw new Refusal('unauthorized-action');
            const result = await inject(step, o.document, 'MAIN', {op: 'classify', observer: o.handle, record: p.record, fields}, false) as {status: number; fields: Record<string, string[]>};
            // Backstop: true/false only for fields the policy marks boolean.
            for (const f of fields) if (!f!.boolean && result.fields[f!.id]?.some(k => k === 'true' || k === 'false')) throw new Refusal('internal-error');
            return result;
        },
        'network.stop': async (step, p: {observer: string}) => {
            const o = step.grant.observers.get(p.observer);
            if (!o) throw new Refusal('stale-handle');
            step.grant.observers.delete(p.observer);
            if (step.grant.retired.has(o.document.handle)) return {};
            await inject(step, o.document, 'MAIN', {op: 'stop', observer: o.handle}, false).catch(() => {});
            return {};
        },
        // B: a same-document URL change retires the observer's document handle, but its page recorder
        // keeps counting. One count-only answer is allowed on the observer's owned tab, pinned to its
        // Chrome document and origin (inject refuses a changed or unverifiable document); reads,
        // digests and classification stay refused on the retired handle.
        'network.finalize': async (step, p: {observer: string; tab: string}) => {
            const o = step.grant.observers.get(p.observer);
            if (!o) throw new Refusal('stale-handle');
            if (o.sink) throw new Refusal('unauthorized-action');
            if (ownedTab(step.grant, p.tab) !== o.document.tab) throw new Refusal('stale-handle');
            // Single use, whatever the page answers.
            step.grant.observers.delete(p.observer);
            const result = await inject(step, o.document, 'MAIN', {op: 'finalize', observer: o.handle}, false) as {count?: unknown; complete?: unknown; saturated?: unknown; coverage?: unknown};
            const count = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
            const [recorded, complete, saturated] = [count(result?.count), count(result?.complete), count(result?.saturated)];
            if (recorded === undefined || complete === undefined || saturated === undefined || complete > recorded) throw new Refusal('internal-error');
            return {count: recorded, complete, saturated, coverage: coverageOf(result.coverage)};
        },
        'request.send': async (step, p: {document: string; rule: string; url: string; method: string; headers?: Record<string, string>; body?: string; maxBodyBytes?: number}) => {
            const rule = policy.policy.request.find(r => r.id === p.rule);
            if (!rule) throw new Refusal('unauthorized-action');
            const url = new URL(p.url);
            if (url.origin !== rule.origin || !pathMatches(rule.path, url.pathname)) throw new Refusal('unauthorized-origin');
            if (!rule.methods.includes(p.method)) throw new Refusal('unauthorized-action');
            const headers = p.headers ?? {};
            if (Object.keys(headers).some(h => !rule.headers.includes(h))) throw new Refusal('unauthorized-action');
            if (rule.bind.some(b => 'header' in b.to && Object.hasOwn(headers, (b.to as {header: string}).header))) throw new Refusal('invalid-input');
            // The response stays readable by `observer` for later chunks; the oldest such sinks are
            // evicted beyond the observer limit.
            const doc = boundDocument(step.grant, p.document), sink = newId();
            const sinks = [...step.grant.observers.values()].filter(o => o.sink && o.document === doc);
            const evict = sinks.length >= primitiveLimits.observersPerGrant ? sinks[0]!.handle : undefined;
            if (evict) step.grant.observers.delete(evict);
            const result = await inject(step, doc, 'MAIN', {op: 'request', sink, ...evict ? {evict} : {}, maxBytes: chunkBytes, url: p.url, method: p.method, headers, ...p.body !== undefined ? {body: p.body} : {}, credentials: rule.credentials,
                redirects: rule.redirects, rule: ruleData(rule, Math.min(p.maxBodyBytes ?? rule.maxBodyBytes, rule.maxBodyBytes)), deadline: Math.min(step.deadline, step.grant.deadline), bind: rule.bind,
                responseHeaders: (rule.responseHeaders ?? []).filter(h => !deniedHeaderName(h.name))}, step.acts) as {headers?: Record<string, unknown>};
            step.grant.observers.set(sink, {handle: sink, document: doc, export: rule.export, rule, sink: true});
            // Backstop of the deny floor and the allowlist (R4), in the extension context.
            if (result.headers) {
                const allowed = new Set((rule.responseHeaders ?? []).map(h => h.name).filter(n => !deniedHeaderName(n)));
                result.headers = Object.fromEntries(Object.entries(result.headers).filter(([name, value]) => allowed.has(name) && (value === null || typeof value === 'string')));
            }
            return {...result, observer: sink};
        },
        'credential.prepare': async (step, p: {document: string; targets: {username?: string; password?: string; submit?: string}; mode: string; submit: string; world: 'ISOLATED' | 'MAIN'; check?: unknown; events?: FieldEvent[]}) => {
            const doc = boundDocument(step.grant, p.document);
            const {document: _document, events, ...params} = p;
            const prepared = await inject(step, doc, 'ISOLATED', {op: 'cred.prepare', params}, false) as {facts: unknown; canonical: string; submitMethod: FormMethod | null};
            const handle = newId(), factsDigest = await sha256Hex(prepared.canonical);
            step.grant.prepared.set(handle, {handle, document: doc, targets: p.targets, facts: prepared.canonical, factsDigest, submitMethod: prepared.submitMethod, world: p.world, ...events ? {events} : {}});
            return {targets: handle, facts: prepared.facts, factsDigest, submitMethod: prepared.submitMethod};
        },
        'credential.clear': async (step, p: {document: string; nodes: string[]}) => inject(step, boundDocument(step.grant, p.document), 'ISOLATED', {op: 'cred.clear', nodes: p.nodes}, true),
    };

    async function slot(grant: Grant): Promise<void> {
        if (grant.inflight < primitiveLimits.inflightPerGrant) { grant.inflight++; return; }
        const blocker = {source: lane, lane, kind: 'grant-inflight'};
        admission({type: 'wait-start', lane, blocker, at: now()});
        await new Promise<void>(resolve => grant.waiters.push(resolve));
        admission({type: 'wait-end', lane, blocker, outcome: grant.closed ? 'cancelled' : 'completed', at: now()});
        if (grant.closed) throw new Refusal('grant-unknown');
        grant.inflight++;
    }
    const release = (grant: Grant) => { grant.inflight--; grant.waiters.shift()?.(); };

    function reply(raw: unknown, started: number, outcome: {result: unknown} | {code: PrimitiveErrorCode; effect: Effect}, effect: ReplyMeta['effect']): ReplyFrame {
        const r = raw as {id?: unknown; command?: unknown} | null;
        const id = isId(r?.id) ? r!.id as string : '0'.repeat(32);
        const command = (commandNames as readonly unknown[]).includes(r?.command) ? r!.command as CommandName : 'grant.open';
        const meta: ReplyMeta = {queuedMs: 0, execMs: Math.max(0, now() - started), effect, bytes: 0, policyDigest: policy.digest};
        let frame: ReplyFrame = 'result' in outcome ? {v: 1, id, command, ok: true, result: outcome.result as never, meta} : {v: 1, id, command, ok: false, error: {code: outcome.code, effect: outcome.effect}, meta};
        sizeFrame(frame);
        if (meta.bytes > options.maxReplyBytes) {
            const unknown = effect === 'performed' || effect === 'unknown';
            frame = {v: 1, id, command, ok: false, error: {code: 'oversized', effect: unknown ? 'unknown' : 'none'}, meta: {...meta, effect: unknown ? 'unknown' : 'none'}};
            sizeFrame(frame);
        }
        return frame;
    }

    async function execute(raw: unknown): Promise<ReplyFrame> {
        const started = now();
        const refuse = (code: PrimitiveErrorCode) => reply(raw, started, {code, effect: 'none'}, 'none');
        if (disposed) return refuse('epoch-lost');
        const frame = parseCommand(raw);
        if (!frame) return refuse('invalid-input');
        if (frame.command === 'grant.open') {
            const p = frame.params as {classes: never[]; ttlMs: number};
            const classes = grantClasses(p.classes, policy);
            if (!classes) return refuse('unauthorized-action');
            if (grants.size >= primitiveLimits.grantsPerLane) return refuse('limit');
            const grant: Grant = {id: newId(), session, policy, classes, deadline: started + p.ttlMs, tabs: new Map(), documents: new Map(), observers: new Map(), prepared: new Map(), retired: new Set(),
                uncertain: false, inflight: 0, waiters: [], closed: false, dropped: 0};
            grants.set(grant.id, grant); grantLanes.set(grant.id, lane);
            const timer = setTimeout(() => { void closeGrant(grant, 'timeout'); }, p.ttlMs);
            (timer as {unref?: () => void}).unref?.(); timers.set(grant.id, timer);
            admission({type: 'grant', lane, contention: 'uncontended', at: now()});
            return reply(raw, started, {result: {grant: grant.id, deadline: grant.deadline, policyDigest: policy.digest, epoch: session.epoch}}, 'none');
        }
        const grant = grants.get(frame.grant!);
        if (!grant) { const owner = grantLanes.get(frame.grant!); return refuse(owner !== undefined && owner !== lane ? 'wrong-lane' : 'grant-unknown'); }
        const admitted = admitCommand(grant, frame, session, started);
        if (admitted) return refuse(admitted);
        const acts = commandActs(frame.command, frame.params);
        if (acts) {
            if (actions.has(frame.actionId!)) return refuse('replay-refused');
            actions.add(frame.actionId!);
            if (actions.size > 4096) actions.delete(actions.values().next().value!);
        }
        try { await slot(grant); } catch { return refuse('grant-unknown'); }
        const step: Step = {grant, frame, acts, dispatched: false, deadline: Math.min(grant.deadline, started + frame.timeoutMs)};
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
            const work = handlers[frame.command as Exclude<CommandName, 'grant.open'>](step, frame.params);
            const timeout = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Refusal('timeout')), Math.max(1, step.deadline - now())); });
            const result = await Promise.race([work, timeout]);
            if (disposed) return refuse('epoch-lost');
            return reply(raw, started, {result}, acts && step.dispatched ? 'performed' : 'none');
        } catch (error) {
            const code = error instanceof Refusal ? error.code : 'internal-error';
            const effect: Effect = error instanceof Refusal && error.effect !== undefined ? (acts || error.effect === 'none' ? error.effect : 'none') : acts && step.dispatched ? 'unknown' : 'none';
            if (effect === 'unknown') grant.uncertain = true;
            return reply(raw, started, {code: disposed ? 'epoch-lost' : code, effect}, effect === 'unknown' ? 'unknown' : 'none');
        } finally { clearTimeout(timer); release(grant); }
    }

    return {
        lane,
        execute,
        async fillPrepared(request: FillRequest): Promise<FillResult> {
            const refused: FillResult = {filled: false, submitted: 'not-dispatched', stage: 'refused'};
            const grant = grants.get(request.grant);
            const prepared = grant?.prepared.get(request.targets);
            if (disposed || !grant || grant.closed || !prepared || prepared.factsDigest !== request.factsDigest || grant.uncertain || !grant.classes.has('credential') || now() >= grant.deadline || hiddenTabs.has(prepared.document.tab)) {
                if (request.secret.password !== undefined) request.secret.password = '';
                if (request.secret.username !== undefined) request.secret.username = '';
                return refused;
            }
            // K2: the ticket's document, when given, is checked explicitly; the prepared document must
            // still be bound (not retired by navigation, replacement or close).
            if ((request.document !== undefined && request.document !== prepared.document.handle) || grant.documents.get(prepared.document.handle) !== prepared.document) {
                if (request.secret.password !== undefined) request.secret.password = '';
                if (request.secret.username !== undefined) request.secret.username = '';
                grant.prepared.delete(request.targets);
                return {filled: false, submitted: 'not-dispatched', stage: 'changed'};
            }
            grant.prepared.delete(request.targets);
            const step: Step = {grant, frame: {v: 1, id: '0'.repeat(32), command: 'credential.prepare', params: {} as never, timeoutMs: 1}, acts: true, dispatched: false, deadline: Math.min(grant.deadline, request.expiresAt)};
            const run = async (world: 'ISOLATED' | 'MAIN', page: Record<string, unknown>, acting: boolean) => {
                // Emptying fields that were certainly not sent may outlive the ticket, never the grant.
                const one: Step = {...step, dispatched: false, ...page.unsent ? {deadline: grant.deadline} : {}};
                try { return await inject(one, prepared.document, world, page, acting); }
                catch (error) { throw Object.assign(new Error('injection'), {dispatched: !(error instanceof Refusal && error.effect === 'none'), ...acting ? {ran: one.dispatched} : {}}); }
            };
            const result = await runCredentialFill({isolated: (r, a) => run('ISOLATED', r, a), main: (r, a) => run('MAIN', r, a), suppression: options.suppression, lane, now, newId}, prepared, request);
            if (result.submitted === 'unknown') grant.uncertain = true;
            return result;
        },
        async dispose() {
            if (disposed) return;
            disposed = true;
            chrome.tabs.onUpdated?.removeListener(onUpdated); chrome.tabs.onRemoved?.removeListener(onRemoved); chrome.tabs.onActivated?.removeListener(onActivated);
            chrome.tabs.onReplaced?.removeListener(onReplaced);
            chrome.tabs.onCreated?.removeListener(onCreated);
            chrome.debugger?.onDetach.removeListener(onDetach);
            await Promise.all([...grants.values()].map(grant => closeGrant(grant, 'cancelled')));
        },
    };
}
