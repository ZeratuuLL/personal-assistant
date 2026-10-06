import { createHash } from 'node:crypto';
import type { MarriottRoomEvidence, MarriottRoomPointsEvidence } from '../../../../browser-extension/src/hotel/providers/marriott/protocol.js';
import type { HotelQuery } from '../../types.js';
// Strict reader of one selected Marriott room card's public rows (observed live on
// /reservation/rateListMenu.mi with "Show with taxes and fees" checked):
//   <room name> … headline "Rates from" preface … "Hide Rates", then rate segments that
//   each end in: "Taxes and all fees included", <audience>, <nightly>, "USD Avg / Night",
//   "<total> Total Per Room", "Select".
// Only Member/Non-Member segments whose head is the title, an optional "Most Popular"
// badge and exactly one free-cancellation line (a date, or a hotel-local time on a date)
// become rates. Prepay, non-refundable, package and any other head are skipped and
// counted, never reinterpreted. The displayed stay total
// is the price; the nightly figure only guards segment alignment and is never used.
export type MarriottRoomParseFailure = 'room-unnamed' | 'rows-incomplete' | 'preface-mismatch' | 'segment-shape' | 'no-flexible-rate';
export type MarriottRoomAudience = 'Member Rate' | 'Non-Member Rate';
export interface MarriottRoomRate {
    title: string;
    audience: MarriottRoomAudience;
    total: number;
    cancellation: string;
    deadline: string;
}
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
function deadlineParts(deadline: string): {
    date: Date;
    hour: number | null;
    minute: number;
} | null {
    const m = /^(\d{4})-(\d{2})-(\d{2})(?:T([01]\d|2[0-3]):([0-5]\d))?$/.exec(deadline);
    if (!m)
        return null;
    const date = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
    if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== deadline.slice(0, 10))
        return null;
    return { date, hour: m[4] === undefined ? null : Number(m[4]), minute: Number(m[5] ?? '0') };
}
// The exact displayed policy line for a deadline, in whichever of the two observed forms.
export function marriottCancellationText(deadline: string): string | null {
    const p = deadlineParts(deadline);
    if (!p)
        return null;
    const month = months[p.date.getUTCMonth()], day = p.date.getUTCDate(), year = p.date.getUTCFullYear();
    if (p.hour === null)
        return `Free cancellation before or on ${month} ${day}, ${year}`;
    return `Free cancellation before ${two(p.hour % 12 || 12)}:${two(p.minute)} ${p.hour < 12 ? 'AM' : 'PM'} hotel time on ${weekdays[p.date.getUTCDay()]}, ${two(day)} ${month}, ${year}`;
}
// "cancel by 2026-11-21" or "cancel before 2026-11-21 17:59 hotel time"; null if malformed.
export function marriottCancellationLabel(deadline: string): string | null {
    const p = deadlineParts(deadline);
    if (!p)
        return null;
    return p.hour === null ? 'cancel by ' + deadline : `cancel before ${deadline.replace('T', ' ')} hotel time`;
}
export const marriottTimedDeadline = (deadline: string) => deadlineParts(deadline)?.hour != null;
// Rate titles that name prepay or non-refundable terms are never flexible, whatever
// policy line they carry (observed: "Prepay Non-Refundable Non-Changeable" with a
// "Free cancellation before … hotel time" line).
export function marriottRestrictedRateTitle(title: string): boolean { return /prepay|non[- ]?refundable|non[- ]?changeable/i.test(title); }
function cancellationDeadline(text: string): string | null {
    const dated = /^Free cancellation before or on (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) ([1-9]|[12]\d|3[01]), (\d{4})$/.exec(text);
    const timed = /^Free cancellation before (0[1-9]|1[0-2]):([0-5]\d) (AM|PM) hotel time on (?:Sun|Mon|Tue|Wed|Thu|Fri|Sat), (0[1-9]|[12]\d|3[01]) (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec), (\d{4})$/.exec(text);
    const deadline = dated ? `${dated[3]}-${two(months.indexOf(dated[1]!) + 1)}-${two(Number(dated[2]))}` :
        timed ? `${timed[6]}-${two(months.indexOf(timed[5]!) + 1)}-${timed[4]}T${two(Number(timed[1]) % 12 + (timed[3] === 'PM' ? 12 : 0))}:${timed[2]}` : null;
    // Real calendar date only (Nov 31 fails), and the text must agree exactly, so the
    // weekday, zero padding and 12-hour clock are all checked by the round trip.
    return deadline !== null && marriottCancellationText(deadline) === text ? deadline : null;
}
export function parseMarriottRoomOffers(room: MarriottRoomEvidence, query: Pick<HotelQuery, 'checkIn' | 'checkOut'>): MarriottRoomParse {
    let skipped = 0;
    const fail = (reason: MarriottRoomParseFailure): MarriottRoomParse => ({ status: 'unparsed', reason, skipped });
    if (room.name === null)
        return fail('room-unnamed');
    // Only the selected card's changed, complete text: nothing omitted, last plan closed.
    if (room.change !== 'changed' || room.omitted !== 0 || room.rows.at(-1) !== 'Select')
        return fail('rows-incomplete');
    const hide = room.rows.flatMap((row, index) => row === 'Hide Rates' ? [index] : []);
    // The headline "Rates from" preface before "Hide Rates" is never priced.
    if (room.rows[0] !== room.name || hide.length !== 1)
        return fail('preface-mismatch');
    const nights = Math.round((Date.parse(query.checkOut + 'T00:00:00Z') - Date.parse(query.checkIn + 'T00:00:00Z')) / 86400000);
    if (!Number.isSafeInteger(nights) || nights < 1 || nights > 30)
        return fail('segment-shape');
    const segments: string[][] = [];
    let current: string[] = [];
    for (const row of room.rows.slice(hide[0]! + 1)) {
        current.push(row);
        if (row === 'Select') {
            segments.push(current);
            current = [];
        }
    }
    if (!segments.length || current.length || segments.length > marriottRoomRateLimit)
        return fail('segment-shape');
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
        const head = segment.slice(0, -6), title = head[0]!, rest = head.slice(1);
        if (rest[0] === 'Most Popular')
            rest.shift();
        const deadline = rest.length === 1 ? cancellationDeadline(rest[0]!) : null;
        // The cutoff's calendar date may be the check-in day itself but never after it.
        if (audience === 'Package Rate' || !title || title.length > 160 || marriottRestrictedRateTitle(title) || deadline === null || deadline.slice(0, 10) > query.checkIn) {
            skipped++;
            continue;
        }
        rates.push({ title, audience: audience as MarriottRoomAudience, total: total / 100, cancellation: rest[0]!, deadline });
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
    const hide = room.rows.flatMap((row, index) => row === 'Hide Rates' ? [index] : []);
    // The headline "Rates from … Points / Stay" preface before "Hide Rates" is never priced.
    if (room.rows[0] !== room.name || hide.length !== 1)
        return fail('preface-mismatch');
    const nights = Math.round((Date.parse(query.checkOut + 'T00:00:00Z') - Date.parse(query.checkIn + 'T00:00:00Z')) / 86400000);
    if (!Number.isSafeInteger(nights) || nights < 1 || nights > 30)
        return fail('segment-shape');
    const segments: string[][] = [];
    let current: string[] = [];
    for (const row of room.rows.slice(hide[0]! + 1)) {
        current.push(row);
        if (row === 'Select') {
            segments.push(current);
            current = [];
        }
    }
    if (!segments.length || current.length || segments.length > marriottRoomRateLimit)
        return fail('segment-shape');
    const rates: MarriottRoomPointsRate[] = [];
    for (const segment of segments) {
        if (segment.at(-2) === marriottRoomPointsUnit) {
            if (segment.length < 5)
                return fail('segment-shape');
            const [audience, pointsText] = segment.slice(-4, -2), points = marriottPoints(pointsText!), head = segment.slice(0, -4);
            // A points tail must be exactly the observed one; cash wording inside it is never a reward rate.
            if (audience !== marriottRoomPointsAudience || points === null || head.some(row => row === marriottRoomFeeStatement || row === marriottRoomUnit || /Total Per Room$/.test(row)))
                return fail('segment-shape');
            const title = head[0]!, rest = head.slice(1);
            if (rest[0] === 'Most Popular')
                rest.shift();
            const deadline = rest.length === 1 ? cancellationDeadline(rest[0]!) : null;
            if (!title || title.length > 160 || marriottRestrictedRateTitle(title) || deadline === null || deadline.slice(0, 10) > query.checkIn) {
                skipped++;
                continue;
            }
            rates.push({ title, points, cancellation: rest[0]!, deadline });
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
