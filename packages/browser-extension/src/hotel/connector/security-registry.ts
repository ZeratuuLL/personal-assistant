/** Connector-owned authority for Hotels 1.0. No imports from provider execution.
 * Changing a parser/selector within these classes is CLI-only. Expanding any
 * class, private pair, projection, endpoint or SDK recipe requires a release.
 *
 * Core assembler: provider registrations live in registry/<provider>.ts and are
 * merged here under the ownership rules in registry/shared.ts (disjoint IDs,
 * provider prefixes, route/origin/endpoint ownership). Exports are stable.
 */
import * as s from './schema.js';
import {origins, providers, type PrivatePair, type Provider} from './policy-schema.js';
import {assemble, assembleList, assertProviderOwnership, sharedFidelityLimits, sharedPositiveContextPredicates, sharedProbeFacts, type PricingCacheRule, type PrivatePairValueRule, type ProjectionFactHook, type ProjectionGuard, type ProviderModules, type PublicValueRule} from './registry/shared.js';
import {hilton} from './registry/hilton.js';
import {ihg} from './registry/ihg.js';
import {marriott} from './registry/marriott.js';
export {factValues, mandatoryExclusionDefinitions, schedulingDefaults} from './registry/shared.js';
export {pricingCache as hiltonPricingCache, originalOperationNames as hiltonOriginalOperationNames} from './registry/hilton.js';
export {loginShapeFields as marriottLoginShapeFields} from './registry/marriott.js';
import {signInLandings as marriottSignInLandings} from './registry/marriott.js';

const modules = {hilton, ihg, marriott} as const satisfies ProviderModules;
assertProviderOwnership(modules);
const tables = <K extends keyof ProviderModules[Provider]>(key: K) => ({hilton: hilton[key], ihg: ihg[key], marriott: marriott[key]}) as {hilton: typeof hilton[K]; ihg: typeof ihg[K]; marriott: typeof marriott[K]};

export const registryVersion = 1 as const;
export const fixedExtensionPages = ['staging', 'consent', 'sign-in', 'update'] as const;
export const routeClasses = assemble('routeClasses', tables('routes'));
/** Human sign-in wait completion only (never a route, pin or navigation target). */
export const signInLandings: Readonly<Record<Provider, readonly string[]>> = {hilton: [], ihg: [], marriott: marriottSignInLandings};
export function signInLanding(provider: Provider, href: string): boolean {
    try { const u = new URL(href); return u.origin === origins[provider] && !u.username && !u.password && !u.search && !u.hash && signInLandings[provider].some(path => new RegExp(path).test(u.pathname)); } catch { return false; }
}
export type RouteClass = keyof typeof routeClasses;
export function routeAllowed(route: RouteClass, href: string): boolean {
    try { const rule = routeClasses[route], u = new URL(href); return href.length <= 8192 && u.origin === origins[rule.provider] && !u.username && !u.password && !href.includes('#') && new RegExp(rule.path).test(u.pathname) && [...u.searchParams].every(([k, v]) => (rule.query as readonly string[]).includes(k) && u.searchParams.getAll(k).length === 1 && s.publicText(512).check(v)); } catch { return false; }
}
export const authorities = assemble('authorities', tables('authorities'));
export type AuthorityId = keyof typeof authorities;
// Echo reads are allowed even when the connector did not write the control.
// A write invalidates independent echo authority for that exact document/control.
export const echoControls = assemble('echoControls', tables('echoControls'));
export const identityPaths = assemble('identityPaths', tables('identityPaths'));
export const probeFacts = [...sharedProbeFacts, ...assembleList('probeFacts', tables('probeFacts'), {prefixed: false, shared: sharedProbeFacts})] as const;
export const sdkOperations = assemble('sdkOperations', tables('sdkOperations'));
export type SdkOperation = keyof typeof sdkOperations;
export const endpoints = assemble('endpoints', tables('endpoints'));
export type EndpointId = keyof typeof endpoints;
export const configurationContinuations = assemble('configurationContinuations', tables('configurationContinuations'));
export const privatePairs: Readonly<Record<string, PrivatePair>> = assemble('privatePairs', tables('privatePairs'));
export const credentialRecipes = {hilton: hilton.credentialRecipe, ihg: ihg.credentialRecipe, marriott: marriott.credentialRecipe} as const;
export const fidelityLimits = {...assemble('fidelityLimits', tables('fidelityLimits'), {prefixed: false, shared: Object.keys(sharedFidelityLimits)}), ...sharedFidelityLimits} as const;

/** Explicit structured attribute projection; the raw JSON attribute is never
 * exportable. Key-set/shape facts let the CLI retain its strict data contract. */
export const structuredAttributes = assemble('structuredAttributes', tables('structuredAttributes'));
export const registeredFactIds = [...new Set<string>([...probeFacts, ...Object.values(sdkOperations).flatMap(v => [...v.facts]), ...Object.values(endpoints).flatMap(v => [...v.facts]), ...Object.values(structuredAttributes).flatMap(v => [...v.facts])])];

/** Built-in predicate semantics for N3. These are connector-owned definitions,
 * not caller-supplied predicates. Selector hints may further restrict a class.
 * All associated labels/forms and ancestors count toward the traversal budget.
 */
export const positiveContextPredicates: Readonly<Record<string, string>> = {...sharedPositiveContextPredicates, ...assemble('predicates', tables('predicates'), {prefixed: false, shared: Object.keys(sharedPositiveContextPredicates)})};
export const readReacquisition = assemble('readReacquisition', tables('readReacquisition'));
export const publicRootSources = assembleList('publicRootSources', tables('publicRootSources'));

/** Only these browser-private request metadata bindings can supplement the
 * schema-validated public inputs. No caller headers/cookies/referrer/URLs. */
export const requestMetadata = {hilton: hilton.requestMetadata, ihg: ihg.requestMetadata, marriott: marriott.requestMetadata} as const;

/** Additional public-value guards; source/path approval alone never approves an
 * arbitrary returned URL. N3 also applies the mandatory private-text exclusion.
 * Provider modules register guards per source; unregistered sources add none. */
const publicValueRules: Readonly<Record<string, PublicValueRule>> = assemble('publicValueRules', tables('publicValueRules'));
export function publicValueAllowed(source: string, path: readonly (string | number)[], value: unknown): boolean {
    const rule = Object.hasOwn(publicValueRules, source) ? publicValueRules[source] : undefined;
    return rule ? rule(path, value) : true;
}
/** These source predicates are evaluated on the one private captured response,
 * before projection. The CLI may request fewer paths, never waive a predicate. */
export const projectionPredicates = assemble('projectionPredicates', tables('projectionPredicates'));

/** Provider-scoped wire rules consumed by contract.ts as data lookups, so a
 * provider's restrictions never require provider literals in the contract. */
const owners = (table: string, select: (provider: Provider) => readonly string[], shared: readonly string[] = []): Readonly<Record<string, Provider>> => {
    const list = assembleList(table, Object.fromEntries(providers.map(p => [p, select(p)])) as Record<Provider, readonly string[]>, {prefixed: false, shared});
    return Object.fromEntries(list.map(id => [id, providers.find(p => select(p).includes(id))!]));
};
export const wireOwnership = {
    probeFacts: owners('probeFacts', p => modules[p].probeFacts, sharedProbeFacts),
    contextProbeFacts: providers.flatMap((p): readonly string[] => modules[p].wire.contextProbeFacts),
    retainedPurposes: owners('retainedPurposes', p => modules[p].wire.retainedPurposes),
    publicContext: providers.filter(p => modules[p].wire.publicContext) as readonly Provider[],
    destinationObserve: providers.filter(p => modules[p].wire.destinationObserve) as readonly Provider[],
} as const;

/** Worker-side provider rules consumed by the primitives as lookups, so the
 * executor and projection name no provider. Each table is keyed by a
 * registration the same provider module owns. */
const workerTables = <K extends Exclude<keyof ProviderModules[Provider]['worker'], 'readContinuitySources'>>(key: K) => ({hilton: hilton.worker[key], ihg: ihg.worker[key], marriott: marriott.worker[key]}) as {hilton: typeof hilton.worker[K]; ihg: typeof ihg.worker[K]; marriott: typeof marriott.worker[K]};
const workerReference = (table: string, provider: Provider, id: string, registered: boolean) => { if (!registered) throw new Error(`worker.${table}: ${provider} registration ${JSON.stringify(id)} names no registration of its module`); };
for (const provider of providers) {
    const m: ProviderModules[Provider] = modules[provider], w = m.worker, sources = {...m.endpoints, ...m.sdkOperations};
    if (w.publicRoot) {
        workerReference('publicRoot', provider, w.publicRoot.route, Object.hasOwn(m.routes, w.publicRoot.route));
        for (const id of w.publicRoot.navigationRecipes) workerReference('publicRoot', provider, id, Object.hasOwn(m.url.navigationRecipes, id));
    }
    for (const id of Object.keys(w.privatePairValues)) workerReference('privatePairValues', provider, id, Object.hasOwn(m.privatePairs, id) && m.privatePairs[id]!.source.kind === 'captured-result');
    for (const id of Object.keys(w.originalOperationNames)) workerReference('originalOperationNames', provider, id, Object.hasOwn(m.endpoints, id));
    for (const [id, rule] of Object.entries(w.pricingCaches)) {
        workerReference('pricingCaches', provider, id, Object.hasOwn(m.endpoints, id) && rule.sinks.includes(id));
        // Every sink is an own registered endpoint carrying this same rule.
        for (const sink of rule.sinks) workerReference('pricingCaches', provider, sink, Object.hasOwn(m.endpoints, sink) && Object.hasOwn(w.pricingCaches, sink) && w.pricingCaches[sink] === rule);
        // Alternate groups name only scope keys, at least two each, and no key twice.
        const grouped = rule.alternates.flat();
        for (const key of grouped) workerReference('pricingCaches', provider, key, rule.scope.includes(key) && grouped.indexOf(key) === grouped.lastIndexOf(key));
        for (const group of rule.alternates) workerReference('pricingCaches', provider, group.join('|'), group.length >= 2);
    }
    for (const table of ['canonicalTextPaths', 'projectionGuards', 'projectionFacts'] as const) for (const id of Object.keys(w[table])) workerReference(table, provider, id, Object.hasOwn(sources, id));
    // Each read-continuity source is an own registration of its method's kind, on an own route.
    for (const [id, rule] of Object.entries(w.readContinuitySources ?? {})) workerReference('readContinuitySources', provider, id, Object.hasOwn(rule.method === 'sdk.read' ? m.sdkOperations : m.endpoints, id) && Object.hasOwn(m.routes, rule.route));
}
/** Public-root routes: there only publicRootSources and the listed navigation recipes run. */
export const publicRoots: readonly {readonly provider: Provider; readonly route: RouteClass; readonly navigationRecipes: readonly string[]}[] = providers.flatMap(provider => {
    const root = modules[provider].worker.publicRoot;
    return root ? [{provider, route: root.route as RouteClass, navigationRecipes: root.navigationRecipes}] : [];
});
export const privatePairValues: Readonly<Record<string, PrivatePairValueRule>> = assemble('privatePairValues', workerTables('privatePairValues'));
export const originalOperationNames: Readonly<Record<string, string>> = assemble('originalOperationNames', workerTables('originalOperationNames'));
export const pricingCaches: Readonly<Record<string, PricingCacheRule>> = assemble('pricingCaches', workerTables('pricingCaches'));
export const canonicalTextPaths: Readonly<Record<string, readonly string[]>> = assemble('canonicalTextPaths', workerTables('canonicalTextPaths'));
export const projectionGuards: Readonly<Record<string, ProjectionGuard>> = assemble('projectionGuards', workerTables('projectionGuards'));
export const projectionFacts: Readonly<Record<string, ProjectionFactHook>> = assemble('projectionFacts', workerTables('projectionFacts'));
const continuityTable = (provider: Provider) => (modules[provider] as ProviderModules[Provider]).worker.readContinuitySources ?? {};
/** B3-U (A2): by capture source, the only captures retained across a read-continuity href move. */
export const readContinuitySources: NonNullable<ProviderModules[Provider]['worker']['readContinuitySources']> = assemble('readContinuitySources', Object.fromEntries(providers.map(p => [p, continuityTable(p)])) as {[P in Provider]: ReturnType<typeof continuityTable>});
