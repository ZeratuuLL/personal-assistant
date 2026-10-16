/** Core registry definitions shared by every provider module: types, helper
 * constructors, mandatory exclusions, generic predicates/facts and the ownership
 * checks every assembler runs. Provider registrations live in the provider modules
 * and stay subordinate to these exclusions. This file names no provider.
 */
import * as s from '../schema.js';
import {exclusions, origins, providers, type AuthorityClass, type EndpointClass, type IdentityPath, type PrivatePair, type Projection, type Provider} from '../policy-schema.js';
import {parseReadDocument} from '../graphql-policy.js';

export const date = s.schema<string>(v => s.text(10, 10, /^\d{4}-\d\d-\d\d$/).check(v) && new Date(v + 'T00:00:00Z').toISOString().slice(0, 10) === v);
export const prefix = (root: string, leaves: string[]) => leaves.map(p => root + '.' + p);

/** Predicates every authority class carries before its provider predicates. */
export const sharedAuthorityPredicates = ['top-frame', 'owned-current-document', 'visible-connected'] as const;
export const authority = (provider: Provider, routes: string[], predicates: string[], reads: AuthorityClass['reads'], actions: AuthorityClass['actions'] = [], attributes: string[] = []): AuthorityClass => ({provider, routes, predicates: [...sharedAuthorityPredicates, ...predicates], exclusions, reads, actions, attributes, reacquisition: 'never'});
export const emptyProjection: Projection = {publicPaths: [], privatePaths: [], maxEntries: 0, maxTextLength: 8192};
export const projection = (publicPaths: string[], privatePaths: string[] = []): Projection => ({publicPaths, privatePaths, maxEntries: 24000, maxTextLength: 8192});
/** Registered GraphQL leaves become projection paths. Arrays are represented by
 * numeric path components on the wire; named leaves stay private. */
export const graphProjection = (documents: readonly string[], arrays: ReadonlySet<string>, privateLeaves: readonly string[]): Projection => {
    const paths = documents.flatMap(document => parseReadDocument(document)!.fields).filter(f => f.leaf).map(f => 'data.' + f.path.split('.').map(p => arrays.has(p) ? p + '.*' : p).join('.'));
    const isPrivate = (p: string) => privateLeaves.some(leaf => p.endsWith('.' + leaf));
    return projection(paths.filter(p => !isPrivate(p)), paths.filter(isPrivate));
};
export const endpoint = (provider: Provider, bodyStatus: NonNullable<EndpointClass['bodyStatus']>, origin: string, path: string, method: 'GET' | 'POST', credentials: EndpointClass['credentials'], input: s.Schema<unknown>, output: Projection): EndpointClass => ({provider, bodyStatus, pageOrigin: origins[provider], origin, path, method, mode: 'fetch', credentials, redirect: 'error', cache: 'no-store', defaultBodyBytes: 2 * 1024 * 1024, maxBodyBytes: 2 * 1024 * 1024, timeoutMs: 20000, maxTimeoutMs: 30000, queryKeys: [], fixedQuery: {}, headers: {'accept': 'application/json', 'content-type': 'application/json'}, input, projection: output, identities: [], facts: ['http.status', 'response.json', 'document.same']});
export const pair = (provider: Provider, kind: PrivatePair['source']['kind'], id: string, paths: string[], maxBytes: number, endpoint: string, sinks: string[], required = true): PrivatePair => ({provider, source: {kind, id, paths, maxBytes}, sink: {endpoint, paths: sinks}, required, continuity: kind === 'captured-result' ? 'same-operation-document-capture' : 'same-document-before-after', fallback: 'none'});

export const factValues = ['absent', 'null', 'empty', 'string', 'number', 'boolean', 'object', 'array', 'other', 'true', 'false', 'equal', 'different', 'unchanged', 'changed', 'pending', 'complete', 'interactive', 'loading', 'sign-in', 'fallback', 'sign-out', 'none', 'conflict', 'password', 'challenge', 'denied', 'success', 'authenticated', 'remembered', 'unauthenticated', 'zero', 'unauthorized', 'unregistered', 'request-observed', 'accepted', 'credential-rejected', 'no-request-observed', 'akamai-replay', 'rhf-invalid', 'rhf-reset', 'submit-no-request', 'response-unfinished', 'combined', 'identifier-only', 'password-only', 'ambiguous', 'enabled', 'disabled', 'auth', 'guests', 'search', 'unsupported', 'callable', 'data', 'accessor', 'native-promise', 'fulfilled', 'rejected', 'receiver-before', 'method-before', 'call-before', 'descriptor-before', 'await', 'receiver-after', 'method-after', 'call-after', 'descriptor-after', 'valid', 'invalid', 'over-limit', 'error', 'user', 'app', 'tempLogin', 'continue', 'next', 'multiple', 'existing', 'ephemeral', 'callback-timeout', 'one', 'many', 'untrusted', 'notice', 'forms-none', 'forms-many', 'username-count', 'password-count', 'submit-count', 'detached', 'field-disabled', 'submit-disabled', 'action-foreign', 'target-foreign', 'read-failed', 'ready', 'rate-limited',
    // Marriott N1a sign-in form/notice/recorder, N1b account-auth observer and N1c MIME classes.
    'cannot-sign-in', 'access-denied', 'locked', 'validation', 'other-alert', 'value', 'inner-text', 'aria-label', 'text-content', 'get', 'post', 'dialog', 'same-origin', 'foreign', 'own', 'editable', 'readonly', 'prefilled', 'present', 'unknown', 'current-password', 'new-password', 'unspecified', 'filled', 'armed', 'recording', 'not-seen', 'trusted', 'synthetic', 'both', 'cancelled', 'not-cancelled', 'seen', 'same', 'replaced', 'userdetails', 'other-account-auth', 'fetch', 'xhr', 'navigation', 'response', 'network-error', 'timeout', 'observation-lost', '2xx', '3xx', '401', '403', '429', '4xx', '5xx', 'json', 'html', 'text', 'opaque', 'transformed', 'observed', 'yes', 'no', 'intact'] as const;
/** Value-free document facts available to every provider. Provider-restricted
 * facts are registered by their provider module. */
export const sharedProbeFacts = ['document.ready', 'document.same', 'page.refusal', 'page.challenge', 'page.password-visible', 'login.shape', 'login.submit', 'login.settled', 'app-shell.present', 'reference-page.present', 'native-config.kind'] as const;
export const sharedPositiveContextPredicates: Readonly<Record<typeof sharedAuthorityPredicates[number], string>> = {
    'top-frame': 'Frame zero only; window equals top; frame origin equals the registered provider origin.',
    'owned-current-document': 'Resolve operation-owned tab and exact document handles in the current epoch; href/route still agrees.',
    'visible-connected': 'Original node is connected, has layout rects and no hidden, inert, aria-hidden, display:none or visibility:hidden ancestor.',
};
export const mandatoryExclusionDefinitions: Readonly<Record<typeof exclusions[number], string>> = {
    'sensitive-control': 'Password/email/tel/textarea, sensitive names and autocomplete (username, password, OTP, payment/card, person/address); native query echo recipes are the only input-value exports.',
    'credential-form': 'Sensitive controls in actual associated forms (including form= outside ancestry) or referenced labels; never export credential values or actuate credential submission through public classes.',
    'account-profile': 'Private account/profile/member identity content or mutation controls. Fixed value-free account probes and the specifically registered public sign-in entry are separate authority.',
    'payment-booking': 'Payment/booking/guest-information/confirmation/receipt/checkout controls or private regions. Public cash/points rates, cancellation and tax labels alone are not private payment data.',
    'saved-history': 'Recent searches, browsing history, saved destinations/properties and account-personalized content.',
    'script-style-template': 'Script/style/template/noscript/iframe/SVG islands, hidden JSON, inline handlers, source markup and arbitrary attributes; only structuredAttributes projections are permitted.',
    'hidden-inert': 'Hidden/inert/aria-hidden descendants and ancestors, computed display/visibility, including hidden text reached by textContent or labels.',
    'foreign-frame': 'Any non-top or unregistered-origin context, including iframe and cross-origin labels/links.',
    'private-descendant': 'Recurse only through individually authorized descendants; reject a requested aggregate containing private content, never concatenate raw ancestor textContent.',
    'unbounded-ancestor': 'Over 64 ancestor levels, traversal/export budget exhaustion or unclassifiable context; report incomplete rather than assuming public.',
    'private-text': 'Reject secret-like token/credential/bearer/JWT/email/account-identifier text; account sources and paths are never public, even if text appears innocuous.',
};
export const schedulingDefaults = {ordinaryListenerSlots: 8, credentialLanes: 1, activeSiteSequences: 1, admission: 'fifo-per-site', exclusiveAuth: 'wait-for-all-same-site-leases', minimumReadIntervalMs: 250, throttleCooldownMs: 30000, maxThrottleCooldownMs: 120000, preemption: false} as const;
export const sharedFidelityLimits = {humanWaitMs: 900000} as const;

/** URL stay input used by registered URL transformation recipes. */
const iso = s.schema<string>(v => s.text(10, 10, /^\d{4}-\d\d-\d\d$/).check(v) && Number.isFinite(Date.parse(v)) && new Date(v).toISOString().slice(0, 10) === v);
export const urlStay = s.object({destination: s.publicText(120, 1), checkIn: iso, checkOut: iso, adults: s.integer(1, 3)});
export type UrlStay = s.Infer<typeof urlStay>;
export const normalizeUrlPlace = (v: string) => v.normalize('NFKC').replace(/(?:,|\s)\s*(?:United States|USA|US)\s*$/i, ', USA').replace(/[^\p{L}\p{N}]/gu, '').toLowerCase();
export interface ObservedUrlOf<Route extends string = string> {
    href: string; route: Route; origin: string; pathname: string; fragment: string;
    segments: {raw: string; key: string; value: string; public: boolean}[];
    public: {key: string; value: string}[];
}

/** Shapes provider modules register. Assemblers keep each table's literal types. */
export interface RouteRule {readonly provider: Provider; readonly path: string; readonly query: readonly string[]}
export interface SdkOperationRule {readonly provider: Provider; readonly recipe: string; readonly timeoutMs: number; readonly maxTimeoutMs: number; readonly identities: readonly string[]; readonly facts: readonly string[]; readonly publicPaths: readonly string[]; readonly continuity: string}
export interface EchoControlRule {readonly provider: Provider; readonly authority: string; readonly routes: readonly string[]; readonly identity: readonly string[]; readonly maxLength: number; readonly read: string}
export interface ContinuationRule {readonly source: string; readonly sink: string; readonly maxBytes: number; readonly uses: number; readonly sources: readonly string[]; readonly sinks: readonly string[]; readonly continuity: string}
export interface CredentialRecipeRule {readonly id: string; readonly routes: readonly string[]; readonly sequence: readonly string[]; readonly alternatives: readonly string[]; readonly expiry: string; readonly enableWaitMs: number}
export interface StructuredAttributeRule {readonly authority: string; readonly attribute: string; readonly maxBytes: number; readonly sources: readonly string[]; readonly exactKeys: readonly string[]; readonly projection: Projection; readonly facts: readonly string[]}
export interface ReacquisitionRule {readonly authority: string; readonly maxAncestorLevels: number; readonly maxWaitMs: number; readonly pollMs: number; readonly conditions: readonly string[]; readonly purpose: string; readonly returnsNewNodeHandle: boolean; readonly repeatsClick: boolean; readonly finalDeadlineReadMayReacquire: boolean}
export interface ProjectionPredicateRule {readonly paths: readonly string[]; readonly require: readonly string[]}
export type PublicValueRule = (path: readonly (string | number)[], value: unknown) => boolean;
/** Navigation recipe guards, checked by the worker before dispatch:
 * 'stay-transform' re-runs the source transform recipe on the original document URL
 * and requires the same href; 'redirect-input' requires the source's retained
 * request input to match; any other recipe requires the original node. */
export type UrlNavigationGuard = 'stay-transform' | 'redirect-input' | 'node';
export interface UrlRecipeRule {readonly provider: Provider; readonly routes?: readonly string[]; readonly route?: string; readonly source?: string; readonly input?: s.Schema<unknown>; readonly guard?: UrlNavigationGuard}
export interface UrlComparisonRule {readonly ignore: readonly string[]; readonly addedAfter: Readonly<Record<string, string>>}
/** url.observe sources other than the current document. 'captured-result' reads a
 * string at `path` of the same document's private capture from `endpoint`;
 * 'node-link' reads one url.link of the original node under `authority`. */
export type UrlObserveSourceRule = {readonly provider: Provider; readonly route: string} & (
    | {readonly kind: 'captured-result'; readonly endpoint: string; readonly path: readonly string[]; readonly retainInputOn2xx: boolean}
    | {readonly kind: 'node-link'; readonly authority: string});
/** Worker-side URL hooks. `parse` is the core observed-URL parser. */
export type UrlTransformHook = <U extends ObservedUrlOf>(source: U, input: UrlStay, parse: (route: U['route'], href: string) => U | null) => U | null;
export type RetainedInputGuard = (url: ObservedUrlOf, input: Record<string, unknown>) => boolean;
/** Worker handling of the values one captured-result private pair binds:
 * `allValues` binds every matched value as one list, otherwise the single value;
 * `guard` refuses the binding when it returns false. */
export interface PrivatePairValueRule {readonly allValues?: boolean; readonly guard?: (value: unknown) => boolean}
/** One browser-private pricing-cache selection per document, shared by `sinks`.
 * Scope is the JSON list of the `scope` input keys; keys in one `alternates` group
 * form one slot (the first non-nullish value, else null) and must agree when
 * more than one is present. */
export interface PricingCacheRule {
    readonly sinks: readonly string[]; readonly scope: readonly string[]; readonly alternates: readonly (readonly string[])[];
    readonly maxDispatches: number; readonly maxLifetimeMs: number;
}
/** Core helpers handed to projection hooks (registry modules import no primitives). */
export interface ProjectionHelpers {
    readonly own: (value: unknown, key: string | number) => unknown;
    readonly atPath: (value: unknown, path: readonly (string | number)[]) => unknown;
    readonly maxNodes: number;
    /** Throws the core 'incomplete' error. */
    readonly incomplete: () => never;
}
/** False skips the public leaf silently, as an unapproved path does. */
export type ProjectionGuard = (value: unknown, path: readonly (string | number)[], helpers: ProjectionHelpers) => boolean;
/** Facts appended after the capture's registered facts, from identity values. */
export type ProjectionFactHook = (capture: {readonly identities: ReadonlyMap<string, readonly unknown[]>; readonly before: unknown}, helpers: ProjectionHelpers) => readonly {readonly id: string; readonly value: string}[];
export interface ProviderWorkerRules {
    /** A public-root route where only publicRootSources and these navigation recipes may run. */
    readonly publicRoot: {readonly route: string; readonly navigationRecipes: readonly string[]} | null;
    /** By captured-result private pair ID. */
    readonly privatePairValues: Readonly<Record<string, PrivatePairValueRule>>;
    /** By endpoint ID: the request's original operation name. */
    readonly originalOperationNames: Readonly<Record<string, string>>;
    /** By sink endpoint ID. */
    readonly pricingCaches: Readonly<Record<string, PricingCacheRule>>;
    /** By capture source: public text paths canonicalized before privacy validation. */
    readonly canonicalTextPaths: Readonly<Record<string, readonly string[]>>;
    /** By capture source. */
    readonly projectionGuards: Readonly<Record<string, ProjectionGuard>>;
    /** By capture source. */
    readonly projectionFacts: Readonly<Record<string, ProjectionFactHook>>;
    /** B3-U (A2), by capture source: the only captures whose returned href may differ from the
     * binding's through read continuity, by their own method on their own route. Optional. */
    readonly readContinuitySources?: Readonly<Record<string, {readonly method: 'sdk.read' | 'fetch.read'; readonly route: string}>>;
}
export interface ProviderWireRules {
    /** Caller public context (document reads/actions and probe context) is accepted. */
    readonly publicContext: boolean;
    readonly destinationObserve: boolean;
    /** Probe facts that require a probe context; all others forbid one. */
    readonly contextProbeFacts: readonly string[];
    /** Cross-operation retained-resource purposes this provider owns. */
    readonly retainedPurposes: readonly string[];
}
export interface ProviderUrlRules {
    readonly observedRoutes: readonly string[];
    /** Observation-only alternate pathnames; they add no navigation authority. */
    readonly observationPaths: Readonly<Record<string, readonly string[]>>;
    readonly fragments: Readonly<Record<string, RegExp>>;
    readonly presentation: Readonly<Record<string, Readonly<Record<string, string>>>>;
    readonly comparisonRecipes: Readonly<Record<string, UrlRecipeRule>>;
    readonly comparisonRules: Readonly<Record<string, UrlComparisonRule>>;
    readonly transformRecipes: Readonly<Record<string, UrlRecipeRule>>;
    readonly navigationRecipes: Readonly<Record<string, UrlRecipeRule>>;
    readonly observeSources: Readonly<Record<string, UrlObserveSourceRule>>;
    /** By transform recipe ID. */
    readonly transforms: Readonly<Record<string, UrlTransformHook>>;
    /** By observe source ID, for 'redirect-input' navigation guards. */
    readonly retainedInputGuards: Readonly<Record<string, RetainedInputGuard>>;
    /** 2.7.1: own routes whose rejected continuity-read pairs carry the value-free
     * urlRefusalFacts diagnostic. Absent means none. */
    readonly refusalFactRoutes?: readonly string[];
}
export interface ProviderModule {
    readonly provider: Provider;
    /** Every origin this provider's registrations may fetch or navigate. */
    readonly fetchOrigins: readonly string[];
    readonly routes: Readonly<Record<string, RouteRule>>;
    readonly authorities: Readonly<Record<string, AuthorityClass>>;
    readonly predicates: Readonly<Record<string, string>>;
    readonly echoControls: Readonly<Record<string, EchoControlRule>>;
    readonly identityPaths: Readonly<Record<string, IdentityPath>>;
    readonly probeFacts: readonly string[];
    readonly sdkOperations: Readonly<Record<string, SdkOperationRule>>;
    readonly readDocuments: Readonly<Record<string, string>>;
    /** Additional complete documents accepted for an operation; never mixed. */
    readonly readDocumentAlternates: Readonly<Record<string, readonly string[]>>;
    readonly endpoints: Readonly<Record<string, EndpointClass>>;
    readonly configurationContinuations: Readonly<Record<string, ContinuationRule>>;
    readonly privatePairs: Readonly<Record<string, PrivatePair>>;
    readonly credentialRecipe: CredentialRecipeRule;
    readonly fidelityLimits: Readonly<Record<string, number>>;
    readonly structuredAttributes: Readonly<Record<string, StructuredAttributeRule>>;
    readonly readReacquisition: Readonly<Record<string, ReacquisitionRule>>;
    readonly publicRootSources: readonly string[];
    readonly requestMetadata: Readonly<Record<string, unknown>>;
    readonly publicValueRules: Readonly<Record<string, PublicValueRule>>;
    readonly projectionPredicates: Readonly<Record<string, readonly ProjectionPredicateRule[]>>;
    readonly wire: ProviderWireRules;
    readonly url: ProviderUrlRules;
    readonly worker: ProviderWorkerRules;
}
export type ProviderModules = {readonly [P in Provider]: ProviderModule & {readonly provider: P}};

/** A provider-scoped ID is the provider name followed by '.' or '-'. */
export const ownsId = (provider: Provider, id: string): boolean => id.startsWith(provider + '.') || id.startsWith(provider + '-');
const foreignOwner = (provider: Provider, id: string): Provider | undefined => providers.find(p => p !== provider && ownsId(p, id));
export class RegistryOwnershipError extends Error {
    constructor(readonly table: string, readonly provider: Provider, readonly id: string, readonly rule: string) { super(`${table}: ${provider} registration ${JSON.stringify(id)} violates ${rule}`); }
}
const fail = (table: string, provider: Provider, id: string, rule: string): never => { throw new RegistryOwnershipError(table, provider, id, rule); };
const reservedIds: ReadonlySet<string> = new Set(Object.getOwnPropertyNames(Object.prototype));

/** Merges one table from each provider, in the fixed provider order. IDs must be
 * disjoint, carry the owning provider's prefix (unless the table is unprefixed,
 * where another provider's prefix is still refused), never shadow a shared ID,
 * and any `provider` field must name the owner. */
export function assemble<H, I, M>(table: string, parts: {readonly hilton: H; readonly ihg: I; readonly marriott: M}, options: {prefixed?: boolean; shared?: readonly string[]} = {}): H & I & M {
    const result: Record<string, unknown> = {}, shared = new Set(options.shared ?? []);
    for (const provider of providers) {
        const part = parts[provider] as Record<string, unknown>;
        if (part === null || typeof part !== 'object' || ![Object.prototype, null].includes(Object.getPrototypeOf(part))) fail(table, provider, String(part), 'plain table');
        for (const [id, value] of Object.entries(part)) {
            // Object.prototype names (including __proto__) are never IDs: they would
            // alias inherited properties in lookups that are not own-property checks.
            if (reservedIds.has(id)) fail(table, provider, id, 'reserved ID');
            if (Object.hasOwn(result, id) || shared.has(id)) fail(table, provider, id, 'disjoint IDs');
            if (foreignOwner(provider, id)) fail(table, provider, id, 'provider prefix');
            if (options.prefixed !== false && !ownsId(provider, id)) fail(table, provider, id, 'provider prefix');
            if (value !== null && typeof value === 'object' && Object.hasOwn(value, 'provider') && (value as {provider: unknown}).provider !== provider) fail(table, provider, id, 'provider field');
            Object.defineProperty(result, id, {value, enumerable: true, writable: true, configurable: true});
        }
    }
    return result as H & I & M;
}
/** The array form of assemble(), for ID lists. */
export function assembleList<const H extends readonly string[], const I extends readonly string[], const M extends readonly string[]>(table: string, parts: {readonly hilton: H; readonly ihg: I; readonly marriott: M}, options: {prefixed?: boolean; shared?: readonly string[]} = {}): readonly [...H, ...I, ...M] {
    const keyed = (list: readonly string[]) => Object.fromEntries(list.map(id => [id, true]));
    for (const provider of providers) if (new Set(parts[provider]).size !== parts[provider].length) fail(table, provider, String(parts[provider].find((id, i) => parts[provider].indexOf(id) !== i)), 'disjoint IDs');
    assemble(table, {hilton: keyed(parts.hilton), ihg: keyed(parts.ihg), marriott: keyed(parts.marriott)}, options);
    return [...parts.hilton, ...parts.ihg, ...parts.marriott];
}

/** Cross-reference ownership: every route, origin, endpoint, identity, document
 * and recipe a provider module names must belong to that same provider. Runs once
 * per assembler at module load; any violation fails the registry closed. */
export function assertProviderOwnership(modules: ProviderModules): void {
    const fetchOrigins = new Map<string, Provider>(), restrictedFacts = new Map<string, Provider>();
    for (const provider of providers) for (const id of modules[provider].probeFacts) if (!restrictedFacts.has(id)) restrictedFacts.set(id, provider);
    for (const provider of providers) {
        const m = modules[provider], owned = (table: string, id: string, rule = 'owned reference') => { if (!ownsId(provider, id)) fail(table, provider, id, rule); };
        // Facts exported by an endpoint, SDK recipe or structured attribute may not be
        // another provider's restricted (possibly unprefixed) probe fact.
        for (const [table, rules] of [['endpoints', m.endpoints], ['sdkOperations', m.sdkOperations], ['structuredAttributes', m.structuredAttributes]] as const) for (const [id, rule] of Object.entries(rules)) for (const fact of rule.facts) {
            if (restrictedFacts.has(fact) && restrictedFacts.get(fact) !== provider) fail(table, provider, id, 'fact ownership');
        }
        for (const id of m.probeFacts) if (reservedIds.has(id)) fail('probeFacts', provider, id, 'reserved ID'); else if (restrictedFacts.get(id) !== provider) fail('probeFacts', provider, id, 'disjoint IDs');
        for (const [id, rule] of Object.entries(m.identityPaths)) if (rule.id !== id) fail('identityPaths', provider, id, 'embedded ID');
        const ownedRoute = (table: string, id: string) => { if (!Object.hasOwn(m.routes, id)) fail(table, provider, id, 'route ownership'); };
        if (m.provider !== provider) fail('module', provider, String(m.provider), 'provider field');
        if (!m.fetchOrigins.includes(origins[provider])) fail('fetchOrigins', provider, origins[provider], 'page origin ownership');
        for (const origin of m.fetchOrigins) {
            if (new URL(origin).origin !== origin || !origin.startsWith('https://')) fail('fetchOrigins', provider, origin, 'exact https origin');
            if (fetchOrigins.has(origin) || Object.values(origins).includes(origin as never) && origin !== origins[provider]) fail('fetchOrigins', provider, origin, 'origin ownership');
            fetchOrigins.set(origin, provider);
        }
        for (const [id, rule] of Object.entries(m.authorities)) {
            for (const route of rule.routes) ownedRoute('authorities', route);
            if (rule.reacquisition !== 'never') owned('authorities', rule.reacquisition);
            if (rule.predicates.some(p => !Object.hasOwn(m.predicates, p) && !(sharedAuthorityPredicates as readonly string[]).includes(p))) fail('authorities', provider, id, 'registered predicates');
            if (exclusions.some(e => !rule.exclusions.includes(e))) fail('authorities', provider, id, 'mandatory exclusions');
        }
        for (const id of Object.keys(m.predicates)) if (Object.hasOwn(sharedPositiveContextPredicates, id)) fail('predicates', provider, id, 'disjoint IDs');
        for (const [id, rule] of Object.entries(m.echoControls)) { owned('echoControls', rule.authority); if (!Object.hasOwn(m.authorities, rule.authority)) fail('echoControls', provider, id, 'authority ownership'); for (const route of rule.routes) ownedRoute('echoControls', route); }
        for (const rule of Object.values(m.identityPaths)) for (const source of rule.source.split('|')) owned('identityPaths', source);
        for (const rule of Object.values(m.sdkOperations)) for (const id of rule.identities) if (!Object.hasOwn(m.identityPaths, id)) fail('sdkOperations', provider, id, 'identity ownership');
        for (const id of Object.keys(m.readDocumentAlternates)) if (!Object.hasOwn(m.readDocuments, id)) fail('readDocumentAlternates', provider, id, 'document ownership');
        for (const [id, rule] of Object.entries(m.endpoints)) {
            if (rule.pageOrigin !== origins[provider]) fail('endpoints', provider, id, 'page origin ownership');
            if (!m.fetchOrigins.includes(rule.origin)) fail('endpoints', provider, id, 'origin ownership');
            if (rule.graph !== undefined && !Object.hasOwn(m.readDocuments, rule.graph)) fail('endpoints', provider, id, 'document ownership');
            for (const identity of rule.identities) if (!Object.hasOwn(m.identityPaths, identity)) fail('endpoints', provider, identity, 'identity ownership');
        }
        for (const [id, rule] of Object.entries(m.configurationContinuations)) for (const end of [rule.source, rule.sink]) if (!Object.hasOwn(m.endpoints, end)) fail('configurationContinuations', provider, id, 'endpoint ownership');
        for (const [id, rule] of Object.entries(m.privatePairs)) {
            if (!Object.hasOwn(m.endpoints, rule.sink.endpoint)) fail('privatePairs', provider, id, 'endpoint ownership');
            if (rule.source.kind === 'captured-result') for (const source of rule.source.id.split('|')) owned('privatePairs', source);
        }
        owned('credentialRecipe', m.credentialRecipe.id);
        for (const route of m.credentialRecipe.routes) ownedRoute('credentialRecipe', route);
        for (const id of Object.keys(m.fidelityLimits)) if (!id.startsWith(provider)) fail('fidelityLimits', provider, id, 'provider prefix');
        for (const [id, rule] of Object.entries(m.structuredAttributes)) if (!Object.hasOwn(m.authorities, rule.authority)) fail('structuredAttributes', provider, id, 'authority ownership');
        for (const [id, rule] of Object.entries(m.readReacquisition)) if (!Object.hasOwn(m.authorities, rule.authority)) fail('readReacquisition', provider, id, 'authority ownership');
        for (const id of m.publicRootSources) if (!Object.hasOwn(m.endpoints, id) && !Object.hasOwn(m.sdkOperations, id)) fail('publicRootSources', provider, id, 'source ownership');
        for (const id of Object.keys(m.publicValueRules)) owned('publicValueRules', id);
        for (const id of Object.keys(m.projectionPredicates)) owned('projectionPredicates', id);
        for (const value of JSON.stringify(m.requestMetadata).match(/https:\/\/[^"]*/g) ?? []) if (!m.fetchOrigins.includes(new URL(value).origin)) fail('requestMetadata', provider, value, 'origin ownership');
        for (const id of m.wire.contextProbeFacts) if (!m.probeFacts.includes(id)) fail('wire', provider, id, 'probe fact ownership');
        for (const id of m.wire.retainedPurposes) owned('wire', id);
        if (m.wire.contextProbeFacts.length && !m.wire.publicContext) fail('wire', provider, m.wire.contextProbeFacts[0]!, 'public context');
        const url = m.url;
        for (const route of [...url.observedRoutes, ...Object.keys(url.observationPaths), ...Object.keys(url.fragments), ...Object.keys(url.presentation), ...(url.refusalFactRoutes ?? [])]) ownedRoute('url', route);
        for (const [table, recipes] of [['comparisonRecipes', url.comparisonRecipes], ['transformRecipes', url.transformRecipes], ['navigationRecipes', url.navigationRecipes]] as const) for (const [id, rule] of Object.entries(recipes)) {
            for (const route of [...(rule.routes ?? []), ...(rule.route === undefined ? [] : [rule.route])]) ownedRoute(table, route);
            if (rule.source !== undefined && rule.source !== 'current-document') owned(table, rule.source, 'source ownership');
            if (table === 'comparisonRecipes' && !Object.hasOwn(url.comparisonRules, id)) fail(table, provider, id, 'comparison rule');
        }
        for (const id of Object.keys(url.comparisonRules)) if (!Object.hasOwn(url.comparisonRecipes, id)) fail('comparisonRules', provider, id, 'comparison recipe');
        for (const [id, rule] of Object.entries(url.observeSources)) { ownedRoute('observeSources', rule.route); if (rule.provider !== provider) fail('observeSources', provider, id, 'provider field'); }
    }
    for (const provider of providers) {
        const m = modules[provider];
        // Nested IDs: no string anywhere in a module (keys or values, at any depth)
        // may carry another provider's ID prefix or name another provider's origin.
        const foreignOrigins = providers.filter(p => p !== provider).flatMap(p => [origins[p], ...modules[p].fetchOrigins]);
        const seen = new Set<object>();
        const walk = (value: unknown, at: string): void => {
            if (typeof value === 'string') {
                if (foreignOwner(provider, value)) fail('nested ' + at, provider, value, 'foreign ID');
                if (foreignOrigins.some(origin => value.includes(origin))) fail('nested ' + at, provider, value, 'origin ownership');
                return;
            }
            if (value === null || typeof value !== 'object' || value instanceof RegExp || seen.has(value)) return;
            seen.add(value);
            for (const [key, child] of Object.entries(value)) { walk(key, at + '.' + key); walk(child, at + '.' + key); }
        };
        walk(m, provider);
    }
}
