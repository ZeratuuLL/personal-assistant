import type {HiltonCatalog, HiltonCatalogFailureReason, HiltonCatalogHotel} from '../../../../browser-extension/src/hotel/providers/hilton/search-page.js';
import {hiltonPropertyCodePattern} from '../../../../browser-extension/src/hotel/providers/hilton/protocol.js';
import {at, factOf, identityOf, rebuildTree, rootKind, truncated, type Observation} from '../connector-observation.js';

const empty = (status: HiltonCatalog['status'], failure?: HiltonCatalogFailureReason, resolvedDestination: string | null = null): HiltonCatalog =>
    ({status, resolvedDestination, hotels: [], truncated: false, bounded: true, ...failure ? {failure} : {}});
const clean = (s: unknown, n: number): s is string => typeof s === 'string' && s.length > 0 && s.length <= n && !/[\x00-\x1f\x7f]/.test(s);
const distance = (v: unknown): number | null => typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null;
const words = (s: string) => s.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/united states(?: of america)?|u\.?s\.?a\.?/g, 'us').replace(/florida/g, 'fl').replace(/california/g, 'ca').replace(/new york/g, 'ny').replace(/[^a-z0-9]+/g, ' ').trim().split(/\s+/);

/** Port of hiltonCatalogPage's response contract over the projected hilton.catalog
 * observation (dual-unit rows, 8bbfc63). Transport statuses come from facts. */
export function parseCatalog(observation: Observation, destination: string): HiltonCatalog {
    const status = factOf(observation, 'http.status');
    if (status !== 200) return empty(status === 401 ? 'signed-out' : status === 403 ? 'access-denied' : status === 429 ? 'rate-limited' : 'network-error', 'http-response');
    if (factOf(observation, 'response.complete') === 'false' || factOf(observation, 'response.json') !== 'true') return empty('site-changed', 'response-contract');
    if (truncated(observation)) return empty('site-changed', 'response-contract');
    // The page reported identity continuity as the cookie metadata before and after the request.
    const before = factOf(observation, 'metadata.before-after-equal'), identity = identityOf(observation, 'hilton.metadata');
    if (before === 'different' || identity?.shape === 'conflict') return empty('site-changed', 'continuity-changed');
    if (rootKind(observation) !== 'object') return empty('site-changed', 'response-contract');
    const errors = factOf(observation, 'graphql.errors-shape');
    if (errors !== 'absent' && !(errors === 'array' && factOf(observation, 'graphql.errors') === 'false')) return empty('site-changed', 'response-contract');
    const tree = rebuildTree(observation), data = at(tree, ['data', 'geocode']), match = data?.match, options = data?.hotelSummaryOptions;
    const listed = data?.kmList?.hotelList;
    if (!match || !clean(match.name, 256) || !clean(match.type, 64) || !Array.isArray(options?.hotels) || options.hotels.length > 150 || !Array.isArray(listed) || listed.length > 150) return empty('site-changed', 'catalog-contract');
    const native = words([match.name, match.address?.city, match.address?.country, match.address?.state, match.address?.postalCode].filter(v => typeof v === 'string').join(' '));
    if (words(destination).some(w => !native.includes(w))) return empty('destination-unverified', 'destination-mismatch', match.name);
    const brands = new Map<string, string>();
    if (Array.isArray(options.brands)) for (const b of options.brands) if (clean(b?.code, 16) && clean(b?.name, 128)) brands.set(b.code, b.name);
    const code = (v: unknown): v is string => typeof v === 'string' && hiltonPropertyCodePattern.test(v);
    const listedCodes: string[] = [], listedKm = new Map<string, number | null>();
    for (const row of listed) {
        if (!code(row?.ctyhocn) || listedKm.has(row.ctyhocn)) return empty('site-changed', 'catalog-contract');
        listedKm.set(row.ctyhocn, distance(row.distance));
        listedCodes.push(row.ctyhocn);
    }
    const hotels: HiltonCatalogHotel[] = [], seen = new Set<string>();
    for (const h of options.hotels) {
        if (!code(h?.ctyhocn) || seen.has(h.ctyhocn) || !listedKm.has(h.ctyhocn) || !clean(h.name, 256) || !clean(h.brandCode, 16)) return empty('site-changed', 'catalog-contract');
        seen.add(h.ctyhocn);
        const parts = [h.address?.addressLine1, h.address?.city, h.address?.state, h.address?.country].filter(v => clean(v, 256));
        // The bare distance has no unit: the mile and kilometre aliases witness each other within 0.2 km.
        const miles = distance(h.distance), kilometers = listedKm.get(h.ctyhocn) ?? null;
        const distanceKm = miles !== null && kilometers !== null && Math.abs(miles * 1.609344 - kilometers) <= 0.2 ? kilometers : null;
        hotels.push({code: h.ctyhocn, name: h.name, brand: brands.get(h.brandCode) ?? h.brandCode, address: parts.join(', '), open: typeof h.display?.open === 'boolean' ? h.display.open : null, reservationEnabled: typeof h.display?.resEnabled === 'boolean' ? h.display.resEnabled : null, distanceKm});
    }
    if (hotels.length !== listedCodes.length || hotels.some((hotel, index) => hotel.code !== listedCodes[index])) return empty('site-changed', 'catalog-contract');
    return {status: 'ok', resolvedDestination: match.name, hotels, truncated: hotels.length === 150, bounded: true};
}
