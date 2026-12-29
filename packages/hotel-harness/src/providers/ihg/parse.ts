import {timedOutReason} from '../../connector/page-budget.js';
import {HotelError} from '../../errors.js';
import type {LayerReader, Rate, RoomPageRead, RoomType, SearchHotel} from '../../layers/reader.js';

/** IHG's page parsers: pure functions over the rows a page read returned, shared by the legacy connector
 * path (`layers.ts`) and the browser-primitives path (`primitive/`). A row is what either read returns:
 * its text, the requested attributes, whether it is shown, its tag, an opaque node reference to act on,
 * and (grouped reads only) the index of its matched parent row. */
export interface IhgRow {
    text?: string | null;
    attributes?: readonly {name: string; value: string | null}[];
    visible?: boolean;
    tag?: string;
    node?: unknown;
    parent?: number | null;
}
export const attribute = (row: IhgRow, name: string) => row.attributes?.find(a => a.name === name)?.value ?? undefined;
export const clean = (row: IhgRow) => (row.text ?? '').replace(/\s+/g, ' ').trim();
export const unique = (rows: IhgRow[]) => [...new Set(rows.map(clean).filter(Boolean))];

/** A results card's private record: its code, hotel page link and the hotel's own name (the printed
 * label may carry a location qualifier). */
export interface IhgHotelRef {code: string; url: string; name: string}
/** A card's tax wording: its fee split when shown; the card itself states no taxes. */
export const ihgCardTaxes = (fees?: string) => `${fees ? `${fees}; ` : ''}taxes not shown`;

export interface IhgHotelInfo {address?: string; amenities: string[]; rooms: string[]; text: string}
/** A hotel page's content regions as read: the amenities list, the contact tile (address: its one
 * line without a "Label:"; the check-in line is a policy), the room classes and the extractor's text. */
export function ihgHotelInfo(rows: {amenities: IhgRow[]; tile: IhgRow[]; rooms: IhgRow[]; text: IhgRow[]}): IhgHotelInfo {
    const tile = unique(rows.tile), address = tile.find(line => !line.includes(':'));
    return {...address ? {address} : {}, amenities: [...unique(rows.amenities), ...tile.filter(line => /^Check-in:/i.test(line))], rooms: unique(rows.rooms), text: unique(rows.text).join('\n').slice(0, 20000)};
}

/** One rendered results card's rows (document order) → its hotel, as the card shows it. */
export function ihgCard(rows: IhgRow[]): SearchHotel | undefined {
    const of = (id: string) => rows.find(row => attribute(row, 'data-testid') === id && row.visible !== false);
    const name = of('brandHotelNameSID'), code = rows.map(row => attribute(row, 'data-testid')?.match(/^selectHotelSID_([A-Z0-9]{5})$/)?.[1]).find(Boolean), url = rows.map(row => attribute(row, 'href')).find(href => href?.includes('/hoteldetail'));
    if (!name || !code || !url) return undefined;
    const address = rows.find(row => attribute(row, 'class') === 'address'), distance = of('fromDestinationPrimarySID'), price = of('hotelPriceSID'), fees = of('transparent-fees-message'), unit = of('guest-count-info');
    const ref: IhgHotelRef = {code, url, name: clean(name)};
    // Live 2026-12-19: the card's price reads "91 USD / night USD per night" (its visible amount and
    // per-night mark, then the same unit again for screen readers), with no separate unit element.
    const shown = price ? clean(price) : '', perNight = shown.match(/^(\d[\d,.]*\s*[A-Z]{3})\s*\/\s*night(?:\s+[A-Z]{3}\s+per night)?$/i);
    return {name: clean(name), ...address ? {location: clean(address)} : {}, ...distance ? {distance: `${clean(distance)} from destination`} : {}, ref,
        price: price ? {amount: perNight ? perNight[1]! : shown, unit: unit ? clean(unit) : perNight ? 'per night' : 'as listed', taxes: ihgCardTaxes(fees && clean(fees)), label: 'as listed'} : 'no price shown'};
}

/** Room names in document order with their labelled attributes (e.g. "405 sqft"; bare icon counts left
 * out). Each card repeats its title and attributes in a hidden block before the name: that block ends the
 * previous room. */
export function ihgRoomIndex(rows: IhgRow[]): RoomType[] {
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

/** A cash rate's private record: its card's position in its room and what that card showed. */
export interface IhgRateRef {card: number; label: string; member: boolean; cancellation: string | null}
/** Reward Night options in Points mode, under each room name: points only and points + cash. */
export function ihgPointsRates(rows: IhgRow[], payments: readonly string[]): Map<string, Rate[]> {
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

export type GroupObservation = 'unknown' | 'rate-group-unresolved' | 'rate-cards-absent' | 'rate-label-absent' | 'rate-label-blank' | 'rate-label-conflict' | 'rate-price-absent' | 'rate-price-blank' | 'rate-price-conflict' | 'rate-metadata-conflict';
/** Rate cards read with each field's matched parent card. Parent indices refer to this exact read.
 * Never prepend synthetic room rows. The node key identifies a card's name button across reads. */
export function groupedCashRates(rows: IhgRow[], nodeKey: (node: unknown) => string = node => String((node as {id?: unknown} | undefined)?.id)): {rates: Rate[]; visibleRates: Rate[]; buttons: Map<number, unknown>; observation: GroupObservation} {
    const groups = new Map<number, IhgRow[]>(), owners: (number | undefined)[] = [];
    const unresolved = () => ({rates: [], visibleRates: [], buttons: new Map<number, unknown>(), observation: 'rate-group-unresolved' as const});
    for (const [i, row] of rows.entries()) {
        const parent = row.parent ?? null;
        if (parent !== null && (!Number.isSafeInteger(parent) || parent < 0 || parent >= i)) return unresolved();
        if (attribute(row, 'data-testid') === 'rateCard') {
            // A matched parent means nested cards or another ambiguous boundary.
            if (parent !== null) return unresolved();
            groups.set(i, []); owners[i] = i;
        } else {
            const owner = parent === null ? undefined : owners[parent];
            if (owner === undefined || !groups.has(owner)) return unresolved();
            owners[i] = owner; groups.get(owner)!.push(row);
        }
    }
    const rates: Rate[] = [], visibleRates: Rate[] = [], buttons = new Map<number, unknown>();
    let observation: GroupObservation = groups.size ? 'unknown' : 'rate-cards-absent', card = -1;
    for (const [root, fields] of groups) {
        card++;
        const matching = (id: string) => fields.filter(row => attribute(row, 'data-testid') === id);
        const values = (id: string) => [...new Set(matching(id).map(clean).filter(Boolean))];
        // Live 2026-12-22 (signed-in page checked by hand): the cash card now holds its price as
        // product-rate-price > ihg-ui-price-cash + ihg-ui-price-currency (+ ihg-ui-price-frequency "/ night"),
        // the room + fees split as product-rate-per-night and the policies as product-rate-policies; the
        // struck-through product-rate-compare-to price is never read. The earlier names are still read.
        const cashRows = matching('ihg-ui-price-cash'), currency = values('ihg-ui-price-currency');
        const priceRows = cashRows.length ? cashRows : matching('priceSID');
        const priceOf = (row: IhgRow) => !cashRows.length ? clean(row) : currency.length === 1 && clean(row) ? `${clean(row)} ${currency[0]}` : '';
        const labels = values('rateNameOrPolicy'), prices = [...new Set(priceRows.map(priceOf).filter(Boolean))];
        let failure: GroupObservation = 'unknown';
        if (labels.length !== 1) failure = labels.length > 1 ? 'rate-label-conflict' : matching('rateNameOrPolicy').length ? 'rate-label-blank' : 'rate-label-absent';
        else if (prices.length !== 1) failure = prices.length > 1 ? 'rate-price-conflict' : priceRows.length ? 'rate-price-blank' : 'rate-price-absent';
        const fees = [...values('transparent-fees-message'), ...values('product-rate-per-night')], policies = [...values('appRatePolicies'), ...values('product-rate-policies')];
        const units = [...values('guest-count-info'), ...values('ihg-ui-price-frequency').map(unit => unit.replace(/^\/\s*/, 'per '))];
        if (failure === 'unknown' && (fees.length > 1 || units.length > 1)) failure = 'rate-metadata-conflict';
        if (failure !== 'unknown') { if (observation === 'unknown') observation = failure; continue; }
        const text = clean(rows[root]!), member = /IHG One Rewards Discount/.test(text), cancellation = policies.length ? policies.join('; ') : null;
        rates.push({label: labels[0]!, ...member ? {qualifier: 'Member'} : {}, amount: {amount: prices[0]!, unit: units[0] ?? 'as listed', taxes: ihgCardTaxes(fees[0]), label: 'as listed'},
            ...cancellation ? {cancellation} : {}, payment: ['cash', .../Includes breakfast/i.test(text) ? ['includes breakfast'] : []].join('; '), ref: {card, label: labels[0]!, member, cancellation} satisfies IhgRateRef});
        // Display evidence belongs to the accepted label and price themselves.
        // It never removes an unresolved group or selects between conflicts.
        if (matching('rateNameOrPolicy').some(row => row.visible === true && clean(row) === labels[0])
            && priceRows.some(row => row.visible === true && priceOf(row) === prices[0])) visibleRates.push(rates[rates.length - 1]!);
        const nodes = matching('rateNameOrPolicy').filter(row => clean(row) === labels[0] && row.node).map(row => row.node);
        const distinct = new Map(nodes.map(node => [nodeKey(node), node]));
        if (distinct.size === 1) buttons.set(card, [...distinct.values()][0]);
    }
    return {rates, visibleRates, buttons, observation};
}
export function groupedRateButton(rows: IhgRow[], ref: IhgRateRef, nodeKey?: (node: unknown) => string): unknown {
    const grouped = groupedCashRates(rows, nodeKey);
    if (grouped.observation !== 'unknown') return undefined;
    const rate = grouped.rates.find(rate => (rate.ref as IhgRateRef).card === ref.card);
    if (!rate || JSON.stringify(rate.ref) !== JSON.stringify(ref)) return undefined;
    const button = grouped.buttons.get(ref.card);
    if (!button) throw new HotelError('SITE_CHANGED', 'ihg-layer-room-card');
    return button;
}

/** The points balance from the signed-in header of the account home (`ihg.home`): "… · 12,345 pts".
 * Only the number is kept. */
export const ihgBalance = (texts: string[]) => texts.map(text => /(?:^|·\s*)([\d,]+)\s*pts\b/.exec(text)?.[1]).find(Boolean);

type RoomsInput = Parameters<LayerReader['rooms']>[0];
/** One hotel page's pricing outcome, gathered by either path's steps. */
export interface IhgPageReads {
    listed: RoomType[];
    cash: Map<number, {rates: Rate[]; verified: string[]}>;
    points: Map<number, Rate[]>;
    /** The Points step completed and showed no Reward Nights for the stay (its text). */
    noReward?: string;
    /** Signed out, the page's own reason it showed no points (no points mode): each room's points note. */
    pointsNote?: string;
    /** Pairs whose requested read stopped at a page timeout, and why (cash only). */
    late: Set<number>;
    timeoutReasons: Map<number, string>;
    /** Late pairs that did not time out, and why (r30: Points with no front turn): their reason has no
     * timeout prefix. A pair that also timed out keeps its timeout reason. */
    skipped?: Map<number, string>;
}
/** The Points step of a hidden read whose tab had stopped drawing by its end (Cancel on Chrome's debugging
 * bar): an undrawn value looks like none, so these pairs' points are not read. Their cash rates stand. */
export function undrawnPoints(reads: Required<Pick<IhgPageReads, 'points' | 'late' | 'skipped'>>, indexes: readonly number[]): void {
    for (const i of indexes) { reads.points.delete(i); reads.late.add(i); reads.skipped.set(i, 'points not read: the tab stopped drawing while they were read'); }
}
const cashRate = (rate: Rate) => !!rate.payment?.startsWith('cash');
/** Each pair's read from its hotel page's outcome, written to `out` at its index. A pair whose cash step
 * timed out keeps a completed Points outcome (C2 2026-12-19: a no-Reward-Nights answer read in 1.4 s was
 * dropped and the pair printed as not read because its cash step had timed out). */
export function ihgPairResults(input: Pick<RoomsInput, 'rooms'>, indexes: readonly number[], reads: IhgPageReads, out: RoomPageRead[]): void {
    const {listed, cash, points, noReward, pointsNote, late, timeoutReasons, skipped} = reads;
    for (const i of indexes) {
        const pair = input.rooms[i]!, room = listed.find(item => item.name === pair.room.name);
        if (!room) { out[i] = {status: 'no longer listed', listed: listed.map(item => item.name)}; continue; }
        const rates = [...cash.get(i)?.rates ?? [], ...points.get(i) ?? []], from = cash.get(i)?.rates[0], details = [...cash.get(i)?.verified ?? []];
        const timeoutReason = timeoutReasons.has(i) ? `${timedOutReason()}; ${timeoutReasons.get(i)}` : skipped?.get(i) ?? timedOutReason();
        const unread = late.has(i) ? `not read: ${timeoutReason}` : 'not read';
        const verified = pair.verify.map(rate => cashRate(rate) ? details.shift() ?? unread : 'IHG shows no details dialog for Reward Nights options; the amount is as listed.');
        // A pair left without a requested read is printed but incomplete: not saved, and in Retry. Only a
        // pair whose read ran out of page time is `timedOut` (its Retry carries a longer page limit); a
        // Points step skipped for want of a front turn never ran, and a longer limit would not help.
        const timedOut = late.has(i) && (timeoutReasons.has(i) || !skipped?.has(i));
        const incomplete = late.has(i) ? {complete: false as const, ...timedOut ? {timedOut: true as const} : {}} : verified.includes(unread) ? {complete: false as const} : {};
        if (pair.listed) { out[i] = {...pair.listed, ...timeoutReasons.has(i) ? {summary: `${pair.listed.summary} Not all read: ${timeoutReason}.`} : {}, verified, ...incomplete}; continue; }
        const pointsRead = points.has(i) || noReward !== undefined || pointsNote !== undefined;
        if (late.has(i) && !rates.length && !pointsRead) { out[i] = {status: 'not read', reason: timeoutReason, ...timedOut ? {timedOut: true as const} : {}}; continue; }
        out[i] = {status: 'read', summary: `${rates.length} rate${rates.length === 1 ? '' : 's'} listed${from ? `; from ${from.amount.amount} ${from.amount.unit}` : ''}.${noReward ? ` Points: ${noReward}` : ''}${late.has(i) ? ` Not all read: ${timeoutReason}.` : ''}`, ...room.description ? {description: room.description} : {}, features: [], rates, verified, ...pointsNote ? {points_note: pointsNote} : {}, ...incomplete};
    }
}
