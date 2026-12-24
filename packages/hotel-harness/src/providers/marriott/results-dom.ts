import type {Results} from '../../connector/compat/legacy-contract.js';
import {safeMarriottPropertyName} from './protocol.js';
import type {DocumentHandle, MarriottBrowser} from './connector-browser.js';

/** The live Marriott results layout (2026-10-19, Tampa page-view samples), read through the generic
 * `dom.read` channel: the extension's built-in Marriott catalog/echo authorities and hint probes no
 * longer match it. Selectors and parsing here are the harness's own; the connector applies only its
 * channel invariants. Cards are `[data-testid="cardContainer-testid"]` (rendered lazily: about 10 of
 * a 40-card page at first); each holds a name button (class `title-container`, aria-label = name),
 * a cash link `a[data-testid="propertycard-testid-cash"]` ("289USD / Night") and a View Rates link,
 * both to `/search/availabilityCalendar.mi?propertyCode=…`; the card text carries
 * "| 0 mi from destination". The results summary reads "1 - 40 of 96 Results".
 * Live 2026-12-22 (Miami, MIARZ and MIASB): a Ritz-Carlton card names its hotel in a `title-container`
 * link instead of the button (aria-label and text = name), and its title and reviews links go to
 * www.ritzcarlton.com; its rates links stay on www.marriott.com. */
type Row = Results<'dom.read'>['rows'][number];
export const cardSelector = '[data-testid="cardContainer-testid"]';
const cashTestId = 'propertycard-testid-cash';
const reviewsSelector = `${cardSelector} a[data-testid="reviews"]`;
/** A card's name: its title button, else (a card without one) its title link. */
export const nameSelector = `${cardSelector} button[class*="title-container"], ${cardSelector}:not(:has(button[class*="title-container"])) a[class*="title-container"]`;
const cardRowsSelector = `${cardSelector}, ${nameSelector}, ${cardSelector} a[href*="propertyCode="], ${reviewsSelector}`;
const summarySelector = '[class*="result" i]:not(:has(header)), [data-testid*="result" i]:not(:has(header))';
const range = /^(\d+)\s*[-–]\s*(\d+)\s+of\s+(\d+)\s+Results\b/i;

export interface ResultsRange {from: number; to: number; total: number}
/** `link`: the card's own rates link (View Rates, else the cash link), absolute on www.marriott.com.
 * `hotel`: the hotel's own page (live 2026-10-21: the card's reviews link
 * `/en-US/hotels/<slug>/reviews/` names the slug; the rates page links `/hotels/travel/<slug>`, which
 * redirects to the hotel's overview page). `reviews`: the card showed a reviews link (live 2026-12:
 * a returned card without one had no hotel page link). `elsewhere`: its hotel page is on another website
 * (`otherSite`), which is outside the Marriott origin and is never opened. */
export interface DomCard {name: string | null; nameAmbiguous: boolean; code: string | null; codeAmbiguous: boolean; cash: string[]; text: string; link: string | null; hotel?: string | null; reviews?: boolean; elsewhere?: true}
/** The path of a www.marriott.com link (relative or absolute), else null. */
const marriottPath = (href: string): string | null => {
    try { const u = new URL(href, 'https://www.marriott.com'); return u.origin === 'https://www.marriott.com' && !u.username && !u.password ? u.pathname : null; } catch { return null; }
};
const slug = '([a-z0-9-]{3,120})';
const reviewsPath = new RegExp(`^(?:/[a-z]{2}-[a-z]{2})?/hotels/${slug}/reviews/?$`, 'i'), travelPath = new RegExp(`^(?:/[a-z]{2}-[a-z]{2})?/hotels/travel/${slug}/?$`, 'i');
/** The hotel's travel link, which redirects to its overview page. */
export const travelLink = (slug: string) => `https://www.marriott.com/hotels/travel/${slug.toLowerCase()}`;
/** The hotel page of a reviews link (relative or absolute, with or without a locale, query or fragment), else null. */
export const hotelPageLink = (href: string): string | null => {
    const found = reviewsPath.exec(marriottPath(href) ?? '')?.[1];
    return found ? travelLink(found) : null;
};
/** A card's hotel link that names a website other than www.marriott.com (live 2026-12-22: www.ritzcarlton.com;
 * live real-par7: the same links written `http://www.ritzcarlton.com/...`). Either web protocol counts; a
 * www.marriott.com link is Marriott's own site in either protocol, never another website. */
export const otherSite = (href: string): boolean => {
    try { const u = new URL(href, 'https://www.marriott.com'); return (u.protocol === 'https:' || u.protocol === 'http:') && u.hostname !== 'www.marriott.com'; } catch { return false; }
};
/** The slug of a `/hotels/travel/<slug>` link (relative or absolute, optional locale), else null. */
export const travelSlug = (href: string): string | null => travelPath.exec(marriottPath(href) ?? '')?.[1]?.toLowerCase() ?? null;
/** Value-free link counts of read cards: with a reviews link, with a hotel page, with it on another website, and reviews links that gave neither. */
export const linkCounts = (cards: readonly DomCard[]) => ({cards: cards.length, reviews: cards.filter(card => card.reviews).length, linked: cards.filter(card => card.hotel).length, elsewhere: cards.filter(card => card.elsewhere).length, unmatched: cards.filter(card => card.reviews && !card.hotel && !card.elsewhere).length});

const attribute = (row: Row, name: string) => row.attributes?.find(a => a.name === name)?.value;
/** The nightly USD amount of one cash label ("289USD / Night"), else null. */
export const nightly = (s: string): number | null => { const m = s.trim().match(/^((?:[1-9]\d{0,5}|[1-9]\d{0,2}(?:,\d{3})+)(?:\.\d{2})?)\s*USD\s*\/\s*Night$/i); if (!m) return null; const v = Number(m[1]!.replace(/,/g, '')); return v > 0 && v <= 100000 ? v : null; };
/** "| 0.1 mi from destination" in the card text → miles, else null (absent or repeated). */
export function cardMiles(text: string): number | null {
    const all = [...text.matchAll(/(?:^|[\s|])([0-9]+(?:\.[0-9]+)?)\s*mi from destination\b/g)];
    return all.length === 1 ? Number(all[0]![1]) : null;
}
export const codeOf = (href: string): string | null => {
    try {
        const u = new URL(href, 'https://www.marriott.com');
        const code = u.pathname === '/search/availabilityCalendar.mi' ? u.searchParams.getAll('propertyCode') : [];
        return code.length === 1 && /^[A-Z0-9]{3,10}$/.test(code[0]!) ? code[0]! : null;
    } catch { return null; }
};
/** A card's availabilityCalendar link as an absolute www.marriott.com URL, else null. */
export const absoluteRatesLink = (href: string): string | null => {
    try { const u = new URL(href, 'https://www.marriott.com'); return u.origin === 'https://www.marriott.com' && u.pathname === '/search/availabilityCalendar.mi' && !u.username && !u.password ? u.href : null; } catch { return null; }
};

/** The unique results range among the summary texts (nested copies count once); two different ranges are ambiguous. */
export function rangeFrom(rows: Row[]): ResultsRange | null | 'ambiguous' {
    const found = new Set(rows.map(row => row.text?.match(range)).filter((m): m is RegExpMatchArray => !!m).map(m => `${m[1]}-${m[2]}-${m[3]}`));
    if (found.size !== 1) return found.size ? 'ambiguous' : null;
    const [from, to, total] = [...found][0]!.split('-').map(Number) as [number, number, number];
    return {from, to, total};
}
const titled = (row: Row) => /(?:^|\s)title-container(?:\s|$)/.test(attribute(row, 'class') ?? '');
/** dom.read rows arrive in document order: a card row, then its name button (or title link) and rate links. */
export function cardsFrom(rows: Row[]): DomCard[] {
    const cards: DomCard[] = [];
    for (const row of rows) {
        if (attribute(row, 'data-testid') === 'cardContainer-testid') { cards.push({name: null, nameAmbiguous: false, code: null, codeAmbiguous: false, cash: [], text: row.text ?? '', link: null, hotel: null}); continue; }
        const card = cards.at(-1);
        if (!card) continue;
        if (row.tag === 'button' || row.tag === 'a' && titled(row)) {
            const name = (attribute(row, 'aria-label')?.trim() || row.text?.trim()) ?? '';
            if (!name) continue;
            if (card.name !== null && card.name !== name) card.nameAmbiguous = true;
            card.name ??= name;
        } else if (row.tag === 'a' && attribute(row, 'data-testid') === 'reviews') {
            card.reviews = true;
            const link = attribute(row, 'href') ?? '';
            card.hotel ??= hotelPageLink(link);
            if (otherSite(link)) card.elsewhere = true;
        } else if (row.tag === 'a') {
            const code = codeOf(attribute(row, 'href') ?? '');
            if (code) { if (card.code !== null && card.code !== code) card.codeAmbiguous = true; card.code ??= code; }
            const link = code ? absoluteRatesLink(attribute(row, 'href') ?? '') : null;
            // The View Rates link outranks the cash link (same calendar page, the card's own entry).
            if (link && (card.link === null || attribute(row, 'aria-label') === 'View Rates')) card.link = link;
            if (attribute(row, 'data-testid') === cashTestId) card.cash.push(row.text?.trim() ?? '');
        }
    }
    return cards;
}

export interface ResultsView {range: ResultsRange | null | 'ambiguous'; cards: DomCard[]}
/** Two dom.read calls: the summary texts and the rendered cards with their name and rate-link rows. */
export async function readResultsView(b: MarriottBrowser, document: DocumentHandle): Promise<ResultsView> {
    const summary = await b.call('dom.read', {document, selector: summarySelector, fields: ['text'], limit: 200, maxTextPerRow: 160});
    const rows = await b.call('dom.read', {document, selector: cardRowsSelector, fields: ['text', 'attributes', 'tag'], attributeNames: ['data-testid', 'class', 'href', 'aria-label'], limit: 200, maxTextPerRow: 400});
    const cards = cardsFrom(rows.rows);
    return {range: rangeFrom(summary.rows), cards};
}
/** The rendered cards' reviews links only, as value-free counts for the trace. */
export async function readLinkCounts(b: MarriottBrowser, document: DocumentHandle): Promise<ReturnType<typeof linkCounts>> {
    const rows = await b.call('dom.read', {document, selector: `${cardSelector}, ${reviewsSelector}`, fields: ['tag', 'attributes'], attributeNames: ['data-testid', 'href'], limit: 200});
    return linkCounts(cardsFrom(rows.rows));
}
/** Readiness: one results range and at least one rendered card with a cash link (no fixed hint probes). */
export interface Readiness {range: boolean; cash: number; cards: number; ready: boolean; expected: number | null; from: number | null}
export async function readReadiness(b: MarriottBrowser, document: DocumentHandle): Promise<Readiness> {
    const summary = await b.call('dom.read', {document, selector: summarySelector, fields: ['text'], limit: 200, maxTextPerRow: 160});
    const cash = await b.call('dom.read', {document, selector: `${cardSelector} a[data-testid="${cashTestId}"]`, fields: ['count']});
    const found = rangeFrom(summary.rows), expected = found && found !== 'ambiguous' ? found.to - found.from + 1 : null;
    const cards = (await b.call('dom.read', {document, selector: cardSelector, fields: ['count']})).total;
    return {range: expected !== null, cash: cash.total, cards, ready: expected !== null && cash.total > 0, expected, from: found && found !== 'ambiguous' ? found.from : null};
}

export interface ParsedCard {name: string; propertyCode: string; amount: number | null; miles: number | null; invalidRate: boolean; link: string | null}
/** One card → its public fields, or the closed failure reason it gave. */
export function parseCard(card: DomCard): ParsedCard | 'name-missing' | 'name-ambiguous' | 'rate-ambiguous' {
    if (card.nameAmbiguous) return 'name-ambiguous';
    if (card.name === null || !safeMarriottPropertyName(card.name)) return 'name-missing';
    if (card.code === null || card.codeAmbiguous) return 'rate-ambiguous';
    const amounts = new Set(card.cash.map(nightly).filter((v): v is number => v !== null));
    if (amounts.size > 1) return 'rate-ambiguous';
    return {name: card.name, propertyCode: card.code, amount: amounts.size ? [...amounts][0]! : null, miles: cardMiles(card.text), invalidRate: card.cash.some(text => nightly(text) === null), link: card.link};
}
