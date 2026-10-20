/** R-compose composite executor: one N1 PrimitiveExecutor dispatching by method to
 * N3's HotelPrimitives, N5's HotelCredentialChannel and N2's HotelTabLifecycle
 * (through the tab adapter below).
 *
 * Ownership. N1 owners carry the worker-instance session epoch; the N2 ledger
 * carries its own browser-session epoch. The adapter keeps `clientId:operationId`
 * and substitutes the current ledger epoch, so each admitted operation has one
 * ledger record. An operation is registered with N2 before its first browser
 * method. Tab results are bound to the operation and carry N3's pinned document
 * handle from the same execution context once Chrome reports the tab complete, or,
 * while Chrome still reports loading, once a newly committed document itself reports
 * readyState `interactive` (`ready: 'interactive'`).
 *
 * Attachment (2.10.1) is optional and separate from the lifecycle step. The lifecycle
 * result (create/navigate/adopt/state/wait) is authoritative; the document attachment
 * runs within the same command deadline minus a transport reserve, and when only the
 * attachment runs out of time the actually acquired lifecycle state is returned with
 * `document: null`. A lifecycle step that fails or times out keeps its own error.
 *
 * Settlement (C/README.md): primitives settle first (pending injections, observers,
 * isolated document state), then N2 `end` with the same absolute deadline. Only when
 * `end` confirms every owned tab closed may an uncertain primitive state be
 * discarded through the trusted `confirmClosedTabs` hook. */
import {errorCodes, extendedCapabilities, methods, type Command, type Handle, type Method, type OperationOwner, type Params, type Results} from '../contract.js';
import type {Provider} from '../policy-schema.js';
import {HotelPrimitives, primitiveCapabilities, type PrimitiveInjections} from '../primitives/executor.js';
import {HotelCredentialChannel} from '../credentials/channel.js';
import {HotelFixedSubmission} from '../credentials/submission.js';
import {connectorIdentityStore} from '../credentials/bootstrap.js';
import type {ExecutionContext, PrimitiveExecutor} from '../transport/session.js';
import {ConnectorError} from '../transport/wire.js';
import {HotelTabLifecycle} from '../../tab-lifecycle.js';
import {LifecycleDeadline} from '../../tab-lifecycle-deadline.js';
import {sameTabOwner} from '../../owned-tab-ledger.js';
import type {HotelBrowserApi} from '../../runtime.js';
import type {RuntimeApi} from './api.js';
import {AttachmentTimer} from '../primitives/refusal-diagnostics.js';
import {ownerKey as primitiveOwnerKey} from '../primitives/common.js';

export const composedMethods = ['tab.create', 'tab.navigate', 'tab.state', 'tab.wait', 'tab.retain', 'tab.adopt', 'tab.close', 'human.wait'] as const;
const ownerKey = (owner: OperationOwner) => owner.clientId + ':' + owner.operationId + ':' + owner.epoch;
/** The part of a command's remaining budget kept back from an optional attachment so its
 * lifecycle result still reaches the client before the transport deadline: a quarter of
 * the remaining time, at most 1 s. */
export const attachmentReserveMaxMs = 1000;
const attachmentEnd = (deadline: number, now = Date.now()) => deadline - Math.min(attachmentReserveMaxMs, Math.floor(Math.max(0, deadline - now) / 4));
const fixed = (error: unknown): ConnectorError => {
    if (error instanceof ConnectorError) return error;
    const code = (error as {code?: unknown} | null)?.code;
    return new ConnectorError(typeof code === 'string' && (errorCodes as readonly string[]).includes(code) ? code as ConnectorError['code'] : 'internal-error');
};

export class ComposedExecutor implements PrimitiveExecutor {
    readonly capabilities: readonly string[];
    readonly primitives: HotelPrimitives;
    readonly channel: HotelCredentialChannel;
    private readonly registered = new Set<string>();
    /** Per owned tab: the document handle last seen while Chrome reported the tab complete. */
    private readonly settled = new Map<string, string>();
    /** The command behind each lifecycle deadline this executor hands to N2, so a probe N2
     * injects under it is admitted, tracked and settled as that command's work (contract 5a). */
    private readonly commands = new WeakMap<LifecycleDeadline, ExecutionContext>();
    constructor(private readonly api: RuntimeApi, readonly lifecycle: HotelTabLifecycle, injections?: PrimitiveInjections) {
        const browser = api as unknown as HotelBrowserApi;
        this.primitives = new HotelPrimitives(browser, {
            resolve: (owner, handle, deadline) => lifecycle.resolve(this.ledgerOwner(owner), handle, deadline),
            navigateRegistered: (owner, handle, target, dispatch, deadline) => lifecycle.navigateRegistered(this.ledgerOwner(owner), handle, target, dispatch, deadline),
        }, [...primitiveCapabilities, ...extendedCapabilities], injections);
        // Contract 5a: every lifecycle probe injection is admitted through N3's per-tab physical
        // fence and tracking, owned by the command that asked for it (a recovery probe into a
        // tab the operation does not yet own is settled by that operation, never by closure).
        lifecycle.injectProbe = (tabId, deadline, start) => {
            const context = this.commands.get(deadline);
            return this.primitives.injectLifecycle(tabId, context, !!context && this.ownsTab(context, tabId), start);
        };
        // Contract 5a: N2's effect (`tabs.update` in tab.navigate) is dispatched here: the
        // requesting command's authority is revalidated synchronously after the transaction's
        // asynchronous preflight, and the raw promise is that command's physical work, so its
        // settlement fence lasts until Chrome settles it.
        lifecycle.dispatchEffect = (deadline, start) => {
            const context = this.commands.get(deadline);
            context?.dispatching?.();
            const pending = start();
            context?.physical?.(pending);
            return pending;
        };
        this.channel = new HotelCredentialChannel(connectorIdentityStore(api.storage.local), new HotelFixedSubmission(browser, this.primitives));
        this.capabilities = [...new Set([...this.primitives.capabilities, ...this.channel.capabilities, ...composedMethods.map(method => methods[method].capability)])];
    }
    /** Whether the ledger currently records `tabId` as an open owned tab of this command's operation. */
    private ownsTab(context: ExecutionContext, tabId: number): boolean {
        try { const parent = this.lifecycle.ledger.parent(tabId); return !!parent && sameTabOwner(parent.owner, this.ledgerOwner(context.owner)); }
        catch { return false; }
    }
    /** The N2 ledger owner of an N1 owner: same client and operation, ledger epoch. */
    ledgerOwner(owner: OperationOwner): OperationOwner {
        const epoch = this.lifecycle.ledger.epoch;
        if (!epoch) throw new ConnectorError('epoch-unknown');
        return {clientId: owner.clientId, operationId: owner.operationId, epoch};
    }
    async execute(command: Command, context: ExecutionContext): Promise<unknown> {
        try {
            const owner = this.ledgerOwner(context.owner), deadline = new LifecycleDeadline(context.deadline, context.signal);
            this.commands.set(deadline, context);
            const key = ownerKey(context.owner);
            if (!this.registered.has(key)) { await this.lifecycle.register(owner, context.provider, deadline); this.registered.add(key); }
            switch (command.method) {
                case 'credentials.submit': return await this.channel.execute(command, context);
                case 'tab.create': return await this.observed(command.method, context, () => this.lifecycle.create(owner, command.params as Params<'tab.create'>, deadline));
                // Contract 5a: an effect already uncertain is refused before the lifecycle step; the
                // step revalidates at its real effect (`beforeEffect`) and only then is the
                // navigation dispatched, after which a wait of its optional attachment for a fenced
                // tab never relabels it as never dispatched.
                case 'tab.navigate': context.admitted?.();
                    return await this.observed(command.method, context, () => this.lifecycle.navigate(owner, command.params as Params<'tab.navigate'>, deadline));
                case 'tab.state': {
                    const params = command.params as Params<'tab.state'>;
                    return await this.observed(command.method, context, () => this.lifecycle.state(owner, params.tab, deadline), undefined, undefined, params.observeUnregistered === true);
                }
                case 'tab.wait': {
                    // Lifecycle polling; an interactive wait attaches (serialized, never overlapping)
                    // only while Chrome reports loading, a complete wait only once at the end.
                    // The successful poll's attachment timing is recorded once, together with the
                    // whole wait's lifecycle phase (see observed()).
                    // 2.10.1c: an opted-in interactive wait also ends on the explicit, separately
                    // guarded unregistered-page disposition (never on a null route or document).
                    let interactive: AttachmentTimer | undefined;
                    const params = command.params as Params<'tab.wait'>, observe = params.observeUnregistered === true;
                    return await this.observed(command.method, context, () => this.lifecycle.wait(owner, params, deadline, async current => {
                        if (observe && current.route === null) {
                            // An opted-in request keeps the guarded location fact on an unregistered path.
                            context.bindHandle({handle: current.tab, tab: current.tab.id, connected: true, quarantined: false});
                            const observed = await this.unregistered(current, context);
                            return observed.pageDisposition === 'unregistered' ? observed : undefined;
                        }
                        const timer = new AttachmentTimer();
                        const attached = await this.attach(current, context, command.method, timer, result => result.ready === 'interactive');
                        if (attached.ready === 'interactive') { interactive = timer; return attached; }
                        const observed = observe ? await this.unregistered(attached, context) : attached;
                        return observed.pageDisposition === 'unregistered' ? observed : undefined;
                    }), state => state.ready === 'complete' || state.document !== null, () => interactive, observe);
                }
                // The provenance pin injects into the tab: it runs inside N3's per-tab fence.
                case 'tab.retain': { const tab = (command.params as Params<'tab.retain'>).tab as Handle & {kind: 'tab'};
                    return await this.primitives.fenced(tab, context, () => this.lifecycle.retain(owner, tab, deadline)); }
                case 'tab.adopt': return await this.observed(command.method, context, () => this.lifecycle.adopt(owner, (command.params as Params<'tab.adopt'>).resource, deadline));
                case 'tab.close': return await this.lifecycle.close(owner, (command.params as Params<'tab.close'>).tab, deadline);
                case 'human.wait': return {ended: await this.lifecycle.humanWait(owner, command.params as Params<'human.wait'>, deadline)} satisfies Results<'human.wait'>;
                default: return await this.primitives.execute(command, context);
            }
        } catch (error) { throw fixed(error); }
    }
    /** Run one lifecycle step (its own errors, including a read timeout, propagate unchanged),
     * then the optional attachment of its authoritative result when `attachable` says so.
     * Records one closed timing record per attachment (or per failed lifecycle step). */
    private async observed(method: Method, context: ExecutionContext, lifecycle: () => Promise<Results<'tab.state'>>,
        attachable: (state: Results<'tab.state'>) => boolean = () => true, attachedTimer?: () => AttachmentTimer | undefined, observe = false): Promise<Results<'tab.state'>> {
        const timer = new AttachmentTimer();
        let state: Results<'tab.state'>;
        try { state = await timer.measure('lifecycle', lifecycle); }
        catch (error) { this.record(context, method, timer); throw error; }
        if (state.document !== null || state.pageDisposition !== undefined || !attachable(state)) {
            // An interactive wait already attached inside its poll: one record joins that
            // attachment's phases with this lifecycle phase. A loading wait result is final.
            if (state.document === null) context.bindHandle({handle: state.tab, tab: state.tab.id, connected: true, quarantined: false});
            const attached = state.document !== null ? attachedTimer?.() : undefined;
            if (attached) { if (timer.phases.lifecycle) attached.phases.lifecycle = timer.phases.lifecycle; this.record(context, method, attached); }
            else this.record(context, method, timer);
            return state;
        }
        // An opted-in request (account flows) keeps the guarded location fact on an unregistered
        // path; every other request binds the any-page channel's route-null document there.
        if (observe && state.route === null) {
            context.bindHandle({handle: state.tab, tab: state.tab.id, connected: true, quarantined: false});
            this.record(context, method, timer);
            return this.unregistered(state, context);
        }
        const attached = await this.attach(state, context, method, timer);
        return observe ? this.unregistered(attached, context) : attached;
    }
    /** 2.10.1c (contract 4c): only for a request that opted in, and only when the attachment
     * found no registered document and the tab satisfies no registered route, the separately
     * guarded location observation (fixed generic pin and readiness probes, under the same
     * command deadline minus the transport reserve). Its proof adds the closed disposition;
     * anything inconclusive, including the attachment-style bound running out, returns the
     * lifecycle state unchanged. Cancellation and the command deadline stay terminal. */
    private async unregistered(state: Results<'tab.state'>, context: ExecutionContext): Promise<Results<'tab.state'>> {
        if (state.document !== null || state.route !== null || state.ready === 'unavailable') return state;
        try {
            const ready = await this.primitives.observeUnregistered(state.tab as Handle & {kind: 'tab'}, {...context, deadline: attachmentEnd(context.deadline)}, state.ready !== 'complete');
            return ready ? {...state, document: null, route: null, ready, pageDisposition: 'unregistered'} : state;
        } catch (error) {
            if (fixed(error).code === 'timeout' && !context.signal.aborted && Date.now() < context.deadline) return state;
            throw error;
        }
    }
    private record(context: ExecutionContext, method: Method, timer: AttachmentTimer): void {
        try { this.primitives.refusals.attachment(primitiveOwnerKey(context.owner), {provider: context.provider, method}, timer.phases); } catch { /* diagnostics never affect execution */ }
    }
    /** Bind the owned tab handle in this context, then pin its exact Chrome document:
     * once Chrome reports the tab complete, or while it reports loading, once the
     * pinned document is a newly committed one whose own `document.readyState` is
     * `interactive`. Optional: the attachment's own timeout returns `state` without a
     * document; cancellation and every other failure keep their existing outcome. */
    private async attach(state: Results<'tab.state'>, context: ExecutionContext, method: Method, timer = new AttachmentTimer(),
        deferred?: (result: Results<'tab.state'>) => boolean): Promise<Results<'tab.state'>> {
        let result: Results<'tab.state'> | undefined;
        context.bindHandle({handle: state.tab, tab: state.tab.id, connected: true, quarantined: false});
        const key = ownerKey(context.owner) + ':' + state.tab.id;
        const attachment = {...context, deadline: attachmentEnd(context.deadline)};
        try {
            // N3 pins the committed provider-origin document (packaged pin probe; Chrome
            // reports its documentId) and refuses a pending navigation or foreign page.
            // Chrome reports loading: without the tabs permission a pending navigation to a
            // foreign destination is hidden while the outgoing document stays current, so a
            // missing pendingUrl proves nothing. Positive commit evidence instead: the
            // document is not the one the tab showed when Chrome last reported it complete,
            // and its own readyState is still `interactive` (it is mid-load itself; a complete
            // DOM under a loading tab may be navigating away). A newly bound document's
            // readiness is the document kernel's own `pin` reply; an existing binding asks the
            // generic exact-document readiness probe (a replacement fails it). Never a
            // previous attachment's readiness.
            const {document, ready} = await timer.measure('attachment', () => this.primitives.attachDocument(state.tab as Handle & {kind: 'tab'}, attachment,
                {timer, readiness: id => state.ready !== 'complete' && this.settled.get(key) !== id}));
            if (state.ready === 'complete') { this.settled.set(key, document.id); this.primitives.noteComplete(context, state.tab, document); this.primitives.refusals.documentReady(document.id, false); return result = {...state, document}; }
            if (this.settled.get(key) === document.id) return result = state;
            // B2-P diagnostics only: whether this document handle was first handed out at `interactive`.
            if (ready === 'interactive') this.primitives.refusals.documentReady(document.id, true);
            return result = ready === 'interactive' ? {...state, ready: 'interactive', document} : state;
        } catch (error) {
            const code = fixed(error).code;
            // An unregistered page, a pending navigation or a mid-replacement has no document yet.
            if (['unauthorized-origin', 'document-changed'].includes(code)) return state;
            // Only the attachment's own bound ran out (not the command's deadline or a
            // cancellation): inconclusive observation, the lifecycle state without a document.
            if (code === 'timeout' && !context.signal.aborted && Date.now() < context.deadline) return state;
            throw error;
        } finally {
            timer.close(timer.phases.attachment?.outcome ?? 'failed');
            // A deferred (successful interactive-wait) attachment is recorded by observed() with its lifecycle phase.
            if (!(result && deferred?.(result))) this.record(context, method, timer);
        }
    }
    discardResult(owner: OperationOwner, resultId: string): number | undefined { return this.primitives.discardResult(owner, resultId); }
    async settle(owner: OperationOwner, deadline: number): Promise<boolean> {
        let primitives = await this.primitives.settle(owner, deadline);
        const credentials = await this.channel.settle(owner);
        let tabs = true, closed = false;
        const key = ownerKey(owner);
        if (this.registered.has(key)) {
            try {
                const ledgerOwner = this.ledgerOwner(owner);
                tabs = await this.lifecycle.end(ledgerOwner, new LifecycleDeadline(deadline));
                // end() succeeds while leaving a retained anchor open; only a proven
                // closure of every owned tab may discard unresolved primitive state.
                closed = tabs && !primitives && await this.lifecycle.allClosed(ledgerOwner, new LifecycleDeadline(deadline));
            } catch { tabs = false; }
        }
        // Closure of the operation's own tabs discharges its primitive state unless it still has an
        // injection pending into a tab it never owned (a recovery probe): that one must settle.
        if (!primitives && closed) primitives = this.primitives.confirmClosedTabs(owner);
        if (tabs && primitives) { this.registered.delete(key); for (const tab of [...this.settled.keys()]) if (tab.startsWith(key + ':')) this.settled.delete(tab); }
        return primitives && credentials && tabs;
    }
    /** Trusted startup hook for a durable site fence left by a previous worker
     * (scheduler.settleRecovered). The previous worker's in-memory work is gone;
     * the fence clears only once N2 confirms the operation owns no open tab in the
     * current ledger epoch. Records of an earlier epoch stay quarantined. */
    async quiesceRecovered(owner: OperationOwner, provider: Provider, deadline: number): Promise<boolean> {
        try {
            const ledgerOwner = this.ledgerOwner(owner), end = new LifecycleDeadline(deadline);
            try { await this.lifecycle.register(ledgerOwner, provider, end); } catch { /* an ended record is still ended below */ }
            return await this.lifecycle.end(ledgerOwner, end);
        } catch { return false; }
    }
}
