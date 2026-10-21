import {randomBytes} from 'node:crypto';
import type {Handle, Method, Results} from '../../../../browser-extension/src/hotel/connector/contract.js';
import {ConnectorError, randomHex} from '../../../../browser-extension/src/hotel/connector/transport/wire.js';
import {inPage, type PageGuard, type PageKind} from '../../connector/page-budget.js';
import {HotelError} from '../../errors.js';
import {extractHotelInfo} from '../../layers/hotel-info.js';
import type {HotelPageRead, LayerContext, LayerReader, SearchHotel, SearchPage} from '../../layers/reader.js';
import type {LayerQuery} from '../../layers/request.js';
import {commandSignal, runWork} from '../connector-run.js';
import type {ConnectorOperation} from '../connector-observation.js';
import {delay, tabReady} from '../connector-tab.js';
import {ihgCapabilities} from './account.js';
import {ihgAccountMethods, IhgAccountDriver} from './connector-account.js';
import {IhgAnchorStore} from './connector-anchor.js';
import {consumed, readConfiguration, resultsUrl, selectRootDestination} from './connector-catalog.js';

/** IHG's layered reads (plan step 3). Live samples (2026-10-21, Miami, 2 adults):
 * - the results page (`ihg.search`) and the rooms page (`ihg.rooms`) render their headers ("46 Hotels
 *   Found … Includes taxes and fees", "19 rooms found") but keep every card as a skeleton
 *   (`app-skeleton-hotel`) in a background tab, even after 32 s or a scroll into view;
 * - a hotel's own page (`/<brand>/hotels/us/en/<city>/<code>/hoteldetail`, unregistered: any-page
 *   channel) is server-rendered: the name (h1), the amenities list (`.hotel-amenities .amenity-title`),
 *   the room classes (`.cmp-dynamic-room-class-tiles__name`, repeated by the carousel), a contact tile
 *   with the address and the check-in policy, and FAQs that answer parking, pets and pool;
 * - the header carries the member's name and points balance: never read outside the content regions. */
export interface IhgHotelRef {code: string; url: string}
type TabHandle = Handle & {kind: 'tab'};
type DocumentHandle = Handle & {kind: 'document'};
type Row = Results<'dom.read'>['rows'][number];
export const ihgLayerMethods = [...new Set<Method>([...ihgAccountMethods, 'fetch.read', 'url.observe', 'dom.read', 'dom.click', 'dom.scroll'])];
/** Spacing between this command's page transitions (no bursts). */
const transitionGapMs = 4000;
const pollMs = 500;
/** Header, navigation and footer carry account text: never read there. */
const content = (selector: string) => selector.split(',').map(part => `${part.trim()}:not(header *):not(nav *):not(footer *)`).join(', ');

/** One live IHG run (proof, work, proof) with the proved account tab lent to the work. */
async function live<T>(profile: string, context: LayerContext, work: (op: ConnectorOperation, tab: Tab) => Promise<T>): Promise<T> {
    const {signal, dispose} = commandSignal(context.signal);
    try {
        return await runWork({source: 'ihg', profile, action: 'search', methods: ihgLayerMethods, capabilities: ihgCapabilities, driver: directory => new IhgAccountDriver({anchors: new IhgAnchorStore(directory)}), signal, onHumanLogin: context.onHumanLogin, seams: context.connector, invocation: context.invocation},
            (op, parts) => { const tab = (parts.driver as IhgAccountDriver).lend(); if (!tab) throw new HotelError('SITE_CHANGED', 'ihg-layer-tab'); return work(op, new Tab(tab)); });
    } finally { dispose(); }
}
/** The lent account tab, navigated by every page of the command, spaced apart. The final proof
 * navigates it home and settlement closes it. */
class Tab {
    private last = 0;
    constructor(readonly handle: TabHandle) {}
    async open(op: ConnectorOperation, href: string, route?: 'ihg.public-root' | 'ihg.search' | 'ihg.rooms'): Promise<DocumentHandle> {
        const wait = this.last + transitionGapMs - Date.now();
        if (this.last && wait > 0) await delay(wait, op.signal);
        this.last = Date.now();
        await op.call('tab.navigate', {tab: this.handle, ...route ? {route} : {}, href, actionId: randomHex()});
        const document = (await tabReady(op, this.handle)).document;
        if (!document) throw new ConnectorError('document-changed');
        return document;
    }
}
/** One page step inside the shared 20 s guard; it completes on return. */
const page = <T>(op: ConnectorOperation, kind: PageKind, work: (op: ConnectorOperation, guard: PageGuard) => Promise<T>) =>
    inPage({kind, provider: 'ihg', operationEnd: op.deadline}, async guard => { const value = await work(guard.bind(op), guard); guard.complete(); return value; });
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
        const home = await readConfiguration(op, root, salt, 10000, ms => guard.pause(ms, delay, op.signal), {invalid: 'input-config', timeout: 'input-config', lexical: 'input-config'});
        if ('status' in home) throw new HotelError('SITE_CHANGED', 'ihg-layer-input-config');
        const rows = await op.call('fetch.read', {document: root, endpoint: 'ihg.destinations', input: {destination: query.destination, chainCode: home.config.brand}, salt, maxBodyBytes: 128 * 1024});
        const selected = await consumed(op, rows.result, () => selectRootDestination(rows, query.destination));
        if ('status' in selected) { const error = new HotelError('DESTINATION_AMBIGUOUS', 'ihg-layer-destination'); if (selected.suggestions?.length) error.message += ' Offered choices: ' + selected.suggestions.join(' | ') + '.'; throw error; }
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

async function open(input: Parameters<LayerReader['open']>[0], context: LayerContext): Promise<HotelPageRead[]> {
    const pages = await live(input.profile, context, async (op, tab) => {
        const out: (IhgHotelInfo & {capturedAt: string; ref: IhgHotelRef})[] = [];
        for (const hotel of input.hotels) { const ref = hotel.ref as IhgHotelRef; out.push({...await hotelPage(op, tab, ref.url), ref}); }
        return out;
    });
    return Promise.all(pages.map(async (info): Promise<HotelPageRead> => {
        const extracted = await extractHotelInfo({text: info.text, capturedAt: info.capturedAt});
        return {status: 'read', ref: info.ref, ...info.address ? {address: info.address} : {}, amenities: info.amenities,
            information: extracted.status === 'ok' ? {text: extracted.text} : {failure: extracted.status === 'failed' ? extracted.reason : 'the hotel page shows no text to read'},
            rooms: info.rooms.map(name => ({name}))};
    }));
}

const ihgStay = (query: LayerQuery) => ({destination: query.destination, checkIn: query.checkIn, checkOut: query.checkOut, adults: query.adults, currency: 'USD' as const, payments: query.payments});
const cardList = '[data-testid="hotelCardListSID"]';
const attribute = (row: Row, name: string) => row.attributes?.find(a => a.name === name)?.value;
/** One rendered results card's rows (document order) → its hotel, as the card shows it. */
export function ihgCard(rows: Row[]): SearchHotel | undefined {
    const of = (id: string) => rows.find(row => attribute(row, 'data-testid') === id && row.visible !== false);
    const name = of('brandHotelNameSID'), code = rows.map(row => attribute(row, 'data-testid')?.match(/^selectHotelSID_([A-Z0-9]{5})$/)?.[1]).find(Boolean), url = rows.map(row => attribute(row, 'href')).find(href => href?.includes('/hoteldetail'));
    if (!name || !code || !url) return undefined;
    const address = rows.find(row => attribute(row, 'class') === 'address'), distance = of('fromDestinationPrimarySID'), price = of('hotelPriceSID'), fees = of('transparent-fees-message'), unit = of('guest-count-info');
    const ref: IhgHotelRef = {code, url};
    return {name: clean(name), ...address ? {location: clean(address)} : {}, ...distance ? {distance: `${clean(distance)} from destination`} : {}, ref,
        price: price ? {amount: clean(price), unit: unit ? clean(unit) : 'as listed', taxes: `includes taxes and fees${fees ? ` (${clean(fees)})` : ''}`, label: 'as listed'} : 'no price shown'};
}
/** Level 1: the results page for the query's stay. The list renders a few cards at a time, each batch
 * after its own prices arrive (observed: 2 cards after about 8 s, 2 more about 8 s after a scroll), so
 * the hotels are the cards rendered within the page step, nearest first; the rest stay unread. */
async function search(input: Parameters<LayerReader['search']>[0], context: LayerContext): Promise<SearchPage> {
    return live(input.profile, context, async (op, tab) => {
        const resolved = await ihgDestination(op, tab, input.query);
        return page(op, 'search', async (op, guard) => {
            const document = await tab.open(op, resultsUrl(resolved, ihgStay(input.query)), 'ihg.search');
            const count = async (selector: string) => (await op.call('dom.read', {document, selector, fields: ['count']})).total;
            const rendered = () => count(`${cardList} > :not(app-skeleton-hotel)`);
            await until(op, guard, async () => await rendered() > 0);
            // Scroll the next unrendered card into view while the page step has time to wait for it.
            while (guard.left() > 8000) {
                const next = (await op.call('dom.read', {document, selector: `${cardList} > app-skeleton-hotel`, fields: ['node'], limit: 1})).rows[0]?.node;
                if (!next) break;
                const before = await rendered();
                await op.call('dom.scroll', {document, node: next, actionId: randomHex(), block: 'center'});
                while (guard.left() > 5000 && await rendered() <= before) await guard.pause(pollMs, delay, op.signal);
            }
            const children = (await op.call('dom.read', {document, selector: `${cardList} > *`, fields: ['tag'], limit: 200})).rows, total = children.length, hotels: SearchHotel[] = [];
            for (const [i, child] of children.entries()) {
                if (child.tag === 'app-skeleton-hotel') continue;
                const rows = (await op.call('dom.read', {document, selector: `${cardList} > :nth-child(${i + 1}) :is([data-testid], .address, a[href*="/hoteldetail"])`, fields: ['text', 'attributes'], attributeNames: ['data-testid', 'class', 'href'], limit: 120, maxTextPerRow: 300})).rows;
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

export const ihgLayers: Partial<LayerReader> = {search, open};
