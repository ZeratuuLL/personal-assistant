import vm from 'node:vm';
import {JSDOM} from 'jsdom';
import {serializeHotelPage} from '../../../browser-extension/test/fixtures/hotel-page.js';
import {primitiveFixture, salt} from '../../../browser-extension/test/fixtures/hotel-primitives.js';
import type {IhgPriceQuery} from '../../../browser-extension/src/hotel/providers/ihg/protocol.js';
import type {IhgOffersPageResult, IhgPropertyProjection} from '../../../browser-extension/src/hotel/providers/ihg/search-page.js';
import {rebuildTree, type Observation} from '../../src/providers/ihg/connector-observation.js';
import {projectIhgOffers} from '../../src/providers/ihg/connector-offers.js';
import {interpretAccount} from '../../src/providers/ihg/connector-account.js';
import {parseIhgCatalog, selectResultsDestination, type IhgFailure} from '../../src/providers/ihg/connector-catalog.js';
import {keyCanary, resultsHref, resolvedLabel} from './ihg-connector.js';

// The 0.3 page functions, serialized exactly as Chrome received them, run over the same
// provider data as the engine: the engine must produce the same provider-level result.
const searchPage = new URL('../../../browser-extension/src/hotel/providers/ihg/search-page.ts', import.meta.url);
const accountPage = new URL('../../../browser-extension/src/hotel/providers/ihg/account-page.ts', import.meta.url);
const sources = {offers: serializeHotelPage(searchPage, 'ihgOffersPage'), catalog: serializeHotelPage(searchPage, 'ihgCatalogPage'), account: serializeHotelPage(accountPage, 'ihgAccountPage')};
export const response = (status: number, value: unknown) => {
    const text = JSON.stringify(value);
    return {status, ok: status >= 200 && status < 300, headers: {get: (name: string) => name.toLowerCase() === 'content-length' ? String(text.length) : name.toLowerCase() === 'content-type' ? 'application/json' : null}, text: async () => text};
};
function legacyPage(html: string, href: string) {
    const dom = new JSDOM(html, {url: href, runScripts: 'outside-only', pretendToBeVisual: true}), w = dom.window as any;
    Object.defineProperty(w, 'TextEncoder', {value: TextEncoder});
    Object.defineProperty(w, 'APIGEE_ENDPOINT', {value: 'https://apis.ihg.com/', configurable: true});
    Object.defineProperty(w, 'APIGEE_APIKEY_VALUE', {value: keyCanary, configurable: true});
    Object.defineProperty(w, 'IHG_Page', {value: {Data: {brand: '6c', language: 'en', country: 'us', locale: 'us/en'}}, configurable: true});
    return {dom, w, fn: (source: string) => vm.runInContext('(' + source + ')', dom.getInternalVMContext())};
}
const plain = (value: unknown) => JSON.parse(JSON.stringify(value));
export async function legacyOffers(payload: unknown, query: IhgPriceQuery, property: IhgPropertyProjection, resolved = resolvedLabel): Promise<IhgOffersPageResult> {
    const href = resultsHref(resolved, {checkIn: query.checkIn, checkOut: query.checkOut, adults: query.adults}), f = legacyPage('<main></main>', href);
    Object.defineProperty(f.w, 'fetch', {value: async () => response(200, payload)});
    try { return plain(await f.fn(sources.offers)(href, href, query, resolved, property)); } finally { f.w.close(); }
}
export async function legacyCatalog(destinations: unknown, catalog: unknown, query: IhgPriceQuery, name: string | null, brand: string | null, maxDistanceKm: number, resolved = resolvedLabel) {
    const href = resultsHref(resolved, {checkIn: query.checkIn, checkOut: query.checkOut, adults: query.adults}), f = legacyPage('<main></main>', href);
    let calls = 0;
    Object.defineProperty(f.w, 'fetch', {value: async () => response(200, ++calls === 1 ? destinations : catalog)});
    try { return plain(await f.fn(sources.catalog)(href, query, resolved, name, brand, 0, maxDistanceKm)); } finally { f.w.close(); }
}
/** The engine side: the same payload through the real primitives, rebuilt and projected. */
export async function engineOffers(payload: unknown, query: IhgPriceQuery, property: IhgPropertyProjection, resolved = resolvedLabel): Promise<IhgOffersPageResult> {
    const href = resultsHref(resolved, {checkIn: query.checkIn, checkOut: query.checkOut, adults: query.adults});
    const f = primitiveFixture({provider: 'ihg', href, html: '', extended: true});
    try {
        f.win.eval("window.APIGEE_ENDPOINT='https://apis.ihg.com/';window.APIGEE_APIKEY_VALUE='" + keyCanary + "';window.IHG_Page={Data:{brand:'6c',language:'en',country:'us',locale:'us/en'}}");
        f.win.fetch = async () => new Response(JSON.stringify(payload), {headers: {'content-type': 'application/json'}});
        const document = await f.pin();
        const input = {products: [{productCode: 'SR', guestCounts: [{otaCode: 'AQC10', count: query.adults}, {otaCode: 'AQC8', count: 0}], startDate: query.checkIn, endDate: query.checkOut, quantity: 1}], startDate: query.checkIn, endDate: query.checkOut, hotelMnemonics: [property.code], rates: {ratePlanCodes: [{internal: 'IVANI'}]}, options: {disabilityMode: 'ACCESSIBLE_AND_NON_ACCESSIBLE', returnAdditionalRatePlanDescriptions: true, includePackageDetails: true, includeTaxDetails: true}};
        const observation = await f.execute('fetch.read', {document, endpoint: 'ihg.offers', input, salt, maxBodyBytes: 4 * 1024 * 1024}) as Observation;
        return plain(projectIhgOffers(rebuildTree(observation), query, property));
    } finally { f.close(); }
}
export async function legacyAccount(html: string, setup: (window: any) => void = () => {}): Promise<unknown> {
    const href = 'https://www.ihg.com/hotels/us/en/reservation', f = legacyPage(html, href), w = f.w;
    w.HTMLElement.prototype.getClientRects = function () { return this.closest('[hidden]') ? [] : [{}]; };
    Object.defineProperty(w.HTMLElement.prototype, 'innerText', {configurable: true, get() {
        const walker = w.document.createTreeWalker(this, w.NodeFilter.SHOW_TEXT), parts: string[] = [];
        for (let node = walker.nextNode(); node; node = walker.nextNode()) if (!node.parentElement?.closest('[hidden]')) parts.push(node.textContent ?? '');
        return parts.join(' ');
    }});
    setup(w);
    try { return plain(await f.fn(sources.account)(href, 'inspect')); } finally { w.close(); }
}

/** The catalog through the real primitives: destinations (continuation), then the registered catalog read. */
export async function engineCatalog(destinations: unknown, catalog: unknown, query: IhgPriceQuery, name: string | null, brand: string | null, maxDistanceKm: number, resolved = resolvedLabel) {
    const href = resultsHref(resolved, {checkIn: query.checkIn, checkOut: query.checkOut, adults: query.adults});
    const f = primitiveFixture({provider: 'ihg', href, html: '', extended: true});
    try {
        f.win.eval("window.APIGEE_ENDPOINT='https://apis.ihg.com/';window.APIGEE_APIKEY_VALUE='" + keyCanary + "';window.IHG_Page={Data:{brand:'6c',language:'en',country:'us',locale:'us/en'}}");
        let calls = 0;
        f.win.fetch = async () => new Response(JSON.stringify(++calls === 1 ? destinations : catalog), {headers: {'content-type': 'application/json'}});
        const document = await f.pin();
        const rows = await f.execute('fetch.read', {document, endpoint: 'ihg.destinations', input: {destination: query.destination, chainCode: '6c', 'ihg-language': 'us/en'}, salt, continuation: 'ihg.destinations-catalog'}) as Observation;
        const row = selectResultsDestination(rows, resolved);
        if ('status' in row) return plain({status: row.status, phase: row.phase});
        const input = {detailsInput: {rebrandStartDate: query.checkIn, geoLocationDistance: {distanceType: 'STRAIGHT_LINE', distanceUnit: 'MI'}, size: 120, sortBy: 'DISTANCE'}};
        const observation = await f.execute('fetch.read', {document, endpoint: 'ihg.catalog', input, salt, configurationSource: rows.result, privateInputs: [{pair: 'ihg.search-context', result: rows.result, indices: [row.index]}]}) as Observation;
        const parsed = parseIhgCatalog(observation, {query, resolved, name, brand, maxDistanceKm, extent: 'provider-defined'});
        return plain('status' in parsed ? {status: (parsed as IhgFailure).status, phase: (parsed as IhgFailure).phase} : {status: 'ready', phase: 'property-projection', resolvedDestination: parsed.resolvedDestination, properties: parsed.properties, coverage: parsed.coverage});
    } finally { f.close(); }
}

/** The account page through the real primitives: one `ihg.account` read, interpreted by the engine. */
export async function engineAccount(html: string, setup: (window: any) => void = () => {}) {
    const f = primitiveFixture({provider: 'ihg', href: 'https://www.ihg.com/hotels/us/en/reservation', html, extended: true});
    try {
        setup(f.win);
        const document = await f.pin();
        const observation = await f.execute('sdk.read', {document, operation: 'ihg.account', salt}) as Observation;
        const state = interpretAccount(observation);
        return plain({state: state.state, ...'stage' in state && state.stage ? {stage: state.stage} : {}, ...'digest' in state && state.digest ? {digest: state.digest} : {}});
    } finally { f.close(); }
}
