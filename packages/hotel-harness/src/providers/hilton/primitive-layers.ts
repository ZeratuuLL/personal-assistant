import type {LocalHotelOperation} from '../../connector/operation.js';
import {currentPage, delay, inPage, type PageGuard, type PageKind} from '../../connector/page-budget.js';
import {HotelError} from '../../errors.js';
import {normalName} from '../../layers/names.js';
import type {HotelPageRead, LayerContext, LayerReader, RoomPageRead, SearchHotel, SearchPage} from '../../layers/reader.js';
import {commandSignal, runWork, unlessSlow} from '../connector-run.js';
import {hiltonHomeURL} from './addresses.js';
import {HiltonGraph, pricingProfile, readPricingConfig, SignedOutPrices, type PricingConfig} from './graphql.js';
import {classifyPage, keepsReadData, sampleCounts, samplePage} from './recognition.js';
import {hotelAddressSelector, hotelBlocksSelector, hotelGridSelector, hotelRead, hotelReadySelector, listedRates, parseHotelPage, parseRoomsPage, parseSearchPage, pointsOf, pointsSelector,
    moreRatesNode, parseVisitorPoints, pointsUnit, parseVisitorRates, visitorButtonsSelector, visitorListed, visitorPamSelector, visitorPointsBoxSelector, visitorPointsSelector, visitorRatesSelector, visitorRoomLabelSelector,
    ratesSummary, roomsCardSelector, roomsCountSelector, roomsHeadSelector, roomsRowsSelector, roomsSummarySelector, searchCardAttributes, searchCardSelector, searchCardsReady,
    searchControlsAttributes, searchControlsSelector, searchNextSelector, searchResult, searchShowing, searchShowingSelector, searchStay, stayOf, text, verifyRate, visible,
    type HiltonHotelRef, type HiltonPay, type HotelInfo, type RoomCard, type RoomsPage, type VisitorPoints, type VisitorRates} from './parse.js';
import {HiltonPrimitiveAccount, HiltonPrimitiveSession, settledOrPageEnd} from './primitive-account.js';
import {documentMoved, HiltonTab, primitiveCode, primitiveFailure, type HiltonGrant, type HiltonRow} from './primitive-page.js';
import {hotelTrace, outcomeOfCode} from '../../connector/trace.js';
import {hiltonPaymentInput, hiltonRoomOf, hiltonRoomsInput, type HiltonSelection, type HiltonStay} from './rate-reads.js';
import {hiltonBookingURL, hiltonSearchURL} from './requests.js';

/** Hilton's layered reads on an installation that advertises browser-primitives v1. The pages,
 * selectors and parsers are those of the legacy path (`parse.ts`), so the offers and amounts are the
 * same; every page is driven from here through generic primitives. The connector operation carries
 * only admission and the `primitive` method (interface need to H1).
 *
 * Every work page waits for its own session to settle before the command leaves it (C2 2026-12-19:
 * details lost the session after the hotel page and the rooms page were left as soon as their
 * content showed; see `leave`). */
const transitionGapMs = 4000;
const pollMs = 500;

async function run<T>(profile: string | undefined, context: LayerContext, work: (op: LocalHotelOperation, tabs: Tabs) => Promise<T>, searchProofHref?: string): Promise<T> {
    const {signal, dispose} = commandSignal(context.signal);
    const session = new HiltonPrimitiveSession();
    try {
        return await runWork({source: 'hilton', profile, driver: () => new HiltonPrimitiveAccount(session, {searchProofHref}), signal, onHumanLogin: context.onHumanLogin, seams: context.connector, invocation: context.invocation},
            async op => {
                const tabs = new Tabs(await session.grant(op), signal), invocation = context.invocation;
                // Known before the work starts: no profile, or a sign-in that ended without a proven session.
                if (invocation?.signedOut) tabs.tab.visitor = {siteShowsSignedIn: () => invocation.markSiteShowsSignedIn()};
                try { return await work(op, tabs); } finally { await tabs.close(); }
            });
    } finally { await session.close(); dispose(); }
}
/** The command's one work tab, its transitions spaced apart (no bursts). */
class Tabs {
    readonly tab: HiltonTab;
    private last = 0;
    constructor(grant: HiltonGrant, private readonly signal: AbortSignal) { this.tab = new HiltonTab(grant); }
    async pace(): Promise<void> {
        const wait = this.last + transitionGapMs - Date.now();
        if (this.last && wait > 0) await delay(wait, this.signal);
        this.last = Date.now();
    }
    async open(url: string): Promise<HiltonTab> { await this.pace(); await this.tab.open(url); return this.tab; }
    close(): Promise<void> { return this.tab.close(); }
}
/** One page step (one fixed 20 s end); `work` completes it. */
const page = <T>(op: LocalHotelOperation, kind: PageKind, work: (guard: PageGuard) => Promise<T>): Promise<T> =>
    inPage({kind, provider: 'hilton', operationEnd: op.deadline}, async guard => {
        try { const value = await work(guard); guard.complete(); return value; } catch (error) { throw primitiveFailure(error, `hilton-${kind}`); }
    });
/** Polls until `ready` holds. With `rounds`, each read round first takes one visibility sample (one
 * short `tab.state`, `HiltonTab.facts`) and tallies it value-free as `round-visible`, `round-hidden`
 * or `round-unknown`: whether a page's reads ran while it was shown (tab-conflict step 1). */
async function until(tab: HiltonTab, ready: () => Promise<boolean>, rounds?: Record<string, number>): Promise<void> {
    for (;;) {
        if (rounds) { const key = `round-${visibilityOf(await tab.facts())}`; rounds[key] = (rounds[key] ?? 0) + 1; }
        if (await ready()) return;
        await tab.pause(pollMs);
    }
}
const visibilityOf = (facts: Record<string, number>): string => Object.keys(facts).find(key => key.startsWith('visibility-'))!.slice('visibility-'.length);
/** A page read's end record: one visibility sample at the end (its state, `visible`, `hidden` or
 * `unknown`, is the record's cause), the rounds' tally and the cards read. */
async function readEnd(tab: HiltonTab, step: string, error: unknown, rounds: Record<string, number>, counts: Record<string, number>): Promise<void> {
    const code = error === undefined ? undefined : error instanceof HotelError ? error.code : primitiveCode(error);
    const facts = await tab.facts();
    hotelTrace({source: 'hilton', stage: 'search', step, phase: 'end', outcome: error === undefined ? 'completed' : code ? outcomeOfCode(code) : 'failed', cause: visibilityOf(facts), counts: {...facts, ...rounds, ...counts}});
}
/** Before the command leaves a work page: the page's own session has settled (its header shows the
 * signed-in balance). A page that settles signed out names itself, so a lost session is caught where
 * it is lost instead of at the next proof. */
/** What a signed-in leave keeps of its page step for the tab's cleanup when it returns at the step's end. */
const leaveReserveMs = 1500;
export async function leave(tab: HiltonTab, where: 'search-page' | 'hotel-page' | 'rooms-page' | 'rates-page'): Promise<void> {
    // Signed out (live so-hilton1 2026-12-23: a visitor's search page was read, then rejected here as a
    // lost session): a visitor's page is expected signed out, with no stable wait. A refusal or a
    // challenge still stops; a page that shows an account anyway is recorded on the label.
    // Live so-hilton3 2026-12-23: a hidden visitor rooms page read 18 cards, then sampled `unknown` until
    // the page's end. Signed out, one sample decides and an unknown one is never an error: the data stands.
    if (tab.visitor) {
        const sample = await samplePage(tab), visitorState = classifyPage(sample);
        hotelTrace({source: 'hilton', stage: 'search', step: `hilton-leave-${where}`, phase: 'end', outcome: 'completed', cause: visitorState, counts: {...sampleCounts(sample), ...await tab.facts()}});
        if (visitorState === 'signed-in') tab.visitor.siteShowsSignedIn();
        if (visitorState === 'access-denied') throw new HotelError('ACCESS_DENIED', `hilton-${where}-refusal`);
        if (visitorState === 'challenge') throw new HotelError('VERIFICATION_REQUIRED', `hilton-${where}-challenge`);
        return;
    }
    // Signed in, the settle wait stays as it was (C2 2026-12-19: pages left too early lost the session).
    // Live so-hilton4 (Hilton Miami Downtown): every sample read unknown until the page's end, the rooms
    // already read. At the step's end such a page keeps its data when only the title or points reads were
    // cut and no sign-in control or password field shows (brief 173); the final proof still decides.
    const {state, sample} = await settledOrPageEnd(tab, leaveReserveMs, keepsReadData);
    if (state === 'unknown') {
        hotelTrace({source: 'hilton', stage: 'search', step: `hilton-leave-${where}`, phase: 'end', outcome: 'completed', cause: 'unknown', counts: {...sampleCounts(sample), ...await tab.facts()}});
        return;
    }
    if (state === 'signed-out') throw new HotelError('SIGNED_OUT', `hilton-session-lost-${where}`);
    if (state === 'access-denied') throw new HotelError('ACCESS_DENIED', `hilton-${where}-refusal`);
    if (state === 'challenge') throw new HotelError('VERIFICATION_REQUIRED', `hilton-${where}-challenge`);
}

type Unshown = 'cash' | 'points' | 'payment options';
/** One price kind a signed-out read did not read (Hilton's GraphQL rule needs a signed-in guest id, so
 * the request is not sent). It says the tool did not read it, never that Hilton does not show it. */
export const unshownLine = (kind: Unshown) => kind === 'payment options' ? 'The tool did not read Hilton\'s payment totals for this rate signed out.'
    : `The tool did not read Hilton's ${kind} prices for this room signed out.`;
/** A signed-out GraphQL read: each price kind the tool could not read is left out and named. */
export async function shown<T>(tab: HiltonTab, missing: Set<Unshown>, kind: Unshown, read: () => Promise<T>): Promise<T | undefined> {
    try { return await read(); }
    catch (error) { if (tab.visitor && error instanceof SignedOutPrices) { missing.add(kind); return undefined; } throw error; }
}

/** A loaded rooms page, read once it shows its summary and its rooms (or its no-rooms line). */
export async function readRoomsPage(tab: HiltonTab, stay: HiltonStay, hotel: string): Promise<RoomsPage> {
    const rounds: Record<string, number> = {};
    let cards = 0;
    try {
        await until(tab, async () => await tab.count(roomsSummarySelector) > 0 && ((cards = await tab.count(roomsCardSelector)) > 0 || await tab.count(roomsCountSelector) > 0), rounds);
        const head = visible(await tab.read(roomsHeadSelector, {attributes: ['data-testid'], text: 400}));
        const rows = visible(await tab.read(roomsRowsSelector, {attributes: ['data-testid', 'id'], text: 240}));
        const parsed = parseRoomsPage(head, rows, stay, hotel);
        await readEnd(tab, 'hilton-rooms-read', undefined, rounds, {cards: parsed.cards.length});
        return parsed;
    } catch (error) { await readEnd(tab, 'hilton-rooms-read', error, rounds, {cards}); throw error; }
}
/** A loaded hotel page, read once its amenities grid shows (its cards: the grid's entries). */
export async function readHotelPage(tab: HiltonTab): Promise<HotelInfo> {
    const rounds: Record<string, number> = {};
    let cards = 0;
    try {
        await until(tab, async () => await tab.count(hotelReadySelector) > 0, rounds);
        const address = visible(await tab.read(hotelAddressSelector, {text: 300}))[0];
        const grid = visible(await tab.read(hotelGridSelector, {attributes: ['data-testid'], text: 200}));
        cards = grid.length;
        const blocks = await tab.read(hotelBlocksSelector, {text: 1500});
        await readEnd(tab, 'hilton-hotel-read', undefined, rounds, {cards});
        return parseHotelPage(address, grid, blocks);
    } catch (error) { await readEnd(tab, 'hilton-hotel-read', error, rounds, {cards}); throw error; }
}
/** What a results page keeps of its page step (ms) for the reads and the leave after its wait. */
const searchReserveMs = 3000;
/** One read of a loaded results page: its cards once every card shows its price block, or as they stand
 * when the page step is down to its reserve (a card without its price block is then "not read"), and
 * the next page's control when there is one. */
export async function readSearchPage(tab: HiltonTab, query: Parameters<LayerReader['search']>[0]['query'], previous: string): Promise<{hotels: SearchHotel[]; heading: string; showing: string; next?: string}> {
    let rows: HiltonRow[] = [], controls: HiltonRow[] = [], showing = '';
    let stay: ReturnType<typeof searchStay> | undefined;
    // The results wait is rendering-dependent: its start and its end or failure carry the tab's
    // value-free facts (placement, visibilityState, frozen, discarded) to explain render failures, and
    // at its end how the stay controls showed the query's stay (value-free: match, absent or other),
    // and `stay-dates-spacing` when the dates label read differed from its one-line form (live r4).
    const datesSpaced = () => !!controls.find(row => row.attributes?.some(a => a.name === 'data-testid' && a.value === 'search-dates-button'))?.spaced?.includes('aria-label');
    const stayFacts = (): Record<string, number> => stay ? {[`stay-dates-${stay.dates}`]: 1, ...datesSpaced() ? {'stay-dates-spacing': 1} : {}, [`stay-rooms-${stay.rooms}`]: 1} : {};
    // Per read round one visibility sample, tallied; at the end the end sample's state as the cause and
    // the cards read (tab-conflict step 1).
    const rounds: Record<string, number> = {};
    const cards = () => ({cards: rows.filter(row => row.attributes?.some(a => a.name === 'data-testid' && a.value?.startsWith('hotel-card-'))).length});
    hotelTrace({source: 'hilton', stage: 'search', step: 'hilton-results-wait', phase: 'start', counts: await tab.facts()});
    try {
        // Live r1 (2026-12-20, joint, inactive hidden tab): the cards were ready, but the stay controls,
        // read at once after them, did not show the query's stay. The page is read once its cards and
        // its stay controls are both ready, inside the same page end.
        await until(tab, async () => {
            const shown = searchShowing((await tab.read(searchShowingSelector, {text: 120}))[0], previous);
            if (!shown) return false;
            rows = visible(await tab.read(searchCardSelector, {attributes: searchCardAttributes, text: 900}));
            if (!searchCardsReady(rows, (currentPage()?.left() ?? Infinity) <= searchReserveMs)) return false;
            controls = await tab.read(searchControlsSelector, {attributes: searchControlsAttributes});
            stay = searchStay(controls, query);
            if (stay.dates !== 'match' || stay.rooms !== 'match') return false;
            showing = shown;
            return true;
        }, rounds);
    } catch (error) {
        const code = error instanceof HotelError ? error.code : primitiveCode(error);
        await readEnd(tab, 'hilton-results-wait', error, rounds, {...stayFacts(), ...cards()});
        // A page that still shows a different stay at its end is the wrong page; one whose stay
        // controls never rendered did not finish, and its page timeout stands.
        if (code === 'HOTEL_PAGE_TIMEOUT' && (stay?.dates === 'other' || stay?.rooms === 'other')) throw new HotelError('SITE_CHANGED', 'hilton-search-stay-unverified');
        throw error;
    }
    await readEnd(tab, 'hilton-results-wait', undefined, rounds, {...stayFacts(), ...cards()});
    const parsed = parseSearchPage(rows, controls, query);
    const next = parsed.next ? (await tab.read(searchNextSelector, {fields: ['text', 'node'], limit: 1}))[0]?.node : undefined;
    return {hotels: parsed.hotels, heading: parsed.heading, showing, ...next ? {next} : {}};
}

/** The rooms page of one hotel for the query's stay (`parseRoomsPage` decides what is kept). Hilton's
 * pages are all read hidden, none is shown: the list (live r4-r6, 36 of 36 cards), and the hotel and
 * rooms pages (live 2026-12-22 on 40baa595 with their presents skipped: the same 12 rooms, and the same
 * 15 rates for each of two rooms, as the shown run). */
async function roomsPage(op: LocalHotelOperation, tabs: Tabs, stay: HiltonStay, hotel: string): Promise<RoomsPage> {
    return page(op, 'rooms', async guard => {
        const tab = await tabs.open(hiltonBookingURL(stay));
        const parsed = await readRoomsPage(tab, stay, hotel);
        guard.usable();
        await leave(tab, 'rooms-page');
        return parsed;
    });
}

async function search(input: Parameters<LayerReader['search']>[0], context: LayerContext): Promise<SearchPage> {
    const query = input.query;
    return run(input.profile, context, async (op, tabs) => {
        const hotels: SearchHotel[] = [];
        let opened = false, showing = '', heading = '';
        for (;;) {
            const next = await page(op, 'search', async guard => {
                const tab = opened ? tabs.tab : await tabs.open(hiltonSearchURL(query));
                opened = true;
                const read = await readSearchPage(tab, query, showing);
                showing = read.showing;
                heading ||= read.heading;
                hotels.push(...read.hotels);
                guard.usable();
                if (!read.next) await leave(tab, 'search-page');
                return read.next;
            });
            if (!next) break;
            await tabs.pace();
            await tabs.tab.act(next, {kind: 'click'});
        }
        return searchResult(hotels, showing, heading, query);
    }, hiltonSearchURL(query));
}

async function open(input: Parameters<LayerReader['open']>[0], context: LayerContext): Promise<HotelPageRead[]> {
    return run(input.profile, context, async (op, tabs) => {
        const out: HotelPageRead[] = [];
        for (const hotel of input.hotels) out.push(await unlessSlow(op, async (): Promise<HotelPageRead> => {
            const ref = hotel.ref as HiltonHotelRef, stay = stayOf(ref.code, input.query);
            const info: HotelInfo = await page(op, 'search', async guard => {
                const tab = await tabs.open(ref.url);
                const read = await readHotelPage(tab);
                guard.usable();
                await leave(tab, 'hotel-page');
                return read;
            });
            return hotelRead(ref, info, await roomsPage(op, tabs, stay, ref.name));
        }));
        return out;
    }, hiltonSearchURL(input.query));
}

async function rooms(input: Parameters<LayerReader['rooms']>[0], context: LayerContext): Promise<RoomPageRead[]> {
    const wantsCash = input.payments.includes('cash'), wantsAward = input.payments.some(p => p === 'points' || p === 'cash_points'), mixed = input.payments.includes('cash_points');
    return run(input.profile, context, async (op, tabs) => {
        if (tabs.tab.visitor) return visitorRooms(op, tabs, input, wantsCash, wantsAward);
        const out: RoomPageRead[] = new Array(input.rooms.length);
        const hotels = [...new Set(input.rooms.map(pair => (pair.hotel.ref as HiltonHotelRef).code))];
        for (const code of hotels) {
            const pairs = input.rooms.map((pair, index) => ({...pair, index})).filter(pair => (pair.hotel.ref as HiltonHotelRef).code === code);
            const stay = stayOf(code, input.query), landing = await unlessSlow(op, () => roomsPage(op, tabs, stay, (pairs[0]!.hotel.ref as HiltonHotelRef).name));
            if ('status' in landing) { for (const pair of pairs) out[pair.index] = landing; continue; }
            let graph: HiltonGraph | undefined;
            for (const pair of pairs) out[pair.index] = await unlessSlow(op, () => page(op, 'pricing', async guard => {
                const roomCode = (pair.room.ref as {code: string}).code, card = landing.cards.find(c => c.code === roomCode);
                if (!card) return {status: 'no longer listed', listed: landing.cards.map(c => c.name)} as RoomPageRead;
                graph ??= new HiltonGraph(tabs.tab, stay, await configured(tabs.tab));
                const g = graph;
                const missing = new Set<Unshown>();
                const cash = wantsCash && !pair.listed ? await shown(tabs.tab, missing, 'cash', async () => hiltonRoomOf(await g.read('rooms', hiltonRoomsInput(stay, roomCode, false)), stay, roomCode, false)) : undefined;
                const award = wantsAward && !pair.listed ? await shown(tabs.tab, missing, 'points', async () => hiltonRoomOf(await g.read('rooms', hiltonRoomsInput(stay, roomCode, true)), stay, roomCode, true)) : undefined;
                const rates = pair.listed?.rates ?? listedRates(cash, award, stay, landing.perNight);
                const pay: HiltonPay = (selection, reward) => g.read('payment', hiltonPaymentInput(stay, selection, reward));
                const verified: string[] = [];
                for (const wanted of pair.verify) {
                    const saved = wanted.ref as HiltonSelection;
                    verified.push(await shown(tabs.tab, missing, 'payment options', () => verifyRate(pay, stay, saved, mixed && saved.payment === 'points')) ?? unshownLine('payment options'));
                }
                guard.usable();
                if (pair.listed) return {...pair.listed, verified};
                return {status: 'read', summary: [rates.length ? ratesSummary(rates) : 'No rates shown.', ...[...missing].map(unshownLine)].join(' '), features: card.features, rates, verified} as RoomPageRead;
            }));
        }
        return out;
    }, hiltonSearchURL(input.query));
}
/** Signed out, a room's rates are read from the pages a visitor sees (hilton-visitor-rates-capture.md):
 * each room starts from its hotel's rooms page, whose card's More Rates button opens the room's rates
 * page; with points asked for, the rates page's points box is ticked and its first-night points read.
 * Only those two controls are pressed: never a booking or sign-in button. Payment totals need the
 * GraphQL read, which a visitor cannot send, so a verify says it was not read. */
async function visitorRooms(op: LocalHotelOperation, tabs: Tabs, input: Parameters<LayerReader['rooms']>[0], wantsCash: boolean, wantsAward: boolean): Promise<RoomPageRead[]> {
    const out: RoomPageRead[] = [];
    for (const pair of input.rooms) {
        const verified = pair.verify.map(() => unshownLine('payment options'));
        if (pair.listed) { out.push({...pair.listed, verified}); continue; }
        const ref = pair.hotel.ref as HiltonHotelRef, stay = stayOf(ref.code, input.query), roomCode = (pair.room.ref as {code: string}).code;
        const landing = await unlessSlow(op, () => roomsPage(op, tabs, stay, ref.name));
        if ('status' in landing) { out.push(landing); continue; }
        const card = landing.cards.find(c => c.code === roomCode);
        if (!card) { out.push({status: 'no longer listed', listed: landing.cards.map(c => c.name)}); continue; }
        out.push(await unlessSlow(op, () => visitorRoom(op, tabs, card, landing.perNight, wantsCash, wantsAward, verified)));
    }
    return out;
}
/** Leaves room for the read after a wait (ms): a wait that finds nothing ends here, not at the page's end. */
const visitorReserveMs = 3000;
/** Polls `ready` while the page step has more than the reserve left; false when it never held. */
async function within(tab: HiltonTab, guard: PageGuard, ready: () => Promise<boolean>, rounds: Record<string, number>): Promise<boolean> {
    for (;;) {
        const key = `round-${visibilityOf(await tab.facts())}`;
        rounds[key] = (rounds[key] ?? 0) + 1;
        try { if (await ready()) return true; } catch (error) { if (!documentMoved(error)) throw error; }
        if (guard.left() <= visitorReserveMs + pollMs) return false;
        await tab.pause(pollMs);
    }
}
async function visitorRoom(op: LocalHotelOperation, tabs: Tabs, card: RoomCard, perNight: boolean, wantsCash: boolean, wantsAward: boolean, verified: string[]): Promise<RoomPageRead> {
    const tab = tabs.tab, lines: string[] = [];
    const cash = await page(op, 'pricing', async guard => {
        const rounds: Record<string, number> = {};
        const button = moreRatesNode(await tab.read(visitorButtonsSelector, {fields: ['attributes', 'node'], attributes: ['data-testid', 'id']}), card.code);
        if (!button) { guard.usable(); return undefined; }
        await tabs.pace();
        await tab.act(button, {kind: 'click'});
        let read: VisitorRates = {rates: [], incomplete: []};
        // Settled: every rate on the page has its name and both prices (or the wait's reserve is reached).
        const settled = await within(tab, guard, async () => {
            if (!(await tab.where())?.includes('/book/reservation/rates/')) return false;
            read = parseVisitorRates(await tab.read(visitorRatesSelector, {attributes: ['data-testid', 'id'], text: 400}));
            return read.rates.length > 0 && read.incomplete.length === 0;
        }, rounds);
        const label = (await tab.read(visitorRoomLabelSelector, {attributes: ['data-testid', 'id'], text: 240, limit: 1})).map(text)[0];
        // The pressed button is the card's own; the page's room label is only traced (its exact wording is not captured).
        const match = label === undefined ? 'absent' : normalName(label).includes(normalName(card.name)) ? 'match' : 'other';
        await readEnd(tab, 'hilton-rates-read', undefined, rounds, {rates: read.rates.length, incomplete: read.incomplete.length, packages: read.rates.filter(r => r.package).length, settled: settled ? 1 : 0, [`label-${match}`]: 1});
        if (!settled && !read.rates.length && !read.incomplete.length) throw new HotelError('HOTEL_PAGE_TIMEOUT', 'hilton-rates-not-shown');
        guard.usable();
        return read;
    });
    if (!cash) return {status: 'not read', reason: 'Hilton\'s rooms page showed no More Rates button for this room, so its rates were not read.'};
    if (wantsCash) {
        if (cash.incomplete.length) lines.push(`The tool did not fully read ${cash.incomplete.length} rate(s) on Hilton's rates page: ${cash.incomplete.join(', ')}.`);
    }
    const points = wantsAward ? await page(op, 'pricing', async guard => {
        const rounds: Record<string, number> = {};
        if (!await tab.count(visitorPamSelector)) {
            const box = (await tab.read(visitorPointsBoxSelector, {fields: ['node'], limit: 1}))[0]?.node;
            if (!box) { guard.usable(); return 'no box' as const; }
            await tabs.pace();
            await tab.act(box, {kind: 'click'});
        }
        let read: VisitorPoints = {rewards: [], incomplete: 0};
        const settled = await within(tab, guard, async () => {
            read = parseVisitorPoints(await tab.read(visitorPointsSelector, {attributes: ['data-testid', 'id'], text: 400}));
            // A drawn block decides: one that cannot be parsed is reported, never waited on.
            return read.rewards.length + read.incomplete > 0;
        }, rounds);
        await readEnd(tab, 'hilton-rates-points-read', undefined, rounds, {rewards: read.rewards.length, incomplete: read.incomplete, settled: settled ? 1 : 0});
        guard.usable();
        return read;
    }) : undefined;
    // One line on points read as none (A7): the page's own reason goes in the room's points note, which
    // dispatch prints instead of its general one; with no reason of the page, dispatch's note says it alone.
    const pointsNote = points === 'no box' ? {points_note: 'Hilton\'s rates page, read signed out, offered no points option for this room.'} : {};
    if (points && points !== 'no box' && points.incomplete) lines.push(`The tool did not fully read ${points.incomplete} points price(s) on Hilton's rates page.`);
    await page(op, 'pricing', async guard => { guard.usable(); await leave(tab, 'rates-page'); });
    const rates = visitorListed(wantsCash ? cash.rates : [], points && points !== 'no box' ? points.rewards : [], perNight);
    const table = cash.rates.filter(r => !r.package).length, packages = cash.rates.length - table;
    const head = wantsCash ? `${table} rate(s) as Hilton shows them to a visitor signed out, each with a standard and an Honors Discount price${packages ? `, and ${packages} package rate(s) with one price` : ''}${perNight ? ' (average per night, as the page states)' : ''}.` : '';
    const reward = points && points !== 'no box' && points.rewards.length ? `Points: ${points.rewards.map(r => `${r.name} ${r.points} points ${pointsUnit(r.per)}`).join('; ')}.` : '';
    return {status: 'read', summary: [head, reward, ...lines].filter(Boolean).join(' '), features: card.features, rates, verified, ...pointsNote};
}
/** The rooms document's pricing configuration must be published before its first pricing read. */
async function configured(tab: HiltonTab): Promise<PricingConfig> {
    let config: PricingConfig | undefined;
    await until(tab, async () => pricingProfile(config = await readPricingConfig(tab)));
    return config!;
}

async function points(input: {profile: string}, context: LayerContext) {
    const balance = await run(input.profile, context, (op, tabs) => page(op, 'search', async () => {
        const tab = await tabs.open(hiltonHomeURL);
        let found: string | undefined;
        await until(tab, async () => { found = (await tab.read(pointsSelector, {text: 80})).map(text).map(pointsOf).find(Boolean); return !!found; });
        return found!;
    }));
    return {program: 'Hilton Honors', balance: `${balance} points`};
}

export const hiltonPrimitiveLayers: LayerReader = {search, open, rooms, points};
