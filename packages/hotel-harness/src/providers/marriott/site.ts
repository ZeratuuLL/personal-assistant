/** Marriott site knowledge for the browser-primitives build (requirement 0): which page an address
 * is, the stay a results or room address carries, the results address of a stay, and the sign-in
 * landings. Moved from the extension (connector/registry/marriott.ts routes and landings,
 * providers/marriott/query.ts, since removed); the extension now passes addresses only. */
export const marriottOrigin = 'https://www.marriott.com';

/** Page kinds by path, as the extension registry recognized them. */
export const marriottRoutes = {
    'marriott.home': /^\/(?:default\.mi|[a-z]{2}[-_][a-z]{2}\/default\.mi)?$/,
    'marriott.login': /^\/sign-in\.mi$/,
    'marriott.search': /^\/search\/findHotels\.mi$/,
    'marriott.availability-calendar': /^\/search\/availabilityCalendar\.mi$/,
    'marriott.rooms': /^\/reservation\/rateListMenu\.mi$/,
} as const;
export type MarriottRoute = keyof typeof marriottRoutes;
/** The public query keys each page's address may carry (url.observe exposed only these). */
const routeQuery: Partial<Record<MarriottRoute, readonly string[]>> = {
    'marriott.search': ['destinationAddress.destination', 'fromDate', 'fromDateDefaultFormat', 't-start', 'toDate', 'toDateDefaultFormat', 'fromToDate_submit', 't-end', 'fromToDate', 'flexibleDateSearch', 'lengthOfStay', 'roomCount', 'numAdultsPerRoom', 'childrenCount', 'useRewardsPoints', 'recordsPerPage', 'searchType', 'isSearch', 'isInternalSearch', 'isRateCalendar', 'isTransient', 'sortOrder', 'page', 'destinationAddress.latitude', 'destinationAddress.longitude', 'destinationAddress.city', 'destinationAddress.stateProvince', 'destinationAddress.country', 'destinationAddress.postalCode'],
    'marriott.availability-calendar': ['propertyCode', 'fromDate', 'fromDateDefaultFormat', 't-start', 'toDate', 'toDateDefaultFormat', 'fromToDate_submit', 't-end', 'fromToDate', 'flexibleDateSearch', 'lengthOfStay', 'roomCount', 'numAdultsPerRoom', 'childrenCount', 'useRewardsPoints', 'isSearch', 'isInternalSearch', 'isRateCalendar', 'isTransient', 'clusterCode', 'corporateCode', 'groupCode'],
    'marriott.rooms': ['propertyCode', 'fromDate', 'toDate', 'roomCount', 'numAdultsPerRoom', 'childrenCount', 'useRewardsPoints', 'points'],
};
/** Pages a completed sign-in settles on (the account landing): they end a human sign-in wait only. */
export const marriottSignInLandings = [/^\/loyalty\/myAccount\/[A-Za-z0-9_-]{1,64}\.mi$/] as const;

const parse = (href: string | null | undefined): URL | null => { try { return href ? new URL(href) : null; } catch { return null; } };
/** The page kind of an address on the Marriott origin; null elsewhere or for an unlisted path. */
export function marriottRouteOf(href: string | null | undefined): MarriottRoute | null {
    const url = parse(href);
    if (!url || url.origin !== marriottOrigin || url.username || url.password) return null;
    for (const [route, path] of Object.entries(marriottRoutes)) if (path.test(url.pathname)) return route as MarriottRoute;
    return null;
}
/** The public query cells of a page address (the route's own keys, in address order). */
export function marriottPublicCells(href: string): {key: string; value: string}[] {
    const url = parse(href), route = marriottRouteOf(href), keys = route ? routeQuery[route] ?? [] : [];
    if (!url) return [];
    return [...url.searchParams].filter(([key]) => keys.includes(key)).map(([key, value]) => ({key, value: value.slice(0, 512)}));
}
export const isMarriottLanding = (href: string | null | undefined): boolean => {
    const url = parse(href);
    return !!url && url.origin === marriottOrigin && marriottSignInLandings.some(path => path.test(url.pathname));
};

export interface MarriottPublicQuery {destination: string; checkIn: string; checkOut: string; adults: number}
export function normalizeMarriottPlace(value: string): string {
    return value.normalize('NFKC').replace(/(?:,|\s)\s*(?:United States|USA|US)\s*$/i, ', USA').replace(/[^\p{L}\p{N}]/gu, '').toLowerCase();
}
const isoDate = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v) && Number.isFinite(Date.parse(v + 'T00:00:00Z')) && new Date(v + 'T00:00:00Z').toISOString().slice(0, 10) === v;
export function validMarriottPublicQuery(q: MarriottPublicQuery): boolean {
    return !!q && typeof q.destination === 'string' && q.destination.trim().length > 0 && q.destination.length <= 120 && !/[\x00-\x1f\x7f]/.test(q.destination)
        && isoDate(q.checkIn) && isoDate(q.checkOut) && q.checkOut > q.checkIn && Number.isInteger(q.adults) && q.adults >= 1 && q.adults <= 3;
}
/** The results address of one stay (the page Marriott's own search form loads). */
export function buildMarriottDirectResultsUrl(q: MarriottPublicQuery): string | null {
    if (!validMarriottPublicQuery(q)) return null;
    return marriottOrigin + '/search/findHotels.mi?' + new URLSearchParams({'destinationAddress.destination': q.destination, ...marriottManagedValues(q)}).toString();
}
const displayDate = (v: string) => v.slice(5, 7) + '/' + v.slice(8, 10) + '/' + v.slice(0, 4);
/** The stay keys Marriott's results address carries for one stay. */
export function marriottManagedValues(q: MarriottPublicQuery): Record<string, string> {
    const nights = String((Date.parse(q.checkOut) - Date.parse(q.checkIn)) / 86400000);
    return {fromDate: displayDate(q.checkIn), fromDateDefaultFormat: displayDate(q.checkIn), 't-start': displayDate(q.checkIn),
        toDate: displayDate(q.checkOut), toDateDefaultFormat: displayDate(q.checkOut), fromToDate_submit: displayDate(q.checkOut), 't-end': displayDate(q.checkOut),
        lengthOfStay: nights, roomCount: '1', numAdultsPerRoom: String(q.adults), childrenCount: '0', useRewardsPoints: 'false'};
}
