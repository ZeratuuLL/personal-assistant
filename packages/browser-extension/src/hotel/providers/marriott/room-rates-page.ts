// The verified hotel's public room page (/reservation/rateListMenu.mi), one mode per
// injection. `inspect` only reads; `show-taxes` clicks the observed "Show with taxes and
// fees" checkbox once and only when it is unchecked; `expand` clicks the first public
// "View Rates" room button once and, in the same injection, observes the room card it
// selected before the click. Nothing else (Select, Reserve, Book, links, points) is ever
// actuated, and no input value is read: only native `checked` state.
export type MarriottRoomRatesMode = 'inspect' | 'show-taxes' | 'expand';
export interface MarriottRoomRatesQuery {
    checkIn: string;
    checkOut: string;
    adults: number;
}
// `change` describes the selected card's own public text after the click compared with
// before it. It is capture evidence only: never proof that rates opened or of any quote.
export type MarriottRoomCardChange = 'changed' | 'unchanged' | 'unstable';
export type MarriottRoomRatesPageResult = {
    outcome: 'document-loading';
} | {
    outcome: 'ready';
    taxes: boolean;
} | {
    outcome: 'issued' | 'not-needed';
} | {
    outcome: 'rows';
    change: MarriottRoomCardChange;
    room: string | null;
    rows: string[];
    omitted: number;
} | {
    outcome: 'header-mismatch' | 'controls-unverified' | 'points-mode-active' | 'taxes-hidden' | 'room-missing' | 'room-replaced' | 'context-changed';
};
export const marriottRoomRowLimit = 120, marriottRoomRowLength = 240, marriottRoomRowBytes = 6144, marriottRoomExpandMs = 8000;
const failures = ['header-mismatch', 'controls-unverified', 'points-mode-active', 'taxes-hidden', 'room-missing', 'room-replaced', 'context-changed'];
export function validMarriottRoomName(v: unknown): v is string | null { return v === null || typeof v === 'string' && v.length > 0 && v.length <= 160 && !/[\x00-\x1f\x7f]/.test(v); }
export function validMarriottRoomRows(rows: unknown): rows is string[] {
    return Array.isArray(rows) && rows.length <= marriottRoomRowLimit && rows.every(row => typeof row === 'string' && row.length > 0 && row.length <= marriottRoomRowLength && !/[\x00-\x1f\x7f]/.test(row)) && new TextEncoder().encode(JSON.stringify(rows)).length <= marriottRoomRowBytes;
}
export function validMarriottRoomRatesPageResult(value: unknown, mode: MarriottRoomRatesMode): value is MarriottRoomRatesPageResult {
    if (!value || typeof value !== 'object' || Array.isArray(value))
        return false;
    const v = value as Record<string, unknown>, keys = Object.keys(v).sort().join(',');
    if (v.outcome === 'document-loading')
        return mode === 'inspect' && keys === 'outcome';
    if (failures.includes(String(v.outcome)))
        return keys === 'outcome';
    if (mode === 'inspect')
        return v.outcome === 'ready' && keys === 'outcome,taxes' && typeof v.taxes === 'boolean';
    if (mode === 'show-taxes')
        return ['issued', 'not-needed'].includes(String(v.outcome)) && keys === 'outcome';
    return v.outcome === 'rows' && keys === 'change,omitted,outcome,room,rows' && ['changed', 'unchanged', 'unstable'].includes(String(v.change)) && validMarriottRoomName(v.room) && validMarriottRoomRows(v.rows) && Number.isSafeInteger(v.omitted) && Number(v.omitted) >= 0 && Number(v.omitted) <= 10000;
}
// Serialized alone in ISOLATED on the pinned room page. `hotel` is the verified cash name;
// `deadline` bounds the `expand` observation inside this one injection.
export async function marriottRoomRatesPage(href: string, query: MarriottRoomRatesQuery, hotel: string, mode: MarriottRoomRatesMode, deadline = 0): Promise<MarriottRoomRatesPageResult> {
    // The same bounds as marriottRoomRowLimit/Length/Bytes and marriottRoomExpandMs,
    // repeated because this function is serialized alone.
    const rowLimit = 120, rowLength = 240, rowBytes = 6144, expandMs = 8000;
    type Failure = 'header-mismatch' | 'controls-unverified' | 'points-mode-active' | 'taxes-hidden' | 'room-missing' | 'room-replaced' | 'context-changed';
    const original = document, fail = (outcome: Failure) => ({ outcome });
    const same = () => document === original && document.readyState === 'complete' && location.href === href;
    // Account, credential and private-form context is excluded. Public rate-audience words
    // ("Member Rate", "Marriott Bonvoy") are not identity and stay readable.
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
    // A fresh view of the whole page: every DOM-derived set and every visibility and
    // public-context cache is rebuilt per call, so nothing survives a mutation. It also
    // re-verifies the hotel, month/day dates with nights, occupancy and both controls; the
    // page shows no year, which stays proven only by the verified cash search.
    const view = (datesPattern: RegExp, guestsPattern: RegExp) => {
        const all = [...document.querySelectorAll('*')];
        if (all.length > 8000)
            return fail('controls-unverified');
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
        const text = (e: Element, max = 256): string | null => {
            if (!visible(e) || !publicContext(e))
                return null;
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
        const count = (pattern: RegExp) => buttons.filter(e => pattern.test(labels.get(e) ?? '')).length;
        if (hotelHeadings.length !== 1 || count(datesPattern) !== 1 || count(guestsPattern) !== 1)
            return fail('header-mismatch');
        const inputs = all.filter(e => e.tagName === 'INPUT' && (e.getAttribute('type') ?? '').toLowerCase() === 'checkbox') as HTMLInputElement[];
        const taxes = inputs.filter(e => e.id === 'Showwithtaxesandfees' && e.getAttribute('data-testid') === 'showFullPrice');
        const points = inputs.filter(e => e.getAttribute('name') === 'useRewardsPoints');
        if (taxes.length !== 1 || points.length !== 1 || !checkedOf)
            return fail('controls-unverified');
        const tax = taxes[0]!, taxLabels = [...(tax.labels ?? [])];
        const taxLabel = tax.getAttribute('aria-label')?.trim() || (taxLabels.length === 1 ? text(taxLabels[0]!) : null);
        if (!visible(tax) || !publicContext(tax) || !enabled(tax) || taxLabel !== 'Show with taxes and fees')
            return fail('controls-unverified');
        if (checkedOf.call(points[0]!) !== false)
            return fail('points-mode-active');
        // Visible public room buttons, enabled or not: each one marks a room boundary.
        const roomButtons = buttons.filter(e => e.getAttribute('data-testid') === 'rate-button');
        const pageLevel = [tax, points[0]!, hotelHeadings[0]!];
        const allowed = (e: Element) => publicContext(e) && !pageLevel.some(p => e.contains(p)) && !sensitiveControls.some(c => e.contains(c));
        const roomHeadings = (root: Element) => new Set(headings.filter(h => root.contains(h)).map(h => text(h, 160)).filter((s): s is string => s !== null && normalize(s) !== normalize(hotel) && normalize(s) !== 'select a room and rate').map(normalize));
        // Visible public text rows in document order, bounded; private rows are only counted.
        const rows = (root: Element, exclude: Element | null = null): {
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
                    if (e === exclude || skipped.has(e.tagName.toUpperCase()) || !visible(e) || !publicContext(e))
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
        return { tax, taxesShown: checkedOf.call(tax) === true, headings, roomButtons, labels, allowed, roomHeadings, rows, visible, publicContext, text };
    };
    try {
        // The adapter checks complete readiness in a separate injection. A same-document
        // rewrite can change readiness before this function runs; pin identity alone
        // does not prove monotonic readiness. Retain this read-only observation and
        // the caller's before/after pins, including when used outside the adapter.
        // Action modes still require complete readiness and never retry clicks.
        if (mode === 'inspect' && location.href === href && ['loading', 'interactive'].includes(document.readyState))
            return { outcome: 'document-loading' };
        if (!same() || typeof hotel !== 'string' || hotel.length === 0 || hotel.length > 256 || !query || !Number.isInteger(query.adults) || query.adults < 1 || query.adults > 8 || !['inspect', 'show-taxes', 'expand'].includes(mode))
            return fail('context-changed');
        const inDay = day(query.checkIn), outDay = day(query.checkOut);
        if (!inDay || !outDay)
            return fail('context-changed');
        const nights = Math.round((outDay.getTime() - inDay.getTime()) / 86400000);
        if (nights < 1 || nights > 30)
            return fail('context-changed');
        const datesPattern = new RegExp('^Stay Dates\\s*\\(\\s*' + nights + '\\s+NIGHTS?\\s*\\)\\s*' + label(inDay) + '\\s*' + label(outDay) + '$', 'i');
        const guestsPattern = new RegExp('^1 Room, ' + query.adults + ' Guests?$', 'i');
        const before = view(datesPattern, guestsPattern);
        if ('outcome' in before)
            return before;
        if (mode === 'inspect')
            return same() ? { outcome: 'ready', taxes: before.taxesShown } : fail('context-changed');
        if (mode === 'show-taxes') {
            if (before.taxesShown)
                return { outcome: 'not-needed' };
            if (!same())
                return fail('context-changed');
            try {
                HTMLElement.prototype.click.call(before.tax);
            }
            catch {
                return fail('controls-unverified');
            }
            return { outcome: 'issued' };
        }
        if (!Number.isSafeInteger(deadline) || deadline <= Date.now() || deadline > Date.now() + expandMs + 1000)
            return fail('context-changed');
        if (!before.taxesShown)
            return fail('taxes-hidden');
        // The selected room card, decided before the click: the outermost allowed ancestor of
        // the first enabled public "View Rates" button holding no other visible public room
        // button. It must hold public content besides the button; there is no section fallback.
        const target = before.roomButtons.find(e => enabled(e) && (e.getAttribute('type') ?? '').toLowerCase() === 'button' && before.labels.get(e) === 'View Rates');
        if (!target)
            return fail('room-missing');
        const others = before.roomButtons.filter(b => b !== target);
        let card: Element | null = null;
        for (let current = target.parentElement, depth = 0; current && depth < 16; current = current.parentElement, depth++) {
            if (!before.allowed(current) || others.some(b => current!.contains(b)))
                break;
            card = current;
        }
        if (!card || before.rows(card, target).rows.length === 0)
            return fail('room-missing');
        // A room name only when the card holds exactly one room heading that is unique on the
        // page; otherwise the card stays nameless and no name is ever claimed. Every other room
        // heading on the page bounds a later re-acquisition.
        const own = before.roomHeadings(card), otherNames = new Set([...before.roomHeadings(document.documentElement)].filter(n => !own.has(n)));
        const named = own.size === 1 ? before.headings.map(h => before.text(h, 160)).filter((s): s is string => s !== null && normalize(s) === [...own][0]) : [];
        const room = named.length === 1 ? named[0]! : null;
        const initial = before.rows(card);
        if (!same())
            return fail('context-changed');
        try {
            HTMLElement.prototype.click.call(target);
        }
        catch {
            return fail('controls-unverified');
        }
        // Observe the same card until two identical reads, bounded by the deadline. Each poll
        // takes a fresh view; the card counts only while it is still the same bounded room.
        const bounded = (v: Exclude<ReturnType<typeof view>, {
            outcome: Failure;
        }>, element: Element) => v.allowed(element) && v.visible(element) && ![...v.roomHeadings(element)].some(n => otherNames.has(n)) && v.roomButtons.filter(b => element.contains(b)).length <= 1 && v.roomButtons.filter(b => !element.contains(b)).length >= others.length;
        const reacquire = (v: Exclude<ReturnType<typeof view>, {
            outcome: Failure;
        }>): Element | null => {
            if (room === null)
                return null;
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
        let previous: string | null = null;
        while (Date.now() < deadline) {
            await new Promise(resolve => setTimeout(resolve, Math.max(0, Math.min(250, deadline - Date.now()))));
            if (!same())
                return fail('context-changed');
            const now = view(datesPattern, guestsPattern);
            if ('outcome' in now)
                return now;
            if (!now.taxesShown)
                return fail('taxes-hidden');
            if (!card.isConnected || !bounded(now, card)) {
                card = reacquire(now);
                if (!card)
                    return fail('room-replaced');
            }
            const read = now.rows(card), key = JSON.stringify(read);
            if (key === previous && read.rows.length > 0 && JSON.stringify(read.rows) !== JSON.stringify(initial.rows))
                return same() ? { outcome: 'rows', change: 'changed', room, rows: read.rows, omitted: read.omitted } : fail('context-changed');
            previous = key;
        }
        // Deadline: one final fresh, verified read of the same card; evidence only, never a quote.
        if (!same())
            return fail('context-changed');
        const end = view(datesPattern, guestsPattern);
        if ('outcome' in end)
            return end;
        if (!end.taxesShown)
            return fail('taxes-hidden');
        if (!card.isConnected || !bounded(end, card))
            return fail('room-replaced');
        const read = end.rows(card);
        return same() ? { outcome: 'rows', change: JSON.stringify(read.rows) === JSON.stringify(initial.rows) ? 'unchanged' : 'unstable', room, rows: read.rows, omitted: read.omitted } : fail('context-changed');
    }
    catch {
        return fail('context-changed');
    }
}
