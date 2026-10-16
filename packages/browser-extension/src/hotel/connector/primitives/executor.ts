import {bounds, methods, validateCommand, resolveLimits, replyMatchesCommand, extendedCapabilities, type CapturedObservationPolicy,
    type Command, type ErrorCode, type Handle, type OperationOwner, type Results, type Method, type Params} from '../contract.js';
import {authorities, configurationContinuations, endpoints, sdkOperations, privatePairs, privatePairValues, routeAllowed, routeClasses, publicRootSources, publicRoots, originalOperationNames, pricingCaches, type AuthorityId, type EndpointId, type SdkOperation} from '../security-registry.js';
import {origins, providers, type EndpointClass, type Projection, type Provider} from '../policy-schema.js';
import {readDocuments, readDocumentPolicies, type GraphOperation} from '../graphql-registry.js';
import {validateReadDocument, type ReadDocument} from '../graphql-policy.js';
import {parseObservedUrl, observedRoute, equivalentObservedUrls, transformObservedUrl, retainedInputMatches, urlRefusalClass, urlComparisonRecipes, urlNavigationRecipes, urlObserveSources, urlTransformRecipes, type ObservedUrl, type UrlStay} from '../url-policy.js';
import type {PricingCacheRule, UrlObserveSourceRule} from '../registry/shared.js';
import {jsonBytes} from '../schema.js';
import {PrimitiveError, publicValue, opaqueHandle, ownerKey, atPath, bounded, checkDeadline, pause} from './common.js';
import {projectCapture, type CapturedRead, type Observation, type ProjectionPolicy} from './projection.js';
import type {hotelDocumentPrimitive, DocumentRequest} from './document-page.js';
import type {captureHotelRead, CaptureRequest, PricingCacheSelection} from './capture-page.js';
import type {NetworkRequest} from './network-page.js';
import type {documentPinProbe, currentHrefProbe, sameDocumentProbe} from './probe-page.js';
import {packagedInjections} from './packaged-injections.js';
import {RefusalRecorder, refuse, tagged, type RefusalFrame} from './refusal-diagnostics.js';
import {LifecycleDeadline, TabLifecycleError, absentTab} from '../../tab-lifecycle-deadline.js';
import type {HotelBrowserApi} from '../../runtime.js';
import type {HotelTabLifecycle} from '../../tab-lifecycle.js';
import type {ExecutionContext, PrimitiveExecutor} from '../transport/session.js';
import {ConnectorError} from '../transport/wire.js';

/** B3-U (A2): the only captures whose returned href may differ from the binding's. The worker
 * decides this itself, never from the page: a reply href that is not the binding's exact href is
 * retained only for one of these sources, by its own method, on its own route, and then only
 * through the reviewed route equivalence and the exact page rebase. Every other source must
 * return the binding href exactly. */
const readContinuitySources: Readonly<Record<string, {readonly method: 'sdk.read' | 'fetch.read'; readonly route: string}>> = {
    'hilton.configuration': {method: 'sdk.read', route: 'hilton.rooms'}, 'hilton.native-metadata': {method: 'sdk.read', route: 'hilton.rooms'},
    'hilton.availability': {method: 'fetch.read', route: 'hilton.rooms'}, 'hilton.rooms': {method: 'fetch.read', route: 'hilton.rooms'}, 'hilton.payment': {method: 'fetch.read', route: 'hilton.rooms'},
    'ihg.configuration': {method: 'sdk.read', route: 'ihg.search'}, 'ihg.destinations': {method: 'fetch.read', route: 'ihg.search'},
    'ihg.catalog': {method: 'fetch.read', route: 'ihg.search'}, 'ihg.offers': {method: 'fetch.read', route: 'ihg.search'},
};
const primitiveMethods = ['destination.observe', 'url.observe', 'url.transform', 'url.compare', 'url.navigate', 'document.probe', 'document.extract', 'document.snapshot', 'document.wait', 'document.scroll', 'sdk.read', 'fetch.read', 'private.prove', 'private.release', 'network.observe', 'network.read', 'network.stop', 'public.click', 'public.fill'] as const;
export const primitiveCapabilities = primitiveMethods.map(method => methods[method].capability);
interface DocumentBinding {handle: Handle & {kind: 'document'}; owner: OperationOwner; provider: Provider; tab: Handle; tabId: number; chromeDocument: string; href: string; captures: number}
interface PrivateCapture {document: string; source: EndpointId | SdkOperation; raw: CapturedRead; observation: Observation; policy: CapturedObservationPolicy; graph?: ReadDocument; redirectInput?: Record<string, unknown>; configurationConsumed?:boolean; bytes: number}
interface PrivateUrl {document: string; value: ObservedUrl; source: string; sourceHref: string; node?: Handle; stay?: UrlStay; redirectInput?: Record<string, unknown>; consumed?: boolean}
interface PricingCacheSlot {href:string;scope:string;createdAt:number;expiresAt:number;uses:number;selection?:PricingCacheSelection;pending:boolean}
interface OperationState {pricingCaches:Map<string,PricingCacheSlot>; owner: OperationOwner; urls: Map<string, PrivateUrl>; captures: Map<string, PrivateCapture>; actions: Map<string, {fingerprint: string; result?: unknown}>; privateBytes: number; handles: Set<string>; unknown: boolean; capturesSerial: Promise<unknown>}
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
    readonly probes: {readonly pin: typeof documentPinProbe; readonly href: typeof currentHrefProbe; readonly same: typeof sameDocumentProbe};
}

/** Worker-side provider decisions, as registry lookups. Exported for the
 * differential tests only; the executor below is their sole production caller. */
export const workerLookups = {
    /** A public-root document admits only publicRootSources and its listed navigation recipes. */
    publicRootRefused(href: string, method: string, p: Record<string, any>): boolean {
        return publicRoots.some(root => !!parseObservedUrl(root.route, href) && !(publicRootSources as readonly string[]).includes(p.endpoint ?? p.operation ?? p.source) && !(method === 'url.navigate' && root.navigationRecipes.includes(p.recipe)));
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
            if (!entry.redirectInput || !retainedInputMatches(source, entry.value, entry.redirectInput)) throw new PrimitiveError('guard-failed');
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
    private readonly queues = new Map<number, Promise<unknown>>();
    private readonly inflight = new Map<number, Set<Promise<unknown>>>();
    constructor(private readonly api: HotelBrowserApi, private readonly tabs: Pick<HotelTabLifecycle, 'resolve'> & Partial<Pick<HotelTabLifecycle, 'navigateRegistered'>>,
        capabilities: readonly string[] = primitiveCapabilities, private readonly injections: PrimitiveInjections = packagedInjections()) {
        for (const kind of ['document', 'capture', 'network'] as const) for (const provider of providers) if (typeof injections[kind]?.[provider] !== 'function') throw new TypeError(`missing ${kind} injection`);
        for (const probe of ['pin', 'href', 'same'] as const) if (typeof injections.probes?.[probe] !== 'function') throw new TypeError(`missing ${probe} probe`);
        this.capabilities = [...new Set(capabilities.filter(c => [...primitiveCapabilities, ...extendedCapabilities].includes(c) && (c !== methods['url.navigate'].capability || tabs.navigateRegistered)))];
    }
    private operation(context: ExecutionContext): OperationState {
        const key = ownerKey(context.owner);
        let state = this.operations.get(key);
        if (!state) {
            if (this.operations.size >= 128) throw new PrimitiveError('buffer-exhausted');
            state = {pricingCaches:new Map(), owner: {...context.owner}, urls: new Map(), captures: new Map(), actions: new Map(), privateBytes: 0, handles: new Set(), unknown: false, capturesSerial: Promise.resolve()}; this.operations.set(key, state);
        }
        return state;
    }
    private async capturedSerial<T>(op: OperationState, context: ExecutionContext, run: () => Promise<T>): Promise<T> {
        const work = op.capturesSerial.catch(() => {}).then(() => { checkDeadline(context.deadline, context.signal); return run(); });
        op.capturesSerial = work;
        return work;
    }
    private bind(context: ExecutionContext, handle: Handle, tab: Handle, document: string): void {
        const op = this.operation(context);
        if (!op.handles.has(handle.id) && op.handles.size >= bounds.handlesPerOperation) throw new PrimitiveError('buffer-exhausted');
        context.bindHandle({handle, tab: tab.id, document, connected: true, quarantined: false}); op.handles.add(handle.id);
    }
    private async serial<T>(id: number, run: () => Promise<T>): Promise<T> {
        const previous = this.queues.get(id) ?? Promise.resolve();
        const work = previous.catch(() => {}).then(async () => { await Promise.allSettled([...(this.inflight.get(id) ?? [])]); return run(); }); this.queues.set(id, work);
        try { return await work; } finally { if (this.queues.get(id) === work) this.queues.delete(id); }
    }
    async documentForTab(tab: Handle & {kind: 'tab'}, context: ExecutionContext): Promise<Handle & {kind: 'document'}> {
        const tabId = await this.tabs.resolve(context.owner, tab, new LifecycleDeadline(context.deadline, context.signal));
        return this.serial(tabId, async () => {
            checkDeadline(context.deadline, context.signal);
            const tabState = await bounded(this.api.tabs.get(tabId), context.deadline, context.signal);
            const href = tabState.url;
            if (!href || tabState.pendingUrl || !observedRoute(href, context.provider)) throw new PrimitiveError('unauthorized-origin');
            const probe = await bounded(this.api.scripting.executeScript({target: {tabId, frameIds: [0]}, injectImmediately: true, world: 'ISOLATED',
                func: this.injections.probes.pin, args: [href]}), context.deadline, context.signal);
            if (probe.length !== 1 || probe[0]?.result !== true || !probe[0].documentId) throw new PrimitiveError('document-changed');
            const chromeDocument = probe[0].documentId;
            const previous = [...this.documents.values()].find(d => ownerKey(d.owner) === ownerKey(context.owner) && d.tab.id === tab.id && d.chromeDocument === chromeDocument);
            if (previous) { await this.rebase(previous, href, context); return previous.handle; }
            const handle = opaqueHandle('document');
            const binding: DocumentBinding = {handle, owner: {...context.owner}, provider: context.provider, tab, tabId, chromeDocument, href, captures: 0};
            const reply = await this.page(binding, context, {operation: 'pin', params: {}});
            if (!reply.ok) throw new PrimitiveError(reply.code);
            const op = this.operation(context);
            this.releaseReplaced(op, tab, context);
            context.retainPrivateBytes(op.privateBytes + 32768);
            this.bind(context, handle, tab, handle.id); op.privateBytes += 32768; this.documents.set(handle.id, binding);
            return handle;
        });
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
        context.retainPrivateBytes(op.privateBytes - capture.bytes);
        op.captures.delete(id); op.privateBytes -= capture.bytes;
        context.releaseCaptures([id]);
        return {acknowledged: true};
    }
    /** Fixed credential mechanics share N3's tab queue and exact Chrome document.
     * Only connector-owned N5 code receives this port; it is never a wire API. */
    credentialDocument<T>(handle: Handle, context: ExecutionContext, run: (document: {tabId: number; chromeDocument: string; href: string}) => Promise<T>): Promise<T> {
        const binding = this.document(handle, context);
        return this.serial(binding.tabId, async () => { await this.current(binding, context); return run({...binding}); });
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
    private async rebase(binding: DocumentBinding, href: string, context: ExecutionContext, branch: 'rebase-inequivalent' | 'capture-rebase' = 'rebase-inequivalent'): Promise<void> {
        if (binding.href === href) return;
        const route = observedRoute(binding.href, binding.provider);
        if (!route || !equivalentObservedUrls(binding.href, href, route)) throw refuse('document-changed', {branch, refusalClass: route ? urlRefusalClass(binding.href, href, route) ?? undefined : undefined});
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
        await this.rebase(binding, tab.url, context);
        frame.tabUrlRebased = binding.href !== before;
    }
    private async inject<T>(binding: DocumentBinding, context: ExecutionContext, world: 'MAIN' | 'ISOLATED', func: (...args: any[]) => T | Promise<T>, args: unknown[], waitForCapture = false): Promise<T> {
        await this.current(binding, context);
        const pending = this.api.scripting.executeScript({target: {tabId: binding.tabId, documentIds: [binding.chromeDocument]}, injectImmediately: true, world, func, args});
        const running = this.inflight.get(binding.tabId) ?? new Set<Promise<unknown>>();
        running.add(pending); this.inflight.set(binding.tabId, running);
        void pending.finally(() => { running.delete(pending); if (!running.size) this.inflight.delete(binding.tabId); }).catch(() => {});
        const values = await (waitForCapture ? pending : bounded(pending, context.deadline, context.signal));
        if (values.length !== 1 || values[0]?.documentId !== binding.chromeDocument || values[0].result === undefined) throw new PrimitiveError('document-changed');
        checkDeadline(context.deadline, context.signal);
        return values[0].result;
    }
    private page(binding: DocumentBinding, context: ExecutionContext, options: Pick<DocumentRequest, 'operation' | 'params'> & Partial<DocumentRequest>) {
        const request: DocumentRequest = {owner: ownerKey(context.owner), document: binding.handle, href: binding.href, origin: origins[binding.provider], deadline: context.deadline,
            maxNodes: bounds.domDefaultNodes, maxRows: bounds.documentRows, maxBytes: bounds.domExportBytes, ...options};
        return this.inject(binding, context, 'ISOLATED', this.injections.document[binding.provider], [request]);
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
                // Behind this operation's in-flight capture work; no document lookup or injection.
                result = await this.capturedSerial(op, context, async () => this.release(op, p.result.id, context));
            } else {
                const observer = p.observer ? this.observers.get(p.observer.id) : undefined;
                if (p.observer && (!observer || ownerKey(observer.owner) !== ownerKey(context.owner))) throw new PrimitiveError('ownership-mismatch');
                const binding = observer?.document ?? this.document(p.document, context);
                frame.document = binding.handle.id;
                const execution = this.capturedSerial(op, context, () => this.serial(binding.tabId, async () => {
                    checkDeadline(context.deadline, context.signal);
                    if (op.unknown) throw new PrimitiveError('effect-unknown');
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
                    if (workerLookups.publicRootRefused(binding.href, command.method, p)) throw refuse('unauthorized-origin', {branch: 'public-root'});
                    const rule = p.authority ? authorities[p.authority as AuthorityId] : undefined;
                    if (rule && !rule.routes.some(route => parseObservedUrl(route as keyof typeof routeClasses, binding.href))) throw refuse('unauthorized-origin', {branch: 'authority'});
                    if (command.method.startsWith('url.')) return this.url(command, context, binding, op);
                    if (command.method === 'fetch.read' || command.method === 'sdk.read') { frame.captureIndex = ++binding.captures; return this.capture(command, context, binding, op, operationDeadline); }
                    if (command.method.startsWith('network.')) return this.network(command, context, binding, observer);
                    const limits = resolveLimits(command);
                    const read = async (method: DocumentRequest['operation'] = command.method as DocumentRequest['operation'], params = p) => {
                        const reply = await this.page(binding, context, {operation: method, params, authority: p.authority, rule,
                            observeRule: p.observe ? authorities[p.observe.authority as AuthorityId] : undefined,
                            maxNodes: limits.maxNodes, maxRows: limits.maxRows, maxBytes: limits.maxDomBytes});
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
                    if (methods[command.method].cancellation !== 'effect-unknown-after-dispatch') return read();
                    const fingerprint = JSON.stringify([command.method, command.params]);
                    const prior = op.actions.get(p.actionId);
                    if (prior) { if (prior.fingerprint !== fingerprint || prior.result === undefined) throw new PrimitiveError('effect-unknown'); return structuredClone(prior.result); }
                    if (op.actions.size >= bounds.handlesPerOperation) throw new PrimitiveError('buffer-exhausted');
                    const actionBytes = 2 * jsonBytes(command.params) + 512;
                    context.retainPrivateBytes(op.privateBytes + actionBytes + (p.observe ? 2 * (p.observe.maxBytes ?? bounds.domExportBytes) : 0));
                    op.privateBytes += actionBytes;
                    const action = {fingerprint, result: undefined as unknown}; op.actions.set(p.actionId, action);
                    try {
                        const performed = await read();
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
                        action.result = {actionId: performed.actionId, effect: performed.effect, document: performed.document}; return performed;
                    } catch (error) {
                        // A definite preflight rejection remains an error, but its
                        // action ID is still consumed. An interrupted dispatch poisons
                        // this operation until N2 cleanup proves quiescence.
                        if (!(error instanceof PrimitiveError) || ['timeout', 'cancelled', 'document-changed', 'internal-error', 'effect-unknown'].includes(error.code)) { op.unknown = true; throw new PrimitiveError('effect-unknown'); }
                        throw error;
                    } finally { context.retainPrivateBytes(op.privateBytes); }
                }));
                result = await (command.method === 'sdk.read' || command.method === 'fetch.read' || command.method === 'network.observe' ? bounded(execution, context.deadline, context.signal) : execution);
            }
            const reply = {protocol: 1, requestId: command.requestId, owner: command.owner, method: command.method, ok: true, result};
            if (jsonBytes(reply) > methods[command.method].maxOutputBytes) throw new PrimitiveError('oversized');
            const captured = command.method === 'private.prove' ? op.captures.get(p.result.id)?.policy : undefined;
            if (!replyMatchesCommand(reply, command, captured)) throw new PrimitiveError('invalid-result');
            return result;
        } catch (error) {
            const fixed = error instanceof PrimitiveError || error instanceof TabLifecycleError || error instanceof ConnectorError ? new ConnectorError(error.code) : new ConnectorError('internal-error');
            this.refusals.record(ownerKey(context.owner), frame, error, fixed.code);
            throw fixed;
        }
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
            if (!(recipe.routes as readonly string[]).includes(entry!.value.route)) throw new PrimitiveError('unauthorized-action');
            return {document: binding.handle, relation: entry!.value.href === currentHref ? 'equal' : equivalentObservedUrls(entry!.value.href, currentHref, entry!.value.route) ? 'equivalent' : 'different'};
        }
        if (currentHref !== binding.href) throw new PrimitiveError('document-changed');
        if (command.method === 'url.navigate') return this.navigate(command,context,binding,op,entry!);
        let value: ObservedUrl | null = null, source: string = p.source ?? p.recipe;
        let redirectInput: Record<string, unknown> | undefined;
        if (command.method === 'url.transform') {
            if (entry!.source !== 'current-document' || !equivalentObservedUrls(entry!.value.href, binding.href, entry!.value.route)) throw new PrimitiveError('guard-failed');
            value = transformObservedUrl(p.recipe, entry!.value, p.input);
        } else if (p.source === 'current-document') {
            const same = await this.inject(binding, context, 'ISOLATED', this.injections.probes.same, [binding.href]);
            if (!same) throw new PrimitiveError('document-changed');
            const route = observedRoute(binding.href, binding.provider);
            value = route ? parseObservedUrl(route, binding.href) : null;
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
        context.retainPrivateBytes(op.privateBytes + bytes);
        const handle = opaqueHandle('private-url');
        try { this.bind(context, handle, binding.tab, binding.handle.id); }
        catch (error) { context.retainPrivateBytes(op.privateBytes); throw error; }
        op.urls.set(handle.id, retained); op.privateBytes += bytes;
        const projection = value.public.filter(v => publicValue(v.value));
        return {document: binding.handle, url: handle, route: value.route, public: projection, complete: projection.length === value.public.length, limit: projection.length === value.public.length ? null : 'bytes'};
    }
    private async navigate(command: Command, context: ExecutionContext, binding: DocumentBinding, op: OperationState, entry: PrivateUrl): Promise<unknown> {
        const p = command.params as Params<'url.navigate'>, recipe = urlNavigationRecipes[p.recipe];
        if (!this.tabs.navigateRegistered || p.tab.id !== binding.tab.id || entry.source !== recipe.source || entry.value.route !== recipe.route) throw new PrimitiveError('unauthorized-action');
        if (entry.consumed) throw new PrimitiveError('effect-unknown');
        if (entry.value.fragment || !parseObservedUrl(recipe.route,entry.value.href)) throw new PrimitiveError('guard-failed');
        const sourceRoute = observedRoute(entry.sourceHref,binding.provider);
        if (!sourceRoute || !equivalentObservedUrls(entry.sourceHref,binding.href,sourceRoute)) throw new PrimitiveError('document-changed');
        const {authority: linkAuthority} = workerLookups.navigationGuard(p.recipe, entry);
        if (op.actions.size >= bounds.handlesPerOperation) throw new PrimitiveError('buffer-exhausted');
        const bytes = 2 * jsonBytes(command.params) + 512;
        context.retainPrivateBytes(op.privateBytes + bytes); op.privateBytes += bytes;
        const action = {fingerprint:JSON.stringify([command.method,command.params]),result:undefined as unknown};
        op.actions.set(p.actionId,action); entry.consumed = true;
        try {
            await this.tabs.navigateRegistered(context.owner,binding.tab,{recipe:p.recipe,href:entry.value.href,sourceHref:binding.href},async tabId => {
                // No this.inject/current here: N2 holds its ledger transaction.
                // The fixed operation validates the original node and dispatches
                // synchronously in the original Chrome Document.
                const request: DocumentRequest = {operation:'url.navigate',owner:ownerKey(context.owner),document:binding.handle,href:binding.href,origin:origins[binding.provider],deadline:context.deadline,
                    params:{href:entry.value.href,actionId:p.actionId,...(entry.node ? {node:entry.node} : {})},
                    ...(entry.node ? {authority:linkAuthority!,rule:authorities[linkAuthority!]} : {}),
                    maxNodes:bounds.domDefaultNodes,maxRows:bounds.documentRows,maxBytes:bounds.domExportBytes};
                const response = await this.api.scripting.executeScript({target:{tabId,documentIds:[binding.chromeDocument]},injectImmediately:true,world:'ISOLATED',func:this.injections.document[binding.provider],args:[request]});
                if (response.length !== 1 || response[0]?.documentId !== binding.chromeDocument || !response[0].result?.ok) throw new PrimitiveError('effect-unknown');
            },new LifecycleDeadline(context.deadline,context.signal));
            action.result = {actionId:p.actionId,effect:'performed',document:binding.handle};
            return structuredClone(action.result);
        } catch (error) {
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
                    if(pricingSlot.pending)throw refuse('unauthorized-endpoint',{branch:'slot-pending',...slot});
                    if(pricingSlot.scope!==scope)throw refuse('unauthorized-endpoint',{branch:'slot-scope',...slot});
                    if(pricingSlot.expiresAt<=Date.now())throw refuse('unauthorized-endpoint',{branch:'slot-expired',...slot});
                    if(pricingSlot.uses>=pricingCache.maxDispatches)throw refuse('unauthorized-endpoint',{branch:'slot-uses',...slot});
                    if(pricingSlot.href!==binding.href){
                        if(await this.inject(binding,context,'ISOLATED',this.injections.probes.same,[binding.href])!==true)throw refuse('unauthorized-endpoint',{branch:'slot-document-probe',...slot,sameDocumentProbe:false});
                        // Both URLs this guard compares already exist; only the closed class is recorded.
                        const route=observedRoute(pricingSlot.href,binding.provider);
                        if(!this.sameRoute(pricingSlot.href,binding))throw refuse('unauthorized-endpoint',{branch:'slot-route',...slot,sameDocumentProbe:true,routeEquivalent:false,refusalClass:route?urlRefusalClass(pricingSlot.href,binding.href,route)??undefined:undefined});
                    }
                }
                if(!pricingSlot){
                    const bytes=jsonBytes([binding.href,scope])+512;context.retainPrivateBytes(op.privateBytes+bytes);op.privateBytes+=bytes;
                    pricingSlot={href:binding.href,scope,createdAt:Date.now(),expiresAt:Math.min(operationDeadline,command.deadline,Date.now()+pricingCache.maxLifetimeMs),uses:0,pending:false};op.pricingCaches.set(binding.handle.id,pricingSlot);
                }
                request.fetch.pricingCache=pricingSlot.selection;request.deadline=Math.min(request.deadline,pricingSlot.expiresAt);
                // Reserve before dispatch. A lost initialization reply cannot
                // trigger another storage lookup or regenerate the flow UUID.
                pricingSlot.pending=true;pricingSlot.uses++;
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
        context.retainPrivateBytes(op.privateBytes + (request.fetch?.maxBytes ?? 65536) + 32768);
        try {
            let response: Awaited<ReturnType<typeof captureHotelRead>>;
            try { response = await this.inject(binding, context, 'MAIN', this.injections.capture[binding.provider], [request], true); }
            catch (error) { throw tagged(error, {branch: 'capture-reply', reply: 'absent'}); }
            const reply = response.ok ? 'ok' : response.code;
            if(pricingSlot){
                const selection=response.pricingCache;
                const slot={reply,slotUses:pricingSlot.uses,slotAgeMs:Date.now()-pricingSlot.createdAt,selectionPresent:!!selection};
                // A page refusal before any cache selection keeps its own fixed code; the slot
                // stays pending (latched), so the document still refuses later pricing fetches.
                if(!response.ok&&!selection)throw refuse(response.code,{branch:'selection-missing',...slot});
                if(!selection)throw refuse('unauthorized-endpoint',{branch:'selection-missing',...slot});
                if(typeof selection.value!=='string'||!/^[A-Za-z0-9-]{1,128}$/.test(selection.value)||!['existing','ephemeral'].includes(selection.origin)||Object.keys(selection).sort().join(',')!=='origin,value')throw refuse('unauthorized-endpoint',{branch:'selection-malformed',...slot});
                if(pricingSlot.expiresAt<=Date.now())throw refuse('unauthorized-endpoint',{branch:'selection-expired',...slot});
                if(pricingSlot.selection&&(pricingSlot.selection.value!==selection.value||pricingSlot.selection.origin!==selection.origin))throw refuse('unauthorized-endpoint',{branch:'selection-changed',...slot});
                // Exact internal envelope; fixed reservation includes its copy.
                pricingSlot.selection={value:selection.value,origin:selection.origin};pricingSlot.pending=false;
            }
            if (!response.ok) throw refuse(response.code, {branch: 'capture-reply', reply});
            const capture = response.capture;
            if (!capture.href) throw refuse('document-changed', {branch: 'capture-rebase', reply});
            if (capture.href !== binding.href) {
                const eligible = Object.hasOwn(readContinuitySources, request.source) ? readContinuitySources[request.source] : undefined;
                if (!eligible || eligible.method !== command.method || observedRoute(binding.href, binding.provider) !== eligible.route) {
                    // Any other source keeps a moved href only when Chrome itself already reports it:
                    // one tab read inside the deadline, never retried. The rebase below still requires
                    // the reviewed equivalence and the exact page rebase on the pinned document.
                    await this.current(binding, context);
                    const tab = await bounded(this.api.tabs.get(binding.tabId), context.deadline, context.signal);
                    if (tab.pendingUrl || tab.url !== capture.href) throw refuse('document-changed', {branch: 'capture-rebase', reply});
                }
            }
            await this.rebase(binding, capture.href, context, 'capture-rebase');
            if (capture.facts.some(f => f.id === 'http.status' && f.value === 429)) await context.report429();
            const rawBytes = jsonBytes(capture);
            context.retainPrivateBytes(op.privateBytes + rawBytes);
            try {
                const handle = opaqueHandle('private-result');
                const projected = await projectCapture(capture, policy, p.salt, handle);
                checkDeadline(context.deadline, context.signal);
                const redirectInput = workerLookups.retainsInput(policy.source) ? structuredClone(p.input) as Record<string, unknown> : undefined;
                const bytes = rawBytes + jsonBytes(projected.observation) + (redirectInput ? jsonBytes(redirectInput) : 0);
                // Our retained copy, N1's capture policy/replay copy and pending frame
                // share the same operation limit; N1 accounts for its own copies.
                context.retainPrivateBytes(op.privateBytes + bytes);
                this.bind(context, handle, binding.tab, binding.handle.id);
                context.capture(projected.policy);
                op.captures.set(handle.id, {document: binding.handle.id, source: policy.source, raw: capture, graph: policy.graph, ...(redirectInput ? {redirectInput} : {}), ...projected, bytes});
                op.privateBytes += bytes;
                return structuredClone(projected.observation);
            } catch (error) { context.retainPrivateBytes(op.privateBytes); throw error; }
        } finally { context.retainPrivateBytes(op.privateBytes); }
    }
    private async network(command: Command, context: ExecutionContext, binding: DocumentBinding, observer?: Observer): Promise<unknown> {
        const p = command.params as Record<string, any>;
        const handle = command.method === 'network.observe' ? opaqueHandle('observer') : p.observer as Handle & {kind: 'observer'};
        if (command.method === 'network.observe' && [...this.observers.values()].filter(o => ownerKey(o.owner) === ownerKey(context.owner)).length >= bounds.observations) throw new PrimitiveError('buffer-exhausted');
        const expiresAt = observer?.expiresAt ?? Math.min(command.deadline, Date.now() + (p.durationMs ?? 15000));
        const key = observer?.key ?? opaqueHandle('observer').id;
        const operation = this.operation(context), observerBytes = bounds.observations * 65536 + 65536;
        if (command.method === 'network.observe') {
            context.retainPrivateBytes(operation.privateBytes + observerBytes);
            try { this.bind(context, handle, binding.tab, binding.handle.id); } catch (error) { context.retainPrivateBytes(operation.privateBytes); throw error; }
            // Keep intent, key and reservation even when Chrome loses its reply
            // after installing the wrapper. Cleanup still owns that observer.
            this.observers.set(handle.id, {owner: {...context.owner}, document: binding, expiresAt, key, bytes: observerBytes});
            operation.privateBytes += observerBytes;
        }
        let reply;
        try { reply = await this.inject(binding, context, 'MAIN', this.injections.network[binding.provider], [{action: command.method === 'network.observe' ? 'start' : command.method === 'network.stop' ? 'stop' : 'read', key, href: binding.href, expiresAt}], command.method === 'network.observe'); } catch (error) { context.retainPrivateBytes(operation.privateBytes); throw error; }
        if (!reply.ok) { context.retainPrivateBytes(operation.privateBytes); throw new PrimitiveError(reply.code); }
        if (command.method === 'network.observe') return {observer: handle, expiresAt};
        if (command.method === 'network.stop') { this.observers.delete(handle.id); operation.privateBytes -= observer!.bytes; context.retainPrivateBytes(operation.privateBytes); return {acknowledged: true}; }
        return reply.result;
    }
    /** Trusted composition hook, only after N2.end has confirmed closure of all
     * uncertain owned tabs. Never exposed as an ordinary command. */
    confirmClosedTabs(owner: OperationOwner): void {
        const key = ownerKey(owner);
        for (const [id, binding] of this.documents) if (ownerKey(binding.owner) === key) this.documents.delete(id);
        for (const [id, observer] of this.observers) if (ownerKey(observer.owner) === key) this.observers.delete(id);
        this.operations.delete(key); this.refusals.release(key);
    }
    /** Primitive cleanup only. The composed executor must ALSO await N2.end with
     * this same absolute deadline before releasing N1's site lease. */
    /** True only on positive evidence: the tab shows a different document, or is confirmed missing. */
    private async replaced(tabId: number, documentId: string, deadline: number): Promise<boolean> {
        try {
            const current = await bounded(this.api.scripting.executeScript({target: {tabId, frameIds: [0]}, injectImmediately: true, world: 'ISOLATED', func: this.injections.probes.pin, args: ['']}), deadline);
            return typeof current[0]?.documentId === 'string' && current[0].documentId !== documentId;
        } catch {
            // Positive evidence only: a confirmed missing tab. Timeout or any other failure is unconfirmed.
            try { await bounded(this.api.tabs.get(tabId), deadline); return false; } catch (error) { return absentTab(error, tabId); }
        }
    }
    async settle(owner: OperationOwner, deadline: number): Promise<boolean> {
        const key = ownerKey(owner), state = this.operations.get(key);
        this.refusals.release(key);
        if (!state) return true;
        try {
            await bounded(state.capturesSerial.catch(() => {}), deadline);
            for (const binding of this.documents.values()) if (ownerKey(binding.owner) === key) {
                const queue = this.queues.get(binding.tabId); if (queue) await bounded(queue.catch(() => {}), deadline);
                await bounded(Promise.allSettled([...(this.inflight.get(binding.tabId) ?? [])]), deadline);
                for (const [id, observer] of this.observers) if (observer.document === binding) {
                    // Observers self-expire. Failed stop must wait for expiry before
                    // cleanup can claim quiescence; a new worker cannot reclaim it.
                    if (Date.now() < observer.expiresAt) {
                        const response = await bounded(this.api.scripting.executeScript({target: {tabId: binding.tabId, documentIds: [binding.chromeDocument]}, injectImmediately: true, world: 'MAIN', func: this.injections.network[binding.provider], args: [{action: 'stop', key: observer.key, href: binding.href, expiresAt: observer.expiresAt}]}), deadline);
                        if (!response[0]?.result?.ok) return false;
                    }
                    this.observers.delete(id);
                }
                // Observed live: a document the tab has since navigated away from no longer exists;
                // Chrome rejects the release. Only a document the tab verifiably no longer shows (or a
                // closed tab) holds no pin; any other rejection stays unconfirmed.
                const released = await bounded(this.api.scripting.executeScript({target: {tabId: binding.tabId, documentIds: [binding.chromeDocument]}, injectImmediately: true, world: 'ISOLATED', func: this.injections.document[binding.provider], args: [{operation: 'release', owner: key, document: binding.handle, href: binding.href, origin: origins[binding.provider], deadline, params: {}, maxNodes: bounds.domDefaultNodes, maxRows: bounds.documentRows, maxBytes: bounds.domExportBytes}]}), deadline).catch(async (error: unknown) => { if (await this.replaced(binding.tabId, binding.chromeDocument, deadline)) return []; throw error; });
                if (released.length && !released[0]?.result?.ok) return false;
                if (!state.unknown) this.documents.delete(binding.handle.id);
            }
            // Actions have no asynchronous page continuation. A timed-out Chrome
            // injection still needs N2 tab closure; report uncertainty to composer.
            if (state.unknown) return false;
            this.operations.delete(key);
            return true;
        } catch { return false; }
    }
}
