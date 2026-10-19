import type {AuthorityClass} from '../policy-schema.js';
import type {AuthorityId} from '../security-registry.js';
import type {ErrorCode, Handle, PageCheck, Results} from '../contract.js';

export interface DocumentRequest {
    operation: 'pin' | 'rebase' | 'release' | 'url.link' | 'url.navigate' | 'destination.observe' | 'dom.read' | 'dom.scroll' | 'dom.click' | 'document.probe' | 'document.extract' | 'document.snapshot' | 'document.wait' | 'public.click' | 'public.fill' | 'document.scroll';
    owner: string; document: Handle & {kind: 'document'}; href: string; origin: string; deadline: number;
    authority?: AuthorityId; rule?: AuthorityClass; observeRule?: AuthorityClass; allowRoomReacquisition?: boolean;
    params: Record<string, any>;
    maxNodes: number; maxRows: number; maxBytes: number;
}
/** A `document-changed` refusal names the page-side check that fired (`check`) and carries the
 * page's own href (`href`, worker-only: the executor reduces it to value-free channel facts). */
export type DocumentReply = {ok: true; result: any; handles: (Handle & {kind: 'node'})[]} | {ok: false; code: ErrorCode; check?: PageCheck; href?: string};

export type NodeRef = {node: Element; authority: string; context?: unknown; room?: {name: string; outside: number; capturedAt: number; armed: boolean; taxes: boolean | null; points: boolean | null}};
/** Page state shared by every provider entry (same keys and shape as before the split). */
export type DocumentState = {document: Document; href: string; nodes: Map<string, NodeRef>; written: WeakSet<Element>; echoWrites: Set<string>; actions: Map<string, {fingerprint: string; result?: any}>;
    destination?: Element; destinationReacquisitions: number; ownDestination?: {node:Element; value:string; selected?:string; before?:string; clicked?:boolean}};
export type DocumentLimit = 'nodes' | 'rows' | 'bytes' | 'time' | null;

/** Core helpers handed to a provider module. `request` and `fail` exist when
 * the provider function runs; the core assigns the rest, once, after its
 * element walk, before any provider hook other than the read-continuity and
 * link-authority hooks can run. */
export interface DocumentContext {
    request: DocumentRequest; fail: (code: ErrorCode) => DocumentReply;
    state: DocumentState; p: Record<string, any>; authority: string | undefined; effect: boolean; elements: Element[]; root: Element | null;
    touch: (node: Node) => void; setLimit: (value: DocumentLimit) => void; check: () => void;
    clean: (v: string, max?: number) => boolean; norm: (text: string) => string; ancestors: (el: Element) => Element[]; visible: (el: Element) => boolean;
    metadata: (el: Element) => string; sensitive: (el: Element) => boolean; privateRegion: (el: Element) => boolean; associatedForm: (el: Element) => HTMLFormElement | null;
    formSafe: (el: Element) => boolean; safe: (el: Element) => boolean; contains: (root: Element, el: Element) => boolean; text: (el: Element) => string | null; label: (el: Element) => string | null;
    nativeValue: (el: Element) => string; nativeChecked: (el: Element) => boolean; enabled: (el: Element) => boolean; all: (selector: string) => Element[];
    /** Assigned after the authority check; only action/extract hooks use it. */
    allowed: (el: Element, intent: string) => boolean;
}
/** Hooks a provider module returns. Every hook is optional; the core default is
 * the result the operation yields when no provider code runs. */
/** B3-U: a provider-constant description of one registered route's reviewed URL
 * equivalence (url-policy.ts `equivalentObservedUrls`), for an eligible read only.
 * The page-side comparison may be stricter than the worker's, never looser; the
 * worker's own comparison and exact rebase stay the authority for the binding. */
export interface ReadContinuity {
    origin: string; path: string;
    /** The route's registered query keys: each at most once, public text. */
    query: readonly string[];
    /** routeAllowed: every key registered (Hilton rooms is not an observed route). */
    registeredOnly: boolean;
    /** Registered presentation keys and their only value. */
    presentation: readonly (readonly [string, string])[];
    /** The comparison rule ignores the presentation keys. */
    ignorePresentation: boolean;
    /** A key the comparison accepts when added once, with this value, after. */
    addedAfter: readonly (readonly [string, string])[];
    /** The route's registered `#/<n>/` fragment. */
    numberedFragment: boolean;
}
export interface DocumentHooks {
    /** B3-U: the route rule of this request when the provider's fixed operation,
     * fact and authority gates make it an eligible read; undefined otherwise. */
    readContinuity?(): ReadContinuity | undefined;
    /** url.link / url.navigate node authority. Default: none (stale-handle). */
    linkAuthority?(authority: string): boolean;
    /** Private-region exception for this provider's registered public entry. */
    privateRegionAllowed?(el: Element): boolean;
    /** The provider's registered probe facts, in the pre-split order: `refuse` (before the
     * control scan), `values` (given the scan), `ready` (before any fact) and `after`. */
    probes?(): {refuse?(): ErrorCode | null; values?(controls: Element[]): Record<string, () => unknown>; ready?(): ErrorCode | null; after?(): ErrorCode | null};
    /** Shared login.* facts. Default: the exact off-provider result. */
    loginFacts?(): {shape: string; submit: string; settled: boolean};
    /** Shared reference-page.present matcher. Default: 'false' without reading the title (Ruling 3 D1-c). */
    referencePage?(): string;
    /** Non-probe preparation, run once at the position of the former eager block; returns the remaining hooks. */
    prepare?(): DocumentLateHooks;
}
export interface DocumentLateHooks {
    /** Provider predicate IDs only; shared predicates win on a collision. */
    predicates?(el: Element): Record<string, () => boolean>;
    destinationObserve?(): DocumentReply;
    /** Permitted read-only reacquisition of a disconnected node; throws when refused. */
    reacquire?(ref: NodeRef): Element;
    /** Whether disconnected same-authority handles may coexist with a new handle. */
    detachedAllowed?(detached: NodeRef[], el: Element): boolean;
    beforeHandle?(el: Element): void;
    /** Extra NodeRef fields for a new handle. */
    room?(el: Element): Partial<NodeRef>;
    orderSelected?(selected: Element[]): void;
    beforeEffect?(node: Element): ErrorCode | null;
    onObserveArm?(observedRoot: NodeRef | undefined): void;
    onFill?(node: Element): void;
    onClick?(node: Element): void;
    rowText?(el: Element): string | null;
    rowAttribute?(name: string, value: string): boolean;
    rowEcho?(el: Element): {id: string; value: string} | null;
    rowStructured?(el: Element, row: Record<string, any>): 'ok' | 'skip' | 'unauthorized';
}
export type DocumentProvider = (ctx: DocumentContext) => DocumentHooks;
/** Signature of the generated document dispatcher (the generated module's types
 * reference it; document-page.ts re-exports the generated function itself). */
export declare const hotelDocumentEntry: (request: DocumentRequest, afterFocus?: boolean) => DocumentReply;

/** Fixed ISOLATED-world document core. Serialized alone and composed with
 * exactly one provider module per invocation (generated dispatcher); keep all
 * helpers inside it. The page cannot see the node/action/write ledger. Every
 * guard and its effect run synchronously in this invocation, without an await.
 * `self` is the dispatched entry: re-entry (observe read, after-focus fill)
 * goes through it with the same request origin, so the same provider. */
export function hotelDocumentCore(request: DocumentRequest, afterFocus: boolean, provider: DocumentProvider | null, self: (request: DocumentRequest, afterFocus?: boolean) => DocumentReply): DocumentReply {
    type State = DocumentState;
    const scope = globalThis as typeof globalThis & {__hotelConnectorDocumentsV1?: Map<string, State>; __hotelConnectorWritesV1?: WeakSet<Element>; __hotelConnectorEchoWritesV1?: Set<string>};
    const store = scope.__hotelConnectorDocumentsV1 ??= new Map<string, State>();
    const key = request.owner + ':' + request.document.id;
    // The page-side check behind a `document-changed` refusal (diagnostics only).
    let pageCheck: PageCheck = 'href-guard';
    const fail = (code: ErrorCode): DocumentReply => code === 'document-changed' ? {ok: false, code, check: pageCheck, href: typeof location.href === 'string' && location.href.length <= 8192 ? location.href : ''} : {ok: false, code};
    const ctx = {request, fail} as DocumentContext;
    const hooks: DocumentHooks = provider ? provider(ctx) : {};
    // B3-U: only an eligible read (provider gates; never pin/rebase/release, an
    // effect or a navigation) compares hrefs by its route rule; everything else is exact.
    const providerContinuity = ['document.probe', 'document.extract'].includes(request.operation) ? hooks.readContinuity?.() : undefined;
    // Channel continuity: the worker injects only into the binding's exact Chrome document
    // (executeScript documentIds, result documentId checked), so a read, a rebase or a release never
    // refuses a same-origin URL on the binding's own path: the page may rewrite its query or
    // fragment in place (history.replaceState) and Chrome's tab URL may lag or lead it.
    const channelOperation = ['pin', 'rebase', 'release', 'dom.read', 'dom.scroll', 'dom.click', 'document.probe', 'document.extract', 'document.snapshot', 'document.wait'].includes(request.operation);
    const channelContinuity = (() => { try { return channelOperation ? {origin: request.origin, path: new URL(request.href).pathname} : undefined; } catch { return undefined; } })();
    const continuity = providerContinuity ?? channelContinuity;
    const equivalentRead = (before: string, after: string): boolean => {
        if (!continuity) return false;
        const d = continuity;
        try {
            // Generic bounds, same origin and the route's path only: the page may rewrite its own
            // query and fragment in place; the harness verifies the stay.
            const parse = (raw: string) => {
                if (typeof raw !== 'string' || !raw || raw.length > 8192 || /[\x00-\x20\x7f]/.test(raw)) throw 0;
                decodeURIComponent(raw); const u = new URL(raw);
                if (u.origin !== d.origin || u.pathname !== d.path || u.username || u.password) throw 0;
                const query = raw.split('#', 1)[0]!.split('?').slice(1).join('?');
                if (query && query.split('&').length > 128) throw 0;
            };
            parse(before); parse(after);
            return true;
        } catch { return false; }
    };
    // One invocation-local predicate for every href check of this request.
    let checkedHref = request.href;
    const sameRead = (href: string) => {
        if (href === request.href || href === checkedHref) return true;
        if (!equivalentRead(request.href, href)) return false;
        checkedHref = href; return true;
    };
    const check = () => {
        if (Date.now() >= request.deadline) throw 'timeout';
        if (window !== window.top || location.origin !== request.origin) throw 'unauthorized-origin';
        if (!sameRead(location.href)) { pageCheck = 'href-guard'; throw 'document-changed'; }
    };
    // The stored href is the binding's; an eligible read also accepts the current page
    // href under its route rule. The stored state itself is never updated by a read.
    const currentHref = (state: State) => state.href === location.href || (channelContinuity ? true : state.href === request.href) && sameRead(location.href);
    const fresh = (): State => ({document, href: request.href, nodes: new Map(), written: scope.__hotelConnectorWritesV1 ??= new WeakSet(), echoWrites: scope.__hotelConnectorEchoWritesV1 ??= new Set(), actions: new Map(), destinationReacquisitions: 0});
    let visited = 0, limit: DocumentLimit = null;
    try {
        check();
        // The dispatcher selects a provider by exact registered origin only.
        if (!provider) return fail('unauthorized-origin');
        if (request.operation === 'release') { store.delete(key); return {ok: true, result: {}, handles: []}; }
        if (request.operation === 'pin') {
            if (store.size >= 2048 && !store.has(key)) return fail('buffer-exhausted');
            store.set(key, fresh());
            return {ok: true, result: {ready: document.readyState}, handles: []};
        }
        let state = store.get(key);
        if (!state || state.document !== document) {
            // The same Chrome document (the worker's documentIds target) whose page-side state is
            // gone (a re-created isolated context or a wiped store): a read or rebase re-establishes
            // it and continues; any other operation still refuses (its node handles are gone).
            if (!channelContinuity) { pageCheck = state ? 'state-document' : 'state-missing'; return fail('document-changed'); }
            if (store.size >= 2048 && !store.has(key)) return fail('buffer-exhausted');
            store.set(key, state = fresh());
        }
        if (request.operation === 'rebase') {
            // Chrome's document identity is the continuity proof; the stored href follows the binding's.
            state.href = request.href; // Preserve nodes, writes, echo taint and action IDs.
            return {ok: true, result: {}, handles: []};
        }
        if (!currentHref(state)) { pageCheck = 'stored-href'; return fail('document-changed'); }
        const p = {...request.params}, rule = request.rule, authority = request.authority;
        const navigate = () => {
            // Private N3/N2 handoff only: no caller URL or code enters this
            // operation. The worker validated the recipe and consumed its handle.
            const target = new URL(p.href);
            if (p.href.length > 8192 || target.origin !== request.origin || target.username || target.password || p.href.includes('#')) throw 'guard-failed';
            check();
            if (state.actions.has(p.actionId)) throw 'effect-unknown';
            state.actions.set(p.actionId, {fingerprint: JSON.stringify(['url.navigate', p])});
            location.assign(p.href);
            return {ok:true as const,handles:[],result:{actionId:p.actionId,effect:'performed',document:request.document}};
        };
        if (request.operation === 'url.navigate' && !p.node) return navigate();
        if (request.operation === 'url.link' || request.operation === 'url.navigate') {
            const ref = state.nodes.get(p.node?.id);
            if (!ref || !hooks.linkAuthority?.(ref.authority)) return fail('stale-handle');
            p.context = ref.context;
        }
        const effect = ['public.click', 'public.fill', 'document.scroll'].includes(request.operation);
        const fingerprint = JSON.stringify([request.operation, p, authority]);
        const prior = effect ? state.actions.get(p.actionId) : undefined;
        if (prior && !afterFocus) return prior.fingerprint === fingerprint && prior.result ? {ok: true, result: prior.result, handles: []} : fail('effect-unknown');
        const elements: Element[] = [], seen = new Set<Node>();
        const touch = (node: Node) => {
            if (!seen.has(node)) { if (visited >= request.maxNodes) { limit = 'nodes'; throw 'incomplete'; } seen.add(node); visited++; }
            check();
        };
        // TreeWalker advances one node at a time. No querySelectorAll/textContent
        // over the unbounded document, even to decide whether a selector is safe.
        const invocationRoot=document.documentElement;
        const walker = document.createTreeWalker(document, 0xffffffff);
        let next: Node | null;
        while ((next = walker.nextNode())) { touch(next); if (next.nodeType === 1) elements.push(next as Element); }
        const clean = (v: string, max = 8192) => v.length <= max && !/https?:\/\/|\/(?:search|reservation|hotels)\/[^\s]*\?/i.test(v) && !/[\x00-\x1f\x7f<>]|\bbearer\s|\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+|\b(?:token|secret|password|passcode|credential)\b|\b(?:member|account|consumer|guest|loyalty)[\s_-]*(?:id|number|no\.?)[\s:=#]+\S+|\b[A-Za-z0-9_-]{40,}\b/i.test(v) && !/[A-Za-z0-9.+_-]@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/.test(v);
        const norm = (text: string) => text.replace(/\s+/g, ' ').trim();
        const ancestors = (el: Element): Element[] => {
            const result: Element[] = [];
            for (let node: Element | null = el; node; node = node.parentElement) {
                touch(node); if (result.length >= 64) { limit = 'nodes'; throw 'incomplete'; } result.push(node);
            }
            return result;
        };
        const visibility = new Map<Element, boolean>();
        const computeVisible = (el: Element) => el.isConnected && el.ownerDocument === document && el.getClientRects().length > 0 && ancestors(el).every(node => {
            const style = getComputedStyle(node);
            return !node.hasAttribute('hidden') && !node.hasAttribute('inert') && node.getAttribute('aria-hidden') !== 'true' && style.display !== 'none' && !['hidden', 'collapse'].includes(style.visibility);
        });
        const visible = (el: Element): boolean => {
            if (!visibility.has(el)) { try { visibility.set(el, computeVisible(el)); } catch(error) { if(error!=='incomplete'||!['document.extract','document.snapshot'].includes(request.operation))throw error;visibility.set(el,false); } }
            return visibility.get(el)!;
        };
        const metadataRaw = (el: Element) => ['id', 'class', 'name', 'autocomplete', 'aria-label', 'role', 'data-testid'].map(k => el.getAttribute(k) ?? '').join(' ');
        const metadata = (el: Element) => metadataRaw(el).replace(/([a-z])([A-Z])/g, '$1-$2');
        const privateIdentityMetadata = (el: Element) => {
            if (el.attributes.length > 64) { limit = 'nodes'; throw 'incomplete'; }
            return /(?:account|member|guest|consumer|loyalty)[\s_-]*(?:id|number|no)(?:$|[\s_-])|(?:profile|account)[\s_-]*name/i.test(metadata(el)) || el.getAttributeNames().some(name => /(?:account|member|guest|consumer|loyalty)[_-]*(?:id|number|no)|profile[_-]*name/i.test(name));
        };
        const sensitive = (el: Element) => privateIdentityMetadata(el) || el.matches('textarea,input[type="password"],input[type="email"],input[type="tel"],input[type="file"],input[type="hidden"]') ||
            /(?:password|passwd|username|email|one-time-code|cc-|credit-card|card-number|cardholder|consumer.?id|member.?number|loyalty.?number|address-line|postal-code|given-name|family-name|current-password|new-password|billing|security-code)/i.test(metadata(el));
        const privateWords = /(?:^|[\s_-])(?:account|profile|member|consumer|loyalty|personal|saved|recent|history|payment|checkout|confirmation|receipt|booking|guest-information)(?:$|[\s_-])/i;
        // Only the observed public property-name button is not a member region: a typeless button without element
        // children whose aria-label is its own text, or that text plus ", a Member of Design Hotels" (optional ™),
        // and whose label before that suffix and other metadata carry no private word. Everything else, button and
        // descendants, stays private.
        const designHotelsSuffix = /, a Member of Design Hotels™?$/;
        const propertyNameButton = (el: Element, value: string) => {
            if (!/, a Member of Design Hotels/.test(value) || el.tagName !== 'BUTTON' || el.getAttribute('type') !== null || el.firstElementChild !== null) return false;
            const aria = el.getAttribute('aria-label') ?? '', own = (el.textContent ?? '').replace(/\s+/g, ' ').trim();
            if (!designHotelsSuffix.test(aria) || aria !== own && aria.replace(designHotelsSuffix, '') !== own) return false;
            if (privateWords.test(aria.replace(designHotelsSuffix, '').replace(/([a-z])([A-Z])/g, '$1-$2'))) return false;
            return !['id', 'class', 'name', 'autocomplete', 'role', 'data-testid'].some(k => privateWords.test((el.getAttribute(k) ?? '').replace(/([a-z])([A-Z])/g, '$1-$2')));
        };
        const privateRegion = (el: Element) => { const value = metadata(el); return privateWords.test(value) && !propertyNameButton(el, value); };
        const associatedForm = (el: Element): HTMLFormElement | null => 'form' in el ? (el as HTMLInputElement).form : ancestors(el).find(n => n.tagName === 'FORM') as HTMLFormElement ?? null;
        const formSafe = (el: Element) => {
            const form = associatedForm(el);
            return !form || elements.filter(n => associatedForm(n) === form || form.contains(n)).every(n => !sensitive(n) && !privateRegion(n));
        };
        const ownSafe = (el: Element) => {
            if (!visible(el) || sensitive(el) || el.matches('script,style,template,noscript,iframe,svg,object,embed')) return false;
            if (privateRegion(el) && !hooks.privateRegionAllowed?.(el)) return false;
            return true;
        };
        const safe = (el: Element) => visible(el) && ancestors(el).every(n => ownSafe(n)) && formSafe(el);
        const textCache = new Map<Element, string | null>();
        const text = (el: Element): string | null => {
            if (textCache.has(el)) return textCache.get(el)!;
            if (!safe(el)) return null;
            let result = '';
            const walk = (node: Node, depth: number): boolean => {
                touch(node); if (depth > 64) { limit = 'nodes'; throw 'incomplete'; }
                if (node.nodeType === 3) { const v = node.nodeValue ?? ''; if (v.length + result.length > 8192) { limit = 'bytes'; return false; } if (!clean(norm(v))) return false; result += v; return true; }
                if (node.nodeType !== 1 || !ownSafe(node as Element) || (node as Element).matches('input,textarea,select')) return false;
                for (const child of node.childNodes) if (!walk(child, depth + 1)) return false;
                return true;
            };
            const value = walk(el, 0) ? norm(result) : null;
            const allowed = value !== null && clean(value) ? value : null;
            textCache.set(el, allowed); return allowed;
        };
        const label = (el: Element): string | null => {
            const ids = el.getAttribute('aria-labelledby');
            if (ids) {
                const references = ids.split(/\s+/); if (references.length > 8) return null;
                const labels = references.map(id => elements.filter(n => n.id === id));
                if (labels.some(list => list.length !== 1)) return null;
                const values = labels.map(list => text(list[0]!));
                return values.some(v => v === null) ? null : norm(values.join(' '));
            }
            const named = el.getAttribute('aria-label');
            if (named !== null) return clean(named, 256) ? norm(named) : null;
            if (el.tagName === 'INPUT') {
                const labels = [...((el as HTMLInputElement).labels ?? [])];
                const values = labels.map(n => text(n));
                return values.length && values.every(v => v !== null) ? norm(values.join(' ')) : null;
            }
            return text(el);
        };
        const nativeValue = (el: Element) => Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.get!.call(el) as string;
        const nativeChecked = (el: Element) => Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'checked')!.get!.call(el) as boolean;
        const enabled = (el: Element) => !(el as HTMLInputElement).disabled && el.getAttribute('aria-disabled') !== 'true' && !ancestors(el).some(n => n.tagName === 'FIELDSET' && n.hasAttribute('disabled'));
        const all = (selector: string) => elements.filter(n => n.matches(selector) && visible(n));
        const contains = (root: Element, el: Element) => root === el || root.contains(el);
        Object.assign(ctx, {state, p, authority, effect, elements, root: invocationRoot, touch, setLimit: (value: DocumentLimit) => { limit = value; }, check,
            clean, norm, ancestors, visible, metadata, sensitive, privateRegion, associatedForm, formSafe, safe, contains, text, label, nativeValue, nativeChecked, enabled, all});
        if (request.operation === 'dom.read') {
            // Generic channel read (hotels.dom.read.v1): the caller's selector over this owned top-frame
            // document. Only channel invariants apply here, never provider knowledge: secret controls
            // (password, payment/card fields, hidden inputs) never export their text, value or data-*
            // attributes; nodes inside other documents (iframes) are never walked; no cookies are read.
            const fields: string[] = p.fields, names: string[] = fields.includes('attributes') ? p.attributeNames ?? [] : [];
            const rowLimit: number = p.limit ?? 200, textLimit: number = p.maxTextPerRow ?? 2000;
            try { document.createDocumentFragment().querySelector(p.selector); } catch { return fail('invalid-input'); }
            const matched = elements.filter(el => el.ownerDocument === document && el.matches(p.selector));
            const secretControl = (el: Element) => {
                if (!['INPUT', 'SELECT', 'TEXTAREA'].includes(el.tagName)) return false;
                if (el.tagName === 'INPUT' && ['password', 'hidden'].includes((el.getAttribute('type') ?? '').toLowerCase())) return true;
                return ['autocomplete', 'name', 'id'].some(k => /cc-|card|cvc|cvv|payment/i.test(el.getAttribute(k) ?? ''));
            };
            const oneLine = (value: string, max: number) => value.replace(/[\s\x00-\x1f\x7f]+/g, ' ').trim().slice(0, max);
            const own = new Map<Element, string>();
            for (const [id, ref] of state.nodes) if (ref.authority === 'dom.read') own.set(ref.node, id);
            const handles: (Handle & {kind: 'node'})[] = [];
            const nodeFor = (el: Element) => {
                const known = own.get(el); if (known) return {kind: 'node' as const, id: known};
                if (state.nodes.size >= 2048) throw 'buffer-exhausted';
                const handle = {kind: 'node' as const, id: [...crypto.getRandomValues(new Uint8Array(16))].map(n => n.toString(16).padStart(2, '0')).join('')};
                state.nodes.set(handle.id, {node: el, authority: 'dom.read'}); own.set(el, handle.id); handles.push(handle); return handle;
            };
            const result = {document: request.document, rows: [] as Record<string, unknown>[], total: matched.length, visitedNodes: visited, complete: true, limit: null as DocumentLimit};
            let bytes = 256;
            // `count` alone returns the total without rows.
            for (const el of fields.some(f => f !== 'count') ? matched : []) {
                if (result.rows.length >= rowLimit) { result.limit = 'rows'; break; }
                check();
                const secret = secretControl(el), row: Record<string, unknown> = {};
                if (fields.includes('tag')) { row.tag = el.tagName.toLowerCase(); row.visible = el.getClientRects().length > 0; }
                if (fields.includes('text')) { const raw = (el as HTMLElement).innerText; row.text = secret ? '' : oneLine(typeof raw === 'string' ? raw : el.textContent ?? '', textLimit); }
                if (fields.includes('attributes')) {
                    const attributes: {name: string; value: string}[] = [];
                    for (const name of names) {
                        const value = el.getAttribute(name);
                        if (value === null || secret && (name.toLowerCase() === 'value' || /^data-/i.test(name))) continue;
                        attributes.push({name, value: oneLine(value, 2000)});
                    }
                    row.attributes = attributes;
                }
                if (fields.includes('node')) row.node = nodeFor(el);
                const size = new TextEncoder().encode(JSON.stringify(row)).length + 1;
                if (bytes + size > request.maxBytes) { result.limit = 'bytes'; break; }
                bytes += size; result.rows.push(row);
            }
            result.complete = result.limit === null; result.visitedNodes = visited;
            return {ok: true, result, handles};
        }
        if (request.operation === 'dom.scroll' || request.operation === 'dom.click') {
            // Generic channel effects (hotels.dom.scroll.v1 / hotels.dom.click.v1) on a node this owned
            // document's own dom.read returned. Channel invariants only, never provider knowledge.
            const ref = state.nodes.get(p.node?.id);
            if (!ref || ref.authority !== 'dom.read') return fail('stale-handle');
            const el = ref.node;
            if (!el.isConnected || el.ownerDocument !== document) return fail('node-replaced');
            const fingerprint = JSON.stringify([request.operation, p]);
            const prior = state.actions.get(p.actionId);
            if (prior) return prior.fingerprint === fingerprint && prior.result ? {ok: true, result: prior.result, handles: []} : fail('effect-unknown');
            if (state.actions.size >= 2048) return fail('buffer-exhausted');
            if (!(el instanceof HTMLElement)) return fail('unauthorized-action');
            if (request.operation === 'dom.click') {
                const inputs = elements.filter(n => n.tagName === 'INPUT');
                // A credential or payment control: a password input, or a cc-*/card/CVC field.
                const secretInput = (n: Element) => (n.getAttribute('type') ?? '').toLowerCase() === 'password' || /(?:^|\s)cc-/i.test(n.getAttribute('autocomplete') ?? '') ||
                    ['autocomplete', 'name', 'id'].some(k => /card|cvc|cvv|security.?code|payment/i.test(n.getAttribute(k) ?? ''));
                const holdsSecret = (region: Element) => inputs.some(n => region.contains(n) && secretInput(n));
                const sameOrigin = (raw: string | null) => { try { const u = new URL(raw || location.href, document.baseURI); return (u.protocol === 'https:' || u.protocol === 'http:') && u.origin === request.origin; } catch { return false; } };
                const chain = ancestors(el);
                if (el.tagName === 'INPUT' && (secretInput(el) || ['file', 'hidden'].includes((el.getAttribute('type') ?? '').toLowerCase()))) return fail('unauthorized-action');
                if ((el as HTMLButtonElement).disabled === true) return fail('unauthorized-action');
                // Inside a credential/payment region: the element itself or an enclosing form, fieldset or dialog holds such a control.
                if (holdsSecret(el) || chain.some(n => n.matches('form,fieldset,dialog,[role="dialog"],[role="form"],[aria-modal="true"]') && holdsSecret(n))) return fail('unauthorized-action');
                const owner = (el as HTMLButtonElement).form, form = owner && owner.tagName === 'FORM' ? owner : chain.find(n => n.tagName === 'FORM') as HTMLFormElement | undefined;
                if (form) {
                    if (!sameOrigin(form.getAttribute('action')) || el.hasAttribute('formaction') && !sameOrigin(el.getAttribute('formaction'))) return fail('unauthorized-action');
                    if (el.matches('input[type="submit" i],input[type="image" i],button[type="submit" i],button:not([type])') && inputs.some(n => ((n as HTMLInputElement).form === form || form.contains(n)) && secretInput(n))) return fail('unauthorized-action');
                }
                // A link (or an element inside one) must stay on the provider origin, in this document's own tab.
                const link = chain.find(n => (n.tagName === 'A' || n.tagName === 'AREA') && n.hasAttribute('href'));
                const baseTarget = elements.some(n => n.tagName === 'BASE' && ![null, '', '_self'].includes(n.getAttribute('target')));
                if (link && (!sameOrigin(link.getAttribute('href')) || ![null, '', '_self'].includes(link.getAttribute('target')) || baseTarget || link.hasAttribute('download'))) return fail('unauthorized-action');
            }
            check();
            // Claim before the effect can execute page JS.
            state.actions.set(p.actionId, {fingerprint});
            try {
                const before = location.href;
                if (request.operation === 'dom.scroll') el.scrollIntoView({block: p.block ?? 'center', inline: 'nearest', behavior: 'instant'});
                else HTMLElement.prototype.click.call(el);
                const result = request.operation === 'dom.click' ? {actionId: p.actionId, effect: 'performed', document: request.document, clicked: true, documentSame: true, urlChanged: location.href !== before}
                    : {actionId: p.actionId, effect: 'performed', document: request.document};
                state.actions.set(p.actionId, {fingerprint, result}); return {ok: true, result, handles: []};
            } catch { return fail('effect-unknown'); }
        }
        if (request.operation === 'document.probe') {
            const probes = hooks.probes?.();
            const refused = probes?.refuse?.();
            if (refused) return fail(refused);
            // Every pre-split probe scanned the form controls here, after the provider
            // refusal and before any fact (pre-split l.305, outside Ruling 3 D1-a's block).
            const controls = elements.filter(el => ['INPUT', 'SELECT', 'TEXTAREA', 'BUTTON'].includes(el.tagName));
            const provided = probes?.values?.(controls);
            const notReady = probes?.ready?.();
            if (notReady) { pageCheck = 'provider-ready'; return fail(notReady); }
            // Provider facts first: a shared fact ID always keeps its core meaning.
            const values: Record<string, () => unknown> = {...provided, 'document.ready': () => document.readyState, 'document.same': () => 'true',
                'page.password-visible': () => all('input[type="password"]').length > 0 ? 'true' : 'false',
                'page.refusal': () => all('h1,h2,[role="alert"]').some(n => /^(access denied|forbidden)$/i.test(text(n) ?? '')) ? 'true' : 'false',
                'page.challenge': () => all('input[autocomplete="one-time-code"],iframe[title*="captcha" i]').length > 0 ? 'true' : 'false',
                'app-shell.present': () => elements.some(n => n.matches('script#__NEXT_DATA__,script[src*="/_next/static/"]')) ? 'true' : 'false',
                'reference-page.present': () => hooks.referencePage ? hooks.referencePage() : 'false',
                'native-config.kind': () => 'unsupported'};
            let login:{shape:string;submit:string;settled:boolean}|undefined;
            for(const [id,field]of [['login.shape','shape'],['login.submit','submit'],['login.settled','settled']]as const)values[id]=()=>{login??=hooks.loginFacts?hooks.loginFacts():{shape:'none',submit:'none',settled:true};return field==='settled'?String(login.settled):login[field];};
            const facts=p.facts.map((id: string) => ({id, value: values[id]!()}));check();
            const changed = probes?.after?.();
            if (changed) { pageCheck = 'provider-after'; return fail(changed); }
            return {ok: true, result: {document: request.document, facts, visitedNodes: visited, complete: true, limit: null}, handles: []};
        }
        const late = hooks.prepare?.() ?? {};
        if (request.operation === 'destination.observe') return late.destinationObserve ? late.destinationObserve() : fail('guard-failed');
        if (!rule || !authority) return fail('unauthorized-action');
        const predicates = (el: Element): Record<string, () => boolean> => ({...late.predicates?.(el),
            'top-frame': () => (window === window.top), 'owned-current-document': () => (state.document === document && currentHref(state)), 'visible-connected': () => (visible(el))});
        const baseSafe = new URL(document.baseURI).origin === request.origin && elements.filter(el => el.tagName === 'BASE').every(el => !el.getAttribute('target') || el.getAttribute('target') === '_self');
        const allowed = (el: Element, intent: string) => {
            if (!baseSafe) return false;
            if (![...rule.reads, ...rule.actions].includes(intent as never) || !safe(el)) return false;
            const facts = predicates(el);
            return rule.predicates.length > 0 && rule.predicates.every(id => facts[id]?.() === true);
        };
        ctx.allowed = allowed;
        // The CSS subset sees a sanitized tree, and only AFTER authority has been
        // established. Raw value/data/script attributes cannot act as an oracle.
        const inertDocument = document.implementation.createHTMLDocument('');
        const selectorMatch = (el: Element, selector: string): boolean => {
            const chain = ancestors(el).reverse(), clones: Element[] = [];
            for (const source of chain) {
                const clone = inertDocument.createElement(source.tagName.toLowerCase());
                for (const name of ['id', 'class', 'name', 'type', ...rule.attributes]) {
                    const value = source.getAttribute(name);
                    if (name !== 'href' && value !== null && clean(value, 8192) && (name !== 'href' || (() => { try { return new URL(value, document.baseURI).origin === request.origin; } catch { return false; } })())) clone.setAttribute(name, value);
                }
                if (clones.length) clones[clones.length - 1]!.appendChild(clone);
                clones.push(clone);
            }
            try { return clones[clones.length - 1]!.matches(selector); } catch { throw 'invalid-input'; }
        };
        const resolveNode = (handle: Handle): Element => {
            const ref = state.nodes.get(handle.id);
            if (!ref) throw 'stale-handle';
            if (!ref.node.isConnected || ref.node.ownerDocument !== document) {
                if (!late.reacquire) throw 'node-replaced';
                return late.reacquire(ref);
            }
            if (JSON.stringify(ref.context) !== JSON.stringify(p.context)) throw 'guard-failed';
            if (ref.authority !== authority) throw 'unauthorized-action';
            return ref.node;
        };
        const handles: (Handle & {kind: 'node'})[] = [];
        const handleFor = (el: Element) => {
            for (const [id, ref] of state.nodes) if (ref.node === el && ref.authority === authority && JSON.stringify(ref.context) === JSON.stringify(p.context)) return {kind: 'node' as const, id};
            if (state.nodes.size >= 2048) throw 'buffer-exhausted';
            const detached = [...state.nodes.values()].filter(ref => ref.authority === authority && !ref.node.isConnected);
            if (detached.length && !late.detachedAllowed?.(detached, el)) throw 'node-replaced';
            late.beforeHandle?.(el);
            const handle = {kind: 'node' as const, id: [...crypto.getRandomValues(new Uint8Array(16))].map(n => n.toString(16).padStart(2, '0')).join('')};
            state.nodes.set(handle.id, {node: el, authority, context:p.context, ...late.room?.(el)}); handles.push(handle); return handle;
        };
        if (request.operation === 'url.link' || request.operation === 'url.navigate') {
            const node = resolveNode(p.node);
            if (!allowed(node, 'node') || node.tagName !== 'A') return fail('unauthorized-action');
            const href = new URL(node.getAttribute('href') ?? '', document.baseURI).href;
            if (href.length > 8192 || new TextEncoder().encode(JSON.stringify(href)).length > 32768) return fail('oversized');
            if (request.operation === 'url.navigate') {
                if (href !== p.href) return fail('guard-failed');
                return navigate();
            }
            return {ok:true,handles:[],result:{href}}; // Private worker handoff only.
        }
        const root = p.root ? resolveNode(p.root) : null;
        const fields: string[] = request.operation === 'document.snapshot' ? ['text', ...(rule.reads.includes('node') ? ['node'] : [])] : p.fields ?? ['node'];
        const candidates = elements.filter(el => (!root || contains(root, el)) && fields.every(f => allowed(el, f)));
        const selected = p.selectors ? candidates.filter(el => p.selectors.some((selector: string) => selectorMatch(el, selector))) : [];
        late.orderSelected?.(selected);
        if (effect) {
            const node = resolveNode(p.node), intent = request.operation === 'public.fill' ? 'fill' : request.operation === 'document.scroll' ? 'scroll' : 'click';
            if (!allowed(node, intent) || !enabled(node)) return fail('unauthorized-action');
            const refused = late.beforeEffect?.(node);
            if (refused) return fail(refused);
            for (const guard of p.guards) {
                if (guard.kind === 'text-equals' && text(node) !== guard.value) return fail('guard-failed');
                if (guard.kind === 'attribute-equals' && (!rule.attributes.includes(guard.name) || (guard.name === 'checked' ? String(nativeChecked(node)) : node.getAttribute(guard.name)) !== guard.value)) return fail('guard-failed');
                if (guard.kind === 'count-equals' && candidates.filter(el => selectorMatch(el, guard.selector)).length !== guard.value) return fail('guard-failed');
            }
            if (request.operation === 'public.fill' && (node.tagName !== 'INPUT' || rule.fill !== 'native-setter-input-focus-once' || !clean(p.value, 160))) return fail('unauthorized-action');
            if (state.actions.size >= 2048) return fail('buffer-exhausted');
            let before: Results<'document.extract'> | undefined;
            if (p.observe) {
                const read = self({...request, operation: 'document.extract', authority: p.observe.authority, rule: request.observeRule, params: {...p.observe, context:p.context, fields: ['text', 'node']}, maxNodes: p.observe.maxNodes ?? 12000, maxRows: p.observe.maxRows ?? 1000, maxBytes: p.observe.maxBytes ?? 524288});
                if (!read.ok) return read;
                if (!read.result.complete) return fail('incomplete');
                before = read.result; handles.push(...read.handles);
                const observedRoot = state.nodes.get(p.observe.root.id);
                late.onObserveArm?.(observedRoot);
            }
            check();
            // Claim before any focus/setter/click/scroll event can execute page JS.
            state.actions.set(p.actionId, {fingerprint});
            try {
                if (intent === 'fill') {
                    if (!afterFocus) {
                        HTMLElement.prototype.focus.call(node);
                        // Focus executes page listeners. Rebuild every predicate and
                        // guard, including forms/labels, in this same injection.
                        const continued = self(request, true);
                        return continued.ok ? continued : fail('effect-unknown');
                    }
                    state.written.add(node); late.onFill?.(node);
                    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(node, p.value);
                    node.dispatchEvent(new Event('input', {bubbles: true}));
                } else if (intent === 'scroll') {
                    const rect = node.getBoundingClientRect();
                    // One viewport maximum per action; no caller distance or loop.
                    const amount = Math.max(-innerHeight, Math.min(innerHeight, rect.top - (p.block === 'center' ? innerHeight / 2 : p.block === 'end' ? innerHeight : 0)));
                    window.scrollBy({top: amount, behavior: 'instant'});
                } else {
                    late.onClick?.(node);
                    HTMLElement.prototype.click.call(node);
                }
                const result = {actionId: p.actionId, effect: 'performed', document: request.document, ...(before ? {observation: {before, after: before}} : {})};
                state.actions.set(p.actionId, {fingerprint, result: {actionId: p.actionId, effect: 'performed', document: request.document}}); return {ok: true, result, handles};
            } catch { return fail('effect-unknown'); }
        }
        if (request.operation === 'document.wait') {
            const matched = p.state === 'absent' ? selected.length === 0 : p.state === 'enabled' ? selected.some(enabled) : selected.length > 0;
            return {ok: true, result: {matched, complete: true, limit: null, signature: JSON.stringify(selected.map(n => [handleFor(n).id, rule.reads.includes('text') ? text(n) : null, enabled(n)]))}, handles};
        }
        const result: {-readonly [K in keyof Results<'document.extract'>]: Results<'document.extract'>[K]} = {document: request.document, rows: [], visitedNodes: visited, complete: true, limit: null};
        for (const el of selected) {
            if (result.rows.length >= request.maxRows) { limit = 'rows'; break; }
            const row: {-readonly [K in keyof Results<'document.extract'>['rows'][number]]: Results<'document.extract'>['rows'][number][K]} = {};
            if (fields.includes('text')) { const value = late.rowText ? late.rowText(el) : text(el); if (value === null) continue; row.text = value; }
            if (fields.includes('attributes')) {
                row.attributes = [];
                for (const name of rule.attributes) {
                    if (name === 'href') continue;
                    const value = name === 'checked' && el.tagName === 'INPUT' ? String(nativeChecked(el)) : el.getAttribute(name);
                    if (value === null || !clean(value)) continue;
                    if (late.rowAttribute && !late.rowAttribute(name, value)) continue;
                    row.attributes.push({name: name as NonNullable<typeof row.attributes>[number]['name'], value});
                }
            }
            if (fields.includes('echo')) {
                const echo = late.rowEcho?.(el); if (!echo) continue;
                row.echo = {id: echo.id as NonNullable<typeof row.echo>['id'], value: echo.value, untouched: true};
            }
            if (p.structured) {
                const outcome = late.rowStructured ? late.rowStructured(el, row) : 'unauthorized';
                if (outcome === 'unauthorized') return fail('unauthorized-projection');
                if (outcome === 'skip') continue;
            }
            if (fields.includes('node')) row.node = handleFor(el);
            result.rows.push(row); result.visitedNodes = visited;
            if (new TextEncoder().encode(JSON.stringify(result)).length > request.maxBytes) { result.rows.pop(); limit = 'bytes'; break; }
        }
        result.complete = limit === null; result.limit = limit; result.visitedNodes = visited;
        while (result.rows.length && new TextEncoder().encode(JSON.stringify(result)).length > request.maxBytes) { result.rows.pop(); result.complete = false; result.limit = 'bytes'; }
        if (new TextEncoder().encode(JSON.stringify(result)).length > request.maxBytes) return fail('oversized');
        return {ok: true, result, handles};
    } catch (error) {
        if (error === 'incomplete' && request.operation === 'dom.read') return {ok: true, handles: [], result: {document: request.document, rows: [], total: 0, visitedNodes: visited, complete: false, limit: limit ?? 'nodes'}};
        if (error === 'incomplete' && ['document.probe', 'document.extract', 'document.snapshot', 'document.wait'].includes(request.operation)) {
            const evidence = {complete: false, limit: limit ?? 'nodes'};
            return {ok: true, handles: [], result: request.operation === 'document.wait' ? {matched: false, ...evidence, signature: ''} : request.operation === 'document.probe' ? {document: request.document, facts: [], visitedNodes: visited, ...evidence} : {document: request.document, rows: [], visitedNodes: visited, ...evidence}};
        }
        return fail(typeof error === 'string' && ['timeout', 'unauthorized-origin', 'document-changed', 'stale-handle', 'node-replaced', 'guard-failed', 'unauthorized-action', 'buffer-exhausted', 'invalid-input', 'incomplete'].includes(error) ? error as ErrorCode : 'internal-error');
    }
}
