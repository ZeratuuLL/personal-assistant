import type {Results} from '../../connector/compat/legacy-contract.js';
import type {MarriottPublicQuery} from './site.js';
import {ConnectorError} from '../../connector/client.js';
import {actionId, normalizeText, notMember, type DocumentHandle, type MarriottBrowser, type NodeHandle} from './connector-browser.js';
import {cardText, rateModalLinks} from './connector-room-modes.js';

/** The room-rates page (/reservation/rateListMenu.mi) over the generic `dom.read` / `dom.click`
 * channel: its rendering, the requested stay it shows, and its RateCardV2 room cards (layered `open`
 * and `rooms`). */
type Row = Results<'dom.read'>['rows'][number];
/** Cancellation always unwinds; other refusals become a reader reason. */
const quiet = (error: unknown) => { if (error instanceof ConnectorError && error.code === 'cancelled') throw error; };
const attr = (row: Row, name: string) => row.attributes?.find(a => a.name === name)?.value;

/** Marriott's session-timeout page (live 2026-10-19), by path. */
export const marriottExpiredSessionPath = '/reservation/expiredSession.mi';
export const sessionExpired = (href: string | null | undefined): boolean => { try { return !!href && new URL(href).pathname === marriottExpiredSessionPath; } catch { return false; } };

/** Rendered room content: a room card, or a money amount or points figure in the rate list. */
const renderedRoots = '[data-testid="RateCardV2"], div.room-container, [class*="room-card"], [data-testid="ratelist"]';
const renderedText = /\d[\d,]*(?:\.\d{2})?\s?USD\b|\$\s?\d|\b\d[\d,]* Points\b/i;
/** Polls (about 1 s apart) until the room list shows rendered room or rate content, or `until`; it
 * never fails the detail: an unrendered list is then read as it is (and sampled when it misses). */
export async function roomsRendered(b: MarriottBrowser, document: DocumentHandle, until: number): Promise<boolean> {
    try {
        while (true) {
            const read = await b.call('dom.read', {document, selector: renderedRoots, fields: ['text'], limit: 20, maxTextPerRow: 400});
            if (read.rows.some(row => renderedText.test((row.text ?? '').replace(/\u200c/g, '')))) return true;
            if (Date.now() + b.timing.hintPollMs >= until) break;
            await b.pause(b.timing.hintPollMs);
        }
    } catch (error) { quiet(error); if (!(error instanceof ConnectorError) || !['timeout', 'document-changed', 'stale-handle'].includes(error.code)) throw error; }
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
const identitySelector = `:is([class*="hotel-name" i], [class*="property-name" i], [data-testid*="hotel-name" i], [data-testid*="property-name" i])${notMember}`;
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
    const read = await b.call('dom.read', {document, selector: `button:not(header *)${notMember}`, fields: ['text'], limit: 200, maxTextPerRow: 240});
    const texts = read.rows.map(row => normalizeText(row.text ?? '').replace(/‌/g, '').trim());
    const headers = texts.flatMap(text => { const m = stayDates.exec(text); return m ? [m] : []; });
    const dates = headers.length > 0 && headers.every(m => Number(m[1]) === nightsOf(q) && sameDay(q.checkIn, m[2]!, m[3]!, m[4]!) && sameDay(q.checkOut, m[5]!, m[6]!, m[7]!));
    const guests = texts.flatMap(text => { const m = occupancy.exec(text); return m ? [m] : []; });
    const occupied = guests.length > 0 && guests.every(m => m[1] === '1' && Number(m[2]) === q.adults);
    const names = (await b.call('dom.read', {document, selector: identitySelector, fields: ['text'], limit: 20, maxTextPerRow: 240})).rows.map(row => normalizeText(row.text ?? '')).filter(Boolean);
    const identity = names.length === 0 ? 'link' : names.includes(normalizeText(hotel)) ? 'page' : 'mismatch';
    return {stay: dates && occupied && identity !== 'mismatch', points};
}

/** The `index`-th element of `selector` as a node handle, only when it still is the element `same`
 * describes. Handles are issued for the prefix up to it only (operation-wide handle budget). */
async function nodeAt(b: MarriottBrowser, document: DocumentHandle, selector: string, index: number, same: (row: Row) => boolean, attributeNames: string[] = []): Promise<NodeHandle | null> {
    if (index < 0 || index >= 200) return null;
    const read = await b.call('dom.read', {document, selector, fields: ['text', 'attributes', 'node'], attributeNames, limit: index + 1, maxTextPerRow: 40});
    const row = read.rows[index];
    return row?.node && same(row) ? row.node as NodeHandle : null;
}
/** `paced`: the click requests a page load from the server (View Rates, the taxes toggle): it waits out the page gap first. */
const click = async (b: MarriottBrowser, document: DocumentHandle, node: NodeHandle, paced = false) => {
    if (paced) await b.load();
    try { await b.call('dom.click', {document, node, actionId: actionId()}); return 'clicked' as const; }
    catch (error) { quiet(error); if (error instanceof ConnectorError && ['node-replaced', 'stale-handle'].includes(error.code)) return 'replaced' as const; if (error instanceof ConnectorError && error.code === 'effect-unknown') return 'clicked' as const; throw error; }
};

// ---- Live 2026-10-19 room cards ----
/** Room cards ([data-testid="RateCardV2"], live 2026-10-19 room-view samples): an h3.room-name, the
 * collapsed summary ("Rates from", div.price "289USD Avg / Night", a taxes-label "Includes 30 USD
 * Destination Fee", "579 Total Per Room") and button[data-testid="rate-button"] View Rates. View Rates
 * re-renders the card (React) and lists its rates as li.rate__slide: a heading title, optional
 * "MOST POPULAR", optional p.rate-description, a taxes-label, span.rate-name (audience), div.price and
 * "N Total Per Room" (in the slide's own text), "Select". Rate titles are headings, so a card is
 * re-acquired by its h3.room-name only. Every named card of the page is read (one View Rates click
 * each), in as many page steps as it takes. */
const cardV2 = '[data-testid="RateCardV2"]';
const cardButtons = `${cardV2} button[data-testid="rate-button"]`;
/** One row per card part, under the 512-character selector and the 200-row dom.read bounds (live
 * 2026-10-20 Aloft Tampa: 4 rows per collapsed card, 8 per rate with the old selector, so only 3 to 4
 * expanded cards fit one read). Per rate: li, its title (live h4.title-name), p.rate-description, its
 * visible cancellation line (div.taxes-fees-label "Free cancellation before …"; the d-none "Taxes and all
 * fees included" twin is left out), span.rate-name and an optional taxes-label; its nightly price is
 * read from its own text. The Rate Details links are read only when a dialog is opened (`modalLinks`). */
const cardParts = [cardV2, `${cardV2} h3.room-name`, cardButtons, `${cardV2} .price:not(li *)`, `${cardV2} .taxes-label:not(li *)`, `${cardV2} li.rate__slide`, `${cardV2} li :is(h3,h4)`, `${cardV2} li .rate-name`, `${cardV2} li .rate-description`, `${cardV2} li .taxes-fees-label:not(.d-none)`, `${cardV2} li .taxes-label`].join(', ');
/** `modal`: the slide's Rate Details link, by its position among all of them (connector-room-modes.ts `rateModalLinks`).
 * `policy`: the slide's own visible cancellation line, when it shows one. */
export interface V2Slide {clone: boolean; text: string; title: string | null; popular: boolean; description: string | null; fee: string | null; audience: string | null; price: string | null; modal: number | null; policy: string | null}
/** `partial`: the card was cut by the read's row bound (its rates are not all read). */
export interface V2Card {text: string; name: string | null; names: number; button: string | null; buttons: number; firstButton: number; price: string | null; fee: string | null; slides: V2Slide[]; partial: boolean}
export const clean = (text: string | undefined) => (text ?? '').replace(/‌/g, '').replace(/\s+/g, ' ').trim();
/** The one nightly price shown, with its unit: "235USD Avg / Night", or for one night "264USD / Night" (live 2026-12-28). */
export const nightlyOf = (text: string) => { const all = [...text.matchAll(/(?<![\d,.])(\d[\d,]*(?:\.\d{2})?)\s?USD (Avg )?\/ Night/g)]; return all.length === 1 ? `${all[0]![1]}USD ${all[0]![2] ?? ''}/ Night` : null; };
export async function readCardsV2(b: MarriottBrowser, document: DocumentHandle): Promise<{cards: V2Card[]; complete: boolean}> {
    const read = await b.call('dom.read', {document, selector: cardParts, fields: ['text', 'tag', 'attributes'], attributeNames: ['class', 'data-testid'], limit: 200, maxTextPerRow: 2000});
    const cards: V2Card[] = [];
    let buttons = 0;
    for (const row of read.rows) {
        const text = clean(row.text), cls = attr(row, 'class') ?? '', card = cards.at(-1), slide = card?.slides.at(-1);
        if (attr(row, 'data-testid') === 'RateCardV2') { cards.push({text, name: null, names: 0, button: null, buttons: 0, firstButton: buttons, price: null, fee: null, slides: [], partial: false}); continue; }
        if (!card) continue;
        if (row.tag === 'li') { card.slides.push({clone: /clone/.test(cls), text, title: null, popular: /MOST POPULAR/.test(text), description: null, fee: null, audience: null, price: nightlyOf(text), modal: null, policy: null}); continue; }
        if (row.tag === 'h3' && /(?:^|\s)room-name(?:\s|$)/.test(cls)) { card.name ??= text; card.names++; continue; }
        if (row.tag === 'button' && attr(row, 'data-testid') === 'rate-button') { card.button ??= text; card.buttons++; buttons++; continue; }
        const own = slide && slide.text.includes(text) ? slide : null;
        if (/^h[2-5]$/.test(row.tag ?? '') && own) own.title ??= text;
        else if (/(?:^|\s)rate-name(?:\s|$)/.test(cls) && own) own.audience ??= text;
        else if (/(?:^|\s)rate-description(?:\s|$)/.test(cls) && own) own.description ??= text || null;
        else if (/(?:^|\s)taxes-fees-label(?:\s|$)/.test(cls)) { if (own && row.visible !== false && /cancel|refund/i.test(text) && !cardText(text)) own.policy ??= text; }
        else if (/(?:^|\s)price(?:\s|$)/.test(cls)) card.price ??= text;
        else if (/taxes-label/.test(cls)) { if (own) own.fee ??= text; else if (!card.slides.length) card.fee ??= text; }
    }
    const complete = read.complete && read.limit === null;
    if (!complete && cards.length) cards.at(-1)!.partial = true;
    return {cards, complete};
}
/** Each slide's Rate Details link position, by its room card's (normalized) name and the slide's text
 * (`name\ntext`), read only when a dialog is to be opened. */
export async function modalLinks(b: MarriottBrowser, document: DocumentHandle): Promise<Map<string, number>> {
    const read = await b.call('dom.read', {document, selector: `${cardV2} h3.room-name, ${cardV2} li.rate__slide, ${rateModalLinks}`, fields: ['text', 'tag'], limit: 200, maxTextPerRow: 2000});
    const links = new Map<string, number>();
    let room = '', current: string | null = null, index = 0;
    for (const row of read.rows) {
        if (row.tag === 'h3') { room = normalizeText(clean(row.text)); current = null; continue; }
        if (row.tag === 'li') { current = room + '\n' + clean(row.text); continue; }
        if (current !== null && !links.has(current)) links.set(current, index);
        index++;
    }
    return links;
}
export const totalOf = (text: string) => { const all = [...text.matchAll(/(?<![\d,.])(\d[\d,]*(?:\.\d{2})?) Total Per Room/g)]; return all.length === 1 ? `${all[0]![1]} Total Per Room` : null; };
/** A card's distinct rate slides (carousel clones and repeats dropped), in page order. */
const ownSlides = (card: V2Card) => { const seen = new Set<string>(); return card.slides.filter(slide => !slide.clone && !seen.has(slide.text) && !!seen.add(slide.text)); };
/** One mode's card reads on one room page, kept across its page steps: each named card by name, its
 * last stable read (`changed`: expanded with rates; `unchanged`: never expanded) in page order. */
interface CardRead {card: V2Card; change: 'changed' | 'unchanged' | 'unstable'; open: 'expanded' | 'already-open'}
/** `only`: the cards to expand (layered `rooms`, the named rooms); `listed`: every named card seen. */
/** `late`: the step's time ran out before every named card was read. */
interface CardProgress {order: string[]; reads: Map<string, CardRead>; tried: Set<string>; scrolled: Set<number>; unnamed: number; cut?: boolean; only?: ReadonlySet<string>; listed: string[]; single: string[]; late?: boolean}
const newProgress = (only?: ReadonlySet<string>): CardProgress => ({order: [], reads: new Map(), tried: new Set(), scrolled: new Set(), unnamed: 0, only, listed: [], single: []});
/** The page's uniquely named cards with one rates button, or none: live 2026-12-22 (MIAJW) a room with a
 * single rate shows it on its card, with no View Rates button (only "Select", which books: never clicked). */
const namedCards = (cards: V2Card[]) => { const names = cards.map(card => card.name); return cards.filter(card => !!card.name && card.names === 1 && names.filter(name => name === card.name).length === 1 && card.buttons <= 1); };
const expandedKey = (card: V2Card | undefined) => card && !card.partial && card.button === 'Hide Rates' && card.slides.length ? JSON.stringify([card.text, card.slides]) : null;
/** Reads (about 0.5 s apart) until `key` gives the same non-null value twice, or `until`. */
async function settled(b: MarriottBrowser, document: DocumentHandle, until: number, key: (cards: V2Card[]) => string | null): Promise<V2Card[] | null> {
    let previous: string | null = null;
    while (true) {
        const cards = (await readCardsV2(b, document)).cards, current = key(cards);
        if (current !== null && current === previous) return cards;
        previous = current;
        if (Date.now() + b.timing.hintPollMs / 2 >= until) return null;
        await b.pause(b.timing.hintPollMs / 2);
    }
}
/** Live 2026-10-20: only the first two cards render; the others are empty RateCardV2 shells until
 * scrolled into view. Each shell is scrolled to once (dom.scroll, one node read for all of them).
 * True only when at least one shell was scrolled: live (South Beach, 2026-12-23) a long list still had
 * unscrolled shells when the time guard stopped the scrolling, and returning true then kept the caller's
 * loop spinning, with nothing scrolled, until the page step timed out. */
export async function renderLazy(b: MarriottBrowser, document: DocumentHandle, end: number, progress: CardProgress): Promise<boolean> {
    const shells = await b.call('dom.read', {document, selector: cardV2, fields: ['text'], limit: 200, maxTextPerRow: 40});
    const lazy = shells.rows.flatMap((row, index) => !clean(row.text) && !progress.scrolled.has(index) ? [index] : []);
    if (!lazy.length) return false;
    const nodes = (await b.call('dom.read', {document, selector: cardV2, fields: ['text', 'node'], limit: Math.max(...lazy) + 1, maxTextPerRow: 40})).rows;
    let scrolled = 0;
    for (const index of lazy) {
        if (Date.now() + 3000 > end) break;
        progress.scrolled.add(index);
        const node = nodes[index]?.node;
        if (!node) continue;
        try { await b.call('dom.scroll', {document, node: node as NodeHandle, actionId: actionId(), block: 'center'}); scrolled++; } catch (error) { quiet(error); }
        await b.pause(Math.min(250, Math.max(1, end - Date.now())));
    }
    return scrolled > 0;
}
/** Layered `rooms`: only the named cards (normalized names) expanded and read on this room page in
 * this mode, each with its rate slides; `listed` names every card the page showed; `unnamed`: the page's
 * cards its last read could not name; `full`: the list was read in full (no unnamed card, and the read
 * not cut by its row bound); `single`: the named single-rate cards (no rates button, never expanded). */
export async function marriottNamedCards(b: MarriottBrowser, document: DocumentHandle, names: string[], end: number, mode: 'cash' | 'points'): Promise<{listed: string[]; unnamed: number; full: boolean; single: string[]; cards: Map<string, {card: V2Card; slides: V2Slide[]}>; late: boolean}> {
    const progress = newProgress(new Set(names.map(normalizeText)));
    const late = await readCardsInStep(b, document, end, progress, mode);
    const cards = new Map<string, {card: V2Card; slides: V2Slide[]}>();
    for (const [name, read] of progress.reads) if (read.change === 'changed') cards.set(normalizeText(name), {card: read.card, slides: ownSlides(read.card)});
    return {listed: progress.listed, unnamed: progress.unnamed, full: !progress.unnamed && !progress.cut, single: progress.single, cards, late};
}
/** The room page's room types as their collapsed cards name them (layered `open`), lazy shells
 * scrolled into view first; only uniquely named cards with one rates button. */
export async function marriottRoomNames(b: MarriottBrowser, document: DocumentHandle, end: number): Promise<{names: string[]; cards: number; cut: boolean}> {
    const progress = newProgress(), key = (cards: V2Card[]) => namedCards(cards).length ? JSON.stringify(cards.map(card => [card.name, card.button])) : null;
    let ready = await settled(b, document, Math.min(end - 1500, Date.now() + 6000), key);
    while (ready && ready.some(card => !card.name) && await renderLazy(b, document, end - 4000, progress))
        ready = await settled(b, document, Math.min(end - 1500, Date.now() + 4000), key) ?? ready;
    return {names: namedCards(ready ?? []).map(card => card.name!), cards: ready?.length ?? 0, cut: !!ready?.some(card => card.partial)};
}
/** Polls (about 1 s apart) until each of `names` shows its rates read identically twice (recorded as
 * changed), or `until`; a card never stable keeps its latest read (collapsed: `unchanged`). Returns the
 * names shown collapsed again (another card's click closed them) and whether the row bound cut the read. */
async function settleOpened(b: MarriottBrowser, document: DocumentHandle, names: Set<string>, clicked: Set<string>, progress: CardProgress, end: number, allowanceMs: number): Promise<{collapsed: string[]; cut: boolean}> {
    // Up to the allowance, but never past the page step's own end (less its last second): reaching
    // that end with a card still unsettled is a time-limited read (`late`).
    const until = Math.min(end - 1000, Date.now() + allowanceMs), stepBound = until === end - 1000;
    const previous = new Map<string, string>();
    let last: V2Card[] = [], cut = false;
    await b.pause(Math.min(b.timing.hintPollMs / 2, Math.max(1, until - Date.now())));
    while (true) {
        const read = await readCardsV2(b, document);
        last = read.cards; cut = !read.complete;
        for (const name of names) {
            if (progress.reads.get(name)?.change === 'changed') continue;
            const card = last.find(value => value.name === name), key = expandedKey(card);
            if (key !== null && key === previous.get(name)) progress.reads.set(name, {card: card!, change: 'changed', open: clicked.has(name) ? 'expanded' : 'already-open'});
            else if (key !== null) previous.set(name, key);
        }
        const pending = [...names].filter(name => progress.reads.get(name)?.change !== 'changed');
        const reachable = pending.filter(name => last.some(card => card.name === name) || !cut);
        if (!reachable.length) break;
        if (Date.now() + b.timing.hintPollMs >= until) { if (stepBound) progress.late = true; break; }
        await b.pause(b.timing.hintPollMs);
    }
    const collapsed: string[] = [];
    for (const name of names) {
        if (progress.reads.get(name)?.change === 'changed') continue;
        const card = last.find(value => value.name === name);
        if (card && card.button === 'View Rates') collapsed.push(name);
        if (card && !card.partial) progress.reads.set(name, {card, change: expandedKey(card) !== null ? 'unstable' : 'unchanged', open: clicked.has(name) ? 'expanded' : 'already-open'});
    }
    return {collapsed, cut};
}
/** Live 2026-12-22 (MIAJW, signed in): a single-rate card shows its rate in the card itself, no li slide:
 * span.rate-name (the rate's name), div.price (a d-none span with the other taxes state's amount, the
 * shown amount, "USD Avg / Night"), two div.avg-per-night totals (one d-none: the "Show with taxes and
 * fees" box only moves d-none between them), a rate-modal link and a "Select" button. Only shown rows
 * are read, and the price row's rendered text leaves its hidden twin out. By room name. */
async function singleRates(b: MarriottBrowser, document: DocumentHandle): Promise<Map<string, V2Slide>> {
    const read = await b.call('dom.read', {document, selector: `${cardV2}, :is(${cardV2} h3.room-name, ${cardV2} .rate-name, ${cardV2} .price, ${cardV2} div.avg-per-night):not(li *)`, fields: ['text', 'tag', 'attributes'], attributeNames: ['class', 'data-testid'], limit: 200, maxTextPerRow: 400});
    return singleRateSlides(read.rows);
}
/** The single-rate cards' rates from `singleRates`' rows (rendered text; a hidden row reads `visible: false`). */
export function singleRateSlides(rows: readonly Row[]): Map<string, V2Slide> {
    const found = new Map<string, V2Slide>();
    let name: string | null = null, title: string | null = null, price: string | null = null, totals: string[] = [];
    const flush = () => { if (name && title && price) found.set(name, {clone: false, text: [price, ...totals].join(' '), title, popular: false, description: null, fee: null, audience: null, price: nightlyOf(price), modal: null, policy: null}); };
    for (const row of rows) {
        const text = clean(row.text), cls = attr(row, 'class') ?? '';
        if (attr(row, 'data-testid') === 'RateCardV2') { flush(); name = title = price = null; totals = []; continue; }
        if (row.visible === false) continue;
        if (row.tag === 'h3' && /(?:^|\s)room-name(?:\s|$)/.test(cls)) name ??= text;
        else if (/(?:^|\s)rate-name(?:\s|$)/.test(cls)) title ??= text || null;
        else if (/(?:^|\s)price(?:\s|$)/.test(cls)) price ??= text || null;
        else if (/(?:^|\s)avg-per-night(?:\s|$)/.test(cls) && /Total Per Room/.test(text)) totals.push(text);
    }
    flush();
    return found;
}
/** Hide Rates on the cards already read, so the next read's 200 rows reach the others. */
async function collapseRead(b: MarriottBrowser, document: DocumentHandle, end: number, progress: CardProgress): Promise<void> {
    const cards = (await readCardsV2(b, document)).cards.filter(card => card.button === 'Hide Rates' && progress.reads.get(card.name ?? '')?.change === 'changed');
    if (!cards.length) return;
    const nodes = (await b.call('dom.read', {document, selector: cardButtons, fields: ['text', 'node'], limit: Math.max(...cards.map(card => card.firstButton)) + 1, maxTextPerRow: 40})).rows;
    for (const card of cards) {
        if (Date.now() + 3000 > end) break;
        const row = nodes[card.firstButton];
        if (row?.node && clean(row.text) === 'Hide Rates') await click(b, document, row.node as NodeHandle);
    }
    await b.pause(Math.min(b.timing.hintPollMs / 2, Math.max(1, end - Date.now())));
}
/** One page step of the card reads (until `end`): the page's cards rendered (lazy shells scrolled into
 * view) and read identically twice, then every card not read yet expanded by its own View Rates button,
 * one click each, and their rates read once stable. When the page keeps one card open at a time (a click
 * collapses the others), the collapsed ones are opened and read one by one; when the expanded cards
 * outgrow one read, the read ones are collapsed first. Returns whether every named card is read. */
async function readEveryCard(b: MarriottBrowser, document: DocumentHandle, end: number, progress: CardProgress): Promise<boolean> {
    // A card is done once read expanded, or once its own attempt (click or already-open read) ran.
    const done = () => progress.order.length > 0 && progress.order.every(name => progress.reads.get(name)?.change === 'changed' || progress.tried.has(name));
    const key = (cards: V2Card[]) => { const named = namedCards(cards); return named.length ? JSON.stringify(cards.map(card => [card.name, card.button, card.price])) : null; };
    let ready = await settled(b, document, Math.min(end - 1500, Date.now() + 6000), key);
    if (ready && ready.some(card => !card.name) && await renderLazy(b, document, end - 4000, progress))
        ready = await settled(b, document, Math.min(end - 1500, Date.now() + 4000), key) ?? ready;
    if (!ready) { progress.late = true; return done(); }
    const all = namedCards(ready), named = all.filter(card => !progress.only || progress.only.has(normalizeText(card.name!)));
    for (const card of all) if (!progress.listed.includes(card.name!)) progress.listed.push(card.name!);
    progress.unnamed = ready.length - all.length;
    // A read cut by its row bound leaves whole cards out (its last card is then partial).
    progress.cut = ready.some(card => card.partial);
    for (const card of named) if (!progress.order.includes(card.name!)) progress.order.push(card.name!);
    const open = named.filter(card => card.button === 'Hide Rates' && !progress.tried.has(card.name!)).map(card => card.name!);
    for (const name of open) progress.tried.add(name);
    // A single-rate card (no rates button) is never expanded (its "Select" books): its one rate is read from the card.
    const singles = named.filter(card => card.buttons === 0 && !progress.tried.has(card.name!));
    for (const card of singles) { progress.tried.add(card.name!); if (!progress.single.includes(card.name!)) progress.single.push(card.name!); }
    if (singles.length) {
        const shown = await singleRates(b, document);
        for (const card of singles) { const slide = shown.get(card.name!); if (slide) progress.reads.set(card.name!, {card: {...card, slides: [slide]}, change: 'changed', open: 'already-open'}); }
    }
    const closed = named.filter(card => card.button === 'View Rates' && !progress.tried.has(card.name!) && progress.reads.get(card.name!)?.change !== 'changed');
    const clicked = new Set<string>();
    if (closed.length) {
        // One read issues the button handles up to the last needed one (page order).
        const limit = Math.max(...closed.map(card => card.firstButton)) + 1;
        let nodes = (await b.call('dom.read', {document, selector: cardButtons, fields: ['text', 'node'], limit, maxTextPerRow: 40})).rows;
        for (const card of closed) {
            if (Date.now() + 4000 + b.paceLeft() > end) { progress.late = true; break; }
            progress.tried.add(card.name!);
            let row = nodes[card.firstButton];
            if (!row?.node || clean(row.text) !== 'View Rates') continue;
            let outcome = await click(b, document, row.node as NodeHandle, true);
            if (outcome === 'replaced') {
                // The previous click re-rendered the list: its handles once more, then this card's button.
                nodes = (await b.call('dom.read', {document, selector: cardButtons, fields: ['text', 'node'], limit, maxTextPerRow: 40})).rows;
                row = nodes[card.firstButton];
                outcome = row?.node && clean(row.text) === 'View Rates' ? await click(b, document, row.node as NodeHandle, true) : 'replaced';
            }
            if (outcome === 'clicked') clicked.add(card.name!);
            await b.pause(Math.min(300, Math.max(1, end - Date.now())));
        }
    }
    const watch = new Set([...open, ...clicked]);
    if (!watch.size) return done();
    let settledRead = await settleOpened(b, document, watch, clicked, progress, end, 5000);
    // The expanded cards outgrew one read: the read ones collapsed, the others read again.
    const unread = () => [...watch].filter(name => progress.reads.get(name)?.change !== 'changed');
    if (settledRead.cut && unread().length && Date.now() + 5000 < end) {
        await collapseRead(b, document, end, progress);
        settledRead = await settleOpened(b, document, new Set(unread()), clicked, progress, end, 4000);
    }
    // One card open at a time: each collapsed card opened again on its own and read.
    for (const name of settledRead.collapsed) {
        if (progress.reads.get(name)?.change === 'changed') continue;
        if (Date.now() + 4000 + b.paceLeft() > end) { progress.late = true; continue; }
        const card = (await readCardsV2(b, document)).cards.find(value => value.name === name);
        if (!card || card.button !== 'View Rates') continue;
        const node = await nodeAt(b, document, cardButtons, card.firstButton, row => clean(row.text) === 'View Rates');
        if (!node || await click(b, document, node, true) === 'replaced') continue;
        await settleOpened(b, document, new Set([name]), new Set([name]), progress, end, 5000);
    }
    return done();
}
/** The card reads of one mode within the page's own step, which is never renewed for the same page:
 * a step that runs out of time keeps the cards it read, and the others stay unread. */
async function readCardsInStep(b: MarriottBrowser, document: DocumentHandle, end: number, progress: CardProgress, mode: 'cash' | 'points'): Promise<boolean> {
    let complete = false, late = false;
    try { complete = await readEveryCard(b, document, end, progress); }
    catch (error) { quiet(error); if (!(error instanceof ConnectorError && error.code === 'timeout')) throw error; late = true; }
    late ||= !!progress.late;
    return late;
}
/** A rate's own text after its title, badge, description, cancellation line and fee label (live
 * 2026-10-20 points slides: "30 USD daily Destination Fee", a hotel fee, not a cash part of the reward),
 * without the trailing "Select". */
export const pointsOffer = (slide: V2Slide) => {
    let text = slide.text.replace(/Select$/, '');
    for (const part of [slide.title, slide.popular ? 'MOST POPULAR' : null, slide.description, slide.policy, slide.fee]) if (part) text = text.replace(part, ' ');
    return clean(text).slice(0, 220) || null;
};
