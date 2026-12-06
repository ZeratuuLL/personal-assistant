import {randomBytes} from 'node:crypto';
import type {Handle, Method, Params, Results} from '../../../../browser-extension/src/hotel/connector/contract.js';
import {ConnectorError, randomHex} from '../../../../browser-extension/src/hotel/connector/transport/wire.js';
import {inPage, timedOutReason, type PageGuard, type PageKind} from '../../connector/page-budget.js';
import {HotelError} from '../../errors.js';
import type {HotelPageRead, LayerContext, LayerReader, PointsBalance, Rate, RoomPageRead, RoomType, SearchHotel, SearchPage} from '../../layers/reader.js';
import type {LayerQuery} from '../../layers/request.js';
import {commandSignal, runWork, unlessSlow} from '../connector-run.js';
import type {ConnectorOperation} from '../connector-observation.js';
import {delay, tabReady} from '../connector-tab.js';
import {ihgAccountMethods, IhgAccountDriver, ihgHomeURL} from './connector-account.js';
import {IhgAnchorStore} from './connector-anchor.js';
import {consumed, readConfiguration, resultsUrl, roomUrl, selectRootDestination, type IhgStay} from './home.js';

/** The account methods plus what the layered reads use: the home page's destination lookup and the page reads and clicks. */
export const ihgMethods = [...new Set<Method>([...ihgAccountMethods, 'fetch.read', 'dom.read', 'dom.click', 'dom.scroll'])] as readonly Method[];

/** IHG's layered reads (plan step 3). Live samples (2026-10-21, Miami, 2 adults):
 * - the results page (`ihg.search`) and the rooms page (`ihg.rooms`) render their headers ("46 Hotels
 *   Found … Includes taxes and fees", "19 rooms found") but keep every card as a skeleton
 *   (`app-skeleton-hotel`) in a background tab, even after 32 s or a scroll into view;
 * - a hotel's own page (`/<brand>/hotels/us/en/<city>/<code>/hoteldetail`, unregistered: any-page
 *   channel) is server-rendered: the name (h1), the amenities list (`.hotel-amenities .amenity-title`),
 *   the room classes (`.cmp-dynamic-room-class-tiles__name`, repeated by the carousel), a contact tile
 *   with the address and the check-in policy, and FAQs that answer parking, pets and pool;
 * - the header carries the member's name and points balance: never read outside the content regions;
 * - the results header says "Includes taxes and fees", but a card states only "N USD [R room + F fees]
 *   per night", and a rate's details dialog shows that nightly figure × nights as the room subtotal with
 *   the taxes added on top (Indigo Best Flexible: 183 × 3 = 549.99 + 71.49 taxes = 621.48): the amounts
 *   carry the card's own wording, never the header's. */
/** A results card's private record: its code, hotel page link and the hotel's own name (the printed
 * label may carry a location qualifier). */
export interface IhgHotelRef {code: string; url: string; name: string}
type TabHandle = Handle & {kind: 'tab'};
type DocumentHandle = Handle & {kind: 'document'};
type Row = Results<'dom.read'>['rows'][number];
/** Spacing between this command's page transitions (no bursts). */
const transitionGapMs = 4000;
const pollMs = 500;
/** Header, navigation and footer carry account text: never read there. */
/** A card's tax wording: its fee split when shown; the card itself states no taxes. */
export const ihgCardTaxes = (fees?: string) => `${fees ? `${fees}; ` : ''}taxes not shown`;
const content = (selector: string) => selector.split(',').map(part => `${part.trim()}:not(header *):not(nav *):not(footer *)`).join(', ');

/** One live IHG run (proof, work, proof) with the proved account tab lent to the work. */
async function live<T>(profile: string, context: LayerContext, work: (op: ConnectorOperation, tab: Tab) => Promise<T>): Promise<T> {
    const {signal, dispose} = commandSignal(context.signal);
    try {
        return await runWork({source: 'ihg', profile, methods: ihgMethods, driver: directory => new IhgAccountDriver({anchors: new IhgAnchorStore(directory)}), signal, onHumanLogin: context.onHumanLogin, seams: context.connector, invocation: context.invocation},
            (op, parts) => { const tab = (parts.driver as IhgAccountDriver).lend(); if (!tab) throw new HotelError('SITE_CHANGED', 'ihg-layer-tab'); return work(op, new Tab(tab)); });
    } finally { dispose(); }
}
/** The lent account tab, navigated by every page of the command, spaced apart. The final proof
 * navigates it home and settlement closes it. */
class Tab {
    private last = 0;
    constructor(readonly handle: TabHandle) {}
    async open(op: ConnectorOperation, href: string, route?: 'ihg.public-root' | 'ihg.search' | 'ihg.rooms' | 'ihg.home'): Promise<DocumentHandle> {
        const wait = this.last + transitionGapMs - Date.now();
        if (this.last && wait > 0) await delay(wait, op.signal);
        this.last = Date.now();
        await op.call('tab.navigate', {tab: this.handle, ...route ? {route} : {}, href, actionId: randomHex()});
        const document = (await tabReady(op, this.handle)).document;
        if (!document) throw new ConnectorError('document-changed');
        return document;
    }
}
/** One page step inside the shared page guard; it completes on return. A connector call timing out
 * inside it while the operation is live is this page's timeout (HOTEL_PAGE_TIMEOUT). */
const page = <T>(op: ConnectorOperation, kind: PageKind, work: (op: ConnectorOperation, guard: PageGuard) => Promise<T>) =>
    inPage({kind, provider: 'ihg', operationEnd: op.deadline}, async guard => {
        try { const value = await work(guard.bind(op), guard); guard.complete(); return value; }
        catch (error) {
            let live = false;
            try { live = op.remaining() > 0; } catch { /* stopped */ }
            throw error instanceof ConnectorError && error.code === 'timeout' && live ? new HotelError('HOTEL_PAGE_TIMEOUT', `page-${kind}-${guard.phase()}-timeout`) : error;
        }
    });
const read = (op: ConnectorOperation, document: DocumentHandle, selector: string, text = 600) =>
    op.call('dom.read', {document, selector, fields: ['text'], limit: 200, maxTextPerRow: text}).then(r => r.rows);
const clean = (row: Row) => (row.text ?? '').replace(/\s+/g, ' ').trim();
const unique = (rows: Row[]) => [...new Set(rows.map(clean).filter(Boolean))];
async function until(op: ConnectorOperation, guard: PageGuard, ready: () => Promise<boolean>): Promise<void> {
    while (!await ready()) await guard.pause(pollMs, delay, op.signal);
}

/** The site's label for the requested destination, from the public home page's lookup. */
export async function ihgDestination(op: ConnectorOperation, tab: Tab, query: LayerQuery): Promise<string> {
    return page(op, 'search', async (op, guard) => {
        const root = await tab.open(op, 'https://www.ihg.com/', 'ihg.public-root');
        const salt = randomBytes(32).toString('hex');
        const home = await readConfiguration(op, root, salt, 10000, ms => guard.pause(ms, delay, op.signal));
        if (!home) throw new HotelError('SITE_CHANGED', 'ihg-layer-home-configuration');
        const rows = await op.call('fetch.read', {document: root, endpoint: 'ihg.destinations', input: {destination: query.destination, chainCode: home.brand}, salt, maxBodyBytes: 128 * 1024});
        const selected = await consumed(op, rows.result, () => selectRootDestination(rows, query.destination));
        if ('failure' in selected) {
            if (selected.failure !== 'ambiguous') throw new HotelError(selected.failure === 'access-denied' ? 'ACCESS_DENIED' : 'SITE_CHANGED', 'ihg-layer-destination');
            const error = new HotelError('DESTINATION_AMBIGUOUS', 'ihg-layer-destination');
            if (selected.suggestions?.length) { error.choices = [...selected.suggestions]; error.message += ' Offered choices: ' + selected.suggestions.join(' | ') + '.'; }
            throw error;
        }
        return selected.label;
    });
}

export interface IhgHotelInfo {address?: string; amenities: string[]; rooms: string[]; text: string}
/** A hotel page's content regions as read: the amenities list, the contact tile (address: its one
 * line without a "Label:"; the check-in line is a policy), the room classes and the extractor's text. */
export function ihgHotelInfo(rows: {amenities: Row[]; tile: Row[]; rooms: Row[]; text: Row[]}): IhgHotelInfo {
    const tile = unique(rows.tile), address = tile.find(line => !line.includes(':'));
    return {...address ? {address} : {}, amenities: [...unique(rows.amenities), ...tile.filter(line => /^Check-in:/i.test(line))], rooms: unique(rows.rooms), text: unique(rows.text).join('\n').slice(0, 20000)};
}
const amenitiesSelector = '.hotel-amenities .amenity-title', roomsSelector = '.cmp-dynamic-room-class-tiles__name', tileSelector = '.cmp-container--content-tile .cmp-text';
async function hotelPage(op: ConnectorOperation, tab: Tab, url: string): Promise<IhgHotelInfo & {capturedAt: string}> {
    return page(op, 'search', async (op, guard) => {
        const document = await tab.open(op, url);
        await until(op, guard, async () => (await op.call('dom.read', {document, selector: content(`${amenitiesSelector}, ${roomsSelector}`), fields: ['count']})).total > 0);
        const info = ihgHotelInfo({amenities: await read(op, document, content(amenitiesSelector), 200), tile: await read(op, document, content(tileSelector), 300), rooms: await read(op, document, content(roomsSelector), 200),
            text: await read(op, document, content('.hotel-amenities, .cmp-container--content-tile, .cmp-faq .cmp-accordion__item, .cmp-faq .cmp-accordion__panel, .rte.text'), 2000)});
        guard.usable();
        return {...info, capturedAt: new Date().toISOString()};
    });
}

const ihgStay = (query: LayerQuery, destination: string): IhgStay => ({destination, checkIn: query.checkIn, checkOut: query.checkOut, adults: query.adults});
const cardList = '[data-testid="hotelCardListSID"]';
const attribute = (row: Row, name: string) => row.attributes?.find(a => a.name === name)?.value;
/** One rendered results card's rows (document order) → its hotel, as the card shows it. */
export function ihgCard(rows: Row[]): SearchHotel | undefined {
    const of = (id: string) => rows.find(row => attribute(row, 'data-testid') === id && row.visible !== false);
    const name = of('brandHotelNameSID'), code = rows.map(row => attribute(row, 'data-testid')?.match(/^selectHotelSID_([A-Z0-9]{5})$/)?.[1]).find(Boolean), url = rows.map(row => attribute(row, 'href')).find(href => href?.includes('/hoteldetail'));
    if (!name || !code || !url) return undefined;
    const address = rows.find(row => attribute(row, 'class') === 'address'), distance = of('fromDestinationPrimarySID'), price = of('hotelPriceSID'), fees = of('transparent-fees-message'), unit = of('guest-count-info');
    const ref: IhgHotelRef = {code, url, name: clean(name)};
    return {name: clean(name), ...address ? {location: clean(address)} : {}, ...distance ? {distance: `${clean(distance)} from destination`} : {}, ref,
        price: price ? {amount: clean(price), unit: unit ? clean(unit) : 'as listed', taxes: ihgCardTaxes(fees && clean(fees)), label: 'as listed'} : 'no price shown'};
}
/** The results page's reads visit the whole document: live 2026-10-21 (Miami, 46 hotels) 30 rendered
 * cards passed the connector's default 12,000-node scan, and every read past it came back empty
 * (`limit: "nodes"`), so the search printed 0 hotels. They scan up to 24,000 nodes (26 cards were
 * about 10,900), and a read still cut short there stops the search instead of reading as no cards. */
export const ihgResultsNodes = 24000;
export async function ihgResultsRead(op: Pick<ConnectorOperation, 'call'>, params: Omit<Params<'dom.read'>, 'maxNodes'>): Promise<Results<'dom.read'>> {
    const read = await op.call('dom.read', {...params, maxNodes: ihgResultsNodes});
    if (read.limit === 'nodes') throw new HotelError('SITE_CHANGED', 'ihg-layer-results-nodes');
    return read;
}
/** Level 1: the results page for the query's stay. The list renders a few cards at a time, each batch
 * after its own prices arrive (observed: 2 cards after about 8 s, 2 more about 8 s after a scroll), so
 * the hotels are the cards rendered within the page step, nearest first; the rest stay unread. */
async function search(input: Parameters<LayerReader['search']>[0], context: LayerContext): Promise<SearchPage> {
    return live(input.profile, context, async (op, tab) => {
        const resolved = await ihgDestination(op, tab, input.query);
        return page(op, 'search', async (op, guard) => {
            const document = await tab.open(op, resultsUrl(ihgStay(input.query, resolved)), 'ihg.search');
            const count = async (selector: string) => (await ihgResultsRead(op, {document, selector, fields: ['count']})).total;
            const rendered = () => count(`${cardList} > :not(app-skeleton-hotel)`);
            await until(op, guard, async () => await rendered() > 0);
            // Scroll the next unrendered card into view while the page step has time to wait for it.
            while (guard.left() > 8000) {
                const next = (await ihgResultsRead(op, {document, selector: `${cardList} > app-skeleton-hotel`, fields: ['node'], limit: 1})).rows[0]?.node;
                if (!next) break;
                const before = await rendered();
                await op.call('dom.scroll', {document, node: next, actionId: randomHex(), block: 'center'});
                while (guard.left() > 5000 && await rendered() <= before) await guard.pause(pollMs, delay, op.signal);
            }
            const children = (await ihgResultsRead(op, {document, selector: `${cardList} > *`, fields: ['tag'], limit: 200})).rows, total = children.length, hotels: SearchHotel[] = [];
            for (const [i, child] of children.entries()) {
                if (child.tag === 'app-skeleton-hotel') continue;
                const rows = (await ihgResultsRead(op, {document, selector: `${cardList} > :nth-child(${i + 1}) :is([data-testid], .address, a[href*="/hoteldetail"])`, fields: ['text', 'attributes'], attributeNames: ['data-testid', 'class', 'href'], limit: 120, maxTextPerRow: 300})).rows;
                const hotel = rows.length ? ihgCard(rows) : undefined;
                if (hotel) hotels.push(hotel);
            }
            if (!hotels.length && total) throw new HotelError('SITE_CHANGED', 'ihg-layer-results-cards');
            guard.usable();
            const {maxDistance, distanceUnit} = input.query;
            const near = (hotel: SearchHotel) => { const shown = hotel.distance?.match(distanceUnit === 'km' ? /\(([\d.]+)\s*km\)/ : /^([\d.]+)\s*mi/)?.[1]; return maxDistance === undefined || shown !== undefined && Number(shown) <= maxDistance; };
            const wanted = (hotel: SearchHotel) => near(hotel) && (!input.query.name || hotel.name.toLowerCase().includes(input.query.name.toLowerCase())) && (!input.query.brand || hotel.name.toLowerCase().includes(input.query.brand.toLowerCase()));
            return {hotels: hotels.filter(wanted), coverage: `${hotels.length} of ${total} hotels shown: the results page renders its cards a few at a time; these are the nearest ones it rendered${input.query.name || input.query.brand || maxDistance !== undefined ? ', then filtered by the requested distance, name or brand' : ''}.`};
        });
    });
}

/** The rooms page (`select-roomrate`) of one hotel for the query's stay. It lists the room types in the
 * selected payment mode; Money is the page's default. The landing must name the hotel and keep the
 * requested stay keys before anything is kept. */
const roomName = '[data-testid="roomNameTestId"]';
/** Named card parts only: the container also shows the member's points balance, which is never selected. */
const roomRows = (selector: string) => `[data-testid="roomRateContainer"] :is(${selector})`;
async function roomsPage(op: ConnectorOperation, tab: Tab, query: LayerQuery, ref: IhgHotelRef, hotel: string): Promise<DocumentHandle> {
    return page(op, 'rooms', async (op, guard) => {
        const destination = new URL(ref.url).searchParams.get('qDest') ?? query.destination, href = roomUrl(ihgStay(query, destination), ref.code);
        const document = await tab.open(op, href, 'ihg.rooms');
        await until(op, guard, async () => (await op.call('dom.read', {document, selector: roomRows(`${roomName}, [data-testid="roomsCount"]`), fields: ['count']})).total > 1);
        const name = (await read(op, document, content('[data-testid="hotelDetailsInfoHotelName"]'), 200))[0], state = await op.call('tab.state', {tab: tab.handle});
        const shown = new URL(state.href ?? 'https://www.ihg.com/').searchParams, wanted = new URL(href).searchParams;
        if (!name || clean(name).toLowerCase() !== hotel.toLowerCase() || ['qSlH', 'qCiD', 'qCiMy', 'qCoD', 'qCoMy', 'qAdlt', 'qRms', 'qChld'].some(key => shown.get(key) !== wanted.get(key)))
            throw new HotelError('SITE_CHANGED', 'ihg-layer-rooms-stay-unverified');
        guard.usable();
        return document;
    });
}
/** Room names in document order with their labelled attributes (e.g. "405 sqft"; bare icon counts left
 * out). Each card repeats its title and attributes in a hidden block before the name: that block ends the
 * previous room. */
export function ihgRoomIndex(rows: Row[]): RoomType[] {
    const rooms: RoomType[] = [];
    let current: RoomType | undefined;
    for (const row of rows) {
        const id = attribute(row, 'data-testid'), text = clean(row);
        if (id === 'hotelTitleSID') current = undefined;
        else if (id === 'roomNameTestId') rooms.push(current = {name: text});
        else if (current && /[a-z]/i.test(text)) current.description = [current.description, text].filter(Boolean).join(', ');
    }
    return rooms;
}
const indexRows = (op: ConnectorOperation, document: DocumentHandle) => op.call('dom.read', {document, selector: roomRows(`${roomName}, [data-testid="hotelTitleSID"], [data-testid="amenityTextID"]`), fields: ['text', 'attributes'], attributeNames: ['data-testid'], limit: 200, maxTextPerRow: 200}).then(r => r.rows);

/** Level 2: per hotel, its own page (address, amenities, policies, the extractor's text) and its rooms
 * page for the query's stay (the room-type index; no prices). A page over its step leaves only that hotel not read. */
async function open(input: Parameters<LayerReader['open']>[0], context: LayerContext): Promise<HotelPageRead[]> {
    return live(input.profile, context, async (op, tab) => {
        const out: HotelPageRead[] = [];
        for (const hotel of input.hotels) out.push(await unlessSlow(op, async (): Promise<HotelPageRead> => {
            const ref = hotel.ref as IhgHotelRef, info = await hotelPage(op, tab, ref.url);
            const document = await roomsPage(op, tab, input.query, ref, ref.name);
            return {status: 'read', ref, ...info.address ? {address: info.address} : {}, amenities: info.amenities, information: {text: info.text, capturedAt: info.capturedAt}, rooms: ihgRoomIndex(await indexRows(op, document))};
        }));
        return out;
    });
}

/** A cash rate's private record: its card's position in its room and what that card showed. */
interface IhgRateRef {card: number; label: string; member: boolean; cancellation: string | null}
/** Cash rate cards after "View prices", in document order under each room name. */
export function ihgCashRates(rows: Row[]): Map<string, Rate[]> {
    const rooms = new Map<string, Rate[]>();
    let room: Rate[] | undefined, card = -1, rate: Partial<Rate> & {price?: string; fees?: string; unit?: string; member?: boolean; breakfast?: boolean; policies?: string[]} | undefined;
    const close = () => {
        const cancellation = rate?.policies?.length ? rate.policies.join('; ') : null;
        if (room && rate?.label && rate.price) room.push({label: rate.label, ...rate.member ? {qualifier: 'Member'} : {}, amount: {amount: rate.price, unit: rate.unit ?? 'as listed', taxes: ihgCardTaxes(rate.fees), label: 'as listed'},
            ...cancellation ? {cancellation} : {}, payment: ['cash', ...rate.breakfast ? ['includes breakfast'] : []].join('; '), ref: {card, label: rate.label, member: !!rate.member, cancellation} satisfies IhgRateRef});
        rate = undefined;
    };
    for (const row of rows) {
        const id = attribute(row, 'data-testid'), text = clean(row);
        if (id === 'roomNameTestId') { close(); card = -1; if (row.visible !== false) rooms.set(text, room = []); else room = undefined; }
        else if (id === 'rateCard') { close(); card++; rate = {member: /IHG One Rewards Discount/.test(text), breakfast: /Includes breakfast/i.test(text), policies: []}; }
        else if (!rate) continue;
        else if (id === 'rateNameOrPolicy') rate.label = text;
        else if (id === 'priceSID') rate.price = text;
        else if (id === 'transparent-fees-message') rate.fees = text;
        else if (id === 'guest-count-info') rate.unit = text;
        else if (id === 'appRatePolicies') rate.policies!.push(text);
    }
    close();
    return rooms;
}
/** Reward Night options in Points mode, under each room name: points only and points + cash. */
export function ihgPointsRates(rows: Row[], payments: string[]): Map<string, Rate[]> {
    const rooms = new Map<string, Rate[]>();
    let room: Rate[] | undefined, label = 'Reward Nights', taxes: string | undefined;
    for (const row of rows) {
        const id = attribute(row, 'data-testid'), text = clean(row);
        if (id === 'roomNameTestId') { room = row.visible !== false ? [] : undefined; taxes = undefined; if (room) rooms.set(text, room); }
        else if (id === 'rewardNightRateName') label = text;
        else if (id === 'tax-info') { taxes = text.replace(/^\*/, ''); for (const rate of room ?? []) rate.amount.taxes ??= taxes; }
        else if (id === 'final_value' && room) {
            const value = text.replace(/\*$/, ''), mixed = /\+/.test(value);
            if (!payments.includes(mixed ? 'cash_points' : 'points')) continue;
            room.push({label, qualifier: value, amount: {amount: value, unit: 'per night (average)', ...taxes ? {taxes} : {}, label: 'cash taxes/fees unverified'}, payment: mixed ? 'points + cash' : 'points'});
        }
    }
    return rooms;
}

/** A rate's details dialog (its name button): the price for the stay and its parts, as shown. The total is
 * "complete" only when room subtotal, additional charges and taxes add up to it. */
export function ihgRateDetails(title: string, price: string, bullets: string[]): string {
    const money = (label: string) => price.match(new RegExp(`${label}(?: Display rates for each night)? ([\\d,]+\\.\\d{2}) USD`))?.[1];
    const number = (value: string | undefined) => value === undefined ? NaN : Number(value.replace(/,/g, ''));
    const [subtotal, charges, taxes, total] = ['Room subtotal', 'Additional charges', 'Taxes', 'Estimated Total Price'].map(money);
    const sums = Math.round((number(subtotal) + number(charges ?? '0') + number(taxes)) * 100) === Math.round(number(total) * 100);
    const stay = price.match(/PRICE FOR [^:]*?NIGHTS?/i)?.[0]?.toLowerCase() ?? 'price';
    return `${title}: ${stay}: ${[subtotal && `room subtotal ${subtotal} USD`, charges && `additional charges ${charges} USD`, taxes && `taxes ${taxes} USD`, total && `estimated total ${total} USD`].filter(Boolean).join(', ') || price}`
        + ` (${sums ? 'complete total verified' : 'stay amount verified; additional fees unverified'})${bullets.length ? `. ${bullets.join('; ')}` : ''}.`;
}
/** The name button of the card a saved cash rate was listed as, read again (rows of the room's cards
 * in document order): the same position showing the same rate, else none. */
export function ihgRateButton(rows: Row[], ref: IhgRateRef): Row['node'] | undefined {
    const card = ihgCashRates([{text: 'room', attributes: [{name: 'data-testid', value: 'roomNameTestId'}]}, ...rows]).get('room')?.find(rate => (rate.ref as IhgRateRef).card === ref.card);
    if (!card || JSON.stringify(card.ref) !== JSON.stringify(ref)) return undefined;
    let seen = -1;
    for (const row of rows) {
        const id = attribute(row, 'data-testid');
        if (id === 'rateCard') seen++;
        else if (seen === ref.card && id === 'rateNameOrPolicy') return row.node;
    }
    return undefined;
}
const rateRows = ['rateNameOrPolicy', 'appRatePolicies', 'priceSID', 'transparent-fees-message', 'guest-count-info'].map(id => `[data-testid="${id}"]`).join(', ');
/** Level 3: per hotel one rooms page. Each named room's own card (`app-room-rate-item`, found by its
 * position among the listed names and checked by name): its cash rates after "View prices"; then, when
 * points are requested, the page's Points mode (Reward Nights: points only and points + cash) as its own
 * step. A verify pair keeps its saved rates: only its card's "View prices" and each named cash rate's
 * details dialog are opened. */
async function rooms(input: Parameters<LayerReader['rooms']>[0], context: LayerContext): Promise<RoomPageRead[]> {
    const byHotel = new Map<string, number[]>();
    input.rooms.forEach((pair, i) => byHotel.set(pair.hotel.hotel, [...byHotel.get(pair.hotel.hotel) ?? [], i]));
    const out: RoomPageRead[] = [];
    await live(input.profile, context, async (op, tab) => {
        // A page over its step leaves only that hotel's pairs not read.
        for (const indexes of byHotel.values()) {
            const slow = await unlessSlow(op, () => hotelRooms(op, tab, indexes));
            if (slow) for (const i of indexes) out[i] = slow;
        }
    });
    return out;

    async function hotelRooms(op: ConnectorOperation, tab: Tab, indexes: number[]): Promise<void> {
        const hotel = input.rooms[indexes[0]!]!.hotel, ref = hotel.ref as IhgHotelRef;
        const document = await roomsPage(op, tab, input.query, ref, ref.name);
        const listed = ihgRoomIndex(await indexRows(op, document));
        // Reads inside a page step go through that step's guard-bound operation.
        const rows = (op: ConnectorOperation, selector: string, limit = 200) => op.call('dom.read', {document, selector, fields: ['text', 'attributes', 'node'], attributeNames: ['data-testid'], limit, maxTextPerRow: 1500}).then(r => r.rows);
        /** The named room's card, or undefined when the current mode does not list it. */
        const card = async (op: ConnectorOperation, name: string) => {
            const names = (await rows(op, '[data-testid="roomRateContainer"] app-room-rate-item [data-testid="roomNameTestId"]')).map(clean);
            const k = names.indexOf(name);
            if (k < 0) return undefined;
            const scope = `[data-testid="roomRateContainer"] app-room-rate-item:nth-of-type(${k + 1})`;
            if ((await rows(op, `${scope} [data-testid="roomNameTestId"]`, 1)).map(clean)[0] !== name) throw new HotelError('SITE_CHANGED', 'ihg-layer-room-card');
            return scope;
        };
        const cash = new Map<number, {rates: Rate[]; verified: string[]}>();
        const cashRate = (rate: Rate) => !!rate.payment?.startsWith('cash');
        // A step over its time ends the work on this page: the pairs read before it stand, the pairs it
        // and the later steps would have read are timed out.
        const late = new Set<number>();
        let stopped = false;
        if (input.payments.includes('cash')) for (const i of indexes) {
            const pair = input.rooms[i]!;
            // A verify builds on the saved listing: its room's card is opened only for a cash rate's dialog.
            if (pair.listed && !pair.verify.some(cashRate)) continue;
            if (stopped) { late.add(i); continue; }
            // The pair's card is found inside its own page step, so a timeout there is this pair's alone.
            const read = await unlessSlow(op, () => page(op, 'pricing', async (op, guard) => {
                const scope = listed.some(room => room.name === pair.room.name) ? await card(op, pair.room.name) : undefined;
                if (!scope) { guard.usable(); return undefined; }
                const expand = (await rows(op, `${scope} [data-testid="show-and-hide-price"] button`, 1))[0]?.node;
                if (!expand) throw new HotelError('SITE_CHANGED', 'ihg-layer-view-prices');
                await op.call('dom.click', {document, node: expand, actionId: randomHex()});
                await until(op, guard, async () => (await op.call('dom.read', {document, selector: `${scope} [data-testid="rateCard"]`, fields: ['count']})).total > 0);
                await guard.pause(1000, delay, op.signal);
                const rates = pair.listed ? [] : ihgCashRates([{text: pair.room.name, attributes: [{name: 'data-testid', value: 'roomNameTestId'}]}, ...await rows(op, `${scope} :is([data-testid="rateCard"], [data-testid="rateCard"] :is(${rateRows}))`)]).get(pair.room.name) ?? [];
                const verified: string[] = [];
                for (const rate of pair.verify.filter(cashRate)) {
                    const label = rate.label, button = ihgRateButton(await rows(op, `${scope} :is([data-testid="rateCard"], [data-testid="rateCard"] :is(${rateRows}))`), rate.ref as IhgRateRef);
                    if (!button) { verified.push('this rate is no longer listed at its place on the room card.'); continue; }
                    await op.call('dom.click', {document, node: button, actionId: randomHex()});
                    await until(op, guard, async () => (await op.call('dom.read', {document, selector: '[role="dialog"] [data-testid="rateDetailsSID"]', fields: ['count']})).total > 0);
                    const title = clean((await rows(op, '[role="dialog"] .p-dialog-title', 1))[0] ?? {} as Row) || label;
                    const price = clean((await rows(op, '[role="dialog"] .price-details-container', 1))[0] ?? {} as Row);
                    verified.push(ihgRateDetails(title, price, (await rows(op, '[role="dialog"] [data-testid="rateDetailsBulletInfoSID"]')).map(clean)));
                    const close = (await rows(op, '[role="dialog"] .p-dialog-close-button', 1))[0]?.node;
                    if (!close) throw new HotelError('SITE_CHANGED', 'ihg-layer-rate-details-close');
                    await op.call('dom.click', {document, node: close, actionId: randomHex()});
                    await until(op, guard, async () => (await op.call('dom.read', {document, selector: '[role="dialog"] [data-testid="rateDetailsSID"]', fields: ['count']})).total === 0);
                }
                guard.usable();
                return {rates, verified};
            }));
            if (read && 'status' in read) { stopped = true; late.add(i); } else if (read) cash.set(i, read);
        }
        const points = new Map<number, Rate[]>(), fresh = indexes.filter(i => !input.rooms[i]!.listed);
        let noReward: string | undefined;
        const wantsPoints = fresh.length > 0 && input.payments.some(kind => kind !== 'cash');
        if (wantsPoints && !stopped) stopped = !!await unlessSlow(op, () => page(op, 'pricing', async (op, guard) => {
            const mode = (await rows(op, '[data-testid="roomRateContainer"] [data-testid="btnPoints"]', 1))[0]?.node;
            if (!mode) throw new HotelError('SITE_CHANGED', 'ihg-layer-points-mode');
            await op.call('dom.click', {document, node: mode, actionId: randomHex()});
            // A stay without Reward Nights (observed: Atwell Suites Miami Brickell) renders no room cards in
            // Points mode, only its "no reward night" text.
            await until(op, guard, async () => (await op.call('dom.read', {document, selector: '[data-testid="roomRateContainer"] :is([data-testid="rewardNightsContainer"], [data-testid="noRewardNightText"])', fields: ['count']})).total > 0);
            await guard.pause(1000, delay, op.signal);
            if (!(await op.call('dom.read', {document, selector: '[data-testid="roomRateContainer"] [data-testid="rewardNightsContainer"]', fields: ['count']})).total) {
                noReward = unique(await rows(op, '[data-testid="roomRateContainer"] [data-testid="noRewardNightText"]', 5)).join(' ').replace(/\s*Change Dates$/i, '') || 'no Reward Nights shown';
                guard.usable();
                return;
            }
            for (const i of fresh) {
                const name = input.rooms[i]!.room.name, scope = await card(op, name);
                if (!scope) continue;
                const read = await rows(op, `${scope} :is([data-testid="roomNameTestId"], [data-testid="rewardNightRateName"], [data-testid="final_value"], [data-testid="tax-info"])`);
                points.set(i, ihgPointsRates(read, input.payments).get(name) ?? []);
            }
            guard.usable();
        }));
        if (wantsPoints && stopped) for (const i of fresh) if (!points.has(i)) late.add(i);
        for (const i of indexes) {
            const pair = input.rooms[i]!, room = listed.find(item => item.name === pair.room.name);
            if (!room) { out[i] = {status: 'no longer listed', listed: listed.map(item => item.name)}; continue; }
            const rates = [...cash.get(i)?.rates ?? [], ...points.get(i) ?? []], from = cash.get(i)?.rates[0], details = [...cash.get(i)?.verified ?? []];
            const unread = late.has(i) ? `not read: ${timedOutReason()}` : 'not read';
            const verified = pair.verify.map(rate => cashRate(rate) ? details.shift() ?? unread : 'IHG shows no details dialog for Reward Nights options; the amount is as listed.');
            // A pair left without a requested read is printed but incomplete: not saved, and in Retry.
            const incomplete = late.has(i) ? {complete: false as const, timedOut: true as const} : verified.includes(unread) ? {complete: false as const} : {};
            if (pair.listed) { out[i] = {...pair.listed, verified, ...incomplete}; continue; }
            if (late.has(i) && !rates.length) { out[i] = {status: 'not read', reason: timedOutReason(), timedOut: true}; continue; }
            out[i] = {status: 'read', summary: `${rates.length} rate${rates.length === 1 ? '' : 's'} listed${from ? `; from ${from.amount.amount} ${from.amount.unit}` : ''}.${noReward ? ` Points: ${noReward}` : ''}${late.has(i) ? ` Not all read: ${timedOutReason()}.` : ''}`, ...room.description ? {description: room.description} : {}, features: [], rates, verified, ...incomplete};
        }
    }
}

/** The points balance from the signed-in header of the account home (`ihg.home`): "… · 12,345 pts".
 * Only the number is kept; `ihg.home` reads are value-free under --debug. */
export const ihgBalance = (texts: string[]) => texts.map(text => /(?:^|·\s*)([\d,]+)\s*pts\b/.exec(text)?.[1]).find(Boolean);
async function points(input: {profile: string}, context: LayerContext): Promise<PointsBalance> {
    const balance = await live(input.profile, context, (op, tab) => page(op, 'search', async (op, guard) => {
        const document = await tab.open(op, ihgHomeURL, 'ihg.home');
        let found: string | undefined;
        await until(op, guard, async () => !!(found = ihgBalance((await read(op, document, 'header a, header span', 160)).map(clean))));
        guard.usable();
        return found!;
    }));
    return {program: 'IHG One Rewards', balance: `${balance} points`};
}

export const ihgLayers: LayerReader = {search, open, rooms, points};
