import { createHash } from 'node:crypto';
import type { MarriottRoomEvidence,MarriottRoomPointsEvidence } from './protocol.js';
import { hotelLocalDeadlineParts } from '../../offers.js';
import type { HotelQuery } from '../../types.js';
// Strict reader of one selected Marriott room card's public rows (observed live on
// /reservation/rateListMenu.mi with "Show with taxes and fees" checked):
//   <room name> … headline "Rates from" preface … "Hide Rates", then rate segments that
//   each end in: "Taxes and all fees included", <audience>, <nightly>, "USD Avg / Night",
//   "<total> Total Per Room", "Select".
// Only Member/Non-Member segments whose head is the title, an optional "Most Popular"
// badge and either one valid free-cancellation line or no policy rows become rates.
// A missing policy means cancellation is unverified. Restricted titles, Package Rate
// audiences and unrecognized extra head rows are skipped and counted, never reinterpreted.
// These checks do not establish that every package is excluded. The displayed stay total
// is the price; the nightly figure only guards segment alignment and is never used.
export type MarriottRoomParseFailure = 'room-unnamed' | 'rows-incomplete' | 'preface-mismatch' | 'segment-shape' | 'no-flexible-rate';
export type MarriottRoomAudience = 'Member Rate' | 'Non-Member Rate';
export type MarriottRoomRate = {
    title: string;
    audience: MarriottRoomAudience;
    total: number;
} & ({ cancellation: string; deadline: string } | { cancellation: null; deadline: null });
export type MarriottRoomParse = {
    status: 'parsed';
    room: string;
    roomCode: string;
    rates: MarriottRoomRate[];
    skipped: number;
} | {
    status: 'unparsed';
    reason: MarriottRoomParseFailure;
    skipped: number;
};
export const marriottRoomFeeStatement = 'Taxes and all fees included', marriottRoomUnit = 'USD Avg / Night', marriottRoomRateLimit = 12;
const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
// Whole or two-decimal USD, comma grouping only in valid thousands positions.
const money = /^((?:[1-9]\d{0,2}(?:,\d{3})+)|(?:[1-9]\d*))(?:\.(\d{2}))?$/;
export function marriottUsdCents(text: string): number | null {
    const m = money.exec(text);
    if (!m)
        return null;
    const cents = Number(m[1]!.replace(/,/g, '')) * 100 + Number(m[2] ?? '0');
    return Number.isSafeInteger(cents) && cents > 0 && cents <= 10000000 ? cents : null;
}
export function marriottRoomCode(name: string): string { return 'room-' + createHash('sha256').update(name).digest('hex').slice(0, 12); }
const weekdays = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const two = (n: number) => String(n).padStart(2, '0');
// A deadline is either a date (YYYY-MM-DD, no time implied) or a hotel-local time
// (YYYY-MM-DDTHH:MM, 24-hour, deliberately without any UTC offset).
// The exact displayed policy line for a deadline, in whichever of the two observed forms.
export function marriottCancellationText(deadline: string): string | null {
    const p = hotelLocalDeadlineParts(deadline);
    if (!p)
        return null;
    const month = months[p.date.getUTCMonth()], day = p.date.getUTCDate(), year = p.date.getUTCFullYear();
    if (p.hour === null)
        return `Free cancellation before or on ${month} ${day}, ${year}`;
    return `Free cancellation before ${two(p.hour % 12 || 12)}:${two(p.minute)} ${p.hour < 12 ? 'AM' : 'PM'} hotel time on ${weekdays[p.date.getUTCDay()]}, ${two(day)} ${month}, ${year}`;
}
// Rate titles that name prepay or non-refundable terms are never flexible, whatever
// policy line they carry (observed: "Prepay Non-Refundable Non-Changeable" with a
// "Free cancellation before … hotel time" line).
export function marriottRestrictedRateTitle(title: string): boolean { return /prepay|non[- ]?refundable|non[- ]?changeable/i.test(title); }
export function marriottCancellationDeadline(text: string): string | null {
    const dated = /^Free cancellation before or on (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (0?[1-9]|[12]\d|3[01]), (\d{4})$/.exec(text);
    const timed = /^Free cancellation before (0[1-9]|1[0-2]):([0-5]\d) (AM|PM) hotel time on (?:Sun|Mon|Tue|Wed|Thu|Fri|Sat), (0[1-9]|[12]\d|3[01]) (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec), (\d{4})$/.exec(text);
    const deadline = dated ? `${dated[3]}-${two(months.indexOf(dated[1]!) + 1)}-${two(Number(dated[2]))}` :
        timed ? `${timed[6]}-${two(months.indexOf(timed[5]!) + 1)}-${timed[4]}T${two(Number(timed[1]) % 12 + (timed[3] === 'PM' ? 12 : 0))}:${timed[2]}` : null;
    // Date-only days may have one leading zero. Preserve the displayed policy while
    // checking its real calendar date; timed weekday, padding and clock stay exact.
    const comparison = dated ? `Free cancellation before or on ${dated[1]} ${Number(dated[2])}, ${dated[3]}` : text;
    return deadline !== null && marriottCancellationText(deadline) === comparison ? deadline : null;
}
// Both card formats use the same complete segment boundary. Their name/mode
// gates and price tails remain separate below.
function roomSegments(rows: string[], name: string, query: Pick<HotelQuery, 'checkIn' | 'checkOut'>): { segments: string[][]; nights: number } | 'preface-mismatch' | 'segment-shape' {
    const hide = rows.flatMap((row, index) => row === 'Hide Rates' ? [index] : []);
    if (rows[0] !== name || hide.length !== 1) return 'preface-mismatch';
    const nights = Math.round((Date.parse(query.checkOut + 'T00:00:00Z') - Date.parse(query.checkIn + 'T00:00:00Z')) / 86400000);
    if (!Number.isSafeInteger(nights) || nights < 1 || nights > 30) return 'segment-shape';
    const segments: string[][] = [];
    let current: string[] = [];
    for (const row of rows.slice(hide[0]! + 1)) {
        current.push(row);
        if (row === 'Select') { segments.push(current); current = []; }
    }
    return !segments.length || current.length || segments.length > marriottRoomRateLimit ? 'segment-shape' : { segments, nights };
}
function flexibleHead(head: string[], checkIn: string): { title: string; cancellation: string; deadline: string } | null {
    const title = head[0]!, rest = head.slice(1);
    if (rest[0] === 'Most Popular') rest.shift();
    const deadline = rest.length === 1 ? marriottCancellationDeadline(rest[0]!) : null;
    return !title || title.length > 160 || marriottRestrictedRateTitle(title) || deadline === null || deadline.slice(0, 10) > checkIn
        ? null : { title, cancellation: rest[0]!, deadline };
}
function cashHead(head:string[],checkIn:string):Pick<MarriottRoomRate,'title'> & ({cancellation:string;deadline:string}|{cancellation:null;deadline:null}) | null {
    const flexible=flexibleHead(head,checkIn);
    if(flexible)return flexible;
    const title=head[0],rest=head.slice(1);
    if(rest[0]==='Most Popular')rest.shift();
    return !title||title==='Most Popular'||/^Free cancellation\b/i.test(title)||title.length>160||marriottRestrictedRateTitle(title)||rest.length
        ? null : {title,cancellation:null,deadline:null};
}
export function parseMarriottRoomOffers(room: MarriottRoomEvidence, query: Pick<HotelQuery, 'checkIn' | 'checkOut'>): MarriottRoomParse {
    let skipped = 0;
    const fail = (reason: MarriottRoomParseFailure): MarriottRoomParse => ({ status: 'unparsed', reason, skipped });
    if (room.name === null)
        return fail('room-unnamed');
    // Only the selected card's changed, complete text: nothing omitted, last plan closed.
    if (room.change !== 'changed' || room.omitted !== 0 || room.rows.at(-1) !== 'Select')
        return fail('rows-incomplete');
    const parts = roomSegments(room.rows, room.name, query);
    if (typeof parts === 'string') return fail(parts);
    const { segments, nights } = parts;
    const rates: MarriottRoomRate[] = [];
    for (const segment of segments) {
        if (segment.length < 7)
            return fail('segment-shape');
        const [fee, audience, nightly, unit, totalRow] = segment.slice(-6);
        const totalText = /^(.+) Total Per Room$/.exec(totalRow!)?.[1], total = totalText === undefined ? null : marriottUsdCents(totalText), perNight = marriottUsdCents(nightly!);
        // A tail that is not exactly this shape means segment boundaries are unproven: stop.
        if (fee !== marriottRoomFeeStatement || !['Member Rate', 'Non-Member Rate', 'Package Rate'].includes(audience!) || unit !== marriottRoomUnit || total === null || perNight === null)
            return fail('segment-shape');
        // Alignment guard only: the displayed nightly is a whole-dollar average (observed
        // truncated: 854 → 284 for 3 nights), so it may differ by under a dollar per night.
        if (Math.abs(perNight * nights - total) >= 100 * nights)
            return fail('segment-shape');
        const head = cashHead(segment.slice(0, -6), query.checkIn);
        if (audience === 'Package Rate' || !head) { skipped++; continue; }
        rates.push({ ...head, audience: audience as MarriottRoomAudience, total: total / 100 });
    }
    return rates.length ? { status: 'parsed', room: room.name, roomCode: marriottRoomCode(room.name), rates, skipped } : fail('no-flexible-rate');
}
// Strict reader of one reward room card read in the site's own points mode (same page and
// card rules as above). After the single "Hide Rates", every segment ends in "Select" and
// is exactly one of:
//   reward: <title>, ["Most Popular"], <one free-cancellation line>, "Member Rate",
//           <integer points>, "Points / Stay", "Select" — the displayed stay points;
//   cash:   the cash tail above (counted as skipped, never read here).
// Any other tail leaves segment boundaries unproven and nothing is priced. A reward rate
// never takes taxes, fees or any amount from a cash segment, and no cash part is inferred.
export type MarriottRoomPointsParseFailure = 'room-unnamed' | 'rows-incomplete' | 'preface-mismatch' | 'segment-shape' | 'no-reward-rate';
export interface MarriottRoomPointsRate {
    title: string;
    points: number;
    cancellation: string;
    deadline: string;
}
export type MarriottRoomPointsParse = {
    status: 'parsed';
    room: string;
    roomCode: string;
    match: 'cash-room' | 'other-room';
    rates: MarriottRoomPointsRate[];
    skipped: number;
} | {
    status: 'unparsed';
    reason: MarriottRoomPointsParseFailure;
    skipped: number;
};
export const marriottRoomPointsUnit = 'Points / Stay', marriottRoomPointsAudience = 'Member Rate';
// Whole points with comma grouping only in valid thousands positions.
export function marriottPoints(text: string): number | null {
    if (!/^(?:[1-9]\d{0,2}(?:,\d{3})+|[1-9]\d*)$/.test(text))
        return null;
    const value = Number(text.replace(/,/g, ''));
    return Number.isSafeInteger(value) && value > 0 && value <= 10000000 ? value : null;
}
export function parseMarriottRoomPoints(room: MarriottRoomPointsEvidence, query: Pick<HotelQuery, 'checkIn' | 'checkOut'>): MarriottRoomPointsParse {
    let skipped = 0;
    const fail = (reason: MarriottRoomPointsParseFailure): MarriottRoomPointsParse => ({ status: 'unparsed', reason, skipped });
    if (typeof room.name !== 'string' || !room.name)
        return fail('room-unnamed');
    if (room.mode !== 'points-checked' || room.change !== 'changed' || room.omitted !== 0 || room.rows.at(-1) !== 'Select')
        return fail('rows-incomplete');
    const parts = roomSegments(room.rows, room.name, query);
    if (typeof parts === 'string') return fail(parts);
    const { segments, nights } = parts;
    const rates: MarriottRoomPointsRate[] = [];
    for (const segment of segments) {
        if (segment.at(-2) === marriottRoomPointsUnit) {
            if (segment.length < 5)
                return fail('segment-shape');
            const [audience, pointsText] = segment.slice(-4, -2), points = marriottPoints(pointsText!), head = segment.slice(0, -4);
            // A points tail must be exactly the observed one; cash wording inside it is never a reward rate.
            if (audience !== marriottRoomPointsAudience || points === null || head.some(row => row === marriottRoomFeeStatement || row === marriottRoomUnit || /Total Per Room$/.test(row)))
                return fail('segment-shape');
            const flexible = flexibleHead(head, query.checkIn);
            if (!flexible) { skipped++; continue; }
            rates.push({ ...flexible, points });
            continue;
        }
        // A cash segment: only its exact tail shape is checked, so the boundaries are proven.
        if (segment.length < 7)
            return fail('segment-shape');
        const [fee, audience, nightly, unit, totalRow] = segment.slice(-6), totalText = /^(.+) Total Per Room$/.exec(totalRow!)?.[1];
        if (fee !== marriottRoomFeeStatement || !['Member Rate', 'Non-Member Rate', 'Package Rate'].includes(audience!) || unit !== marriottRoomUnit || totalText === undefined || marriottUsdCents(totalText) === null || marriottUsdCents(nightly!) === null)
            return fail('segment-shape');
        skipped++;
    }
    return rates.length ? { status: 'parsed', room: room.name, roomCode: marriottRoomCode(room.name), match: room.match, rates, skipped } : fail('no-reward-rate');
}

// ---- Live 2026-10-19 room cards ([data-testid="RateCardV2"]) ----
// The harness reads each card's parts by element (connector-rooms.ts) and records them as canonical
// rows: [room name, tax-control row, "Rates from", "<n>USD Avg / Night", [fee label], "<t> Total Per
// Room", "View Rates" | "Hide Rates", then per expanded rate: "Rate: <title>", ["Most Popular"],
// ["Description: …"], [fee label], <audience>, "<n>USD Avg / Night", "<t> Total Per Room", "Select"].
// Observed: no cancellation line on flexible rates; prices reflect the page's "Show with taxes and
// fees" control, whose state is recorded only when the checkbox is proven checked.
export const marriottCardTaxesChecked = 'Show with taxes and fees: checked', marriottCardTaxesUnverified = 'Show with taxes and fees: not proven checked';
export const marriottCardRatePrefix = 'Rate: ', marriottCardDescriptionPrefix = 'Description: ';
/** A flexible plan: not prepaid/non-refundable and no package-like extras (used only to pick the Rate
 * Details dialogs worth opening first; every plan is listed). */
export const marriottCardFlexible = (title: string, description: string) => !marriottRestrictedRateTitle(title) && !marriottRestrictedRateTitle(description) && !/package|breakfast|resort credit|parking/i.test(title + ' ' + description);
/** What a rate states it includes (its title or description, as displayed), from a fixed vocabulary. */
const inclusionTerms: [string, RegExp][] = [['breakfast', /breakfast/i], ['parking', /parking/i], ['resort credit', /resort credit/i], ['dining credit', /dining credit|food (?:and|&) beverage credit|f&b credit/i], ['property credit', /property credit|hotel credit/i], ['bonus points', /bonus points|extra points/i], ['package', /package/i]];
export const marriottRateInclusions = (title: string, description: string | null): string[] => inclusionTerms.filter(([, pattern]) => pattern.test(title + ' ' + (description ?? ''))).map(([term]) => term);
/** A listed rate's cancellation: a prepay / non-refundable title or description is non-refundable
 * whatever line it carries (observed "Prepay Non-Refundable Non-Changeable" beside a "Free
 * cancellation before …" line); otherwise its own line or Rate Details sentence, else not captured. */
export function marriottRateCancellation(title: string, description: string | null, policy: string | null, checkIn: string): MarriottCardCancellation {
    if (marriottRestrictedRateTitle(title) || marriottRestrictedRateTitle(description ?? '')) return {refundable: false, description: policy && /non-?refundable|no refund/i.test(policy) ? policy : title};
    return policy === null ? {} : marriottPolicyCancellation(policy, checkIn);
}
/** Rates listed per room card (bounded by the card's canonical rows). */
export const marriottCardRateLimit = 40;
export const isMarriottCardRows = (rows: readonly string[]) => rows[1] === marriottCardTaxesChecked || rows[1] === marriottCardTaxesUnverified;
export type MarriottCardTaxes = 'checked' | 'unverified';
/** A card rate's cancellation as read from its own "Rate Details" dialog (connector-room-modes.ts):
 * empty when not captured. */
export interface MarriottCardCancellation {refundable?: boolean; description?: string; deadline?: string}
/** One listed rate of a card: its title, audience label (rate type) and description as displayed, the
 * inclusions it states and its cancellation. */
export type MarriottCardRate = {title: string; audience: string; description: string | null; inclusions: string[]; total: number; cancellation: MarriottCardCancellation};
export const marriottCardCancellationPrefix = 'Cancellation: ';
const monthIndex = (name: string) => months.findIndex(m => name.slice(0, 3).toLowerCase() === m.toLowerCase());
/** The cancellation sentence of a rate's details dialog. Free cancellation up to a displayed date
 * (optionally a hotel-local clock time) is refundable with that deadline (dates after check-in are not
 * a deadline); a non-refundable statement is non-refundable; any other policy text is kept as its
 * description only (refundability unverified). Forms: the room-list lines above, and dialog wording
 * such as "You may cancel your reservation for no charge until 11:59 PM hotel time on Monday,
 * November 2, 2026" or "… before 2 November, 2026". */
export function marriottPolicyCancellation(text: string, checkIn: string): MarriottCardCancellation {
    const description = text.replace(/\s+/g, ' ').trim();
    if (!description) return {};
    if (/non-?refundable|no refunds?\b|not (?:be )?refund|cannot be cancel/i.test(description)) return {refundable: false, description};
    const listed = marriottCancellationDeadline(description);
    if (listed) return listed.slice(0, 10) <= checkIn ? {refundable: true, description, deadline: listed} : {description};
    if (!/cancel/i.test(description) || !/no charge|free of charge|without (?:a |any )?(?:charge|penalty|fee)|free cancellation|no cancellation (?:fee|charge)/i.test(description)) return {description};
    const month = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
    const clock = /(?:until|before|by)\s+(\d{1,2}):(\d\d)\s*([AP])\.?M\.?/i.exec(description);
    const md = new RegExp(`(?:until|before|by|on|through)\\b[^.]*?\\b${month}\\.?\\s+(\\d{1,2}),?\\s+(\\d{4})`, 'i').exec(description);
    const dm = new RegExp(`(?:until|before|by|on|through)\\b[^.]*?\\b(\\d{1,2})\\s+${month}\\.?,?\\s+(\\d{4})`, 'i').exec(description);
    const date = md ? {month: monthIndex(md[1]!), day: Number(md[2]), year: Number(md[3])} : dm ? {month: monthIndex(dm[2]!), day: Number(dm[1]), year: Number(dm[3])} : null;
    if (!date || date.month < 0) return {description};
    const day = `${date.year}-${two(date.month + 1)}-${two(date.day)}`, parsed = new Date(day + 'T00:00:00Z');
    if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== day || day > checkIn) return {description};
    const hour = clock ? Number(clock[1]) : null;
    if (clock && (hour! < 1 || hour! > 12)) return {description};
    const deadline = clock ? `${day}T${two(hour! % 12 + (clock[3]!.toUpperCase() === 'P' ? 12 : 0))}:${clock[2]}` : day;
    return {refundable: true, description, deadline};
}
export type MarriottCardParse = {
    status: 'parsed'; quote: 'rates'; room: string; roomCode: string; taxes: MarriottCardTaxes; feeLabel: string | null; rates: MarriottCardRate[]; skipped: number; omitted: number;
} | {
    status: 'parsed'; quote: 'from'; room: string; roomCode: string; taxes: MarriottCardTaxes; feeLabel: string | null; total: number; skipped: number;
} | {status: 'unparsed'; reason: MarriottRoomParseFailure; skipped: number};
const nightlyRow = (row: string | undefined) => { const m = /^(.+?)\s?USD Avg \/ Night$/.exec(row ?? ''); return m ? marriottUsdCents(m[1]!) : null; };
const totalRow = (row: string | undefined) => { const m = /^(.+) Total Per Room$/.exec(row ?? ''); return m ? marriottUsdCents(m[1]!) : null; };
// The card's taxes-label: live 2026-10-19 "Includes 30 USD Destination Fee" (unchecked taxes); its wording under
// the checked taxes control is not sampled yet, so any "Includes …" label is kept as displayed.
const feeRow = (row: string | undefined) => !!row && /^Includes [A-Za-z0-9 ,.$&\/-]{1,100}$/.test(row);
/** The live card rows: every expanded rate (each total proven against its nightly figure and
 * the nights); when the card was not expanded or its rates do not parse, the card's own from-price
 * stay total ("Rates from" … "Total Per Room", possibly a restricted rate). */
export function parseMarriottRoomCards(room: MarriottRoomEvidence, query: Pick<HotelQuery, 'checkIn' | 'checkOut'>): MarriottCardParse {
    let skipped = 0;
    const fail = (reason: MarriottRoomParseFailure): MarriottCardParse => ({status: 'unparsed', reason, skipped});
    if (room.name === null) return fail('room-unnamed');
    const rows = room.rows;
    // `omitted`: whole rates left out by the row bounds (the listed ones are complete segments).
    if (rows[0] !== room.name || !isMarriottCardRows(rows)) return fail('rows-incomplete');
    const taxes: MarriottCardTaxes = rows[1] === marriottCardTaxesChecked ? 'checked' : 'unverified';
    const nights = Math.round((Date.parse(query.checkOut + 'T00:00:00Z') - Date.parse(query.checkIn + 'T00:00:00Z')) / 86400000);
    if (!Number.isSafeInteger(nights) || nights < 1 || nights > 30) return fail('segment-shape');
    const aligned = (nightly: number, total: number) => Math.abs(nightly * nights - total) < 100 * nights;
    // Summary: "Rates from", nightly, [fee], total, button.
    let i = 2;
    if (rows[i++] !== 'Rates from') return fail('preface-mismatch');
    const fromNightly = nightlyRow(rows[i++]);
    const feeLabel = feeRow(rows[i]) ? rows[i++]! : null;
    const fromTotal = totalRow(rows[i++]), button = rows[i++];
    if (fromNightly === null || fromTotal === null || !aligned(fromNightly, fromTotal) || !['View Rates', 'Hide Rates'].includes(button ?? '')) return fail('preface-mismatch');
    const code = marriottRoomCode(room.name);
    const from = (): MarriottCardParse => ({status: 'parsed', quote: 'from', room: room.name!, roomCode: code, taxes, feeLabel, total: fromTotal / 100, skipped});
    if (i === rows.length) return from();
    // Expanded rates that do not parse (or hold no flexible rate) fall back to the card's own from-price.
    if (button !== 'Hide Rates' || room.change !== 'changed') return from();
    const rates: MarriottCardRate[] = [];
    while (i < rows.length) {
        const title = rows[i]?.startsWith(marriottCardRatePrefix) ? rows[i++]!.slice(marriottCardRatePrefix.length) : null;
        if (!title) return from();
        if (rows[i] === 'Most Popular') i++;
        const description = rows[i]?.startsWith(marriottCardDescriptionPrefix) ? rows[i++]!.slice(marriottCardDescriptionPrefix.length) : '';
        if (feeRow(rows[i])) i++;
        const audience = rows[i++], nightly = nightlyRow(rows[i++]), total = totalRow(rows[i++]);
        const policy = rows[i]?.startsWith(marriottCardCancellationPrefix) ? rows[i++]!.slice(marriottCardCancellationPrefix.length) : null;
        if (rows[i++] !== 'Select' || nightly === null || total === null || !aligned(nightly, total) || !audience) return from();
        // Every rate the card lists (member, non-member, package, prepay / non-refundable), labelled.
        rates.push({title, audience, description: description || null, inclusions: marriottRateInclusions(title, description || null), total: total / 100, cancellation: marriottRateCancellation(title, description || null, policy, query.checkIn)});
        if (rates.length > marriottCardRateLimit) return from();
    }
    return rates.length ? {status: 'parsed', quote: 'rates', room: room.name, roomCode: code, taxes, feeLabel, rates, skipped, omitted: room.omitted} : from();
}

// ---- Live room cards in the site's points mode (header "Use Points/Awards", connector-room-modes.ts) ----
// Canonical rows: [room name, marriottPointsCardMode, "Summary: <collapsed card text>", "View Rates" |
// "Hide Rates", then per rate: "Rate: <title>", ["Most Popular"], ["Description: …"], "Offer: <the rate's
// own text after its title>", ["Cancellation: …"], "Select"]. The points layout is not sampled yet: a
// rate prices only when its offer text shows one explicit stay figure in points ("N Points / Stay",
// "N Total Points", "N Points Total" or "N Total Per Room" beside a Points figure) and no cash part.
export const marriottPointsCardMode = 'Use Points/Awards: points mode shown';
export const marriottCardOfferPrefix = 'Offer: ', marriottCardSummaryPrefix = 'Summary: ';
export const isMarriottPointsCardRows = (rows: readonly string[]) => rows[1] === marriottPointsCardMode;
export interface MarriottPointsCardRate {title: string; points: number; label: string; description: string | null; inclusions: string[]; cancellation: MarriottCardCancellation}
export type MarriottPointsCardParse = {status: 'parsed'; room: string; roomCode: string; match: 'cash-room' | 'other-room'; rates: MarriottPointsCardRate[]; skipped: number; omitted: number}
    | {status: 'unparsed'; reason: MarriottRoomPointsParseFailure; skipped: number};
const pointsFigure = '((?:[1-9]\\d{0,2}(?:,\\d{3})+)|(?:[1-9]\\d*))';
const stayPoints = [new RegExp(`${pointsFigure}\\s?(Points\\s?/\\s?Stay)`, 'i'), new RegExp(`${pointsFigure}\\s?(Total Points)`, 'i'), new RegExp(`${pointsFigure}\\s?(Points Total)`, 'i'), new RegExp(`${pointsFigure}\\s?(Total Per Room)`, 'i')];
/** One explicit stay figure in points of a rate's offer text, or null (cash part, per-night only, ambiguous). */
export function marriottOfferStayPoints(text: string): {points: number; label: string} | null {
    // The card's own destination-fee label ("Includes 30 USD Destination Fee", live 2026-10-20 points
    // slides "30 USD daily Destination Fee") is no cash part of the reward rate.
    const offer = text.replace(/(?:Includes )?[\d,]+(?:\.\d{2})? USD [A-Za-z ]{1,40} Fee\b/g, ' ');
    if (!/points/i.test(offer) || /USD|\$|\bcash\b/i.test(offer)) return null;
    for (const pattern of stayPoints) {
        const all = [...offer.matchAll(new RegExp(pattern.source, 'gi'))];
        if (!all.length) continue;
        const values = new Set(all.map(m => m[1]!));
        if (values.size !== 1) return null;
        const points = marriottPoints(all[0]![1]!);
        return points === null ? null : {points, label: all[0]![2]!.replace(/\s+/g, ' ')};
    }
    return null;
}
export function parseMarriottPointsCards(room: MarriottRoomPointsEvidence, query: Pick<HotelQuery, 'checkIn' | 'checkOut'>): MarriottPointsCardParse {
    let skipped = 0;
    const fail = (reason: MarriottRoomPointsParseFailure): MarriottPointsCardParse => ({status: 'unparsed', reason, skipped});
    const rows = room.rows;
    if (!room.name || rows[0] !== room.name || !isMarriottPointsCardRows(rows)) return fail('room-unnamed');
    if (room.change !== 'changed' || rows.at(-1) !== 'Select') return fail('rows-incomplete');
    let i = 2;
    if (rows[i]?.startsWith(marriottCardSummaryPrefix)) i++;
    if (rows[i++] !== 'Hide Rates') return fail('preface-mismatch');
    const rates: MarriottPointsCardRate[] = [];
    while (i < rows.length) {
        const title = rows[i]?.startsWith(marriottCardRatePrefix) ? rows[i++]!.slice(marriottCardRatePrefix.length) : null;
        if (!title) return fail('segment-shape');
        if (rows[i] === 'Most Popular') i++;
        const description = rows[i]?.startsWith(marriottCardDescriptionPrefix) ? rows[i++]!.slice(marriottCardDescriptionPrefix.length) : '';
        const offer = rows[i]?.startsWith(marriottCardOfferPrefix) ? rows[i++]!.slice(marriottCardOfferPrefix.length) : null;
        const policy = rows[i]?.startsWith(marriottCardCancellationPrefix) ? rows[i++]!.slice(marriottCardCancellationPrefix.length) : null;
        if (offer === null || rows[i++] !== 'Select') return fail('segment-shape');
        // Every reward rate with one displayed stay figure in points, labelled; a rate with a cash part
        // (points + cash, unsampled) or a per-night figure only is counted, not priced.
        const stay = marriottOfferStayPoints(offer);
        if (!stay) { skipped++; continue; }
        rates.push({title, points: stay.points, label: stay.label, description: description || null, inclusions: marriottRateInclusions(title, description || null), cancellation: marriottRateCancellation(title, description || null, policy, query.checkIn)});
        if (rates.length > marriottCardRateLimit) return fail('segment-shape');
    }
    return rates.length ? {status: 'parsed', room: room.name, roomCode: marriottRoomCode(room.name), match: room.match, rates, skipped, omitted: room.omitted} : fail('no-reward-rate');
}
