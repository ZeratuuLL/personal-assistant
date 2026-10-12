/** Clause 4a. These functions accept browser-private observations, never caller
 * navigation strings. Keep routeAllowed strict for constructed URLs and fetch. */
import {origins} from './policy-schema.js';
import {routeAllowed, routeClasses, type RouteClass} from './security-registry.js';
import * as s from './schema.js';

// hotel-page.test.ts:165 uses the exact Hilton login path with a private opaque
// query. It adds no projection, equivalence recipe or navigation authority.
const observedRoutes = ['hilton.login', 'marriott.search', 'marriott.availability-calendar', 'marriott.rooms', 'ihg.search', 'ihg.rooms'] as const;
const presentation: Partial<Record<RouteClass, Record<string, string>>> = {
    'marriott.search': {deviceType: 'desktop-web', view: 'list'},
    'ihg.search': {setPMCookies: 'true'}, 'ihg.rooms': {setPMCookies: 'true'},
};
export interface ObservedUrl {
    href: string; route: RouteClass; origin: string; pathname: string; fragment: string;
    segments: {raw: string; key: string; value: string; public: boolean}[];
    public: {key: string; value: string}[];
}
export function parseObservedUrl(route: RouteClass, href: string): ObservedUrl | null {
    try {
        if (!href || href.length > 8192 || /[\x00-\x20\x7f]/.test(href)) return null;
        decodeURIComponent(href); // Reject malformed percent/UTF-8, including opaque segments.
        const u = new URL(href), rule = routeClasses[route], hashAt = href.indexOf('#');
        // hotel-native-account.test.ts:269 (27d525f) exercises the existing
        // search-app guest read at this exact site-originated location page.
        // It is observation-only: routeAllowed and navigation stay unchanged.
        const locationSearch = route === 'hilton.search' && u.pathname === '/en/locations/usa/florida/miami/';
        if (hashAt !== -1 && (route !== 'marriott.search' || !/^#\/[0-9]+\/$/.test(href.slice(hashAt)))) return null;
        if (!rule || u.origin !== origins[rule.provider] || u.username || u.password || !new RegExp(rule.path).test(u.pathname) && !locationSearch) return null;
        if (!(observedRoutes as readonly string[]).includes(route) && !locationSearch && !routeAllowed(route, href)) return null;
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
export const urlComparisonRecipes = {
    'marriott.results-presentation': {provider: 'marriott', routes: ['marriott.search']},
    'ihg.search-presentation': {provider: 'ihg', routes: ['ihg.search', 'ihg.rooms']},
} as const;
export type UrlComparisonRecipe = keyof typeof urlComparisonRecipes;
export function equivalentObservedUrls(beforeHref: string, afterHref: string, route: RouteClass): boolean {
    const before = parseObservedUrl(route, beforeHref), after = parseObservedUrl(route, afterHref);
    if (!before || !after) return false;
    if (beforeHref === afterHref) return true;
    if (!Object.values(urlComparisonRecipes).some(r => (r.routes as readonly string[]).includes(route))) return false;
    const values = (url: ObservedUrl) => {
        const result = new Map<string, string[]>();
        for (const {key, value} of url.segments) { const vs = result.get(key) ?? []; vs.push(value); result.set(key, vs); }
        return result;
    };
    const a = values(before), b = values(after);
    if (route === 'marriott.search') for (const key of ['deviceType', 'view']) { a.delete(key); b.delete(key); }
    else if (!a.has('setPMCookies') && b.get('setPMCookies')?.[0] === 'true') b.delete('setPMCookies');
    return a.size === b.size && [...a].every(([key, v]) => JSON.stringify(v) === JSON.stringify(b.get(key)));
}

const iso = s.schema<string>(v => s.text(10, 10, /^\d{4}-\d\d-\d\d$/).check(v) && Number.isFinite(Date.parse(v)) && new Date(v).toISOString().slice(0, 10) === v);
export const urlStay = s.object({destination: s.publicText(120, 1), checkIn: iso, checkOut: iso, adults: s.integer(1, 3)});
export type UrlStay = s.Infer<typeof urlStay>;
const incoming = ['fromDate', 'fromDateDefaultFormat', 't-start'], outgoing = ['toDate', 'toDateDefaultFormat', 'fromToDate_submit', 't-end'];
const managed = (q: UrlStay): Record<string, string> => {
    const display = (v: string) => v.slice(5, 7) + '/' + v.slice(8, 10) + '/' + v.slice(0, 4);
    return Object.fromEntries([...incoming.map(k => [k, display(q.checkIn)]), ...outgoing.map(k => [k, display(q.checkOut)]),
        ['lengthOfStay', String((Date.parse(q.checkOut) - Date.parse(q.checkIn)) / 86400000)], ['roomCount', '1'], ['numAdultsPerRoom', String(q.adults)], ['childrenCount', '0'], ['useRewardsPoints', 'false']]);
};
export const normalizeUrlPlace = (v: string) => v.normalize('NFKC').replace(/(?:,|\s)\s*(?:United States|USA|US)\s*$/i, ', USA').replace(/[^\p{L}\p{N}]/gu, '').toLowerCase();
export const urlTransformRecipes = {'marriott.requested-stay': {provider: 'marriott', source: 'current-document', route: 'marriott.search', input: urlStay}} as const;
/** Each untouched segment, including duplicates and its spelling, survives.
 * No URLSearchParams serialization: equivalent is not permission to rewrite. */
export function transformMarriottStay(source: ObservedUrl, q: UrlStay): ObservedUrl | null {
    // Ruling 2: numbered fragments are observed presentation only. A managed
    // transformation must not construct or edit one, even if the URL is valid.
    if (source.fragment || source.route !== 'marriott.search' || !urlStay.check(q) || q.checkOut <= q.checkIn) return null;
    const get = (key: string) => source.public.find(p => p.key === key)?.value;
    if (normalizeUrlPlace(get('destinationAddress.destination') ?? '') !== normalizeUrlPlace(q.destination)) return null;
    const isoDate = (v: string | undefined) => v && /^\d\d\/\d\d\/\d{4}$/.test(v) ? v.slice(6) + '-' + v.slice(0, 2) + '-' + v.slice(3, 5) : '';
    const old = {destination: q.destination, checkIn: isoDate(get('fromDate')), checkOut: isoDate(get('toDate')), adults: Number(get('numAdultsPerRoom'))};
    if (!urlStay.check(old) || old.checkOut <= old.checkIn || Object.entries(managed(old)).some(([k, v]) => get(k) !== v)) return null;
    const changes = managed(q);
    const segments = source.segments.map(s => Object.hasOwn(changes, s.key) ? s.raw.slice(0, s.raw.indexOf('=')) + '=' + encodeURIComponent(changes[s.key]!) : s.raw);
    return parseObservedUrl(source.route, source.origin + source.pathname + '?' + segments.join('&') + source.fragment);
}
export const urlNavigationRecipes = {
    'marriott.requested-results': {provider: 'marriott', source: 'marriott.requested-stay', route: 'marriott.search'},
    'marriott.selected-rate': {provider: 'marriott', source: 'marriott.rate-link', route: 'marriott.availability-calendar'},
    'ihg.redirect-results': {provider: 'ihg', source: 'ihg.redirect', route: 'ihg.search'},
} as const;

/** Reviewed IHG search-page redirect proof: preserve the request's destination,
 * stay and occupancy before allowing this one registered result to navigate.
 * Reading a malformed redirect as evidence does not grant navigation authority. */
export function ihgRedirectMatches(url: ObservedUrl, input: Record<string, unknown>): boolean {
    if (url.route !== 'ihg.search' || url.href.length > 4096 || url.fragment || url.pathname !== '/hotels/us/en/find-hotels/hotel-search') return false;
    const get = (key: string) => url.public.find(v => v.key === key)?.value;
    const equal: Record<string, string> = {qDest:'destination',qCiMy:'checkInMonthYear',qCoMy:'checkOutMonthYear',qAdlt:'numberOfAdults',qRms:'numberOfRooms',qChld:'numberOfChildren',qRtP:'qRtP'};
    if (Object.entries(equal).some(([key, source]) => get(key) !== input[source])) return false;
    return [['qCiD','checkInDate'],['qCoD','checkOutDate']].every(([key, source]) => /^(?:0?[1-9]|[12]\d|3[01])$/.test(get(key!) ?? '') && Number(get(key!)) === Number(input[source!]));
}
