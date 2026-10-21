import {buildMarriottDirectResultsUrl, type MarriottPublicQuery} from '../../../../browser-extension/src/hotel/providers/marriott/query.js';
import {ConnectorError} from '../../connector/client.js';
import {HotelError} from '../../errors.js';
import type {HotelPageRead, LayerContext, LayerReader, Rate, RoomPageRead, RoomType, SearchHotel, SearchPage, ShownAmount} from '../../layers/reader.js';
import {normalName} from '../../layers/names.js';
import {pageSeams, timedOutReason} from '../../connector/page-budget.js';
import type {LayerQuery} from '../../layers/request.js';
import {distanceScanPolicies} from '../../distance-core.js';
import {commandSignal, runWork} from '../connector-run.js';
import {MarriottAccountDriver} from './connector-account.js';
import {marriottAccountMethods, marriottSearchMethods, MarriottBrowser, MarriottPacer, marriottTiming, notMember, type DocumentHandle, type TabHandle, type TabState} from './connector-browser.js';
import {marriottNamedCards, marriottRoomNames, modalLinks, pointsOffer, roomsRendered, roomStay, sessionExpired, totalOf, type V2Slide} from './connector-rooms.js';
import {rateCancellation, roomMode, showTaxes, switchRoomMode} from './connector-room-modes.js';
import {randomHex} from '../../../../browser-extension/src/hotel/connector/transport/wire.js';
import {readMarriottResults, resultsRead, settledRequestedStay} from './connector-results.js';
import {labelMarriottAccountError} from './errors.js';
import type {MarriottPublicPricePage} from './protocol.js';
import type {DomCard} from './results-dom.js';
import type {Method} from '../../../../browser-extension/src/hotel/connector/contract.js';

/** Engine method lists: public search plus the session proof and the human sign-in. */
export const marriottMethods = [...new Set([...marriottSearchMethods, ...marriottAccountMethods])] as readonly Method[];

/** Marriott's layered reads (plan step 2). Each call is one live provider run: session proof, the
 * paced page work in owned tabs (closed before the final proof), session proof. */

/** A results card's private record: its property code and the hotel page link the card gives. */
export interface MarriottHotelRef {code: string; hotel: string | null}

const publicQuery = (query: LayerQuery): MarriottPublicQuery => ({destination: query.destination, checkIn: query.checkIn, checkOut: query.checkOut, adults: query.adults});
const maxDistanceKm = (query: LayerQuery) => query.maxDistance === undefined ? distanceScanPolicies.marriott.defaultMaxDistanceKm : query.distanceUnit === 'mi' ? query.maxDistance * 1.609344 : query.maxDistance;
const clean = (text: string) => text.replace(/‌/g, '').replace(/\s+/g, ' ').trim();

/** One session-checked run with owned tabs, all closed before the final proof. */
/** A failure of the page work keeps a `marriott-public-…` step, so it is never labelled as an account step. */
function pageStep(error: unknown): unknown {
    const step = (code: string) => 'marriott-public-' + code.toLowerCase().replace(/_/g, '-');
    if (error instanceof HotelError) return error.step ? error : new HotelError(error.code, step(error.code));
    if (!(error instanceof ConnectorError)) return error;
    if (error.code === 'timeout') return new HotelError('HOTEL_PAGE_TIMEOUT', step('timeout'));
    if (error.code === 'access-denied' || error.code === 'rate-limited') return new HotelError('ACCESS_DENIED', step(error.code));
    return error;
}
/** The run's owned tabs: `own` before any wait, `close` as soon as a page is read. */
export interface Tabs {own(tab: TabHandle): void; close(tab: TabHandle): Promise<void>}
async function run<T>(profile: string, context: LayerContext, work: (b: MarriottBrowser, tabs: Tabs) => Promise<T>): Promise<T> {
    const {signal, dispose} = commandSignal(context.signal);
    let driver: MarriottAccountDriver | undefined;
    try {
        return await runWork({source: 'marriott', profile, methods: marriottMethods, driver: () => driver = new MarriottAccountDriver(context.connector?.marriottTiming), signal, onHumanLogin: context.onHumanLogin, seams: context.connector, invocation: context.invocation}, async op => {
            const timing = context.connector?.marriottTiming ?? marriottTiming, b = new MarriottBrowser(op, timing);
            if (timing.pageGapMs) b.pacer = new MarriottPacer(timing.pageGapMs);
            const owned = new Set<TabHandle>();
            const close = async (tab: TabHandle) => { owned.delete(tab); if (!await b.close(tab).catch(() => false)) throw new HotelError('HOTEL_CLEANUP_FAILED'); };
            try { return await work(b, {own: tab => owned.add(tab), close}); }
            catch (error) { throw pageStep(error); }
            finally { for (const tab of [...owned]) await close(tab); }
        });
    } catch (error) { throw driver ? labelMarriottAccountError(error, driver.trace) : error; }
    finally { dispose(); }
}

/** Live 2026-10-21: one hotel's page over the 20 s page step failed a whole 4- and 9-hotel list. Such a
 * timeout leaves only that hotel (or its pairs) not read while the operation is live; access,
 * account and every other error still stop the run. */
const slow = (b: Pick<MarriottBrowser, 'op'>, error: unknown): boolean => {
    let live = false;
    try { b.op.check(); live = true; } catch { /* stopped or past the operation's end */ }
    return error instanceof ConnectorError && error.code === 'timeout' && live;
};
export async function unlessSlow<T>(b: Pick<MarriottBrowser, 'op'>, work: () => Promise<T>): Promise<T | {status: 'not read'; reason: string; timedOut: true}> {
    try { return await work(); }
    catch (error) {
        if (!slow(b, error)) throw error;
        return {status: 'not read', reason: timedOutReason(), timedOut: true};
    }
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
 * no address (a short description instead), so no location is printed here. Only page 1 is read
 * (the nearest results); its cards render lazily. */
export function marriottSearchPage(page: MarriottPublicPricePage, cards: ReadonlyMap<string, DomCard>): SearchPage {
    const hotels = page.properties.map((property): SearchHotel => {
        const card = cards.get(property.propertyCode)!;
        const distance = /(\d+(?:\.\d+)?\s*mi) from destination/.exec(card.text)?.[1];
        return {name: property.name, ...distance ? {distance: `${distance} from destination`} : {}, price: cardPrice(card), ref: {code: property.propertyCode, hotel: card.hotel ?? null} satisfies MarriottHotelRef};
    });
    const {catalog, maxDistanceKm} = page.coverage;
    const km = Math.round(maxDistanceKm * 10) / 10;
    const size = page.pagination.to - page.pagination.from + 1;
    const extent = catalog.stopReason === 'completed' ? `every result within ${km} km read`
        : page.candidateCount < size ? `the nearest ${page.candidateCount} results as the page rendered them; the other ${catalog.hotels - page.candidateCount} are not read`
        : `the first results page (the nearest ${size}) read; later pages are not read`;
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
    b.stepEnd = Date.now() + pageSeams.stepMs;
    const created = await b.call('tab.create', {href, intentId: randomHex()}), tab = created.tab as TabHandle;
    tabs.own(tab);
    let candidate: string | null = null, titled: string | null = null, state: TabState;
    for (;;) {
        state = await b.call('tab.state', {tab});
        if (sessionExpired(state.href)) throw new HotelError('SITE_CHANGED');
        // Marriott's edge block page (title "Access Denied"; live 2026-10-20 on availabilityCalendar.mi,
        // which then never redirects): the provider stops here. Each complete document's title once.
        if (state.document && state.ready === 'complete' && titled !== state.document.id) {
            titled = state.document.id;
            if (/^access denied$/i.test(await titleOf(b, state.document as DocumentHandle))) throw new HotelError('ACCESS_DENIED');
        }
        const key = state.document && state.ready === 'complete' && accept(state) ? state.document.id : null;
        if (key !== null && key === candidate) break;
        candidate = key;
        await b.pause(500);
    }
    return {tab, state};
}
/** Live 2026-10-21: rendered in a visible window, the overview page passes the default 12,000-node read
 * bound before its amenities; its reads walk up to the channel's maximum. */
const maxNodes = 24000;
const rows = async (b: MarriottBrowser, document: DocumentHandle, selector: string, limit = 200) => (await b.call('dom.read', {document, selector, fields: ['text'], limit, maxTextPerRow: 2000, maxNodes})).rows.map(row => clean(row.text ?? '')).filter(Boolean);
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
                const gettingHere = await rows(b, document, '[class*="getting-here__left"] p', 20), sections = await rows(b, document, `main .aem-GridColumn:not(.responsivegrid)${notMember}`);
                return overviewOf(amenities, information, gettingHere, sections);
            }
            await b.pause(1000);
            document = ((await b.call('tab.state', {tab})).document as DocumentHandle | null) ?? document;
        }
    } finally { b.stepEnd = undefined; await tabs.close(tab); }
}
/** Live 2026-10-21: the room page renders its first 2 room cards; the others stay empty shells in the
 * connector's background tab, whatever is scrolled. */
export const roomCoverage = (shown: number, cards: number) => `${shown} of the ${cards} room types on the room page are listed; Marriott renders the others only in a visible tab, so they were not read.`;
/** The hotel's room page by its dated link: the stay proven by the page, then its room types. */
async function readRoomTypes(b: MarriottBrowser, tabs: Tabs, hotel: SearchHotel, query: LayerQuery): Promise<{rooms: RoomType[]; coverage?: string} | string> {
    const ref = hotel.ref as MarriottHotelRef;
    const {tab, state} = await openPage(b, tabs, marriottDatedLink(ref.code, query), state => state.route === 'marriott.rooms');
    try {
        const document = state.document as DocumentHandle;
        await roomsRendered(b, document, b.stepEnd! - 8000);
        if (!(await roomStay(b, document, publicQuery(query), ref.code, hotel.name)).stay) return 'the room page did not show the requested stay';
        const {names, cards} = await marriottRoomNames(b, document, b.stepEnd!);
        return {rooms: names.map(name => ({name, ref: {name}})), ...cards > names.length ? {coverage: roomCoverage(names.length, cards)} : {}};
    } finally { b.stepEnd = undefined; await tabs.close(tab); }
}

/** One stay figure in points without a cash part, else null. The card's own fee label ("30 USD daily
 * Destination Fee", live 2026-10-20 points slides) is no cash part of the reward; points + cash is. */
export function stayPoints(offer: string): string | null {
    const text = offer.replace(/(?:Includes )?[\d,]+(?:\.\d{2})? USD [A-Za-z ]{1,40} Fee\b/g, ' ');
    if (/USD|\$|\bcash\b/i.test(text)) return null;
    const figures = new Set([...text.matchAll(/(\d[\d,]*)\s?Points\s?\/\s?Stay/gi)].map(match => match[1]!));
    return figures.size === 1 ? [...figures][0]! : null;
}
/** A rate's private record: the mode it was read in, its slide's position in its room card and the
 * slide's own title, audience and description. */
interface MarriottRateRef {mode: 'cash' | 'points'; slide: number; title: string; audience: string | null; description: string | null}
/** The slide a saved rate was listed as: the same position showing the same rate, else none. */
export function listedSlide(slides: readonly V2Slide[], ref: MarriottRateRef): V2Slide | undefined {
    const slide = slides[ref.slide];
    return slide && slide.title === ref.title && slide.audience === ref.audience && slide.description === ref.description ? slide : undefined;
}
/** One rate slide as shown (live 2026-10-20 RateCardV2: title, audience such as "Member Rate", an
 * optional description, "237USD Avg / Night", "712 Total Per Room", its own cancellation line). */
export function slideRate(slide: V2Slide, mode: 'cash' | 'points', taxes: boolean, position = 0): Rate | null {
    if (!slide.title) return null;
    const label = slide.description ? `${slide.title} (${slide.description})` : slide.title, qualifier = [slide.audience, mode].filter(Boolean).join('; ');
    const ref: MarriottRateRef = {mode, slide: position, title: slide.title, audience: slide.audience, description: slide.description};
    let amount: ShownAmount;
    if (mode === 'cash') {
        const total = totalOf(slide.text);
        if (!total || !slide.price) return null;
        amount = {amount: total.replace(/ Total Per Room$/, ''), unit: `Total Per Room (${slide.price})`, taxes: taxes ? 'taxes and fees included ("Show with taxes and fees" on)' : 'taxes and fees not shown', label: taxes ? 'complete total verified' : 'as listed'};
    } else {
        // Points mode also lists the cash rates; only a slide priced in points for the stay is a reward rate.
        const points = stayPoints(pointsOffer(slide) ?? '');
        if (!points) return null;
        amount = {amount: points, unit: 'Points / Stay', label: 'cash taxes/fees unverified'};
    }
    return {label, qualifier, amount, ...slide.policy ? {cancellation: slide.policy} : {}, payment: mode === 'cash' ? 'cash' : 'points', ref};
}
/** M-3 (live 2026-10-21): a card's "Room Details" link opens the room's own page: an overview line,
 * then feature lists under headings (Room Overview, Beds and Bedding, Room Features, Bath, ...). */
export function roomDetails(rows: {tag?: string; text: string}[]): {description?: string; features: string[]} {
    const keep = new Set(['Room Overview', 'Beds and Bedding', 'Room Features', 'Bath and Bathroom Features']);
    let heading = '', description: string | undefined;
    const features: string[] = [];
    for (const row of rows) {
        if (row.tag === 'p') description ??= row.text;
        else if (row.tag === 'h2') heading = row.text;
        else if (row.tag === 'li' && keep.has(heading)) features.push(row.text);
    }
    return {...description ? {description} : {}, features};
}
const href = (row: {attributes?: {name: string; value: string}[]}) => row.attributes?.find(a => a.name === 'href')?.value;
/** Each card's Room Details link, by card name (rows in document order: a card, then its link). */
async function detailLinks(b: MarriottBrowser, document: DocumentHandle): Promise<Map<string, string>> {
    const read = await b.call('dom.read', {document, selector: '[data-testid="RateCardV2"] h3.room-name, [data-testid="RateCardV2"] a.room-detail-link', fields: ['text', 'tag', 'attributes'], attributeNames: ['href'], limit: 200, maxTextPerRow: 200});
    const links = new Map<string, string>();
    let name: string | null = null;
    for (const row of read.rows) {
        if (row.tag === 'h3') name = clean(row.text ?? '');
        else if (name && href(row) && !links.has(normalName(name))) links.set(normalName(name), new URL(href(row)!, 'https://www.marriott.com').href);
    }
    return links;
}
async function readDetails(b: MarriottBrowser, tabs: Tabs, link: string): Promise<{description?: string; features: string[]}> {
    const {tab, state} = await openPage(b, tabs, link, () => true);
    try {
        const read = await b.call('dom.read', {document: state.document as DocumentHandle, selector: 'p.m-message-info, .tile-room-details-features h2, .tile-room-details-features li', fields: ['text', 'tag'], limit: 200, maxTextPerRow: 400, maxNodes});
        return roomDetails(read.rows.map(row => ({tag: row.tag, text: clean(row.text ?? '')})).filter(row => row.text));
    } finally { b.stepEnd = undefined; await tabs.close(tab); }
}
/** The account page's wallet balance (live 2026-10-21, /loyalty/myAccount/default.mi): the
 * `.points_wrapper` block labelled "Points Balance" and its one `points-balance-value` figure. */
export function accountPoints(wrappers: string[], values: string[]): string | null {
    const figures = values.filter(value => /^\d[\d,]*$/.test(value));
    return wrappers.length === 1 && /^Points Balance\b/.test(wrappers[0]!) && figures.length === 1 ? figures[0]! : null;
}
type Pair = Parameters<LayerReader['rooms']>[0]['rooms'][number];
/** Each requested mode's outcome for one room beyond its rates, so a mode not read never looks like a
 * mode without rates (live 2026-10-21 Element/Aloft Miami: cash+points printed only "N rates (cash)").
 * A mode not read: its switch or stay (`skipped`), never reached, or its card did not open its rates
 * (`opened`); a mode read without a rate of it: "no <mode> rates listed". */
export function modeNotes(payments: string[], modes: readonly ('cash' | 'points')[], skipped: ReadonlyMap<'cash' | 'points', string>, opened: ReadonlySet<'cash' | 'points'>, found: readonly Rate[], late: ReadonlySet<'cash' | 'points'> = new Set()): string[] {
    return (['cash', 'points'] as const).filter(mode => payments.includes(mode)).flatMap(mode => {
        if (skipped.has(mode)) return [`${mode} not read: ${skipped.get(mode)}`];
        if (!modes.includes(mode) || [...skipped.keys()].some(other => modes.indexOf(other) < modes.indexOf(mode))) return [`${mode} not read: an earlier mode switch on the room page failed`];
        if (!opened.has(mode)) return [`${mode} not read: ${late.has(mode) ? timedOutReason() : `the room card did not open its rates in ${mode} mode`}`];
        return found.some(rate => rate.payment === mode) ? [] : [`no ${mode} rates listed`];
    });
}
/** Level 3 for one hotel's named rooms on its room page: cash (taxes shown) and points as the query
 * asks, each mode one read of the named cards only, then each room's own details page. A verify pair
 * keeps its saved rates: only its rates' modes are read, to open their Rate Details. */
async function readHotelRooms(b: MarriottBrowser, tabs: Tabs, pairs: Pair[], query: LayerQuery, payments: string[]): Promise<RoomPageRead[]> {
    const hotel = pairs[0]!.hotel, ref = hotel.ref as MarriottHotelRef, names = pairs.map(pair => pair.room.name), seen = new Set<string>(), fresh = pairs.some(pair => !pair.listed);
    const {tab, state} = await openPage(b, tabs, marriottDatedLink(ref.code, query), state => state.route === 'marriott.rooms');
    let document = state.document as DocumentHandle;
    const notRead = (reason: string): RoomPageRead[] => pairs.map(() => ({status: 'not read', reason}));
    // Each verify rate's (the requested selection's) Rate Details outcome; `done` once it reached an explicit one.
    const rates = new Map<string, Rate[]>(names.map(name => [normalName(name), []])), verified = new Map<Rate, {text: string; done: boolean}>();
    // Per requested mode, why it was not read (whole page), and per room the modes whose card opened its rates.
    const skipped = new Map<'cash' | 'points', string>(), late = new Set<'cash' | 'points'>(), opened = new Map<string, Set<'cash' | 'points'>>(names.map(name => [normalName(name), new Set()]));
    let listed: string[] = [], links = new Map<string, string>(), taxes = false, modes: ('cash' | 'points')[] = [];
    try {
        await roomsRendered(b, document, b.stepEnd! - 8000);
        if (!(await roomStay(b, document, publicQuery(query), ref.code, hotel.hotel)).stay) return notRead('the room page did not show the requested stay');
        links = await detailLinks(b, document);
        const current = await roomMode(b, document) === 'points' ? 'points' : 'cash';
        // A verify pair keeps its saved rates: its modes are those of the rates to verify.
        const wanted = (['cash', 'points'] as const).filter(mode => fresh && payments.includes(mode) || pairs.some(pair => pair.verify.some(rate => (rate.ref as MarriottRateRef).mode === mode)));
        modes = [...wanted.filter(mode => mode === current), ...wanted.filter(mode => mode !== current)];
        // A page step over its time ends this page's work: that mode and the later ones are late (not
        // read further, never renewed); what the earlier steps read stands.
        for (const [i, mode] of modes.entries()) try {
            if (mode !== current || i > 0) {
                await b.paceReady();
                b.stepEnd = Date.now() + pageSeams.stepMs;
                // A mode the page did not switch to is not read; the modes already read keep their rates.
                // A refusal during the switch (live 2026-10-21: internal-error from the departed room
                // document) is such a mode, never the provider's failure; cancellation, the page step's
                // end and access stops keep their meaning.
                let switched: Awaited<ReturnType<typeof switchRoomMode>> | {reason: string};
                try { switched = await switchRoomMode(b, tab, document, mode, b.stepEnd - 8000, seen); }
                catch (error) {
                    if (!(error instanceof ConnectorError) || ['cancelled', 'timeout', 'access-denied', 'rate-limited'].includes(error.code)) throw error;
                    switched = {reason: error.code};
                }
                if ('reason' in switched) { skipped.set(mode, `the room page did not switch to ${mode} (${switched.reason})`); break; }
                document = switched.document;
                if (!(await roomStay(b, document, publicQuery(query), ref.code, hotel.hotel)).stay) { skipped.set(mode, `the room page in ${mode} mode did not show the requested stay`); break; }
            }
            if (mode === 'cash' && fresh) {
                await b.paceReady();
                b.stepEnd = Date.now() + pageSeams.stepMs;
                const shown = await showTaxes(b, tab, document, b.stepEnd - 8000);
                document = shown.document; taxes = shown.checked;
            }
            // The View Rates clicks are paced loads: one page step, never renewed for this page.
            await b.paceReady();
            b.stepEnd = Date.now() + pageSeams.stepMs;
            const read = await marriottNamedCards(b, document, names, b.stepEnd, mode);
            if (read.late) late.add(mode);
            for (const name of read.listed) if (!listed.includes(name)) listed.push(name);
            for (const [name, {slides}] of read.cards) { rates.get(name)?.push(...slides.flatMap((slide, i) => slideRate(slide, mode, taxes, i) ?? [])); opened.get(name)?.add(mode); }
            // Rate Details for the rates to verify that were read in this mode, within the cards' page step;
            // a dialog not reached in it stays unread.
            const wanted = pairs.flatMap(pair => pair.verify.map(rate => ({pair, rate, ref: rate.ref as MarriottRateRef}))).filter(entry => entry.ref.mode === mode);
            if (wanted.length && Date.now() + 3000 >= b.stepEnd) late.add(mode);
            else if (wanted.length) {
                const positions = await modalLinks(b, document);
                for (const {pair, rate, ref: rateRef} of wanted) {
                    if (Date.now() + 3000 > b.stepEnd) { late.add(mode); break; }
                    const slides = read.cards.get(normalName(pair.room.name))?.slides, slide = slides && listedSlide(slides, rateRef);
                    // A card not read is no evidence of absence: a late read leaves the rate timed out,
                    // a card that did not open leaves it unread.
                    if (!slides && read.late) continue;
                    if (!slides && read.listed.some(value => normalName(value) === normalName(pair.room.name))) { verified.set(rate, {text: 'Rate Details not read: the room card did not open its rates.', done: false}); continue; }
                    const index = slide ? positions.get(normalName(pair.room.name) + '\n' + slide.text) : undefined;
                    if (index === undefined) { verified.set(rate, {text: 'Rate Details: this rate is no longer listed on the room page.', done: true}); continue; }
                    const detail = await rateCancellation(b, document, index, Math.min(b.stepEnd - 1000, Date.now() + 6000));
                    const opened = detail.stage !== 'link-missing' && detail.stage !== 'dialog-missing';
                    verified.set(rate, {text: detail.policy ? `Rate Details: ${detail.policy}` : opened ? `Rate Details opened; it shows no cancellation terms (${detail.stage}).` : `Rate Details did not open (${detail.stage}).`, done: opened});
                }
            }
        } catch (error) {
            if (!slow(b, error)) throw error;
            for (const later of modes.slice(i)) late.add(later);
            break;
        }
    } finally { b.stepEnd = undefined; await tabs.close(tab); }
    const pages: RoomPageRead[] = [];
    // Each pair on its own: a timed-out read marks only the pairs it left unread.
    const timedOut = (yes: boolean) => yes ? {timedOut: true as const} : {};
    for (const pair of pairs) {
        const name = normalName(pair.room.name), found = rates.get(name)!;
        const details = pair.verify.map(rate => verified.get(rate) ?? {text: late.has((rate.ref as MarriottRateRef).mode) ? `Rate Details not read: ${timedOutReason()}.` : 'Rate Details was not reached for this rate.', done: false, late: late.has((rate.ref as MarriottRateRef).mode)});
        if (pair.listed) { pages.push({...pair.listed, verified: details.map(detail => detail.text), ...details.every(detail => detail.done) ? {} : {complete: false}, ...timedOut(details.some(detail => 'late' in detail && detail.late))}); continue; }
        // A requested mode whose cards the time did not let open.
        const lateMode = (['cash', 'points'] as const).some(mode => payments.includes(mode) && late.has(mode) && !opened.get(name)!.has(mode));
        if (!listed.some(value => normalName(value) === name)) {
            // Absence only from a room list read in full; a list cut short by time is not read.
            pages.push(listed.length && !late.size ? {status: 'no longer listed', listed} : {status: 'not read', reason: late.size ? timedOutReason() : [...skipped.values()][0] ?? 'the room page listed no room cards', ...timedOut(late.size > 0)});
            continue;
        }
        const notes = modeNotes(payments, modes, skipped, opened.get(name)!, found, late);
        if (!found.length) { pages.push({status: 'not read', reason: ['the room card showed no rates', ...notes].join('; '), ...timedOut(lateMode)}); continue; }
        let room: {description?: string; features: string[]} = {features: []}, detailsLate = false;
        if (links.get(name)) try { room = await readDetails(b, tabs, links.get(name)!); } catch (error) { if (!slow(b, error)) throw error; detailsLate = true; }
        // A requested mode or the room details not read leaves the pair incomplete: printed, not saved, and in Retry.
        pages.push({status: 'read', summary: `${[`${found.length} rates (${[...new Set(found.map(rate => rate.payment))].join(' and ')})`, ...found.some(rate => rate.payment === 'cash') ? [taxes ? 'cash totals include taxes and fees' : 'cash totals without verified taxes and fees'] : [], ...notes, ...detailsLate ? [`room details not read: ${timedOutReason()}`] : []].join('; ')}.`, ...room, rates: found,
            verified: details.map(detail => detail.text), ...notes.some(note => / not read: /.test(note)) || detailsLate ? {complete: false} : {}, ...timedOut(lateMode || detailsLate)});
    }
    return pages;
}

/** Level 1 inside a proven run: the direct results page of the query, page 1's rendered cards. An
 * exact HTTP-success static shell (live 0.3 r3, bfec7b0) is loaded once more in a new tab. */
export async function readMarriottSearch(b: MarriottBrowser, tabs: Tabs, query: LayerQuery, retry = true): Promise<SearchPage> {
    const q = publicQuery(query), href = buildMarriottDirectResultsUrl(q)!, began = Date.now(), deadline = began + b.timing.cashBudgetMs;
    const until = Math.min(deadline, Date.now() + b.timing.navigationMs), opened = await b.open('marriott.search', href, until, resultsRead, tabs.own);
    if (opened.state.route !== 'marriott.search' || !await settledRequestedStay(b, opened.document, q, q.destination, until)) throw new HotelError('SITE_CHANGED', 'marriott-public-site-changed:stage=direct-settle');
    const cards = new Map<string, DomCard>();
    const read = await readMarriottResults(b, opened.tab, opened.document, q, {label: q.destination, maxDistanceKm: maxDistanceKm(query), name: query.name ?? null, brand: query.brand ?? null, cards, short: true, reload: href}, deadline);
    if (read.staticShell && retry) { await tabs.close(opened.tab); return readMarriottSearch(b, tabs, query, false); }
    // The wait ran out with no refusal and no static shell: the page was too slow, not contradictory.
    if (read.expired && !read.staticShell && read.page.status === 'query-unverified') throw new HotelError('HOTEL_PAGE_TIMEOUT', 'marriott-public-timeout');
    if (read.page.status !== 'ready') throw new HotelError(pageCodes[read.page.status], 'marriott-public-' + read.page.status + ':stage=price-read');
    return marriottSearchPage(read.page, cards);
}

export const marriottLayers: LayerReader = {
    search: (input, context) => run(input.profile, context, (b, tabs) => readMarriottSearch(b, tabs, input.query)),
    /** Level 2 per hotel: its overview page (address, amenities, its text for the extractor), then its
     * room page by the dated link for the room-type index (names only, no prices). */
    open: (input, context) => run(input.profile, context, async (b, tabs) => {
        const read: HotelPageRead[] = [];
        for (const hotel of input.hotels) {
            const page = await unlessSlow(b, async (): Promise<HotelPageRead> => {
                const ref = hotel.ref as MarriottHotelRef;
                if (!ref.hotel) return {status: 'not read', reason: 'the results card gave no hotel page link'};
                const capturedAt = new Date().toISOString(), overview = await readOverview(b, tabs, ref.hotel);
                if (typeof overview === 'string') return {status: 'not read', reason: overview};
                const rooms = await readRoomTypes(b, tabs, hotel, input.query), {address, amenities, text} = overview;
                return typeof rooms === 'string' ? {status: 'not read', reason: rooms} : {status: 'read', ...address ? {address} : {}, amenities, information: {text, capturedAt}, ...rooms, ref};
            });
            read.push(page);
        }
        return read;
    }),
    /** Level 3: the named rooms, one room page per hotel (in first-named order); every rate of each
     * named card, by mode; `verify` opens the rate's Rate Details. */
    rooms: (input, context) => run(input.profile, context, async (b, tabs) => {
        const groups = new Map<string, Pair[]>();
        for (const pair of input.rooms) groups.set(pair.hotel.hotel, [...groups.get(pair.hotel.hotel) ?? [], pair]);
        const pages = new Map<Pair, RoomPageRead>();
        for (const pairs of groups.values()) {
            const read = await unlessSlow(b, () => readHotelRooms(b, tabs, pairs, input.query, input.payments));
            pairs.forEach((pair, i) => pages.set(pair, Array.isArray(read) ? read[i]! : read));
        }
        return input.rooms.map(pair => pages.get(pair)!);
    }),
    /** The balance on the member's account page, read live (never cached). */
    points: (input, context) => run(input.profile, context, async (b, tabs) => {
        const {tab, state} = await openPage(b, tabs, 'https://www.marriott.com/loyalty/myAccount/default.mi', () => true);
        try {
            // The account page renders its balance after the document completes: polled within the page step.
            let balance: string | null = null;
            while (!balance && Date.now() + 2000 < b.stepEnd!) {
                const document = state.document as DocumentHandle;
                balance = accountPoints(await rows(b, document, '.points_wrapper', 4), await rows(b, document, '.points_wrapper [class*="points-balance-value"]', 4));
                if (!balance) await b.pause(1000);
            }
            if (!balance) throw new HotelError('SITE_CHANGED', 'marriott-public-points-missing');
            return {program: 'Marriott Bonvoy', balance: `${balance} points`};
        } finally { b.stepEnd = undefined; await tabs.close(tab); }
    }),
};
