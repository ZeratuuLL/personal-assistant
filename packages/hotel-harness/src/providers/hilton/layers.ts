import {randomBytes} from 'node:crypto';
import type {Handle, Method, Results} from '../../../../browser-extension/src/hotel/connector/contract.js';
import {randomHex} from '../../../../browser-extension/src/hotel/connector/transport/wire.js';
import {inPage, isPageTimeout, type PageGuard, type PageKind} from '../../connector/page-budget.js';
import {HotelError} from '../../errors.js';
import {normalName} from '../../layers/names.js';
import type {HotelPageRead, LayerContext, LayerReader, Rate, RoomPageRead, RoomType, SearchHotel, SearchPage} from '../../layers/reader.js';
import type {LayerQuery} from '../../layers/request.js';
import type {ConnectorOperation} from '../connector-observation.js';
import {commandSignal, runWork} from '../connector-run.js';
import {delay} from '../connector-tab.js';
import {labelHiltonAccountError} from './account-errors.js';
import {hiltonMethods} from './account.js';
import {hiltonHomeURL, HiltonAccountDriver} from './connector-account.js';
import {releaseResult} from './connector-pricing.js';
import {hiltonCode, hiltonPayment, hiltonPrepare, hiltonQuote, hiltonRoomRates, publicText, refundable, retailProvenance, type HiltonQuote, type HiltonSelection, type HiltonStay} from './rate-reads.js';
import {hiltonBookingURL, hiltonSearchURL} from './requests.js';

/** Hilton's layered reads (plan step 4). Live samples H-2/H-3/HA (2026-10-21):
 * - a hotel's own page (`/en/hotels/<slug>/`, unregistered: any-page channel) shows the address as a
 *   maps link, the amenities grid and the hotel policies (parking, pets, WiFi); it lists only a few
 *   undated room types;
 * - its rooms page (`hiltonBookingURL`, route `hilton.rooms`) proves the stay in its summary
 *   ("Monday, November 23, 2026 through Thursday, November 26, 2026", "1 room for 2 adults") and lists
 *   every bookable room type, its code in the name button id (`roomCardNameLink<code>`) and its
 *   features; it says "We're showing the average price per night";
 * - "More Rates" moves the app to `/en/book/reservation/rates/` inside the route-bound document, which
 *   the channel refuses; a room's rates come from the per-room `hilton.rooms` read on the rooms
 *   document (about 1.2 s each), its verify from the payment read (about 0.9 s);
 * - the account header shows the balance as "306,819 Points total". */
export interface HiltonHotelRef {code: string; url: string; name: string}
type Document = Handle & {kind: 'document'};
type Tab = Handle & {kind: 'tab'};
type Row = Results<'dom.read'>['rows'][number];
const methods = [...new Set([...hiltonMethods, 'dom.read', 'dom.click'])] as readonly Method[];
/** Spacing between this command's page transitions (no bursts). */
const transitionGapMs = 4000;
/** Page-local poll pause while a page renders. */
const pollMs = 500;
/** Header, navigation and footer carry account text (name, member number, balance): never read there. */
const content = (selector: string) => selector.split(',').map(part => `${part.trim()}:not(header *):not(nav *):not(footer *)`).join(', ');

/** One Hilton operation: session proof, `work`, final proof; every owned tab closed. */
async function run<T>(profile: string, context: LayerContext, work: (op: ConnectorOperation, tabs: Tabs) => Promise<T>): Promise<T> {
    const {signal, dispose} = commandSignal(context.signal);
    let driver: HiltonAccountDriver | undefined;
    try {
        return await runWork({source: 'hilton', profile, action: 'search', methods, driver: () => driver = new HiltonAccountDriver(), signal, onHumanLogin: context.onHumanLogin, seams: context.connector, invocation: context.invocation},
            async op => { const tabs = new Tabs(op); try { return await work(op, tabs); } finally { await tabs.close(); } });
    } catch (error) { throw labelHiltonAccountError(error, driver?.trace); }
    finally { dispose(); }
}
/** The command's one tab: created by its first page, navigated by every later one, spaced apart. */
class Tabs {
    private tab?: Tab;
    private last = 0;
    constructor(private readonly op: ConnectorOperation) {}
    /** Spaces this transition from the previous one. */
    async pace(op: ConnectorOperation): Promise<void> {
        const wait = this.last + transitionGapMs - Date.now();
        if (this.last && wait > 0) await delay(wait, op.signal);
        this.last = Date.now();
    }
    async open(op: ConnectorOperation, href: string, route?: 'hilton.search' | 'hilton.rooms' | 'hilton.home'): Promise<Document> {
        await this.pace(op);
        if (this.tab) await op.call('tab.navigate', {tab: this.tab, ...route ? {route} : {}, href, actionId: randomHex()});
        else this.tab = (await op.call('tab.create', {...route ? {route} : {}, href, intentId: randomHex()})).tab;
        const state = await op.call('tab.wait', {tab: this.tab, ready: 'interactive'});
        if (!state.document) throw new HotelError('SITE_CHANGED', 'hilton-page-unbound');
        return state.document;
    }
    async close(): Promise<void> { if (this.tab) await this.op.call('tab.close', {tab: this.tab}); }
}
/** A page over its 20 s step (HOTEL_PAGE_TIMEOUT) leaves only this hotel (or pair) not read while the
 * operation is still live; access, account and every other error stop the run. */
const slowPageReason = 'a page of this hotel took over the 20 s page limit (HOTEL_PAGE_TIMEOUT)';
async function unlessSlow<T>(op: ConnectorOperation, work: () => Promise<T>): Promise<T | {status: 'not read'; reason: string}> {
    try { return await work(); }
    catch (error) {
        // A call in flight at the step's end can leave the operation stopped: the run then ends here.
        let live = false;
        try { live = op.remaining() > 0; } catch { /* stopped */ }
        if (!isPageTimeout(error) || !live) throw error;
        return {status: 'not read', reason: slowPageReason};
    }
}
/** One page step (contract 4b: one fixed 20 s end); `work` completes it. */
const page = <T>(op: ConnectorOperation, kind: PageKind, work: (op: ConnectorOperation, guard: PageGuard) => Promise<T>): Promise<T> =>
    inPage({kind, provider: 'hilton', operationEnd: op.deadline}, async guard => { const value = await work(guard.bind(op), guard); guard.complete(); return value; });
const read = (op: ConnectorOperation, document: Document, selector: string, options: {attributes?: string[]; limit?: number; text?: number; node?: boolean} = {}) =>
    op.call('dom.read', {document, selector, fields: ['text', ...options.attributes ? ['attributes' as const] : [], ...options.node ? ['node' as const] : []], ...options.attributes ? {attributeNames: options.attributes} : {}, limit: options.limit ?? 200, maxTextPerRow: options.text ?? 600}).then(r => r.rows);
const attribute = (row: Row, name: string) => row.attributes?.find(a => a.name === name)?.value;
const text = (row: Row) => (row.text ?? '').replace(/​/g, '').replace(/\s+/g, ' ').trim();
const visible = (rows: Row[]) => rows.filter(row => row.visible !== false);
/** Polls until `ready` holds; the page step's end bounds it. */
async function until(op: ConnectorOperation, guard: PageGuard, ready: () => Promise<boolean>): Promise<void> {
    while (!await ready()) await guard.pause(pollMs, delay, op.signal);
}
const stayOf = (code: string, query: LayerQuery): HiltonStay => ({code, checkIn: query.checkIn, checkOut: query.checkOut, adults: query.adults, currency: query.currency});
const longDate = (date: string) => new Date(date + 'T12:00:00Z').toLocaleDateString('en-US', {weekday: 'long', year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC'});

interface RoomCard {name: string; code: string; features: string[]}
interface RoomsPage {cards: RoomCard[]; perNight: boolean}
/** The rooms page of one hotel for the query's stay. Its summary must name the hotel, the full stay
 * (year included) and the adults before anything is kept; the currency is the rates reads' own echo. */
async function roomsPage(op: ConnectorOperation, tabs: Tabs, stay: HiltonStay, hotel: string): Promise<{document: Document; page: RoomsPage}> {
    return page(op, 'rooms', async (op, guard) => {
        const document = await tabs.open(op, hiltonBookingURL(stay), 'hilton.rooms');
        const count = (selector: string) => op.call('dom.read', {document, selector, fields: ['count']}).then(r => r.total);
        await until(op, guard, async () => await count('[data-testid="search-summary"]') > 0 && (await count('[data-testid="roomTypeLink"]') > 0 || await count('[data-testid="noOfRoomsFoundText"]') > 0));
        const summary = visible(await read(op, document, '[data-testid="search-summary"], [data-testid="hotelName"], [data-testid="noOfRoomsFoundText"]', {attributes: ['data-testid'], text: 400}));
        const of = (id: string) => summary.find(row => attribute(row, 'data-testid') === id);
        const adults = `1 room for ${stay.adults} adult${stay.adults > 1 ? 's' : ''}`;
        const said = text(of('search-summary') ?? {} as Row);
        if (normalName(text(of('hotelName') ?? {} as Row)) !== normalName(hotel) || !said.includes(`${longDate(stay.checkIn)} through ${longDate(stay.checkOut)}`) || !said.includes(adults))
            throw new HotelError('SITE_CHANGED', 'hilton-rooms-stay-unverified');
        // Name buttons and feature rows in document order: each name button starts its card.
        const rows = visible(await read(op, document, '[data-testid="roomTypeLink"], [data-testid="roomCardTile"] li, [data-testid="accessibleRoomCard"] li', {attributes: ['data-testid', 'id'], text: 240}));
        const cards: RoomCard[] = [];
        for (const row of rows) {
            const id = attribute(row, 'data-testid');
            if (id === 'roomTypeLink') {
                const code = attribute(row, 'id')?.replace(/^roomCardNameLink/, '');
                if (!hiltonCode(code)) throw new HotelError('SITE_CHANGED', 'hilton-rooms-card');
                cards.push({name: text(row).replace(/(?:\s*View room details)+$/, ''), code, features: []});
            } else if (cards.length && text(row)) cards.at(-1)!.features.push(text(row));
        }
        guard.usable();
        return {document, page: {cards, perNight: /average price per night/i.test(text(of('noOfRoomsFoundText') ?? {} as Row))}};
    });
}

const shortDate = (date: string) => new Date(date + 'T12:00:00Z').toLocaleDateString('en-US', {year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC'});
/** One results card, as the live page shows it (2026-10-21): name, hotel link, distance marker and
 * the price block ("$151 Includes fees Yotel Launch Discount View Rates", "From $153 …"), or no
 * price ("Sold Out …", "Coming Soon …"). The card shows no address and no price unit. */
export function hiltonCard(rows: {testid?: string; href?: string; text: string}[]): SearchHotel | undefined {
    const code = rows[0]?.testid?.replace(/^hotel-card-/, ''), name = rows.find(row => row.testid === 'listViewPropertyName')?.text, url = rows.find(row => row.href?.startsWith('https://www.hilton.com/en/hotels/'))?.href;
    if (!hiltonCode(code) || !name || !url) return undefined;
    const distance = rows.find(row => row.testid === 'distanceMarker')?.text, price = rows.find(row => row.testid === 'priceInfo')?.text.replace(/\s*View Rates$/, '');
    const shown = price && /^(?:From )?\S*\d/.exec(price) ? /^((?:From )?\S*\d[\d,.]*)\s*(.*)$/.exec(price)! : undefined;
    return {name, ...distance ? {distance} : {}, price: shown ? {amount: shown[1]!, unit: 'no unit shown on the card', ...shown[2] ? {taxes: shown[2]} : {}, label: 'as listed'} : 'no price shown', ref: {code, url, name} satisfies HiltonHotelRef};
}
const cardSelector = ['', ' [data-testid="listViewPropertyName"]', ' a[href^="https://www.hilton.com/en/hotels/"]', ' [data-testid="distanceMarker"]', ' [data-testid="priceInfo"]'].map(part => `li[data-testid^="hotel-card-"]:not([data-testid="hotel-card-skeleton"])${part}`).join(', ');
/** Level 1: the dated results page, every page of it. The dates and guests controls must show the
 * query's stay; a page is read once every card shows its price block or its no-price notice. */
async function search(input: Parameters<LayerReader['search']>[0], context: LayerContext): Promise<SearchPage> {
    const query = input.query;
    return run(input.profile, context, async (op, tabs) => {
        const hotels: SearchHotel[] = [];
        let document: Document | undefined, showing = '', heading = '';
        for (let pageNumber = 1; ; pageNumber++) {
            const more = await page(op, 'search', async (op, guard) => {
                if (!document) document = await tabs.open(op, hiltonSearchURL(query), 'hilton.search');
                const doc = document;
                let rows: Row[] = [];
                await until(op, guard, async () => {
                    const shown = (await read(op, doc, '[data-testid="numberOfHotelsShowing"]', {text: 120}))[0];
                    if (!shown || text(shown) === showing || !/^Showing \d+ - \d+ of \d+ hotels?$/.test(text(shown))) return false;
                    rows = visible(await read(op, doc, cardSelector, {attributes: ['data-testid', 'href'], text: 900}));
                    const cards = rows.filter(row => attribute(row, 'data-testid')?.startsWith('hotel-card-'));
                    if (!cards.length || !cards.every(card => /View Rates|Select Dates/.test(text(card)))) return false;
                    showing = text(shown);
                    return true;
                });
                const controls = await read(op, doc, '[data-testid="search-dates-button"], [data-testid="search-rooms-button"], h1, #pagination-right', {attributes: ['data-testid', 'aria-label', 'id', 'disabled']});
                const label = (id: string) => attribute(controls.find(row => attribute(row, 'data-testid') === id) ?? {} as Row, 'aria-label') ?? '';
                if (label('search-dates-button') !== `Check-in ${shortDate(query.checkIn)}, Check-out ${shortDate(query.checkOut)}` || !label('search-rooms-button').startsWith(`1 room, ${query.adults} guest${query.adults > 1 ? 's' : ''}.`))
                    throw new HotelError('SITE_CHANGED', 'hilton-search-stay-unverified');
                heading ||= text(controls.find(row => row.tag === 'h1' || /search results$/.test(text(row))) ?? {} as Row);
                const groups: Row[][] = [];
                for (const row of rows) if (attribute(row, 'data-testid')?.startsWith('hotel-card-')) groups.push([row]); else groups.at(-1)?.push(row);
                for (const group of groups) {
                    const card = hiltonCard(group.map(row => ({testid: attribute(row, 'data-testid'), href: attribute(row, 'href'), text: text(row)})));
                    if (!card) throw new HotelError('SITE_CHANGED', 'hilton-search-card');
                    hotels.push(card);
                }
                guard.usable();
                const next = controls.find(row => attribute(row, 'id') === 'pagination-right');
                return next && attribute(next, 'disabled') === undefined ? (await read(op, doc, '#pagination-right', {node: true}))[0] : undefined;
            });
            if (!more?.node) break;
            await tabs.pace(op);
            await op.call('dom.click', {document: document!, node: more.node, actionId: randomHex()});
        }
        const total = /of (\d+) hotels?$/.exec(showing)?.[1];
        const km = (distance?: string) => { const m = /^([\d.]+) (miles|km)$/.exec(distance ?? ''); return m ? Number(m[1]) * (m[2] === 'miles' ? 1.609344 : 1) : undefined; };
        const limit = query.maxDistance === undefined ? undefined : query.maxDistance * (query.distanceUnit === 'mi' ? 1.609344 : 1);
        const kept = hotels.filter(hotel => (!query.name || hotel.name.toLowerCase().includes(query.name.toLowerCase())) && (!query.brand || hotel.name.toLowerCase().includes(query.brand.toLowerCase())) && (limit === undefined || (km(hotel.distance) ?? Infinity) <= limit));
        return {hotels: kept, coverage: `${hotels.length} of ${total ?? hotels.length} hotels read on Hilton's results for "${heading.replace(/ search results$/, '') || query.destination}"${kept.length < hotels.length ? `; ${kept.length} match the filters` : ''}. Cards show no address.`};
    });
}

/** Level 2: per hotel, its own page (address, amenities, policies, text for the extractor) and its
 * rooms page for the query's stay (the room-type index; no prices). */
async function open(input: Parameters<LayerReader['open']>[0], context: LayerContext): Promise<HotelPageRead[]> {
    return run(input.profile, context, (op, tabs) => sequential(input.hotels, hotel => unlessSlow(op, async (): Promise<HotelPageRead> => {
        const ref = hotel.ref as HiltonHotelRef, stay = stayOf(ref.code, input.query);
        const info = await page(op, 'search', async (op, guard) => {
            const document = await tabs.open(op, ref.url);
            await until(op, guard, async () => (await op.call('dom.read', {document, selector: '[data-testid="icon-grid-container"]', fields: ['count']})).total > 0);
            const address = visible(await read(op, document, content('a[href^="https://www.google.com/maps"]'), {text: 300}))[0];
            const grid = visible(await read(op, document, content('[data-testid="icon-grid-container"] li'), {attributes: ['data-testid'], text: 200}));
            const blocks = await read(op, document, content('h1, h2, h3, p, li[data-testid^="policy-"]'), {text: 1500});
            guard.usable();
            const lines = blocks.map(text).filter((line, i, all) => line && line !== all[i - 1]);
            return {address: address && text(address).replace(/\s*,\s*Opens new tab$/i, ''), amenities: [...new Set(grid.map(text).filter(Boolean))], text: [...new Set(lines)].join('\n').slice(0, 20000), capturedAt: new Date().toISOString()};
        });
        const rooms = (await roomsPage(op, tabs, stay, ref.name)).page;
        return {status: 'read', ref, ...info.address ? {address: info.address} : {}, amenities: info.amenities, information: {text: info.text, capturedAt: info.capturedAt},
            rooms: rooms.cards.map((card): RoomType => ({name: card.name, ...card.features.length ? {description: card.features.join(', ')} : {}, ref: {code: card.code}}))};
    })));
}
async function sequential<T, R>(items: T[], work: (item: T) => Promise<R>): Promise<R[]> {
    const out: R[] = [];
    for (const item of items) out.push(await work(item));
    return out;
}

/** The read room's rates, as listed: cash rates per night (as the rooms page states) and the reward
 * rate's points for the stay. Confidential rates are left out. */
function listedRates(cash: Record<string, any> | undefined, award: Record<string, any> | undefined, stay: HiltonStay, perNight: boolean): Rate[] {
    const rates: Rate[] = [];
    for (const parent of cash?.roomOnlyRates ?? []) for (const rate of [parent, parent?.hhonorsDiscountRate]) {
        const plan = rate?.ratePlan, label = publicText(plan?.ratePlanName, 180);
        if (!rate || !plan || plan.confidentialRates !== false || !hiltonCode(rate.ratePlanCode) || !label || typeof rate.rateAmount !== 'number' || rate.rateAmount <= 0) continue;
        const terms = refundable(rate.guarantee);
        const ref: HiltonSelection = {payment: 'cash', roomTypeCode: rate.roomTypeCode, ratePlanCode: rate.ratePlanCode, rateAmount: rate.rateAmount, candidateRefundable: terms, redemptionType: null, awardPoints: null, retailCodes: [], retailOverflow: false};
        rates.push({label, qualifier: `cash; ${terms === false ? 'non-refundable' : terms ? 'refundable' : 'refundability not shown'}`, ref,
            amount: {amount: `${stay.currency} ${rate.rateAmount.toFixed(2)}`, unit: perNight ? 'per night (average), before taxes' : 'as listed', label: 'as listed'},
            ...publicText(plan.ratePlanDesc) ? {cancellation: publicText(plan.ratePlanDesc)!} : {}, payment: 'cash'});
    }
    for (const rate of award?.redemptionRoomRates ?? []) {
        const label = publicText(rate?.ratePlan?.ratePlanName, 180);
        if (!label || !hiltonCode(rate.ratePlanCode) || !Number.isSafeInteger(rate.totalCostPoints) || rate.totalCostPoints <= 0) continue;
        const terms = refundable(rate.guarantee);
        const ref: HiltonSelection = {payment: 'points', roomTypeCode: rate.roomTypeCode, ratePlanCode: rate.ratePlanCode, rateAmount: null, candidateRefundable: terms, redemptionType: publicText(rate.ratePlan?.redemptionType, 96), awardPoints: rate.totalCostPoints, ...retailProvenance(cash, rate.roomTypeCode)};
        rates.push({label, qualifier: 'points', ref, amount: {amount: `${rate.totalCostPoints.toLocaleString('en-US')} points`, unit: 'for the stay', label: 'cash taxes/fees unverified'},
            cancellation: terms === false ? 'non-refundable' : terms ? 'refundable' : 'refundability not shown', payment: rate.pamEligibleRoomRate ? 'Hilton Honors points; Points & Money offered' : 'Hilton Honors points'});
    }
    return rates;
}
const money = (quote: HiltonQuote, value: number) => `${quote.currency} ${value.toFixed(quote.exponent)}`;
function quoteText(quote: HiltonQuote): string {
    const total = money(quote, quote.totalMinor / 10 ** quote.exponent);
    const amount = quote.strategy === 'cash' ? `${total} for the stay including taxes${quote.taxes === null ? '' : ` (${money(quote, quote.taxes)})`}${quote.serviceCharges ? `, service charges ${money(quote, quote.serviceCharges)}` : ''} (stay amount verified; additional fees unverified)`
        : `${quote.points.toLocaleString('en-US')} points + ${total} for the stay (cash taxes/fees unverified)`;
    return `Hilton payment totals: ${amount}; ${quote.refundable === false ? 'non-refundable' : quote.refundable ? 'refundable' : 'refundability not shown'}${quote.cancellation.length ? `; ${quote.cancellation.join(' ')}` : ''}`;
}
/** One verify: the payment read of the rate as listed now; a reward rate the read corrects is
 * prepared from this invocation's response, and Points & Money follows when requested. */
async function verify(op: ConnectorOperation, document: Document, salt: string, stay: HiltonStay, selection: HiltonSelection, mixed: boolean): Promise<string> {
    if (selection.payment === 'cash') {
        const quote = hiltonQuote(await hiltonPayment(op, document, salt, stay, selection, false), selection, 'cash', stay);
        return 'rejected' in quote ? `Hilton's payment read did not confirm this rate (${quote.rejected}).` : quoteText(quote);
    }
    const first = await hiltonPayment(op, document, salt, stay, selection, true);
    let quote = hiltonQuote(first, selection, 'points', stay);
    if ('rejected' in quote) {
        const corrected = hiltonPrepare(first, selection, 'points', stay);
        if (corrected) quote = hiltonQuote(await hiltonPayment(op, document, salt, stay, corrected, true), corrected, 'points', stay);
    }
    const lines = ['rejected' in quote ? `Hilton's payment read did not confirm this reward (${quote.rejected}).` : quoteText(quote)];
    if (mixed) {
        const pam = hiltonPrepare(first, selection, 'cash_points', stay), q = pam && hiltonQuote(await hiltonPayment(op, document, salt, stay, pam, true), pam, 'cash_points', stay);
        lines.push(!q ? 'Points & Money: Hilton offers no allocation for this reward.' : 'rejected' in q ? `Points & Money: not confirmed (${q.rejected}).` : `Points & Money (one allocation): ${quoteText(q).replace(/^Hilton payment totals: /, '')}`);
    }
    return lines.join(' ');
}

/** Level 3: per hotel its rooms page (proved again for the stay), then per named room its rates
 * read; a verify pair keeps its saved rates and runs only each named rate's payment read. */
async function rooms(input: Parameters<LayerReader['rooms']>[0], context: LayerContext): Promise<RoomPageRead[]> {
    const wantsCash = input.payments.includes('cash'), wantsAward = input.payments.some(p => p === 'points' || p === 'cash_points'), mixed = input.payments.includes('cash_points');
    return run(input.profile, context, async (op, tabs) => {
        const salt = randomBytes(32).toString('hex'), out: RoomPageRead[] = new Array(input.rooms.length);
        const hotels = [...new Set(input.rooms.map(pair => (pair.hotel.ref as HiltonHotelRef).code))];
        for (const code of hotels) {
            const pairs = input.rooms.map((pair, index) => ({...pair, index})).filter(pair => (pair.hotel.ref as HiltonHotelRef).code === code);
            const stay = stayOf(code, input.query), landing = await unlessSlow(op, () => roomsPage(op, tabs, stay, (pairs[0]!.hotel.ref as HiltonHotelRef).name));
            if ('status' in landing) { for (const pair of pairs) out[pair.index] = landing; continue; }
            const document = landing.document;
            for (const pair of pairs) out[pair.index] = await unlessSlow(op, () => page(op, 'pricing', async (op, guard) => {
                const roomCode = (pair.room.ref as {code: string}).code, card = landing.page.cards.find(c => c.code === roomCode);
                if (!card) return {status: 'no longer listed', listed: landing.page.cards.map(c => c.name)} as RoomPageRead;
                await configured(op, guard, document, salt);
                // A verify builds on the saved listing: only the payment reads of the named rates run.
                const cash = wantsCash && !pair.listed ? await hiltonRoomRates(op, document, salt, stay, roomCode, false) : undefined;
                const award = wantsAward && !pair.listed ? await hiltonRoomRates(op, document, salt, stay, roomCode, true) : undefined;
                const rates = pair.listed?.rates ?? listedRates(cash, award, stay, landing.page.perNight);
                const verified: string[] = [];
                for (const wanted of pair.verify) {
                    const saved = wanted.ref as HiltonSelection, now = rates.find(rate => (rate.ref as HiltonSelection).payment === saved.payment && (rate.ref as HiltonSelection).ratePlanCode === saved.ratePlanCode);
                    verified.push(now ? await verify(op, document, salt, stay, now.ref as HiltonSelection, mixed && saved.payment === 'points') : `No longer listed as "${wanted.label}" for this room now.`);
                }
                guard.usable();
                if (pair.listed) return {...pair.listed, verified};
                const listed = (rate: Rate) => (rate.ref as HiltonSelection).rateAmount ?? (rate.ref as HiltonSelection).awardPoints!;
                const parts = (['cash', 'points'] as const).flatMap(payment => {
                    const from = rates.filter(rate => (rate.ref as HiltonSelection).payment === payment).sort((a, b) => listed(a) - listed(b))[0];
                    return from ? [`${payment} from ${from.amount.amount} ${from.amount.unit}`] : [];
                });
                return {status: 'read', summary: rates.length ? `${rates.length} rate(s): ${parts.join('; ')}.` : 'No rates are offered for this room for the stay.', features: card.features, rates, verified} as RoomPageRead;
            }));
        }
        return out;
    });
}
/** The rooms document's pricing configuration must be published before its first pricing read. */
async function configured(op: ConnectorOperation, guard: PageGuard, document: Document, salt: string): Promise<void> {
    await until(op, guard, async () => {
        const config = await op.call('sdk.read', {document, operation: 'hilton.configuration', salt});
        await releaseResult(op, config.result);
        return config.facts.find(f => f.id === 'config.profile-pricing')?.value === 'true';
    });
}

/** The labelled balance in the account page's header ("306,819 Points total"). */
async function points(input: {profile: string}, context: LayerContext) {
    const balance = await run(input.profile, context, (op, tabs) => page(op, 'search', async (op, guard) => {
        const document = await tabs.open(op, hiltonHomeURL, 'hilton.home');
        let found: string | undefined;
        await until(op, guard, async () => {
            found = (await read(op, document, '[data-testid="popup-content"] p', {text: 80})).map(text).map(line => /^([\d,]+) Points total$/.exec(line)?.[1]).find(Boolean);
            return !!found;
        });
        return found!;
    }));
    return {program: 'Hilton Honors', balance: `${balance} points`};
}

export const hiltonLayers: LayerReader = {search, open, rooms, points};
