/** Clause 4a. These functions accept browser-private observations, never caller
 * navigation strings. Keep routeAllowed strict for constructed URLs and fetch.
 *
 * Core assembler: observed routes, presentation keys, fragments and URL recipes
 * are registered per provider in registry/<provider>.ts; IDs are disjoint and
 * every route a recipe names belongs to the recipe's provider. */
import {origins, providers} from './policy-schema.js';
import {authorities, endpoints, routeAllowed, routeClasses, type RouteClass} from './security-registry.js';
import {assemble, assembleList, type ObservedUrlOf, type ProviderUrlRules, type RetainedInputGuard, type UrlComparisonRule, type UrlObserveSourceRule, type UrlStay, type UrlTransformHook} from './registry/shared.js';
import {hilton} from './registry/hilton.js';
import {ihg, redirectMatches} from './registry/ihg.js';
import {marriott, transformStay} from './registry/marriott.js';
import * as s from '../../../../browser-extension/src/hotel/connector/schema.js';
export {urlStay, normalizeUrlPlace, type UrlStay} from './registry/shared.js';

const modules = {hilton, ihg, marriott} as const;
const tables = <K extends keyof typeof hilton.url>(key: K) => ({hilton: hilton.url[key], ihg: ihg.url[key], marriott: marriott.url[key]}) as {hilton: typeof hilton.url[K]; ihg: typeof ihg.url[K]; marriott: typeof marriott.url[K]};
const observedRoutes: readonly string[] = providers.flatMap(p => modules[p].url.observedRoutes);
const observationPaths: Readonly<Record<string, readonly string[]>> = assemble('observationPaths', tables('observationPaths'));
const fragments: Readonly<Record<string, RegExp>> = assemble('fragments', tables('fragments'));
/** Fixed presentation values a provider adds to an observed route. */
export const urlPresentation: Partial<Record<RouteClass, Readonly<Record<string, string>>>> = assemble('presentation', tables('presentation'));
const presentation = urlPresentation;
export interface ObservedUrl extends ObservedUrlOf<RouteClass> {}
export function parseObservedUrl(route: RouteClass, href: string): ObservedUrl | null {
    try {
        if (!href || href.length > 8192 || /[\x00-\x20\x7f]/.test(href)) return null;
        decodeURIComponent(href); // Reject malformed percent/UTF-8, including opaque segments.
        const u = new URL(href), rule = routeClasses[route], hashAt = href.indexOf('#');
        // Registered observation-only pathnames: routeAllowed and navigation stay unchanged.
        const locationSearch = Object.hasOwn(observationPaths, route) && observationPaths[route]!.includes(u.pathname);
        const fragment = Object.hasOwn(fragments, route) ? fragments[route] : undefined;
        if (hashAt !== -1 && (!fragment || !fragment.test(href.slice(hashAt)))) return null;
        if (!rule || u.origin !== origins[rule.provider] || u.username || u.password || !new RegExp(rule.path).test(u.pathname) && !locationSearch) return null;
        if (!observedRoutes.includes(route) && !locationSearch && !routeAllowed(route, href)) return null;
        if(locationSearch&&u.search)return null;
        const rawQuery = href.split('#', 1)[0]!.split('?').slice(1).join('?');
        const rawSegments = rawQuery ? rawQuery.split('&') : [];
        if (rawSegments.length > 128) return null;
        const seen = new Set<string>(), pub: ObservedUrl['public'] = [], segments: ObservedUrl['segments'] = [];
        for (const raw of rawSegments) {
            const index = raw.indexOf('='), decode = (v: string) => decodeURIComponent(v.replace(/\+/g, ' '));
            const key = decode(index < 0 ? raw : raw.slice(0, index)), value = decode(index < 0 ? '' : raw.slice(index + 1));
            const registered = (rule.query as readonly string[]).includes(key) || Object.hasOwn(presentation[route] ?? {}, key);
            if (registered) {
                if (seen.has(key) || !s.publicText(512).check(value)) return null;
                if (Object.hasOwn(presentation[route] ?? {}, key) && presentation[route]![key] !== value) return null;
                seen.add(key); pub.push({key, value});
            }
            segments.push({raw, key, value, public: registered});
        }
        return {href, route, origin: u.origin, pathname: u.pathname, fragment: u.hash, segments, public: pub};
    } catch { return null; }
}
export function observedRoute(href: string, provider: keyof typeof origins): RouteClass | null {
    return (Object.keys(routeClasses) as RouteClass[]).find(route => routeClasses[route].provider === provider && parseObservedUrl(route, href)) ?? null;
}
/** Generic URL bounds only: length, encoded bytes, controls, percent/UTF-8 encoding, query
 * entries, no userinfo. No query key, value or fragment rule. */
function boundedUrl(href: unknown): URL | null {
    try {
        if (typeof href !== 'string' || !href || href.length > 8192 || new TextEncoder().encode(href).length > 32768 || /[\x00-\x20\x7f]/.test(href)) return null;
        decodeURIComponent(href);
        const u = new URL(href), rawQuery = href.split('#', 1)[0]!.split('?').slice(1).join('?');
        if (u.username || u.password || rawQuery && rawQuery.split('&').length > 128) return null;
        return u;
    } catch { return null; }
}
const pathMatches = (route: RouteClass, u: URL): boolean => {
    const rule = routeClasses[route];
    return !!rule && u.origin === origins[rule.provider] && (new RegExp(rule.path).test(u.pathname) || Object.hasOwn(observationPaths, route) && observationPaths[route]!.includes(u.pathname));
};
/** Same-document continuity: `href` is at `route`'s exact origin, its path still matches the
 * route's registered path pattern, and it passes only the generic bounds. Query keys, values and
 * fragments do not matter: the page may rewrite its own URL in place and the harness verifies
 * the stay. Grants no navigation, opening or observation authority. */
export function onRoutePath(route: RouteClass, href: string): boolean {
    const u = boundedUrl(href);
    return !!u && pathMatches(route, u);
}
/** The first registered route of `provider` whose path `href` matches under the generic bounds. */
export function pathRoute(href: string, provider: keyof typeof origins): RouteClass | null {
    const u = boundedUrl(href);
    return u ? (Object.keys(routeClasses) as RouteClass[]).find(route => routeClasses[route].provider === provider && pathMatches(route, u)) ?? null : null;
}
/** Value-free channel facts of a refused same-document URL pair: never a URL or value. Key
 * names are listed only when they match keyName (at most 16 each); the counts are complete. */
export interface UrlChannelFacts {originSame: boolean; pathSame: boolean; routeBefore: string; routeAfter: string; fragmentBefore: boolean; fragmentAfter: boolean; keysAdded: string[]; keysRemoved: string[]; keysAddedCount: number; keysRemovedCount: number}
export const urlChannelKeyName = /^[A-Za-z0-9_.-]{1,40}$/;
export function urlChannelFacts(beforeHref: string, afterHref: string, provider: keyof typeof origins, routeBefore?: RouteClass | null): UrlChannelFacts {
    const parse = (href: string) => {
        try {
            if (typeof href !== 'string' || href.length > 8192) return null;
            const u = new URL(href), query = href.split('#', 1)[0]!.split('?').slice(1).join('?'), keys = new Set<string>();
            for (const segment of query ? query.split('&').slice(0, 128) : []) {
                const at = segment.indexOf('='), raw = at < 0 ? segment : segment.slice(0, at);
                let key: string; try { key = decodeURIComponent(raw.replace(/\+/g, ' ')); } catch { key = '\u0000' + raw; }
                keys.add(key);
            }
            return {origin: u.origin, pathname: u.pathname, fragment: href.includes('#'), keys};
        } catch { return null; }
    };
    const a = parse(beforeHref), b = parse(afterHref);
    const added = a && b ? [...b.keys].filter(k => !a.keys.has(k)) : [], removed = a && b ? [...a.keys].filter(k => !b.keys.has(k)) : [];
    const names = (keys: string[]) => keys.filter(k => urlChannelKeyName.test(k)).slice(0, 16);
    return {originSame: !!a && !!b && a.origin === b.origin, pathSame: !!a && !!b && a.origin === b.origin && a.pathname === b.pathname,
        routeBefore: routeBefore ?? pathRoute(beforeHref, provider) ?? 'none', routeAfter: pathRoute(afterHref, provider) ?? 'none',
        fragmentBefore: !!a?.fragment, fragmentAfter: !!b?.fragment, keysAdded: names(added), keysRemoved: names(removed), keysAddedCount: added.length, keysRemovedCount: removed.length};
}
/** 2.10.1c (contract 4c), private: whether a browser-observed `href` is a safely parsed URL
 * at `provider`'s exact permitted origin whose path lies outside every registered navigation
 * and observation path of that provider. It applies the same overall bounds as
 * parseObservedUrl (length, encoded bytes, controls, percent/UTF-8 encoding, query entries)
 * and refuses userinfo. A registered path whose query, fragment or encoding is rejected is
 * NOT unregistered: it remains the existing refusal. Grants no route, read or action. */
export function unregisteredPath(href: string, provider: keyof typeof origins): boolean {
    try {
        if (!href || href.length > 8192 || new TextEncoder().encode(href).length > 32768 || /[\x00-\x20\x7f]/.test(href)) return false;
        decodeURIComponent(href);
        const u = new URL(href);
        if (u.origin !== origins[provider] || u.username || u.password) return false;
        const rawQuery = href.split('#', 1)[0]!.split('?').slice(1).join('?');
        if (rawQuery && rawQuery.split('&').length > 128) return false;
        // Both the encoded and the decoded path: a percent-encoded registered path stays registered.
        const paths = [u.pathname, decodeURIComponent(u.pathname)];
        return !(Object.keys(routeClasses) as RouteClass[]).some(route => routeClasses[route].provider === provider && paths.some(path =>
            new RegExp(routeClasses[route].path).test(path) || Object.hasOwn(observationPaths, route) && observationPaths[route]!.includes(path)));
    } catch { return false; }
}
/** Hotels 1.0 any-page channel: whether `href` is an https URL at `provider`'s exact registered
 * origin under the generic bounds (length, encoded bytes, controls, percent/UTF-8 encoding,
 * query entries, no userinfo). Any path, query or fragment. Never an authority, recipe or credential grant. */
export function originHref(href: unknown, provider: keyof typeof origins): href is string {
    const u = boundedUrl(href);
    return !!u && u.protocol === 'https:' && u.origin === origins[provider];
}
/** A URL observation of a document on an unregistered path of its provider origin: route
 * null, every query segment public (the harness interprets them). Null outside originHref. */
export interface OriginUrl extends Omit<ObservedUrl, 'route'> {route: RouteClass | null}
export function parseOriginUrl(href: string, provider: keyof typeof origins): OriginUrl | null {
    if (!originHref(href, provider)) return null;
    try {
        const u = new URL(href), rawQuery = href.split('#', 1)[0]!.split('?').slice(1).join('?');
        const decode = (v: string) => decodeURIComponent(v.replace(/\+/g, ' '));
        const segments = (rawQuery ? rawQuery.split('&') : []).map(raw => {
            const at = raw.indexOf('='), key = decode(at < 0 ? raw : raw.slice(0, at)), value = decode(at < 0 ? '' : raw.slice(at + 1));
            return {raw, key, value, public: true};
        });
        return {href, route: null, origin: u.origin, pathname: u.pathname, fragment: u.hash, segments, public: segments.map(({key, value}) => ({key, value}))};
    } catch { return null; }
}
export const urlComparisonRecipes = assemble('urlComparisonRecipes', tables('comparisonRecipes'));
export type UrlComparisonRecipe = keyof typeof urlComparisonRecipes;
const comparisonRules: Readonly<Record<string, UrlComparisonRule>> = assemble('urlComparisonRules', tables('comparisonRules'));
for (const [id, recipe] of Object.entries(urlComparisonRecipes)) for (const route of recipe.routes) {
    if (Object.entries(urlComparisonRecipes).some(([other, r]) => other !== id && (r.routes as readonly string[]).includes(route))) throw new Error(`urlComparisonRecipes: route ${route} has more than one recipe`);
}
export function equivalentObservedUrls(beforeHref: string, afterHref: string, route: RouteClass): boolean {
    const before = parseObservedUrl(route, beforeHref), after = parseObservedUrl(route, afterHref);
    if (!before || !after) return false;
    if (beforeHref === afterHref) return true;
    // One route regex does not prove one path: origin and path must be identical.
    if (before.origin !== after.origin || before.pathname !== after.pathname) return false;
    const recipe = Object.entries(urlComparisonRecipes).find(([, r]) => (r.routes as readonly string[]).includes(route));
    if (!recipe) return false;
    const values = (url: ObservedUrl) => {
        const result = new Map<string, string[]>();
        for (const {key, value} of url.segments) { const vs = result.get(key) ?? []; vs.push(value); result.set(key, vs); }
        return result;
    };
    const a = values(before), b = values(after), rule = comparisonRules[recipe[0]]!;
    for (const key of rule.ignore) { a.delete(key); b.delete(key); }
    for (const [key, value] of Object.entries(rule.addedAfter)) if (!a.has(key) && b.get(key)?.[0] === value) b.delete(key);
    // 2.7.2: IHG's page adds its own unregistered keys; registered keys, path and origin stay strict.
    if (rule.addedUnregistered) for (const {key, public: registered} of after.segments) if (!registered && !a.has(key)) b.delete(key);
    return a.size === b.size && [...a].every(([key, v]) => JSON.stringify(v) === JSON.stringify(b.get(key)));
}

/** B4-labels: closed, value-free classes of a refused same-document URL change. The URL
 * classifier below returns the URL-derived ones; `pending-navigation` (tab.pendingUrl) and
 * `document-replaced` (a different Chrome documentId) belong to their refusal sites. */
export const urlRefusalClasses = ['added-key', 'removed-key', 'changed-value', 'reordered-duplicate', 'path', 'origin', 'fragment', 'pending-navigation', 'document-replaced', 'malformed'] as const;
export type UrlRefusalClass = typeof urlRefusalClasses[number];
/** Pure and non-throwing: null when the route's reviewed comparison accepts the change, else
 * one closed class (never a key, value or URL). Precedence: malformed, origin, path, fragment,
 * added-key, removed-key, changed-value (including a duplicated singleton), reordered-duplicate. */
export function urlRefusalClass(beforeHref: string, afterHref: string, route: RouteClass): Exclude<UrlRefusalClass, 'pending-navigation' | 'document-replaced'> | null {
    try {
        if (equivalentObservedUrls(beforeHref, afterHref, route)) return null;
        const raw = (href: string) => {
            if (typeof href !== 'string' || !href || href.length > 8192 || /[\x00-\x20\x7f]/.test(href)) return null;
            decodeURIComponent(href);
            const u = new URL(href), query = href.split('#', 1)[0]!.split('?').slice(1).join('?'), segments = query ? query.split('&') : [];
            if (segments.length > 128) return null;
            const decode = (v: string) => decodeURIComponent(v.replace(/\+/g, ' ')), values = new Map<string, string[]>();
            for (const segment of segments) {
                const at = segment.indexOf('='), key = decode(at < 0 ? segment : segment.slice(0, at));
                const list = values.get(key) ?? []; list.push(decode(at < 0 ? '' : segment.slice(at + 1))); values.set(key, list);
            }
            return {origin: u.origin, pathname: u.pathname, hash: u.hash, values};
        };
        let a, b;
        try { a = raw(beforeHref); b = raw(afterHref); } catch { return 'malformed'; }
        if (!a || !b) return 'malformed';
        if (a.origin !== b.origin) return 'origin';
        if (a.pathname !== b.pathname) return 'path';
        const fragment = Object.hasOwn(fragments, route) ? fragments[route] : undefined;
        if (a.hash !== b.hash && !(fragment && [a.hash, b.hash].every(h => h === '' || fragment.test(h)))) return 'fragment';
        const recipe = Object.entries(urlComparisonRecipes).find(([, r]) => (r.routes as readonly string[]).includes(route));
        const rule = recipe ? comparisonRules[recipe[0]] : undefined;
        for (const key of rule?.ignore ?? []) { a.values.delete(key); b.values.delete(key); }
        for (const [key, value] of Object.entries(rule?.addedAfter ?? {})) if (!a.values.has(key) && JSON.stringify(b.values.get(key)) === JSON.stringify([value])) b.values.delete(key);
        if ([...b.values.keys()].some(key => !a.values.has(key))) return 'added-key';
        if ([...a.values.keys()].some(key => !b.values.has(key))) return 'removed-key';
        let reordered = false;
        for (const [key, before] of a.values) {
            const after = b.values.get(key)!;
            if (JSON.stringify(before) === JSON.stringify(after)) continue;
            if (JSON.stringify([...before].sort()) !== JSON.stringify([...after].sort())) return 'changed-value';
            reordered = true;
        }
        return reordered ? 'reordered-duplicate' : 'malformed';
    } catch { return 'malformed'; }
}

/** 2.7.1: the routes whose rejected pairs carry the two facts below (provider-registered). */
const factRoutes = (url: ProviderUrlRules): readonly string[] => url.refusalFactRoutes ?? [];
export const urlRefusalFactRoutes = assembleList('refusalFactRoutes', {hilton: factRoutes(hilton.url), ihg: factRoutes(ihg.url), marriott: factRoutes(marriott.url)}) as readonly RouteClass[];
export interface UrlRefusalFacts {addedUnregisteredOnly: boolean; registeredSame: boolean}
/** 2.7.1: two value-free facts about an actually rejected before/after pair, computed by the
 * worker at its failed equivalence check; undefined (unknown) outside urlRefusalFactRoutes.
 * Pure and non-throwing; a pair it cannot establish yields false, never an exception.
 * - registeredSame: both pass the route's observed parser with the same origin and path, and
 *   each contains every registered stay key exactly once with identical decoded values.
 *   Presentation keys are excluded from the equality (the parser still validates them). False
 *   means only that this complete predicate failed, not which condition or that a stay changed.
 * - addedUnregisteredOnly: registeredSame, the same fragment, every key of `before` keeps its
 *   ordered decoded value list, and `after` adds one or more key names that are neither stay
 *   nor presentation keys; the only other addition allowed is the route's approved forward
 *   presentation rule (addedAfter, setPMCookies=true). Precedence-based `added-key` is not this.
 * Neither fact says anything about document continuity or grants permission to continue. */
export function urlRefusalFacts(beforeHref: string, afterHref: string, route: RouteClass): UrlRefusalFacts | undefined {
    if (!urlRefusalFactRoutes.includes(route)) return undefined;
    const no: UrlRefusalFacts = {addedUnregisteredOnly: false, registeredSame: false};
    try {
        const before = parseObservedUrl(route, beforeHref), after = parseObservedUrl(route, afterHref);
        if (!before || !after || before.origin !== after.origin || before.pathname !== after.pathname) return no;
        const stay = routeClasses[route].query as readonly string[], fixed = presentation[route] ?? {};
        const recipe = Object.entries(urlComparisonRecipes).find(([, r]) => (r.routes as readonly string[]).includes(route));
        const rule = recipe ? comparisonRules[recipe[0]] : undefined;
        const lists = (url: ObservedUrl) => {
            const result = new Map<string, string[]>();
            for (const {key, value} of url.segments) { const vs = result.get(key) ?? []; vs.push(value); result.set(key, vs); }
            for (const key of rule?.ignore ?? []) result.delete(key);
            return result;
        };
        const a = lists(before), b = lists(after);
        const registeredSame = stay.every(key => a.get(key)?.length === 1 && b.get(key)?.length === 1 && a.get(key)![0] === b.get(key)![0]);
        if (!registeredSame) return no;
        const kept = [...a].every(([key, values]) => JSON.stringify(values) === JSON.stringify(b.get(key)));
        const added = [...b.keys()].filter(key => !a.has(key));
        const opaque = added.filter(key => !stay.includes(key) && !Object.hasOwn(fixed, key));
        const approved = added.every(key => !Object.hasOwn(fixed, key) || !!rule && Object.hasOwn(rule.addedAfter, key) && JSON.stringify(b.get(key)) === JSON.stringify([rule.addedAfter[key]]));
        return {registeredSame, addedUnregisteredOnly: before.fragment === after.fragment && kept && opaque.length > 0 && approved};
    } catch { return no; }
}

export const urlTransformRecipes = assemble('urlTransformRecipes', tables('transformRecipes'));
/** Each untouched segment, including duplicates and its spelling, survives.
 * No URLSearchParams serialization: equivalent is not permission to rewrite. */
export function transformMarriottStay(source: ObservedUrl, q: UrlStay): ObservedUrl | null {
    return transformStay(source, q, parseObservedUrl);
}
export const urlNavigationRecipes = assemble('urlNavigationRecipes', tables('navigationRecipes'));
/** url.observe sources other than the current document, with their result route. */
export const urlObserveSources = assemble('urlObserveSources', tables('observeSources'));
/** Registered url.transform recipe implementations, by recipe ID. */
const transforms: Readonly<Record<string, UrlTransformHook>> = assemble('urlTransforms', tables('transforms'));
/** Retained-input guards for 'redirect-input' navigation, by observe source ID. */
const retainedInputGuards: Readonly<Record<string, RetainedInputGuard>> = assemble('urlRetainedInputGuards', tables('retainedInputGuards'));
const observeSource = (id: string): UrlObserveSourceRule | undefined => Object.hasOwn(urlObserveSources, id) ? (urlObserveSources as Readonly<Record<string, UrlObserveSourceRule>>)[id] : undefined;
for (const id of [...Object.keys(urlTransformRecipes), ...Object.keys(transforms)]) if (!Object.hasOwn(urlTransformRecipes, id) || !Object.hasOwn(transforms, id)) throw new Error(`urlTransforms: recipe ${id} needs exactly one registered transform`);
for (const [id, rule] of Object.entries(urlObserveSources as Readonly<Record<string, UrlObserveSourceRule>>)) {
    const owner = rule.kind === 'captured-result' ? (endpoints as Readonly<Record<string, {provider: string}>>)[rule.endpoint] : (authorities as Readonly<Record<string, {provider: string}>>)[rule.authority];
    if (!owner || owner.provider !== rule.provider) throw new Error(`urlObserveSources: ${id} names no registration of its provider`);
}
for (const id of Object.keys(retainedInputGuards)) { const rule = observeSource(id); if (rule?.kind !== 'captured-result' || !rule.retainInputOn2xx) throw new Error(`urlRetainedInputGuards: ${id} retains no input`); }
for (const [id, rule] of Object.entries(urlNavigationRecipes as Readonly<Record<string, {source?: string; guard?: string}>>)) {
    const source = rule.source ?? '';
    if (rule.guard === 'stay-transform' ? !Object.hasOwn(transforms, source) : rule.guard === 'redirect-input' ? !Object.hasOwn(retainedInputGuards, source) : observeSource(source)?.kind !== 'node-link') throw new Error(`urlNavigationRecipes: ${id} has no registered ${rule.guard ?? 'node'} guard`);
}
/** Runs the registered transform of a url.transform recipe; an unregistered
 * recipe (including Object.prototype names) yields no URL. */
export function transformObservedUrl(recipe: string, source: ObservedUrl, q: UrlStay): ObservedUrl | null {
    return Object.hasOwn(transforms, recipe) ? transforms[recipe]!(source, q, parseObservedUrl) : null;
}
/** The registered retained-input guard of a 'redirect-input' source. */
export function retainedInputMatches(source: string, url: ObservedUrl, input: Record<string, unknown>): boolean {
    return Object.hasOwn(retainedInputGuards, source) && retainedInputGuards[source]!(url, input);
}

/** Reviewed redirect proof: preserve the request's destination, stay and
 * occupancy before allowing this one registered result to navigate. */
export function ihgRedirectMatches(url: ObservedUrl, input: Record<string, unknown>): boolean {
    return redirectMatches(url, input);
}
