import type {Results} from '../../../../browser-extension/src/hotel/connector/contract.js';
import {unverifiedMarriottRates, unverifiedMarriottRoomPoints, type MarriottRatesPart, type MarriottRoomEvidence, type MarriottRoomPointsPart, type marriottRateLandingPaths} from '../../../../browser-extension/src/hotel/providers/marriott/protocol.js';
import type {MarriottPublicQuery} from '../../../../browser-extension/src/hotel/providers/marriott/query.js';
import {ConnectorError} from '../../connector/client.js';
import {pageStepMs} from '../../connector/page-budget.js';
import {debugEvent} from '../../connector/debug-log.js';
import {randomHex} from '../../../../browser-extension/src/hotel/connector/transport/wire.js';
import {actionId, MarriottBudgetStop, normalizeText, type DocumentHandle, type MarriottBrowser, type NodeHandle, type TabHandle, type TabState} from './connector-browser.js';
import {boundedRoomRows} from './connector-rows.js';
import {marriottCardCancellationPrefix, marriottCardDescriptionPrefix, marriottCardFlexible, marriottCardOfferPrefix, marriottCardRatePrefix, marriottCardSummaryPrefix, marriottCardTaxesChecked, marriottCardTaxesUnverified, marriottOfferStayPoints, marriottPointsCardMode, marriottRoomFeeStatement, marriottRestrictedRateTitle} from './room-offers.js';
import {cardText, rateCancellation, roomMode, roomStepSample, showTaxes, switchRoomMode} from './connector-room-modes.js';

/** Room rates over the generic `dom.read` / `dom.click` channel, reached through the search flow:
 * each property's detail opens its results card's own rates link (/search/availabilityCalendar.mi
 * ?propertyCode=…&isSearch=true…, absolute on www.marriott.com) in a new tab without a route; the
 * site carries the stay in its server-side search context (shared across tabs) and redirects to the
 * room-rates page, observed by the tab's href and route. The room URL /reservation/rateListMenu.mi
 * is never requested directly: live 2026-10-19 it redirected to /reservation/expiredSession.mi
 * ("Oops, Your Session Timed Out.") and the next search's results then read "0 - 0 of 0 Results".
 * Any landing on expiredSession.mi marks `reached.expired`; the caller then stops all detail work.
 *
 * Room side (NOT yet sampled live under the current layout; the shapes are the 0.3 observations the
 * room parsers and fixtures were built from, and every one is a checked guess that fails per hotel):
 * room cards are `[class*="room-card"]` holding one `button[data-testid="rate-button"]` (View Rates /
 * Hide Rates) and an h1–h6 room name; the stay is proven by the room page's own URL (propertyCode,
 * fromDate, toDate, numAdultsPerRoom, roomCount, useRewardsPoints), else, when the URL carries no
 * dates, by the page's stay text; taxes and fees are proven by the card text ("Taxes and all fees
 * included"), not by a checkbox state, because `dom.read` exports attributes only (a React-controlled
 * `checked` property is not visible). On the live RateCardV2 layout the room page's own controls
 * (connector-room-modes.ts) check "Show with taxes and fees" (proven by the page), read each
 * normalized rate's Rate Details cancellation, and switch the page to and from the site's points
 * mode (header Edit, "Use Points/Awards", Update) for the separate points step. */
type Row = Results<'dom.read'>['rows'][number];
type Landing = {tab: TabHandle; document: DocumentHandle};
/** Cancellation and a local budget stop always unwind; other refusals become a reader reason. */
const quiet = (error: unknown) => { if (error instanceof MarriottBudgetStop || error instanceof ConnectorError && ['cancelled'].includes(error.code)) throw error; };
const attr = (row: Row, name: string) => row.attributes?.find(a => a.name === name)?.value;

const pathClass = (route: string | null): typeof marriottRateLandingPaths[number] => route === 'marriott.rooms' ? 'reservation' : route === 'marriott.availability-calendar' ? 'availability-calendar' : route === 'marriott.search' ? 'search-results' : route === 'marriott.login' ? 'sign-in' : 'other';
/** Marriott's session-timeout page (live 2026-10-19), by path. */
export const marriottExpiredSessionPath = '/reservation/expiredSession.mi';
export const sessionExpired = (href: string | null | undefined): boolean => { try { return !!href && new URL(href).pathname === marriottExpiredSessionPath; } catch { return false; } };

/** `link`: the results card's own rates link (absolute), null when the card carried none. */
export interface RateProperty {name: string; propertyCode: string; amount: number; link: string | null}
/** Where a detail got to: its tab (as soon as it exists), its last known document, the verified room
 * page, and whether any landing was Marriott's expired-session page. */
export interface DetailReach {tab: TabHandle | null; document: DocumentHandle | null; landing: Landing | null; expired: boolean}
/** `deadline`: the detail's absolute end; a needed switch back to cash gets its own page step within it.
 * (Points cannot be read first on such a page: the protocol orders the points read after the cash read.) */
export interface LandingOptions {deadline?: number}
/** The tab's redirect chain from the card link, by observation: the room page (a rooms document read
 * identically twice) or another registered end page (sign-in, results, home: complete, twice), the
 * expired-session page (at once, even while loading), else the last state when the window ends (the
 * availability calendar or an unregistered page, for classification and the detail-view sample). */
async function follow(b: MarriottBrowser, tab: TabHandle, until: number, reached: DetailReach): Promise<TabState | null> {
    let candidate: string | null = null, last: TabState | null = null;
    try {
        while (Date.now() < until) {
            const state = await b.call('tab.state', {tab});
            last = state;
            if (state.document) reached.document = state.document as DocumentHandle;
            if (sessionExpired(state.href)) { reached.expired = true; return state; }
            // The room page, or a registered page that is no step of the card link's chain (sign-in, results, home).
            const end = state.route === 'marriott.rooms' ? state.ready === 'interactive' || state.ready === 'complete' : ['marriott.login', 'marriott.search', 'marriott.home'].includes(state.route ?? '') && state.ready === 'complete';
            const key = end && state.document ? state.document.id : null;
            if (key !== null && key === candidate) return state;
            candidate = key;
            await b.pause(Math.min(b.timing.pollMs, Math.max(1, until - Date.now())));
        }
    } catch (error) { quiet(error); if (!(error instanceof ConnectorError) || error.code !== 'timeout') throw error; }
    return last;
}
/** One new tab on the card's own rates link, its landing followed, then the room step on the room
 * page only. `owned` learns the tab before any wait, so a failed landing still leaves it to cleanup. */
export async function marriottRateLanding(b: MarriottBrowser, property: RateProperty, q: MarriottPublicQuery, end: number, reached: DetailReach, owned: (tab: TabHandle) => void, seen: Set<string> = new Set(), options: LandingOptions = {}): Promise<MarriottRatesPart> {
    try {
        if (!property.link) return unverifiedMarriottRates('link-not-found');
        try {
            const created = await b.call('tab.create', {href: property.link, intentId: randomHex()});
            reached.tab = created.tab as TabHandle; owned(reached.tab);
        } catch (error) {
            quiet(error);
            return unverifiedMarriottRates('navigation-unverified');
        }
        const state = await follow(b, reached.tab, Math.min(end, Date.now() + b.timing.settleMs), reached);
        debugEvent('rates-landing', {source: 'marriott', route: state?.route ?? null, ready: state?.ready ?? null, href: state?.href ?? null, document: !!state?.document, expired: reached.expired});
        if (reached.expired) return unverifiedMarriottRates('foreign-landing');
        if (!state || !state.document) return unverifiedMarriottRates('landing-unverified');
        // An unregistered www.marriott.com page: the caller's detail-view sampler reads it (route-null document in `reached`).
        if (state.route === null) return unverifiedMarriottRates('landing-unverified');
        const landing = {pathClass: pathClass(state.route)};
        if (state.route === 'marriott.login') return {status: 'unverified', reason: 'sign-in-landing', landing};
        if (state.route !== 'marriott.rooms') return {status: 'unverified', reason: 'reader-pending', landing};
        const document = state.document as DocumentHandle;
        // The room list renders seconds after the header (live 2026-10-19): wait for it before any proof or read.
        await roomsRendered(b, document, Math.min(end - roomReadReserveMs, Date.now() + pageStepMs));
        const proof = await roomStay(b, document, q, property.propertyCode, property.name);
        if (!proof.stay) return {status: 'unverified', reason: 'header-mismatch', landing};
        const v2 = (await b.call('dom.read', {document, selector: cardV2, fields: ['count']})).total > 0;
        if (proof.points || v2 && await roomMode(b, document) === 'points') {
            // The site's search context is in points mode (session-side, an earlier hotel's points step).
            if (!v2) return {status: 'unverified', reason: 'points-mode-active', landing};
            // Back to cash in its own page step (a fresh page load): live 2026-10-20 the switch inside the
            // landing's page step ran out of time on 4 of 11 hotels (the reloaded list not yet rendered).
            const stepEnd = Math.min(options.deadline ?? end, Date.now() + pageStepMs);
            b.stepEnd = stepEnd;
            return await marriottCashAfterPoints(b, {tab: reached.tab, document}, q, property, stepEnd, reached, seen);
        }
        return await cashRoomStep(b, {tab: reached.tab, document}, end, reached, seen, landing, v2, property.name);
    } catch (error) {
        quiet(error);
        return unverifiedMarriottRates('context-changed');
    }
}
/** The room page in points mode back to the site's cash mode (its own page step `end`), the stay proven
 * again, then the cash room step. */
async function marriottCashAfterPoints(b: MarriottBrowser, at: Landing, q: MarriottPublicQuery, property: Pick<RateProperty, 'name' | 'propertyCode'>, end: number, reached: DetailReach, seen: Set<string>): Promise<MarriottRatesPart> {
    const landing = {pathClass: 'reservation' as const};
    try {
        const back = await switchRoomMode(b, at.tab, at.document, 'cash', end - roomReadReserveMs, seen);
        if ('reason' in back && back.expired) { reached.expired = true; return unverifiedMarriottRates('foreign-landing'); }
        if ('reason' in back) return {status: 'unverified', reason: 'points-mode-active', landing};
        if (!(await roomStay(b, back.document, q, property.propertyCode, property.name)).stay) return {status: 'unverified', reason: 'header-mismatch', landing};
        return await cashRoomStep(b, {tab: at.tab, document: back.document}, end, reached, seen, landing, true, property.name);
    } catch (error) {
        quiet(error);
        return unverifiedMarriottRates('context-changed');
    }
}
/** The cash room step on a proven cash room page: taxes shown (RateCardV2), then the room card read. */
async function cashRoomStep(b: MarriottBrowser, at: Landing, end: number, reached: DetailReach, seen: Set<string>, landing: {pathClass: typeof marriottRateLandingPaths[number]}, v2: boolean, hotel: string): Promise<MarriottRatesPart> {
    let document = at.document;
    try {
        let taxes = false;
        if (v2) {
            // "Show with taxes and fees" once per room page, proven by the page, before any rate is read.
            const shown = await showTaxes(b, at.tab, document, Math.min(end - roomReadReserveMs, Date.now() + 5000));
            if (shown.stage === 'expired') { reached.expired = true; return unverifiedMarriottRates('foreign-landing'); }
            document = shown.document; taxes = shown.checked;
            if (!taxes) await roomStepSample(b, document, 'taxes-' + shown.stage, seen);
        }
        reached.landing = {tab: at.tab, document};
        // Live 2026-10-19 layout (RateCardV2 cards), else the 0.3 room cards.
        const step = v2 ? await marriottRoomCards(b, document, end, taxes, seen) : await marriottRoomRates(b, document, hotel, end);
        if (step.reason === 'context-changed') return unverifiedMarriottRates('context-changed');
        return {status: 'unverified', reason: step.reason, landing, ...(step.room ? {room: step.room} : {})} as MarriottRatesPart;
    } catch (error) {
        quiet(error);
        return unverifiedMarriottRates('context-changed');
    }
}
/** The room step after the list rendered: card choice, one View Rates click and its settling. */
const roomReadReserveMs = 8000;
/** Rendered room content: a room card, or a money amount or points figure in the rate list. */
const renderedRoots = '[data-testid="RateCardV2"], div.room-container, [class*="room-card"], [data-testid="ratelist"]';
const renderedText = /\d[\d,]*(?:\.\d{2})?\s?USD\b|\$\s?\d|\b\d[\d,]* Points\b/i;
/** Polls (about 1 s apart) until the room list shows rendered room or rate content, or `until`; it
 * never fails the detail: an unrendered list is then read as it is (and sampled when it misses). */
export async function roomsRendered(b: MarriottBrowser, document: DocumentHandle, until: number): Promise<boolean> {
    const began = Date.now();
    let polls = 0;
    try {
        while (true) {
            polls++;
            const read = await b.call('dom.read', {document, selector: renderedRoots, fields: ['text'], limit: 20, maxTextPerRow: 400});
            if (read.rows.some(row => renderedText.test((row.text ?? '').replace(/\u200c/g, '')))) { debugEvent('rooms-rendered', {source: 'marriott', rendered: true, polls, ms: Date.now() - began}); return true; }
            if (Date.now() + b.timing.hintPollMs >= until) break;
            await b.pause(b.timing.hintPollMs);
        }
    } catch (error) { quiet(error); if (!(error instanceof ConnectorError) || !['timeout', 'document-changed', 'stale-handle'].includes(error.code)) throw error; }
    debugEvent('rooms-rendered', {source: 'marriott', rendered: false, polls, ms: Date.now() - began});
    return false;
}
const isoDate = (v: string | undefined) => v && /^\d\d\/\d\d\/\d{4}$/.test(v) ? `${v.slice(6)}-${v.slice(0, 2)}-${v.slice(3, 5)}` : v;
const weekdays = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'], monthKeys = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
/** The room header's stay (live 2026-10-19: "STAY DATES (2 NIGHTS) Wed, Nov 04Fri, Nov 06", no year,
 * the two dates concatenated): nights, then weekday, month and day of check-in and check-out. */
const stayDates = /stay dates\s*\((\d{1,2}) nights?\)\s*(sun|mon|tue|wed|thu|fri|sat),\s*(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\s+(\d{1,2})\s*(sun|mon|tue|wed|thu|fri|sat),\s*(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\s+(\d{1,2})(?![0-9])/;
/** The header's occupancy ("1 Room, 2 Guests"). */
const occupancy = /^(\d{1,2}) rooms?, (\d{1,2}) guests?$/;
/** A yearless header date against a requested ISO date: month, day and weekday (the year is the request's). */
const sameDay = (iso: string, weekday: string, month: string, day: string) => {
    const date = new Date(iso + 'T00:00:00Z');
    return monthKeys.indexOf(month) === date.getUTCMonth() && Number(day) === date.getUTCDate() && weekdays.indexOf(weekday) === date.getUTCDay();
};
const nightsOf = (q: MarriottPublicQuery) => Math.round((Date.parse(q.checkOut + 'T00:00:00Z') - Date.parse(q.checkIn + 'T00:00:00Z')) / 86400000);
/** Elements that may name the property on the room page (none seen live yet). */
const identitySelector = '[class*="hotel-name" i], [class*="property-name" i], [data-testid*="hotel-name" i], [data-testid*="property-name" i]';
/** The room page's stay: its own URL (url.observe current-document) when it carries the dates —
 * the property and the requested stay, and whether it is the site's points mode. Otherwise (live
 * 2026-10-19: the search-flow room URL carries no query keys) the page's own header: every stay-dates
 * header must match the requested dates (month, day, weekday; year from the request) and nights, and
 * an occupancy row must read 1 room and the requested guests. The hotel is the page's own property
 * name when the page shows one (it must then be this property's); otherwise the card link this tab
 * opened (its propertyCode) is the identity. */
export async function roomStay(b: MarriottBrowser, document: DocumentHandle, q: MarriottPublicQuery, code: string, hotel: string): Promise<{stay: boolean; points: boolean}> {
    const observed = await b.call('url.observe', {document, source: 'current-document'});
    const one = (key: string) => { const values = observed.public.filter(cell => cell.key === key); return values.length === 1 ? values[0]!.value : undefined; };
    const rooms = one('roomCount'), children = one('childrenCount'), propertyCode = one('propertyCode');
    const points = one('useRewardsPoints') === 'true';
    if (observed.route !== 'marriott.rooms' || propertyCode !== undefined && propertyCode.toUpperCase() !== code.toUpperCase() || rooms !== undefined && rooms !== '1' || children !== undefined && children !== '0') return {stay: false, points};
    if (one('fromDate') !== undefined || one('toDate') !== undefined)
        return {stay: propertyCode !== undefined && isoDate(one('fromDate')) === q.checkIn && isoDate(one('toDate')) === q.checkOut && one('numAdultsPerRoom') === String(q.adults), points};
    const read = await b.call('dom.read', {document, selector: 'button, header span', fields: ['text'], limit: 200, maxTextPerRow: 240});
    const texts = read.rows.map(row => normalizeText(row.text ?? '').replace(/‌/g, '').trim());
    const headers = texts.flatMap(text => { const m = stayDates.exec(text); return m ? [m] : []; });
    const dates = headers.length > 0 && headers.every(m => Number(m[1]) === nightsOf(q) && sameDay(q.checkIn, m[2]!, m[3]!, m[4]!) && sameDay(q.checkOut, m[5]!, m[6]!, m[7]!));
    const guests = texts.flatMap(text => { const m = occupancy.exec(text); return m ? [m] : []; });
    const occupied = guests.length > 0 && guests.every(m => m[1] === '1' && Number(m[2]) === q.adults);
    const names = (await b.call('dom.read', {document, selector: identitySelector, fields: ['text'], limit: 20, maxTextPerRow: 240})).rows.map(row => normalizeText(row.text ?? '')).filter(Boolean);
    const identity = names.length === 0 ? 'link' : names.includes(normalizeText(hotel)) ? 'page' : 'mismatch';
    debugEvent('rates-stay', {source: 'marriott', proof: 'header', headers: headers.length, dates, occupancy: guests.length, occupied, identity});
    return {stay: dates && occupied && identity !== 'mismatch', points};
}

// ---- Room page reads (dom.read) ----
/** Room card roots: the 0.3 `room-card` and the live 2026-10-19 `div.room-container` (with `span.room-name`). */
const roomRoots = ['[class*="room-card"]', 'div.room-container', '[data-testid="RateCardV2"]'], rateButton = 'button[data-testid="rate-button"]';
const roomClass = /room-card|(?:^|\s)room-container(?:\s|$)/;
/** Card elements in document order; graphics carry no text rows. */
const cardRows = roomRoots.flatMap(root => [root, `${root} *:not(svg):not(path):not(g):not(use):not(img):not(picture):not(source)`]).join(', ');
const rateButtons = roomRoots.map(root => `${root} ${rateButton}`).join(', ');
const roomHeads = 'h1,h2,h3,h4,h5,h6,[role="heading"],span.room-name';
interface RoomCardView {name: string | null; label: string | null; buttons: number; firstButton: number; rows: string[]; omitted: number}
/** The room cards of one dom.read prefix (≤ 200 elements in document order). A `[class*="room-card"]`
 * element starts a card unless its text lies inside the current card's (a nested wrapper). A card is
 * complete only when the next card started inside the read or the read was complete; an incomplete
 * card counts one omitted row, so it can never parse. `name` only for a single heading of the card
 * that is unique on the page (and neither the hotel name nor "Select a Room and Rate"). */
async function readRooms(b: MarriottBrowser, document: DocumentHandle, hotel: string): Promise<RoomCardView[]> {
    const heads = await b.call('dom.read', {document, selector: roomHeads, fields: ['text'], limit: 200, maxTextPerRow: 240});
    const counts = new Map<string, number>();
    for (const row of heads.rows) if (row.text) counts.set(normalizeText(row.text), (counts.get(normalizeText(row.text)) ?? 0) + 1);
    const read = await b.call('dom.read', {document, selector: cardRows, fields: ['text', 'tag', 'attributes'], attributeNames: ['class', 'data-testid', 'role'], limit: 200, maxTextPerRow: 2000});
    type Open = {text: string; heads: string[]; label: string | null; buttons: number; firstButton: number; elements: string[]; complete: boolean};
    const cards: Open[] = [];
    let buttons = 0;
    for (const row of read.rows) {
        const text = row.text ?? '', current = cards.at(-1);
        if ((roomClass.test(attr(row, 'class') ?? '') || attr(row, 'data-testid') === 'RateCardV2') && !(current && current.text.includes(text))) {
            if (current) current.complete = true;
            cards.push({text, heads: [], label: null, buttons: 0, firstButton: buttons, elements: [text], complete: false});
            continue;
        }
        if (!current) continue;
        current.elements.push(text);
        if (row.tag === 'button' && attr(row, 'data-testid') === 'rate-button') { current.buttons++; current.label ??= text.trim(); buttons++; }
        if (/^h[1-6]$/.test(row.tag ?? '') || attr(row, 'role') === 'heading' || row.tag === 'span' && /(?:^|\s)room-name(?:\s|$)/.test(attr(row, 'class') ?? '')) current.heads.push(text);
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
const rateButtonNode = (b: MarriottBrowser, document: DocumentHandle, index: number) => nodeAt(b, document, rateButtons, index, row => ['View Rates', 'Hide Rates'].includes(row.text?.trim() ?? ''));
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

// ---- Live 2026-10-19 room cards ----
/** Room cards ([data-testid="RateCardV2"], live 2026-10-19 room-view samples): an h3.room-name, the
 * collapsed summary ("Rates from", div.price "289USD Avg / Night", a taxes-label "Includes 30 USD
 * Destination Fee", "579 Total Per Room") and button[data-testid="rate-button"] View Rates. View Rates
 * re-renders the card (React) and lists its rates as li.rate__slide: a heading title, optional
 * "MOST POPULAR", optional p.rate-description, a taxes-label, span.rate-name (audience), div.price and
 * "N Total Per Room" (in the slide's own text), "Select". Rate titles are headings, so the card is
 * re-acquired by its h3.room-name only. */
const cardV2 = '[data-testid="RateCardV2"]';
/** Under the 512-character dom.read selector bound (rate titles: live h4.title-name; a rate's own
 * cancellation line: live 2026-10-20 div.taxes-fees-label "Free cancellation before or on Nov 02, 2026",
 * the same element class as the d-none "Taxes and all fees included" statement). */
const cardParts = [cardV2, `${cardV2} h3.room-name`, `${cardV2} button[data-testid="rate-button"]`, `${cardV2} .price`, `${cardV2} .taxes-label`, `${cardV2} li.rate__slide`, `${cardV2} li :is(h3,h4)`, `${cardV2} li .rate-name`, `${cardV2} li .rate-description`, `${cardV2} li .taxes-fees-label`, `${cardV2} li a[data-testid="rate-modal"]`].join(', ');
/** `modal`: the slide's Rate Details link, by its position among all of them (connector-room-modes.ts `rateModalLinks`).
 * `policy`: the slide's own visible cancellation line, when it shows one. */
interface V2Slide {clone: boolean; text: string; title: string | null; popular: boolean; description: string | null; fee: string | null; audience: string | null; price: string | null; modal: number | null; policy: string | null}
interface V2Card {text: string; name: string | null; names: number; button: string | null; buttons: number; firstButton: number; price: string | null; fee: string | null; slides: V2Slide[]}
const clean = (text: string | undefined) => (text ?? '').replace(/‌/g, '').replace(/\s+/g, ' ').trim();
async function readCardsV2(b: MarriottBrowser, document: DocumentHandle): Promise<{cards: V2Card[]; complete: boolean}> {
    const read = await b.call('dom.read', {document, selector: cardParts, fields: ['text', 'tag', 'attributes'], attributeNames: ['class', 'data-testid'], limit: 200, maxTextPerRow: 2000});
    const cards: V2Card[] = [];
    let buttons = 0, modals = 0;
    for (const row of read.rows) {
        const text = clean(row.text), cls = attr(row, 'class') ?? '', card = cards.at(-1), slide = card?.slides.at(-1);
        if (row.tag === 'a' && attr(row, 'data-testid') === 'rate-modal') { if (slide) slide.modal ??= modals; modals++; continue; }
        if (attr(row, 'data-testid') === 'RateCardV2') { cards.push({text, name: null, names: 0, button: null, buttons: 0, firstButton: buttons, price: null, fee: null, slides: []}); continue; }
        if (!card) continue;
        if (row.tag === 'li') { card.slides.push({clone: /clone/.test(cls), text, title: null, popular: /MOST POPULAR/.test(text), description: null, fee: null, audience: null, price: null, modal: null, policy: null}); continue; }
        if (row.tag === 'h3' && /(?:^|\s)room-name(?:\s|$)/.test(cls)) { card.name ??= text; card.names++; continue; }
        if (row.tag === 'button' && attr(row, 'data-testid') === 'rate-button') { card.button ??= text; card.buttons++; buttons++; continue; }
        const own = slide && slide.text.includes(text) ? slide : null;
        if (/^h[2-5]$/.test(row.tag ?? '') && own) own.title ??= text;
        else if (/(?:^|\s)rate-name(?:\s|$)/.test(cls) && own) own.audience ??= text;
        else if (/(?:^|\s)rate-description(?:\s|$)/.test(cls) && own) own.description ??= text;
        else if (/(?:^|\s)taxes-fees-label(?:\s|$)/.test(cls)) { if (own && row.visible !== false && /cancel|refund/i.test(text) && !cardText(text)) own.policy ??= text; }
        else if (/(?:^|\s)price(?:\s|$)/.test(cls)) { if (own) own.price ??= text; else card.price ??= text; }
        else if (/taxes-label/.test(cls)) { if (own) own.fee ??= text; else card.fee ??= text; }
    }
    return {cards, complete: read.complete && read.limit === null};
}
const totalOf = (text: string) => { const all = [...text.matchAll(/(?<![\d,.])(\d[\d,]*(?:\.\d{2})?) Total Per Room/g)]; return all.length === 1 ? `${all[0]![1]} Total Per Room` : null; };
/** The canonical rows of one card (room-offers.ts parseMarriottRoomCards); slides only when expanded. */
function cardV2Rows(card: V2Card, taxes: string, expanded: boolean, policies: ReadonlyMap<string, string> = new Map()): {rows: string[]; omitted: number} | null {
    // The summary is the card text before its View Rates / Hide Rates button.
    const summary = card.text.split(/(?:View|Hide) Rates/)[0]!;
    const total = totalOf(summary);
    if (!card.name || !card.price || !total || !card.button) return null;
    const head = [card.name, taxes, 'Rates from', card.price, ...card.fee ? [card.fee] : [], total, card.button];
    const fits = (rows: string[]) => rows.length <= 120 && rows.every(row => row.length > 0 && row.length <= 240) && new TextEncoder().encode(JSON.stringify(rows)).length <= 6144;
    if (!expanded) return fits(head) ? {rows: head, omitted: 0} : null;
    const seen = new Set<string>(), rows = [...head];
    for (const slide of card.slides) {
        if (slide.clone || seen.has(slide.text)) continue;
        seen.add(slide.text);
        const slideTotal = totalOf(slide.text);
        if (!slide.title || !slide.audience || !slide.price || !slideTotal || !/Select$/.test(slide.text)) return null;
        const policy = slide.policy ?? policies.get(slide.text);
        const segment = [marriottCardRatePrefix + slide.title, ...slide.popular ? ['Most Popular'] : [], ...slide.description ? [marriottCardDescriptionPrefix + slide.description.slice(0, 220)] : [], ...slide.fee ? [slide.fee] : [], slide.audience, slide.price, slideTotal, ...policy ? [marriottCardCancellationPrefix + policy] : [], 'Select'];
        if (!fits([...rows, ...segment])) break;
        rows.push(...segment);
    }
    return rows.length > head.length ? {rows, omitted: 0} : null;
}
/** The cancellation sentence (slide text → sentence) of each normalized rate that shows no cancellation
 * line of its own, from its own Rate Details dialog, while the step leaves time; a dialog that does not
 * open or close ends the reads (sampled). */
async function slidePolicies(b: MarriottBrowser, document: DocumentHandle, slides: V2Slide[], end: number, seen: Set<string>, wanted: (slide: V2Slide) => boolean): Promise<Map<string, string>> {
    const policies = new Map<string, string>(), done = new Set<string>();
    for (const slide of slides) {
        if (slide.clone || slide.policy || done.has(slide.text) || slide.modal === null || !slide.title || !wanted(slide)) continue;
        done.add(slide.text);
        if (Date.now() + 3000 > end - 1000) { debugEvent('rates-cancellation', {source: 'marriott', stage: 'no-time'}); break; }
        let read: Awaited<ReturnType<typeof rateCancellation>>;
        try { read = await rateCancellation(b, document, slide.modal, Math.min(end - 1000, Date.now() + 4000)); }
        catch (error) { quiet(error); debugEvent('rates-cancellation', {source: 'marriott', stage: 'error-' + (error instanceof ConnectorError ? error.code : 'other')}); break; }
        debugEvent('rates-cancellation', {source: 'marriott', stage: read.policy ? 'read' : read.stage, closed: read.closed});
        if (read.policy) policies.set(slide.text, read.policy);
        else await roomStepSample(b, document, 'cancellation-' + read.stage, seen);
        if (!read.closed) { await roomStepSample(b, document, 'cancellation-not-closed', seen); break; }
        if (!read.policy && read.stage !== 'policy-missing') break;
    }
    return policies;
}
/** The rates the cash reader normalizes (parseMarriottRoomCards): their dialogs only. */
const cashWanted = (slide: V2Slide) => ['Member Rate', 'Non-Member Rate'].includes(slide.audience ?? '') && marriottCardFlexible(slide.title ?? '', slide.description ?? '');
/** The first named card with a View Rates button and a from-price summary: one View Rates click, then
 * the same card (by its h3.room-name) polled up to 5 s until its rates render, read identically twice.
 * When they never do (or do not fit), the collapsed summary is the evidence (`expand-unverified`). */
export async function marriottRoomCards(b: MarriottBrowser, document: DocumentHandle, end: number, taxesChecked = false, seen: Set<string> = new Set()): Promise<RoomStep> {
    const stop = (reason: Exclude<MarriottRatesPart['reason'], 'rates-unparsed'>): RoomStep => ({reason, room: null});
    let stage: 'ready' | 'expand' = 'ready';
    try {
        const pick = (cards: V2Card[]) => { const names = cards.map(card => card.name); const index = cards.findIndex(card => card.name && card.names === 1 && names.filter(name => name === card.name).length === 1 && card.buttons === 1 && card.button === 'View Rates' && card.price); return index < 0 ? null : {index, card: cards[index]!}; };
        const ready = await stable(b, Math.min(end - 1500, Date.now() + 6000), async () => (await readCardsV2(b, document)).cards, cards => { const p = pick(cards); return p ? JSON.stringify([p.index, p.card]) : null; });
        const chosen = ready && pick(ready);
        if (!chosen) return stop('room-missing');
        const taxes = taxesChecked ? marriottCardTaxesChecked : marriottCardTaxesUnverified, name = chosen.card.name!;
        const collapsed = cardV2Rows(chosen.card, taxes, false);
        if (!collapsed) return stop('room-missing');
        const summary = (change: 'unchanged' | 'unstable'): RoomStep => ({reason: 'expand-unverified', room: {name, taxes: 'shown', year: 'cash-search', change, rows: collapsed.rows, omitted: 0, observedAt: Date.now()}});
        stage = 'expand';
        const node = await nodeAt(b, document, `${cardV2} button[data-testid="rate-button"]`, chosen.card.firstButton, row => clean(row.text) === 'View Rates');
        if (!node || await click(b, document, node) === 'replaced') return summary('unchanged');
        // Re-acquire by room name: the click re-renders the card.
        const until = Math.min(end - 1000, Date.now() + 5000);
        let previous: string | null = null;
        while (Date.now() < until) {
            const card = (await readCardsV2(b, document)).cards.find(value => value.name === name);
            const rows = card && card.button === 'Hide Rates' && card.slides.length ? cardV2Rows(card, taxes, true) : null;
            const key = rows ? JSON.stringify(rows.rows) : null;
            if (key !== null && key === previous) {
                // Each normalized rate's cancellation terms from its own Rate Details dialog, while the step leaves time.
                const policies = await slidePolicies(b, document, card!.slides, end, seen, cashWanted);
                const final = policies.size ? cardV2Rows(card!, taxes, true, policies) ?? rows! : rows!;
                return {reason: 'rates-unparsed', room: {name, taxes: 'shown', year: 'cash-search', change: 'changed', rows: final.rows, omitted: final.omitted, observedAt: Date.now()}};
            }
            previous = key;
            await b.pause(Math.min(b.timing.pollMs, Math.max(1, until - Date.now())));
        }
        return summary(previous === null ? 'unchanged' : 'unstable');
    } catch (error) {
        quiet(error);
        if (error instanceof ConnectorError && error.code === 'timeout') return stop(stage === 'ready' ? 'reader-pending' : 'expand-unverified');
        return stop('context-changed');
    }
}

// ---- Points (the site's own "Use Points/Awards" mode on the reached room page) ----
/** The points rows of one card (room-offers.ts parseMarriottPointsCards): its expanded rates' own text. */
function pointsRows(card: V2Card, policies: ReadonlyMap<string, string>): string[] | null {
    if (!card.name) return null;
    const summary = clean(card.text.split(/(?:View|Hide) Rates/)[0]!).slice(0, 220);
    const rows = [card.name, marriottPointsCardMode, ...summary ? [marriottCardSummaryPrefix + summary] : [], 'Hide Rates'];
    const fits = (list: string[]) => list.length <= 120 && list.every(row => row.length > 0 && row.length <= 240) && new TextEncoder().encode(JSON.stringify(list)).length <= 6144;
    const seen = new Set<string>();
    for (const slide of card.slides) {
        if (slide.clone || seen.has(slide.text) || !slide.title || !/Select$/.test(slide.text)) continue;
        seen.add(slide.text);
        const offer = pointsOffer(slide);
        if (!offer) continue;
        const policy = slide.policy ?? policies.get(slide.text);
        const segment = [marriottCardRatePrefix + slide.title.slice(0, 200), ...slide.popular ? ['Most Popular'] : [], ...slide.description ? [marriottCardDescriptionPrefix + slide.description.slice(0, 220)] : [], marriottCardOfferPrefix + offer, ...policy ? [marriottCardCancellationPrefix + policy] : [], 'Select'];
        if (!fits([...rows, ...segment])) break;
        rows.push(...segment);
    }
    return rows.at(-1) === 'Select' ? rows : null;
}
/** A rate's own text after its title, badge, description, cancellation line and fee label (live
 * 2026-10-20 points slides: "30 USD daily Destination Fee", a hotel fee, not a cash part of the reward),
 * without the trailing "Select". */
const pointsOffer = (slide: V2Slide) => {
    let text = slide.text.replace(/Select$/, '');
    for (const part of [slide.title, slide.popular ? 'MOST POPULAR' : null, slide.description, slide.policy, slide.fee]) if (part) text = text.replace(part, ' ');
    return clean(text).slice(0, 220) || null;
};
const pointsWanted = (slide: V2Slide) => marriottCardFlexible(slide.title ?? '', slide.description ?? '') && !marriottRestrictedRateTitle(slide.text) && marriottOfferStayPoints(pointsOffer(slide) ?? '') !== null;
/** The points step on the reached room page (its own page step): the site's own mode switch
 * (connector-room-modes.ts), the stay proven again on the points page, then one reward card — the cash
 * room's when shown (`cash-room`), else the first named one (`other-room`) — expanded once (View Rates)
 * and read identically twice, with each priced rate's Rate Details cancellation sentence. */
export async function marriottRoomPointsStep(b: MarriottBrowser, landing: Landing, q: MarriottPublicQuery, property: Pick<RateProperty, 'name' | 'propertyCode'>, cashName: string | null, end: number, reached: DetailReach, seen: Set<string>): Promise<MarriottRoomPointsPart> {
    try {
        // Only the live RateCardV2 layout has a points reader (the 0.3 room cards have none).
        if ((await b.call('dom.read', {document: landing.document, selector: cardV2, fields: ['count']})).total === 0) return unverifiedMarriottRoomPoints('points-control-unverified');
        const switched = await switchRoomMode(b, landing.tab, landing.document, 'points', end - roomReadReserveMs, seen);
        if ('reason' in switched) { if (switched.expired) reached.expired = true; return unverifiedMarriottRoomPoints(switched.reason); }
        const document = switched.document;
        reached.landing = {tab: landing.tab, document};
        if (!(await roomStay(b, document, q, property.propertyCode, property.name)).stay) return unverifiedMarriottRoomPoints('header-mismatch');
        const pick = (cards: V2Card[]) => {
            const names = cards.map(card => card.name), unique = (card: V2Card) => !!card.name && card.names === 1 && names.filter(name => name === card.name).length === 1 && card.buttons === 1;
            const index = cashName !== null && cards.findIndex(card => unique(card) && card.name === cashName) >= 0 ? cards.findIndex(card => unique(card) && card.name === cashName) : cards.findIndex(card => unique(card) && card.name !== cashName);
            return index < 0 ? null : {index, card: cards[index]!};
        };
        const ready = await stable(b, Math.min(end - 4000, Date.now() + 6000), async () => (await readCardsV2(b, document)).cards, cards => { const p = pick(cards); return p ? JSON.stringify([p.index, p.card]) : null; });
        const chosen = ready && pick(ready);
        if (!chosen) { await roomStepSample(b, document, 'points-room-missing', seen); return unverifiedMarriottRoomPoints('room-missing'); }
        const name = chosen.card.name!, match = name === cashName ? 'cash-room' as const : 'other-room' as const;
        let open: 'expanded' | 'already-open' = 'already-open', change: 'changed' | 'unchanged' | 'unstable' = 'unchanged';
        if (chosen.card.button === 'View Rates') {
            const node = await nodeAt(b, document, `${cardV2} button[data-testid="rate-button"]`, chosen.card.firstButton, row => clean(row.text) === 'View Rates');
            if (!node || await click(b, document, node) === 'replaced') return unverifiedMarriottRoomPoints('room-replaced');
            open = 'expanded';
        }
        const until = Math.min(end - 1000, Date.now() + 5000);
        let previous: string | null = null, last: V2Card | null = null;
        while (Date.now() < until) {
            const card = (await readCardsV2(b, document)).cards.find(value => value.name === name);
            if (!card) return unverifiedMarriottRoomPoints('room-replaced');
            const key = card.button === 'Hide Rates' && card.slides.length ? JSON.stringify([card.text, card.slides]) : null;
            if (key !== null && key === previous) { last = card; change = open === 'expanded' ? 'changed' : 'unchanged'; break; }
            previous = key;
            await b.pause(Math.min(b.timing.pollMs, Math.max(1, until - Date.now())));
        }
        if (!last) { await roomStepSample(b, document, 'points-expand-unverified', seen); return unverifiedMarriottRoomPoints('expand-unverified'); }
        const policies = await slidePolicies(b, document, last.slides, end, seen, pointsWanted);
        const rows = pointsRows(last, policies);
        if (!rows) { await roomStepSample(b, document, 'points-rows-unbuilt', seen); return unverifiedMarriottRoomPoints('expand-unverified'); }
        const room = {name, match, mode: 'points-checked' as const, open, change, rows, omitted: 0, observedAt: Date.now()};
        return change === 'changed' ? {status: 'unverified', reason: 'points-unparsed', room} : {status: 'unverified', reason: 'expand-unverified', room};
    } catch (error) {
        quiet(error);
        return unverifiedMarriottRoomPoints(error instanceof ConnectorError && error.code === 'timeout' ? 'timeout' : 'context-changed');
    }
}
