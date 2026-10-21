import type { HotelBrowserApi, HotelTab } from './runtime.js';
import { HotelTabLedger, sameTabOwner, type DurableTabIntent, type TabLedgerState, type TabOperation } from './owned-tab-ledger.js';
import { bounds, inputSchemas, ownerSchema, retainedResourceAdmissible, type Handle, type OperationOwner, type Params, type Results } from './connector/contract.js';
import { origins, type Provider } from './connector/policy-schema.js';
import { routeAllowed, routeClasses, signInLanding, type RouteClass } from './connector/security-registry.js';
import { LifecycleDeadline, TabLifecycleError, absentTab, lifecycleId } from './tab-lifecycle-deadline.js';
import { record } from './connector/schema.js';
import {observedRoute, originHref, parseObservedUrl, urlNavigationRecipes} from './connector/url-policy.js';
import {packagedInjections} from './connector/primitives/packaged-injections.js';
import type {documentPinProbe} from './connector/primitives/probe-page.js';

const stopped = (op: TabOperation) => op.stopped || op.ended || op.intents.some(i => !i.closed && (i.quarantined || i.closing || i.stage !== 'navigated'));
export const stagingPath = 'staging.html';
const workWindowKey = 'hotelWorkWindowV1';

/** N2's browser lifecycle, shared by all logical operations in ONE worker.
 * N1 calls register after admission, end after the lease ends, and startup from
 * runtime.onStartup. N3 resolves opaque handles here; raw tab IDs never go on wire.
 * No current 0.3 runtime, socket, provider engine or document parser is imported.
 */
export class HotelTabLifecycle {
    readonly ledger: HotelTabLedger;
    private readonly removed = new Set<number>();
    private readonly closeClaims = new Map<string, Set<string>>();
    private readonly eventWork = new Map<Promise<boolean>, {owner: OperationOwner; deadline: LifecycleDeadline}>();
    private readonly pendingLineage = new Map<number, {owner: OperationOwner; intent: DurableTabIntent}>();
    private readonly cleanupEnds = new Map<string, number>();
    /** This worker's own underlying tabs.create per intent. A caller deadline does not cancel
     * Chrome's create; the ID it later returns stays the ownership proof for settlement. */
    private readonly creates = new Map<string, Promise<HotelTab>>();
    private readonly onRemoved = (id: number) => { this.removed.add(id); };
    private readonly onCreated = (tab: HotelTab) => {
        if (!Number.isSafeInteger(tab.id) || !Number.isSafeInteger(tab.openerTabId) || this.removed.has(tab.openerTabId!)) return;
        const parent = this.pendingLineage.get(tab.openerTabId!) ?? this.ledger.parent(tab.openerTabId!);
        if (!parent || parent.owner.epoch !== this.ledger.epoch || this.pendingLineage.has(tab.id!)) return;
        const deadline = new LifecycleDeadline(Math.min(Date.now() + bounds.cleanupDefaultMs, this.cleanupEnds.get(this.ownerKey(parent.owner)) ?? Infinity));
        const release = this.claimClose(parent.owner);
        const item: DurableTabIntent = {...parent.intent, intentId: lifecycleId(), tab: {kind: 'tab', id: lifecycleId()},
            tabId: tab.id!, stagingToken: lifecycleId(), stage: 'navigated', closed: false, closing: false, humanUntil: null, openerIntentId: parent.intent.intentId, providerNavigation: true};
        // Chrome can deliver a grandchild before the parent's first storage write.
        // Capture the proven lineage synchronously; epoch changes revoke it.
        this.pendingLineage.set(tab.id!, {owner: parent.owner, intent: item});
        const work = this.transaction(deadline, async (state, save, check) => {
            const op = this.operation(state, parent.owner);
            if (state.operations.some(o => o.intents.some(i => !i.closed && !i.quarantined && i.tabId === tab.id))) { release(); return true; }
            // A browser-created popup cannot have a pre-create intent; capture the
            // current owned opener at the event and journal it. Active sign-in may
            // complete in that popup. Ended idle anchors cannot accumulate popups.
            op.intents.push(item);
            await save();
            if (op.ended || this.cleanupEnds.has(this.ownerKey(op.owner))) await this.closeItem(state, op, item, deadline, save, check);
            release();
            return true;
        }).catch(() => false);
        this.eventWork.set(work, {owner: parent.owner, deadline});
        void work.then(complete => {
            this.eventWork.delete(work);
            // A timed-out journal is still ownership evidence in this worker.
            // Retrying end must settle it, not forget it and clear the stop latch.
            if (complete) this.pendingLineage.delete(tab.id!);
        });
    };
    /** `pin` is the packaged document-pin probe (Ruling 7): composition passes the same frozen
     * injections object the executor uses; by default it is read from the packaged global. */
    constructor(readonly api: HotelBrowserApi, installationId: string, private readonly pin?: typeof documentPinProbe) {
        this.ledger = new HotelTabLedger(api, installationId);
        api.tabs.onRemoved?.addListener(this.onRemoved);
        api.tabs.onCreated.addListener(this.onCreated);
    }
    dispose(): void { this.api.tabs.onRemoved?.removeListener(this.onRemoved); this.api.tabs.onCreated.removeListener(this.onCreated); }
    private transaction<T>(deadline: LifecycleDeadline, run: (state: TabLedgerState, save: () => Promise<void>, check: () => void) => Promise<T>): Promise<T> {
        return this.ledger.transact(deadline, run).catch(error => {
            throw error instanceof TabLifecycleError ? error : new TabLifecycleError('internal-error');
        });
    }
    private ownerKey(owner: OperationOwner): string { return [owner.clientId, owner.operationId, owner.epoch].join(':'); }
    private claimClose(owner: OperationOwner): () => void {
        const key = this.ownerKey(owner), claim = lifecycleId(), claims = this.closeClaims.get(key) ?? new Set<string>();
        claims.add(claim); this.closeClaims.set(key, claims);
        return () => { claims.delete(claim); if (!claims.size) this.closeClaims.delete(key); };
    }
    private stopped(op: TabOperation): boolean { return stopped(op) || this.closeClaims.has(this.ownerKey(op.owner)); }
    private operation(state: TabLedgerState, owner: OperationOwner): TabOperation {
        if (!ownerSchema.check(owner)) throw new TabLifecycleError('invalid-input');
        if (owner.epoch !== this.ledger.epoch || owner.epoch !== state.epoch) throw new TabLifecycleError('epoch-unknown');
        const op = state.operations.find(o => sameTabOwner(o.owner, owner));
        if (!op) throw new TabLifecycleError('ownership-mismatch');
        return op;
    }
    private intent(op: TabOperation, handle: Handle): DurableTabIntent {
        if (handle.kind !== 'tab') throw new TabLifecycleError('ownership-mismatch');
        const item = op.intents.find(i => i.tab?.id === handle.id);
        if (!item) throw new TabLifecycleError('ownership-mismatch');
        if (item.quarantined) throw new TabLifecycleError('epoch-unknown');
        if (item.closed || item.tabId === null || this.removed.has(item.tabId)) throw new TabLifecycleError('stale-handle');
        return item;
    }
    private staging(item: DurableTabIntent): string { return this.api.runtime.getURL(stagingPath) + '#' + item.stagingToken; }
    private async legacyAnchorAbsent(deadline: LifecycleDeadline): Promise<void> {
        // The 0.3 record has no connector epoch proof. Preserve it byte-for-byte;
        // even malformed legacy state occupies the slot until separate migration.
        try {
            const key = 'hotelIhgHumanOwnershipV1';
            const value = (await deadline.call(() => this.api.storage!.local.get(key)))[key];
            if (value !== undefined && (!record(value) || Object.keys(value).length !== 0)) throw new TabLifecycleError('retained-resource-unresolved');
        } catch { throw new TabLifecycleError('retained-resource-unresolved'); }
    }
    /** Accepted IHG anchor rule, abandonment half: at IHG creation, every IHG operation,
     * intent and anchor from an expired ledger epoch is forgotten, durably and before the
     * new tab exists. The old tab is never read, injected, navigated or closed, and the
     * forgotten intents are NOT reported closed (`allClosed`/settlement never see them).
     * An unproven old tab may therefore coexist with the new anchor; nothing cleans it up.
     * Current-epoch records (quarantine, uncertain cleanup) are untouched and still block. */
    private async retireExpiredIhg(state: TabLedgerState, save: () => Promise<void>): Promise<void> {
        const expired = (owner: OperationOwner) => owner.epoch !== state.epoch;
        const anchor = state.anchor && expired(state.anchor.owner);
        const kept = state.operations.filter(o => o.provider !== 'ihg' || !expired(o.owner));
        if (!anchor && kept.length === state.operations.length) return;
        state.operations = kept;
        if (anchor) state.anchor = null;
        await save();
    }
    /** A current-epoch anchor whose operation ended and whose root Chrome positively reports
     * absent (closed by the human) is forgotten at the next IHG creation. A root that still
     * exists, or an open sibling intent, keeps the slot blocked. */
    private async retireAbsentIhgAnchor(state: TabLedgerState, deadline: LifecycleDeadline, save: () => Promise<void>): Promise<void> {
        const anchor = state.anchor;
        if (!anchor) return;
        const previous = state.operations.find(o => sameTabOwner(o.owner, anchor.owner));
        const old = previous?.intents.find(i => i.intentId === anchor.intentId);
        if (!previous?.ended || !old || old.tabId === null || old.closing || previous.intents.some(i => i !== old && !i.closed)) return;
        const id = old.tabId;
        const gone = this.removed.has(id) || await deadline.call(() => this.api.tabs.get(id)).then(() => false, error => absentTab(error, id));
        if (!gone) return;
        old.closed = true; state.anchor = null;
        await save();
    }
    /** Marriott renders lazy content (IntersectionObserver) only in a tab that is active in its
     * window, so its tabs open in the extension's own unfocused window, created once and reused
     * while it exists. The window's own first tab keeps it open between operations. */
    private async workWindow(deadline: LifecycleDeadline): Promise<number | undefined> {
        const session = this.api.storage!.session;
        const id = (await deadline.call(() => session.get(workWindowKey)))[workWindowKey];
        if ((await deadline.call(() => this.api.windows.getAll({windowTypes: ['normal']}))).some(w => w.id === id)) return id as number;
        const created = await deadline.call(() => this.api.windows.create({type: 'normal', focused: false}));
        await deadline.call(() => session.set({[workWindowKey]: created.id}));
        return created.id;
    }
    /** Provenance probe: the packaged ISOLATED pin probe (never a worker-defined function).
     * It returns only whether the top frame shows `expected`; Chrome reports which document
     * ran it. No page data is read. */
    /** Contract 5a: composition admits every raw probe injection through the executor's per-tab
     * physical fence and tracking under the command's deadline, so it never starts beside an
     * unsettled injection on that tab and the command's settlement waits for it. */
    injectProbe?: <T>(tabId: number, deadline: LifecycleDeadline, start: () => Promise<T>) => Promise<T>;
    /** Contract 5a: composition performs the one Chrome call that is this transaction's effect
     * (`tabs.update` in `navigate`): synchronously before it, after the asynchronous preflight, it
     * revalidates the requesting command's authority (a throw reaches no browser code), and it
     * registers the raw promise as that command's physical work, so the command's settlement
     * fence lasts until Chrome settles it. */
    dispatchEffect?: <T>(deadline: LifecycleDeadline, start: () => Promise<T>) => Promise<T>;
    private probe(target: {tabId: number; frameIds?: number[]; documentIds?: string[]}, expected: string, deadline: LifecycleDeadline) {
        const pin = this.pin ?? packagedInjections().probes.pin;
        const start = () => this.api.scripting.executeScript({target, world: 'ISOLATED', injectImmediately: true, func: pin, args: [expected]});
        return deadline.call(() => this.injectProbe ? this.injectProbe(target.tabId, deadline, start) : start());
    }
    /** Extension contexts are visible to the extension without the tabs permission
     * (chrome.runtime.getContexts, Chrome 116+). Absent API or evidence is not proof. */
    private async stagingShown(item: DurableTabIntent, tabId: number, deadline: LifecycleDeadline): Promise<boolean> {
        const runtime = this.api.runtime as {getContexts?(filter: {contextTypes: ['TAB']; tabIds: number[]}): Promise<{tabId?: number; frameId?: number; documentUrl?: string}[]>};
        if (!runtime.getContexts) return false;
        const contexts = await deadline.call(() => runtime.getContexts!({contextTypes: ['TAB'], tabIds: [tabId]}));
        const base = this.api.runtime.getURL(stagingPath);
        return contexts.some(c => c.tabId === tabId && c.frameId === 0 && (c.documentUrl === this.staging(item) || c.documentUrl === base));
    }
    private safeTab(tab: HotelTab, item: DurableTabIntent): boolean {
        const allowed = (href: string | undefined) => {
            if (href === this.staging(item)) return true;
            if (href === 'about:blank' && item.openerIntentId !== null) return true;
            try { const url = new URL(href!); return url.origin === origins[item.provider] && !url.username && !url.password; }
            catch { return false; }
        };
        // N9b-1/N9b-2: without the tabs permission Chrome hides the extension's own
        // staging URL (undefined) and reports "" or undefined while a navigation away
        // from it is pending. Before provider navigation, a hidden URL is "not visible"
        // and the tab ID that tabs.create returned stays the proof. After it, a hidden
        // committed URL is tolerated only while pendingUrl is a visible, allowed
        // provider URL. A visible URL must always be allowed.
        // Only the proven initial staging of an intent this code created, before its first
        // provider navigation was dispatched. A missing flag never grants the exception.
        const staging = item.providerNavigation === false && item.stage !== 'navigated';
        const url = tab.url === '' || tab.url === undefined ? 'hidden' : allowed(tab.url) ? 'allowed' : 'refused';
        const pending = tab.pendingUrl === undefined || tab.pendingUrl === '' ? 'hidden' : allowed(tab.pendingUrl) ? 'allowed' : 'refused';
        return tab.id === item.tabId && url !== 'refused' && pending !== 'refused' && (url === 'allowed' || pending === 'allowed' || staging);
    }
    async register(owner: OperationOwner, provider: Provider, deadline: LifecycleDeadline): Promise<void> {
        await deadline.call(() => this.ledger.ready);
        await this.transaction(deadline, async (state, save) => {
            if (!ownerSchema.check(owner) || !Object.hasOwn(origins, provider)) throw new TabLifecycleError('invalid-input');
            if (owner.epoch !== state.epoch) throw new TabLifecycleError('epoch-unknown');
            const prior = state.operations.find(o => sameTabOwner(o.owner, owner));
            if (prior) {
                if (prior.provider !== provider || prior.ended) throw new TabLifecycleError('ownership-mismatch');
                return;
            }
            // register is an in-worker admission hook, not an ordinary wire method.
            // N1 rejects reopening ended operation IDs. Keep unresolved/quarantined
            // records and the retained owner; compact only completely settled leases.
            state.operations = state.operations.filter(o => !o.ended || o.intents.some(i => !i.closed) || state.anchor && sameTabOwner(state.anchor.owner, o.owner));
            state.operations.push({owner: {...owner}, provider, stopped: false, ended: false, intents: []});
            await save();
        });
    }
    creationStopped(owner: OperationOwner, deadline: LifecycleDeadline): Promise<boolean> {
        return this.transaction(deadline, async state => this.stopped(this.operation(state, owner)));
    }
    private async read(item: DurableTabIntent, deadline: LifecycleDeadline): Promise<HotelTab> {
        if (item.tabId === null || item.quarantined) throw new TabLifecycleError('epoch-unknown');
        if (this.removed.has(item.tabId)) throw new TabLifecycleError('stale-handle');
        const tab = await deadline.call(() => this.api.tabs.get(item.tabId!));
        if (this.removed.has(item.tabId)) throw new TabLifecycleError('stale-handle');
        if (!this.safeTab(tab, item)) throw new TabLifecycleError('ownership-mismatch');
        return tab;
    }
    private publicState(item: DurableTabIntent, tab: HotelTab): Results<'tab.state'> {
        // N3 owns document identity; a tab URL or identical markup is never a document proof.
        // Classified by the rule url.observe/url.navigate use, so a URL accepted during navigation is never null here.
        // 2.10.1c current route: the intent's route first, then any other registered route of the
        // operation's provider that the visible URL satisfies, else null. Null is never positive
        // unregistered-page evidence (a registered path with a rejected query or fragment is null too).
        const satisfies = (route: RouteClass) => !!tab.url && (routeAllowed(route, tab.url) || !!parseObservedUrl(route, tab.url));
        const route = item.route !== null && satisfies(item.route) ? item.route : (Object.keys(routeClasses) as RouteClass[]).find(other => routeClasses[other].provider === item.provider && satisfies(other)) ?? null;
        // Any-page channel: the current URL whenever the tab shows the provider origin (any path).
        const href = originHref(tab.url, item.provider) ? {href: tab.url} : {};
        return {tab: {...item.tab!, kind: 'tab'}, document: null, route, ...href, ready: tab.status === 'complete' ? 'complete' : 'loading', owned: true};
    }
    /** A registered route's URL, or (no route) any https URL on the provider's registered origin. */
    private targetAllowed(provider: Provider, params: {route?: RouteClass; href: string}): boolean {
        return params.route === undefined ? originHref(params.href, provider) : routeClasses[params.route].provider === provider && routeAllowed(params.route, params.href);
    }
    async create(owner: OperationOwner, params: Params<'tab.create'>, deadline: LifecycleDeadline): Promise<Results<'tab.create'>> {
        if (!inputSchemas['tab.create'].check(params)) throw new TabLifecycleError('invalid-input');
        return this.transaction(deadline, async (state, save, check) => {
            const op = this.operation(state, owner);
            if (!this.targetAllowed(op.provider, params)) throw new TabLifecycleError('unauthorized-origin');
            if (this.stopped(op)) throw new TabLifecycleError('cleanup-unconfirmed');
            const prior = op.intents.find(i => i.intentId === params.intentId);
            // Intent IDs are single use, even after confirmed close. Never recreate on reconnect.
            if (prior) throw new TabLifecycleError('effect-unknown');
            if (op.provider === 'ihg') await this.retireExpiredIhg(state, save);
            if (op.provider === 'ihg') await this.retireAbsentIhgAnchor(state, deadline, save);
            if (op.provider === 'ihg' && state.anchor && (!sameTabOwner(state.anchor.owner, owner) || state.anchor.state === 'quarantined' || state.anchor.state === 'close-unconfirmed')) throw new TabLifecycleError('retained-resource-unresolved');
            if (op.provider === 'ihg' && state.operations.some(o => o.provider === 'ihg' && !sameTabOwner(o.owner, owner) && o.ended && o.intents.some(i => !i.closed))) throw new TabLifecycleError('retained-resource-unresolved');
            if (op.provider === 'ihg') await this.legacyAnchorAbsent(deadline);
            const permitted = await deadline.call(() => this.api.permissions.contains({permissions: ['scripting'], origins: [origins[op.provider] + '/*']}));
            if (!permitted) throw new TabLifecycleError('permission-required');
            const marriott = op.provider === 'marriott';
            const windowId = marriott ? await this.workWindow(deadline) : (await deadline.call(() => this.api.windows.getAll({windowTypes: ['normal']}))).find(w => w.type === 'normal' && Number.isSafeInteger(w.id))?.id;
            if (!Number.isSafeInteger(windowId)) throw new TabLifecycleError('internal-error');
            const item: DurableTabIntent = {intentId: params.intentId, owner: {...owner}, provider: op.provider, route: params.route ?? null,
                stage: 'intent-recorded', tab: null, tabId: null, stagingToken: lifecycleId(), quarantined: false, closed: false, closing: false, humanUntil: null, openerIntentId: null, providerNavigation: false};
            op.intents.push(item);
            await save(); // Intent precedes tabs.create, including its ambiguous/crashed return.
            try {
                check();
                if (this.closeClaims.has(this.ownerKey(owner))) throw new TabLifecycleError('cleanup-unconfirmed');
                const createKey = this.ownerKey(owner) + ':' + item.intentId;
                const tab = await deadline.call(() => {
                    const created = this.api.tabs.create({windowId: windowId!, url: this.staging(item), active: marriott});
                    created.catch(() => {});
                    this.creates.set(createKey, created);
                    return created;
                });
                check();
                if (!Number.isSafeInteger(tab.id) || tab.id! < 0 || this.removed.has(tab.id!)) throw new TabLifecycleError('cleanup-unconfirmed');
                item.tabId = tab.id!;
                item.tab = {kind: 'tab', id: lifecycleId()};
                item.stage = 'staging-created';
                await save();
                this.creates.delete(createKey);
                // A create response alone does not authorize navigation from another page.
                const staged = await this.read(item, deadline);
                // A visible staging URL must be this intent's; a hidden one (no tabs permission) relies on the tab ID.
                const shown = [staged.url, staged.pendingUrl].filter(href => href !== undefined && href !== '');
                if (shown.some(href => href !== this.staging(item))) throw new TabLifecycleError('ownership-mismatch');
                item.stage = 'ledger-recorded'; item.providerNavigation = true;
                await save();
                check();
                if (this.closeClaims.has(this.ownerKey(owner))) throw new TabLifecycleError('cleanup-unconfirmed');
                await deadline.call(() => this.api.tabs.update(item.tabId!, {url: params.href}));
                check();
                item.stage = 'navigated';
                await save();
                const current = await this.read(item, deadline);
                check();
                return this.publicState(item, current);
            } catch (error) {
                op.stopped = true;
                if (error instanceof TabLifecycleError && error.code === 'ownership-mismatch') item.quarantined = true;
                // If this checkpoint fails, the earlier incomplete intent still blocks creation.
                try { await save(); } catch { /* fail closed; retain durable uncertainty */ }
                throw error instanceof TabLifecycleError ? error : new TabLifecycleError('cleanup-unconfirmed');
            }
        });
    }
    /** Trusted in-worker handoff to N3/N5. Never return this numeric ID to a CLI. */
    resolve(owner: OperationOwner, handle: Handle, deadline: LifecycleDeadline): Promise<number> {
        return this.transaction(deadline, async (state, _save, check) => {
            const item = this.intent(this.operation(state, owner), handle);
            try { await this.read(item, deadline); check(); return item.tabId!; }
            catch (error) { throw error instanceof TabLifecycleError ? error : new TabLifecycleError('stale-handle'); }
        });
    }
    /** Trusted N3 recipe dispatch, never a wire navigation-by-handle API. N3
     * consumes the action/URL and supplies its source-specific atomic dispatch.
     * This ledger transaction owns the final removal/close/epoch checks. The
     * dispatch must use the bound Chrome document directly, never reenter N2. */
    navigateRegistered(owner: OperationOwner, handle: Handle,
        target: {recipe: keyof typeof urlNavigationRecipes; href: string; sourceHref: string},
        dispatch: (tabId: number) => Promise<void>, deadline: LifecycleDeadline): Promise<void> {
        return this.transaction(deadline, async (state, save, check) => {
            const op = this.operation(state, owner), item = this.intent(op, handle);
            const recipe = urlNavigationRecipes[target.recipe];
            if (!recipe || recipe.provider !== op.provider || !observedRoute(target.sourceHref, op.provider) ||
                !parseObservedUrl(recipe.route, target.href) || target.href.includes('#')) throw new TabLifecycleError('unauthorized-origin');
            if (this.stopped(op)) throw new TabLifecycleError('cleanup-unconfirmed');
            const current = await this.read(item, deadline);
            if (current.pendingUrl || current.url !== target.sourceHref) throw new TabLifecycleError('document-changed');
            check();
            if (this.removed.has(item.tabId!) || this.closeClaims.has(this.ownerKey(owner))) throw new TabLifecycleError('cleanup-unconfirmed');
            item.stage = 'ledger-recorded';
            try {
                await save(); // A crash/timeout cannot leave a replayable navigated intent.
                // Storage is asynchronous: recheck the original source after it.
                const latest = await this.read(item, deadline);
                if (latest.pendingUrl || latest.url !== target.sourceHref) throw new TabLifecycleError('document-changed');
                check();
                if (this.removed.has(item.tabId!) || this.closeClaims.has(this.ownerKey(owner))) throw new TabLifecycleError('cleanup-unconfirmed');
                // The fixed injection checks original document/node provenance
                // and assigns the registered URL synchronously. A separate
                // tabs.update after a node probe would create an unsafe gap.
                await deadline.call(() => dispatch(item.tabId!));
                check();
                if (this.removed.has(item.tabId!) || this.closeClaims.has(this.ownerKey(owner))) throw new TabLifecycleError('cleanup-unconfirmed');
                item.route = recipe.route; item.stage = 'navigated';
                await save();
            } catch {
                op.stopped = true;
                try { await save(); } catch { /* earlier checkpoint preserves uncertainty */ }
                throw new TabLifecycleError('effect-unknown');
            }
        });
    }
    state(owner: OperationOwner, handle: Handle, deadline: LifecycleDeadline): Promise<Results<'tab.state'>> {
        return this.transaction(deadline, async (state, _save, check) => {
            const item = this.intent(this.operation(state, owner), handle);
            try { const tab = await this.read(item, deadline); check(); return this.publicState(item, tab); }
            catch (error) { throw error instanceof TabLifecycleError ? error : new TabLifecycleError('stale-handle'); }
        });
    }
    private async closeItem(state: TabLedgerState, op: TabOperation, item: DurableTabIntent, deadline: LifecycleDeadline, save: () => Promise<void>, check: () => void): Promise<void> {
        if (item.closed) return;
        if (item.quarantined || item.owner.epoch !== state.epoch) throw new TabLifecycleError('epoch-unknown');
        item.closing = true;
        await save(); // Any crash/timeout from here blocks subsequent creation durably.
        try {
            const createKey = this.ownerKey(item.owner) + ':' + item.intentId, created = this.creates.get(createKey);
            if (item.tabId === null && created) {
                // Same worker and ledger epoch: settle the late completion of this intent's own create
                // within the cleanup deadline. Its returned ID identifies the tab this intent created.
                // A rejected create leaves only the existing staging-URL recovery below.
                const tab = await deadline.call(() => created.catch(() => undefined));
                check();
                if (tab && (!Number.isSafeInteger(tab.id) || tab.id! < 0 || this.removed.has(tab.id!))) throw new TabLifecycleError('cleanup-unconfirmed');
                // The ID proves which tab this intent created, not that it still shows staging: it may
                // since have navigated to a hidden foreign or human page. Use it only with positive
                // evidence that its top document is still this extension's staging page; otherwise
                // only the existing exact staging-URL recovery below remains.
                const shown = tab && await this.stagingShown(item, tab.id!, deadline);
                check();
                if (tab && shown) {
                    item.tabId = tab.id!;
                    item.tab = {kind: 'tab', id: lifecycleId()};
                    item.stage = 'staging-created';
                    await save();
                    this.creates.delete(createKey);
                }
            }
            if (item.tabId === null) {
                // The only pre-ledger recovery authority: a durable intent, a positively
                // continuous epoch and ONE exact extension staging URL with a private nonce.
                // No provider URL, marker or unrecorded tab grants ownership.
                const matches = (await deadline.call(() => this.api.tabs.query({}))).filter(t => t.url === this.staging(item) || t.pendingUrl === this.staging(item));
                check();
                if (matches.length > 1) item.quarantined = true;
                if (matches.length !== 1 || !Number.isSafeInteger(matches[0]!.id)) throw new TabLifecycleError('cleanup-unconfirmed');
                item.tabId = matches[0]!.id!;
                item.tab = {kind: 'tab', id: lifecycleId()};
                item.stage = 'staging-created';
                await save();
            }
            for (;;) {
                check();
                if (this.removed.has(item.tabId)) break;
                let tab: HotelTab;
                try { tab = await deadline.call(() => this.api.tabs.get(item.tabId!)); }
                catch (error) { if (absentTab(error, item.tabId)) break; throw error; }
                check();
                if (this.removed.has(item.tabId)) break;
                if (!this.safeTab(tab, item)) {
                    item.quarantined = true;
                    throw new TabLifecycleError('ownership-mismatch');
                }
                // With both URLs hidden, only the staging exception passed: the tab ID does not show that
                // the tab still displays staging (it may have navigated to a hidden foreign or human
                // page). Close it only on positive evidence; otherwise leave it, unconfirmed.
                const hidden = (href: string | undefined) => href === undefined || href === '';
                if (hidden(tab.url) && hidden(tab.pendingUrl)) {
                    if (!await this.stagingShown(item, item.tabId, deadline)) throw new TabLifecycleError('cleanup-unconfirmed');
                    check();
                }
                await deadline.call(() => this.api.tabs.remove(item.tabId!)).catch(error => { if (!absentTab(error, item.tabId!)) throw error; });
                check();
                // Confirm absence, including Chrome's acknowledged-but-not-yet-removed case.
                if (this.removed.has(item.tabId)) break;
                try { await deadline.call(() => this.api.tabs.get(item.tabId!)); }
                catch (error) { if (absentTab(error, item.tabId)) break; throw error; }
                await deadline.pause(25);
            }
            item.closed = true;
            item.closing = false;
            if (state.anchor && sameTabOwner(state.anchor.owner, item.owner) && state.anchor.intentId === item.intentId) state.anchor = null;
            await save();
        } catch {
            op.stopped = true;
            if (state.anchor && sameTabOwner(state.anchor.owner, op.owner) && state.anchor.intentId === item.intentId) state.anchor.state = item.quarantined ? 'quarantined' : 'close-unconfirmed';
            try { await save(); } catch { /* the durable closing flag remains */ }
            throw new TabLifecycleError('cleanup-unconfirmed');
        }
    }
    close(owner: OperationOwner, handle: Handle, deadline: LifecycleDeadline): Promise<Results<'tab.close'>> {
        const release = this.claimClose(owner);
        // Cleanup deliberately ignores cancellation, but never renews the absolute end.
        const cleanup = new LifecycleDeadline(deadline.end);
        return this.transaction(cleanup, async (state, save, check) => {
            const op = this.operation(state, owner);
            const item = op.intents.find(i => handle.kind === 'tab' && i.tab?.id === handle.id);
            if (!item) throw new TabLifecycleError('ownership-mismatch');
            await this.closeItem(state, op, item, cleanup, save, check);
            release();
            return {confirmed: true};
        });
    }
    /** Explicit logical operation end, not socket disconnect. Retained anchors are
     * excluded; everything else, including incomplete staging intents, is settled.
     * Old/quarantined records remain untouched, and no deadline starts afresh. */
    end(owner: OperationOwner, deadline: LifecycleDeadline): Promise<boolean> {
        this.claimClose(owner);
        this.cleanupEnds.set(this.ownerKey(owner), deadline.end);
        for (const event of this.eventWork.values()) if (sameTabOwner(event.owner, owner)) event.deadline.tighten(deadline.end);
        const cleanup = new LifecycleDeadline(deadline.end);
        return this.transaction(cleanup, async (state, save, check) => {
            const op = this.operation(state, owner);
            for (const pending of this.pendingLineage.values()) if (sameTabOwner(pending.owner, owner) && !op.intents.some(i => i.intentId === pending.intent.intentId)) op.intents.push(structuredClone(pending.intent));
            op.ended = true;
            await save();
            let complete = true;
            for (const item of op.intents) {
                const anchor = state.anchor;
                if (anchor && sameTabOwner(anchor.owner, owner) && anchor.intentId === item.intentId && anchor.state === 'retained') {
                    anchor.previousLeaseEnded = true;
                    await save();
                    continue;
                }
                try { await this.closeItem(state, op, item, cleanup, save, check); }
                catch { complete = false; }
            }
            return complete;
        }).then(async complete => {
            // Events raised while remove() was pending queue after that transaction.
            // Drain outside it, using the SAME end, before claiming cleanup complete.
            try {
                for (;;) {
                    const work = [...this.eventWork].filter(([, event]) => sameTabOwner(event.owner, owner)).map(([promise]) => promise);
                    if (!work.length) break;
                    const results = await cleanup.call(() => Promise.all(work));
                    if (results.some(result => !result)) complete = false;
                }
                const settled = await this.transaction(cleanup, async state => {
                    const op = this.operation(state, owner);
                    return op.intents.every(item => item.closed || state.anchor?.state === 'retained' && sameTabOwner(state.anchor.owner, owner) && state.anchor.intentId === item.intentId);
                });
                if (complete && settled) {
                    this.cleanupEnds.delete(this.ownerKey(owner));
                    this.closeClaims.delete(this.ownerKey(owner));
                    for (const [id, pending] of this.pendingLineage) if (sameTabOwner(pending.owner, owner)) this.pendingLineage.delete(id);
                }
                return complete && settled;
            } catch { return false; }
        }).catch(() => false);
    }
    /** R-compose settlement: whether every tab this operation ever owned is
     * confirmed closed. A retained anchor is still open (end() excludes it). */
    allClosed(owner: OperationOwner, deadline: LifecycleDeadline): Promise<boolean> {
        return this.transaction(deadline, async state => this.operation(state, owner).intents.every(item => item.closed));
    }
    retain(owner: OperationOwner, handle: Handle, deadline: LifecycleDeadline): Promise<Results<'tab.retain'>> {
        return this.transaction(deadline, async (state, save, check) => {
            const op = this.operation(state, owner), item = this.intent(op, handle);
            if (op.provider !== 'ihg') throw new TabLifecycleError('unauthorized-action');
            await this.legacyAnchorAbsent(deadline);
            if (this.stopped(op)) throw new TabLifecycleError('cleanup-unconfirmed');
            const prior = state.anchor;
            if (prior && (!sameTabOwner(prior.owner, owner) || prior.intentId !== item.intentId || !['retained', 'claimed'].includes(prior.state))) throw new TabLifecycleError('retained-resource-unresolved');
            const shown = await this.read(item, deadline); check();
            // Provenance for a later epoch: the top-level document of this owned tab, pinned to
            // the validated URL (as the executor pins documents) between two ownership/URL
            // validations that see the same URL. Without it the anchor is still retained, but a
            // later epoch can only abandon it, never recover it.
            let documentId: string | undefined;
            try {
                const results = await this.probe({tabId: item.tabId!, frameIds: [0]}, shown.url ?? '', deadline);
                const [only] = results;
                if (shown.url && results.length === 1 && only!.result === true && typeof only!.documentId === 'string' && only!.documentId.length > 0 && only!.documentId.length <= 128) documentId = only!.documentId;
            } catch { /* no evidence */ }
            const after = await this.read(item, deadline); check();
            if (after.url !== shown.url || after.pendingUrl) documentId = undefined;
            const resource = prior?.resource ?? {kind: 'retained-resource' as const, id: lifecycleId()};
            state.anchor = {resource, installationId: state.installationId, epoch: state.epoch, provider: 'ihg', purpose: 'ihg-anchor',
                state: 'retained', continuityProven: true, previousLeaseEnded: false, owner: {...owner}, intentId: item.intentId, ...documentId ? {documentId} : {}};
            await save();
            return {resource: {...resource}};
        });
    }
    adopt(owner: OperationOwner, resource: Handle, deadline: LifecycleDeadline): Promise<Results<'tab.adopt'>> {
        return this.transaction(deadline, async (state, save, check) => {
            const op = this.operation(state, owner), anchor = state.anchor;
            if (op.provider !== 'ihg' || resource.kind !== 'retained-resource' || !anchor || anchor.resource.id !== resource.id) throw new TabLifecycleError('ownership-mismatch');
            if (this.stopped(op)) throw new TabLifecycleError('retained-resource-unresolved');
            if (anchor.epoch !== state.epoch) return this.recover(state, op, anchor, deadline, save, check);
            if (!retainedResourceAdmissible(anchor, state.installationId, state.epoch)) throw new TabLifecycleError('retained-resource-unresolved');
            const previous = state.operations.find(o => sameTabOwner(o.owner, anchor.owner));
            const old = previous?.intents.find(i => i.intentId === anchor.intentId);
            if (!old || !previous?.ended || previous.stopped || old.closed || old.quarantined || old.closing || previous.intents.some(i => i !== old && !i.closed)) throw new TabLifecycleError('retained-resource-unresolved');
            let tab: HotelTab;
            const verifyRoot = async () => {
                try { const current = await this.read(old, deadline); check(); return current; }
                catch {
                    anchor.state = 'quarantined'; anchor.continuityProven = false;
                    await save();
                    throw new TabLifecycleError('retained-resource-unresolved');
                }
            };
            await verifyRoot();
            // Chrome may have created a popup immediately before a worker died,
            // before its event could be journaled. Recover only browser-reported
            // live opener chains rooted in this proven-epoch anchor. Never infer
            // lineage from a URL or touch unknown/old-session records.
            const tabs = await deadline.call(() => this.api.tabs.query({}));
            check();
            // The query can race root removal/reuse. Validate again BEFORE any
            // returned opener ID is allowed to grant child ownership.
            tab = await verifyRoot();
            const lineage = new Map<number, DurableTabIntent>([[old.tabId!, old]]);
            let discovered = false, changed = true;
            while (changed) {
                check();
                changed = false;
                for (const tab of tabs) {
                    const parent = lineage.get(tab.openerTabId ?? -1);
                    if (!parent || !Number.isSafeInteger(tab.id) || this.removed.has(tab.id!) || this.removed.has(tab.openerTabId!) || lineage.has(tab.id!)) continue;
                    const known = previous.intents.find(i => i.tabId === tab.id && !i.closed);
                    const child: DurableTabIntent = known ?? {...old, intentId: lifecycleId(), tabId: tab.id!, tab: {kind: 'tab', id: lifecycleId()}, stagingToken: lifecycleId(), openerIntentId: parent.intentId, humanUntil: null, providerNavigation: true};
                    lineage.set(tab.id!, child); changed = true;
                    if (!known) { previous.intents.push(child); discovered = true; }
                }
            }
            if (discovered) {
                previous.stopped = true;
                anchor.state = 'close-unconfirmed';
                await save();
                throw new TabLifecycleError('retained-resource-unresolved');
            }
            return this.transfer(state, op, anchor, previous, old, tab, false, save);
        });
    }
    /** Accepted IHG anchor rule, recovery half: after a ledger epoch change the retained anchor
     * is reused ONLY when its recorded top-level document is positively identified by a
     * documentIds-targeted, value-free probe (Chrome refuses to run it anywhere else) and the
     * epoch invalidation found it cleanly retained. Tab-ID-only injection is never a fallback;
     * a URL match alone never recovers. A missing tab, a replaced/restored document or a reused
     * tab ID all fail the probe without executing anything and leave the record for the next
     * tab.create to retire. Recovery transfers only the root tab to the current operation;
     * the old operation, its handles and its other intents are retired, never revived. */
    private async recover(state: TabLedgerState, op: TabOperation, anchor: NonNullable<TabLedgerState['anchor']>, deadline: LifecycleDeadline, save: () => Promise<void>, check: () => void): Promise<Results<'tab.adopt'>> {
        const unresolved = () => new TabLifecycleError('retained-resource-unresolved');
        const previous = state.operations.find(o => sameTabOwner(o.owner, anchor.owner));
        const old = previous?.intents.find(i => i.intentId === anchor.intentId);
        const documentId = anchor.documentId;
        if (anchor.recoverable !== true || documentId === undefined || anchor.installationId !== state.installationId || !previous || !old || old.closed || old.closing || old.tabId === null || this.removed.has(old.tabId)) throw unresolved();
        const tabId = old.tabId;
        let results: Awaited<ReturnType<HotelTabLifecycle['probe']>>;
        // The URL is unknown before proof (the tab is not read), so the pin's Boolean is
        // meaningless here (args ['']); the proof is exactly one result from the recorded
        // document, which Chrome guarantees only that document can produce.
        try { results = await this.probe({tabId, documentIds: [documentId]}, '', deadline); } catch { throw unresolved(); }
        check();
        if (results.length !== 1 || results[0]!.documentId !== documentId) throw unresolved();
        // Only after the document proof: the normal live-tab validation of the owned root.
        let tab: HotelTab;
        try { tab = await deadline.call(() => this.api.tabs.get(tabId)); } catch { throw unresolved(); }
        check();
        if (this.removed.has(tabId) || tab.pendingUrl || !this.safeTab(tab, old)) throw unresolved();
        return this.transfer(state, op, anchor, previous, old, tab, true, save);
    }
    /** The one atomic anchor handoff (same-epoch adoption and cross-epoch recovery): the old
     * root loses authority, the current operation gets a fresh intent and handle on the same
     * physical tab, and the anchor is claimed in the current epoch under the same resource ID.
     * `retire` removes the expired owner operation instead of keeping its closed root. */
    private async transfer(state: TabLedgerState, op: TabOperation, anchor: NonNullable<TabLedgerState['anchor']>, previous: TabOperation, old: DurableTabIntent, tab: HotelTab, retire: boolean, save: () => Promise<void>): Promise<Results<'tab.adopt'>> {
        const oldOwner = {...anchor.owner}, owner = op.owner;
        if (this.closeClaims.has(this.ownerKey(oldOwner))) throw new TabLifecycleError('retained-resource-unresolved');
        old.closed = true; // Atomic transfer; old handles lose authority.
        const item: DurableTabIntent = {...old, owner: {...owner}, intentId: lifecycleId(), tab: {kind: 'tab', id: lifecycleId()}, stagingToken: lifecycleId(), closed: false, closing: false, quarantined: false, providerNavigation: true};
        op.intents.push(item);
        if (retire) state.operations = state.operations.filter(o => o !== previous);
        Object.assign(anchor, {owner: {...owner}, epoch: owner.epoch, intentId: item.intentId, previousLeaseEnded: false, continuityProven: true, state: 'claimed'});
        delete anchor.documentId; delete anchor.recoverable;
        await save();
        // An event may have arrived while the transfer write was pending and
        // captured the previous owner. Keep the slot blocked until settlement.
        if (this.closeClaims.has(this.ownerKey(oldOwner))) {
            op.stopped = true; anchor.state = 'close-unconfirmed';
            await save();
            throw new TabLifecycleError('retained-resource-unresolved');
        }
        return this.publicState(item, tab);
    }
    /** N5 waits using this persisted absolute end. Reconnect/progress cannot renew
     * it. Presentation is authorized ONLY for sign-in; no price-page activation. */
    async presentSignIn(owner: OperationOwner, params: Params<'human.wait'>, deadline: LifecycleDeadline): Promise<number> {
        return (await this.present(owner, params, deadline)).until;
    }
    private present(owner: OperationOwner, params: Params<'human.wait'>, deadline: LifecycleDeadline): Promise<{until: number; tabId: number; href: string; provider: Provider}> {
        if (!inputSchemas['human.wait'].check(params)) throw new TabLifecycleError('invalid-input');
        return this.transaction(deadline, async (state, save, check) => {
            const op = this.operation(state, owner), item = this.intent(op, params.tab);
            if (op.ended || item.route === null || !['hilton.login', 'marriott.login', 'ihg.home'].includes(item.route)) throw new TabLifecycleError('unauthorized-action');
            const tab = await this.read(item, deadline); check();
            const presentable = !!tab.url && (routeAllowed(item.route, tab.url) || item.route === 'hilton.login' && !!parseObservedUrl(item.route, tab.url));
            if (!tab.url || !presentable || tab.pendingUrl !== undefined || !Number.isSafeInteger(tab.windowId)) throw new TabLifecycleError('unauthorized-action');
            item.humanUntil = Math.min(item.humanUntil ?? Date.now() + bounds.humanWaitMs, deadline.end, Date.now() + (params.durationMs ?? bounds.humanWaitMs));
            if (Date.now() >= item.humanUntil) throw new TabLifecycleError('timeout');
            await save();
            const human = new LifecycleDeadline(Math.min(deadline.end, item.humanUntil), deadline.signal);
            check();
            await human.call(() => this.api.tabs.update(item.tabId!, {active: true}));
            check();
            await human.call(() => this.api.windows.update(tab.windowId!, {focused: true}));
            check();
            return {until: item.humanUntil, tabId: item.tabId!, href: tab.url, provider: op.provider};
        });
    }
    /** R-compose `human.wait`: present the owned sign-in tab (its start route must
     * match the intent), then wait within the persisted human window, following the
     * human's own in-tab navigation (provider sign-in pages, other origins) without
     * refusing it. `completed`: after leaving the presented page, the tab settles on a
     * registered route of the provider (e.g. Hilton login → account, or IHG home →
     * sign-in → home). `closed`: the human closed the tab. Neither is account proof;
     * the CLI proves afresh. The tab is only observed, never injected or navigated. */
    async humanWait(owner: OperationOwner, params: Params<'human.wait'>, deadline: LifecycleDeadline): Promise<'completed' | 'closed'> {
        const {until, tabId, href, provider} = await this.present(owner, params, deadline);
        const human = new LifecycleDeadline(Math.min(deadline.end, until), deadline.signal);
        const registered = (url: string) => (Object.keys(routeClasses) as (keyof typeof routeClasses)[]).some(route => routeClasses[route].provider === provider && routeAllowed(route, url)) || signInLanding(provider, url);
        let departed = false;
        for (;;) {
            if (this.removed.has(tabId)) return 'closed';
            let tab: HotelTab;
            try { tab = await human.call(() => this.api.tabs.get(tabId)); }
            catch (error) { if (absentTab(error, tabId)) return 'closed'; throw error; }
            const current = tab.pendingUrl ?? tab.url;
            if (current !== href) departed = true;
            if (departed && tab.status === 'complete' && tab.pendingUrl === undefined && tab.url && registered(tab.url)) {
                try { if (new URL(tab.url).origin === origins[provider]) return 'completed'; } catch { /* keep waiting */ }
            }
            await human.pause(500);
        }
    }
    /** R-compose `tab.navigate`: the owned tab to a registered route, like the
     * create path's provider navigation. The ledger checkpoint precedes the effect;
     * any failure after it stops creation and reports `effect-unknown`. */
    navigate(owner: OperationOwner, params: Params<'tab.navigate'>, deadline: LifecycleDeadline): Promise<Results<'tab.navigate'>> {
        if (!inputSchemas['tab.navigate'].check(params)) throw new TabLifecycleError('invalid-input');
        return this.transaction(deadline, async (state, save, check) => {
            const op = this.operation(state, owner), item = this.intent(op, params.tab);
            if (!this.targetAllowed(op.provider, params)) throw new TabLifecycleError('unauthorized-origin');
            if (this.stopped(op)) throw new TabLifecycleError('cleanup-unconfirmed');
            await this.read(item, deadline); check();
            if (this.closeClaims.has(this.ownerKey(owner))) throw new TabLifecycleError('cleanup-unconfirmed');
            item.stage = 'ledger-recorded';
            try {
                await save();
                const update = () => this.api.tabs.update(item.tabId!, {url: params.href});
                await deadline.call(() => this.dispatchEffect ? this.dispatchEffect(deadline, update) : update());
                check();
                item.route = params.route ?? null; item.stage = 'navigated';
                await save();
                const current = await this.read(item, deadline);
                check();
                return this.publicState(item, current);
            } catch {
                op.stopped = true;
                try { await save(); } catch { /* earlier checkpoint preserves uncertainty */ }
                throw new TabLifecycleError('effect-unknown');
            }
        });
    }
    /** R-compose `tab.wait`: poll the owned tab until Chrome reports it complete.
     * Chrome tab status has no interactive phase: while it reports loading, an
     * `interactive` wait asks `interactive` (the composition, which owns document
     * identity) whether a newly committed document's DOM is interactive, and
     * returns its answer. Without it, both levels wait for `complete`. The
     * absolute deadline bounds the wait. 2.10.1c: the callback's answer may also be
     * the composition's explicit, separately guarded `pageDisposition: 'unregistered'`
     * result (document and route null); it ends the interactive wait as returned. */
    async wait(owner: OperationOwner, params: Params<'tab.wait'>, deadline: LifecycleDeadline,
        interactive?: (current: Results<'tab.state'>) => Promise<Results<'tab.state'> | undefined>): Promise<Results<'tab.wait'>> {
        if (!inputSchemas['tab.wait'].check(params)) throw new TabLifecycleError('invalid-input');
        for (;;) {
            const current = await this.state(owner, params.tab, deadline);
            if (current.ready === 'complete') return current;
            const ready = params.ready === 'interactive' ? await interactive?.(current) : undefined;
            if (ready) return ready;
            await deadline.pause(params.pollMs ?? bounds.pollDefaultMs);
        }
    }
}
