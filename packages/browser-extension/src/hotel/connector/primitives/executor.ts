import {bounds, methods, pageChecks, type PageCheck, validateCommand, resolveLimits, replyMatchesCommand, extendedCapabilities, type CapturedObservationPolicy,
    type Command, type ErrorCode, type Handle, type OperationOwner, type Results, type Method, type Params} from '../contract.js';
import {authorities, configurationContinuations, endpoints, sdkOperations, privatePairs, privatePairValues, readContinuitySources, routeAllowed, routeClasses, publicRootSources, publicRoots, originalOperationNames, pricingCaches, type AuthorityId, type EndpointId, type SdkOperation} from '../security-registry.js';
import {origins, providers, publicEvidenceValue, type EndpointClass, type Projection, type Provider} from '../policy-schema.js';
import {readDocuments, readDocumentPolicies, type GraphOperation} from '../graphql-registry.js';
import {validateReadDocument, type ReadDocument} from '../graphql-policy.js';
import {originHref, parseOriginUrl, type OriginUrl, parseObservedUrl, observedRoute, onRoutePath, pathRoute, urlChannelFacts, unregisteredPath, equivalentObservedUrls, transformObservedUrl, retainedInputMatches, urlRefusalClass, urlRefusalFacts, urlRefusalFactRoutes, urlComparisonRecipes, urlNavigationRecipes, urlObserveSources, urlTransformRecipes, type ObservedUrl, type UrlStay} from '../url-policy.js';
import type {PricingCacheRule, UrlObserveSourceRule} from '../registry/shared.js';
import {jsonBytes, publicText} from '../schema.js';
import {PrimitiveError, publicValue, opaqueHandle, ownerKey, atPath, bounded, checkDeadline, pause} from './common.js';
import {projectCapture, type CapturedRead, type Observation, type ProjectionPolicy} from './projection.js';
import type {hotelDocumentPrimitive, DocumentRequest} from './document-page.js';
import type {captureHotelRead, CaptureRequest, PricingCacheSelection} from './capture-page.js';
import type {NetworkRequest} from './network-page.js';
import type {documentPinProbe, currentHrefProbe, sameDocumentProbe, documentReadyProbe} from './probe-page.js';
import {packagedInjections} from './packaged-injections.js';
import {RefusalRecorder, refuse, tagged, type AttachmentTimer, type RefusalFrame} from './refusal-diagnostics.js';
import {LifecycleDeadline, TabLifecycleError, absentTab} from '../../tab-lifecycle-deadline.js';
import type {HotelBrowserApi} from '../../runtime.js';
import type {HotelTabLifecycle} from '../../tab-lifecycle.js';
import type {ExecutionContext, PrimitiveExecutor} from '../transport/session.js';
import {ConnectorError} from '../transport/wire.js';

/** Contract 5a: an effect refused at its dispatch boundary (`ExecutionContext.dispatching`), after
 * its asynchronous preflight, because the operation became uncertain meanwhile. Nothing reached
 * Chrome: the caller returns the action identity and nothing new is uncertain. */
class EffectRefused extends PrimitiveError { constructor() { super('effect-unknown'); } }
const primitiveMethods = ['dom.read', 'dom.scroll', 'dom.click', 'destination.observe', 'url.observe', 'url.transform', 'url.compare', 'url.navigate', 'document.probe', 'document.extract', 'document.snapshot', 'document.wait', 'document.scroll', 'sdk.read', 'fetch.read', 'private.prove', 'private.release', 'network.observe', 'network.read', 'network.stop', 'public.click', 'public.fill'] as const;
/** Read-only document commands that share their tab's execution fence (contract 5a, `serial`). */
const sharedReads: readonly string[] = ['fetch.read', 'sdk.read', 'document.probe'];
export const primitiveCapabilities = primitiveMethods.map(method => methods[method].capability);
/** Capture sources whose raw response value a later command reads again (a captured-result
 * private pair or url.observe source). Every other capture keeps only its observation (and any
 * configuration continuation): the raw response body is not retained after projection. */
const rawValueSources: ReadonlySet<string> = new Set([
    ...Object.values(privatePairs).flatMap(rule => rule.source.kind === 'captured-result' ? rule.source.id.split('|') : []),
    ...Object.values(urlObserveSources as Readonly<Record<string, UrlObserveSourceRule>>).flatMap(rule => rule.kind === 'captured-result' ? [rule.endpoint] : []),
]);
interface DocumentBinding {handle: Handle & {kind: 'document'}; owner: OperationOwner; provider: Provider; tab: Handle; tabId: number; chromeDocument: string; href: string; captures: number;
    /** The registered route this document was opened on. Same-document continuity keeps it while the
     * page's path still matches it (url-policy onRoutePath); query and fragment do not matter.
     * Null (any-page channel): opened on an unregistered path of the provider origin; generic
     * read-only methods and dom effects only, and any same-origin URL of the same document rebases. */
    route: keyof typeof routeClasses | null}
interface PrivateCapture {document: string; source: EndpointId | SdkOperation; raw: CapturedRead; observation: Observation; policy: CapturedObservationPolicy; graph?: ReadDocument; redirectInput?: Record<string, unknown>; configurationConsumed?:boolean; bytes: number}
interface PrivateUrl {document: string; value: OriginUrl; source: string; sourceHref: string; node?: Handle; stay?: UrlStay; redirectInput?: Record<string, unknown>; consumed?: boolean}
/** `pending`: pricing fetches dispatched whose reply has not arrived. Only the first,
 * selection-establishing fetch is exclusive; `latched` keeps a slot whose fetch failed its
 * selection checks (or whose first reply was lost) refusing every later pricing fetch. */
interface PricingCacheSlot {href:string;scope:string;createdAt:number;expiresAt:number;uses:number;selection?:PricingCacheSelection;pending:number;latched:boolean}
interface OperationState {pricingCaches:Map<string,PricingCacheSlot>; owner: OperationOwner; urls: Map<string, PrivateUrl>; captures: Map<string, PrivateCapture>; actions: Map<string, {fingerprint: string; result?: unknown}>; privateBytes: number; handles: Set<string>; unknown: boolean;
    /** Contract 5a: bytes reserved by individual in-flight requests (raw buffers, pending action
     * observations), each owned by its request until actual disposal; never refunded at a logical timeout. */
    reservations: Map<symbol, number>;
    /** 2.10.1c: per owned tab handle, the Chrome document last observed with the tab complete
     * (registered or unregistered observation). Private; never a harness handle. */
    lastComplete: Map<string, string>}
/** Marriott N1d: the reply every provider observer (Hilton and Marriott lanes) shares. Fact
 * IDs and values are open strings at the page boundary; network.read's reply check
 * (replyMatchesCommand) admits only registered observer facts and fact values. */
export type NetworkObserverReply = {ok: true; result: {facts: {id: string; value: string | number}[]; result: Results<'network.read'>['result']; complete: boolean; limit: Results<'network.read'>['limit']}} | {ok: false; code: ErrorCode};
interface Observer {owner: OperationOwner; document: DocumentBinding; expiresAt: number; key: string; bytes: number}
/** Serialized page functions, per primitive and provider, plus the fixed
 * ISOLATED probes (probe-page.ts). The default is the frozen set the packaged
 * injections script (generated by generate-hotel-primitives.mjs, built alone,
 * loaded by importScripts) defines in the worker realm; each is passed to
 * executeScript as-is, so it must be self-contained text. */
export interface PrimitiveInjections {
    readonly document: Readonly<Record<Provider, typeof hotelDocumentPrimitive>>;
    readonly capture: Readonly<Record<Provider, typeof captureHotelRead>>;
    readonly network: Readonly<Record<Provider, (request: NetworkRequest) => NetworkObserverReply>>;
    readonly probes: {readonly pin: typeof documentPinProbe; readonly href: typeof currentHrefProbe; readonly same: typeof sameDocumentProbe; readonly ready: typeof documentReadyProbe};
}
/** A document's own DOM readiness, as the closed value the packaged probes return. */
export type DomReadiness = 'loading' | 'interactive' | 'complete';
const domReadiness = (value: unknown): DomReadiness | undefined => value === 'loading' || value === 'interactive' || value === 'complete' ? value : undefined;
/** 2.10.1 attachment options. `readiness` decides, per already-bound document, whether this
 * attachment needs a fresh generic readiness read; `timer` collects closed phase timings. */
export interface AttachOptions {readiness?(document: string): boolean; timer?: AttachmentTimer}

/** Worker-side provider decisions, as registry lookups. Exported for the
 * differential tests only; the executor below is their sole production caller. */
export const workerLookups = {
    /** A public-root document admits only publicRootSources and its listed navigation recipes. */
    publicRootRefused(href: string, method: string, p: Record<string, any>, route?: string): boolean {
        return publicRoots.some(root => (root.route === route || !!parseObservedUrl(root.route, href)) && !(publicRootSources as readonly string[]).includes(p.endpoint ?? p.operation ?? p.source) && !(method === 'url.navigate' && root.navigationRecipes.includes(p.recipe)));
    },
    /** Sink bindings for one captured-result private pair's matched values. */
    privatePairBindings(pair: string, sinks: readonly string[], values: readonly unknown[]): {sink: string; value: unknown}[] {
        const rule = Object.hasOwn(privatePairValues, pair) ? privatePairValues[pair] : undefined;
        if (rule?.guard && !rule.guard(values[0])) throw new PrimitiveError('unauthorized-endpoint');
        return sinks.map(sink => ({sink, value: rule?.allValues ? values : values[0]}));
    },
    observeSource(source: unknown): UrlObserveSourceRule | undefined {
        return typeof source === 'string' && Object.hasOwn(urlObserveSources, source) ? (urlObserveSources as Readonly<Record<string, UrlObserveSourceRule>>)[source] : undefined;
    },
    /** Whether a fetch from this source retains its request input for a later redirect-input guard. */
    retainsInput(source: string): boolean {
        return Object.values(urlObserveSources as Readonly<Record<string, UrlObserveSourceRule>>).some(rule => rule.kind === 'captured-result' && rule.endpoint === source && rule.retainInputOn2xx);
    },
    originalOperationName(endpoint: string): string | undefined {
        return Object.hasOwn(originalOperationNames, endpoint) ? originalOperationNames[endpoint] : undefined;
    },
    pricingCache(endpoint: string): PricingCacheRule | undefined {
        return Object.hasOwn(pricingCaches, endpoint) ? pricingCaches[endpoint] : undefined;
    },
    /** The pricing-cache scope of one request input; refuses disagreeing alternates. */
    pricingScope(rule: PricingCacheRule, input: Record<string, unknown>): string {
        for (const group of rule.alternates) {
            const present = group.map(key => input[key]).filter(value => value !== undefined);
            if (present.some(value => value !== present[0])) throw new PrimitiveError('unauthorized-endpoint');
        }
        const slots = rule.scope.flatMap(key => {
            const group = rule.alternates.find(g => g.includes(key));
            if (!group) return [input[key]];
            return group[0] === key ? [group.reduce<unknown>((value, k) => value ?? input[k], undefined) ?? null] : [];
        });
        return JSON.stringify(slots);
    },
    /** url.observe from a same-document private capture: the registered result URL,
     * plus the capture's retained request input after a complete 2xx response. */
    observedFromCapture(rule: UrlObserveSourceRule & {kind: 'captured-result'}, capture: Pick<PrivateCapture, 'document' | 'source' | 'raw' | 'observation' | 'redirectInput'> | undefined, document: string): {value: ObservedUrl | null; redirectInput?: Record<string, unknown>} {
        if (!capture || capture.document !== document || capture.source !== rule.endpoint) throw new PrimitiveError('ownership-mismatch');
        const href = atPath(capture.raw.value, rule.path);
        const value = typeof href === 'string' ? parseObservedUrl(rule.route as keyof typeof routeClasses, href) : null;
        if (rule.retainInputOn2xx && capture.observation.complete && capture.observation.facts.some(f => f.id === 'http.status' && typeof f.value === 'number' && f.value >= 200 && f.value < 300)) return {value, redirectInput: capture.redirectInput};
        return {value};
    },
    /** The registered url.navigate guard of `recipe`; the node authority a node-link URL navigates under. */
    navigationGuard(recipe: keyof typeof urlNavigationRecipes, entry: Pick<PrivateUrl, 'source' | 'sourceHref' | 'value' | 'node' | 'stay' | 'redirectInput'>): {authority?: AuthorityId} {
        if (!Object.hasOwn(urlNavigationRecipes, recipe)) throw new PrimitiveError('unauthorized-action');
        const rule = urlNavigationRecipes[recipe] as {source?: string; guard?: string}, source = rule.source as string;
        if (rule.guard === 'stay-transform') {
            if (!Object.hasOwn(urlTransformRecipes, source)) throw new PrimitiveError('guard-failed');
            const original = parseObservedUrl(urlTransformRecipes[source as keyof typeof urlTransformRecipes].route, entry.sourceHref);
            if (!original || !entry.stay || transformObservedUrl(source, original, entry.stay)?.href !== entry.value.href) throw new PrimitiveError('guard-failed');
        } else if (rule.guard === 'redirect-input') {
            if (!entry.redirectInput || entry.value.route === null || !retainedInputMatches(source, entry.value as ObservedUrl, entry.redirectInput)) throw new PrimitiveError('guard-failed');
        } else if (!entry.node) throw new PrimitiveError('guard-failed');
        const link = entry.node ? workerLookups.observeSource(entry.source) : undefined;
        return link?.kind === 'node-link' ? {authority: link.authority as AuthorityId} : {};
    },
    /** A configuration snapshot may continue only from a registered continuation source into its sink. */
    continuationSource(source: string, sink: string): boolean {
        return Object.values(configurationContinuations).some(rule => rule.source === source && rule.sink === sink);
    },
};

/** N3 implementation of N1's executor interface. N10 composes this with N2 tab
 * methods and N5 credentials. No 0.3 dispatch, provider engine or installer changes.
 * Call documentForTab only after N2 has admitted/created/adopted the owned tab. */
export class HotelPrimitives implements PrimitiveExecutor {
    readonly capabilities: readonly string[];
    /** B2-P: worker-local, value-free refusal records (refusal-diagnostics.ts). */
    readonly refusals = new RefusalRecorder();
    private readonly documents = new Map<string, DocumentBinding>();
    private readonly operations = new Map<string, OperationState>();
    private readonly observers = new Map<string, Observer>();
    /** Per tab, the reader/writer execution fence (contract 5a, `serial`): the latest exclusive entry
     * and the shared entries admitted after it. */
    private readonly fences = new Map<number, {exclusive?: Promise<unknown>; readers: Set<Promise<unknown>>}>();
    /** Injections started by a shared (read-only) entry: a later shared entry does not wait for them. */
    private readonly sharedInjections = new WeakSet<Promise<unknown>>();
    /** Tabs on which a command (by its signal) currently runs a shared entry. */
    private readonly sharing = new WeakMap<AbortSignal, Map<number, number>>();
    private readonly inflight = new Map<number, Set<Promise<unknown>>>();
    /** Per operation, every tab it injected into: settle waits for those injections too. */
    private readonly touched = new Map<string, Set<number>>();
    /** Tabs whose execution fence a command currently holds (`fenced`), by the command's signal,
     * which every copy of its context shares: a lifecycle probe of that command joins the held
     * fence instead of waiting for itself. */
    private readonly holding = new WeakMap<AbortSignal, Set<number>>();
    /** Per operation, its pending injections into tabs it did not own when they started (a
     * cross-epoch anchor recovery probe): N2's confirmed closure of the operation's own tabs
     * never ends them, so only their actual settlement discharges the fence. */
    private readonly foreign = new Map<string, Set<Promise<unknown>>>();
    constructor(private readonly api: HotelBrowserApi, private readonly tabs: Pick<HotelTabLifecycle, 'resolve'> & Partial<Pick<HotelTabLifecycle, 'navigateRegistered'>>,
        capabilities: readonly string[] = primitiveCapabilities, private readonly injections: PrimitiveInjections = packagedInjections()) {
        for (const kind of ['document', 'capture', 'network'] as const) for (const provider of providers) if (typeof injections[kind]?.[provider] !== 'function') throw new TypeError(`missing ${kind} injection`);
        for (const probe of ['pin', 'href', 'same', 'ready'] as const) if (typeof injections.probes?.[probe] !== 'function') throw new TypeError(`missing ${probe} probe`);
        this.capabilities = [...new Set(capabilities.filter(c => [...primitiveCapabilities, ...extendedCapabilities].includes(c) && (c !== methods['url.navigate'].capability || tabs.navigateRegistered)))];
    }
    private operation(context: ExecutionContext): OperationState {
        const key = ownerKey(context.owner);
        let state = this.operations.get(key);
        if (!state) {
            if (this.operations.size >= 128) throw new PrimitiveError('buffer-exhausted');
            state = {pricingCaches:new Map(), owner: {...context.owner}, urls: new Map(), captures: new Map(), actions: new Map(), privateBytes: 0, handles: new Set(), unknown: false, reservations: new Map(), lastComplete: new Map()}; this.operations.set(key, state);
        }
        return state;
    }
    /** Charge N1 with this operation's retained bytes plus every outstanding request
     * reservation (and `extra`). One short synchronous section computed from the shared
     * state: a late completion never overwrites a newer total with its own stale view. */
    private charge(op: OperationState, context: ExecutionContext, extra = 0): void {
        let reserved = 0;
        for (const bytes of op.reservations.values()) reserved += bytes;
        context.retainPrivateBytes(op.privateBytes + reserved + extra);
    }
    /** Reserve `bytes` for one request until `release` (its actual disposal). */
    private reserve(op: OperationState, context: ExecutionContext, bytes: number): {update(bytes: number): void; release(): void} {
        const token = Symbol('reservation');
        op.reservations.set(token, bytes);
        try { this.charge(op, context); } catch (error) { op.reservations.delete(token); throw error; }
        return {
            update: next => { const prior = op.reservations.get(token) ?? 0; op.reservations.set(token, next); try { this.charge(op, context); } catch (error) { op.reservations.set(token, prior); throw error; } },
            release: () => { if (op.reservations.delete(token)) this.charge(op, context); },
        };
    }
    private bind(context: ExecutionContext, handle: Handle, tab: Handle, document: string): void {
        // Contract 5a: nothing is published for a retired request, whatever its timer did.
        checkDeadline(context.deadline, context.signal);
        const op = this.operation(context);
        if (!op.handles.has(handle.id) && op.handles.size >= bounds.handlesPerOperation) throw new PrimitiveError('buffer-exhausted');
        context.bindHandle({handle, tab: tab.id, document, connected: true, quarantined: false}); op.handles.add(handle.id);
    }
    /** Per-tab physical execution exclusion (contract 5a), a reader/writer fence. An exclusive run
     * (every effect, lifecycle step, attachment or probe pin) starts after every earlier entry on the
     * tab and every tracked injection on it has actually settled. A shared run (`mode` 'shared': the
     * read-only document commands fetch.read, sdk.read, document.probe) waits only for the tab's
     * latest exclusive entry and the injections not started by a shared run; shared runs overlap each
     * other. A caller that must wait for its fence releases its operation's dispatch tail
     * (`awaitingFence`); callers bound their own wait, and each `run` re-checks its deadline and
     * signal first, then reports, synchronously, that its preflight may now run (`admitted`); the
     * effect itself is revalidated again at its own dispatch boundary (`dispatching`). */
    private async serial<T>(id: number, run: () => Promise<T>, context?: ExecutionContext, mode: 'exclusive' | 'shared' = 'exclusive'): Promise<T> {
        const state = this.fences.get(id) ?? {readers: new Set<Promise<unknown>>()};
        this.fences.set(id, state);
        const running = [...(this.inflight.get(id) ?? [])];
        const shared = mode === 'shared';
        const blocking = shared ? !!state.exclusive || running.some(p => !this.sharedInjections.has(p)) : !!state.exclusive || state.readers.size > 0 || running.length > 0;
        if (blocking) context?.awaitingFence?.();
        const before = shared ? [state.exclusive] : [state.exclusive, ...state.readers];
        const fence = Promise.allSettled(before).then(async () => {
            const pending = [...(this.inflight.get(id) ?? [])];
            await Promise.allSettled(shared ? pending.filter(p => !this.sharedInjections.has(p)) : pending);
        });
        // A run whose caller already retired refuses before doing anything.
        const work = fence.then(async () => {
            if (context) { checkDeadline(context.deadline, context.signal); context.admitted?.(); }
            if (!shared || !context) return run();
            const held = this.sharing.get(context.signal) ?? new Map<number, number>();
            held.set(id, (held.get(id) ?? 0) + 1); this.sharing.set(context.signal, held);
            try { return await run(); } finally { const left = (held.get(id) ?? 1) - 1; if (left) held.set(id, left); else held.delete(id); }
        });
        const readers = state.readers;
        if (shared) readers.add(work);
        else { state.exclusive = work; state.readers = new Set(); }
        void work.catch(() => {}).finally(() => {
            if (shared) readers.delete(work); else if (state.exclusive === work) state.exclusive = undefined;
            if (!state.exclusive && !state.readers.size && this.fences.get(id) === state) this.fences.delete(id);
        });
        // The caller's wait for the fence is bounded by its own deadline and signal; the run
        // itself bounds its own steps.
        if (context) await bounded(fence, context.deadline, context.signal);
        return await work;
    }
    /** Whether any entry holds or waits for this tab's fence. */
    private queued(id: number): boolean { const state = this.fences.get(id); return !!state && (!!state.exclusive || state.readers.size > 0); }
    async documentForTab(tab: Handle & {kind: 'tab'}, context: ExecutionContext): Promise<Handle & {kind: 'document'}> {
        return (await this.attachDocument(tab, context)).document;
    }
    /** Pin the tab's current committed provider document (2.10.1). Every nested step runs
     * under `context.deadline` and `context.signal`; the whole attachment, including the wait
     * for this tab's earlier in-flight injections, is bounded by it. `ready` is a fresh DOM
     * readiness of this attachment only: the document kernel's `pin` reply for a newly bound
     * document, or (only when `options.readiness` asks) the generic exact-document probe
     * for an existing binding, whose state `pin` must never reinitialize. A late result
     * neither binds a handle nor publishes readiness. */
    async attachDocument(tab: Handle & {kind: 'tab'}, context: ExecutionContext, options: AttachOptions = {}): Promise<{document: Handle & {kind: 'document'}; ready?: DomReadiness}> {
        const tabId = await this.tabs.resolve(context.owner, tab, new LifecycleDeadline(context.deadline, context.signal));
        this.touch(context.owner, tabId);
        const measure = <T>(phase: 'identity' | 'initialization' | 'readiness', work: () => Promise<T>) => options.timer ? options.timer.measure(phase, work) : work();
        return bounded(this.serial(tabId, async () => {
            checkDeadline(context.deadline, context.signal);
            const tabState = await bounded(this.api.tabs.get(tabId), context.deadline, context.signal);
            const href = tabState.url;
            // An already bound document may have rewritten its URL in place (path still on its route).
            // A new binding takes the fully registered observed route, else (any-page channel) route null
            // for any https URL of the provider origin. Off-origin pages bind nothing.
            const openedRoute = href ? observedRoute(href, context.provider) : null;
            if (!href || tabState.pendingUrl || !openedRoute && !pathRoute(href, context.provider) && !originHref(href, context.provider)) throw new PrimitiveError('unauthorized-origin');
            checkDeadline(context.deadline, context.signal);
            const probe = await measure('identity', () => bounded(this.track(tabId, this.api.scripting.executeScript({target: {tabId, frameIds: [0]}, injectImmediately: true, world: 'ISOLATED',
                func: this.injections.probes.pin, args: [href]}), context), context.deadline, context.signal));
            if (probe.length !== 1 || probe[0]?.result !== true || !probe[0].documentId) throw new PrimitiveError('document-changed');
            checkDeadline(context.deadline, context.signal);
            const chromeDocument = probe[0].documentId;
            const previous = [...this.documents.values()].find(d => ownerKey(d.owner) === ownerKey(context.owner) && d.tab.id === tab.id && d.chromeDocument === chromeDocument);
            if (previous) {
                await this.rebase(previous, href, context);
                if (!options.readiness?.(previous.handle.id)) return {document: previous.handle};
                const ready = await measure('readiness', () => this.readiness(previous, context));
                return {document: previous.handle, ready};
            }
            if (!openedRoute && (pathRoute(href, context.provider) || !originHref(href, context.provider))) throw new PrimitiveError('unauthorized-origin');
            const handle = opaqueHandle('document');
            const binding: DocumentBinding = {handle, owner: {...context.owner}, provider: context.provider, tab, tabId, chromeDocument, href, captures: 0, route: openedRoute};
            const reply = await measure('initialization', () => this.page(binding, context, {operation: 'pin', params: {}}));
            if (!reply.ok) throw new PrimitiveError(reply.code);
            const ready = domReadiness((reply.result as {ready?: unknown} | undefined)?.ready);
            const op = this.operation(context);
            checkDeadline(context.deadline, context.signal);
            this.releaseReplaced(op, tab, context);
            this.charge(op, context, 32768);
            try { this.bind(context, handle, tab, handle.id); } catch (error) { this.charge(op, context); throw error; }
            op.privateBytes += 32768; this.documents.set(handle.id, binding);
            return ready ? {document: handle, ready} : {document: handle};
        }, context), context.deadline, context.signal);
    }
    /** 2.10.1c: record the Chrome document of `document` as the one `tab` showed when Chrome
     * last reported it complete (the composition calls this for a complete attachment). */
    noteComplete(context: ExecutionContext, tab: Handle, document: Handle): void {
        const binding = this.documents.get(document.id);
        if (binding && ownerKey(binding.owner) === ownerKey(context.owner)) this.operation(context).lastComplete.set(tab.id, binding.chromeDocument);
    }
    /** 2.10.1c (contract 4c): guarded observation of an owned tab on an unregistered path of the
     * operation provider's permitted origin. Only the fixed generic pin and exact-document
     * readiness probes run (per-tab fence, tracked, under the caller's deadline); no provider
     * kernel, DOM walk, SDK, fetch, control, cookie or identity read, and no handle is issued.
     * Under Chrome loading only a newly committed document (not the one last observed complete)
     * at DOM `interactive` qualifies; with Chrome complete, DOM `complete`. Document continuity
     * (a fresh pin), ownership, then the URL and pending state of a final Chrome sample are
     * rechecked before the answer. Undefined is no fact (inconclusive). */
    async observeUnregistered(tab: Handle & {kind: 'tab'}, context: ExecutionContext, chromeLoading: boolean): Promise<'interactive' | 'complete' | undefined> {
        const deadline = () => new LifecycleDeadline(context.deadline, context.signal);
        const tabId = await this.tabs.resolve(context.owner, tab, deadline());
        this.touch(context.owner, tabId);
        // A Chrome refusal of a probe is inconclusive; the deadline and cancellation stay terminal.
        const probe = async (target: {tabId: number; frameIds?: number[]; documentIds?: string[]}, func: (expected: string) => unknown, href: string) => {
            try { return await bounded(this.track(tabId, this.api.scripting.executeScript({target, injectImmediately: true, world: 'ISOLATED', func, args: [href]}), context), context.deadline, context.signal); }
            catch (error) { if (error instanceof PrimitiveError) throw error; return null; }
        };
        return bounded(this.serial(tabId, async () => {
            const shown = await bounded(this.api.tabs.get(tabId), context.deadline, context.signal);
            const href = shown.url;
            if (!href || shown.pendingUrl || !unregisteredPath(href, context.provider)) return undefined;
            const loading = chromeLoading || shown.status !== 'complete';
            const pinned = await probe({tabId, frameIds: [0]}, this.injections.probes.pin, href);
            const chromeDocument = pinned?.length === 1 && pinned[0]?.result === true ? pinned[0].documentId : undefined;
            if (typeof chromeDocument !== 'string' || !chromeDocument) return undefined;
            const read = await probe({tabId, documentIds: [chromeDocument]}, this.injections.probes.ready, href);
            const ready = read?.length === 1 && read[0]?.documentId === chromeDocument ? domReadiness(read[0].result) : undefined;
            const op = this.operation(context);
            const qualified = loading ? ready === 'interactive' && op.lastComplete.get(tab.id) !== chromeDocument ? ready : undefined : ready === 'complete' ? ready : undefined;
            if (!qualified) return undefined;
            // Before publication, in this order: the readiness answer still belongs to the current top
            // document (a same-URL replacement fails the fresh pin), the tab is still owned, and the
            // LAST Chrome sample shows the same visible URL, nothing pending and a consistent status.
            const repinned = await probe({tabId, frameIds: [0]}, this.injections.probes.pin, href);
            if (repinned?.length !== 1 || repinned[0]?.result !== true || repinned[0].documentId !== chromeDocument) return undefined;
            if (await this.tabs.resolve(context.owner, tab, deadline()) !== tabId) return undefined;
            const after = await bounded(this.api.tabs.get(tabId), context.deadline, context.signal);
            if (after.url !== href || after.pendingUrl || !loading && after.status !== 'complete') return undefined;
            checkDeadline(context.deadline, context.signal);
            if (qualified === 'complete') op.lastComplete.set(tab.id, chromeDocument);
            return qualified;
        }, context), context.deadline, context.signal);
    }
    /** The generic exact-document readiness probe: a documentIds-targeted read of the pinned
     * document that checks top frame and current href and returns only the closed readyState.
     * No DOM walk, provider hook, page text, cookie or identity read. */
    private async readiness(binding: DocumentBinding, context: ExecutionContext): Promise<DomReadiness> {
        const value = domReadiness(await this.inject(binding, context, 'ISOLATED', this.injections.probes.ready, [binding.href]));
        if (!value) throw this.pageRefusal(binding, 'ready-probe');
        return value;
    }
    /** Every injection joins its tab's in-flight set until Chrome settles it: a timeout neither
     * cancels it nor lets a later attachment or read overlap it (serial waits), and settle
     * keeps the operation's fence until it settles or the tab's closure is confirmed. */
    private track<T>(tabId: number, pending: Promise<T>, context?: ExecutionContext): Promise<T> {
        const running = this.inflight.get(tabId) ?? new Set<Promise<unknown>>();
        running.add(pending); this.inflight.set(tabId, running);
        if (context && this.sharing.get(context.signal)?.has(tabId)) this.sharedInjections.add(pending);
        // The command's own raw work, for N1's uncertain-action fence.
        context?.physical?.(pending);
        void pending.finally(() => { running.delete(pending); if (!running.size && this.inflight.get(tabId) === running) this.inflight.delete(tabId); }).catch(() => {});
        return pending;
    }
    private touch(owner: OperationOwner, tabId: number): void {
        const key = ownerKey(owner), tabs = this.touched.get(key) ?? new Set<number>();
        tabs.add(tabId); this.touched.set(key, tabs);
    }
    /** The tab now shows a new Chrome document. Every capture input, configuration
     * source, URL observation and pricing slot is usable only on its own document, so
     * the older documents' captures and pricing slots are released from the budget. */
    private releaseReplaced(op: OperationState, tab: Handle, context: ExecutionContext): void {
        const replaced = new Set([...this.documents.values()].filter(d => ownerKey(d.owner) === ownerKey(context.owner) && d.tab.id === tab.id).map(d => d.handle.id));
        const released: string[] = [];
        for (const [id, capture] of op.captures) if (replaced.has(capture.document)) { op.captures.delete(id); op.privateBytes -= capture.bytes; released.push(id); }
        for (const id of replaced) { const slot = op.pricingCaches.get(id); if (slot) { op.pricingCaches.delete(id); op.privateBytes -= jsonBytes([slot.href, slot.scope]) + 512; } }
        if (released.length) context.releaseCaptures?.(released);
    }
    /** private.release: retire one owned result. Its raw capture, stored observation and
     * retained bytes, and N1's matching policy/observation (releaseCaptures), go together
     * or not at all. A result whose document replacement already released the capture is
     * still this operation's handle and is acknowledged without mutation. */
    private release(op: OperationState, id: string, context: ExecutionContext): Results<'private.release'> {
        if (!context.releaseCaptures) throw new PrimitiveError('internal-error');
        const capture = op.captures.get(id);
        if (!capture) {
            if (!op.handles.has(id)) throw new PrimitiveError('ownership-mismatch');
            return {acknowledged: true};
        }
        this.charge(op, context, -capture.bytes);
        op.captures.delete(id); op.privateBytes -= capture.bytes;
        context.releaseCaptures([id]);
        return {acknowledged: true};
    }
    /** N1's discard of a private result whose reply was replaced by a refusal (session
     * `discardUnreachable`): the capture, its bytes and handle go; idempotent. Returns this
     * operation's new private total (retained plus reservations) for N1 to adopt. */
    discardResult(owner: OperationOwner, id: string): number | undefined {
        const op = this.operations.get(ownerKey(owner));
        if (!op) return undefined;
        const capture = op.captures.get(id);
        if (capture) { op.captures.delete(id); op.privateBytes -= capture.bytes; }
        op.handles.delete(id);
        let reserved = 0;
        for (const bytes of op.reservations.values()) reserved += bytes;
        return op.privateBytes + reserved;
    }
    /** A capture accepted by a request that was then retired: its owner drops it, with its
     * bytes and N1's policy copy. Never throws; a capture already released is left alone. */
    private discard(op: OperationState, id: string, context: ExecutionContext): void {
        const capture = op.captures.get(id);
        if (!capture) return;
        op.captures.delete(id); op.privateBytes -= capture.bytes;
        try { context.releaseCaptures?.([id]); this.charge(op, context); } catch { /* accounting only */ }
    }
    /** Contract 5a: an N2 lifecycle step that injects into an owned tab (tab.retain's provenance
     * pin) runs inside this tab's execution fence: after every earlier tracked injection on it
     * has settled, with its own waits bounded by the command and taken before N2's serialized
     * ledger transaction. Its probe injections then join the held fence (`injectLifecycle`). */
    async fenced<T>(tab: Handle & {kind: 'tab'}, context: ExecutionContext, run: () => Promise<T>): Promise<T> {
        const tabId = await this.tabs.resolve(context.owner, tab, new LifecycleDeadline(context.deadline, context.signal));
        this.touch(context.owner, tabId);
        return bounded(this.serial(tabId, async () => {
            const held = this.holding.get(context.signal) ?? new Set<number>();
            held.add(tabId); this.holding.set(context.signal, held);
            try { return await run(); } finally { held.delete(tabId); }
        }, context), context.deadline, context.signal);
    }
    /** Trusted composition hook for a raw N2 probe injection (contract 5a). Inside a fence the
     * command already holds (`fenced`) the injection is only tracked. Otherwise it may start only
     * on an unfenced tab: it runs inside N2's serialized ledger transaction, where waiting for the
     * fence would stall every other lifecycle step, so a fenced tab refuses it (N2 reports the
     * anchor unresolved; nothing overlaps the pending injection). Every admitted injection joins
     * the tab's in-flight set and the operation's settlement; one into a tab the operation does
     * not own (`owned` false) is also held as foreign until it actually settles. */
    async injectLifecycle<T>(tabId: number, context: ExecutionContext | undefined, owned: boolean, start: () => Promise<T>): Promise<T> {
        if (context) { checkDeadline(context.deadline, context.signal); this.touch(context.owner, tabId); }
        const holding = !!context && !!this.holding.get(context.signal)?.has(tabId);
        if (!holding && (this.queued(tabId) || this.inflight.get(tabId)?.size)) throw new PrimitiveError('timeout');
        const pending = this.track(tabId, start(), context);
        if (context && !owned) {
            const key = ownerKey(context.owner), set = this.foreign.get(key) ?? new Set<Promise<unknown>>();
            set.add(pending); this.foreign.set(key, set);
            void pending.finally(() => { set.delete(pending); if (!set.size && this.foreign.get(key) === set) this.foreign.delete(key); }).catch(() => {});
        }
        return pending;
    }
    /** Fixed credential mechanics share N3's tab queue and exact Chrome document.
     * Only connector-owned N5 code receives this port; it is never a wire API. The wait for
     * the tab's fence is the command's own (contract 5a): it yields the operation's dispatch
     * order, ends at the submission's deadline, and reaches no browser code before admission. */
    credentialDocument<T>(handle: Handle, context: ExecutionContext, run: (document: {tabId: number; chromeDocument: string; href: string}) => Promise<T>): Promise<T> {
        const binding = this.document(handle, context);
        // The dispatch boundary this port can offer: synchronously before the fixed credential
        // mechanics start (their own inspections precede their injections; a submission is
        // conservatively dispatched from here).
        return this.serial(binding.tabId, async () => { await this.current(binding, context); context.dispatching?.(); return run({...binding}); }, context);
    }
    private document(handle: Handle, context: ExecutionContext): DocumentBinding {
        const binding = this.documents.get(handle.id);
        if (!binding || handle.kind !== 'document' || ownerKey(binding.owner) !== ownerKey(context.owner) || binding.provider !== context.provider) throw new PrimitiveError('ownership-mismatch');
        return binding;
    }
    private async current(binding: DocumentBinding, context: ExecutionContext): Promise<void> {
        checkDeadline(context.deadline, context.signal);
        const id = await this.tabs.resolve(context.owner, binding.tab, new LifecycleDeadline(context.deadline, context.signal));
        if (id !== binding.tabId) throw new PrimitiveError('stale-handle');
    }
    /** `read` names the registered read whose refresh or post-capture rebase this is. Only
     * this failed equivalence check of an actual before/after pair, for a registered
     * continuity read (readContinuitySources) on a urlRefusalFactRoutes binding, attaches the
     * closed wire class and pair facts (2.7.1). Every refusal here also carries the value-free
     * channel facts (url-policy urlChannelFacts). */
    private async rebase(binding: DocumentBinding, href: string, context: ExecutionContext, branch: 'rebase-inequivalent' | 'capture-rebase' = 'rebase-inequivalent', read?: {method?: string; source?: string}): Promise<void> {
        if (binding.href === href) return;
        const route = binding.route;
        // Any-page binding: the same Chrome document on any URL of the provider origin rebases.
        if (route === null) {
            if (!originHref(href, binding.provider)) throw refuse('document-changed', {branch}, {channel: urlChannelFacts(binding.href, href, binding.provider, null)});
            const reply = await this.page(binding, context, {operation: 'rebase', href, params: {previousHref: binding.href}});
            if (!reply.ok) throw new PrimitiveError(reply.code);
            binding.href = href;
            return;
        }
        // A same-document URL change whose path still matches the binding's registered route
        // rebases (generic bounds only; query and fragment do not matter); the harness verifies
        // the stay from what it observes. Another origin or path still refuses.
        if (!onRoutePath(route, href)) {
            const refusalClass = urlRefusalClass(binding.href, href, route) ?? undefined;
            const continuity = read?.source && Object.hasOwn(readContinuitySources, read.source) ? readContinuitySources[read.source] : undefined;
            const facts = continuity && urlRefusalFactRoutes.includes(route) && continuity.method === read!.method && continuity.route === route
                ? {...refusalClass ? {refusalClass} : {}, ...urlRefusalFacts(binding.href, href, route)} : {};
            throw refuse('document-changed', {branch, refusalClass}, {...facts, channel: urlChannelFacts(binding.href, href, binding.provider, route)});
        }
        const reply = await this.page(binding, context, {operation: 'rebase', href, params: {previousHref: binding.href}});
        if (!reply.ok) throw new PrimitiveError(reply.code);
        binding.href = href;
    }
    /** The pricing slot's original href stays equivalent to the current one under the
     * reviewed route recipe. Callers run the slot guards and the exact-document probe first. */
    private sameRoute(href: string, binding: DocumentBinding): boolean {
        const route = observedRoute(href, binding.provider);
        return !!route && equivalentObservedUrls(href, binding.href, route);
    }
    private async refresh(binding: DocumentBinding, context: ExecutionContext, frame: RefusalFrame): Promise<void> {
        await this.current(binding, context);
        const tab = await bounded(this.api.tabs.get(binding.tabId), context.deadline, context.signal);
        frame.visiblePending = !!tab.pendingUrl;
        if (!tab.url) throw refuse('document-changed', {branch: 'refresh-no-url'});
        if (tab.pendingUrl) throw refuse('document-changed', {branch: 'refresh-pending'});
        const before = binding.href;
        await this.rebase(binding, tab.url, context, 'rebase-inequivalent', frame);
        frame.tabUrlRebased = binding.href !== before;
    }
    /** `effect`: this injection performs the command's effect. Its dispatch boundary is revalidated
     * synchronously immediately before executeScript, after the asynchronous preflight above it;
     * `effect` itself is then called, still synchronously, to record that the effect is being sent. */
    private async inject<T>(binding: DocumentBinding, context: ExecutionContext, world: 'MAIN' | 'ISOLATED', func: (...args: any[]) => T | Promise<T>, args: unknown[], waitForCapture = false, effect?: () => void): Promise<T> {
        await this.current(binding, context);
        this.touch(binding.owner, binding.tabId);
        if (effect) { try { context.dispatching?.(); } catch { throw new EffectRefused(); } effect(); }
        const pending = this.track(binding.tabId, this.api.scripting.executeScript({target: {tabId: binding.tabId, documentIds: [binding.chromeDocument]}, injectImmediately: true, world, func, args}), context);
        const values = await (waitForCapture ? pending : bounded(pending, context.deadline, context.signal));
        if (values.length !== 1 || values[0]?.documentId !== binding.chromeDocument) throw this.pageRefusal(binding, 'inject-document');
        if (values[0].result === undefined) throw this.pageRefusal(binding, 'inject-result');
        checkDeadline(context.deadline, context.signal);
        return values[0].result;
    }
    /** A page-side or injection `document-changed`: the check that fired and, when the page reported
     * its own href, the value-free channel facts of the binding's href against it (2.7.1). */
    private pageRefusal(binding: DocumentBinding, pageCheck: PageCheck, pageHref?: string): PrimitiveError {
        const channel = typeof pageHref === 'string' && pageHref ? {channel: urlChannelFacts(binding.href, pageHref, binding.provider, binding.route)} : {};
        return refuse('document-changed', {branch: 'page-reply'}, {pageCheck, ...channel});
    }
    private page(binding: DocumentBinding, context: ExecutionContext, options: Pick<DocumentRequest, 'operation' | 'params'> & Partial<DocumentRequest>, effect?: () => void) {
        const request: DocumentRequest = {owner: ownerKey(context.owner), document: binding.handle, href: binding.href, origin: origins[binding.provider], deadline: context.deadline,
            maxNodes: bounds.domDefaultNodes, maxRows: bounds.documentRows, maxBytes: bounds.domExportBytes, ...options};
        return this.inject(binding, context, 'ISOLATED', this.injections.document[binding.provider], [request], false, effect).then(reply => {
            if (!reply.ok && reply.code === 'document-changed') throw this.pageRefusal(binding, pageChecks.includes(reply.check as PageCheck) ? reply.check! : 'href-guard', reply.href);
            return reply;
        });
    }
    async execute(command: Command, context: ExecutionContext): Promise<unknown> {
        const params = command.params as Record<string, unknown> | undefined;
        const frame: RefusalFrame = {provider: context.provider, method: command.method, source: (params?.endpoint ?? params?.operation) as string | undefined};
        try {
            if (!(primitiveMethods as readonly string[]).includes(command.method)) throw new PrimitiveError('invalid-input');
            const validation = validateCommand(command, {capabilities: this.capabilities, provider: context.provider, now: Date.now(), operationDeadline: context.deadline, owner: context.owner, lane: 'ordinary', lease: command.method.startsWith('network.') ? 'exclusive-auth' : 'site-sequence'});
            if (!validation.ok) throw refuse(validation.code, {branch: 'contract'});
            const operationDeadline=context.deadline;
            context = {...context, deadline: validation.deadline};
            const op = this.operation(context), p = command.params as Record<string, any>;
            let result: unknown;
            if (command.method === 'private.prove') {
                const capture = op.captures.get(p.result.id);
                if (!capture) throw new PrimitiveError('ownership-mismatch');
                // Deliberately no document lookup/injection: this is the original
                // observation even if the provider's data has since changed.
                result = structuredClone(capture.observation);
            } else if (command.method === 'private.release') {
                // Contract 5a: local and immediate under exact ownership. No document lookup,
                // injection, pacing or wait for unrelated capture or renderer work; an in-flight
                // capture keeps its own reservation and can never publish after retirement.
                result = this.release(op, p.result.id, context);
            } else {
                const observer = p.observer ? this.observers.get(p.observer.id) : undefined;
                if (p.observer && (!observer || ownerKey(observer.owner) !== ownerKey(context.owner))) throw new PrimitiveError('ownership-mismatch');
                const binding = observer?.document ?? this.document(p.document, context);
                frame.document = binding.handle.id;
                const effect = methods[command.method].cancellation === 'effect-unknown-after-dispatch';
                const execution = this.serial(binding.tabId, async () => {
                    checkDeadline(context.deadline, context.signal);
                    // Contract 5a: an uncertain action refuses every further effect; a read waits for
                    // the action's actual settlement (N1's operation fence, this tab's fence) and then runs.
                    if (effect && (op.unknown || context.uncertain?.())) throw new PrimitiveError('effect-unknown');
                    // Replays return the original acknowledgment even though the
                    // successful effect necessarily invalidated its source pin.
                    if (command.method === 'url.navigate') {
                        const prior = op.actions.get(p.actionId);
                        if (prior) {
                            if (prior.fingerprint !== JSON.stringify([command.method,command.params]) || prior.result === undefined) throw new PrimitiveError('effect-unknown');
                            return structuredClone(prior.result);
                        }
                    }
                    if (command.method !== 'url.compare') await this.refresh(binding, context, frame);
                    if (workerLookups.publicRootRefused(binding.href, command.method, p, binding.route ?? undefined)) throw refuse('unauthorized-origin', {branch: 'public-root'});
                    const rule = p.authority ? authorities[p.authority as AuthorityId] : undefined;
                    if (rule && !rule.routes.some(route => route === binding.route || parseObservedUrl(route as keyof typeof routeClasses, binding.href))) throw refuse('unauthorized-origin', {branch: 'authority'});
                    if (command.method.startsWith('url.')) return this.url(command, context, binding, op);
                    if (command.method === 'fetch.read' || command.method === 'sdk.read') { frame.captureIndex = ++binding.captures; return this.capture(command, context, binding, op, operationDeadline); }
                    if (command.method.startsWith('network.')) return this.network(command, context, binding, observer);
                    const limits = resolveLimits(command);
                    const read = async (method: DocumentRequest['operation'] = command.method as DocumentRequest['operation'], params = p, dispatch?: () => void) => {
                        // `dispatch` marks the effect injection (the command's own operation on an effect method).
                        const reply = await this.page(binding, context, {operation: method, params, authority: p.authority, rule,
                            observeRule: p.observe ? authorities[p.observe.authority as AuthorityId] : undefined,
                            maxNodes: limits.maxNodes, maxRows: limits.maxRows, maxBytes: limits.maxDomBytes}, dispatch);
                        if (!reply.ok) throw new PrimitiveError(reply.code);
                        for (const node of reply.handles) this.bind(context, node, binding.tab, binding.handle.id);
                        return reply.result;
                    };
                    if (command.method === 'document.wait') {
                        let signature: string | undefined;
                        try {
                            while (true) {
                                const value = await read();
                                if (!value.complete) return {matched: false, complete: false, limit: value.limit};
                                if (value.matched && signature === value.signature) return {matched: true, complete: true, limit: null};
                                signature = value.matched ? value.signature : undefined;
                                await pause(limits.pollMs, context.deadline, context.signal);
                            }
                        } catch (error) { if (error instanceof PrimitiveError && error.code === 'timeout') return {matched: false, complete: false, limit: 'time'}; throw error; }
                    }
                    if (!effect) return read();
                    const fingerprint = JSON.stringify([command.method, command.params]);
                    const prior = op.actions.get(p.actionId);
                    if (prior) { if (prior.fingerprint !== fingerprint || prior.result === undefined) throw new PrimitiveError('effect-unknown'); return structuredClone(prior.result); }
                    if (op.actions.size >= bounds.handlesPerOperation) throw new PrimitiveError('buffer-exhausted');
                    const actionBytes = 2 * jsonBytes(command.params) + 512;
                    const observation = this.reserve(op, context, actionBytes + (p.observe ? 2 * (p.observe.maxBytes ?? bounds.domExportBytes) : 0));
                    op.privateBytes += actionBytes; observation.update(p.observe ? 2 * (p.observe.maxBytes ?? bounds.domExportBytes) : 0);
                    const action = {fingerprint, result: undefined as unknown}; op.actions.set(p.actionId, action);
                    let dispatched = false;
                    try {
                        const performed = await read(command.method as DocumentRequest['operation'], p, () => { dispatched = true; });
                        // dom.click's mechanical receipt: whether the tab still shows this document and its URL changed.
                        if (command.method === 'dom.click') Object.assign(performed, await this.clickReceipt(binding, context, performed.urlChanged === true));
                        if (p.observe) {
                            // Before was captured inside the guard-and-click injection.
                            // After uses stable reads only. No retry path repeats click.
                            const end = Math.min(context.deadline, Date.now() + p.observe.waitMs);
                            const observeContext = {...context, deadline: end};
                            let last: Results<'document.extract'> | undefined;
                            let signature: string | undefined;
                            while (true) {
                                try {
                                    const response = await this.page(binding, observeContext, {operation: 'document.extract', params: {...p.observe, context:p.context, fields: ['text', 'node']}, authority: p.observe.authority, rule: authorities[p.observe.authority as AuthorityId], allowRoomReacquisition: Date.now() + bounds.pollDefaultMs < end, maxNodes: p.observe.maxNodes ?? bounds.domDefaultNodes, maxRows: p.observe.maxRows ?? bounds.documentRows, maxBytes: p.observe.maxBytes ?? bounds.domExportBytes});
                                    if (!response.ok) throw new PrimitiveError(response.code);
                                    last = response.result;
                                    for (const node of response.handles) this.bind(context, node, binding.tab, binding.handle.id);
                                    const next = JSON.stringify(last);
                                    if (last!.complete && signature === next) break;
                                    signature = next;
                                    await pause(bounds.pollDefaultMs, end, context.signal);
                                } catch (error) {
                                    if (error instanceof PrimitiveError && ['timeout', 'node-replaced'].includes(error.code)) {
                                        last = {...(last ?? performed.observation.before), complete: false, limit: error.code === 'timeout' ? 'time' : 'nodes'}; break;
                                    }
                                    throw error;
                                }
                            }
                            performed.observation.after = last;
                        }
                        // A late completion is uncertain, never an acknowledgment (contract 5a).
                        checkDeadline(context.deadline, context.signal);
                        action.result = command.method === 'dom.click' || command.method === 'dom.scroll' ? structuredClone(performed) : {actionId: performed.actionId, effect: performed.effect, document: performed.document}; return performed;
                    } catch (error) {
                        // The effect injection never started (refused at the dispatch boundary, or the
                        // read-only preflight failed or was retired): nothing reached Chrome, so the
                        // action identity and its record bytes are returned and nothing new is uncertain.
                        if (!dispatched) {
                            if (op.actions.get(p.actionId) === action) { op.actions.delete(p.actionId); op.privateBytes -= actionBytes; try { this.charge(op, context); } catch { /* accounting only */ } }
                            throw error;
                        }
                        // A definite preflight rejection remains an error, but its
                        // action ID is still consumed. An interrupted dispatch poisons
                        // this operation until N2 cleanup proves quiescence.
                        if (!(error instanceof PrimitiveError) || ['timeout', 'cancelled', 'document-changed', 'internal-error', 'effect-unknown'].includes(error.code)) { op.unknown = true; throw new PrimitiveError('effect-unknown'); }
                        throw error;
                    } finally {
                        // Contract 5a: the observation reservation belongs to the raw work, not to
                        // the logical deadline. While this action's injection (serialized on the tab)
                        // is still pending in Chrome, its possible before/after reply stays charged.
                        const raw = [...(this.inflight.get(binding.tabId) ?? [])];
                        if (raw.length) void Promise.allSettled(raw).then(() => { try { observation.release(); } catch { /* accounting only */ } });
                        else observation.release();
                    }
                }, context, sharedReads.includes(command.method) ? 'shared' : 'exclusive');
                result = await (command.method === 'sdk.read' || command.method === 'fetch.read' || command.method === 'network.observe' ? bounded(execution, context.deadline, context.signal) : execution);
            }
            const reply = {protocol: 1, requestId: command.requestId, owner: command.owner, method: command.method, ok: true, result};
            if (jsonBytes(reply) > methods[command.method].maxOutputBytes) throw new PrimitiveError('oversized');
            const captured = command.method === 'private.prove' ? op.captures.get(p.result.id)?.policy : undefined;
            if (!replyMatchesCommand(reply, command, captured)) throw new PrimitiveError('invalid-result');
            return result;
        } catch (error) {
            // Only a code and, revalidated, rebase()'s closed diagnostic (2.7.1) leave the executor.
            const fixed = error instanceof PrimitiveError || error instanceof TabLifecycleError || error instanceof ConnectorError ? new ConnectorError(error.code, error instanceof ConnectorError ? error.diagnostic : undefined) : new ConnectorError('internal-error');
            this.refusals.record(ownerKey(context.owner), frame, error, fixed.code);
            throw fixed;
        }
    }
    /** After a dom.click: one Chrome tab sample and one top-frame href probe. It never throws (the click
     * was dispatched; a failed sample is no evidence of sameness): `documentSame` only when the probe
     * answered from this binding's Chrome document, `urlChanged` when the page, Chrome's URL or a
     * pending navigation shows another URL. */
    private async clickReceipt(binding: DocumentBinding, context: ExecutionContext, pageChanged: boolean): Promise<{documentSame: boolean; urlChanged: boolean}> {
        const end = context.deadline - 100;
        let documentSame = false, urlChanged = pageChanged;
        try {
            const tab = await bounded(this.api.tabs.get(binding.tabId), end, context.signal);
            if (tab.pendingUrl || tab.url && tab.url !== binding.href) urlChanged = true;
            const probe = await bounded(this.track(binding.tabId, this.api.scripting.executeScript({target: {tabId: binding.tabId, frameIds: [0]}, injectImmediately: true, world: 'ISOLATED', func: this.injections.probes.href, args: []}), context), end, context.signal);
            documentSame = probe.length === 1 && probe[0]?.documentId === binding.chromeDocument;
            if (!documentSame || probe[0]?.result !== binding.href) urlChanged = true;
        } catch { /* no evidence */ }
        return {documentSame, urlChanged};
    }
    private privateBindings(p: Record<string, any>, binding: DocumentBinding, op: OperationState): {sink: string; value: unknown}[] {
        return (p.privateInputs ?? []).flatMap((input: {pair: string; result: Handle; indices: number[]}) => {
            const rule = privatePairs[input.pair]!, capture = op.captures.get(input.result.id);
            if (!capture || capture.document !== binding.handle.id || !rule.source.id.split('|').includes(capture.source) || !capture.observation.complete) throw new PrimitiveError('ownership-mismatch');
            const values: unknown[] = [];
            for (const registered of rule.source.paths) {
                let i = 0;
                const path = registered.split('.').map(part => part === '*' ? input.indices[i++]! : part);
                if (i !== input.indices.length || path.some(v => v === undefined)) continue;
                let responsePath = path;
                if (capture.graph) {
                    const canonical = path.slice(1).filter(p => typeof p === 'string').join('.');
                    const field = capture.graph.fields.find(field => field.path === canonical);
                    if (!field) continue;
                    let fieldIndex = 0; const names = ['data', ...field.responsePath.split('.')];
                    responsePath = path.map(part => typeof part === 'number' ? part : names[fieldIndex++]!);
                }
                const value = atPath(capture.raw.value, responsePath);
                if (value !== undefined) values.push(value);
            }
            if (values.length !== 1 || jsonBytes(values[0]) > rule.source.maxBytes) throw new PrimitiveError('unauthorized-endpoint');
            return workerLookups.privatePairBindings(input.pair, rule.sink.paths, values);
        });
    }
    private async url(command: Command, context: ExecutionContext, binding: DocumentBinding, op: OperationState): Promise<unknown> {
        const p = command.params as Record<string, any>;
        let entry: PrivateUrl | undefined;
        if (p.url) {
            entry = op.urls.get(p.url.id);
            if (!entry || entry.document !== binding.handle.id) throw new PrimitiveError('ownership-mismatch');
        }
        const currentHref = await this.inject(binding, context, 'ISOLATED', this.injections.probes.href, []);
        if (currentHref === null) throw new PrimitiveError('oversized');
        if (command.method === 'url.compare') {
            const recipe = urlComparisonRecipes[p.recipe as keyof typeof urlComparisonRecipes];
            if (entry!.value.route === null || !(recipe.routes as readonly string[]).includes(entry!.value.route)) throw new PrimitiveError('unauthorized-action');
            // A current href whose path still matches the entry's route is `equivalent`: the page may
            // rewrite its own query or fragment in place; the harness verifies the stay itself.
            const route = entry!.value.route;
            return {document: binding.handle, relation: entry!.value.href === currentHref ? 'equal' : onRoutePath(route, currentHref) ? 'equivalent' : 'different'};
        }
        // The page's own href on the binding's route path (Chrome's tab URL may lag it) rebases; anything else refuses.
        if (currentHref !== binding.href) await this.rebase(binding, currentHref, context);
        if (command.method === 'url.navigate') return this.navigate(command,context,binding,op,entry!);
        let value: OriginUrl | null = null, source: string = p.source ?? p.recipe;
        let redirectInput: Record<string, unknown> | undefined;
        if (command.method === 'url.transform') {
            const source = entry!.value;
            if (entry!.source !== 'current-document' || source.route === null || !equivalentObservedUrls(source.href, binding.href, source.route)) throw new PrimitiveError('guard-failed');
            value = transformObservedUrl(p.recipe, source as ObservedUrl, p.input);
        } else if (p.source === 'current-document') {
            const same = await this.inject(binding, context, 'ISOLATED', this.injections.probes.same, [binding.href]);
            if (!same) throw this.pageRefusal(binding, 'same-probe');
            // A registered binding keeps its route's registered public keys; an any-page binding
            // reports every query segment. Both carry the full href (the harness interprets it).
            const route = binding.route === null ? null : observedRoute(binding.href, binding.provider);
            value = route ? parseObservedUrl(route, binding.href) : binding.route === null ? parseOriginUrl(binding.href, binding.provider) : null;
        } else {
            const rule = workerLookups.observeSource(p.source);
            if (rule?.kind === 'captured-result') ({value, redirectInput} = workerLookups.observedFromCapture(rule, op.captures.get(p.result.id), binding.handle.id));
            else if (rule?.kind === 'node-link') {
                const reply = await this.page(binding, context, {operation:'url.link',params:{node:p.node},authority:rule.authority as AuthorityId,rule:authorities[rule.authority as AuthorityId]});
                if (!reply.ok) throw new PrimitiveError(reply.code);
                value = parseObservedUrl(rule.route as keyof typeof routeClasses, reply.result.href);
            } else throw new PrimitiveError('unauthorized-action');
        }
        if (!value) throw new PrimitiveError('guard-failed');
        const retained: PrivateUrl = {document: binding.handle.id, value, source, sourceHref:entry?.value.href ?? binding.href,
            ...(p.node ? {node:p.node} : {}), ...(command.method === 'url.transform' ? {stay:structuredClone(p.input)} : {}), ...(redirectInput ? {redirectInput:structuredClone(redirectInput)} : {})};
        const bytes = jsonBytes(retained);
        this.charge(op, context, bytes);
        const handle = opaqueHandle('private-url');
        try { this.bind(context, handle, binding.tab, binding.handle.id); }
        catch (error) { this.charge(op, context); throw error; }
        op.urls.set(handle.id, retained); op.privateBytes += bytes;
        const projection = value.public.filter(v => publicValue(v.value) && publicEvidenceValue(v.value, 512) && publicText(96, 1).check(v.key)).slice(0, 128);
        const href = p.source === 'current-document' && binding.route === null && originHref(value.href, binding.provider) ? {href: value.href} : {};
        return {document: binding.handle, url: handle, route: value.route, ...href, public: projection, complete: projection.length === value.public.length, limit: projection.length === value.public.length ? null : 'bytes'};
    }
    private async navigate(command: Command, context: ExecutionContext, binding: DocumentBinding, op: OperationState, entry: PrivateUrl): Promise<unknown> {
        const p = command.params as Params<'url.navigate'>, recipe = urlNavigationRecipes[p.recipe];
        if (!this.tabs.navigateRegistered || p.tab.id !== binding.tab.id || binding.route === null || entry.source !== recipe.source || entry.value.route !== recipe.route) throw new PrimitiveError('unauthorized-action');
        if (entry.consumed) throw new PrimitiveError('effect-unknown');
        if (entry.value.fragment || !parseObservedUrl(recipe.route,entry.value.href)) throw new PrimitiveError('guard-failed');
        // The source document is still the binding's route (path only); navigation authority above is unchanged.
        if (!onRoutePath(binding.route,entry.sourceHref) || !onRoutePath(binding.route,binding.href)) throw refuse('document-changed',{branch:'navigate-source'},{channel:urlChannelFacts(entry.sourceHref,binding.href,binding.provider,binding.route)});
        const {authority: linkAuthority} = workerLookups.navigationGuard(p.recipe, entry);
        if (op.actions.size >= bounds.handlesPerOperation) throw new PrimitiveError('buffer-exhausted');
        const bytes = 2 * jsonBytes(command.params) + 512;
        this.charge(op, context, bytes); op.privateBytes += bytes;
        const action = {fingerprint:JSON.stringify([command.method,command.params]),result:undefined as unknown};
        op.actions.set(p.actionId,action); entry.consumed = true;
        let refused = false;
        try {
            await this.tabs.navigateRegistered(context.owner,binding.tab,{recipe:p.recipe,href:entry.value.href,sourceHref:binding.href},async tabId => {
                // No this.inject/current here: N2 holds its ledger transaction.
                // The fixed operation validates the original node and dispatches
                // synchronously in the original Chrome Document.
                const request: DocumentRequest = {operation:'url.navigate',owner:ownerKey(context.owner),document:binding.handle,href:binding.href,origin:origins[binding.provider],deadline:context.deadline,
                    params:{href:entry.value.href,actionId:p.actionId,...(entry.node ? {node:entry.node} : {})},
                    ...(entry.node ? {authority:linkAuthority!,rule:authorities[linkAuthority!]} : {}),
                    maxNodes:bounds.domDefaultNodes,maxRows:bounds.documentRows,maxBytes:bounds.domExportBytes};
                // The effect-dispatch boundary (contract 5a), synchronously before the one injection
                // that navigates, after N2's asynchronous preflight.
                try { context.dispatching?.(); } catch (error) { refused = true; throw error; }
                const response = await this.track(tabId,this.api.scripting.executeScript({target:{tabId,documentIds:[binding.chromeDocument]},injectImmediately:true,world:'ISOLATED',func:this.injections.document[binding.provider],args:[request]}),context);
                if (response.length !== 1 || response[0]?.documentId !== binding.chromeDocument || !response[0].result?.ok) throw new PrimitiveError('effect-unknown');
            },new LifecycleDeadline(context.deadline,context.signal));
            action.result = {actionId:p.actionId,effect:'performed',document:binding.handle};
            return structuredClone(action.result);
        } catch (error) {
            // Refused at the dispatch boundary: nothing reached Chrome, so the action identity and
            // its record bytes are returned and nothing new is uncertain (the URL stays consumed).
            // A retirement inside N2's transaction keeps the conservative handling below.
            if (refused) {
                if (op.actions.get(p.actionId) === action) { op.actions.delete(p.actionId); op.privateBytes -= bytes; try { this.charge(op, context); } catch { /* accounting only */ } }
                throw new EffectRefused();
            }
            // N2 never retries uncertain dispatch; the URL stays consumed even
            // after a definite preflight refusal.
            if (!(error instanceof TabLifecycleError) || ['effect-unknown','timeout','cancelled','internal-error'].includes(error.code)) { op.unknown = true; throw new PrimitiveError('effect-unknown'); }
            throw error;
        }
    }
    private async capture(command: Command, context: ExecutionContext, binding: DocumentBinding, op: OperationState, operationDeadline:number): Promise<Observation> {
        const p = command.params as Record<string, any>, limits = resolveLimits(command);
        if (op.captures.size >= bounds.privateResultsPerOperation) throw new PrimitiveError('buffer-exhausted');
        let policy: ProjectionPolicy, pricingSlot:PricingCacheSlot|undefined;
        const request: CaptureRequest = {href: binding.href, origin: origins[binding.provider], deadline: context.deadline, source: p.endpoint ?? p.operation};
        if (command.method === 'fetch.read') {
            const rule: EndpointClass = endpoints[p.endpoint as EndpointId];
            const query = rule.graph ? p.query ?? readDocuments[rule.graph as GraphOperation] : undefined;
            const graph = rule.graph ? validateReadDocument(query!, readDocumentPolicies(rule.graph as GraphOperation))! : undefined;
            const {input: _schema, projection: _projection, ...serializableRule} = rule;
            let bindings: {sink: string; value: unknown}[];
            try { bindings = this.privateBindings(p, binding, op); } catch (error) { throw tagged(error, {branch: 'private-input'}); }
            request.fetch = {rule: serializableRule, input: p.input, query, operationName: graph?.operation, originalOperationName: workerLookups.originalOperationName(p.endpoint), maxBytes: limits.maxBodyBytes!, bindings};
            const pricingCache=workerLookups.pricingCache(p.endpoint);
            if(pricingCache){
                let scope:string;
                try{scope=workerLookups.pricingScope(pricingCache,p.input);}catch(error){throw tagged(error,{branch:'scope-alternates'});}
                pricingSlot=op.pricingCaches.get(binding.handle.id);
                // Fail closed before dispatch, in order: the slot's own pending, scope, expiry and
                // use-count guards; then, only if the page rewrote its URL, the exact pinned Chrome
                // document (documentIds-targeted probe); then the reviewed route equivalence.
                if(pricingSlot){
                    const slot={slotUses:pricingSlot.uses,slotAgeMs:Date.now()-pricingSlot.createdAt,selectionPresent:!!pricingSlot.selection,hrefChangedSinceSlot:pricingSlot.href!==binding.href};
                    if(pricingSlot.latched||!pricingSlot.selection&&pricingSlot.pending>0)throw refuse('unauthorized-endpoint',{branch:'slot-pending',...slot});
                    if(pricingSlot.scope!==scope)throw refuse('unauthorized-endpoint',{branch:'slot-scope',...slot});
                    if(pricingSlot.expiresAt<=Date.now())throw refuse('unauthorized-endpoint',{branch:'slot-expired',...slot});
                    if(pricingSlot.uses>=pricingCache.maxDispatches)throw refuse('unauthorized-endpoint',{branch:'slot-uses',...slot});
                    if(pricingSlot.href!==binding.href){
                        const location=await this.inject(binding,context,'ISOLATED',this.injections.probes.href,[]);
                        const continuity=Object.hasOwn(readContinuitySources,request.source)?readContinuitySources[request.source]:undefined;
                        // Hilton's pricing slot keeps its reviewed route equivalence (not path-only continuity).
                        const bindingRoute=observedRoute(binding.href,binding.provider);
                        let accepted=location===binding.href;
                        if(!accepted&&continuity&&bindingRoute&&typeof location==='string')accepted=continuity.method===command.method&&continuity.route===bindingRoute&&equivalentObservedUrls(binding.href,location,bindingRoute);
                        if(!accepted)throw refuse('unauthorized-endpoint',{branch:'slot-document-probe',...slot,sameDocumentProbe:false});
                        // Both URLs this guard compares already exist; only the closed class is recorded.
                        const route=observedRoute(pricingSlot.href,binding.provider);
                        if(!this.sameRoute(pricingSlot.href,binding))throw refuse('unauthorized-endpoint',{branch:'slot-route',...slot,sameDocumentProbe:true,routeEquivalent:false,refusalClass:route?urlRefusalClass(pricingSlot.href,binding.href,route)??undefined:undefined});
                    }
                }
                if(!pricingSlot){
                    const bytes=jsonBytes([binding.href,scope])+512;this.charge(op,context,bytes);op.privateBytes+=bytes;
                    pricingSlot={href:binding.href,scope,createdAt:Date.now(),expiresAt:Math.min(operationDeadline,command.deadline,Date.now()+pricingCache.maxLifetimeMs),uses:0,pending:0,latched:false};op.pricingCaches.set(binding.handle.id,pricingSlot);
                }
                request.fetch.pricingCache=pricingSlot.selection;request.deadline=Math.min(request.deadline,pricingSlot.expiresAt);
                // Revalidated after the asynchronous probe above: a concurrent fetch may have
                // dispatched meanwhile (contract 5a shared reads).
                if(pricingSlot.latched||!pricingSlot.selection&&pricingSlot.pending>0||pricingSlot.uses>=pricingCache.maxDispatches)throw refuse('unauthorized-endpoint',{branch:pricingSlot.uses>=pricingCache.maxDispatches?'slot-uses':'slot-pending',slotUses:pricingSlot.uses,selectionPresent:!!pricingSlot.selection});
                // Reserve before dispatch. A lost initialization reply cannot
                // trigger another storage lookup or regenerate the flow UUID:
                // its count is never returned, so the slot keeps refusing.
                pricingSlot.pending++;pricingSlot.uses++;
            }
            if(p.continuation)request.fetch.continuation=p.continuation;
            if(p.configurationSource){
                const capture=op.captures.get(p.configurationSource.id);
                if(!capture||capture.document!==binding.handle.id||!workerLookups.continuationSource(capture.source,p.endpoint)||!capture.raw.configuration||capture.configurationConsumed||!capture.observation.complete||capture.raw.configurationExpiresAt!<=Date.now()||!capture.observation.facts.some(f=>f.id==='http.status'&&typeof f.value==='number'&&f.value>=200&&f.value<300))throw new PrimitiveError('unauthorized-endpoint');
                // Consume before dispatch, including lost/error replies. A caller
                // cannot turn a valid old snapshot into reusable config authority.
                capture.configurationConsumed=true;
                request.fetch.configuration=structuredClone(capture.raw.configuration);
                request.deadline=Math.min(request.deadline,capture.raw.configurationExpiresAt!);
            }
            policy = {source: p.endpoint, projection: rule.projection, identities: rule.identities, facts: rule.facts, graph, publicPaths: p.publicPaths};
        } else {
            const rule = sdkOperations[p.operation as SdkOperation];
            const projection: Projection = {publicPaths: rule.publicPaths, privatePaths: [], maxEntries: 8, maxTextLength: 128};
            policy = {source: p.operation, projection, identities: rule.identities, facts: rule.facts};
        }
        // This request's raw buffer stays reserved until the injection actually settles and its
        // capture is published or disposed (contract 5a), not merely until its logical deadline.
        const buffer = this.reserve(op, context, (request.fetch?.maxBytes ?? 65536) + 32768);
        try {
            let response: Awaited<ReturnType<typeof captureHotelRead>>;
            try { response = await this.inject(binding, context, 'MAIN', this.injections.capture[binding.provider], [request], true); }
            catch (error) { throw tagged(error, {branch: 'capture-reply', reply: 'absent'}); }
            const reply = response.ok ? 'ok' : response.code;
            if(pricingSlot){
                pricingSlot.pending--;
                const latch=pricingSlot;
                try{
                const selection=response.pricingCache;
                const slot={reply,slotUses:pricingSlot.uses,slotAgeMs:Date.now()-pricingSlot.createdAt,selectionPresent:!!selection};
                // A page refusal before any cache selection keeps its own fixed code; the slot
                // latches, so the document still refuses later pricing fetches.
                if(!response.ok&&!selection)throw refuse(response.code,{branch:'selection-missing',...slot});
                if(!selection)throw refuse('unauthorized-endpoint',{branch:'selection-missing',...slot});
                if(typeof selection.value!=='string'||!/^[A-Za-z0-9-]{1,128}$/.test(selection.value)||!['existing','ephemeral'].includes(selection.origin)||Object.keys(selection).sort().join(',')!=='origin,value')throw refuse('unauthorized-endpoint',{branch:'selection-malformed',...slot});
                if(pricingSlot.expiresAt<=Date.now())throw refuse('unauthorized-endpoint',{branch:'selection-expired',...slot});
                if(pricingSlot.selection&&(pricingSlot.selection.value!==selection.value||pricingSlot.selection.origin!==selection.origin))throw refuse('unauthorized-endpoint',{branch:'selection-changed',...slot});
                // Exact internal envelope; fixed reservation includes its copy. Concurrent replies
                // agree on this one selection (selection-changed above).
                pricingSlot.selection??={value:selection.value,origin:selection.origin};
                }catch(error){latch.latched=true;throw error;}
            }
            if (!response.ok) throw refuse(response.code, {branch: 'capture-reply', reply});
            const capture = response.capture;
            if (!capture.href) throw refuse('document-changed', {branch: 'capture-rebase', reply});
            if (capture.href !== binding.href) {
                const eligible = Object.hasOwn(readContinuitySources, request.source) ? readContinuitySources[request.source] : undefined;
                if (!eligible || eligible.method !== command.method || binding.route !== eligible.route) {
                    // Any other source keeps a moved href only when Chrome itself already reports it:
                    // one tab read inside the deadline, never retried. The rebase below still requires
                    // the reviewed equivalence and the exact page rebase on the pinned document.
                    await this.current(binding, context);
                    const tab = await bounded(this.api.tabs.get(binding.tabId), context.deadline, context.signal);
                    if (tab.pendingUrl || tab.url !== capture.href) throw refuse('document-changed', {branch: 'capture-rebase', reply});
                }
            }
            await this.rebase(binding, capture.href, context, 'capture-rebase', {method: command.method, source: request.source});
            if (capture.facts.some(f => f.id === 'http.status' && f.value === 429)) await context.report429();
            const rawBytes = jsonBytes(capture);
            buffer.update(rawBytes);
            const handle = opaqueHandle('private-result');
            const projected = await projectCapture(capture, policy, p.salt, handle);
            checkDeadline(context.deadline, context.signal);
            const redirectInput = workerLookups.retainsInput(policy.source) ? structuredClone(p.input) as Record<string, unknown> : undefined;
            const raw: CapturedRead = rawValueSources.has(policy.source) ? capture : {...capture, value: undefined};
            const bytes = (raw === capture ? rawBytes : jsonBytes(raw)) + jsonBytes(projected.observation) + (redirectInput ? jsonBytes(redirectInput) : 0);
            // Our retained copy, N1's capture policy/replay copy and pending frame
            // share the same operation limit; N1 accounts for its own copies.
            buffer.update(bytes);
            this.bind(context, handle, binding.tab, binding.handle.id);
            context.capture(projected.policy);
            op.captures.set(handle.id, {document: binding.handle.id, source: policy.source, raw, graph: policy.graph, ...(redirectInput ? {redirectInput} : {}), ...projected, bytes});
            op.privateBytes += bytes; buffer.release();
            // Contract 5a: if this request is retired before N1 accepts its reply, its
            // connector owner discards the capture; no client release is needed.
            context.signal.addEventListener('abort', () => this.discard(op, handle.id, context), {once: true});
            return structuredClone(projected.observation);
        } finally { buffer.release(); }
    }
    private async network(command: Command, context: ExecutionContext, binding: DocumentBinding, observer?: Observer): Promise<unknown> {
        const p = command.params as Record<string, any>;
        const handle = command.method === 'network.observe' ? opaqueHandle('observer') : p.observer as Handle & {kind: 'observer'};
        if (command.method === 'network.observe' && [...this.observers.values()].filter(o => ownerKey(o.owner) === ownerKey(context.owner)).length >= bounds.observations) throw new PrimitiveError('buffer-exhausted');
        const expiresAt = observer?.expiresAt ?? Math.min(command.deadline, Date.now() + (p.durationMs ?? 15000));
        const key = observer?.key ?? opaqueHandle('observer').id;
        const operation = this.operation(context), observerBytes = bounds.observations * 65536 + 65536;
        if (command.method === 'network.observe') {
            this.charge(operation, context, observerBytes);
            try { this.bind(context, handle, binding.tab, binding.handle.id); } catch (error) { this.charge(operation, context); throw error; }
            // Keep intent, key and reservation even when Chrome loses its reply
            // after installing the wrapper. Cleanup still owns that observer.
            this.observers.set(handle.id, {owner: {...context.owner}, document: binding, expiresAt, key, bytes: observerBytes});
            operation.privateBytes += observerBytes;
        }
        let reply;
        try { reply = await this.inject(binding, context, 'MAIN', this.injections.network[binding.provider], [{action: command.method === 'network.observe' ? 'start' : command.method === 'network.stop' ? 'stop' : 'read', key, href: binding.href, expiresAt}], command.method === 'network.observe'); } catch (error) { this.charge(operation, context); throw error; }
        if (!reply.ok) { this.charge(operation, context); throw new PrimitiveError(reply.code); }
        if (command.method === 'network.observe') return {observer: handle, expiresAt};
        if (command.method === 'network.stop') { this.observers.delete(handle.id); operation.privateBytes -= observer!.bytes; this.charge(operation, context); return {acknowledged: true}; }
        return reply.result;
    }
    /** Trusted composition hook, only after N2.end has confirmed closure of all
     * uncertain owned tabs. Never exposed as an ordinary command. False (nothing discarded)
     * while an injection into a tab the operation never owned is still pending: closing the
     * operation's own tabs did not end it, so only its actual settlement discharges the fence. */
    confirmClosedTabs(owner: OperationOwner): boolean {
        const key = ownerKey(owner);
        if (this.foreign.get(key)?.size) return false;
        for (const [id, binding] of this.documents) if (ownerKey(binding.owner) === key) this.documents.delete(id);
        for (const [id, observer] of this.observers) if (ownerKey(observer.owner) === key) this.observers.delete(id);
        this.operations.delete(key); this.touched.delete(key); this.refusals.release(key);
        return true;
    }
    /** Primitive cleanup only. The composed executor must ALSO await N2.end with
     * this same absolute deadline before releasing N1's site lease. */
    /** True only on positive evidence: the tab shows a different document, or is confirmed missing. */
    private async replaced(tabId: number, documentId: string, deadline: number): Promise<boolean> {
        try {
            // Never start a probe after the cleanup deadline or beside an unsettled injection on this tab.
            if (Date.now() >= deadline || this.inflight.get(tabId)?.size) throw new PrimitiveError('timeout');
            const current = await bounded(this.track(tabId, this.api.scripting.executeScript({target: {tabId, frameIds: [0]}, injectImmediately: true, world: 'ISOLATED', func: this.injections.probes.pin, args: ['']})), deadline);
            return typeof current[0]?.documentId === 'string' && current[0].documentId !== documentId;
        } catch {
            // Positive evidence only: a confirmed missing tab. Timeout or any other failure is unconfirmed.
            try { await bounded(this.api.tabs.get(tabId), deadline); return false; } catch (error) { return absentTab(error, tabId); }
        }
    }
    async settle(owner: OperationOwner, deadline: number): Promise<boolean> {
        const key = ownerKey(owner), state = this.operations.get(key), touched = this.touched.get(key);
        this.refusals.release(key);
        if (!state && !touched) return true;
        // Earlier work gets at most half of the remaining cleanup budget: unsettled Chrome work
        // leaves this unconfirmed, and N2 still has time to confirm the owned tabs closed.
        const waitEnd = Date.now() + Math.floor(Math.max(0, deadline - Date.now()) / 2);
        try {
            // A timed-out pin or readiness injection keeps the fence until Chrome settles it
            // (or N2 confirms the tab closed, through confirmClosedTabs).
            for (const tabId of touched ?? []) await bounded(Promise.allSettled([...(this.inflight.get(tabId) ?? [])]), waitEnd);
            if (!state) { this.touched.delete(key); return true; }
            for (const binding of this.documents.values()) if (ownerKey(binding.owner) === key) {
                const fence = this.fences.get(binding.tabId); if (fence) await bounded(Promise.allSettled([fence.exclusive, ...fence.readers]), waitEnd);
                await bounded(Promise.allSettled([...(this.inflight.get(binding.tabId) ?? [])]), waitEnd);
                for (const [id, observer] of this.observers) if (observer.document === binding) {
                    // Observers self-expire. Failed stop must wait for expiry before
                    // cleanup can claim quiescence; a new worker cannot reclaim it.
                    if (Date.now() < observer.expiresAt) {
                        const response = await bounded(this.track(binding.tabId, this.api.scripting.executeScript({target: {tabId: binding.tabId, documentIds: [binding.chromeDocument]}, injectImmediately: true, world: 'MAIN', func: this.injections.network[binding.provider], args: [{action: 'stop', key: observer.key, href: binding.href, expiresAt: observer.expiresAt}]})), deadline);
                        if (!response[0]?.result?.ok) return false;
                    }
                    this.observers.delete(id);
                }
                // Observed live: a document the tab has since navigated away from no longer exists;
                // Chrome rejects the release. Only a document the tab verifiably no longer shows (or a
                // closed tab) holds no pin; any other rejection stays unconfirmed.
                const released = await bounded(this.track(binding.tabId, this.api.scripting.executeScript({target: {tabId: binding.tabId, documentIds: [binding.chromeDocument]}, injectImmediately: true, world: 'ISOLATED', func: this.injections.document[binding.provider], args: [{operation: 'release', owner: key, document: binding.handle, href: binding.href, origin: origins[binding.provider], deadline, params: {}, maxNodes: bounds.domDefaultNodes, maxRows: bounds.documentRows, maxBytes: bounds.domExportBytes}]})), deadline).catch(async (error: unknown) => { if (await this.replaced(binding.tabId, binding.chromeDocument, deadline)) return []; throw error; });
                if (released.length && !released[0]?.result?.ok) return false;
                if (!state.unknown) this.documents.delete(binding.handle.id);
            }
            // Actions have no asynchronous page continuation. A timed-out Chrome
            // injection still needs N2 tab closure; report uncertainty to composer.
            if (state.unknown) return false;
            this.operations.delete(key); this.touched.delete(key);
            return true;
        } catch { return false; }
    }
}
