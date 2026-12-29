import {HotelError} from '../../errors.js';
import {normalName} from '../../layers/names.js';
import type {HotelPageRead, Rate, RoomType, SearchHotel} from '../../layers/reader.js';
import type {LayerQuery} from '../../layers/request.js';
import {hiltonCode, hiltonPrepare, hiltonQuote, publicText, refundable, type HiltonQuote, type HiltonSelection, type HiltonStay} from './rate-reads.js';

/** Hilton's page and response parsers, shared by the legacy connector path (`layers.ts`) and the
 * browser-primitives path (`primitive-layers.ts`): both read the same rows with the same selectors and
 * fields, so both produce the same offers and amounts. Pure: no browser, no connector. */
export interface PageRow {text?: string | null; tag?: string; visible?: boolean; attributes?: readonly {name: string; value?: string | null}[]}
export interface HiltonHotelRef {code: string; url: string; name: string}

/** An absent attribute reads as undefined on both paths (legacy omits it, primitives return null). */
export const attribute = (row: PageRow, name: string): string | undefined => row.attributes?.find(a => a.name === name)?.value ?? undefined;
export const text = (row: PageRow): string => (row.text ?? '').replace(/​/g, '').replace(/\s+/g, ' ').trim();
export const visible = <R extends PageRow>(rows: R[]): R[] => rows.filter(row => row.visible !== false);
/** Header, navigation and footer carry account text (name, member number, balance): never read there. */
export const content = (selector: string): string => selector.split(',').map(part => `${part.trim()}:not(header *):not(nav *):not(footer *)`).join(', ');
export const stayOf = (code: string, query: LayerQuery): HiltonStay => ({code, checkIn: query.checkIn, checkOut: query.checkOut, adults: query.adults, currency: query.currency});
const longDate = (date: string) => new Date(date + 'T12:00:00Z').toLocaleDateString('en-US', {weekday: 'long', year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC'});
const shortDate = (date: string) => new Date(date + 'T12:00:00Z').toLocaleDateString('en-US', {year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC'});

// ---------- the dated results page ----------
export const searchShowingSelector = '[data-testid="numberOfHotelsShowing"]';
export const searchCardSelector = ['', ' [data-testid="listViewPropertyName"]', ' a[href^="https://www.hilton.com/en/hotels/"]', ' [data-testid="distanceMarker"]', ' [data-testid="priceInfo"]'].map(part => `li[data-testid^="hotel-card-"]:not([data-testid="hotel-card-skeleton"])${part}`).join(', ');
export const searchCardAttributes = ['data-testid', 'href'];
export const searchControlsSelector = '[data-testid="search-dates-button"], [data-testid="search-rooms-button"], h1, #pagination-right';
export const searchControlsAttributes = ['data-testid', 'aria-label', 'id', 'disabled'];
export const searchNextSelector = '#pagination-right';
/** The "Showing a - b of n hotels" line when it is new and well formed. */
export const searchShowing = (row: PageRow | undefined, previous: string): string | undefined => {
    if (!row || text(row) === previous || !/^Showing \d+ - \d+ of \d+ hotels?$/.test(text(row))) return undefined;
    return text(row);
};
/** The cards in document order, each with the rows inside it. */
const cardGroups = (rows: PageRow[]): PageRow[][] => {
    const groups: PageRow[][] = [];
    for (const row of rows) if (attribute(row, 'data-testid')?.startsWith('hotel-card-')) groups.push([row]); else groups.at(-1)?.push(row);
    return groups;
};
/** Every card shows its price block, whatever it says. Live 2026-12-28: a card whose price is still
 * loading has no price block; a hotel not open yet has one with no button text (Seattle's "Coming
 * Soon We're opening in April 2027, but aren't accepting reservations yet."). At the page's end
 * (`ending`) the cards are kept as they stand, so that a price that never loads loses no list. */
export const searchCardsReady = (rows: PageRow[], ending = false): boolean => {
    const groups = cardGroups(rows);
    return groups.length > 0 && (ending || groups.every(group => group.some(row => attribute(row, 'data-testid') === 'priceInfo' && text(row))));
};
/** One results card, as the live page shows it (2026-10-21): name, hotel link, distance marker and
 * the price block ("$151 Includes fees Yotel Launch Discount View Rates", "From $153 …"), or no
 * price ("Sold Out …", "Coming Soon …"). A card without a price block (its price had not loaded by
 * the page's end), or whose block says anything else, is "not read". The card shows no address and
 * no price unit. */
export function hiltonCard(rows: {testid?: string; href?: string; text: string}[]): SearchHotel | undefined {
    const code = rows[0]?.testid?.replace(/^hotel-card-/, ''), name = rows.find(row => row.testid === 'listViewPropertyName')?.text, url = rows.find(row => row.href?.startsWith('https://www.hilton.com/en/hotels/'))?.href;
    if (!hiltonCode(code) || !name || !url) return undefined;
    const distance = rows.find(row => row.testid === 'distanceMarker')?.text, price = rows.find(row => row.testid === 'priceInfo')?.text.replace(/\s*View Rates$/, '');
    const shown = price && /^(?:From )?\S*\d/.exec(price) ? /^((?:From )?\S*\d[\d,.]*)\s*(.*)$/.exec(price)! : undefined;
    return {name, ...distance ? {distance} : {}, price: shown ? {amount: shown[1]!, unit: 'no unit shown on the card', ...shown[2] ? {taxes: shown[2]} : {}, label: 'as listed'} : /^Sold Out\b/.test(price ?? '') ? 'sold out' : /^Coming Soon\b/.test(price ?? '') ? 'coming soon' : 'not read', ref: {code, url, name} satisfies HiltonHotelRef};
}
/** How one stay control (dates, or rooms and guests) shows the query's stay: `absent` when the control
 * or its label is not there (yet), `other` when it shows anything else. */
export type StayShown = 'match' | 'absent' | 'other';
/** The query's stay as the results page's dates and rooms controls show it. */
export function searchStay(controls: PageRow[], query: LayerQuery): {dates: StayShown; rooms: StayShown} {
    const label = (id: string) => attribute(controls.find(row => attribute(row, 'data-testid') === id) ?? {}, 'aria-label')?.trim() ?? '';
    const shown = (value: string, match: boolean): StayShown => !value ? 'absent' : match ? 'match' : 'other';
    const dates = label('search-dates-button'), rooms = label('search-rooms-button');
    return {dates: shown(dates, dates === `Check-in ${shortDate(query.checkIn)}, Check-out ${shortDate(query.checkOut)}`),
        rooms: shown(rooms, rooms.startsWith(`1 room, ${query.adults} guest${query.adults > 1 ? 's' : ''}.`))};
}
/** One read of the results page: the controls must show the query's stay; the cards in document order. */
export function parseSearchPage(rows: PageRow[], controls: PageRow[], query: LayerQuery): {hotels: SearchHotel[]; heading: string; next: boolean} {
    const stay = searchStay(controls, query);
    if (stay.dates !== 'match' || stay.rooms !== 'match') throw new HotelError('SITE_CHANGED', 'hilton-search-stay-unverified');
    const heading = text(controls.find(row => row.tag === 'h1' || /search results$/.test(text(row))) ?? {});
    const hotels = cardGroups(rows).map(group => {
        const card = hiltonCard(group.map(row => ({testid: attribute(row, 'data-testid'), href: attribute(row, 'href'), text: text(row)})));
        if (!card) throw new HotelError('SITE_CHANGED', 'hilton-search-card');
        return card;
    });
    const next = controls.find(row => attribute(row, 'id') === 'pagination-right');
    return {hotels, heading, next: !!next && attribute(next, 'disabled') === undefined};
}
/** The filters and the coverage line of a finished results read. */
export function searchResult(hotels: SearchHotel[], showing: string, heading: string, query: LayerQuery): {hotels: SearchHotel[]; coverage: string} {
    const total = /of (\d+) hotels?$/.exec(showing)?.[1];
    const km = (distance?: string) => { const m = /^([\d.]+) (miles|km)$/.exec(distance ?? ''); return m ? Number(m[1]) * (m[2] === 'miles' ? 1.609344 : 1) : undefined; };
    const limit = query.maxDistance === undefined ? undefined : query.maxDistance * (query.distanceUnit === 'mi' ? 1.609344 : 1);
    const kept = hotels.filter(hotel => (!query.name || hotel.name.toLowerCase().includes(query.name.toLowerCase())) && (!query.brand || hotel.name.toLowerCase().includes(query.brand.toLowerCase())) && (limit === undefined || (km(hotel.distance) ?? Infinity) <= limit));
    return {hotels: kept, coverage: `${hotels.length} of ${total ?? hotels.length} hotels read on Hilton's results for "${heading.replace(/ search results$/, '') || query.destination}"${kept.length < hotels.length ? `; ${kept.length} match the filters` : ''}. Cards show no address.`};
}

// ---------- a hotel's own page ----------
export const hotelReadySelector = '[data-testid="icon-grid-container"]';
export const hotelAddressSelector = content('a[href^="https://www.google.com/maps"]');
export const hotelGridSelector = content('[data-testid="icon-grid-container"] li');
export const hotelBlocksSelector = content('h1, h2, h3, p, li[data-testid^="policy-"]');
export interface HotelInfo {address: string | undefined; amenities: string[]; text: string; capturedAt: string}
export function parseHotelPage(address: PageRow | undefined, grid: PageRow[], blocks: PageRow[]): HotelInfo {
    const lines = blocks.map(text).filter((line, i, all) => line && line !== all[i - 1]);
    return {address: address && text(address).replace(/\s*,\s*Opens new tab$/i, ''), amenities: [...new Set(grid.map(text).filter(Boolean))], text: [...new Set(lines)].join('\n').slice(0, 20000), capturedAt: new Date().toISOString()};
}

// ---------- a hotel's rooms page ----------
export interface RoomCard {name: string; code: string; features: string[]}
export interface RoomsPage {cards: RoomCard[]; perNight: boolean}
export const roomsSummarySelector = '[data-testid="search-summary"]';
export const roomsCardSelector = '[data-testid="roomTypeLink"]';
export const roomsCountSelector = '[data-testid="noOfRoomsFoundText"]';
export const roomsHeadSelector = '[data-testid="search-summary"], [data-testid="hotelName"], [data-testid="noOfRoomsFoundText"]';
export const roomsRowsSelector = '[data-testid="roomTypeLink"], [data-testid="roomCardTile"] li, [data-testid="accessibleRoomCard"] li';
/** The rooms page of one hotel for the query's stay. Its summary must name the hotel, the full stay
 * (year included) and the adults before anything is kept; the currency is the rates reads' own echo. */
export function parseRoomsPage(head: PageRow[], rows: PageRow[], stay: HiltonStay, hotel: string): RoomsPage {
    const of = (id: string) => head.find(row => attribute(row, 'data-testid') === id);
    const adults = `1 room for ${stay.adults} adult${stay.adults > 1 ? 's' : ''}`;
    const said = text(of('search-summary') ?? {});
    if (normalName(text(of('hotelName') ?? {})) !== normalName(hotel) || !said.includes(`${longDate(stay.checkIn)} through ${longDate(stay.checkOut)}`) || !said.includes(adults))
        throw new HotelError('SITE_CHANGED', 'hilton-rooms-stay-unverified');
    // Name buttons and feature rows in document order: each name button starts its card.
    const cards: RoomCard[] = [];
    for (const row of rows) {
        const id = attribute(row, 'data-testid');
        if (id === 'roomTypeLink') {
            const code = attribute(row, 'id')?.replace(/^roomCardNameLink/, '');
            if (!hiltonCode(code)) throw new HotelError('SITE_CHANGED', 'hilton-rooms-card');
            cards.push({name: text(row).replace(/(?:\s*View room details)+$/, ''), code, features: []});
        } else if (cards.length && text(row)) cards.at(-1)!.features.push(text(row));
    }
    return {cards, perNight: /average price per night/i.test(text(of('noOfRoomsFoundText') ?? {}))};
}

/** A hotel's level-2 read from its own page and its rooms page. */
export const hotelRead = (ref: HiltonHotelRef, info: HotelInfo, rooms: RoomsPage): HotelPageRead => ({status: 'read', ref, ...info.address ? {address: info.address} : {}, amenities: info.amenities,
    information: {text: info.text, capturedAt: info.capturedAt}, rooms: rooms.cards.map((card): RoomType => ({name: card.name, ...card.features.length ? {description: card.features.join(', ')} : {}, ref: {code: card.code}}))});

// ---------- rates and payment totals ----------
/** The read room's rates, as listed: cash rates per night (as the rooms page states), its package
 * rates (every rate the room lists that is not a room-only rate; real-par2 2026-12-22: the page listed
 * three packages the room-only rates left out), and the reward rate's points for the stay.
 * Confidential rates are left out. A rate's own service-charge wording (the page's "includes a
 * mandatory charge per night") goes in its unit. */
export function listedRates(cash: Record<string, any> | undefined, award: Record<string, any> | undefined, stay: HiltonStay, perNight: boolean): Rate[] {
    const rates: Rate[] = [], roomOnly = new Set<unknown>();
    const listCash = (rate: Record<string, any> | undefined, charge: unknown, kind: 'cash' | 'cash; package') => {
        const plan = rate?.ratePlan, label = publicText(plan?.ratePlanName, 180);
        if (!rate || !plan || plan.confidentialRates !== false || !hiltonCode(rate.ratePlanCode) || !label || typeof rate.rateAmount !== 'number' || rate.rateAmount <= 0) return;
        const terms = refundable(rate.guarantee), included = publicText(charge);
        const ref: HiltonSelection = {payment: 'cash', roomTypeCode: rate.roomTypeCode, ratePlanCode: rate.ratePlanCode, rateAmount: rate.rateAmount, redemptionType: null, awardPoints: null};
        rates.push({label, qualifier: `${kind}; ${terms === false ? 'non-refundable' : terms ? 'refundable' : 'refundability not shown'}`, ref,
            amount: {amount: `${stay.currency} ${rate.rateAmount.toFixed(2)}`, unit: perNight ? `per night (average), before taxes${included ? `; ${included}` : ''}` : 'as listed', label: 'as listed'},
            ...publicText(plan.ratePlanDesc) ? {cancellation: publicText(plan.ratePlanDesc)!} : {}, payment: 'cash'});
    };
    for (const parent of cash?.roomOnlyRates ?? []) for (const rate of [parent, parent?.hhonorsDiscountRate]) {
        roomOnly.add(rate?.ratePlanCode);
        listCash(rate, parent?.serviceChargeDesc, 'cash');
    }
    for (const rate of cash?.roomRates ?? []) if (!roomOnly.has(rate?.ratePlanCode)) listCash(rate, rate?.serviceChargeDesc, 'cash; package');
    for (const rate of award?.redemptionRoomRates ?? []) {
        const label = publicText(rate?.ratePlan?.ratePlanName, 180);
        if (!label || !hiltonCode(rate.ratePlanCode) || !Number.isSafeInteger(rate.totalCostPoints) || rate.totalCostPoints <= 0) continue;
        const terms = refundable(rate.guarantee);
        const ref: HiltonSelection = {payment: 'points', roomTypeCode: rate.roomTypeCode, ratePlanCode: rate.ratePlanCode, rateAmount: null, redemptionType: publicText(rate.ratePlan?.redemptionType, 96), awardPoints: rate.totalCostPoints};
        rates.push({label, qualifier: 'points', ref, amount: {amount: `${rate.totalCostPoints.toLocaleString('en-US')} points`, unit: 'for the stay', label: 'cash taxes/fees unverified'},
            cancellation: terms === false ? 'non-refundable' : terms ? 'refundable' : 'refundability not shown', payment: rate.pamEligibleRoomRate ? 'Hilton Honors points; Points & Money offered' : 'Hilton Honors points'});
    }
    return rates;
}
/** The one-line summary of a room's listed rates. */
export function ratesSummary(rates: Rate[]): string {
    const listed = (rate: Rate) => (rate.ref as HiltonSelection).rateAmount ?? (rate.ref as HiltonSelection).awardPoints!;
    const parts = (['cash', 'points'] as const).flatMap(payment => {
        const from = rates.filter(rate => (rate.ref as HiltonSelection).payment === payment).sort((a, b) => listed(a) - listed(b))[0];
        return from ? [`${payment} from ${from.amount.amount} ${from.amount.unit}`] : [];
    });
    return rates.length ? `${rates.length} rate(s): ${parts.join('; ')}.` : 'No rates are offered for this room for the stay.';
}
// ---------- a visitor's rates page (signed out) ----------
// Captured signed out 2026-12-23 (hilton-visitor-rates-capture.md, YOTEL Miami): the rooms page's card
// has a More Rates button that opens the room's rates page; that page lists every rate as three sibling
// cells under one parent (description, standard price, Honors Discount price), with no element per rate.
// Its points box, ticked, shows the reward's points for the first night only. An element is named by its
// `data-testid`, or by its `id` where it has none.
const named = (...names: string[]) => names.map(name => `[data-testid="${name}"], #${name}`).join(', ');
const nameOf = (row: PageRow, names: readonly string[]): string | undefined =>
    [attribute(row, 'data-testid'), attribute(row, 'id')].find((value): value is string => value !== undefined && names.includes(value));
const roomButtons = ['roomTypeLink', 'moreRatesButton', 'accessibleMoreRatesButton'] as const;
export const visitorButtonsSelector = named(...roomButtons);
/** The More Rates button of the card whose name button carries `code` (each name button starts its card). */
export function moreRatesNode(rows: (PageRow & {node?: string})[], code: string): string | undefined {
    let current: string | undefined;
    for (const row of rows) {
        const id = nameOf(row, roomButtons);
        if (id === 'roomTypeLink') current = attribute(row, 'id')?.replace(/^roomCardNameLink/, '');
        else if (id && current === code && row.node) return row.node;
    }
    return undefined;
}
// The page read gives each element's rendered text collapsed to one line (whitespace runs become one space).
const rateCells = ['rateTableDescriptionCell', 'rateNameText', 'feeMessageChargePerRate', 'rateTableStandardCell', 'ratePrice', 'rateTableHonorsCell', 'honorsDiscountPrice',
    'packageRateItem', 'packageRateName', 'rateDescription'] as const;
export const visitorRatesSelector = `${named(...rateCells)}, [data-testid="rateDescriptionText"] > span, #rateDescriptionText > span`;
export const visitorRoomLabelSelector = named('roomSelectedLabel');
/** One rate as the visitor's page shows it: a table rate has a standard and an Honors Discount price; a
 * package (capture section 4: `packageRateItem`, after the table) has one price. */
export interface VisitorRate {name: string; terms?: string; fee?: string; standard: string; honors?: string; package?: true}
/** The rates in document order: a table rate is its description cell and the two price cells after it;
 * a package is its own item. A rate whose name or a price is missing is `incomplete` (by name, or
 * `unnamed`), never paired with a neighbour. */
export interface VisitorRates {rates: VisitorRate[]; incomplete: string[]}
const shownPrice = (value: string): string | undefined => /[^\s\d]*\d[\d,]*(?:\.\d+)?/.exec(value)?.[0];
export function parseVisitorRates(rows: PageRow[]): VisitorRates {
    type Open = Partial<VisitorRate> & {cell: 'description' | 'standard' | 'honors' | 'package'};
    const open: Open[] = [];
    let orphan = false;
    for (const row of rows) {
        const id = nameOf(row, rateCells), value = text(row), current = open.at(-1);
        if (id === 'rateTableDescriptionCell') open.push({cell: 'description'});
        else if (id === 'packageRateItem') open.push({cell: 'package', package: true});
        else if (!current) { if (id === 'rateTableStandardCell' || id === 'rateTableHonorsCell') orphan = true; }
        else if (id === 'rateNameText' || id === 'packageRateName') current.name ||= value.replace(/\s*Package$/, '');
        else if (id === 'feeMessageChargePerRate') current.fee ||= value;
        else if (id === 'rateDescription' && current.cell === 'package') current.terms ||= value;
        else if (id === 'rateTableStandardCell' && current.cell !== 'package') current.cell = 'standard';
        else if (id === 'rateTableHonorsCell' && current.cell !== 'package') current.cell = 'honors';
        else if (id === 'ratePrice' && (current.cell === 'standard' || current.cell === 'package')) current.standard ??= shownPrice(value);
        else if (id === 'honorsDiscountPrice' && current.cell === 'honors') current.honors ??= shownPrice(value);
        else if (id === undefined && current.cell === 'description' && value) current.terms = current.terms ? `${current.terms} ${value}` : value;
    }
    const complete = (rate: Open): rate is Open & VisitorRate => !!rate.name && !!rate.standard && (rate.package === true || !!rate.honors);
    return {rates: open.filter(complete).map(({cell: _cell, ...rate}) => rate), incomplete: [...orphan ? ['unnamed'] : [], ...open.filter(rate => !complete(rate)).map(rate => rate.name || 'unnamed')]};
}
export const visitorPamSelector = named('pamRatesTableWrapper');
export const visitorPointsBoxSelector = named('usePointsCheckbox');
export const visitorPointsSelector = named('pamRatesBlock');
/** `per`: the page's own unit for the points ("for first night", or YOTEL's "per night"). */
export interface VisitorPoints {rewards: {name: string; points: string; per: 'first night' | 'night'}[]; incomplete: number}
/** Each reward block, from its one-line text ("Standard Room Reward 60,000 Points for first night 60,000
 * Points for first night Sign in"; live so-hilton4 YOTEL: "... 60,000 Points per night"): the name is the
 * text before the points, and the unit is the page's. A block in any other wording is `incomplete`. */
export function parseVisitorPoints(rows: PageRow[]): VisitorPoints {
    const blocks = rows.filter(row => nameOf(row, ['pamRatesBlock']) === 'pamRatesBlock').map(row => /^([^\d]*[a-z][^\d]*?)\s*(\d[\d,]*)\s*Points (for first night|per night)\b/i.exec(text(row)));
    const kept = blocks.flatMap(match => match && match[1]!.trim() ? [{name: match[1]!.trim(), points: match[2]!, per: /first/i.test(match[3]!) ? 'first night' as const : 'night' as const}] : []);
    return {rewards: kept, incomplete: blocks.length - kept.length};
}
/** A reward's points in the page's unit: the first night only (never the stay total), or per night. */
export const pointsUnit = (per: VisitorPoints['rewards'][number]['per']) => per === 'first night' ? 'for the first night only, not the stay total' : 'per night';
/** The rates a visitor's rates page showed, as listed: both prices of each table rate (the Honors
 * Discount is a member price Hilton shows visitors), each package's one price, then each reward's points.
 * The unit says only what the pages say: the average per night when the rooms page says so, and the
 * rate's own fee text when it has one (live so-hilton4: Hilton Miami Downtown shows no mandatory charge). */
export function visitorListed(rates: VisitorRate[], points: VisitorPoints['rewards'], perNight: boolean): Rate[] {
    const unit = (fee?: string) => [perNight ? 'per night (average)' : 'as shown', ...fee ? [fee] : []].join('; ');
    const cash = (rate: VisitorRate, price: string, kind: string): Rate => ({label: rate.name, qualifier: `cash; ${kind}`, ref: {visitor: true},
        amount: {amount: price, unit: unit(rate.fee), label: 'as listed'}, ...rate.terms ? {cancellation: rate.terms} : {}, payment: 'cash'});
    return [...rates.flatMap(rate => rate.package ? [cash(rate, rate.standard, 'package price')]
            : [cash(rate, rate.standard, 'standard price'), cash(rate, rate.honors!, 'Honors Discount (a member price Hilton shows to visitors)')]),
        ...points.map((reward): Rate => ({label: reward.name, qualifier: `points; ${reward.per === 'first night' ? 'first night only' : 'per night'}`, ref: {visitor: true},
            amount: {amount: `${reward.points} points`, unit: pointsUnit(reward.per), label: 'as listed'}, payment: 'Hilton Honors points'}))];
}
const money =(quote: HiltonQuote, value: number) => `${quote.currency} ${value.toFixed(quote.exponent)}`;
export function quoteText(quote: HiltonQuote): string {
    const total = money(quote, quote.totalMinor / 10 ** quote.exponent);
    const amount = quote.strategy === 'cash' ? `${total} for the stay including taxes${quote.taxes === null ? '' : ` (${money(quote, quote.taxes)})`}${quote.serviceCharges ? `, service charges ${money(quote, quote.serviceCharges)}` : ''} (stay amount verified; additional fees unverified)`
        : `${quote.points.toLocaleString('en-US')} points + ${total} for the stay (cash taxes/fees unverified)`;
    return `Hilton payment totals: ${amount}; ${quote.refundable === false ? 'non-refundable' : quote.refundable ? 'refundable' : 'refundability not shown'}${quote.cancellation.length ? `; ${quote.cancellation.join(' ')}` : ''}`;
}

/** One payment-totals read of a selection (`award`: the reward variant), as each path performs it. */
export type HiltonPay = (selection: HiltonSelection & {pamIncrementIndex?: number | null; expectedPoints?: number | null}, award: boolean) => Promise<Record<string, any>>;
/** One verify: the payment read of the rate as listed now; a reward rate the read corrects is
 * prepared from this invocation's response, and Points & Money follows when requested. */
export async function verifyRate(pay: HiltonPay, stay: HiltonStay, selection: HiltonSelection, mixed: boolean): Promise<string> {
    if (selection.payment === 'cash') {
        const quote = hiltonQuote(await pay(selection, false), selection, 'cash', stay);
        return 'rejected' in quote ? `Hilton's payment read did not confirm this rate (${quote.rejected}).` : quoteText(quote);
    }
    const first = await pay(selection, true);
    let quote = hiltonQuote(first, selection, 'points', stay);
    if ('rejected' in quote) {
        const corrected = hiltonPrepare(first, selection, 'points', stay);
        if (corrected) quote = hiltonQuote(await pay(corrected, true), corrected, 'points', stay);
    }
    const lines = ['rejected' in quote ? `Hilton's payment read did not confirm this reward (${quote.rejected}).` : quoteText(quote)];
    if (mixed) {
        const pam = hiltonPrepare(first, selection, 'cash_points', stay), q = pam && hiltonQuote(await pay(pam, true), pam, 'cash_points', stay);
        lines.push(!q ? 'Points & Money: Hilton offers no allocation for this reward.' : 'rejected' in q ? `Points & Money: not confirmed (${q.rejected}).` : `Points & Money (one allocation): ${quoteText(q).replace(/^Hilton payment totals: /, '')}`);
    }
    return lines.join(' ');
}

// ---------- the account header ----------
/** The labelled balance in a page's header ("12,345 Points total"). */
export const pointsSelector = '[data-testid="popup-content"] p';
export const pointsOf = (line: string): string | undefined => /^([\d,]+) Points total$/.exec(line)?.[1];
