/** Clause 4a. These functions accept browser-private observations, never caller
 * navigation strings. Keep routeAllowed strict for constructed URLs and fetch.
 *
 * Core assembler: observed routes, presentation keys, fragments and URL recipes
 * are registered per provider in registry/<provider>.ts; IDs are disjoint and
 * every route a recipe names belongs to the recipe's provider. */
import {origins, providers} from './policy-schema.js';
import {routeAllowed, routeClasses, type RouteClass} from './security-registry.js';
import {assemble, type ObservedUrlOf, type UrlComparisonRule, type UrlStay} from './registry/shared.js';
import {hilton} from './registry/hilton.js';
import {ihg, redirectMatches} from './registry/ihg.js';
import {marriott, transformStay} from './registry/marriott.js';
import * as s from './schema.js';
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
    return a.size === b.size && [...a].every(([key, v]) => JSON.stringify(v) === JSON.stringify(b.get(key)));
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

/** Reviewed redirect proof: preserve the request's destination, stay and
 * occupancy before allowing this one registered result to navigate. */
export function ihgRedirectMatches(url: ObservedUrl, input: Record<string, unknown>): boolean {
    return redirectMatches(url, input);
}
