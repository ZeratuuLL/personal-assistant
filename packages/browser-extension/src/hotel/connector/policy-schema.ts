import * as s from './schema.js';
export const providers = ['hilton', 'ihg', 'marriott'] as const;
export type Provider = typeof providers[number];
export const providerSchema = s.enumeration(providers);
export const origins = {hilton: 'https://www.hilton.com', ihg: 'https://www.ihg.com', marriott: 'https://www.marriott.com'} as const;
export const exclusions = ['sensitive-control', 'credential-form', 'account-profile', 'payment-booking', 'saved-history', 'script-style-template', 'hidden-inert', 'foreign-frame', 'private-descendant', 'unbounded-ancestor', 'private-text'] as const;
export type Exclusion = typeof exclusions[number];
/** Connector-computed predicates. They are not caller attestations or wire inputs.
 * All predicates must be true; all exclusions must be false, including ancestors,
 * associated forms, referenced labels and descendants actually read. Missing facts deny.
 */
export interface AuthorityClass {
    readonly provider: Provider;
    readonly routes: readonly string[];
    readonly predicates: readonly string[];
    readonly exclusions: readonly Exclusion[];
    readonly reads: readonly ('text' | 'attributes' | 'node' | 'echo')[];
    readonly actions: readonly ('click' | 'fill' | 'scroll')[];
    readonly attributes: readonly string[];
    readonly reacquisition: 'never' | 'marriott-destination-before-first-write-once' | 'marriott-named-room-read-only';
    readonly fill?: 'native-setter-input-focus-once';
}
export function authorityAllows(rule: AuthorityClass, facts: Readonly<Record<string, boolean>>, exclusions_: Readonly<Record<string, boolean>>, intent: 'text' | 'attributes' | 'node' | 'echo' | 'click' | 'fill' | 'scroll'): boolean {
    return rule.predicates.length > 0 && rule.predicates.every(p => facts[p] === true) && exclusions.every(p => rule.exclusions.includes(p) && exclusions_[p] === false) && [...rule.reads, ...rule.actions].includes(intent);
}
export const pathSchema = s.array(s.union(s.text(96, 1, /^[A-Za-z_][A-Za-z_0-9-]*$/), s.integer(0, 23999)), 32, 1);
export type DataPath = s.Infer<typeof pathSchema>;
export interface Projection {
    /** Explicit leaf paths. '*' matches one array index, never an object key. */
    readonly publicPaths: readonly string[];
    readonly privatePaths: readonly string[];
    readonly maxEntries: number;
    readonly maxTextLength: number;
}
export function matchesPath(registered: string, actual: DataPath): boolean {
    const parts = registered.split('.');
    return parts.length === actual.length && parts.every((p, i) => p === '*' ? typeof actual[i] === 'number' && Number.isSafeInteger(actual[i]) && Number(actual[i]) >= 0 && Number(actual[i]) < 24000 : p === actual[i]);
}
export function publicPathAllowed(projection: Projection, path: DataPath): boolean {
    return pathSchema.check(path) && !projection.privatePaths.some(p => matchesPath(p, path)) && projection.publicPaths.some(p => matchesPath(p, path));
}
export interface IdentityPath {
    readonly id: string;
    readonly source: string;
    readonly paths: readonly string[];
    readonly validation: 'decimal-member-4-32' | 'positive-guest-id' | 'uid-1-256' | 'consumer-id-1-64';
    readonly normalization: 'decimal-string' | 'exact-string';
    readonly digest: 'sha256-salt-nul-value';
    readonly consistency: 'all-present-paths-valid-and-equal';
}
export interface PrivatePair {
    readonly provider: Provider;
    readonly source: {readonly kind: 'cookie' | 'session-storage' | 'own-data' | 'captured-result'; readonly id: string; readonly paths: readonly string[]; readonly maxBytes: number};
    readonly sink: {readonly endpoint: string; readonly paths: readonly string[]};
    readonly required: boolean;
    readonly continuity: 'same-document-before-after' | 'same-operation-document-capture';
    readonly fallback: 'none' | 'ephemeral-random-uuid';
}
export interface EndpointClass {
    readonly provider: Provider;
    readonly pageOrigin: string;
    readonly origin: string;
    readonly path: string;
    readonly method: 'GET' | 'POST';
    readonly mode: 'fetch' | 'observe';
    readonly credentials: 'include' | 'same-origin' | 'omit';
    readonly redirect: 'error';
    readonly cache: 'no-store';
    readonly responseMime?: 'json-or-absent';
    /** Fixed native status gate; callers cannot request another body policy. */
    readonly bodyStatus?: '200' | '2xx';
    /** Reviewed native reader ignores the advertised size; actual bytes remain bounded. */
    readonly contentLength?: 'streamed-only';
    readonly maxBodyBytes: number;
    readonly defaultBodyBytes: number;
    readonly timeoutMs: number;
    readonly maxTimeoutMs: number;
    readonly queryKeys: readonly string[];
    readonly fixedQuery: Readonly<Record<string, string>>;
    readonly headers: Readonly<Record<string, string>>;
    readonly input: s.Schema<unknown>;
    readonly graph?: string;
    readonly projection: Projection;
    readonly identities: readonly string[];
    readonly facts: readonly string[];
}
export function validEndpointRequest(rule: EndpointClass, request: {pageOrigin: string; url: string; method: string; credentials: string; redirect: string; input: unknown}): boolean {
    try {
        const u = new URL(request.url);
        return rule.mode === 'fetch' && request.pageOrigin === rule.pageOrigin && u.origin === rule.origin && u.pathname === rule.path && !u.username && !u.password && !u.hash && u.href.length <= 8192 &&
            request.method === rule.method && request.credentials === rule.credentials && request.redirect === 'error' &&
            [...u.searchParams.keys()].every(k => rule.queryKeys.includes(k) && u.searchParams.getAll(k).length === 1) &&
            Object.entries(rule.fixedQuery).every(([k, v]) => u.searchParams.get(k) === v) && rule.input.check(request.input);
    } catch { return false; }
}

/** Value-free shapes can name only registered paths or their ancestors, never
 * arbitrary account keys. This preserves missing/null/empty-array distinctions. */
export function structuralPathAllowed(projection: Projection, path: DataPath): boolean {
    if (path.length === 0) return true;
    if (!pathSchema.check(path)) return false;
    return [...projection.publicPaths, ...projection.privatePaths].some(p => {
        const parts = p.split('.');
        return path.length <= parts.length && matchesPath(parts.slice(0, path.length).join('.'), path);
    });
}

/** Bounded CSS subset used only after the connector's public-context filtering.
 * Attribute tests use the class's authorized sanitized attributes, never raw input
 * values, hidden JSON or arbitrary data-* fields. No pseudo-functions or escapes.
 */
export const publicSelector = s.schema<string>(value => {
    if (!s.cleanText(1024, 1).check(value)) return false;
    const token = /(?:[A-Za-z][A-Za-z0-9_-]*|\*|[.#][A-Za-z_][A-Za-z0-9_-]*|\[(?:id|class|role|aria-label|aria-expanded|aria-disabled|data-testid|name|type|readonly|checked|href)(?:\s*(?:=|~=|\^=|\$=|\*=)\s*(?:"[^"\\\x00-\x1f]*"|'[^'\\\x00-\x1f]*'|[A-Za-z0-9_-]+)(?:\s+i)?)?\]|\s+|>|,)/y;
    let at = 0, parts = 0, groups = 1, expecting = true, spaced = false;
    while (at < value.length) {
        token.lastIndex = at; const match = token.exec(value); if (!match || ++parts > 128) return false;
        at = token.lastIndex; const t = match[0];
        if (/^\s+$/.test(t)) { spaced = true; continue; }
        if (t === '>' || t === ',') { if (expecting || t === ',' && ++groups > 8) return false; expecting = true; spaced = false; continue; }
        if (!expecting && !spaced && /^[A-Za-z*]/.test(t)) return false;
        expecting = false; spaced = false;
    }
    return !expecting;
});

/** Public evidence can never carry a raw URL, even when it appears in rendered
 * text. URL observations have their own private handle/projection boundary. */
export function publicEvidenceValue(value: unknown, max = 8192): value is string | number | boolean | null {
    if (value === null || typeof value === 'boolean') return true;
    if (typeof value === 'number') return Number.isFinite(value);
    return s.publicText(max).check(value) && !/https?:\/\/|\/(?:search|reservation|hotels)\/[^\s]*\?|\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+|\b(?:member|account|consumer|guest|loyalty)[\s_-]*(?:id|number|no\.?)[\s:=#]+\S+|\b(?:token|secret|password|passcode|credential)\b|\b[A-Za-z0-9_-]{40,}\b/i.test(value);
}
