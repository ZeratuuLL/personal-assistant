// The verified hotel's public room page in the site's own points mode, one mode per
// injection. `inspect` only reads; `select-points` clicks the unique public
// `useRewardsPoints` checkbox once and only while it is unchecked; `submit-points` clicks
// the search form's one native submit control once and only while the box is checked:
// "Update Search" (data-testid shop-FindBtn, as on the results page) or the room page's
// structurally bound "Update"; `open-search` clicks the header's one
// native "Edit" control (outside every bounded room card) once to open that search form,
// never typing into or changing any date, guest or destination field; `read` observes one
// named reward room card, clicking its "View Rates" once or, when the card is already open
// ("Hide Rates"), clicking nothing. A checked box proves the control mode only: card text
// is evidence for a later parser, never a reward price. The cash reader is separate and
// unchanged; this reader never needs or clicks the tax checkbox, Select, Reserve or Book.
import type { MarriottRoomRatesQuery } from './room-rates-page.js';
import { validMarriottRoomRows } from './room-rates-page.js';
export type MarriottRoomPointsMode = 'inspect' | 'open-search' | 'select-points' | 'submit-points' | 'read';
export type MarriottRoomPointsFailure = 'header-mismatch' | 'points-control-unverified' | 'points-mode-active' | 'points-mode-unverified' | 'room-missing' | 'room-replaced' | 'context-changed';
// `form`: exactly one qualifying visible public submit control of the search form is present.
export type MarriottRoomPointsPageResult = {
    outcome: 'ready';
    points: boolean;
    form: boolean;
} | {
    outcome: 'issued' | 'not-needed';
} | {
    outcome: 'rows';
    change: 'changed' | 'unchanged' | 'unstable';
    room: string;
    match: 'cash-room' | 'other-room';
    open: 'expanded' | 'already-open';
    rows: string[];
    omitted: number;
} | {
    outcome: MarriottRoomPointsFailure;
};
const failures: MarriottRoomPointsFailure[] = ['header-mismatch', 'points-control-unverified', 'points-mode-active', 'points-mode-unverified', 'room-missing', 'room-replaced', 'context-changed'];
export function validMarriottRoomPointsName(v: unknown): v is string { return typeof v === 'string' && v.length > 0 && v.length <= 160 && !/[\x00-\x1f\x7f]/.test(v); }
export function validMarriottRoomPointsPageResult(value: unknown, mode: MarriottRoomPointsMode): value is MarriottRoomPointsPageResult {
    if (!value || typeof value !== 'object' || Array.isArray(value))
        return false;
    const v = value as Record<string, unknown>, keys = Object.keys(v).sort().join(',');
    if (failures.includes(v.outcome as MarriottRoomPointsFailure))
        return keys === 'outcome';
    if (mode === 'inspect')
        return v.outcome === 'ready' && keys === 'form,outcome,points' && typeof v.points === 'boolean' && typeof v.form === 'boolean';
    if (mode === 'open-search')
        return ['issued', 'not-needed'].includes(String(v.outcome)) && keys === 'outcome';
    if (mode === 'select-points' || mode === 'submit-points')
        return v.outcome === 'issued' && keys === 'outcome';
    return v.outcome === 'rows' && keys === 'change,match,omitted,open,outcome,room,rows' && ['changed', 'unchanged', 'unstable'].includes(String(v.change)) && ['cash-room', 'other-room'].includes(String(v.match)) && ['expanded', 'already-open'].includes(String(v.open)) && validMarriottRoomPointsName(v.room) && validMarriottRoomRows(v.rows) && Number.isSafeInteger(v.omitted) && Number(v.omitted) >= 0 && Number(v.omitted) <= 10000;
}
// Serialized alone in ISOLATED on one pinned room page. `preferred` is the proven cash room
// name (or null) and `cashRows` its captured cash text: unchanged cash text is never
// promoted into points evidence. `deadline` bounds the `read` observation.
export async function marriottRoomPointsPage(href: string, query: MarriottRoomRatesQuery, hotel: string, mode: MarriottRoomPointsMode, preferred: string | null = null, cashRows: string[] | null = null, deadline = 0): Promise<MarriottRoomPointsPageResult> {
    // Bounds repeated from marriott-room-rates-page.ts because this function is serialized alone.
    const rowLimit = 120, rowLength = 240, rowBytes = 6144, observeMs = 8000;
    const original = document, fail = (outcome: MarriottRoomPointsFailure) => ({ outcome });
    const same = () => document === original && document.readyState === 'complete' && location.href === href;
    const accountContext = /[\w.+-]+@[\w.-]+\.[a-z]{2,}|bearer\s|(?:api[_-]?key|token|secret|authorization)\s*[:=]|(?:access|refresh|session)[_-]?token|eyJ[A-Za-z0-9_-]{16}|account|profile|password|passcode|credential|username|e-?mail|authenticat|sign[\s_-]?(?:in|out)|log[\s_-]?(?:in|out)|register|enroll|confirmation|receipt|checkout|recent|history/i;
    const privateRow = /[\x00-\x1f\x7f]|[\w.+-]+@[\w.-]+\.[a-z]{2,}|bearer\s|(?:api[_-]?key|token|secret|authorization)\s*[:=]|(?:access|refresh|session)[_-]?token|eyJ[A-Za-z0-9_-]{16}|\d{7,}|account|profile|password|passcode|credential|username|e-?mail|authenticat|sign[\s_-]?(?:in|out)|log[\s_-]?(?:in|out)|[<>]|https?:\/\//i;
    const sensitive = (e: Element) => {
        if (!['INPUT', 'SELECT', 'TEXTAREA', 'BUTTON'].includes(e.tagName))
            return false;
        const type = (e.getAttribute('type') ?? '').toLowerCase(), autocomplete = e.getAttribute('autocomplete') ?? '';
        return ['password', 'email', 'tel'].includes(type) || e.tagName === 'TEXTAREA' || autocomplete.length > 256 || autocomplete.split(/\s+/).some(token => /^(?:cc-.*|current-password|new-password|one-time-code|username|email|tel.*|given-name|family-name|name|street-address|postal-code)$/i.test(token));
    };
    const skipped = new Set(['SCRIPT', 'STYLE', 'TEMPLATE', 'NOSCRIPT', 'IFRAME', 'INPUT', 'SELECT', 'TEXTAREA', 'SVG']);
    const normalize = (s: string) => s.normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();
    const enabled = (e: Element) => !e.matches(':disabled') && e.getAttribute('aria-disabled') !== 'true';
    const checkedOf = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'checked')?.get;
    const day = (v: string) => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v); if (!m)
        return null; const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))); return Number.isNaN(d.getTime()) ? null : d; };
    const label = (d: Date) => ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d.getUTCDay()]! + ',\\s*' + ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getUTCMonth()]! + '\\s+' + d.getUTCDate();
    // A fresh view per call (DOM sets, visibility and public-context caches rebuilt) that
    // re-verifies the hotel, month/day dates with nights and occupancy in either known header
    // form (collapsed "Stay Dates" or expanded "CHECK IN"/"CHECK OUT", each wholly correct
    // when present), and finds the one visible public `useRewardsPoints` box (hidden
    // responsive copies are ignored; two visible ones are refused). The tax box is unused.
    const view = (dates: {
        stay: RegExp;
        checkIn: RegExp;
        checkOut: RegExp;
    }, guestsPattern: RegExp) => {
        const all = [...document.querySelectorAll('*')];
        if (all.length > 8000)
            return fail('points-control-unverified');
        const sensitiveControls = all.filter(sensitive), authForms = new Set<Element>();
        for (const e of sensitiveControls) {
            const form = (e as HTMLInputElement).form;
            if (form)
                authForms.add(form);
        }
        const visibleCache = new Map<Element, boolean>(), contextCache = new Map<Element, boolean>();
        const visible = (e: Element): boolean => {
            if (visibleCache.has(e))
                return visibleCache.get(e)!;
            let current: Element | null = e, n = 0, ok = true;
            while (current) {
                if (++n > 64) {
                    ok = false;
                    break;
                }
                const style = getComputedStyle(current);
                if (current.hasAttribute('hidden') || current.getAttribute('aria-hidden') === 'true' || style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') {
                    ok = false;
                    break;
                }
                current = current.parentElement;
            }
            if (ok && e.getClientRects().length === 0)
                ok = false;
            visibleCache.set(e, ok);
            return ok;
        };
        const publicContext = (e: Element): boolean => {
            if (contextCache.has(e))
                return contextCache.get(e)!;
            let current: Element | null = e, n = 0, ok = true;
            while (current) {
                if (++n > 64 || authForms.has(current) || current.tagName === 'FOOTER') {
                    ok = false;
                    break;
                }
                for (const attr of ['id', 'name', 'role', 'aria-label', 'data-testid', 'autocomplete', ...(current.tagName === 'FORM' ? ['action'] : [])]) {
                    const v = current.getAttribute(attr);
                    if (v !== null && (v.length > 512 || accountContext.test(v))) {
                        ok = false;
                        break;
                    }
                }
                const classes = current.getAttribute('class') ?? '';
                if (ok && classes.length <= 2048 && /(?:^|[\s_-])(?:account|profile|password|credential|login|signin|payment-form|recent|history)(?:$|[\s_-])/i.test(classes))
                    ok = false;
                if (!ok)
                    break;
                current = current.parentElement;
            }
            contextCache.set(e, ok);
            return ok;
        };
        // `named` false reads only the visible text, never an aria-label or title.
        const text = (e: Element, max = 256, named = true): string | null => {
            if (!visible(e) || !publicContext(e))
                return null;
            if (named)
                for (const attr of ['aria-label', 'title']) {
                    const v = e.getAttribute(attr);
                    if (v !== null && v.trim() !== '') {
                        const s = v.replace(/\s+/g, ' ').trim();
                        return s.length <= max && !privateRow.test(s) ? s : null;
                    }
                }
            const queue: Node[] = [e];
            let raw = '', nodes = 0;
            while (queue.length) {
                const node = queue.pop()!;
                if (++nodes > 512)
                    return null;
                if (node.nodeType === 1) {
                    const child = node as Element;
                    if (skipped.has(child.tagName.toUpperCase()) || !visible(child) || !publicContext(child))
                        continue;
                    for (let i = child.childNodes.length - 1; i >= 0; i--)
                        queue.push(child.childNodes[i]!);
                }
                else if (node.nodeType === 3) {
                    raw += node.nodeValue ?? '';
                    if (raw.length > 2048)
                        return null;
                }
            }
            const s = raw.replace(/\s+/g, ' ').trim();
            return s && s.length <= max && !privateRow.test(s) ? s : null;
        };
        const headings = all.filter(e => /^H[1-6]$/.test(e.tagName) || e.getAttribute('role') === 'heading');
        const hotelHeadings = headings.filter(e => { const s = text(e); return s !== null && normalize(s) === normalize(hotel); });
        const buttons = all.filter(e => e.tagName === 'BUTTON' && visible(e) && publicContext(e)), labels = new Map(buttons.map(e => [e, text(e)]));
        const labelled = (prefix: RegExp) => buttons.filter(e => prefix.test(labels.get(e) ?? ''));
        const exact = (group: Element[], pattern: RegExp) => group.every(e => pattern.test(labels.get(e) ?? ''));
        const stays = labelled(/^Stay Dates\b/i), ins = labelled(/^CHECK IN\b/i), outs = labelled(/^CHECK OUT\b/i), guests = labelled(/^\d+\s+Rooms?,\s*\d+\s+Guests?$/i);
        const stayOk = stays.length === 1 && exact(stays, dates.stay), checkOk = ins.length === 1 && outs.length === 1 && exact(ins, dates.checkIn) && exact(outs, dates.checkOut), checkAbsent = !ins.length && !outs.length;
        const datesOk = stayOk && (checkOk || checkAbsent) || !stays.length && checkOk;
        if (hotelHeadings.length !== 1 || !datesOk || guests.length < 1 || guests.length > 2 || !exact(guests, guestsPattern))
            return fail('header-mismatch');
        const boxes = (all.filter(e => e.tagName === 'INPUT' && (e.getAttribute('type') ?? '').toLowerCase() === 'checkbox' && e.getAttribute('name') === 'useRewardsPoints') as HTMLInputElement[]).filter(e => visible(e) && publicContext(e));
        if (boxes.length !== 1 || !checkedOf)
            return fail('points-control-unverified');
        const box = boxes[0]!;
        const taxBoxes = all.filter(e => e.id === 'Showwithtaxesandfees');
        const roomButtons = buttons.filter(e => e.getAttribute('data-testid') === 'rate-button');
        const pageLevel = [box, hotelHeadings[0]!, ...taxBoxes];
        const allowed = (e: Element) => publicContext(e) && !pageLevel.some(p => e.contains(p)) && !sensitiveControls.some(c => e.contains(c));
        const roomHeadings = (root: Element) => new Set(headings.filter(h => root.contains(h)).map(h => text(h, 160)).filter((s): s is string => s !== null && normalize(s) !== normalize(hotel) && normalize(s) !== 'select a room and rate').map(normalize));
        const rows = (root: Element): {
            rows: string[];
            omitted: number;
        } => {
            const out: string[] = [];
            let omitted = 0, bytes = 2, nodes = 0;
            const queue: Node[] = [root];
            while (queue.length) {
                const node = queue.pop()!;
                if (++nodes > 20000) {
                    omitted++;
                    break;
                }
                if (node.nodeType === 1) {
                    const e = node as Element;
                    if (skipped.has(e.tagName.toUpperCase()) || !visible(e) || !publicContext(e))
                        continue;
                    for (let i = e.childNodes.length - 1; i >= 0; i--)
                        queue.push(e.childNodes[i]!);
                }
                else if (node.nodeType === 3) {
                    const s = (node.nodeValue ?? '').replace(/\s+/g, ' ').trim();
                    if (!s)
                        continue;
                    if (s.length > rowLength || privateRow.test(s)) {
                        omitted++;
                        continue;
                    }
                    const size = new TextEncoder().encode(JSON.stringify(s)).length + 1;
                    if (out.length >= rowLimit || bytes + size > rowBytes) {
                        omitted++;
                        continue;
                    }
                    out.push(s);
                    bytes += size;
                }
            }
            return { rows: out, omitted };
        };
        // Visible public shop-FindBtn candidates (hidden responsive copies ignored); one counts
        // only when it is the only one and it is enabled, type=button, "Update Search".
        const finds = all.filter(e => e.tagName === 'BUTTON' && e.getAttribute('data-testid') === 'shop-FindBtn' && visible(e) && publicContext(e));
        const find = finds.length === 1 && enabled(finds[0]!) && (finds[0]!.getAttribute('type') ?? '').toLowerCase() === 'button' && text(finds[0]!) === 'Update Search' ? finds[0]! : null;
        // Bounded room card envelopes: the outermost allowed ancestor of each visible room button
        // holding no other room button. A room button without one leaves the layout unknown.
        const envelopes = roomButtons.map(button => { let card: Element | null = null; for (let current = button.parentElement, depth = 0; current && depth < 16; current = current.parentElement, depth++) {
            if (!allowed(current) || roomButtons.some(b => b !== button && current!.contains(b)))
                break;
            card = current;
        } return card; });
        // Visible public "Edit" controls; the header one must lie outside every room envelope.
        const edits = buttons.filter(e => labels.get(e) === 'Edit');
        // The room page's own search form "Update" (no test id). It counts only when it is the
        // page's one visible public button labelled exactly "Update" whose own visible text
        // (hidden text ignored) is "Update", type=button, outside every bounded room card (every
        // room button having one), and the lowest common ancestor (within 16 levels of each) of
        // it, the verified box and one verified guests header button holds no room button, no
        // sensitive control and not the hotel heading, and is public. An enclosing form's
        // `action` is not consulted: a type=button control does not submit its form, its own
        // click handler defines what it does, and the result is proven afterwards only by a new
        // points-mode room page document. A disabled Update still identifies the form; it is
        // clicked only when enabled (`submit-points`).
        const updates = buttons.filter(e => labels.get(e) === 'Update');
        const ancestors = (e: Element) => { const out: Element[] = []; for (let current: Element | null = e, depth = 0; current && depth <= 16; current = current.parentElement, depth++)
            out.push(current); return out; };
        const update = (() => {
            if (updates.length !== 1)
                return null;
            const candidate = updates[0]!;
            const own = text(candidate, 256, false);
            if (own !== 'Update' || (candidate.getAttribute('type') ?? '').toLowerCase() !== 'button' || ['rate-button', 'shop-FindBtn'].includes(candidate.getAttribute('data-testid') ?? ''))
                return null;
            if (envelopes.some(card => card === null || card.contains(candidate)))
                return null;
            const boxUp = ancestors(box);
            const bound = (guest: Element) => {
                const guestUp = ancestors(guest), scope = ancestors(candidate).find(e => boxUp.includes(e) && guestUp.includes(e));
                return !!scope && publicContext(scope) && !roomButtons.some(b => scope.contains(b)) && !sensitiveControls.some(c => scope.contains(c)) && !scope.contains(hotelHeadings[0]!);
            };
            return guests.some(bound) ? candidate : null;
        })();
        // The search form is open when exactly one known submit control qualifies.
        const submit = find && !update ? find : update && !find && finds.length === 0 ? update : null, form = submit !== null;
        return { box, points: checkedOf.call(box) === true, headings, roomButtons, labels, allowed, roomHeadings, rows, visible, publicContext, text, submit, form, envelopes, edits };
    };
    type View = Exclude<ReturnType<typeof view>, {
        outcome: MarriottRoomPointsFailure;
    }>;
    try {
        if (!same() || typeof hotel !== 'string' || hotel.length === 0 || hotel.length > 256 || !query || !Number.isInteger(query.adults) || query.adults < 1 || query.adults > 8 || !['inspect', 'open-search', 'select-points', 'submit-points', 'read'].includes(mode))
            return fail('context-changed');
        if (preferred !== null && (typeof preferred !== 'string' || !preferred || preferred.length > 160) || cashRows !== null && (!Array.isArray(cashRows) || cashRows.length > rowLimit || cashRows.some(row => typeof row !== 'string')))
            return fail('context-changed');
        const inDay = day(query.checkIn), outDay = day(query.checkOut);
        if (!inDay || !outDay)
            return fail('context-changed');
        const nights = Math.round((outDay.getTime() - inDay.getTime()) / 86400000);
        if (nights < 1 || nights > 30)
            return fail('context-changed');
        // Known header forms: collapsed "Stay Dates (N NIGHTS) …" and the expanded search form's
        // "CHECK IN <Dow>, <Mon> <D>" / "CHECK OUT …" (as on the results page). No year is shown.
        const datesPattern = { stay: new RegExp('^Stay Dates\\s*\\(\\s*' + nights + '\\s+NIGHTS?\\s*\\)\\s*' + label(inDay) + '\\s*' + label(outDay) + '$', 'i'),
            checkIn: new RegExp('^CHECK IN\\s*' + label(inDay).replace(',\\s*', ',?\\s*') + '$', 'i'), checkOut: new RegExp('^CHECK OUT\\s*' + label(outDay).replace(',\\s*', ',?\\s*') + '$', 'i') };
        const guestsPattern = new RegExp('^1 Room, ' + query.adults + ' Guests?$', 'i');
        const before = view(datesPattern, guestsPattern);
        if ('outcome' in before)
            return before;
        if (mode === 'inspect')
            return same() ? { outcome: 'ready', points: before.points, form: before.form } : fail('context-changed');
        if (mode === 'open-search') {
            // Only in cash mode; an already open form needs no click. The one visible public
            // enabled "Edit" (type=button, role=link) must lie outside every bounded room card, and
            // every visible room button must have a bounded card; otherwise nothing is clicked.
            if (before.points)
                return fail('points-mode-active');
            if (before.form)
                return { outcome: 'not-needed' };
            if (before.edits.length !== 1 || before.envelopes.some(card => card === null))
                return fail('points-control-unverified');
            const edit = before.edits[0]!;
            if (before.envelopes.some(card => card!.contains(edit)) || !enabled(edit) || (edit.getAttribute('type') ?? '').toLowerCase() !== 'button' || edit.getAttribute('role') !== 'link')
                return fail('points-control-unverified');
            if (!same())
                return fail('context-changed');
            try {
                HTMLElement.prototype.click.call(edit);
            }
            catch {
                return fail('points-control-unverified');
            }
            return { outcome: 'issued' };
        }
        if (mode === 'select-points') {
            // Only an unchecked, enabled box is clicked, and only once the search form proves its
            // one submit control; an already checked box is unexplained here.
            if (before.points)
                return fail('points-mode-active');
            if (!before.form || !enabled(before.box))
                return fail('points-control-unverified');
            if (!same())
                return fail('context-changed');
            try {
                HTMLElement.prototype.click.call(before.box);
            }
            catch {
                return fail('points-control-unverified');
            }
            return { outcome: 'issued' };
        }
        if (mode === 'submit-points') {
            // Only after the box is checked; nothing is touched while it is unchecked. The form's
            // one qualifying submit control ("Update Search" shop-FindBtn or the room page's
            // "Update") is clicked once, and only while it is enabled (a disabled or
            // aria-disabled Update identifies the form but is never clicked).
            if (!before.points)
                return fail('points-mode-unverified');
            if (!before.form || !before.submit || !enabled(before.submit))
                return fail('points-control-unverified');
            const submit = before.submit;
            if (!same())
                return fail('context-changed');
            try {
                HTMLElement.prototype.click.call(submit);
            }
            catch {
                return fail('points-control-unverified');
            }
            return { outcome: 'issued' };
        }
        if (!Number.isSafeInteger(deadline) || deadline <= Date.now() || deadline > Date.now() + observeMs + 1000)
            return fail('context-changed');
        if (!before.points)
            return fail('points-mode-unverified');
        // Each visible public room button bounds a room; a card needs one room heading that is
        // unique on the page. Prefer the proven cash room; otherwise the first named card.
        const cardOf = (v: View, button: Element): {
            card: Element;
            name: string | null;
        } | null => {
            let card: Element | null = null;
            for (let current = button.parentElement, depth = 0; current && depth < 16; current = current.parentElement, depth++) {
                if (!v.allowed(current) || v.roomButtons.some(b => b !== button && current!.contains(b)))
                    break;
                card = current;
            }
            if (!card)
                return null;
            const own = v.roomHeadings(card);
            if (own.size !== 1)
                return { card, name: null };
            const named = v.headings.map(h => v.text(h, 160)).filter((s): s is string => s !== null && normalize(s) === [...own][0]);
            return { card, name: named.length === 1 ? named[0]! : null };
        };
        const cards = before.roomButtons.map(button => ({ button, found: cardOf(before, button) })).filter((x): x is {
            button: Element;
            found: {
                card: Element;
                name: string;
            };
        } => x.found !== null && x.found.name !== null);
        const preferredMatch = preferred === null ? undefined : cards.find(x => normalize(x.found.name) === normalize(preferred));
        const chosen = preferredMatch ?? cards[0];
        if (!chosen)
            return fail('room-missing');
        const room = chosen.found.name, match = preferredMatch ? 'cash-room' as const : 'other-room' as const, target = chosen.button, label0 = before.labels.get(target);
        if (match === 'other-room' && preferred !== null && normalize(room) === normalize(preferred))
            return fail('room-missing');
        const open = label0 === 'Hide Rates' ? 'already-open' as const : label0 === 'View Rates' && enabled(target) && (target.getAttribute('type') ?? '').toLowerCase() === 'button' ? 'expanded' as const : null;
        if (open === null)
            return fail('room-missing');
        const others = before.roomButtons.length - 1;
        const otherNames = new Set([...before.roomHeadings(document.documentElement)].filter(n => n !== normalize(room)));
        let card: Element | null = chosen.found.card;
        const initial = before.rows(card);
        const bounded = (v: View, element: Element) => v.allowed(element) && v.visible(element) && ![...v.roomHeadings(element)].some(n => otherNames.has(n)) && v.roomButtons.filter(b => element.contains(b)).length <= 1 && v.roomButtons.filter(b => !element.contains(b)).length >= others;
        const reacquire = (v: View): Element | null => {
            const matches = v.headings.filter(h => { const s = v.text(h, 160); return s !== null && normalize(s) === normalize(room); });
            if (matches.length !== 1)
                return null;
            let found: Element | null = null;
            for (let current = matches[0]!.parentElement, depth = 0; current && depth < 16; current = current.parentElement, depth++) {
                if (!bounded(v, current))
                    break;
                found = current;
            }
            return found;
        };
        if (!same())
            return fail('context-changed');
        // "View Rates": one native click. "Hide Rates": the card is already open; never collapse it.
        if (open === 'expanded') {
            try {
                HTMLElement.prototype.click.call(target);
            }
            catch {
                return fail('points-control-unverified');
            }
        }
        const cash = cashRows === null || match !== 'cash-room' ? null : JSON.stringify(cashRows);
        // New evidence must be stable, non-empty, and neither the pre-click card text nor the
        // proven cash text of the same room; otherwise only unchanged/unstable evidence remains.
        // The observed room list ends each expanded rate plan with Select. A flipped
        // Hide Rates control plus a headline is only hydration, not expanded rate text.
        const expanded = (rows: string[]) => { const i = rows.indexOf('Hide Rates'); return i >= 0 && rows.lastIndexOf('Hide Rates') === i && rows.at(-1) === 'Select' && rows.slice(i + 1).some(row => row !== 'Select'); };
        const fresh = (read: {
            rows: string[];
        }) => { const key = JSON.stringify(read.rows); return expanded(read.rows) && key !== cash && (open === 'already-open' || key !== JSON.stringify(initial.rows)); };
        let previous: string | null = null;
        // No poll sleeps past the deadline: the final verified read below starts before it.
        while (Date.now() + 250 < deadline) {
            await new Promise(resolve => setTimeout(resolve, Math.max(0, Math.min(250, deadline - Date.now()))));
            if (!same())
                return fail('context-changed');
            const now = view(datesPattern, guestsPattern);
            if ('outcome' in now)
                return now;
            if (!now.points)
                return fail('points-mode-unverified');
            if (!card.isConnected || !bounded(now, card)) {
                card = reacquire(now);
                if (!card)
                    return fail('room-replaced');
            }
            const read = now.rows(card), key = JSON.stringify(read);
            if (key === previous && fresh(read))
                return same() ? { outcome: 'rows', change: 'changed', room, match, open, rows: read.rows, omitted: read.omitted } : fail('context-changed');
            previous = key;
        }
        if (!same())
            return fail('context-changed');
        const end = view(datesPattern, guestsPattern);
        if ('outcome' in end)
            return end;
        if (!end.points)
            return fail('points-mode-unverified');
        if (!card.isConnected || !bounded(end, card))
            return fail('room-replaced');
        const read = end.rows(card), key = JSON.stringify(read.rows);
        return same() ? { outcome: 'rows', change: key === JSON.stringify(initial.rows) || key === cash ? 'unchanged' : 'unstable', room, match, open, rows: read.rows, omitted: read.omitted } : fail('context-changed');
    }
    catch {
        return fail('context-changed');
    }
}
