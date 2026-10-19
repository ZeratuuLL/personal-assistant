import type {Results} from '../../../../browser-extension/src/hotel/connector/contract.js';
import {unverifiedMarriottRates, unverifiedMarriottRoomPoints, type MarriottRatesPart, type MarriottRoomEvidence, type MarriottRoomPointsPart, type marriottRateLandingPaths} from '../../../../browser-extension/src/hotel/providers/marriott/protocol.js';
import type {MarriottPublicQuery} from '../../../../browser-extension/src/hotel/providers/marriott/query.js';
import {ConnectorError} from '../../connector/client.js';
import {debugEvent} from '../../connector/debug-log.js';
import {actionId, MarriottBudgetStop, normalizeText, type DocumentHandle, type MarriottBrowser, type NodeHandle, type TabHandle} from './connector-browser.js';
import {boundedRoomRows} from './connector-rows.js';
import {marriottRoomFeeStatement} from './room-offers.js';

/** Room rates and room points over the generic `dom.read` / `dom.click` channel, on the property's
 * own room-rates page opened directly: /reservation/rateListMenu.mi (marriott.rooms) with the
 * property code from its verified results card and the requested stay, the dates as MM/DD/YYYY as
 * the results URL carries them. The results list is never reloaded and no card link is clicked
 * (live b48804d: re-reading the results list per property cost a whole 20 s page step before any
 * detail page was reached). The points room page is the same URL with useRewardsPoints=true.
 *
 * Room side (NOT yet sampled live under the current layout; the shapes are the 0.3 observations the
 * room parsers and fixtures were built from, and every one is a checked guess that fails per hotel):
 * room cards are `[class*="room-card"]` holding one `button[data-testid="rate-button"]` (View Rates /
 * Hide Rates) and an h1–h6 room name; the stay is proven by the room page's own URL (propertyCode,
 * fromDate, toDate, numAdultsPerRoom, roomCount, useRewardsPoints); taxes and fees are proven by the
 * card text ("Taxes and all fees included"), not by a checkbox state, because `dom.read` exports
 * attributes only (a React-controlled `checked` property is not visible). */
type Row = Results<'dom.read'>['rows'][number];
type Landing = {tab: TabHandle; document: DocumentHandle};
/** Cancellation and a local budget stop always unwind; other refusals become a reader reason. */
const quiet = (error: unknown) => { if (error instanceof MarriottBudgetStop || error instanceof ConnectorError && ['cancelled'].includes(error.code)) throw error; };
const attr = (row: Row, name: string) => row.attributes?.find(a => a.name === name)?.value;

/** A landing is only read: interactive suffices on the room page; a complete document
 * elsewhere (calendar, sign-in, search, foreign) is still returned to be classified. */
const roomsRead = {read: 'marriott.rooms', other: 'complete'} as const;
const pathClass = (route: string | null): typeof marriottRateLandingPaths[number] => route === 'marriott.rooms' ? 'reservation' : route === 'marriott.availability-calendar' ? 'availability-calendar' : route === 'marriott.search' ? 'search-results' : route === 'marriott.login' ? 'sign-in' : 'other';

const displayDate = (iso: string) => `${iso.slice(5, 7)}/${iso.slice(8, 10)}/${iso.slice(0, 4)}`;
/** The property's room-rates URL for the requested stay (registered marriott.rooms keys only). */
export function marriottRoomsUrl(q: MarriottPublicQuery, propertyCode: string, points = false): string {
    return `https://www.marriott.com/reservation/rateListMenu.mi?propertyCode=${encodeURIComponent(propertyCode)}&fromDate=${displayDate(q.checkIn)}&toDate=${displayDate(q.checkOut)}&roomCount=1&numAdultsPerRoom=${q.adults}${points ? '&useRewardsPoints=true' : ''}`;
}

export interface RateProperty {name: string; propertyCode: string; amount: number}
/** Where a detail got to: its tab (as soon as it exists), its last known document, and the verified room page. */
export interface DetailReach {tab: TabHandle | null; document: DocumentHandle | null; landing: Landing | null}
/** One new tab straight on the property's room page, then the room step on the room page only.
 * `owned` learns the tab before any wait, so a failed landing still leaves it to cleanup. */
export async function marriottRateLanding(b: MarriottBrowser, property: RateProperty, q: MarriottPublicQuery, end: number, reached: DetailReach, owned: (tab: TabHandle) => void): Promise<MarriottRatesPart> {
    try {
        let state;
        try {
            const opened = await b.open('marriott.rooms', marriottRoomsUrl(q, property.propertyCode), Math.min(end, Date.now() + b.timing.settleMs), roomsRead, tab => { reached.tab = tab; owned(tab); });
            state = opened.state;
        } catch (error) {
            quiet(error);
            return unverifiedMarriottRates(reached.tab ? 'landing-unverified' : 'navigation-unverified');
        }
        if (state.document) reached.document = state.document as DocumentHandle;
        if (state.route === null) {
            // Any-page channel (live 2026-10-19): the room URL redirected to an unregistered
            // www.marriott.com path. Record where it landed; the caller's detail-view sampler reads
            // the page through the route-null document kept in `reached`.
            debugEvent('rates-landing', {source: 'marriott', route: null, ready: state.ready, href: state.href ?? null, document: !!state.document});
            return unverifiedMarriottRates('landing-unverified');
        }
        const landing = {pathClass: pathClass(state.route)};
        if (state.route === 'marriott.login') return {status: 'unverified', reason: 'sign-in-landing', landing};
        if (state.route !== 'marriott.rooms') return {status: 'unverified', reason: 'reader-pending', landing};
        const proof = await roomStay(b, state.document!, q, property.propertyCode);
        if (!proof.stay) return {status: 'unverified', reason: 'header-mismatch', landing};
        if (proof.points) return {status: 'unverified', reason: 'points-mode-active', landing};
        reached.landing = {tab: reached.tab!, document: state.document!};
        const step = await marriottRoomRates(b, state.document!, property.name, end);
        if (step.reason === 'context-changed') return unverifiedMarriottRates('context-changed');
        return {status: 'unverified', reason: step.reason, landing, ...(step.room ? {room: step.room} : {})} as MarriottRatesPart;
    } catch (error) {
        quiet(error);
        return unverifiedMarriottRates('context-changed');
    }
}
const isoDate = (v: string | undefined) => v && /^\d\d\/\d\d\/\d{4}$/.test(v) ? `${v.slice(6)}-${v.slice(0, 2)}-${v.slice(3, 5)}` : v;
/** The room page's own URL (url.observe current-document): the property and the requested stay, and
 * whether it is the site's points mode. Keys absent from the URL fail the stay (live shape unsampled). */
export async function roomStay(b: MarriottBrowser, document: DocumentHandle, q: MarriottPublicQuery, code: string): Promise<{stay: boolean; points: boolean}> {
    const observed = await b.call('url.observe', {document, source: 'current-document'});
    const one = (key: string) => { const values = observed.public.filter(cell => cell.key === key); return values.length === 1 ? values[0]!.value : undefined; };
    const rooms = one('roomCount'), children = one('childrenCount');
    const stay = observed.route === 'marriott.rooms' && one('propertyCode')?.toUpperCase() === code.toUpperCase() && isoDate(one('fromDate')) === q.checkIn && isoDate(one('toDate')) === q.checkOut
        && one('numAdultsPerRoom') === String(q.adults) && (rooms === undefined || rooms === '1') && (children === undefined || children === '0');
    return {stay, points: one('useRewardsPoints') === 'true'};
}

// ---- Room page reads (dom.read) ----
const roomRoot = '[class*="room-card"]', rateButton = 'button[data-testid="rate-button"]';
/** Card elements in document order; graphics carry no text rows. */
const cardRows = `${roomRoot}, ${roomRoot} *:not(svg):not(path):not(g):not(use):not(img):not(picture):not(source)`;
interface RoomCardView {name: string | null; label: string | null; buttons: number; firstButton: number; rows: string[]; omitted: number}
/** The room cards of one dom.read prefix (≤ 200 elements in document order). A `[class*="room-card"]`
 * element starts a card unless its text lies inside the current card's (a nested wrapper). A card is
 * complete only when the next card started inside the read or the read was complete; an incomplete
 * card counts one omitted row, so it can never parse. `name` only for a single heading of the card
 * that is unique on the page (and neither the hotel name nor "Select a Room and Rate"). */
async function readRooms(b: MarriottBrowser, document: DocumentHandle, hotel: string): Promise<RoomCardView[]> {
    const heads = await b.call('dom.read', {document, selector: 'h1,h2,h3,h4,h5,h6,[role="heading"]', fields: ['text'], limit: 200, maxTextPerRow: 240});
    const counts = new Map<string, number>();
    for (const row of heads.rows) if (row.text) counts.set(normalizeText(row.text), (counts.get(normalizeText(row.text)) ?? 0) + 1);
    const read = await b.call('dom.read', {document, selector: cardRows, fields: ['text', 'tag', 'attributes'], attributeNames: ['class', 'data-testid', 'role'], limit: 200, maxTextPerRow: 2000});
    type Open = {text: string; heads: string[]; label: string | null; buttons: number; firstButton: number; elements: string[]; complete: boolean};
    const cards: Open[] = [];
    let buttons = 0;
    for (const row of read.rows) {
        const text = row.text ?? '', current = cards.at(-1);
        if (/room-card/.test(attr(row, 'class') ?? '') && !(current && current.text.includes(text))) {
            if (current) current.complete = true;
            cards.push({text, heads: [], label: null, buttons: 0, firstButton: buttons, elements: [text], complete: false});
            continue;
        }
        if (!current) continue;
        current.elements.push(text);
        if (row.tag === 'button' && attr(row, 'data-testid') === 'rate-button') { current.buttons++; current.label ??= text.trim(); buttons++; }
        if (/^h[1-6]$/.test(row.tag ?? '') || attr(row, 'role') === 'heading') current.heads.push(text);
    }
    const last = cards.at(-1);
    if (last && read.complete && read.limit === null) last.complete = true;
    const skip = new Set([normalizeText(hotel), 'select a room and rate']);
    return cards.map(card => {
        const own = card.heads.filter(text => text && !skip.has(normalizeText(text)));
        const name = own.length && new Set(own.map(normalizeText)).size === 1 && counts.get(normalizeText(own[0]!)) === 1 ? own[0]! : null;
        const bounded = boundedRoomRows(card.elements);
        return {name, label: card.label, buttons: card.buttons, firstButton: card.firstButton, rows: bounded.rows, omitted: bounded.omitted + (card.complete ? 0 : 1)};
    });
}
/** The `index`-th element of `selector` as a node handle, only when it still is the element `same`
 * describes. Handles are issued for the prefix up to it only (operation-wide handle budget). */
async function nodeAt(b: MarriottBrowser, document: DocumentHandle, selector: string, index: number, same: (row: Row) => boolean, attributeNames: string[] = []): Promise<NodeHandle | null> {
    if (index < 0 || index >= 200) return null;
    const read = await b.call('dom.read', {document, selector, fields: ['text', 'attributes', 'node'], attributeNames, limit: index + 1, maxTextPerRow: 40});
    const row = read.rows[index];
    return row?.node && same(row) ? row.node as NodeHandle : null;
}
const rateButtonNode = (b: MarriottBrowser, document: DocumentHandle, index: number) => nodeAt(b, document, `${roomRoot} ${rateButton}`, index, row => ['View Rates', 'Hide Rates'].includes(row.text?.trim() ?? ''));
/** The tax checkbox by position (attributes only: `checked` is the attribute, never the live property). */
interface Box {index: number; checked: boolean; key: string}
const boxAttributes = ['id', 'name', 'data-testid', 'aria-label', 'checked', 'aria-checked'];
async function roomControls(b: MarriottBrowser, document: DocumentHandle): Promise<{taxes: Box | null | 'ambiguous'}> {
    const boxes = await b.call('dom.read', {document, selector: 'input[type="checkbox"]', fields: ['attributes'], attributeNames: boxAttributes, limit: 200});
    const labels = await b.call('dom.read', {document, selector: 'label[for]', fields: ['text', 'attributes'], attributeNames: ['for'], limit: 200, maxTextPerRow: 120});
    const labelled = (row: Row, pattern: RegExp) => pattern.test(attr(row, 'aria-label') ?? '') || labels.rows.some(label => attr(label, 'for') === attr(row, 'id') && pattern.test(label.text?.trim() ?? ''));
    const one = (test: (row: Row) => boolean): Box | null | 'ambiguous' => {
        const found = boxes.rows.flatMap((row, index) => test(row) ? [{row, index}] : []);
        if (found.length !== 1) return found.length ? 'ambiguous' : null;
        const {row, index} = found[0]!;
        return {index, checked: attr(row, 'checked') !== undefined || attr(row, 'aria-checked') === 'true', key: JSON.stringify([attr(row, 'id'), attr(row, 'name'), attr(row, 'data-testid')])};
    };
    return {taxes: one(row => attr(row, 'data-testid') === 'showFullPrice' || labelled(row, /^show with taxes and fees$/i))};
}
const boxNode = (b: MarriottBrowser, document: DocumentHandle, box: Box) => nodeAt(b, document, 'input[type="checkbox"]', box.index, row => JSON.stringify([attr(row, 'id'), attr(row, 'name'), attr(row, 'data-testid')]) === box.key, boxAttributes);
async function stable<T>(b: MarriottBrowser, until: number, read: () => Promise<T>, key: (value: T) => string | null): Promise<T | null> {
    let previous: string | null = null;
    while (Date.now() < until) {
        const value = await read(), current = key(value);
        if (current !== null && current === previous) return value;
        previous = current;
        await b.pause(Math.min(b.timing.pollMs, Math.max(1, until - Date.now())));
    }
    return null;
}
const click = async (b: MarriottBrowser, document: DocumentHandle, node: NodeHandle) => {
    try { await b.call('dom.click', {document, node, actionId: actionId()}); return 'clicked' as const; }
    catch (error) { quiet(error); if (error instanceof ConnectorError && ['node-replaced', 'stale-handle'].includes(error.code)) return 'replaced' as const; if (error instanceof ConnectorError && error.code === 'effect-unknown') return 'clicked' as const; throw error; }
};
/** After a click: the same card (position and name) read until its rows are stable and `accept` them. */
async function settleCard(b: MarriottBrowser, document: DocumentHandle, hotel: string, index: number, name: string | null, end: number, accept: (rows: string[]) => boolean): Promise<{change: 'changed' | 'unchanged' | 'unstable'; card: RoomCardView} | 'room-replaced'> {
    const observeMs = Math.min(b.timing.expandMs, end - Date.now() - 1500);
    if (observeMs < Math.min(1000, b.timing.expandMs)) throw new ConnectorError('timeout');
    const until = Date.now() + observeMs;
    let previous: string | null = null, last: RoomCardView | undefined;
    while (Date.now() < until) {
        const card = (await readRooms(b, document, hotel))[index];
        if (!card || card.name !== name) return 'room-replaced';
        const key = JSON.stringify([card.rows, card.omitted]);
        if (key === previous && card.rows.length > 0 && accept(card.rows)) return {change: 'changed', card};
        previous = key; last = card;
        await b.pause(Math.min(b.timing.pollMs, Math.max(1, until - Date.now())));
    }
    return last ? {change: accept(last.rows) ? 'unstable' : 'unchanged', card: last} : 'room-replaced';
}
type RoomStep = {reason: Exclude<MarriottRatesPart['reason'], 'rates-unparsed'>; room: null} | {reason: 'rates-unparsed' | 'expand-unverified'; room: MarriottRoomEvidence};
/** The tax statement inside the opened rates (after "Hide Rates"; the headline preface may carry it too). */
const fees = (rows: string[]) => { const at = rows.indexOf('Hide Rates'); return at >= 0 && rows.slice(at + 1).includes(marriottRoomFeeStatement); };
/** The first room card with a View Rates button and rows: one View Rates click, its changed stable rows.
 * Taxes and fees are proven by the rows; only when they are not shown is the tax checkbox clicked once
 * (and the card reopened once when that collapsed it). */
export async function marriottRoomRates(b: MarriottBrowser, document: DocumentHandle, hotel: string, end: number): Promise<RoomStep> {
    const stop = (reason: Exclude<MarriottRatesPart['reason'], 'rates-unparsed'>): RoomStep => ({reason, room: null});
    let stage: 'ready' | 'taxes' | 'expand' = 'ready';
    try {
        const pick = (cards: RoomCardView[]) => { const index = cards.findIndex(card => card.buttons === 1 && card.label === 'View Rates' && card.rows.length > 0); return index < 0 ? null : {index, card: cards[index]!}; };
        // The room list may render after the document: the first expandable card, read identically twice.
        const ready = await stable(b, Math.min(end - 1500, Date.now() + 6000), () => readRooms(b, document, hotel), cards => { const p = pick(cards); return p ? JSON.stringify([p.index, p.card]) : null; });
        const chosen = ready && pick(ready);
        if (!chosen) return stop('room-missing');
        const {index, card} = chosen, initial = JSON.stringify(card.rows);
        stage = 'expand';
        const node = await rateButtonNode(b, document, card.firstButton);
        if (!node || await click(b, document, node) === 'replaced') return stop(node ? 'room-replaced' : 'room-missing');
        let expanded = await settleCard(b, document, hotel, index, card.name, end, rows => JSON.stringify(rows) !== initial && rows.includes('Hide Rates'));
        if (expanded === 'room-replaced') return stop('room-replaced');
        if (expanded.change === 'changed' && !fees(expanded.card.rows)) {
            stage = 'taxes';
            const taxes = (await roomControls(b, document)).taxes;
            const taxesNode = taxes === null || taxes === 'ambiguous' ? null : await boxNode(b, document, taxes);
            if (!taxesNode) return stop('controls-unverified');
            if (await click(b, document, taxesNode) === 'replaced') return stop('tax-toggle-unverified');
            const before = JSON.stringify(expanded.card.rows);
            let shown = await settleCard(b, document, hotel, index, card.name, end, rows => JSON.stringify(rows) !== before && (fees(rows) || rows.includes('View Rates')));
            if (shown !== 'room-replaced' && shown.change === 'changed' && !fees(shown.card.rows)) {
                // The toggle collapsed the card: reopen it once.
                const again = await rateButtonNode(b, document, card.firstButton);
                if (!again || await click(b, document, again) === 'replaced') return stop('room-replaced');
                shown = await settleCard(b, document, hotel, index, card.name, end, rows => fees(rows) && rows.includes('Hide Rates'));
            }
            if (shown === 'room-replaced') return stop('room-replaced');
            if (!fees(shown.card.rows)) return stop('tax-toggle-unverified');
            expanded = shown;
        }
        const room: MarriottRoomEvidence = {name: card.name, taxes: 'shown', year: 'cash-search', change: expanded.change, rows: expanded.card.rows, omitted: expanded.card.omitted, observedAt: Date.now()};
        return {reason: expanded.change === 'changed' && fees(room.rows) ? 'rates-unparsed' : 'expand-unverified', room};
    } catch (error) {
        quiet(error);
        if (error instanceof ConnectorError && error.code === 'timeout') return stop(stage === 'ready' ? 'reader-pending' : stage === 'taxes' ? 'tax-toggle-unverified' : 'expand-unverified');
        return stop('context-changed');
    }
}
/** After the cash room step on the same tab: the same room URL with useRewardsPoints=true (one
 * tab.navigate), then one new room document whose own URL proves the stay in points mode, and one
 * named reward card (the cash room's, else the first named one). */
export async function marriottRoomPoints(b: MarriottBrowser, landing: Landing, q: MarriottPublicQuery, hotel: string, code: string, cash: {name: string | null; rows: string[] | null}, end: number): Promise<MarriottRoomPointsPart> {
    const stop = unverifiedMarriottRoomPoints;
    let stage: 'mode' | 'read' = 'mode', document = landing.document;
    try {
        try { await b.call('tab.navigate', {tab: landing.tab, route: 'marriott.rooms', href: marriottRoomsUrl(q, code, true), actionId: actionId()}); }
        catch (error) { quiet(error); if (!(error instanceof ConnectorError) || error.code !== 'effect-unknown') return stop('points-actuation-unverified'); }
        let state;
        try { state = await b.ready(landing.tab, Math.min(end, Date.now() + b.timing.settleMs), landing.document, roomsRead); }
        catch (error) { quiet(error); return stop('landing-unverified'); }
        if (state.route === null) return stop('foreign-landing');
        if (state.route !== 'marriott.rooms') return stop('landing-unverified');
        document = state.document!;
        const proof = await roomStay(b, document, q, code);
        if (!proof.stay) return stop('header-mismatch');
        if (!proof.points) return stop('points-mode-unverified');
        stage = 'read';
        const cards = await stable(b, Math.min(end - 1500, Date.now() + 6000), () => readRooms(b, document, hotel), value => value.some(card => card.name !== null) ? JSON.stringify(value) : null);
        if (!cards) return stop('room-missing');
        const named = cards.map((card, index) => ({card, index})).filter(({card}) => card.name !== null && card.buttons === 1);
        const preferred = cash.name === null ? undefined : named.find(({card}) => normalizeText(card.name!) === normalizeText(cash.name!));
        const chosen = preferred ?? named[0];
        if (!chosen) return stop('room-missing');
        const match = preferred ? 'cash-room' as const : 'other-room' as const;
        const open = chosen.card.label === 'Hide Rates' ? 'already-open' as const : chosen.card.label === 'View Rates' ? 'expanded' as const : null;
        if (open === null) return stop('room-missing');
        const cashKey = cash.rows === null || match !== 'cash-room' ? null : JSON.stringify(cash.rows), initial = JSON.stringify(chosen.card.rows);
        const expandedRows = (rows: string[]) => { const i = rows.indexOf('Hide Rates'); return i >= 0 && rows.lastIndexOf('Hide Rates') === i && rows.at(-1) === 'Select' && rows.slice(i + 1).some(row => row !== 'Select'); };
        const fresh = (rows: string[]) => expandedRows(rows) && JSON.stringify(rows) !== cashKey && (open === 'already-open' || JSON.stringify(rows) !== initial);
        if (open === 'expanded') {
            const node = await rateButtonNode(b, document, chosen.card.firstButton);
            if (!node || await click(b, document, node) === 'replaced') return stop('room-replaced');
        }
        const read = await settleCard(b, document, hotel, chosen.index, chosen.card.name, end, fresh);
        if (read === 'room-replaced') return stop('room-replaced');
        const room = {name: chosen.card.name!, match, mode: 'points-checked' as const, open, change: read.change, rows: read.card.rows, omitted: read.card.omitted, observedAt: Date.now()};
        return {status: 'unverified', reason: read.change === 'changed' ? 'points-unparsed' : 'expand-unverified', room};
    } catch (error) {
        quiet(error);
        if (error instanceof ConnectorError && error.code === 'timeout') return stop(stage === 'read' ? 'expand-unverified' : 'timeout');
        return stop('context-changed');
    }
}
