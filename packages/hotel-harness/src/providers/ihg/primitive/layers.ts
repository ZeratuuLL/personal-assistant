import {frontTurns} from '../../../../../domain_api/front-turn.js';
import {trace} from '../../../../../domain_api/request-trace.js';
import {HotelError} from '../../../errors.js';
import type {HotelPageRead, LayerContext, LayerReader, PointsBalance, Rate, RoomPageRead, SearchHotel, SearchPage} from '../../../layers/reader.js';
import type {LayerQuery} from '../../../layers/request.js';
import type {PaymentKind} from '../../../types.js';
import {unlessSlow} from '../../connector-run.js';
import {resultsUrl, roomUrl, type IhgStay} from '../home.js';
import {attribute, clean, groupedCashRates, groupedRateButton, ihgBalance, ihgCard, ihgHotelInfo, ihgPairResults, ihgPointsRates, ihgRateDetails, ihgRoomIndex, undrawnPoints, unique,
    type GroupObservation, type IhgHotelInfo, type IhgHotelRef, type IhgRateRef, type IhgRow} from '../parse.js';
import {ihgHomeURL} from './account.js';
import {ihgPrimitiveDestination} from './home.js';
import {IhgTab, primitiveCode, primitivePage, type IhgPage, type IhgSession} from './session.js';

/** IHG's layered reads over browser-primitives v1: the same pages, selectors, steps and parsers as the
 * legacy connector path (`../layers.ts`), with every page read and action a generic primitive. */
const slow = (session: IhgSession) => ({remaining: () => session.deadline - Date.now()});
export type Run = <T>(profile: string | undefined, context: LayerContext, work: (session: IhgSession) => Promise<T>) => Promise<T>;
const content = (selector: string) => selector.split(',').map(part => `${part.trim()}:not(header *):not(nav *):not(footer *)`).join(', ');
const ihgStay = (query: LayerQuery, destination: string): IhgStay => ({destination, checkIn: query.checkIn, checkOut: query.checkOut, adults: query.adults});
const text = async (page: IhgPage, document: string, css: string, maxText = 600) => (await page.rows(document, css, ['text'], {maxText})).rows;

const amenitiesSelector = '.hotel-amenities .amenity-title', roomsSelector = '.cmp-dynamic-room-class-tiles__name', tileSelector = '.cmp-container--content-tile .cmp-text';
/** The hotel's own page. */
async function hotelPage(session: IhgSession, tab: IhgTab, url: string): Promise<IhgHotelInfo & {capturedAt: string}> {
    return primitivePage(session, 'search', async page => {
        const document = await tab.open(page, url);
        await page.until(async () => await page.count(document, content(`${amenitiesSelector}, ${roomsSelector}`)) > 0);
        const info = ihgHotelInfo({amenities: await text(page, document, content(amenitiesSelector), 200), tile: await text(page, document, content(tileSelector), 300), rooms: await text(page, document, content(roomsSelector), 200),
            text: await text(page, document, content('.hotel-amenities, .cmp-container--content-tile, .cmp-faq .cmp-accordion__item, .cmp-faq .cmp-accordion__panel, .rte.text'), 2000)});
        page.guard.usable();
        return {...info, capturedAt: new Date().toISOString()};
    });
}

const cardList = '[data-testid="hotelCardListSID"]', skeleton = 'app-skeleton-hotel';
type Visibility = 'visible' | 'hidden' | 'unknown';
/** The tab's own visibility for one read round. Live par2 2026-12-22 (IHG, Marriott and Hilton at once):
 * IHG's results stopped drawing cards a quarter second after Marriott showed its tab, and no IHG read
 * recorded whether its tab was hidden. `unknown` when the check fails or a navigation is pending (the
 * sample would not be the read document's). The check is traced under its own step (the grant's trace
 * placement option, which IhgGrant does not list), so it never spends the routine tab-check budget. */
async function visibilityNow(page: IhgPage): Promise<Visibility> {
    const options = () => ({timeoutMs: Math.max(1, Math.min(30000, page.guard.left())), step: 'ihg.visibility-sample'});
    try {
        const state = await page.guard.bounded(() => page.session.grant.call('tab.state', {tab: page.session.tab}, options()));
        return !state.pending && (state.visibilityState === 'visible' || state.visibilityState === 'hidden') ? state.visibilityState : 'unknown';
    } catch (error) {
        if (page.guard.expired() || page.signal.aborted) throw error;
        return 'unknown';
    }
}
/** One read round's (or, with `end`, the read's last) visibility, its round index and the cards it had. */
const roundVisibility = (operation: 'search' | 'rooms', step: string, cause: Visibility, round: number, cards: number, end = false) =>
    trace({source: 'ihg', operation, stage: 'read', step, phase: 'point', cause, counts: {round, cards, ...end ? {end: 1} : {}}});
/** The results page's reads visit up to 24,000 nodes; one cut short stops the search instead of
 * reading as no cards (see ihgResultsNodes in ../layers.ts). */
export const ihgPrimitiveResultsNodes = 24000;
const renderStallMs = 10000, renderReserveMs = 3000, cardReadReserveMs = 1500;
/** One results read. Only a read the node scan cut short stops the search (G0 stops matching at
 * `maxNodes`, so its `total` reaches it). A read whose rows are all returned but a row's text was cut at
 * `maxText` is also `complete: false`: it keeps its rows and counts in `stats.truncated` (live shadow1
 * 2026-12-22, signed-in visible results page: the first card read came back so after two rebinds and
 * was refused as a node cut, ending the reference read). */
async function resultsRead(page: IhgPage, document: string, css: string, fields: ('text' | 'attributes' | 'tag' | 'node')[], options: {attributes?: string[]; limit?: number; maxText?: number} = {}, stats?: {truncated: number}) {
    const read = await page.rows(document, css, fields, {...options, maxNodes: ihgPrimitiveResultsNodes});
    if (!read.complete && read.total >= ihgPrimitiveResultsNodes) {
        trace({source: 'ihg', operation: 'search', stage: 'search', step: 'search-results-read-cut', phase: 'point', cause: 'nodes', counts: {rows: read.rows.length, total: read.total}});
        throw new HotelError('SITE_CHANGED', 'ihg-layer-results-nodes');
    }
    if (!read.complete && read.total <= (options.limit ?? 200) && stats) stats.truncated++;
    return read.rows;
}
export type IhgResultsExit = 'complete' | 'stalled' | 'budget';
/** The results list inside its page step (as `ihgResults` in ../layers.ts): each card is read as soon
 * as it renders, the next skeleton is scrolled into view until rendering stalls or the step's time runs
 * short, and the cards read so far are the result, nearest first.
 * Live r1 2026-12-20 (joint, inactive tab, all payment modes): the results app changed the tab's
 * address about 0.5 s after the page was bound, G0 retired the bound document on that URL change, and
 * the next card read was refused `document-changed`, which ended the search as BROWSER_ERROR. A
 * retired results document is rebound to the tab's current document and its cards are read afresh. */
export async function ihgPrimitiveResults(page: IhgPage, document: string, tab: IhgTab): Promise<{hotels: SearchHotel[]; total: number; exit: IhgResultsExit; count?: number}> {
    const {guard} = page, hotels = new Map<number, SearchHotel>(), attempted = new Set<number>();
    let children: IhgRow[] = [], rebinds = 0;
    const stats = {truncated: 0};
    const rendered = () => children.filter(child => child.tag !== skeleton).length;
    /** A `document-changed` refusal rebinds the results to the tab's current document, where card
     * readiness and collection start again (anything else is rethrown). */
    const rebound = async (error: unknown) => {
        if (primitiveCode(error) !== 'document-changed') throw error;
        document = await tab.ready(page);
        children = []; hotels.clear(); attempted.clear();
        trace({source: 'ihg', operation: 'search', stage: 'search', step: 'search-results-rebind', phase: 'point', cause: 'document-changed', counts: {rebinds: ++rebinds}});
    };
    const look = async () => {
        children = await resultsRead(page, document, `${cardList} > *`, ['tag']);
        for (const [i, child] of children.entries()) {
            if (child.tag === skeleton || attempted.has(i)) continue;
            if (guard.left() <= cardReadReserveMs) return;
            attempted.add(i);
            const started = guard.elapsed();
            const rows = await resultsRead(page, document, `${cardList} > :nth-child(${i + 1}) :is([data-testid], .address, a[href*="/hoteldetail"])`, ['text', 'attributes'], {attributes: ['data-testid', 'class', 'href'], limit: 120, maxText: 300}, stats);
            const hotel = rows.length ? ihgCard(rows) : undefined;
            trace({source: 'ihg', operation: 'search', stage: 'read', step: 'search-card-read', phase: 'end', outcome: hotel ? 'completed' : 'failed', dur: guard.elapsed() - started});
            if (hotel) { hotels.set(i, hotel); guard.usable(); }
        }
    };
    const traceEnd = (step: string, outcome: 'completed' | 'partial' | 'timeout', cause?: string, rounds?: number) =>
        trace({source: 'ihg', operation: 'search', stage: 'search', step, phase: 'end', outcome, ...cause ? {cause} : {}, dur: guard.elapsed(),
            counts: {rendered: rendered(), skeleton: children.length - rendered(), read: hotels.size, ...rounds === undefined ? {} : {rounds}, ...stats.truncated ? {truncated: stats.truncated} : {}}});
    // The page's own visibilityState at the start of the card wait and at its end or failure (value-free),
    // beside the tab's relayed placement: a hidden page renders no cards (C3 render failures).
    const visibility = async (phase: 'start' | 'end', outcome?: 'completed' | 'failed') => {
        let state = 'unknown';
        try { state = (await page.call('tab.state', {tab: page.session.tab})).visibilityState ?? 'unknown'; } catch { /* diagnostics only */ }
        trace({source: 'ihg', operation: 'search', stage: 'search', step: 'search-card-visibility', phase, cause: state, ...outcome ? {outcome} : {}});
    };
    let ended = false;
    /** Card readiness, then collection by scrolling, on the current document. */
    const collect = async (): Promise<{exit: IhgResultsExit; rounds: number}> => {
        for (await look(); !rendered(); await look()) {
            if (guard.left() > renderReserveMs) { await page.pause(); continue; }
            if (!children.length) { traceEnd('search-first-card', 'timeout'); throw new HotelError('HOTEL_PAGE_TIMEOUT', `page-search-${guard.phase()}-timeout`); }
            traceEnd('search-first-card', 'timeout', 'results-not-rendered');
            throw new HotelError('HOTEL_PAGE_NOT_RENDERED', 'ihg-layer-results-not-rendered');
        }
        if (!ended) { ended = true; await visibility('end', 'completed'); }
        traceEnd('search-first-card', 'completed');
        let rounds = 0;
        for (;;) {
            if (guard.left() <= renderReserveMs) return {exit: 'budget', rounds};
            const next = (await resultsRead(page, document, `${cardList} > ${skeleton}`, ['node'], {limit: 1}))[0]?.node;
            if (!next) return {exit: 'complete', rounds};
            rounds++;
            const before = rendered(), since = guard.elapsed();
            await page.scroll(document, next);
            roundVisibility('search', 'search-scroll-visibility', await visibilityNow(page), rounds, before);
            do {
                if (guard.left() <= renderReserveMs) return {exit: 'budget', rounds};
                if (guard.elapsed() - since >= renderStallMs) return {exit: 'stalled', rounds};
                await page.pause();
                await look();
            } while (rendered() <= before);
        }
    };
    await visibility('start');
    let collected: {exit: IhgResultsExit; rounds: number};
    for (;;) {
        try { collected = await collect(); break; }
        catch (error) {
            try { await rebound(error); }
            catch (failure) { if (!ended) await visibility('end', 'failed'); throw failure; }
        }
    }
    const {exit, rounds} = collected;
    roundVisibility('search', 'search-scroll-visibility', await visibilityNow(page), rounds, rendered(), true);
    traceEnd('search-scroll', exit === 'complete' ? 'completed' : 'partial', exit, rounds);
    if (!hotels.size) throw new HotelError('SITE_CHANGED', 'ihg-layer-results-cards');
    const order = [...hotels.keys()].sort((a, b) => a - b);
    return {hotels: order.map(i => hotels.get(i)!), total: children.length, exit, count: await hotelCount(page, document)};
}
/** The page's own "N hotels found" (find-hotels v14.154.0: `[data-testid="hotelCount"]` shows the
 * count of the hotels its card list holds, each a deferred card that renders once scrolled into view;
 * the list has no pagination). Undefined when absent or unreadable. */
async function hotelCount(page: IhgPage, document: string): Promise<number | undefined> {
    try {
        const [row] = await resultsRead(page, document, '[data-testid="hotelCount"]', ['text'], {limit: 1, maxText: 200});
        const value = row?.text?.match(/\d[\d,]*/)?.[0];
        return value === undefined ? undefined : Number(value.replace(/,/g, ''));
    } catch { return undefined; }
}

const roomName = '[data-testid="roomNameTestId"]';
const roomRows = (selector: string) => `[data-testid="roomRateContainer"] :is(${selector})`;
/** Live shadow2 open 2026-12-22 (early mode, signed in): the rooms page replaced its document about
 * 0.5 s after it was bound, and the next readiness read was refused `document-changed`, which ended the
 * open as BROWSER_ERROR. As on the results page, a retired rooms document is rebound to the tab's current
 * document (no new navigation) and read afresh; anything else is rethrown. */
async function roomsPage(session: IhgSession, tab: IhgTab, query: LayerQuery, ref: IhgHotelRef, hotel: string): Promise<string> {
    return primitivePage(session, 'rooms', async page => {
        const href = roomsHref(query, ref);
        return verifiedRooms(page, tab, await tab.open(page, href), href, hotel);
    });
}
/** The rooms page's address for the query's stay. A request-layer hotel (../request/) carries no hotel
 * page link: the query's destination stands. */
const roomsHref = (query: LayerQuery, ref: IhgHotelRef) => roomUrl(ihgStay(query, (ref.url ? new URL(ref.url).searchParams.get('qDest') : null) ?? query.destination), ref.code);
/** A bound rooms document once it lists its rooms and shows the wanted hotel and stay (rebinding a
 * retired document as it goes); any other hotel or stay is SITE_CHANGED. */
async function verifiedRooms(page: IhgPage, tab: IhgTab, bound: string, href: string, hotel: string): Promise<string> {
    let document = bound, rebinds = 0;
    const rebound = async (error: unknown) => {
        if (primitiveCode(error) !== 'document-changed') throw error;
        document = await tab.ready(page);
        trace({source: 'ihg', operation: 'rooms', stage: 'read', step: 'rooms-page-rebind', phase: 'point', cause: 'document-changed', counts: {rebinds: ++rebinds}});
    };
    const settled = async <T>(read: () => Promise<T>): Promise<T> => { for (;;) { try { return await read(); } catch (error) { await rebound(error); } } };
    await page.until(() => settled(async () => await page.count(document, roomRows(`${roomName}, [data-testid="roomsCount"]`)) > 1));
    const name = await settled(async () => (await text(page, document, content('[data-testid="hotelDetailsInfoHotelName"]'), 200))[0]), shownHref = await tab.href(page);
    const shown = new URL(shownHref ?? 'https://www.ihg.com/').searchParams, wanted = new URL(href).searchParams;
    if (!name || clean(name).toLowerCase() !== hotel.toLowerCase() || ['qSlH', 'qCiD', 'qCiMy', 'qCoD', 'qCoMy', 'qAdlt', 'qRms', 'qChld'].some(key => shown.get(key) !== wanted.get(key)))
        throw new HotelError('SITE_CHANGED', 'ihg-layer-rooms-stay-unverified');
    page.guard.usable();
    return document;
}
const indexRows = async (page: IhgPage, document: string, requireComplete = false) => {
    const read = await page.rows(document, roomRows(`${roomName}, [data-testid="hotelTitleSID"], [data-testid="amenityTextID"]`), ['text', 'attributes', 'visible'], {attributes: ['data-testid'], maxText: 200});
    if (requireComplete && !read.complete) return undefined;
    return read.rows;
};

const pointsReadReserveMs = 3000;
/** A rate card's fields. The current cash card (live 2026-12-22) prices under product-rate-price; only
 * that element's parts are read, so the struck-through product-rate-compare-to price never is. */
const rateRows = [...['rateNameOrPolicy', 'appRatePolicies', 'priceSID', 'transparent-fees-message', 'guest-count-info', 'product-rate-policies', 'product-rate-per-night']
    .map(id => `[data-testid="${id}"]`), ...['ihg-ui-price-cash', 'ihg-ui-price-currency', 'ihg-ui-price-frequency']
    .map(id => `[data-testid="product-rate-price"] [data-testid="${id}"]`)].join(', ');
/** The reviewed test ids an unpriced rate card's trace may name (ids this reader knows or saw on the live
 * card 2026-12-22), each with its fixed trace key. */
const KNOWN_CARD_IDS = new Map(['rateCard', 'rateNameOrPolicy', 'appRatePolicies', 'priceSID', 'transparent-fees-message', 'guest-count-info',
    'hotelPriceSID', 'show-and-hide-price', 'rateDetailsSID', 'rateDetailsBulletInfoSID', 'rewardNightRateName', 'final_value', 'tax-info',
    'product-rate-member-discount-IDMA2', 'product-rate-policies', 'non-refundable', 'product-rate-compare-to', 'product-rate-price',
    'ihg-ui-price-cash', 'ihg-ui-price-currency', 'ihg-ui-price-frequency', 'ihg-ui-price-spoken', 'product-rate-per-night', 'select-btn', 'price-disclaimer']
    .map(id => [id, `id.${id.toLowerCase().replace(/_/g, '-')}`]));
/** One hotel's opened and verified rooms page (as `ihgHotelRates` in ../layers.ts): its pairs' cash
 * pricing steps, then its Points mode step. Rate cards are grouped by reading each card's fields with the
 * card as the read's root, which gives the grouped parser its exact parent indices. */
export async function ihgPrimitiveHotelRates(session: IhgSession, document: string, input: Pick<Parameters<LayerReader['rooms']>[0], 'rooms' | 'payments'>, indexes: number[], out: RoomPageRead[]): Promise<void> {
    const index = await primitivePage(session, 'rooms', page => indexRows(page, document, input.payments.includes('cash')));
    if (index === undefined) {
        for (const i of indexes) {
            const pair = input.rooms[i]!;
            out[i] = pair.listed ? {...pair.listed, verified: pair.verify.map(() => 'not read: room index read was incomplete'), complete: false} : {status: 'not read', reason: 'room index read was incomplete'};
        }
        return;
    }
    const listed = ihgRoomIndex(index);
    type PricingObservation = GroupObservation | 'room-card-absent' | 'read-incomplete';
    let observation: PricingObservation = 'unknown';
    const fields = ['text', 'attributes', 'node', 'visible'] as const;
    const rows = (page: IhgPage, css: string, limit = 200) => page.rows(document, css, [...fields], {attributes: ['data-testid'], limit, maxText: 1500}).then(r => r.rows);
    /** Waits until every matched row is returned (rows really missing: read again). A read incomplete only
     * because a row's text reached the cap is kept, the row cut (as the results read, bb87b166): waiting
     * would never make it complete, and the room's step would run out its page time. */
    const completeRows = async (page: IhgPage, css: string, limit = 200, root?: string): Promise<IhgRow[]> => {
        let result: IhgRow[] = [];
        await page.until(async () => {
            const read = await page.rows(document, css, [...fields], {attributes: ['data-testid'], limit, maxText: 1500, ...root ? {root} : {}});
            const all = read.complete || read.total <= limit && read.rows.length >= read.total;
            observation = all ? 'unknown' : 'read-incomplete';
            if (!all) return false;
            result = read.rows;
            return true;
        });
        return result;
    };
    /** The named room's card, or undefined when the current mode does not list it. */
    const card = async (page: IhgPage, name: string, wait: boolean) => {
        const read = (css: string, limit?: number) => wait ? completeRows(page, css, limit) : rows(page, css, limit);
        const names = (await read('[data-testid="roomRateContainer"] app-room-rate-item [data-testid="roomNameTestId"]')).map(clean);
        const k = names.indexOf(name);
        if (k < 0) { if (wait) observation = 'room-card-absent'; return undefined; }
        const scope = `[data-testid="roomRateContainer"] app-room-rate-item:nth-of-type(${k + 1})`;
        if ((await read(`${scope} [data-testid="roomNameTestId"]`, 1)).map(clean)[0] !== name) throw new HotelError('SITE_CHANGED', 'ihg-layer-room-card');
        return scope;
    };
    /** The room's rate cards with their fields, as one parent-indexed read for the grouped parser. */
    const cardRows = async (page: IhgPage, scope: string): Promise<IhgRow[]> => {
        const cards = await completeRows(page, `${scope} [data-testid="rateCard"]`);
        const out: IhgRow[] = [];
        for (const root of cards) {
            const at = out.push({...root, parent: null}) - 1;
            for (const field of await completeRows(page, rateRows, 200, String(root.node))) out.push({...field, parent: at});
        }
        return out;
    };
    const nodeKey = (node: unknown) => String(node);
    /** C2 2026-12-19: cash pricing waited out its 20 s step 5 of 5 times with rate cards that had a label
     * but no price inside the card (rate-price-absent). The step waits until every card of the room is
     * priced, so one card without a price, or a moved price, fails the whole room. Value-free evidence for
     * the live check: how many cards were labelled and priced, and which test ids an unpriced card held.
     * Real-path run 2026-12-22: the trace writer refused the single record holding all of it (over its
     * 512-byte record limit) and wrote invalid-record instead, so the test ids go in their own points,
     * ID_KEYS per record. A test id is page-supplied text, so only the reviewed ids the reader knows are
     * named; every other id is counted under `unknown`, never written. */
    let cardShape: {shape: Record<string, number>; ids: Record<string, number>} | undefined;
    const describeCards = async (page: IhgPage, observed: IhgRow[]) => {
        const cards = observed.flatMap((row, i) => row.parent === null ? [i] : []);
        const holds = (card: number, id: string) => observed.some(row => row.parent === card && attribute(row, 'data-testid') === id);
        const unpriced = cards.filter(card => !holds(card, 'priceSID') && !holds(card, 'ihg-ui-price-cash'));
        const ids: Record<string, number> = {};
        const first = unpriced.length ? observed[unpriced[0]!]!.node : undefined;
        if (first !== undefined) for (const row of (await page.rows(document, '[data-testid]', ['attributes'], {attributes: ['data-testid'], limit: 60, root: String(first)})).rows) {
            const key = KNOWN_CARD_IDS.get(attribute(row, 'data-testid') ?? '') ?? 'unknown';
            ids[key] = (ids[key] ?? 0) + 1;
        }
        cardShape = {shape: {cards: cards.length, labelled: cards.filter(card => holds(card, 'rateNameOrPolicy')).length, priced: cards.length - unpriced.length,
            'unpriced-ids': Object.keys(ids).length}, ids};
    };
    const ID_KEYS = 4;
    const traceCardShape = ({shape, ids}: NonNullable<typeof cardShape>, cause: string) => {
        trace({source: 'ihg', operation: 'rooms', stage: 'read', step: 'pricing-cards', phase: 'end', outcome: 'timeout', cause, counts: shape});
        const entries = Object.entries(ids);
        for (let at = 0; at < entries.length; at += ID_KEYS)
            trace({source: 'ihg', operation: 'rooms', stage: 'read', step: 'pricing-card-ids', phase: 'point', counts: Object.fromEntries(entries.slice(at, at + ID_KEYS))});
    };
    const cash = new Map<number, {rates: Rate[]; verified: string[]}>();
    const cashRate = (rate: Rate) => !!rate.payment?.startsWith('cash');
    const late = new Set<number>(), timeoutReasons = new Map<number, string>();
    let stopped = false;
    if (input.payments.includes('cash')) for (const i of indexes) {
        const pair = input.rooms[i]!;
        if (pair.listed && !pair.verify.some(cashRate)) continue;
        if (stopped) { late.add(i); timeoutReasons.set(i, 'not attempted after an earlier pricing timeout'); continue; }
        observation = 'unknown';
        let round = 0, cards = 0;
        const read = await unlessSlow(slow(session), () => primitivePage(session, 'pricing', async page => {
            if (!listed.some(room => room.name === pair.room.name)) { page.guard.usable(); return undefined; }
            let scope: string | undefined;
            await page.until(async () => !!(scope = await card(page, pair.room.name, true)));
            const expand = (await completeRows(page, `${scope} [data-testid="show-and-hide-price"] button`, 1))[0]?.node;
            if (!expand) throw new HotelError('SITE_CHANGED', 'ihg-layer-view-prices');
            await page.click(document, expand);
            const readyRates = async () => {
                let observed: IhgRow[] = [], parsed: Rate[] = [];
                await page.until(async () => {
                    observed = await cardRows(page, scope!);
                    cards = observed.filter(row => row.parent === null).length;
                    roundVisibility('rooms', 'pricing-visibility', await visibilityNow(page), ++round, cards);
                    const result = groupedCashRates(observed, nodeKey);
                    parsed = result.rates; observation = result.observation;
                    if (result.observation !== 'unknown') await describeCards(page, observed);
                    return result.observation === 'unknown' && parsed.length > 0;
                });
                return {observed, parsed};
            };
            const ready = await readyRates(), rates = pair.listed ? [] : ready.parsed;
            const verified: string[] = [];
            for (const rate of pair.verify.filter(cashRate)) {
                const label = rate.label, button = groupedRateButton((await readyRates()).observed, rate.ref as IhgRateRef, nodeKey);
                if (!button) { verified.push('this rate is no longer listed at its place on the room card.'); continue; }
                await page.click(document, button);
                await page.until(async () => await page.count(document, '[role="dialog"] [data-testid="rateDetailsSID"]') > 0);
                const title = clean((await rows(page, '[role="dialog"] .p-dialog-title', 1))[0] ?? {}) || label;
                const price = clean((await rows(page, '[role="dialog"] .price-details-container', 1))[0] ?? {});
                verified.push(ihgRateDetails(title, price, (await rows(page, '[role="dialog"] [data-testid="rateDetailsBulletInfoSID"]')).map(clean)));
                const close = (await rows(page, '[role="dialog"] .p-dialog-close-button', 1))[0]?.node;
                if (!close) throw new HotelError('SITE_CHANGED', 'ihg-layer-rate-details-close');
                await page.click(document, close);
                await page.until(async () => await page.count(document, '[role="dialog"] [data-testid="rateDetailsSID"]') === 0);
            }
            page.guard.usable();
            if (round) roundVisibility('rooms', 'pricing-visibility', await visibilityNow(page), round, cards, true);
            return {rates, verified};
        }));
        // A timed-out step has no time left for a sample: its end reads unknown; its last poll has the sample.
        if (read && 'status' in read && round) roundVisibility('rooms', 'pricing-visibility', 'unknown', round, cards, true);
        if (read && 'status' in read && cardShape) traceCardShape(cardShape, observation);
        cardShape = undefined;
        if (read && 'status' in read) { stopped = true; late.add(i); timeoutReasons.set(i, `pricing attempt timed out; last completed observation: ${observation}`); }
        else if (read) cash.set(i, read);
    }
    const points = new Map<number, Rate[]>(), fresh = indexes.filter(i => !input.rooms[i]!.listed);
    let noReward: string | undefined, pointsNote: string | undefined;
    const wantsPoints = fresh.length > 0 && input.payments.some(kind => kind !== 'cash');
    // Live 2026-12-22, 36b25da8 (trial hidden-ihg-cash): cash priced on the hidden tab, 3 cards per poll and
    // no timeout, every rate matching the shown run (the earlier hidden cash timeouts were IHG's renamed
    // card fields, 5f6e160a). The Points options appeared only on a shown tab (real-path run 2026-12-22),
    // so each hotel's tab is shown once, right before its Points step; a cash-only read shows nothing.
    // r30: the show and the Points step take one front turn, released after the step. With no turn the
    // tab is not shown and Points are not read (the pairs stay incomplete and in Retry, not timed out).
    // The show is its own short step before the Points step's clock, both under the turn's 20 s hold
    // (kept, r30 review): in 19 local traces a completed Points step took 1.5 to 4.9 s; the three that
    // timed out ended at 17.1 to 17.3 s (the container wait keeps a 3 s reserve). Only a Points step that
    // runs to its own limit can outlast the hold, by the show's share: the accepted case of a read
    // longer than its turn. A hidden session's tab draws the options unseen: no turn and no show.
    const turn = wantsPoints && !session.hidden ? await frontTurns.take({source: 'ihg', operation: 'rooms', stage: 'read'}, {signal: session.signal}) : undefined;
    const skipped = new Map<number, string>();
    if (turn && !turn.got) for (const i of fresh) { late.add(i); skipped.set(i, 'points not read: their tab could not be brought to the front'); }
    try {
        if (turn?.got) {
            await primitivePage(session, 'rooms', page => page.call('tab.present', {tab: session.tab}));
            trace({source: 'ihg', operation: 'rooms', stage: 'read', step: 'rates-page-shown', phase: 'point', cause: 'before-points'});
        }
        const pointsSlow = wantsPoints && (session.hidden || !!turn?.got) && !!await unlessSlow(slow(session), () => primitivePage(session, 'pricing', async page => {
            const {guard} = page;
            const traceEnd = (step: string, outcome: 'completed' | 'failed' | 'timeout', cause?: string, counts?: Record<string, number>) =>
                trace({source: 'ihg', operation: 'rooms', stage: 'read', step, phase: 'end', outcome, ...cause ? {cause} : {}, dur: guard.elapsed(), ...counts ? {counts} : {}});
            let round = 0, found = 0;
            /** The step's end sample; true when a hidden read's tab no longer draws, its points then not read. */
            const ended = async () => {
                const seen = await visibilityNow(page);
                roundVisibility('rooms', 'points-visibility', seen, round, found, true);
                return !!session.hidden && seen === 'hidden';
            };
            const undrawn = (step = 'points-container') => { undrawnPoints({points, late, skipped}, fresh); traceEnd(step, 'failed', 'stopped-drawing'); guard.usable(); };
            const mode = (await rows(page, '[data-testid="roomRateContainer"] [data-testid="btnPoints"]', 1))[0]?.node;
            // A hidden tab that stopped drawing may only not have drawn the button: neither a page without points nor a changed site.
            if (!mode && session.hidden && await ended()) return undrawn('points-mode');
            // Signed out, a page without the points mode shows this visitor no points: the cash rates stand,
            // labelled, rather than the page being taken for a changed site.
            if (!mode && session.visitor) { pointsNote = 'IHG\'s rates page, read signed out, offered no points option for this room.'; traceEnd('points-mode', 'completed', 'mode-absent-signed-out'); guard.usable(); return; }
            if (!mode) { traceEnd('points-mode', 'failed', 'mode-absent'); throw new HotelError('SITE_CHANGED', 'ihg-layer-points-mode'); }
            await page.click(document, mode);
            traceEnd('points-mode', 'completed');
            for (;;) {
                found = await page.count(document, '[data-testid="roomRateContainer"] :is([data-testid="rewardNightsContainer"], [data-testid="noRewardNightText"])');
                roundVisibility('rooms', 'points-visibility', await visibilityNow(page), ++round, found);
                if (found) break;
                if (guard.left() <= pointsReadReserveMs) { await ended(); traceEnd('points-container', 'timeout'); throw new HotelError('HOTEL_PAGE_TIMEOUT', `page-pricing-${guard.phase()}-timeout`); }
                await page.pause();
            }
            await page.pause(1000);
            if (!await page.count(document, '[data-testid="roomRateContainer"] [data-testid="rewardNightsContainer"]')) {
                noReward = unique(await rows(page, '[data-testid="roomRateContainer"] [data-testid="noRewardNightText"]', 5)).join(' ').replace(/\s*Change Dates$/i, '') || 'no Reward Nights shown';
                if (await ended()) { noReward = undefined; return undrawn(); }
                traceEnd('points-container', 'completed', 'no-reward-nights');
                guard.usable();
                return;
            }
            let absent = 0;
            for (const i of fresh) {
                const name = input.rooms[i]!.room.name, scope = await card(page, name, false);
                if (!scope) { absent++; continue; }
                const got = await page.rows(document, `${scope} :is([data-testid="roomNameTestId"], [data-testid="rewardNightRateName"], [data-testid="final_value"], [data-testid="tax-info"])`, [...fields], {attributes: ['data-testid'], limit: 200, maxText: 1500});
                points.set(i, ihgPointsRates(got.rows, input.payments).get(name) ?? []);
            }
            if (await ended()) return undrawn();
            traceEnd('points-container', 'completed', 'reward-nights', {rooms: fresh.length, absent});
            guard.usable();
        }));
        if (pointsSlow) for (const i of fresh) if (!points.has(i)) late.add(i);
    } finally { await turn?.release(); }
    ihgPairResults(input, indexes, {listed, cash, points, ...noReward === undefined ? {} : {noReward}, ...pointsNote === undefined ? {} : {pointsNote}, late, timeoutReasons, skipped}, out);
}

type SearchInput = Parameters<LayerReader['search']>[0];
type OpenInput = Parameters<LayerReader['open']>[0];
type RoomsInput = Parameters<LayerReader['rooms']>[0];
/** The results page after the destination lookup: its rendered cards, filtered as the query asks. */
async function ihgFrontSearch(session: IhgSession, tab: IhgTab, input: SearchInput, resolved: string): Promise<SearchPage> {
    return primitivePage(session, 'search', async page => {
        const document = await tab.open(page, resultsUrl(ihgStay(input.query, resolved)));
        const {hotels, total, exit, count} = await ihgPrimitiveResults(page, document, tab);
        const stop = exit === 'stalled' ? ' before it stopped rendering more' : exit === 'budget' ? ' within the page step' : '';
        return {hotels: hotels.filter(hotel => ihgWanted(input.query, hotel)), coverage: `${hotels.length} of ${total} hotels shown: the results page renders its cards a few at a time; these are the nearest ones it rendered${stop}${ihgFiltered(input.query) ? ', then filtered by the requested distance, name or brand' : ''}.`};
    });
}
/** The query's distance, name and brand filters over a hotel as listed. */
function ihgWanted(query: LayerQuery, hotel: SearchHotel): boolean {
    const {maxDistance, distanceUnit} = query;
    const shown = hotel.distance?.match(distanceUnit === 'km' ? /\(([\d.]+)\s*km\)/ : /^([\d.]+)\s*mi/)?.[1];
    const near = maxDistance === undefined || shown !== undefined && Number(shown) <= maxDistance;
    return near && (!query.name || hotel.name.toLowerCase().includes(query.name.toLowerCase())) && (!query.brand || hotel.name.toLowerCase().includes(query.brand.toLowerCase()));
}
const ihgFiltered = (query: LayerQuery) => !!(query.name || query.brand || query.maxDistance !== undefined);
/** A results read that shows its tab, inside one front turn (r30): the show, the load and the read
 * take one turn, given back when the read returns. With no turn nothing is
 * shown and the results page is not opened: a hidden results page draws no cards (r6c-r6e), so the read
 * fails at once as HOTEL_PAGE_NOT_RENDERED, which says why and to retry. */
async function withResultsTurn<T>(session: IhgSession, operation: 'search' | 'open', read: () => Promise<T>): Promise<T> {
    const turn = await frontTurns.take({source: 'ihg', operation, stage: 'search'}, {signal: session.signal});
    if (!turn.got) throw new HotelError('HOTEL_PAGE_NOT_RENDERED', 'ihg-results-no-front-turn');
    try { return await read(); }
    finally { await turn.release(); }
}
/** The open result's room list is read from the cash rooms page. Live real-par10 (796ea54a): for one stay
 * IHG's points page showed 19 room types and the cash page 17; three were points-only. When points are
 * requested the result says so, so a missing room is not read as absent. */
export const pointsOnlyRoomsLine = 'Room types IHG offers only with points are not listed: this room list is read from the cash rates page.';
export const ihgOpenCoverage = (payments: readonly PaymentKind[]): string | undefined => payments.some(kind => kind !== 'cash') ? pointsOnlyRoomsLine : undefined;
/** One hotel's own page and its rooms page's index, from the hotel's card link. */
async function ihgFrontOpen(session: IhgSession, tab: IhgTab, input: OpenInput, hotel: SearchHotel): Promise<HotelPageRead> {
    return unlessSlow(slow(session), async (): Promise<HotelPageRead> => {
        const known = hotel.ref as Partial<IhgHotelRef>;
        if (!known.code || !known.url) throw new HotelError('SITE_CHANGED', 'ihg-layer-hotel-link-absent');
        const ref: IhgHotelRef = {code: known.code, name: known.name ?? hotel.name, url: known.url};
        const info = await hotelPage(session, tab, ref.url);
        let document = await roomsPage(session, tab, input.query, ref, ref.name);
        // A rooms document retired after the rooms page settled is rebound once and, after the rooms
        // page's own readiness, hotel-name and stay checks, read afresh.
        const index = await primitivePage(session, 'rooms', page => indexRows(page, document, input.payments.includes('cash')).catch(async error => {
            if (primitiveCode(error) !== 'document-changed') throw error;
            trace({source: 'ihg', operation: 'open', stage: 'read', step: 'rooms-page-rebind', phase: 'point', cause: 'document-changed', counts: {rebinds: 1}});
            document = await verifiedRooms(page, tab, await tab.ready(page), roomsHref(input.query, ref), ref.name);
            return indexRows(page, document, input.payments.includes('cash'));
        }));
        if (index === undefined) return {status: 'not read', reason: 'room index read was incomplete'};
        const coverage = ihgOpenCoverage(input.payments);
        return {status: 'read', ref, ...info.address ? {address: info.address} : {}, amenities: info.amenities, information: {text: info.text, capturedAt: info.capturedAt}, rooms: ihgRoomIndex(index), ...coverage ? {coverage} : {}};
    });
}
/** One hotel's pairs at `indexes` from its rooms page, written to `out`. */
async function ihgFrontRooms(session: IhgSession, tab: IhgTab, input: RoomsInput, indexes: number[], out: RoomPageRead[]): Promise<void> {
    const ref = input.rooms[indexes[0]!]!.hotel.ref as IhgHotelRef;
    const failed = await unlessSlow(slow(session), async () => ihgPrimitiveHotelRates(session, await roomsPage(session, tab, input.query, ref, ref.name), input, indexes, out));
    if (failed) for (const i of indexes) out[i] = failed;
}
/** The rooms command's pairs, grouped by hotel in first-seen order. */
function ihgRoomsByHotel(input: RoomsInput): number[][] {
    const byHotel = new Map<string, number[]>();
    input.rooms.forEach((pair, i) => byHotel.set(pair.hotel.hotel, [...byHotel.get(pair.hotel.hotel) ?? [], i]));
    return [...byHotel.values()];
}

/** The layered reads over a runner that proves the account and lends its tab (H1/M-account wiring). */
export function ihgPrimitiveLayers(run: Run): LayerReader {
    return {
        async search(input, context): Promise<SearchPage> {
            return run(input.profile, context, async session => {
                const tab = new IhgTab(session.tab);
                const resolved = await primitivePage(session, 'search', page => ihgPrimitiveDestination(page, tab, input.query));
                if (session.hidden) return ihgFrontSearch(session, tab, input, resolved);
                // Without emulation the results page draws its cards only in a shown tab (C3 render failures: a hidden page
                // rendered none). Shown once per search, signed in, just before the list is read; the
                // hotel and rooms pages render hidden (r6k) and are not shown.
                return withResultsTurn(session, 'search', async () => {
                    await primitivePage(session, 'search', page => page.call('tab.present', {tab: session.tab}));
                    trace({source: 'ihg', operation: 'search', stage: 'search', step: 'search-results-shown', phase: 'point'});
                    return ihgFrontSearch(session, tab, input, resolved);
                });
            });
        },
        async open(input, context): Promise<HotelPageRead[]> {
            return run(input.profile, context, async session => {
                const tab = new IhgTab(session.tab), out: HotelPageRead[] = [];
                for (const hotel of input.hotels) out.push(await ihgFrontOpen(session, tab, input, hotel));
                return out;
            });
        },
        async rooms(input, context): Promise<RoomPageRead[]> {
            const out: RoomPageRead[] = [];
            await run(input.profile, context, async session => {
                const tab = new IhgTab(session.tab);
                // The rooms pages and cash pricing read on the hidden tab; each hotel's Points step shows it
                // (ihgPrimitiveHotelRates, live 2026-12-22, 36b25da8).
                for (const indexes of ihgRoomsByHotel(input)) await ihgFrontRooms(session, tab, input, indexes, out);
            });
            return out;
        },
        async points(input, context): Promise<PointsBalance> {
            const balance = await run(input.profile, context, session => primitivePage(session, 'search', async page => {
                const tab = new IhgTab(session.tab), document = await tab.open(page, ihgHomeURL);
                let found: string | undefined;
                await page.until(async () => !!(found = ihgBalance((await text(page, document, 'header a, header span', 160)).map(clean))));
                page.guard.usable();
                return found!;
            }));
            return {program: 'IHG One Rewards', balance: `${balance} points`};
        },
    };
}
