/** R-compose composite executor: one N1 PrimitiveExecutor dispatching by method to
 * N3's HotelPrimitives, N5's HotelCredentialChannel and N2's HotelTabLifecycle
 * (through the tab adapter below), plus the composed `consent.request`.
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
 * Settlement (C/README.md): primitives settle first (pending injections, observers,
 * isolated document state), then N2 `end` with the same absolute deadline. Only when
 * `end` confirms every owned tab closed may an uncertain primitive state be
 * discarded through the trusted `confirmClosedTabs` hook. */
import {errorCodes, extendedCapabilities, methods, type Command, type Handle, type OperationOwner, type Params, type Results} from '../contract.js';
import type {Provider} from '../policy-schema.js';
import {HotelPrimitives, primitiveCapabilities, type PrimitiveInjections} from '../primitives/executor.js';
import {HotelCredentialChannel} from '../credentials/channel.js';
import {HotelFixedSubmission} from '../credentials/submission.js';
import {connectorIdentityStore} from '../credentials/bootstrap.js';
import type {ExecutionContext, PrimitiveExecutor} from '../transport/session.js';
import {ConnectorError, randomHex} from '../transport/wire.js';
import {HotelTabLifecycle} from '../../tab-lifecycle.js';
import {LifecycleDeadline} from '../../tab-lifecycle-deadline.js';
import type {HotelBrowserApi} from '../../runtime.js';
import type {RuntimeApi} from './api.js';
import {requestConsent} from './consent.js';

export const composedMethods = ['tab.create', 'tab.navigate', 'tab.state', 'tab.wait', 'tab.retain', 'tab.adopt', 'tab.close', 'human.wait', 'consent.request'] as const;
const ownerKey = (owner: OperationOwner) => owner.clientId + ':' + owner.operationId + ':' + owner.epoch;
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
    constructor(private readonly api: RuntimeApi, readonly lifecycle: HotelTabLifecycle, injections?: PrimitiveInjections) {
        const browser = api as unknown as HotelBrowserApi;
        this.primitives = new HotelPrimitives(browser, {
            resolve: (owner, handle, deadline) => lifecycle.resolve(this.ledgerOwner(owner), handle, deadline),
            navigateRegistered: (owner, handle, target, dispatch, deadline) => lifecycle.navigateRegistered(this.ledgerOwner(owner), handle, target, dispatch, deadline),
        }, [...primitiveCapabilities, ...extendedCapabilities], injections);
        this.channel = new HotelCredentialChannel(connectorIdentityStore(api.storage.local), new HotelFixedSubmission(browser, this.primitives));
        this.capabilities = [...new Set([...this.primitives.capabilities, ...this.channel.capabilities, ...composedMethods.map(method => methods[method].capability)])];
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
            const key = ownerKey(context.owner);
            if (!this.registered.has(key)) { await this.lifecycle.register(owner, context.provider, deadline); this.registered.add(key); }
            switch (command.method) {
                case 'credentials.submit': return await this.channel.execute(command, context);
                case 'tab.create': return await this.attach(await this.lifecycle.create(owner, command.params as Params<'tab.create'>, deadline), context);
                case 'tab.navigate': return await this.attach(await this.lifecycle.navigate(owner, command.params as Params<'tab.navigate'>, deadline), context);
                case 'tab.state': return await this.attach(await this.lifecycle.state(owner, (command.params as Params<'tab.state'>).tab, deadline), context);
                case 'tab.wait': {
                    const state = await this.lifecycle.wait(owner, command.params as Params<'tab.wait'>, deadline, async current => {
                        const attached = await this.attach(current, context);
                        return attached.ready === 'interactive' ? attached : undefined;
                    });
                    return state.ready === 'complete' ? await this.attach(state, context) : state;
                }
                case 'tab.retain': return await this.lifecycle.retain(owner, (command.params as Params<'tab.retain'>).tab, deadline);
                case 'tab.adopt': return await this.attach(await this.lifecycle.adopt(owner, (command.params as Params<'tab.adopt'>).resource, deadline), context);
                case 'tab.close': return await this.lifecycle.close(owner, (command.params as Params<'tab.close'>).tab, deadline);
                case 'human.wait': return {ended: await this.lifecycle.humanWait(owner, command.params as Params<'human.wait'>, deadline)} satisfies Results<'human.wait'>;
                case 'consent.request': return await requestConsent(this.api, command.params as Params<'consent.request'>, context);
                default: return await this.primitives.execute(command, context);
            }
        } catch (error) { throw fixed(error); }
    }
    /** Bind the owned tab handle in this context, then pin its exact Chrome document:
     * once Chrome reports the tab complete, or while it reports loading, once the
     * pinned document is a newly committed one whose own `document.readyState` is
     * `interactive`. */
    private async attach(state: Results<'tab.state'>, context: ExecutionContext): Promise<Results<'tab.state'>> {
        context.bindHandle({handle: state.tab, tab: state.tab.id, connected: true, quarantined: false});
        try {
            // N3 pins the committed provider-origin document (packaged pin probe; Chrome
            // reports its documentId) and refuses a pending navigation or foreign page.
            const document = await this.primitives.documentForTab(state.tab as Handle & {kind: 'tab'}, context);
            const key = ownerKey(context.owner) + ':' + state.tab.id;
            if (state.ready === 'complete') { this.settled.set(key, document.id); this.primitives.refusals.documentReady(document.id, false); return {...state, document}; }
            // Chrome reports loading. Without the tabs permission a pending navigation to a
            // foreign destination is hidden while the outgoing document stays current, so a
            // missing pendingUrl proves nothing. Positive commit evidence instead: the
            // document is not the one the tab showed when Chrome last reported it complete,
            // and its own readyState is still `interactive` (it is mid-load itself; a complete
            // DOM under a loading tab may be navigating away). Asked through the
            // documentIds-targeted read of the pinned document (a replacement fails it).
            if (this.settled.get(key) === document.id) return state;
            const probe = await this.primitives.execute({protocol: 1, requestId: randomHex(), owner: context.owner, method: 'document.probe', deadline: context.deadline,
                params: {document, facts: ['document.ready']}}, context) as Results<'document.probe'>;
            const ready = probe.facts.find(fact => fact.id === 'document.ready')?.value;
            // B2-P diagnostics only: whether this document handle was first handed out at `interactive`.
            if (ready === 'interactive') this.primitives.refusals.documentReady(document.id, true);
            return ready === 'interactive' ? {...state, ready: 'interactive', document} : state;
        } catch (error) {
            // An unregistered page, a pending navigation or a mid-replacement has no document yet.
            if (['unauthorized-origin', 'document-changed'].includes(fixed(error).code)) return state;
            throw error;
        }
    }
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
        if (!primitives && closed) { this.primitives.confirmClosedTabs(owner); primitives = true; }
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
