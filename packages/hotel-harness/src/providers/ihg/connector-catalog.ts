import {methods, type Handle} from '../../../../browser-extension/src/hotel/connector/contract.js';
import {ConnectorError} from '../../../../browser-extension/src/hotel/connector/transport/wire.js';
import {at, factOf, own, rebuildTree, rootKind, truncated, withheld, type ConnectorOperation as IhgOperation, type Observation} from '../connector-observation.js';
import {ihgCatalogHotelLimit, type IhgCatalogCoverage, type IhgPriceQuery, type IhgPricePhase} from './protocol.js';
import type {IhgCatalogPageStatus, IhgPropertyProjection} from './search-page.js';

export interface IhgConfiguration {brand: string; language: string; country: string; locale: string}
export type IhgFailure = {status: IhgCatalogPageStatus | 'destination-ambiguous'; phase: IhgPricePhase; suggestions?: string[]};
/** Public catalog selection sent by the harness; the channel still validates its
 * registered field authority and binds the opaque request configuration. */
export const ihgCatalogQuery = 'query GetHotelDetails($detailsInput: HotelArgs) { getHotels(input: $detailsInput) { hotelInfo { hotelCode address { street1 street2 street3 city zip state { code name } country { name code } } distanceFrom { kilometers miles } brandInfo { SPBrandName brandCode brandName chainCode futureBrandInfo { rebrandingDate hotelName chainCode brandName brandCode } spTransitionalBrandIdentifier } profile { name hotelStatus preSellDate } } } }';
const privateText = /[\x00-\x1f\x7f<>]|https?:\/\/|[\w.+-]+@[\w.-]+\.[a-z]{2,}|bearer\s|(?:api[_-]?key|access[_-]?token|refresh[_-]?token|secret|authorization|password|passcode|credential|username)\s*[:=]/i;
export const clean = (value: unknown, max: number, empty = false): string | null => {
    if (typeof value !== 'string') return null;
    const text = value.normalize('NFKC').replace(/\s+/g, ' ').trim();
    return (empty || text.length > 0) && text.length <= max && !privateText.test(text) ? text : null;
};
const safe = (value: unknown, max: number): value is string => typeof value === 'string' && value.length > 0 && value.length <= max && value.replace(/\s+/g, ' ').trim() === value && !/[\x00-\x1f\x7f<>]|https?:\/\/|[\w.+-]+@[\w.-]+\.[a-z]{2,}|(?:api[_-]?key|token|secret|authorization|password|credential|username)\s*[:=]/i.test(value);
const month = (date: string) => String(Number(date.slice(5, 7)) - 1).padStart(2, '0') + date.slice(0, 4);
const day = (date: string) => String(Number(date.slice(8)));

/** Connector failures on a provider read, as the page helpers mapped them. */
export function readFailure(error: unknown, phase: IhgPricePhase): IhgFailure {
    const code = error instanceof ConnectorError ? error.code : 'internal-error';
    if (code === 'cancelled' || code === 'timeout') throw error;
    return {status: code === 'access-denied' ? 'access-denied' : code === 'rate-limited' ? 'rate-limited' : code === 'network-error' ? 'network-error' : 'site-changed', phase};
}
const statusFailure = (observation: Observation, phase: (kind: '4xx' | '5xx' | 'status') => IhgPricePhase): IhgFailure | undefined => {
    const status = factOf(observation, 'http.status');
    if (status === 200 || typeof status === 'number' && status >= 200 && status < 300) return undefined;
    const code = typeof status === 'number' ? status : 0;
    return {status: code === 403 ? 'access-denied' : code === 429 ? 'rate-limited' : 'site-changed', phase: phase(code >= 400 && code < 500 ? '4xx' : code >= 500 && code < 600 ? '5xx' : 'status')};
};
const bodyFailure = (observation: Observation, phase: IhgPricePhase): IhgFailure | undefined =>
    truncated(observation) || factOf(observation, 'response.json') !== 'true' ? {status: 'site-changed', phase} : undefined;

/** Releases one private observation once its last local consumer is done (B3-I). The
 * use runs first; a failed use still releases (its own error wins), and a failed release
 * after a successful use stops the caller. After cancellation nothing new is sent: the
 * operation's settlement retires what is left. */
export async function consumed<T>(op: IhgOperation, result: Handle & {kind: 'private-result'}, use: () => T | Promise<T>): Promise<T> {
    let value: T;
    try { value = await use(); }
    catch (error) {
        if (!op.signal.aborted) await op.call('private.release', {result}).catch(() => undefined);
        throw error;
    }
    if (!op.signal.aborted) await op.call('private.release', {result});
    return value;
}

/** The least window time a repeated configuration poll is sent with. */
const repeatedPollMinMs = 100;

/** Bounded readiness wait: no provider request until one complete, valid snapshot
 * (0.3: 250 ms polls up to ihgCatalogConfigWaitMs; absent values may wait, malformed
 * ones fail at once). The registered fact `config.readiness` carries that decision.
 * Each poll is released once classified, the ready one included.
 *
 * `pending` (results document only): a page-pin `unauthorized-origin` or a read-only
 * `document-changed` refusal of a poll is a pending sample inside the same window while it
 * answers true (the tab shows no document, or the same expected document and route). Otherwise,
 * or once the window has run out, the refusal stands. Nothing but this read is repeated.
 *
 * The window is absolute for repeated polls: no read starts once it has run out (entry and
 * every re-entry), each repeated poll (after a pending sample or refusal) is clamped to the time
 * left, and its reply arriving after the window, a ready one included, is the window's timeout;
 * its capture is still released. A repeated poll needs at least `repeatedPollMinMs` of the window:
 * with less left the window has ended (a read with a deadline it cannot meet is never sent). The
 * first poll keeps its own default timeout and is classified as before, whatever its latency. */
export async function readConfiguration(op: IhgOperation, document: Handle & {kind: 'document'}, salt: string, waitMs: number, pause: (ms: number) => Promise<void>, phases: {invalid: IhgPricePhase; timeout: IhgPricePhase; lexical: IhgPricePhase}, pending?: (leftMs: number) => Promise<boolean>): Promise<{config: IhgConfiguration} | IhgFailure> {
    const end = Date.now() + waitMs, left = () => end - Date.now();
    let refusal: unknown, lexical = false, polls = 0;
    const expired = (): IhgFailure => ({status: 'site-changed', phase: lexical ? phases.lexical : phases.timeout});
    for (;;) {
        if (left() <= 0 || polls > 0 && left() < repeatedPollMinMs) { if (refusal) throw refusal; return expired(); }
        polls++;
        let read: Observation;
        try { read = await op.call('sdk.read', {document, operation: 'ihg.configuration', salt}, polls > 1 ? {timeoutMs: Math.max(1, Math.min(methods['sdk.read'].defaultTimeoutMs, left()))} : undefined); }
        catch (error) {
            const code = error instanceof ConnectorError ? error.code : undefined;
            // A repeated poll clamped to the window that runs out is the window's end, not an
            // operation timeout: a preceding refusal then stands.
            if (code === 'timeout' && polls > 1 && left() <= 0 && !op.signal.aborted && op.remaining() > 0) { if (refusal) throw refusal; return expired(); }
            if (!pending || code !== 'unauthorized-origin' && code !== 'document-changed' || left() <= 0 || !await pending(left()) || left() <= 0) throw error;
            refusal = error;
            await pause(Math.max(1, Math.min(250, left())));
            continue;
        }
        refusal = undefined;
        const outcome = await consumed(op, read.result, (): {config: IhgConfiguration} | IhgFailure | undefined => {
            const readiness = factOf(read, 'config.readiness');
            lexical = factOf(read, 'config.lexical-only') === 'true';
            if (polls > 1 && left() <= 0) return readiness === 'invalid' ? {status: 'site-changed', phase: phases.invalid} : expired();
            if (readiness === 'ready' && !truncated(read)) {
                const field = (name: string, max: number) => clean(at(rebuildTree(read), ['IHG_Page', 'Data', name]), max);
                const config = {brand: field('brand', 32), language: field('language', 16), country: field('country', 16), locale: field('locale', 32)};
                if (config.brand === null || config.language === null || config.country === null || config.locale === null) return {status: 'site-changed', phase: phases.invalid};
                return {config: config as IhgConfiguration};
            }
            if (readiness === 'invalid') return {status: 'site-changed', phase: phases.invalid};
            return undefined;
        });
        if (outcome) return outcome;
        await pause(Math.max(1, Math.min(250, left())));
    }
}

const stateSpec = 'AL:Alabama,AK:Alaska,AZ:Arizona,AR:Arkansas,CA:California,CO:Colorado,CT:Connecticut,DE:Delaware,FL:Florida,GA:Georgia,HI:Hawaii,ID:Idaho,IL:Illinois,IN:Indiana,IA:Iowa,KS:Kansas,KY:Kentucky,LA:Louisiana,ME:Maine,MD:Maryland,MA:Massachusetts,MI:Michigan,MN:Minnesota,MS:Mississippi,MO:Missouri,MT:Montana,NE:Nebraska,NV:Nevada,NH:New Hampshire,NJ:New Jersey,NM:New Mexico,NY:New York,NC:North Carolina,ND:North Dakota,OH:Ohio,OK:Oklahoma,OR:Oregon,PA:Pennsylvania,RI:Rhode Island,SC:South Carolina,SD:South Dakota,TN:Tennessee,TX:Texas,UT:Utah,VT:Vermont,VA:Virginia,WA:Washington,WV:West Virginia,WI:Wisconsin,WY:Wyoming,DC:District of Columbia';
const stateNames = new Map(stateSpec.split(',').map(entry => { const separator = entry.indexOf(':'); return [entry.slice(0, separator).toLowerCase(), entry.slice(separator + 1).toLowerCase()] as const; }));
export function normalizedDestination(value: string): string | null {
    const parts = value.split(',').map(part => part.replace(/\s+/g, ' ').trim().toLowerCase());
    if (parts.some(part => !part)) return null;
    const countryKey = parts.at(-1)!.replace(/[.\s]/g, ''), usCountry = ['us', 'usa', 'unitedstates', 'unitedstatesofamerica'].includes(countryKey);
    if (usCountry) {
        parts[parts.length - 1] = 'united states';
        if (parts.length >= 2) { const state = stateNames.get(parts[parts.length - 2]!); if (state) parts[parts.length - 2] = state; }
    } else if (parts.length === 2) { const state = stateNames.get(parts[1]!); if (state) parts[1] = state; }
    return parts.join(', ');
}

export interface IhgDestinationRow {index: number; label: string; latitude: number | null; longitude: number | null}
const rows = (observation: Observation, phases: {status: (kind: '4xx' | '5xx' | 'status') => IhgPricePhase; body: IhgPricePhase; shape: IhgPricePhase}): IhgFailure | {rows: unknown[]} => {
    const refused = statusFailure(observation, phases.status);
    if (refused) return refused;
    const failed = bodyFailure(observation, phases.body);
    if (failed) return failed;
    const tree = rebuildTree(observation);
    // Statuses are unchanged: a non-list or an empty one is destination-ambiguous.
    if (rootKind(observation) !== 'array' || !Array.isArray(tree) || tree.length < 1 || tree.length > 50) return {status: 'destination-ambiguous', phase: phases.shape};
    return {rows: tree};
};
const coordinate = (value: unknown, limit: number): number | null => typeof value === 'number' && Number.isFinite(value) && value >= -limit && value <= limit ? value : null;
const rowOf = (row: unknown, index: number): IhgDestinationRow | null => {
    const label = own(row, 'clarifiedLocation');
    if (!safe(label, 160)) return null;
    return {index, label, latitude: coordinate(own(row, 'latitude'), 90), longitude: coordinate(own(row, 'longitude'), 180)};
};

/** The public-home destination lookup (ihgDestinationRedirectPage): the request text
 * normalizes to exactly one label, or to exactly one non-airport city label. */
export function selectRootDestination(observation: Observation, destination: string): IhgFailure | {label: string} {
    const read = rows(observation, {status: kind => `destination-response-${kind}` as IhgPricePhase, body: 'destination-response-body', shape: 'destination-shape'});
    if ('status' in read) return read;
    const labels: string[] = [];
    for (const [index, row] of read.rows.entries()) {
        const item = rowOf(row, index);
        if (!item) return {status: 'site-changed', phase: 'destination-shape'};
        labels.push(item.label);
    }
    const normalized = normalizedDestination(destination), normalizedLabels = labels.map(label => normalizedDestination(label));
    if (normalized === null || normalizedLabels.some(label => label === null) || new Set(normalizedLabels).size !== normalizedLabels.length) return {status: 'destination-ambiguous', phase: 'destination-selection', suggestions: labels};
    const exact = labels.filter((_, index) => normalizedLabels[index] === normalized), cities = labels.filter((label, index) => normalizedLabels[index]!.startsWith(normalized + ',') && !/airport/i.test(label));
    const matches = exact.length === 1 ? exact : cities;
    return matches.length === 1 ? {label: matches[0]!} : {status: 'destination-ambiguous', phase: 'destination-selection', suggestions: labels};
}
/** The results-page lookup (ihgCatalogPage): one row whose label equals the resolved destination. */
export function selectResultsDestination(observation: Observation, resolved: string): IhgFailure | IhgDestinationRow {
    const read = rows(observation, {status: kind => `catalog-destination-response-${kind}` as IhgPricePhase, body: 'catalog-destination-response-body', shape: 'catalog-destination-shape'});
    if ('status' in read) return read;
    const candidates: IhgDestinationRow[] = [];
    for (const [index, row] of read.rows.entries()) {
        const item = rowOf(row, index);
        if (!item) return {status: 'site-changed', phase: 'catalog-destination-shape'};
        candidates.push(item);
    }
    const matches = candidates.filter(item => item.label.toLowerCase() === resolved.toLowerCase());
    if (matches.length !== 1 || new Set(candidates.map(item => item.label)).size !== candidates.length) return {status: 'destination-ambiguous', phase: 'catalog-destination-match', suggestions: candidates.map(item => item.label)};
    return matches[0]!;
}

const correlatedUrl = (path: string, destination: string, query: IhgPriceQuery, code: string | null): string => {
    const url = new URL(path, 'https://www.ihg.com');
    for (const [k, v] of Object.entries({qDest: destination, qCiD: day(query.checkIn), qCoD: day(query.checkOut), qCiMy: month(query.checkIn), qCoMy: month(query.checkOut), qAdlt: String(query.adults), qRms: '1', qChld: '0', qRtP: '6CBARC'})) url.searchParams.set(k, v);
    if (code) url.searchParams.set('qSlH', code);
    return url.href;
};
export const resultsUrl = (destination: string, query: IhgPriceQuery) => correlatedUrl('/hotels/us/en/find-hotels/hotel-search', destination, query, null);
export const roomUrl = (destination: string, query: IhgPriceQuery, code: string) => correlatedUrl('/hotels/us/en/find-hotels/select-roomrate', destination, query, code);
/** The public pairs of a redirect/results URL against the requested stay (searchMatches). */
export function searchPairsMatch(pairs: readonly {key: string; value: string}[], destination: string, query: IhgPriceQuery): boolean {
    const get = (key: string) => pairs.filter(pair => pair.key === key);
    const one = (key: string, value: string) => get(key).length === 1 && get(key)[0]!.value === value;
    const dayOf = (key: string, date: string) => { const values = get(key); return values.length === 1 && /^(?:0?[1-9]|[12]\d|3[01])$/.test(values[0]!.value) && Number(values[0]!.value) === Number(date.slice(8)); };
    return one('qDest', destination) && dayOf('qCiD', query.checkIn) && dayOf('qCoD', query.checkOut) && one('qCiMy', month(query.checkIn)) && one('qCoMy', month(query.checkOut)) && one('qAdlt', String(query.adults)) && one('qRms', '1') && one('qChld', '0') && one('qRtP', '6CBARC');
}

export interface IhgCatalog {resolvedDestination: string; properties: IhgPropertyProjection[]; coverage: IhgCatalogCoverage}
export interface IhgCatalogFilters {query: IhgPriceQuery; resolved: string; name: string | null; brand: string | null; maxDistanceKm: number; extent: IhgCatalogCoverage['extent']}
/** Port of the property projection of ihgCatalogPage over the projected `ihg.catalog`
 * observation (hotelCode grammar, cleaning, dual-unit distance witness within 0.2 km,
 * name/brand filters, distance sort). Transport statuses come from facts. */
export function parseIhgCatalog(observation: Observation, filters: IhgCatalogFilters): IhgFailure | IhgCatalog {
    const refused = statusFailure(observation, kind => `results-response-${kind}` as IhgPricePhase);
    if (refused) return refused;
    const failed = bodyFailure(observation, 'results-response-body');
    if (failed) return failed;
    const tree = rebuildTree(observation), hotelInfo = at(tree, ['data', 'getHotels', 'hotelInfo']);
    if (rootKind(observation) !== 'object' || !Array.isArray(hotelInfo) || hotelInfo.length > ihgCatalogHotelLimit) return {status: 'site-changed', phase: 'results-shape'};
    const {query, resolved, name, brand, maxDistanceKm} = filters;
    const fail = (status: IhgFailure['status'] = 'site-changed'): IhgFailure => ({status, phase: 'property-projection'});
    const matching: IhgPropertyProjection[] = [], codes = new Set<string>();
    let distanceUnknownHotels = 0;
    // Provider fields have been observed rounded independently. Two present
    // units must agree within 0.2 km; kilometers remain the projected value.
    const distance = (hotel: unknown): number | null => {
        const block = own(hotel, 'distanceFrom'), kilometers = own(block, 'kilometers'), miles = own(block, 'miles'), presentKm = kilometers !== undefined && kilometers !== null, presentMiles = miles !== undefined && miles !== null;
        const valid = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0;
        if (presentKm && !valid(kilometers) || presentMiles && !valid(miles) || !presentKm && !presentMiles) return null;
        const converted = presentMiles ? (miles as number) * 1.609344 : null;
        if (presentKm && converted !== null && Math.abs((kilometers as number) - converted) > 0.2) return null;
        return presentKm ? kilometers as number : converted;
    };
    const names = (hotel: unknown) => {
        const hotelName = clean(own(own(hotel, 'profile'), 'name'), 256), brandInfo = own(hotel, 'brandInfo');
        const brandName = clean(own(brandInfo, 'SPBrandName') ?? own(brandInfo, 'brandName') ?? '', 128, true);
        return hotelName === null || brandName === null ? null : {hotelName, brandName, display: hotelName.toLowerCase().startsWith(brandName.toLowerCase()) ? hotelName : `${brandName} ${hotelName}`};
    };
    const selected = (item: {display: string; brandName: string}) => (name === null || item.display.toLowerCase().includes(name.toLowerCase())) && (brand === null || item.brandName.toLowerCase().includes(brand.toLowerCase()));
    for (const hotel of hotelInfo) {
        const code = own(hotel, 'hotelCode');
        if (typeof code !== 'string' || !/^[A-Z0-9]{5}$/.test(code) || codes.has(code)) return fail();
        codes.add(code);
        const item = names(hotel), addressBlock = own(hotel, 'address');
        if (item === null) return fail();
        const raw = [own(addressBlock, 'street1'), own(addressBlock, 'street2'), own(addressBlock, 'street3'), own(addressBlock, 'city'), own(own(addressBlock, 'state'), 'code'), own(addressBlock, 'zip'), own(own(addressBlock, 'country'), 'name')];
        // A scalar the privacy filter withheld is present but unusable, like 0.3's failed clean().
        const parts = raw.filter(value => typeof value === 'string' && value.trim() || value === withheld).map(value => clean(value, 160));
        if (parts.some(value => value === null)) return fail();
        const address = parts.join(', ');
        if (clean(address, 1024, true) === null) return fail();
        if (!selected(item)) continue;
        const distanceKm = distance(hotel);
        if (distanceKm === null) { distanceUnknownHotels++; continue; }
        if (distanceKm <= maxDistanceKm) matching.push({code, name: item.hotelName, address, brand: item.brandName, availability: 'AVAILABLE', distanceKm, rating: null, roomLink: roomUrl(resolved, query, code)});
    }
    const matchingHotels = hotelInfo.reduce<number>((total, hotel) => { const item = names(hotel); return total + (item !== null && selected(item) ? 1 : 0); }, 0);
    matching.sort((left, right) => left.distanceKm - right.distanceKm || (left.code < right.code ? -1 : left.code > right.code ? 1 : 0));
    return {resolvedDestination: resolved, properties: matching, coverage: {hotels: hotelInfo.length, matching: matchingHotels, withinDistance: matching.length, distanceUnknown: distanceUnknownHotels, extent: filters.extent, stopReason: 'completed'}};
}
/** The provider's catalog distance unit is miles; the requested boundary drives both the coordinate radius and the fallback expansion. */
export const catalogRadiusMiles = (maxDistanceKm: number) => maxDistanceKm / 1.609344;
