import {buildMarriottDirectResultsUrl, marriottRouteOf, type MarriottPublicQuery} from './site.js';
import {ConnectorError} from '../../connector/client.js';
import {HotelError} from '../../errors.js';
import type {HotelPageRead, LayerContext, LayerReader, Rate, RoomPageRead, RoomType, SearchHotel, SearchPage, ShownAmount} from '../../layers/reader.js';
import {normalName} from '../../layers/names.js';
import {pageSeams, timedOutReason} from '../../connector/page-budget.js';
import type {LayerQuery} from '../../layers/request.js';
import {distanceScanPolicies} from '../../distance-core.js';
import {commandSignal, runWork} from '../connector-run.js';
import {MarriottAccountDriver} from './connector-account.js';
import {MarriottBrowser, MarriottPacer, marriottTiming, notMember, type DocumentHandle, type TabHandle, type TabState} from './connector-browser.js';
import {clean, marriottNamedCards, marriottRoomNames, modalLinks, pointsOffer, roomsRendered, roomStay, sessionExpired, totalOf, type V2Slide} from './connector-rooms.js';
import {rateCancellation, roomMode, showTaxes, switchRoomMode} from './connector-room-modes.js';
import {randomHex} from '../../../../browser-extension/src/hotel/connector/transport/wire.js';
import {readMarriottResults, resultsRead, settledRequestedStay, type ResultsRead} from './connector-results.js';
import {labelMarriottAccountError} from './errors.js';
import type {MarriottPublicPricePage} from './protocol.js';
import {travelLink, travelSlug, type DomCard} from './results-dom.js';
import {trace} from '../../../../domain_api/request-trace.js';
import {sampleVisibility} from './read-visibility.js';
import {frontTurns, type FrontTurn} from '../../../../domain_api/front-turn.js';

/** Marriott's layered reads (plan step 2). Each call is one live provider run: session proof, the
 * paced page work in owned tabs (closed before the final proof), session proof. */

/** A results card's private record: its property code and the hotel page link the card gives.
 * `elsewhere`: the card's hotel page is on another website (results-dom.ts `otherSite`). */
export interface MarriottHotelRef {code: string; hotel: string | null; elsewhere?: true}
/** The hotel page part of a ref: a card naming another website outranks its www.marriott.com link. */
const hotelPage = (card: DomCard): Pick<MarriottHotelRef, 'hotel' | 'elsewhere'> =>
    card.elsewhere ? {hotel: null, elsewhere: true} : {hotel: card.hotel ?? null};

const publicQuery = (query: LayerQuery): MarriottPublicQuery => ({destination: query.destination, checkIn: query.checkIn, checkOut: query.checkOut, adults: query.adults});
const maxDistanceKm = (query: LayerQuery) => query.maxDistance === undefined ? distanceScanPolicies.marriott.defaultMaxDistanceKm : query.distanceUnit === 'mi' ? query.maxDistance * 1.609344 : query.maxDistance;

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
async function run<T>(profile: string | undefined, context: LayerContext, work: (b: MarriottBrowser, tabs: Tabs) => Promise<T>): Promise<T> {
    const {signal, dispose} = commandSignal(context.signal);
    let driver: MarriottAccountDriver | undefined;
    try {
        return await runWork({source: 'marriott', profile, driver: () => driver = new MarriottAccountDriver(context.connector?.marriottTiming), signal, onHumanLogin: context.onHumanLogin, seams: context.connector, invocation: context.invocation}, async op => {
            const timing = context.connector?.marriottTiming ?? marriottTiming, b = new MarriottBrowser(op, timing);
            if (timing.pageGapMs) b.pacer = new MarriottPacer(timing.pageGapMs);
            const owned = new Set<TabHandle>();
            const visitor = context.invocation?.signedOut === true;
            const close = async (tab: TabHandle) => {
                const stop = visitor ? await visitorStop(b, tab) : undefined;
                owned.delete(tab); if (!await b.close(tab).catch(() => false)) throw new HotelError('HOTEL_CLEANUP_FAILED');
                if (stop) throw stop;
            };
            try { return await work(b, {own: tab => owned.add(tab), close}); }
            catch (error) { throw pageStep(error); }
            finally { for (const tab of [...owned]) await close(tab); }
        });
    } catch (error) { throw driver ? labelMarriottAccountError(error, driver.trace) : error; }
    finally { dispose(); }
}

/** The time a visitor's look at a page before its tab closes may take. */
const visitorLookMs = 3000;
/** A signed-out run has no final proof to find a refusal or a challenge, so each page a visitor leaves
 * is looked at once before its tab closes (as Hilton's visitor leave samples its page): the edge block
 * title or a refusal marker is ACCESS_DENIED and a challenge marker VERIFICATION_REQUIRED, which stop
 * the run instead of a page timing out into a hotel not read. A look that cannot be taken finds nothing. */
export async function visitorStop(b: MarriottBrowser, tab: TabHandle): Promise<HotelError | undefined> {
    const outer = b.stepEnd;
    b.stepEnd = Date.now() + visitorLookMs;
    try {
        const state = await b.call('tab.state', {tab}), document = state.document as DocumentHandle | null | undefined;
        if (!document || state.ready !== 'complete') return undefined;
        if (/^access denied$/i.test(await titleOf(b, document))) return new HotelError('ACCESS_DENIED', 'marriott-public-visitor-refusal');
        const marker = await b.fact(document, 'marriott.results-state');
        if (marker === 'denied' || marker === 'rate-limited') return new HotelError('ACCESS_DENIED', 'marriott-public-visitor-refusal');
        if (marker === 'challenge') return new HotelError('VERIFICATION_REQUIRED', 'marriott-public-visitor-challenge');
    } catch { /* the look is not taken: the page's own outcome stands */ }
    finally { b.stepEnd = outer; }
    return undefined;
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
 * "Includes 40 USD Destination Fee"; a sold-out card shows no cash link). A card without a price that
 * says "Sold Out" (live real-par9, Ritz-Carlton Coconut Grove) is returned as sold out. */
export function cardPrice(card: DomCard): ShownAmount | 'no price shown' | 'sold out' {
    const shown = /^(\d[\d,]*(?:\.\d{2})?)\s*(USD\s*\/\s*Night)$/i.exec(clean(card.cash[0] ?? ''));
    if (!shown) return /\bSold Out\b/i.test(card.text) ? 'sold out' : 'no price shown';
    const fee = /Includes \d[\d,]*(?:\.\d{2})? USD [A-Za-z ]*?Fee\b/.exec(card.text)?.[0];
    return {amount: shown[1]!, unit: shown[2]!.replace(/\s*\/\s*/, ' / '), ...fee ? {taxes: fee} : {}, label: 'as listed'};
}
/** Level 1 from the results page (M-1): the cards show name, distance and a nightly from-price, but
 * no address (a short description instead), so no location is printed here. Only page 1 is read
 * (the nearest results); its cards render lazily. */
export function marriottSearchPage(page: MarriottPublicPricePage, cards: ReadonlyMap<string, DomCard>, visibility?: string): SearchPage {
    const hotels = page.properties.map((property): SearchHotel => {
        const card = cards.get(property.propertyCode);
        if (!card) throw new HotelError('SITE_CHANGED', 'marriott-public-site-changed:stage=card-shown');
        const distance = /(\d+(?:\.\d+)?\s*mi) from destination/.exec(card.text)?.[1];
        return {name: property.name, ...distance ? {distance: `${distance} from destination`} : {}, price: cardPrice(card), ref: {code: property.propertyCode, ...hotelPage(card)} satisfies MarriottHotelRef};
    });
    const {catalog, maxDistanceKm} = page.coverage;
    const km = Math.round(maxDistanceKm * 10) / 10;
    const size = page.pagination.to - page.pagination.from + 1;
    const extent = catalog.stopReason === 'completed' ? `every result within ${km} km read`
        : page.candidateCount < size ? `the nearest ${page.candidateCount} results as the page rendered them; the other ${catalog.hotels - page.candidateCount} are not read${visibility === 'hidden' ? ' (Marriott renders them only in a visible tab)' : ''}`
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
/** A page the details and rooms commands show (value-free trace cause): Marriott draws its lazy
 * cards only in a shown tab (live 2026-10-21: the room page drew its first 2 room cards in a
 * background tab). Shown first, as the results tab, signed in (the run's proof came first). */
type Shown = {operation: 'open' | 'rooms' | 'account'; page: 'room-page' | 'hotel-page' | 'room-details' | 'account-page'};
async function show(b: MarriottBrowser, tab: TabHandle, shown: Shown, turn: FrontTurn): Promise<void> {
    await b.present(tab, inTurn(turn));
    trace({source: 'marriott', operation: shown.operation, stage: 'read', step: 'page-shown', phase: 'point', cause: shown.page});
}
const noTurn: FrontTurn = {got: false, cause: 'none', waitedMs: 0, until: 0, held: () => false, release: async () => {}};
/** A show's own bound within its front turn: it ends a second before the turn's hold limit, so the
 * request is not left waiting past the turn (the primitive's default would be 30 s). */
const inTurn = (turn: FrontTurn) => Math.max(1, turn.until - Date.now() - 1000);
/** One front turn (r30 shared contract) for one visible stretch, taken between page steps, never inside
 * a running step clock: with it the tab is shown, as before; with none (its wait ran out, or a sign-in
 * holds the front) nothing is shown and the page is read hidden, its coverage notes standing. The
 * caller gives it back in its `finally`. A hidden operation takes none: nothing is shown, and what
 * its page drew is known only from the reads themselves. */
export async function frontTurn(b: Pick<MarriottBrowser, 'op'>, operation: Shown['operation'] | 'search'): Promise<FrontTurn> {
    return b.op.hidden ? noTurn : frontTurns.take({source: 'marriott', operation, stage: 'read'}, {signal: b.op.signal});
}
/** Whether a hidden operation's tab no longer draws: Cancel on Chrome's debugging bar ends its focus emulation
 * while its reads still succeed, so what is missing from them may only be undrawn. Sampled after a read, never
 * past the page step's end: with no time left there is no call and the read's own outcome stands. */
export async function stoppedDrawing(b: Pick<MarriottBrowser, 'op' | 'visibility' | 'stepEnd'>, tab: TabHandle): Promise<boolean> {
    const ms = Math.min(1000, b.stepEnd! - Date.now());
    return b.op.hidden && ms >= 1 && await b.visibility(tab, ms) === 'hidden';
}
/** One new paced tab on `href`, within one page step; the complete document read twice identically.
 * A page that `shown` names takes a front turn before its step clock and is shown first in it; the
 * caller releases the returned turn with the tab. */
/** Live real-par9 (Ritz-Carlton Coconut Grove, sold out for the stay): a hotel's dated room link lands
 * on a results list, not its room page, under this banner (the selected property is the hotel the link
 * names), with that hotel's card marked "Sold Out" first. No card of that list is read. */
export const soldOutBanner = /\byour selected property has no available rooms\b/i;
// One `:is(...)` with one `notMember`: the wire refuses a selector over 1024 characters (live all1: the nine
// parts each with `notMember` came to 1192 and the refused frame closed the connection).
export const bannerSelector = `:is([role="alert"], [class*="alert" i], [class*="error" i], [class*="message" i], [class*="banner" i], p, h1, h2, h3)${notMember}`;
/** Whether one landed document shows the sold-out banner (its text only; nothing else on it is read). */
export const showsSoldOut = (texts: readonly string[]): boolean => texts.some(text => text.length <= 400 && soldOutBanner.test(text));
/** What the details and rooms commands say for a hotel with no rooms for the stay: a normal answer. */
export const soldOutLine = 'Marriott shows no available rooms at this hotel for these dates (sold out).';
type Opened = {tab: TabHandle; state: TabState; turn: FrontTurn; soldOut?: true};
async function openPage(b: MarriottBrowser, tabs: Tabs, href: string, accept: (state: TabState) => boolean, shown?: Shown, soldOut = false): Promise<Opened> {
    await b.paceReady();
    const turn = shown ? await frontTurn(b, shown.operation) : noTurn;
    try { return await openTab(b, tabs, href, accept, shown && turn.got ? shown : undefined, turn, soldOut); }
    catch (error) { await turn.release(); throw error; }
}
/** `soldOut`: a complete document that is not the page wanted is also read for the sold-out banner,
 * and one that shows it ends the wait (`soldOut: true`) instead of running to the page step's end. */
async function openTab(b: MarriottBrowser, tabs: Tabs, href: string, accept: (state: TabState) => boolean, shown: Shown | undefined, turn: FrontTurn, soldOut = false): Promise<Opened> {
    await b.load();
    b.stepEnd = Date.now() + pageSeams.stepMs;
    const created = await b.call('tab.create', {href, intentId: randomHex()}), tab = created.tab as TabHandle;
    tabs.own(tab);
    if (shown) await show(b, tab, shown, turn);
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
        if (soldOut && key === null && state.document && state.ready === 'complete') {
            const texts = (await b.call('dom.read', {document: state.document as DocumentHandle, selector: bannerSelector, fields: ['text'], limit: 200, maxTextPerRow: 400, maxNodes})).rows.map(row => clean(row.text ?? ''));
            if (showsSoldOut(texts)) {
                trace({source: 'marriott', operation: shown?.operation ?? 'rooms', stage: 'read', step: 'sold-out', phase: 'point', cause: marriottRouteOf(state.href)?.replace('marriott.', '') ?? 'other'});
                return {tab, state, turn, soldOut: true};
            }
        }
        candidate = key;
        await b.pause(500);
    }
    return {tab, state, turn};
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
async function readOverview(b: MarriottBrowser, tabs: Tabs, link: string): Promise<Overview | string | {hidden: string}> {
    // Only a www.marriott.com overview page is read, wherever a link redirects.
    const {tab, state, turn} = await openPage(b, tabs, link, state => !!state.href && new URL(state.href).origin === 'https://www.marriott.com' && /\/overview\/?$/.test(new URL(state.href).pathname), {operation: 'open', page: 'hotel-page'});
    try {
        let document = state.document as DocumentHandle;
        if (/page not found/i.test(await titleOf(b, document))) return 'the hotel page was not found';
        // The amenities render after the document completes: polled within the page step.
        for (;;) {
            const amenities = await rows(b, document, 'li.hotel-experiences__property-amenities-list-item'), information = await rows(b, document, 'div.hotel-details.amenities-list', 4);
            if (amenities.length && information.length || Date.now() + 3000 > b.stepEnd!) {
                // r30: with no front turn the page is read hidden; one that drew neither block there was not
                // read (not "none listed"), as the other hidden reads say.
                if (!amenities.length && !information.length && !turn.got) return {hidden: pageHidden};
                const gettingHere = await rows(b, document, '[class*="getting-here__left"] p', 20), sections = await rows(b, document, `main .aem-GridColumn:not(.responsivegrid)${notMember}`);
                if (await stoppedDrawing(b, tab)) return {hidden: pageUndrawn};
                return overviewOf(amenities, information, gettingHere, sections);
            }
            await b.pause(1000);
            document = ((await b.call('tab.state', {tab})).document as DocumentHandle | null) ?? document;
        }
    } finally { b.stepEnd = undefined; await turn.release(); await tabs.close(tab); }
}
/** Live 2026-10-21: the room page renders its first 2 room cards; the others stay empty shells in the
 * connector's background tab, whatever is scrolled. Live 2026-12-22 (MIAJW, the page shown, 2027-02-10 to
 * 12): all 13 cards were drawn and named; the room-name rule then required one View Rates button and
 * excluded 3 single-rate cards (listed since ee84e07c). */
/** The room list outgrew one read (its row bound): the others are not known. */
const roomsCut = (shown: number) => `${shown} room types are listed; the room page's list was longer than one read, so others may not be listed.`;
const covered = (shown: number, cards: number) => `${shown} of the ${cards} room types on the room page are listed. The page's tab was behind another tab while it was read, so the others were not drawn. Ask for the hotel's details again with a fresh read for the full list.`;
/** The note of a page with more cards than names. `samples`: the tab's visibility before and after the name
 * read. Live 2026-12-22 (MIAJW): Hilton's sign-in tab covered the room page, and scrolling to its 12 empty
 * cards drew none of them; visible a minute later, the same cards filled in. */
export const roomCoverage = (shown: number, cards: number, samples: readonly string[]): string | undefined => cards <= shown ? undefined
    : samples.includes('hidden') ? covered(shown, cards) : `${shown} of the ${cards} room types on the room page are listed; the others could not be read as room types, so they are not listed.`;
/** The hotel page among the room page's `/hotels/travel/<slug>` links (live 2026-10-21: the rates page
 * links the hotel this way): the one slug shown, else the one slug of the hotel's code (Marriott slugs
 * begin with the lowercase property code, e.g. `miajw-jw-marriott-miami`), else none. */
export function overviewLink(hrefs: readonly string[], code: string): {link: string | null; found: number} {
    const slugs = [...new Set(hrefs.map(travelSlug).filter((slug): slug is string => !!slug))], own = slugs.filter(slug => slug.startsWith(code.toLowerCase() + '-'));
    const chosen = slugs.length === 1 ? slugs[0] : own.length === 1 ? own[0] : undefined;
    return {link: chosen ? travelLink(chosen) : null, found: slugs.length};
}
/** The hotel's room page by its dated link: the stay proven by the page, then its room types and the
 * hotel page link the page shows. */
/** C2 (live 2026-12-19, Palihotel San Francisco): the room page gave no named room card within the
 * read, so the details listed no rooms without saying so. */
export const noRoomTypes = 'no room types read: the room page showed no room card this reader recognizes.';
/** Value-free counts of the room page's known room-list parts when no room type was read, so the next
 * live run shows which part the page lacked (the cause on that page is not yet observed). */
async function roomShape(b: MarriottBrowser, document: DocumentHandle): Promise<void> {
    const parts = {'rate-card-v2': '[data-testid="RateCardV2"]', 'room-name': '[data-testid="RateCardV2"] h3.room-name', 'rate-button': '[data-testid="rate-button"]',
        'room-container': 'div.room-container', 'room-card': '[class*="room-card"]', 'rate-list': '[data-testid="ratelist"]', 'rate-slide': 'li.rate__slide'};
    const counts: Record<string, number> = {};
    try { for (const [key, selector] of Object.entries(parts)) counts[key] = (await b.call('dom.read', {document, selector, fields: ['count'], limit: 1, maxNodes})).total; }
    catch { /* diagnostics only */ }
    trace({source: 'marriott', operation: 'open', stage: 'read', step: 'room-types-shape', phase: 'point', cause: 'none-named', counts});
}
async function readRoomTypes(b: MarriottBrowser, tabs: Tabs, hotel: SearchHotel, query: LayerQuery, links = true): Promise<{rooms: RoomType[]; coverage?: string; overview: ReturnType<typeof overviewLink>} | string | 'sold out'> {
    const ref = hotel.ref as MarriottHotelRef;
    const {tab, state, turn, soldOut} = await openPage(b, tabs, marriottDatedLink(ref.code, query), state => state.route === 'marriott.rooms', {operation: 'open', page: 'room-page'}, true);
    try {
        if (soldOut) return 'sold out';
        const document = state.document as DocumentHandle;
        await roomsRendered(b, document, b.stepEnd! - 8000);
        if (!(await roomStay(b, document, publicQuery(query), ref.code, hotel.name)).stay) return 'the room page did not show the requested stay';
        const before = await sampleVisibility(b, tab, {operation: 'open', round: 0, cards: 0}, b.stepEnd!);
        const {names, cards, cut} = await marriottRoomNames(b, document, b.stepEnd!);
        const after = await sampleVisibility(b, tab, {operation: 'open', round: 1, cards, end: true}, b.stepEnd!);
        if (!names.length) await roomShape(b, document);
        const hrefs = links ? (await b.call('dom.read', {document, selector: 'a[href*="/hotels/travel/"]', fields: ['attributes'], attributeNames: ['href'], limit: 50, maxNodes})).rows.map(href).filter((value): value is string => !!value) : [];
        const coverage = roomCoverage(names.length, cards, [before, after]) ?? (cut ? roomsCut(names.length) : names.length ? undefined : noRoomTypes);
        return {rooms: names.map(name => ({name, ref: {name}})), ...coverage ? {coverage} : {}, overview: overviewLink(hrefs, ref.code)};
    } finally { b.stepEnd = undefined; await turn.release(); await tabs.close(tab); }
}
/** Why a hotel page was not read (printed after "Hotel page not read: "; JSON `information.notRead`). */
const notReadBecause = (why: string) => `${why}. Address, amenities and policies were not read.`;
export const pageElsewhere = notReadBecause('it is on another website');
export const noPageLink = notReadBecause('neither the results card nor the room page gave a hotel page link');
export const pageTimedOut = () => notReadBecause(`the hotel page ${timedOutReason()}`);
export const soldOutNotRead = notReadBecause('the hotel has no available rooms for these dates, so its page was not opened');
export const pageHidden =`${notReadBecause('the hotel page\'s tab was behind another tab while it was read, and it drew no amenities or hotel information')} Ask for the hotel's details again for a fresh read.`;
export const pageUndrawn = `${notReadBecause('the hotel page\'s tab stopped drawing while it was read')} Ask for the hotel's details again for a fresh read.`;
/** Level 2 for one hotel: its room page by the dated link (room-type index, and the hotel page link it
 * shows), then the overview page from the card's own link, else the room page's. Room types read for the
 * requested stay are always returned: a hotel page that is elsewhere, unlinked, not found or over the page
 * step leaves only its address, amenities and policies not read, with the reason (`notRead`). Live
 * 2026-12-22 (MIARZ, MIASB): a card whose hotel page is on another website (`elsewhere`, from the card's
 * own reviews link) has its room page on www.marriott.com (rateListMenu.mi); its hotel links are not
 * looked up, so no Marriott link to that website is followed; www.marriott.com is the only origin read. */
export async function readHotel(b: MarriottBrowser, tabs: Tabs, hotel: SearchHotel, query: LayerQuery): Promise<HotelPageRead> {
    const ref = hotel.ref as MarriottHotelRef;
    const outcome = (cause: 'elsewhere' | 'link-missing' | 'overview-not-found' | 'overview-timed-out' | 'overview-hidden' | 'stay-mismatch' | 'sold-out' | 'read') =>
        trace({source: 'marriott', operation: 'open', stage: 'read', step: 'details', phase: 'end', outcome: cause === 'stay-mismatch' ? 'failed' : 'completed', cause});
    const rooms = await readRoomTypes(b, tabs, hotel, query, !ref.elsewhere);
    // Sold out for the stay: answered at once, with no room types and no hotel page opened.
    if (rooms === 'sold out') { outcome('sold-out'); return {status: 'read', amenities: [], information: {notRead: soldOutNotRead}, rooms: [], coverage: soldOutLine, ref}; }
    if (typeof rooms === 'string') { outcome('stay-mismatch'); return {status: 'not read', reason: rooms}; }
    const {overview: {link, found}, ...types} = rooms, page = ref.hotel ?? link;
    const roomsOnly = (cause: Parameters<typeof outcome>[0], notRead: string): HotelPageRead => { outcome(cause); return {status: 'read', amenities: [], information: {notRead}, ...types, ref}; };
    if (ref.elsewhere) return roomsOnly('elsewhere', pageElsewhere);
    trace({source: 'marriott', operation: 'open', stage: 'read', step: 'details-link', phase: 'point', cause: ref.hotel ? 'link-from-card' : link ? 'link-from-rates' : 'link-missing', counts: {'overview-links': found}});
    if (!page) return roomsOnly('link-missing', noPageLink);
    const capturedAt = new Date().toISOString();
    let overview: Awaited<ReturnType<typeof readOverview>>;
    // A hotel page over the page step keeps the room types already read (the run goes on, as unlessSlow).
    try { overview = await readOverview(b, tabs, page); }
    catch (error) { if (!slow(b, error)) throw error; return roomsOnly('overview-timed-out', pageTimedOut()); }
    if (typeof overview === 'string') return roomsOnly('overview-not-found', notReadBecause(overview));
    if ('hidden' in overview) return roomsOnly('overview-hidden', overview.hidden);
    outcome('read');
    const {address, amenities, text} = overview;
    return {status: 'read', ...address ? {address} : {}, amenities, information: {text, capturedAt}, ...types, ref: {...ref, hotel: page} satisfies MarriottHotelRef};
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
 * optional description, "237USD Avg / Night", "712 Total Per Room", its own cancellation line). A
 * one-night stay (live 2026-12-28) shows only "264USD / Night", no average and no total: that nightly
 * price is the rate's amount, as listed. */
export function slideRate(slide: V2Slide, mode: 'cash' | 'points', taxes: boolean, position = 0): Rate | null {
    if (!slide.title) return null;
    const label = slide.description ? `${slide.title} (${slide.description})` : slide.title, qualifier = [slide.audience, mode].filter(Boolean).join('; ');
    const ref: MarriottRateRef = {mode, slide: position, title: slide.title, audience: slide.audience, description: slide.description};
    let amount: ShownAmount;
    if (mode === 'cash') {
        const total = totalOf(slide.text), nightly = slide.price?.match(/^(.+)USD \/ Night$/)?.[1];
        const shown = taxes ? 'taxes and fees included ("Show with taxes and fees" on)' : 'taxes and fees not shown';
        if (total && slide.price) amount = {amount: total.replace(/ Total Per Room$/, ''), unit: `Total Per Room (${slide.price})`, taxes: shown, label: taxes ? 'complete total verified' : 'as listed'};
        else if (nightly) amount = {amount: nightly, unit: 'USD / Night', taxes: shown, label: 'as listed'};
        else return null;
    } else {
        // Points mode also lists the cash rates; only a slide priced in points for the stay is a reward rate.
        const points = stayPoints(pointsOffer(slide) ?? '');
        if (!points) return null;
        amount = {amount: points, unit: 'Points / Stay', label: 'cash taxes/fees unverified'};
    }
    return {label, qualifier, amount, ...slide.policy ? {cancellation: slide.policy} : {}, payment: mode === 'cash' ? 'cash' : 'points', ref};
}
/** Value-free counts of the price words a cash slide without a readable price shows, so a trace says
 * which part it lacked. */
function cashShape(slide: V2Slide, position: number): void {
    const n = (pattern: RegExp) => slide.text.match(pattern)?.length ?? 0;
    trace({source: 'marriott', operation: 'rooms', stage: 'read', step: 'cash-slide-shape', phase: 'point', cause: 'unpriced', counts: {slide: position, title: slide.title ? 1 : 0, nightly: slide.price ? 1 : 0,
        'avg-night': n(/USD Avg \/ Night/g), 'total-per-room': n(/Total Per Room/g), 'total-word': n(/\btotal\b/gi), night: n(/\bnight\b/gi), stay: n(/\bstay\b/gi), usd: n(/\bUSD\b/g), dollar: n(/\$/g)}});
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
async function readDetails(b: MarriottBrowser, tabs: Tabs, link: string): Promise<{description?: string; features: string[]} | 'undrawn'> {
    const {tab, state, turn} = await openPage(b, tabs, link, () => true, {operation: 'rooms', page: 'room-details'});
    try {
        const read = await b.call('dom.read', {document: state.document as DocumentHandle, selector: 'p.m-message-info, .tile-room-details-features h2, .tile-room-details-features li', fields: ['text', 'tag'], limit: 200, maxTextPerRow: 400, maxNodes});
        if (await stoppedDrawing(b, tab)) return 'undrawn';
        return roomDetails(read.rows.map(row => ({tag: row.tag, text: clean(row.text ?? '')})).filter(row => row.text));
    } finally { b.stepEnd = undefined; await turn.release(); await tabs.close(tab); }
}
/** One read of the account page's wallet (live 2026-10-21, /loyalty/myAccount/default.mi): the
 * `.points_wrapper` block labelled "Points Balance", its one `points-balance-value` figure, and whether
 * the block shows the points' expiry date. */
export type PointsRead = {figure: string; expires: boolean};
export function accountPoints(wrappers: string[], values: string[]): PointsRead | null {
    const figures = values.filter(value => /^\d[\d,]*$/.test(value));
    if (wrappers.length !== 1 || !/^Points Balance\b/.test(wrappers[0]!) || figures.length !== 1) return null;
    return {figure: figures[0]!, expires: /\bExpires\b/.test(wrappers[0]!)};
}
/** The balance of timed reads, once settled: the latest figure when the reads agreeing with it span at
 * least `spanMs`. Live 2026-12-24: the page counts the figure up from 0 while it is drawn, and a read
 * mid-count is a wrong figure. A settled 0 beside an expiry date is a count that never ran, not a
 * balance; a 0 with no expiry date is one. */
export function settledPoints(reads: {at: number; read: PointsRead | null}[], spanMs = 1500): string | null {
    const last = reads.at(-1);
    if (!last?.read) return null;
    let first = reads.length - 1;
    while (first > 0 && reads[first - 1]!.read?.figure === last.read.figure) first--;
    if (last.at - reads[first]!.at < spanMs) return null;
    return /^0+$/.test(last.read.figure) && last.read.expires ? null : last.read.figure;
}
type Pair = Parameters<LayerReader['rooms']>[0]['rooms'][number];
/** Each requested mode's outcome for one room beyond its rates, so a mode not read never looks like a
 * mode without rates (live 2026-10-21 Element/Aloft Miami: cash+points printed only "N rates (cash)").
 * A mode not read: its switch or stay (`skipped`), never reached, or its card did not open its rates
 * (`opened`); a mode read without a rate of it: "no <mode> rates listed". Cash rates the room showed
 * without a readable price (`unpriced`) are not read, never "no cash rates listed". */
export function modeNotes(payments: string[], modes: readonly ('cash' | 'points')[], skipped: ReadonlyMap<'cash' | 'points', string>, opened: ReadonlySet<'cash' | 'points'>, found: readonly Rate[], late: ReadonlySet<'cash' | 'points'> = new Set(), unpriced = 0): string[] {
    return (['cash', 'points'] as const).filter(mode => payments.includes(mode)).flatMap(mode => {
        if (skipped.has(mode)) return [`${mode} not read: ${skipped.get(mode)}`];
        if (!modes.includes(mode) || [...skipped.keys()].some(other => modes.indexOf(other) < modes.indexOf(mode))) return [`${mode} not read: an earlier mode switch on the room page failed`];
        if (!opened.has(mode)) return [`${mode} not read: ${late.has(mode) ? timedOutReason() : `the room card did not open its rates in ${mode} mode`}`];
        if (mode === 'cash' && unpriced) return [`${unpriced} cash rates not read: the room card shows them, but their prices could not be read`];
        return found.some(rate => rate.payment === mode) ? [] : [`no ${mode} rates listed`];
    });
}
/** A requested room no read mode listed. It is absent only when every mode was read, each from a room list
 * read in full: a mode not read (`skipped`), a list cut short by time, or one with cards that showed no name
 * (live 2026-12-22: 8 named, the first two missing), leaves the room not read. */
export function unlistedRoom(listed: string[], late: boolean, partial: {named: number; cards: number; cut: boolean} | undefined, skipped: ReadonlyMap<'cash' | 'points', string>): RoomPageRead {
    if (listed.length && !late && !partial && !skipped.size) return {status: 'no longer listed', listed};
    const reason = late ? timedOutReason() : partial ? (partial.cut ? `the room page's room list was longer than one read (${partial.named} rooms read), and this room was not among them` : `the room page showed ${partial.named} of its ${partial.cards} room cards by name, and this room was not among them`) : [...skipped.values()][0] ?? 'the room page listed no room cards';
    return {status: 'not read', reason, ...late ? {timedOut: true} : {}};
}
/** Level 3 for one hotel's named rooms on its room page: cash (taxes shown) and points as the query
 * asks, each mode one read of the named cards only, then each room's own details page. A verify pair
 * keeps its saved rates: only its rates' modes are read, to open their Rate Details. */
async function readHotelRooms(b: MarriottBrowser, tabs: Tabs, pairs: Pair[], query: LayerQuery, payments: string[]): Promise<RoomPageRead[]> {
    const hotel = pairs[0]!.hotel, ref = hotel.ref as MarriottHotelRef, names = pairs.map(pair => pair.room.name), fresh = pairs.some(pair => !pair.listed);
    // The room page loads and switches modes hidden; each mode's cards step below is shown in its own turn.
    const {tab, state, soldOut} = await openPage(b, tabs, marriottDatedLink(ref.code, query), state => state.route === 'marriott.rooms', undefined, true);
    let document = state.document as DocumentHandle;
    const notRead = (reason: string): RoomPageRead[] => pairs.map(() => ({status: 'not read', reason}));
    // Each verify rate's (the requested selection's) Rate Details outcome; `done` once it reached an explicit one.
    const rates = new Map<string, Rate[]>(names.map(name => [normalName(name), []])), verified = new Map<Rate, {text: string; done: boolean}>();
    // Per requested mode, why it was not read (whole page), and per room the modes whose card opened its rates.
    const skipped = new Map<'cash' | 'points', string>(), late = new Set<'cash' | 'points'>(), opened = new Map<string, Set<'cash' | 'points'>>(names.map(name => [normalName(name), new Set()]));
    // Per room, the cash rates its card showed without a readable price.
    const unpriced = new Map<string, number>();
    let listed: string[] = [], links = new Map<string, string>(), taxes = false, modes: ('cash' | 'points')[] = [];
    // A mode read whose room list was not read in full: cards it could not name, or a read cut by its row bound.
    let partial: {named: number; cards: number; cut: boolean} | undefined;
    // Rooms shown as a single-rate card (no rates button): their one rate is read from the card itself.
    const single = new Set<string>();
    try {
        // Sold out for the stay: each room is answered at once, with no rates, as a normal read.
        if (soldOut) return pairs.map(pair => ({status: 'read', summary: soldOutLine, features: [], rates: [], verified: pair.verify.map(() => soldOutLine)}));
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
                try { switched = await switchRoomMode(b, tab, document, mode, b.stepEnd - 8000); }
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
            // The View Rates clicks are paced loads: one page step, never renewed for this page. The step
            // (its cards and the Rate Details dialogs read in it) runs in its own front turn, taken and
            // shown before its clock; with none, the cards are read hidden.
            await b.paceReady();
            const turn = await frontTurn(b, 'rooms');
            try {
                if (turn.got) await show(b, tab, {operation: 'rooms', page: 'room-page'}, turn);
                b.stepEnd = Date.now() + pageSeams.stepMs;
                await sampleVisibility(b, tab, {operation: 'rooms', round: i, cards: listed.length}, b.stepEnd);
                const read = await marriottNamedCards(b, document, names, b.stepEnd, mode);
                // An undrawn price or slide would be missing without a word: the mode is not read.
                if (await stoppedDrawing(b, tab)) { skipped.set(mode, 'the room page\'s tab stopped drawing while it was read'); break; }
                if (read.late) late.add(mode);
                if (!read.full && !partial) partial = {named: read.listed.length, cards: read.listed.length + read.unnamed, cut: !read.unnamed};
                for (const name of read.listed) if (!listed.includes(name)) listed.push(name);
                for (const name of read.single) single.add(normalName(name));
                for (const [name, {slides}] of read.cards) {
                    rates.get(name)?.push(...slides.flatMap((slide, i) => {
                        const rate = slideRate(slide, mode, taxes, i);
                        if (!rate && mode === 'cash') { cashShape(slide, i); unpriced.set(name, (unpriced.get(name) ?? 0) + 1); }
                        return rate ?? [];
                    }));
                    opened.get(name)?.add(mode);
                }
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
                        // A single-rate card's Rate Details link is outside the rate slides the dialog reader knows.
                        if (read.single.some(value => normalName(value) === normalName(pair.room.name))) { verified.set(rate, {text: 'Rate Details not read: the room shows its single rate on its card.', done: false}); continue; }
                        if (!slides && read.listed.some(value => normalName(value) === normalName(pair.room.name))) { verified.set(rate, {text: 'Rate Details not read: the room card did not open its rates.', done: false}); continue; }
                        // A room missing from a list not read in full is no evidence of absence either.
                        if (!slides && !read.full) { verified.set(rate, {text: 'Rate Details not read: the room page\'s room list was not read in full.', done: false}); continue; }
                        const index = slide ? positions.get(normalName(pair.room.name) + '\n' + slide.text) : undefined;
                        if (index === undefined) { verified.set(rate, {text: 'Rate Details: this rate is no longer listed on the room page.', done: true}); continue; }
                        const detail = await rateCancellation(b, document, index, Math.min(b.stepEnd - 1000, Date.now() + 6000));
                        const opened = detail.stage !== 'link-missing' && detail.stage !== 'dialog-missing';
                        verified.set(rate, {text: detail.policy ? `Rate Details: ${detail.policy}` : opened ? `Rate Details opened; it shows no cancellation terms (${detail.stage}).` : `Rate Details did not open (${detail.stage}).`, done: opened});
                    }
                }
            } finally { await turn.release(); }
        } catch (error) {
            if (!slow(b, error)) throw error;
            for (const later of modes.slice(i)) late.add(later);
            break;
        }
        await sampleVisibility(b, tab, {operation: 'rooms', round: modes.length, cards: listed.length, end: true}, b.stepEnd ?? 0);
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
        if (!listed.some(value => normalName(value) === name)) { pages.push(unlistedRoom(listed, late.size > 0, partial, skipped)); continue; }
        const notes = modeNotes(payments, modes, skipped, opened.get(name)!, found, late, unpriced.get(name));
        if (!found.length) { pages.push({status: 'not read', reason: [single.has(name) ? 'the room shows a single rate on its card, which could not be read' : unpriced.has(name) ? [] : 'the room card showed no rates', ...notes].flat().join('; '), ...timedOut(lateMode)}); continue; }
        let room: {description?: string; features: string[]} = {features: []}, detailsLate = false, detailsUndrawn = false;
        if (links.get(name)) try { const read = await readDetails(b, tabs, links.get(name)!); if (read === 'undrawn') detailsUndrawn = true; else room = read; } catch (error) { if (!slow(b, error)) throw error; detailsLate = true; }
        // A requested mode or the room details not read leaves the pair incomplete: printed, not saved, and in Retry.
        pages.push({status: 'read', summary: `${[`${found.length} rates (${[...new Set(found.map(rate => rate.payment))].join(' and ')})`, ...found.some(rate => rate.payment === 'cash') ? [`cash ${found.some(rate => rate.amount.unit === 'USD / Night') ? 'prices' : 'totals'} ${taxes ? 'include taxes and fees' : 'without verified taxes and fees'}`] : [], ...notes, ...detailsLate || detailsUndrawn ? [`room details not read: ${detailsLate ? timedOutReason() : 'their page\'s tab stopped drawing while it was read'}`] : []].join('; ')}.`, ...room, rates: found,
            verified: details.map(detail => detail.text), ...notes.some(note => / not read: /.test(note)) || detailsLate || detailsUndrawn ? {complete: false} : {}, ...timedOut(lateMode || detailsLate)});
    }
    return pages;
}

/** Level 1 inside a proven run: the direct results page of the query, page 1's rendered cards. An
 * exact HTTP-success static shell (live 0.3 r3, bfec7b0) is loaded once more in a new tab. */
export async function readMarriottSearch(b: MarriottBrowser, tabs: Tabs, query: LayerQuery, retry = true): Promise<SearchPage> {
    // One front turn for the list, taken after the page-load pacing and before its clock; a static-shell
    // reload takes its own.
    await b.paceReady();
    const turn = await frontTurn(b, 'search');
    let read: ResultsRead & {cards: Map<string, DomCard>}, opened: Awaited<ReturnType<MarriottBrowser['open']>>;
    try { ({read, opened} = await readSearchList(b, tabs, query, turn)); }
    finally { await turn.release(); }
    if (read.staticShell && retry) { await tabs.close(opened.tab); return readMarriottSearch(b, tabs, query, false); }
    // The wait ran out with no refusal and no static shell: the page was too slow, not contradictory.
    if (read.expired && !read.staticShell && read.page.status === 'query-unverified') throw new HotelError('HOTEL_PAGE_TIMEOUT', 'marriott-public-timeout');
    if (read.page.status !== 'ready') throw new HotelError(pageCodes[read.page.status], 'marriott-public-' + read.page.status + ':stage=price-read');
    return marriottSearchPage(read.page, read.cards, read.visibility);
}
async function readSearchList(b: MarriottBrowser, tabs: Tabs, query: LayerQuery, turn: FrontTurn): Promise<{read: ResultsRead & {cards: Map<string, DomCard>}; opened: Awaited<ReturnType<MarriottBrowser['open']>>}> {
    const q = publicQuery(query), href = buildMarriottDirectResultsUrl(q)!, began = Date.now(), deadline = began + b.timing.cashBudgetMs;
    const until = Math.min(deadline, Date.now() + b.timing.navigationMs), opened = await b.open('marriott.search', href, until, resultsRead, tab => { tabs.own(tab); });
    // The results page draws its lazy cards only in a shown tab (live: 10 of 40 cards in a hidden one,
    // all 40 while shown). Shown once per search in its front turn, signed in (the run's proof came
    // first), before the list is read; with no turn it is read hidden and its coverage says so.
    if (turn.got) {
        await b.present(opened.tab, inTurn(turn));
        trace({source: 'marriott', operation: 'search', stage: 'read', step: 'search-results-shown', phase: 'point'});
    }
    if (opened.state.route !== 'marriott.search' || !await settledRequestedStay(b, opened.document, q, q.destination, until)) throw new HotelError('SITE_CHANGED', 'marriott-public-site-changed:stage=direct-settle');
    const cards = new Map<string, DomCard>();
    // The shown tab's cards are the answer: nothing observes the page's own search response.
    const read = await readMarriottResults(b, opened.tab, opened.document, q, {label: q.destination, maxDistanceKm: maxDistanceKm(query), name: query.name ?? null, brand: query.brand ?? null, cards, short: true, reload: href}, deadline);
    // A hidden page that rendered no results range or priced card is not a site change or a slow page,
    // and another hidden tab would not render either (r1 2026-12-20: IHG and Hilton in hidden tabs).
    if (read.visibility === 'hidden' && read.page.status === 'query-unverified' && read.page.destinationProof === 'missing') throw new HotelError('HOTEL_PAGE_NOT_RENDERED', 'marriott-results-not-rendered');
    return {read: {...read, cards}, opened};
}

export const marriottLayers: LayerReader = {
    search: (input, context) => run(input.profile, context, (b, tabs) => readMarriottSearch(b, tabs, input.query)),
    /** Level 2 per hotel: its room page by the dated link for the room-type index (names only, no
     * prices), then its overview page (address, amenities, its text for the extractor). */
    open: (input, context) => run(input.profile, context, async (b, tabs) => {
        const read: HotelPageRead[] = [];
        for (const hotel of input.hotels) read.push(await unlessSlow(b, () => readHotel(b, tabs, hotel, input.query)));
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
        // Live 2026-12-24: the figure counts up from 0 only while the page is drawn (its tab shown and the
        // display on); hidden, it stays 0 or freezes partway. So it is read only in a front turn, on a
        // visible tab, once settled (`settledPoints`); anything else is not read. A hidden operation has no
        // turn; the other checks stand as they are, and the page step's end alone bounds the read. Its page
        // reports `visible` only while focus emulation lasts, which says less than a tab really in front.
        const {tab, state, turn} = await openPage(b, tabs, 'https://www.marriott.com/loyalty/myAccount/default.mi', () => true, {operation: 'account', page: 'account-page'});
        try {
            const hidden = b.op.hidden, end = hidden ? b.stepEnd! : Math.min(b.stepEnd!, turn.until);
            if (!hidden && !turn.got) throw new HotelError('HOTEL_PAGE_NOT_RENDERED', 'marriott-points-no-front-turn');
            const reads: {at: number; read: PointsRead | null}[] = [];
            let balance: string | null = null;
            while (!balance && (hidden || turn.held()) && Date.now() + 2000 < end) {
                if (await b.visibility(tab, 1000) !== 'visible') throw new HotelError('HOTEL_PAGE_NOT_RENDERED', 'marriott-points-hidden');
                const document = state.document as DocumentHandle;
                reads.push({at: Date.now(), read: accountPoints(await rows(b, document, '.points_wrapper', 4), await rows(b, document, '.points_wrapper [class*="points-balance-value"]', 4))});
                balance = settledPoints(reads);
                if (!balance) await b.pause(500);
            }
            if (!balance) throw new HotelError('HOTEL_PAGE_NOT_RENDERED', 'marriott-points-unsettled');
            return {program: 'Marriott Bonvoy', balance: `${balance} points`};
        } finally { b.stepEnd = undefined; await turn.release(); await tabs.close(tab); }
    }),
};
