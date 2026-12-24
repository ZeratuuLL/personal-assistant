/** Delta's view of one browser document, driven only through generic browser primitives
 * (g0-contract.md). Every selector, page rule and decision is in this directory; the
 * extension only answers `dom.read`, `dom.batch` and `dom.act` with the facts named here.
 *
 * Provider code may not import the primitive client module (UX-0 audit), so `PrimitiveGrantLike`
 * restates the one method this code calls, typed by the shared wire tables. */
import type {Action,ActResult,CommandParams,CommandResults,PropName,ReadRow,BatchStep} from '../../../../browser-extension/src/primitives/wire.js';

export interface CallOptionsLike {actionId?: string; timeoutMs?: number; step?: string}
export interface PrimitiveGrantLike {
    readonly id: string;
    call<C extends Exclude<keyof CommandParams, 'grant.open' | 'grant.close'>>(command: C, params: CommandParams[C], options?: CallOptionsLike): Promise<CommandResults[C]>;
    onEvent(listener: (event: {grant: string; kind: string; tab: string; status?: string; urlChanged?: boolean}) => void): () => void;
}
/** A thrown primitive failure, recognized structurally (`PrimitiveError` lives in the client). */
export interface PrimitiveFailure {code: string; effect: 'none' | 'unknown'}
export const primitiveFailure = (error: unknown): PrimitiveFailure | undefined =>
    error && typeof error === 'object' && typeof (error as PrimitiveFailure).code === 'string' && ((error as PrimitiveFailure).effect === 'none' || (error as PrimitiveFailure).effect === 'unknown') ? error as PrimitiveFailure : undefined;

/** One element as read: a handle plus the facts the Delta rules use. `text` is the
 * element's text content with whitespace collapsed, exactly as the legacy page code read it. */
export interface El {
    node: string; tag: string; text: string; visible: boolean;
    attrs: Readonly<Record<string, string | null>>;
    props: Readonly<Partial<Record<PropName, string | boolean | null>>>;
}
export const attr = (el: El | null | undefined, name: string): string | null => el?.attrs[name] ?? null;
export const id = (el: El | null | undefined): string => attr(el, 'id') ?? '';
export const classes = (el: El | null | undefined): string[] => (attr(el, 'class') ?? '').split(/\s+/).filter(Boolean);
export const collapse = (value: string | null | undefined): string => (value ?? '').replace(/\s+/g, ' ').trim();

/** The attribute names any Delta rule reads (a dom.read takes at most 16). */
export const deltaAttributes = ['id', 'class', 'role', 'aria-label', 'aria-selected', 'aria-disabled', 'aria-hidden', 'aria-pressed',
    'aria-checked', 'data-testid', 'data-analytics-id', 'title', 'type', 'autocomplete', 'href', 'name'] as const;
export const deltaProps: PropName[] = ['disabled', 'checked', 'type', 'value'];

export interface PageFacts {origin: string; pathname: string; readyState: 'loading' | 'interactive' | 'complete'}
/** A document-scoped DOM. Queries return every match in document order with its visibility;
 * callers filter. Handles of one element are equal across queries of the same document. */
/** One query: a selector under an optional root. `facts` reads the element facts without a node
 * handle (`node` is ''), for matches only read for text, visibility, attributes or counts. G0
 * keeps at most 2048 handles per (grant, document) and never releases them, so the long-lived
 * results document must not spend handles on elements that are never a root, an action target
 * or compared by identity. A fact is never any of those. */
export interface DomQuery {selector: string; root?: El; facts?: boolean}
export interface DeltaDom {
    /** The bound document's identifier; a navigation produces a new one. */
    readonly document: string;
    page(): Promise<PageFacts>;
    query(selector: string, root?: El, facts?: boolean): Promise<El[]>;
    /** Several queries under one root in one round trip. */
    queryMany(selectors: readonly string[], root?: El): Promise<El[][]>;
    /** Several queries under any roots, packed into as few round trips as the batch allows. */
    queryAcross(queries: readonly DomQuery[]): Promise<El[][]>;
    act(el: El, action: Action): Promise<ActResult>;
    /** A bounded scan of facts (no handles): the first matches (at most 500) and whether that
     * was all of them. A whole-page leaf scan would otherwise spend a handle on every re-rendered leaf. */
    scan(selector: string, maxText: number): Promise<{rows: El[]; complete: boolean}>;
}
export class DomLimitError extends Error { constructor() { super('dom-limit'); } }
/** A fact (no handle) passed where a handle is required: a Delta code defect, never page state. */
const handleOf = (el: El): string => { if (!el.node) throw new Error('fact used as a handle'); return el.node; };

function element(row: ReadRow): El {
    const attrs: Record<string, string | null> = {};
    for (const a of row.attributes ?? []) attrs[a.name] = a.value;
    return {node: row.node ?? '', tag: (row.tag ?? '').toLowerCase(), text: collapse(row.text), visible: row.visible === true, attrs, props: row.props ?? {}};
}
const fields = ['node', 'tag', 'text', 'attributes', 'props', 'visible'] as const;
const factFields = ['tag', 'text', 'attributes', 'props', 'visible'] as const;

/** The primitive-backed DOM for one bound document. `pageFacts` supplies the bound document's
 * origin, path and readiness (from `document.bind` and `tab.state`). */
export function primitiveDom(grant: Pick<PrimitiveGrantLike, 'call'>, document: string, pageFacts: () => Promise<PageFacts>, maxText = 2048): DeltaDom {
    const read = async (selector: string, root?: El, facts = false): Promise<El[]> => {
        const result = await grant.call('dom.read', {document, ...(root ? {root: handleOf(root)} : {}), path: [{css: selector}], fields: [...(facts ? factFields : fields)],
            attributes: [...deltaAttributes], props: deltaProps, limit: 500, maxText}, {step: 'delta.dom.read'});
        if (!result.complete) throw new DomLimitError();
        return result.rows.map(element);
    };
    const across = async (queries: readonly DomQuery[]): Promise<El[][]> => {
        if (queries.length === 1) return [await read(queries[0]!.selector, queries[0]!.root, queries[0]!.facts)];
        const out: El[][] = [];
        // A batch holds 32 steps and 16 registers: up to 16 find/read pairs, each with its own root.
        for (let start = 0; start < queries.length; start += 16) {
            const chunk = queries.slice(start, start + 16);
            const steps: BatchStep[] = chunk.flatMap((q, i): BatchStep[] => [
                {op: 'find', path: [{css: q.selector}], ...(q.root ? {root: handleOf(q.root)} : {}), into: 'r' + i, limit: 500},
                {op: 'read', reg: 'r' + i, fields: [...(q.facts ? factFields : fields)], attributes: [...deltaAttributes], props: deltaProps}]);
            const result = await grant.call('dom.batch', {document, steps}, {step: 'delta.dom.batch'});
            if (result.stoppedAt !== null) throw new DomLimitError();
            for (let i = 0; i < chunk.length; i++) {
                const found = result.results[2 * i], rows = result.results[2 * i + 1];
                if (found?.op !== 'find' || rows?.op !== 'read' || rows.rows.length !== found.count) throw new DomLimitError();
                out.push(rows.rows.map(element));
            }
        }
        return out;
    };
    return {
        document,
        page: pageFacts,
        query: read,
        queryMany: (selectors, root) => across(selectors.map(selector => ({selector, ...(root ? {root} : {})}))),
        queryAcross: across,
        act: (el, action) => grant.call('dom.act', {document, node: handleOf(el), action}, {step: 'delta.dom.act'}),
        async scan(selector, scanText) {
            const result = await grant.call('dom.read', {document, path: [{css: selector}], fields: ['tag', 'text', 'visible'], limit: 500, maxText: scanText}, {step: 'delta.dom.scan'});
            return {rows: result.rows.map(element), complete: result.complete};
        },
    };
}

/** A selector to prefetch: a string reads handles; `{facts}` reads facts only (see `DomQuery`). */
export type Prefetch = string | {facts: string};

/** One page call's consistent view: each (root, selector) is read once per call, like the
 * legacy synchronous page function that saw one DOM. `prefetch` batches reads, across roots too.
 * `raw`/`all`/`one` give elements with handles; `rawFacts`/`allFacts`/`oneFacts`/`field` give
 * facts only, for matches never used as a root, an action target or by identity. */
export class Snapshot {
    private readonly cache = new Map<string, Promise<El[]>>();
    constructor(readonly dom: DeltaDom) {}
    private key = (selector: string, root: El | undefined, facts: boolean) => (facts ? 'f' : 'h') + (root?.node ?? '') + '\u0000' + selector;
    async prefetch(selectors: readonly Prefetch[], root?: El): Promise<void> { await this.prefetchAcross([{selectors, ...(root ? {root} : {})}]); }
    /** Several roots' reads packed together: 16 queries per round trip whatever their roots. */
    async prefetchAcross(groups: readonly {selectors: readonly Prefetch[]; root?: El}[]): Promise<void> {
        const missing: DomQuery[] = [], keys: string[] = [];
        for (const {selectors, root} of groups) for (const p of selectors) {
            const facts = typeof p !== 'string', selector = typeof p === 'string' ? p : p.facts, key = this.key(selector, root, facts);
            if (this.cache.has(key) || keys.includes(key)) continue;
            missing.push({selector, ...(root ? {root} : {}), ...(facts ? {facts} : {})}); keys.push(key);
        }
        if (!missing.length) return;
        const pending = this.dom.queryAcross(missing);
        // A failed batch rejects every entry; one that is never awaited must not be unhandled.
        keys.forEach((key, i) => { const entry = pending.then(all => all[i]!); entry.catch(() => undefined); this.cache.set(key, entry); });
        await pending;
    }
    private read(selector: string, root: El | undefined, facts: boolean): Promise<El[]> {
        const key = this.key(selector, root, facts);
        let found = this.cache.get(key);
        if (!found) { found = this.dom.query(selector, root, facts); this.cache.set(key, found); }
        return found;
    }
    /** Every match, visible or not. */
    raw(selector: string, root?: El): Promise<El[]> { return this.read(selector, root, false); }
    async all(selector: string, root?: El): Promise<El[]> { return (await this.raw(selector, root)).filter(e => e.visible); }
    async one(selector: string, root?: El): Promise<El | null> { const a = await this.all(selector, root); return a.length === 1 ? a[0]! : null; }
    rawFacts(selector: string, root?: El): Promise<El[]> { return this.read(selector, root, true); }
    async allFacts(selector: string, root?: El): Promise<El[]> { return (await this.rawFacts(selector, root)).filter(e => e.visible); }
    async oneFacts(selector: string, root?: El): Promise<El | null> { const a = await this.allFacts(selector, root); return a.length === 1 ? a[0]! : null; }
    /** The single visible match's text, or ''. Facts only. */
    async field(selector: string, root?: El): Promise<string> { return (await this.oneFacts(selector, root))?.text ?? ''; }
    /** Whether `inner` is `outer` or one of its descendants matching `selector`. */
    async contains(outer: El, selector: string, inner: El): Promise<boolean> { return (await this.raw(selector, outer)).some(e => e.node === inner.node); }
}
