import {buildMarriottDirectResultsUrl, type MarriottPublicQuery} from '../../../../browser-extension/src/hotel/providers/marriott/query.js';
import {HotelError} from '../../errors.js';
import {extractHotelInfo} from '../../layers/hotel-info.js';
import type {HotelPageRead, LayerContext, LayerReader, RoomType, SearchHotel, SearchPage, ShownAmount} from '../../layers/reader.js';
import {pageStepMs} from '../../connector/page-budget.js';
import type {LayerQuery} from '../../layers/request.js';
import {defaultMarriottMaxDistanceKm} from '../../request.js';
import {commandSignal, runWork} from '../connector-run.js';
import {marriottMethods} from './account.js';
import {MarriottAccountDriver} from './connector-account.js';
import {MarriottBrowser, MarriottPacer, marriottTiming, type DocumentHandle, type TabHandle, type TabState} from './connector-browser.js';
import {marriottRoomNames, roomsRendered, roomStay, sessionExpired} from './connector-rooms.js';
import {randomHex} from '../../../../browser-extension/src/hotel/connector/transport/wire.js';
import {readMarriottResults, resultsRead, settledRequestedStay} from './connector-results.js';
import {labelMarriottAccountError} from './errors.js';
import type {MarriottPublicPricePage} from './protocol.js';
import type {DomCard} from './results-dom.js';

/** Marriott's layered reads (plan step 2). Each call is one live provider run: session proof, the
 * paced page work in owned tabs (closed before the final proof), session proof. */

/** A results card's private record: its property code and the hotel page link the card gives. */
export interface MarriottHotelRef {code: string; hotel: string | null}

const publicQuery = (query: LayerQuery): MarriottPublicQuery => ({destination: query.destination, checkIn: query.checkIn, checkOut: query.checkOut, adults: query.adults});
const maxDistanceKm = (query: LayerQuery) => query.maxDistance === undefined ? defaultMarriottMaxDistanceKm : query.distanceUnit === 'mi' ? query.maxDistance * 1.609344 : query.maxDistance;
const clean = (text: string) => text.replace(/‌/g, '').replace(/\s+/g, ' ').trim();

/** One session-checked run with owned tabs, all closed before the final proof. */
/** The run's owned tabs: `own` before any wait, `close` as soon as a page is read. */
interface Tabs {own(tab: TabHandle): void; close(tab: TabHandle): Promise<void>}
async function run<T>(profile: string, context: LayerContext, work: (b: MarriottBrowser, tabs: Tabs) => Promise<T>): Promise<T> {
    const {signal, dispose} = commandSignal(context.signal);
    let driver: MarriottAccountDriver | undefined;
    try {
        return await runWork({source: 'marriott', profile, action: 'search', methods: marriottMethods, driver: () => driver = new MarriottAccountDriver(context.connector?.marriottTiming), signal, onHumanLogin: context.onHumanLogin, seams: context.connector, invocation: context.invocation}, async op => {
            const timing = context.connector?.marriottTiming ?? marriottTiming, b = new MarriottBrowser(op, timing);
            if (timing.pageGapMs) b.pacer = new MarriottPacer(timing.pageGapMs);
            const owned = new Set<TabHandle>();
            const close = async (tab: TabHandle) => { owned.delete(tab); if (!await b.close(tab).catch(() => false)) throw new HotelError('HOTEL_CLEANUP_FAILED'); };
            try { return await work(b, {own: tab => owned.add(tab), close}); }
            finally { for (const tab of [...owned]) await close(tab); }
        });
    } catch (error) { throw driver ? labelMarriottAccountError(error, driver.trace) : error; }
    finally { dispose(); }
}

const pageCodes = {'query-unverified': 'SITE_CHANGED', 'pricing-unavailable': 'PRICING_UNAVAILABLE', 'access-denied': 'ACCESS_DENIED', 'rate-limited': 'ACCESS_DENIED', challenge: 'VERIFICATION_REQUIRED', 'site-changed': 'SITE_CHANGED'} as const;

/** A card's starting price as shown (live 2026-10-21: "237USD / Night", sometimes followed by
 * "Includes 40 USD Destination Fee"; a sold-out card shows no cash link). */
export function cardPrice(card: DomCard): ShownAmount | 'no price shown' {
    const shown = /^(\d[\d,]*(?:\.\d{2})?)\s*(USD\s*\/\s*Night)$/i.exec(clean(card.cash[0] ?? ''));
    if (!shown) return 'no price shown';
    const fee = /Includes \d[\d,]*(?:\.\d{2})? USD [A-Za-z ]*?Fee\b/.exec(card.text)?.[0];
    return {amount: shown[1]!, unit: shown[2]!.replace(/\s*\/\s*/, ' / '), ...fee ? {taxes: fee} : {}, label: 'as listed'};
}
/** Level 1 from the results page (M-1): the cards show name, distance and a nightly from-price, but
 * no address (a short description instead), so no location is printed here. Only page 1's rendered
 * cards are read: live 2026-10-21 the page renders 10 of its 40 cards and, in the connector's
 * background tab, no scroll renders more (each further page alike), so later pages would list
 * hotels out of distance order. */
export function marriottSearchPage(page: MarriottPublicPricePage, cards: ReadonlyMap<string, DomCard>): SearchPage {
    const hotels = page.properties.map((property): SearchHotel => {
        const card = cards.get(property.propertyCode)!;
        const distance = /(\d+(?:\.\d+)?\s*mi) from destination/.exec(card.text)?.[1];
        return {name: property.name, ...distance ? {distance: `${distance} from destination`} : {}, price: cardPrice(card), ref: {code: property.propertyCode, hotel: card.hotel ?? null} satisfies MarriottHotelRef};
    });
    const {catalog, maxDistanceKm} = page.coverage;
    const km = Math.round(maxDistanceKm * 10) / 10;
    const extent = catalog.stopReason === 'completed' ? `every result within ${km} km read` : `the nearest ${page.candidateCount} results as the page rendered them; the others are not read (Marriott renders them only in a visible, scrolled tab)`;
    return {hotels, coverage: `${hotels.length} hotels shown of ${catalog.hotels} Marriott results; ${extent}.`};
}

/** M-2b (live 2026-10-21): with the site's search context set to other dates and 1 adult, this
 * dated link landed on the room page of the named hotel for the requested stay ("STAY DATES (3
 * NIGHTS) Mon, Nov 23Thu, Nov 26", "1 Room, 2 Guests", the requested stay's prices): no results seed
 * is needed. The room page header has no year; `roomStay` checks month, day, weekday and nights. */
export function marriottDatedLink(code: string, query: LayerQuery): string {
    const date = (iso: string) => `${iso.slice(5, 7)}/${iso.slice(8, 10)}/${iso.slice(0, 4)}`;
    return 'https://www.marriott.com/search/availabilityCalendar.mi?' + new URLSearchParams({propertyCode: code, fromDate: date(query.checkIn), toDate: date(query.checkOut), roomCount: '1', numAdultsPerRoom: String(query.adults), childrenCount: '0'});
}
const titleOf = async (b: MarriottBrowser, document: DocumentHandle) => clean((await b.call('dom.read', {document, selector: 'title', fields: ['text'], limit: 1, maxTextPerRow: 120})).rows[0]?.text ?? '');
/** One new paced tab on `href`, within one page step; the complete document read twice identically. */
async function openPage(b: MarriottBrowser, tabs: Tabs, href: string, accept: (state: TabState) => boolean): Promise<{tab: TabHandle; state: TabState}> {
    await b.load();
    b.stepEnd = Date.now() + pageStepMs;
    const created = await b.call('tab.create', {href, intentId: randomHex()}), tab = created.tab as TabHandle;
    tabs.own(tab);
    let candidate: string | null = null, state: TabState;
    for (;;) {
        state = await b.call('tab.state', {tab});
        if (sessionExpired(state.href)) throw new HotelError('SITE_CHANGED');
        const key = state.document && state.ready === 'complete' && accept(state) ? state.document.id : null;
        if (key !== null && key === candidate) break;
        candidate = key;
        await b.pause(500);
    }
    // Marriott's edge block page (title "Access Denied"): the provider stops here.
    if (/^access denied$/i.test(await titleOf(b, state.document as DocumentHandle))) throw new HotelError('ACCESS_DENIED');
    return {tab, state};
}
const rows = async (b: MarriottBrowser, document: DocumentHandle, selector: string, limit = 200) => (await b.call('dom.read', {document, selector, fields: ['text'], limit, maxTextPerRow: 2000})).rows.map(row => clean(row.text ?? '')).filter(Boolean);
/** M-2 (live 2026-10-21, JW Marriott Miami overview): amenities are
 * `li.hotel-experiences__property-amenities-list-item` ("Outdoor Pool Complimentary"), the hotel
 * information block (check-in, pets, parking with its fees) is `div.hotel-details.amenities-list`, the
 * address is the "Getting here" paragraph after the hotel name, and the page's content sections are
 * its non-wrapper grid columns (the extractor's source text). */
export interface Overview {address?: string; amenities: string[]; text: string}
export function overviewOf(amenities: string[], information: string[], gettingHere: string[], sections: string[]): Overview {
    const address = gettingHere.find((line, i) => i > 0 && /\d/.test(line) && line.includes(','));
    return {...address ? {address} : {}, amenities: [...new Set([...amenities, ...information.map(text => text.replace(/^HOTEL INFORMATION\s*/, 'Hotel information: '))])], text: sections.join('\n')};
}
async function readOverview(b: MarriottBrowser, tabs: Tabs, link: string): Promise<Overview | string> {
    const {tab, state} = await openPage(b, tabs, link, state => !!state.href && /\/overview\/?$/.test(new URL(state.href).pathname));
    try {
        let document = state.document as DocumentHandle;
        if (/page not found/i.test(await titleOf(b, document))) return 'the hotel page was not found';
        // The amenities render after the document completes: polled within the page step.
        for (;;) {
            const amenities = await rows(b, document, 'li.hotel-experiences__property-amenities-list-item'), information = await rows(b, document, 'div.hotel-details.amenities-list', 4);
            if (amenities.length && information.length || Date.now() + 3000 > b.stepEnd!) {
                const gettingHere = await rows(b, document, '[class*="getting-here__left"] p', 20), sections = await rows(b, document, 'main .aem-GridColumn:not(.responsivegrid)');
                return overviewOf(amenities, information, gettingHere, sections);
            }
            await b.pause(1000);
            document = ((await b.call('tab.state', {tab})).document as DocumentHandle | null) ?? document;
        }
    } finally { b.stepEnd = undefined; await tabs.close(tab); }
}
/** The hotel's room page by its dated link: the stay proven by the page, then its room types. */
async function readRoomTypes(b: MarriottBrowser, tabs: Tabs, hotel: SearchHotel, query: LayerQuery): Promise<RoomType[] | string> {
    const ref = hotel.ref as MarriottHotelRef;
    const {tab, state} = await openPage(b, tabs, marriottDatedLink(ref.code, query), state => state.route === 'marriott.rooms');
    try {
        const document = state.document as DocumentHandle;
        await roomsRendered(b, document, b.stepEnd! - 8000);
        if (!(await roomStay(b, document, publicQuery(query), ref.code, hotel.name)).stay) return 'the room page did not show the requested stay';
        return (await marriottRoomNames(b, document, b.stepEnd!)).map(name => ({name, ref: {name}}));
    } finally { b.stepEnd = undefined; await tabs.close(tab); }
}

export const marriottLayers: Partial<LayerReader> = {
    search: (input, context) => run(input.profile, context, async (b, tabs) => {
        const q = publicQuery(input.query), href = buildMarriottDirectResultsUrl(q)!, began = Date.now(), deadline = began + b.timing.cashBudgetMs;
        const until = Math.min(deadline, Date.now() + b.timing.navigationMs), opened = await b.open('marriott.search', href, until, resultsRead, tabs.own);
        if (opened.state.route !== 'marriott.search' || !await settledRequestedStay(b, opened.document, q, q.destination, until)) throw new HotelError('SITE_CHANGED');
        const cards = new Map<string, DomCard>();
        const read = await readMarriottResults(b, opened.tab, opened.document, q, {label: q.destination, maxDistanceKm: maxDistanceKm(input.query), name: input.query.name ?? null, brand: input.query.brand ?? null, cards, short: true, reload: href, firstPage: true}, deadline);
        if (read.page.status !== 'ready') throw new HotelError(pageCodes[read.page.status]);
        return marriottSearchPage(read.page, cards);
    }),
    /** Level 2 per hotel: its overview page (address, amenities, the extractor's text), then its room
     * page by the dated link for the room-type index (names only, no prices). */
    open: async (input, context) => {
        const pages = await run(input.profile, context, async (b, tabs) => {
            const read: (HotelPageRead | {status: 'read'; overview: Overview; rooms: RoomType[]; capturedAt: string})[] = [];
            for (const hotel of input.hotels) {
                const ref = hotel.ref as MarriottHotelRef;
                if (!ref.hotel) { read.push({status: 'not read', reason: 'the results card gave no hotel page link'}); continue; }
                const capturedAt = new Date().toISOString(), overview = await readOverview(b, tabs, ref.hotel);
                if (typeof overview === 'string') { read.push({status: 'not read', reason: overview}); continue; }
                const rooms = await readRoomTypes(b, tabs, hotel, input.query);
                read.push(typeof rooms === 'string' ? {status: 'not read', reason: rooms} : {status: 'read', overview, rooms, capturedAt});
            }
            return read;
        });
        // The extraction runs after the provider run, on the public page text only.
        return Promise.all(pages.map(async (page): Promise<HotelPageRead> => {
            if (!('overview' in page)) return page;
            const info = await extractHotelInfo({text: page.overview.text, capturedAt: page.capturedAt});
            const {address, amenities} = page.overview;
            return {status: 'read', ...address ? {address} : {}, amenities, information: info.status === 'ok' ? {text: info.text} : {failure: info.status === 'failed' ? info.reason : 'the hotel page has no text to read'}, rooms: page.rooms};
        }));
    },
};
