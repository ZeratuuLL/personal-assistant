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
import {assemble, assembleList, assertProviderOwnership, sharedFidelityLimits, sharedPositiveContextPredicates, sharedProbeFacts, type ProviderModules, type PublicValueRule} from './registry/shared.js';
import {hilton} from './registry/hilton.js';
import {ihg} from './registry/ihg.js';
import {marriott} from './registry/marriott.js';
export {factValues, mandatoryExclusionDefinitions, schedulingDefaults} from './registry/shared.js';
export {pricingCache as hiltonPricingCache, originalOperationNames as hiltonOriginalOperationNames} from './registry/hilton.js';
export {loginShapeFields as marriottLoginShapeFields} from './registry/marriott.js';

const modules = {hilton, ihg, marriott} as const satisfies ProviderModules;
assertProviderOwnership(modules);
const tables = <K extends keyof ProviderModules[Provider]>(key: K) => ({hilton: hilton[key], ihg: ihg[key], marriott: marriott[key]}) as {hilton: typeof hilton[K]; ihg: typeof ihg[K]; marriott: typeof marriott[K]};

export const registryVersion = 1 as const;
export const fixedExtensionPages = ['staging', 'consent', 'sign-in', 'update'] as const;
export const routeClasses = assemble('routeClasses', tables('routes'));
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
    if (source === 'ihg.redirect' && path.join('.') === 'redirectURL') return typeof value === 'string' && routeAllowed('ihg.search', value);
    if (source === 'marriott.catalog' && path.join('.') === 'href') return typeof value === 'string' && routeAllowed('marriott.availability-calendar', value);
    const rule = Object.hasOwn(publicValueRules, source) ? publicValueRules[source] : undefined;
    return rule ? rule(path, value) : true;
}
/** These source predicates are evaluated on the one private captured response,
 * before projection. The CLI may request fewer paths, never waive a predicate. */
export const projectionPredicates = assemble('projectionPredicates', tables('projectionPredicates'));

/** Provider-scoped wire rules consumed by contract.ts as data lookups, so a
 * provider's restrictions never require provider literals in the contract. */
const owners = (table: string, select: (provider: Provider) => readonly string[], shared: readonly string[] = []): Readonly<Record<string, Provider>> => {
    const list = assembleList(table, {hilton: select('hilton'), ihg: select('ihg'), marriott: select('marriott')}, {prefixed: false, shared});
    return Object.fromEntries(list.map(id => [id, providers.find(p => select(p).includes(id))!]));
};
export const wireOwnership = {
    probeFacts: owners('probeFacts', p => modules[p].probeFacts, sharedProbeFacts),
    contextProbeFacts: providers.flatMap((p): readonly string[] => modules[p].wire.contextProbeFacts),
    retainedPurposes: owners('retainedPurposes', p => modules[p].wire.retainedPurposes),
    publicContext: providers.filter(p => modules[p].wire.publicContext) as readonly Provider[],
    destinationObserve: providers.filter(p => modules[p].wire.destinationObserve) as readonly Provider[],
} as const;
