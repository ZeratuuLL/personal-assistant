import {buildMarriottDirectResultsUrl, type MarriottPublicQuery} from '../../../../browser-extension/src/hotel/providers/marriott/query.js';
import {HotelError} from '../../errors.js';
import type {LayerContext, LayerReader, SearchHotel, SearchPage, ShownAmount} from '../../layers/reader.js';
import type {LayerQuery} from '../../layers/request.js';
import {defaultMarriottMaxDistanceKm} from '../../request.js';
import {commandSignal, runWork} from '../connector-run.js';
import {marriottMethods} from './account.js';
import {MarriottAccountDriver} from './connector-account.js';
import {MarriottBrowser, MarriottPacer, marriottTiming, type TabHandle} from './connector-browser.js';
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
async function run<T>(profile: string, context: LayerContext, work: (b: MarriottBrowser, owned: (tab: TabHandle) => void) => Promise<T>): Promise<T> {
    const {signal, dispose} = commandSignal(context.signal);
    let driver: MarriottAccountDriver | undefined;
    try {
        return await runWork({source: 'marriott', profile, action: 'search', methods: marriottMethods, driver: () => driver = new MarriottAccountDriver(context.connector?.marriottTiming), signal, onHumanLogin: context.onHumanLogin, seams: context.connector, invocation: context.invocation}, async op => {
            const timing = context.connector?.marriottTiming ?? marriottTiming, b = new MarriottBrowser(op, timing);
            if (timing.pageGapMs) b.pacer = new MarriottPacer(timing.pageGapMs);
            const tabs = new Set<TabHandle>();
            try { return await work(b, tab => tabs.add(tab)); }
            finally { for (const tab of tabs) if (!await b.close(tab).catch(() => false)) throw new HotelError('HOTEL_CLEANUP_FAILED'); }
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

export const marriottLayers: Partial<LayerReader> = {
    search: (input, context) => run(input.profile, context, async (b, owned) => {
        const q = publicQuery(input.query), href = buildMarriottDirectResultsUrl(q)!, began = Date.now(), deadline = began + b.timing.cashBudgetMs;
        const until = Math.min(deadline, Date.now() + b.timing.navigationMs), opened = await b.open('marriott.search', href, until, resultsRead, owned);
        if (opened.state.route !== 'marriott.search' || !await settledRequestedStay(b, opened.document, q, q.destination, until)) throw new HotelError('SITE_CHANGED');
        const cards = new Map<string, DomCard>();
        const read = await readMarriottResults(b, opened.tab, opened.document, q, {label: q.destination, maxDistanceKm: maxDistanceKm(input.query), name: input.query.name ?? null, brand: input.query.brand ?? null, cards, short: true, reload: href, firstPage: true}, deadline);
        if (read.page.status !== 'ready') throw new HotelError(pageCodes[read.page.status]);
        return marriottSearchPage(read.page, cards);
    }),
};
