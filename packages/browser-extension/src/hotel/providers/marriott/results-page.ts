import type { MarriottPublicQuery } from './query.js';
import type { MarriottDestinationProof, MarriottPublicPricePage, MarriottPublicProperty, MarriottPriceReadiness, MarriottPriceHints } from './protocol.js';
import type { MarriottRateLinkPageResult } from './rate-link-page.js';
type MarriottRateLinkMode = { mode: 'rate-link'; name: string; amount: number };
export interface MarriottPaginationActionResult { outcome: 'issued' | 'terminal' | 'context-changed'; page: number; }
export interface MarriottLazyRenderResult { outcome: 'ready' | 'pending' | 'context-changed'; observed: number; expected: number; }
export function marriottPrepareResultsPage(href: string): MarriottLazyRenderResult {
    try {
        const expected = new URL(href), current = new URL(location.href);
        if (expected.origin !== current.origin || expected.pathname !== current.pathname || expected.search !== current.search || !['', '#/0/'].includes(expected.hash) && !/^#\/\d+\/$/.test(expected.hash) || current.hash !== '' && !/^#\/\d+\/$/.test(current.hash))
            return { outcome: 'context-changed', observed: 0, expected: 0 };
        const summaries = [...document.querySelectorAll('*')].map(e => (e.textContent ?? '').replace(/\s+/g, ' ').trim()).filter(s => /^\d+ - \d+ of \d+ Results$/.test(s));
        const match = summaries.length === 1 ? summaries[0]!.match(/^(\d+) - (\d+) of (\d+) Results$/) : null;
        if (!match)
            return { outcome: 'pending', observed: document.querySelectorAll('.property-card').length, expected: 0 };
        const expectedCards = Number(match[2]) - Number(match[1]) + 1, cards = [...document.querySelectorAll('.property-card')];
        if (cards.length === expectedCards)
            return { outcome: 'ready', observed: cards.length, expected: expectedCards };
        (cards[cards.length - 1] ?? document.querySelector('.shop-pagination'))?.scrollIntoView({ block: 'end' });
        return { outcome: 'pending', observed: cards.length, expected: expectedCards };
    }
    catch { return { outcome: 'context-changed', observed: 0, expected: 0 }; }
}
// Serialized alone. This issues at most one click on the currently rendered, verified
// NextPage control. The caller observes the resulting range before any further action.
export function marriottPaginationNext(href: string, expectedPage: number): MarriottPaginationActionResult {
    try {
        if (location.href !== href || !Number.isSafeInteger(expectedPage) || expectedPage < 1)
            return { outcome: 'context-changed', page: 0 };
        const visible = (e: Element) => !e.hasAttribute('hidden') && e.getAttribute('aria-hidden') !== 'true' && getComputedStyle(e).display !== 'none' && getComputedStyle(e).visibility !== 'hidden' && e.getClientRects().length > 0;
        const roots = [...document.querySelectorAll('.shop-pagination')].filter(visible), active = [...document.querySelectorAll('.shop-pagination-item.active.t-label-s')].filter(visible), next = [...document.querySelectorAll('[aria-label="NextPage"]')].filter(visible);
        if (roots.length !== 1 || active.length !== 1 || next.length !== 1 || Number(active[0]!.getAttribute('aria-label')) !== expectedPage || !roots[0]!.contains(active[0]!) || !roots[0]!.contains(next[0]!))
            return { outcome: 'context-changed', page: 0 };
        if (next[0]!.classList.contains('disabled'))
            return { outcome: 'terminal', page: expectedPage };
        (next[0] as HTMLElement).click();
        return { outcome: 'issued', page: expectedPage };
    }
    catch { return { outcome: 'context-changed', page: 0 }; }
}
// Serialized alone. A rate-link href stays internal to the owned navigation; listing
// results export no source href, field value or account evidence.
export function marriottPublicPricePage(href: string, q: MarriottPublicQuery, label: string, maxDistanceKm: number, name: string | null, brand: string | null, mode?: 'snapshot' | 'hints', captureResponseStatus?: boolean): MarriottPublicPricePage | MarriottPriceHints;
export function marriottPublicPricePage(href: string, q: MarriottRateLinkMode): MarriottRateLinkPageResult;
export function marriottPublicPricePage(href: string, q: MarriottPublicQuery | MarriottRateLinkMode, label?: string, maxDistanceKm?: number, name: string | null = null, brand: string | null = null, mode: 'snapshot' | 'hints' = 'snapshot', captureResponseStatus = true): MarriottPublicPricePage | MarriottPriceHints | MarriottRateLinkPageResult {
    const readiness: MarriottPriceReadiness = { destination: 'not-evaluated', destinationHint: null, rateHint: null, wait: 'not-needed', waitMs: 0, passes: 1 };
    const root = document.documentElement;
    // The serialized reader cannot reference the imported URL helper.
    function marriottPublicPriceUrlsEquivalent(expected: unknown, current: unknown): boolean {
        const parse = (value: unknown) => {
            if (typeof value !== 'string' || value.length === 0 || value.length > 8192 || /[\x00-\x20\x7f]/.test(value))
                return null;
            const fragment = value.indexOf('#');
        if (fragment !== -1 && !/^#\/\d+\/$/.test(value.slice(fragment)))
                return null;
            try {
                decodeURIComponent(value);
                const url = new URL(value);
                if (url.origin !== 'https://www.marriott.com' || url.pathname !== '/search/findHotels.mi' || url.username || url.password || url.hash !== (fragment === -1 ? '' : value.slice(fragment)))
                    return null;
                const query = new Map<string, string[]>();
                let entries = 0;
                for (const [key, value] of url.searchParams) {
                    if (++entries > 128)
                        return null;
                    const values = query.get(key) ?? [];
                    values.push(value);
                    query.set(key, values);
                }
                for (const [key, value] of [['deviceType', 'desktop-web'], ['view', 'list']] as const) {
                    const values = query.get(key);
                    if (values && (values.length !== 1 || values[0] !== value))
                        return null;
                    query.delete(key);
                }
                return query;
            }
            catch {
                return null;
            }
        };
        const before = parse(expected), after = parse(current);
        if (!before || !after || before.size !== after.size)
            return false;
        for (const [key, values] of before) {
            const other = after.get(key);
            if (!other || values.length !== other.length || values.some((value, index) => value !== other[index]))
                return false;
        }
        return true;
    }
    const same = () => document.documentElement === root && ['interactive', 'complete'].includes(document.readyState) && marriottPublicPriceUrlsEquivalent(href, location.href);
    const accountContext = /[\w.+-]+@[\w.-]+\.[a-z]{2,}|bearer\s|(?:api[_-]?key|token|secret|authorization)\s*[:=]|(?:access|refresh|session)[_-]?token|eyJ[A-Za-z0-9_-]{16}|account|profile|password|passcode|credential|username|email|authenticat|sign[\s_-]?(?:in|out)|log[\s_-]?(?:in|out)|register|enroll|member|loyalty|confirmation|payment|receipt|checkout/i;
    const sensitive = (e: Element) => {
        if (!['INPUT', 'SELECT', 'TEXTAREA', 'BUTTON'].includes(e.tagName))
            return false;
        const type = (e.getAttribute('type') ?? '').toLowerCase(), autocomplete = e.getAttribute('autocomplete') ?? '';
        return ['password', 'email'].includes(type) || autocomplete.length > 256 || autocomplete.split(/\s+/).some(token => /^(?:cc-.*|current-password|new-password|one-time-code|username|email)$/i.test(token));
    };
    const normalize = (s: string) => s.normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();
    const legacyDestinationControl = (e: Element): e is HTMLInputElement => e instanceof HTMLInputElement && e.id === 'search-destination' && e.getAttribute('name') === 'destinationAddress.destination' && (e.getAttribute('type') ?? 'text').toLowerCase() === 'text';
    const currentDestinationControl = (e: Element): e is HTMLInputElement => e instanceof HTMLInputElement && e.getAttribute('name') === 'input-text-Destination' && e.getAttribute('role') === 'textbox' && e.getAttribute('autocomplete') === 'off' && (e.getAttribute('type') ?? 'text').toLowerCase() === 'text' && /^destination-search-:[A-Za-z0-9]+:-input$/.test(e.id);
    const destinationLandmark = (e: Element) => e.id === 'search-destination' || e.getAttribute('name') === 'input-text-Destination';
    const destinationControl = (e: Element): e is HTMLInputElement => legacyDestinationControl(e) || currentDestinationControl(e);
    const skipped = new Set(['SCRIPT', 'STYLE', 'TEMPLATE', 'NOSCRIPT', 'IFRAME', 'INPUT', 'SELECT', 'TEXTAREA']);
    const guards = (elements: Element[], cacheAncestors = true) => {
        const sensitiveControls = elements.filter(sensitive), authForms = new Set<Element>();
        for (const e of sensitiveControls) {
            const form = (e as HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement | HTMLButtonElement).form;
            if (form)
                authForms.add(form);
        }
        const visibleCache = new Map<Element, boolean>(), contextCache = new Map<Element, boolean>(), localVisibility = new Map<Element, boolean>();
        const visible = (e: Element): boolean => {
            if (visibleCache.has(e))
                return visibleCache.get(e)!;
            let current: Element | null = e, n = 0, ok = true;
            while (current) {
                if (++n > 64) {
                    ok = false;
                    break;
                }
                let allowed = cacheAncestors ? localVisibility.get(current) : undefined;
                if (allowed === undefined) {
                    const style = getComputedStyle(current);
                    allowed = !(current.hasAttribute('hidden') || current.getAttribute('aria-hidden') === 'true' || style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse');
                    if (cacheAncestors)
                        localVisibility.set(current, allowed);
                }
                if (!allowed) {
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
        const localContexts = new Map<Element, boolean>();
        const localPublic = (current: Element): boolean => {
            if (cacheAncestors && localContexts.has(current))
                return localContexts.get(current)!;
            let ok = true;
            if (authForms.has(current) || ['FOOTER'].includes(current.tagName))
                ok = false;
            if (ok) {
                for (const attr of ['id', 'name', 'role', 'aria-label', 'data-testid', 'autocomplete', ...(current.tagName === 'FORM' ? ['action'] : [])]) {
                    const v = current.getAttribute(attr);
                    if (v !== null && (v.length > 512 || accountContext.test(v) || /recent|history|saved/i.test(v))) {
                        ok = false;
                        break;
                    }
                }
                const classes = current.getAttribute('class') ?? '';
                if (classes.length <= 2048 && /(?:^|[\s_-])(?:account|profile|password|credential|login|signin|member|loyalty|payment|recent|history|saved)(?:$|[\s_-])/i.test(classes))
                    ok = false;
            }
            if (cacheAncestors)
                localContexts.set(current, ok);
            return ok;
        };
        const publicContext = (e: Element): boolean => {
            if (contextCache.has(e))
                return contextCache.get(e)!;
            let current: Element | null = e, n = 0, ok = true;
            while (current) {
                if (++n > 64 || !localPublic(current)) {
                    ok = false;
                    break;
                }
                current = current.parentElement;
            }
            contextCache.set(e, ok);
            return ok;
        };
        const content = (e: Element): string | null => {
            const queue: Node[] = [e];
            let raw = '', nodes = 0;
            while (queue.length) {
                const node = queue.pop()!;
                if (++nodes > 256)
                    return null;
                if (node.nodeType === 1) {
                    const child = node as Element;
                    if (skipped.has(child.tagName) || !visible(child) || !publicContext(child))
                        continue;
                    for (let i = child.childNodes.length - 1; i >= 0; i--)
                        queue.push(child.childNodes[i]!);
                }
                else if (node.nodeType === 3) {
                    raw += node.nodeValue ?? '';
                    if (raw.length > 1024)
                        return null;
                }
            }
            const s = raw.replace(/\s+/g, ' ').trim();
            return s;
        };
        return { visible, publicContext, sensitiveControls, content };
    };
    const uniqueNames = (named: { element: Element; label: string }[]) => {
        const counts = new Map<string, number>();
        for (const x of named)
            counts.set(normalize(x.label), (counts.get(normalize(x.label)) ?? 0) + 1);
        return named.filter(x => counts.get(normalize(x.label)) === 1 && x.label !== 'Go To Details opens in New window');
    };
    const nightly = (s: string): number | null => { const m = s.match(/^((?:[1-9]\d{0,5}|[1-9]\d{0,2}(?:,\d{3})+)(?:\.\d{2})?)\s*USD\s*\/\s*Night$/i); if (!m)
        return null; const v = Number(m[1]!.replace(/,/g, '')); return v > 0 && v <= 100000 ? v : null; };
    const collect = (q: MarriottPublicQuery, label: string, maxDistanceKm: number, nameFilter: string | null, brandFilter: string | null): MarriottPublicPricePage => {
        readiness.destination = 'not-evaluated';
        let destinationProof: MarriottDestinationProof | null = null, initialResponseStatus: number | null = null;
        const metadata = () => captureResponseStatus ? { initialResponseStatus } : {};
        const emptyCoverage = { catalogHotels: 0, matchingHotels: 0, withinDistanceHotels: 0, distanceUnknownHotels: 0, selectedHotels: 0, attemptedHotels: 0, publicPricedHotels: 0, noVerifiedPriceHotels: 0, failedHotels: 0, unattemptedHotels: 0, stopReason: 'site-changed' as const, maxDistanceKm, basis: 'provider-straight-line-from-resolved-destination' as const, extent: 'provider-pagination' as const };
        const observedAt = Date.now(), empty = (status: MarriottPublicPricePage['status']): MarriottPublicPricePage => ({ ...metadata(), status, destinationProof, ratesParsed: false, readiness: { ...readiness }, properties: [], failures: [], candidateCount: 0, propertyCount: 0, pagination: { from: 0, to: 0, total: 0, page: 0, terminal: false, firstDistanceKm: null, lastDistanceKm: null }, coverage: { ...emptyCoverage, stopReason: status === 'access-denied' ? 'access-denied' : status === 'rate-limited' ? 'rate-limited' : 'site-changed' }, observedAt });
        const privateText = /[\x00-\x1f\x7f]|[\w.+-]+@[\w.-]+\.[a-z]{2,}|bearer\s|(?:api[_-]?key|token|secret|authorization)\s*[:=]|(?:access|refresh|session)[_-]?token|eyJ[A-Za-z0-9_-]{16}|\d{7,}|account|profile|password|passcode|credential|username|email|authenticat|sign[\s_-]?(?:in|out)|log[\s_-]?(?:in|out)|member|loyalty|bonvoy|confirmation|payment|receipt|recent|history|saved/i;
        const safe = (s: string, max: number) => s.trim().length > 0 && s.length <= max && !privateText.test(s) && !/[<>]|https?:\/\//i.test(s);
        const place = (s: string) => s.normalize('NFKC').replace(/(?:,|\s)\s*(?:United States|USA|US)\s*$/i, ', USA').replace(/[^\p{L}\p{N}]/gu, '').toLowerCase();
        try {
            if (!same() || typeof maxDistanceKm !== 'number' || !Number.isFinite(maxDistanceKm) || maxDistanceKm <= 0 || maxDistanceKm > 80.4672)
                return empty('site-changed');
            const url = new URL(href);
            if (url.username || url.password || url.pathname !== '/search/findHotels.mi')
                return empty('query-unverified');
            const display = (v: string) => v.slice(5, 7) + '/' + v.slice(8, 10) + '/' + v.slice(0, 4);
            const managed: Record<string, string> = { fromDate: display(q.checkIn), fromDateDefaultFormat: display(q.checkIn), 't-start': display(q.checkIn), toDate: display(q.checkOut), toDateDefaultFormat: display(q.checkOut), fromToDate_submit: display(q.checkOut), 't-end': display(q.checkOut), lengthOfStay: String((Date.parse(q.checkOut) - Date.parse(q.checkIn)) / 86400000), roomCount: '1', numAdultsPerRoom: String(q.adults), childrenCount: '0', useRewardsPoints: 'false' };
            if (Object.entries(managed).some(([k, v]) => url.searchParams.getAll(k).length !== 1 || url.searchParams.get(k) !== v) || url.searchParams.getAll('destinationAddress.destination').length !== 1 || place(url.searchParams.get('destinationAddress.destination') ?? '') !== place(label))
                return empty('query-unverified');
            if (captureResponseStatus) {
                try {
                    const entry = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined, value = entry?.responseStatus;
                    if (Number.isInteger(value) && Number(value) >= 100 && Number(value) <= 599)
                        initialResponseStatus = Number(value);
                }
                catch { }
            }
            const all = [...document.querySelectorAll('*')];
            if (all.length > 6000)
                return empty('site-changed');
            const { visible, publicContext, sensitiveControls, content } = guards(all);
            const text = (e: Element, max: number): string | null => {
                if (!visible(e) || !publicContext(e))
                    return null;
                for (const name of ['aria-label', 'title']) {
                    const v = e.getAttribute(name);
                    if (v !== null) {
                        if (v.length <= 128 && !privateText.test(v) && /^\s*$/.test(v))
                            continue;
                        const normalized = v.replace(/\s+/g, ' ').trim();
                        return safe(normalized, max) ? normalized : null;
                    }
                }
                const s = content(e);
                return s !== null && safe(s, max) ? s : null;
            };
            for (const e of all.filter(e => ['H1', 'H2', 'H3'].includes(e.tagName) || e.getAttribute('role') === 'alert')) {
                const s = text(e, 240);
                if (!s)
                    continue;
                if (/^(?:access denied|forbidden|request (?:was )?(?:blocked|rejected))[.!]?$/i.test(s))
                    return empty('access-denied');
                if (/^(?:verify (?:that )?you are (?:a )?human|security (?:check|verification)|checking your browser)[.!]?$/i.test(s))
                    return empty('challenge');
                if (/^(?:too many requests|rate limit(?:ed| exceeded)?)[.!]?$/i.test(s))
                    return empty('rate-limited');
            }
            // Marriott currently renders the same strict public destination control on
            // its home and results surfaces. Both observed contracts stay closed here.
            const landmarks = all.filter(destinationLandmark), identified = landmarks.filter(destinationControl);
            if (landmarks.length !== 1 || identified.length !== 1) {
                const ambiguous = landmarks.length > 1 || identified.length > 1;
                readiness.destination = ambiguous ? 'ambiguous' : landmarks.length ? 'shape-mismatch' : 'absent';
                destinationProof = ambiguous ? 'ambiguous' : 'missing';
                return empty('query-unverified');
            }
            const node = identified[0]!;
            if (!visible(node)) {
                readiness.destination = 'hidden';
                destinationProof = 'missing';
                return empty('query-unverified');
            }
            if (!publicContext(node)) {
                readiness.destination = 'context-rejected';
                destinationProof = 'missing';
                return empty('query-unverified');
            }
            const destination = node;
            readiness.destination = 'visible';
            const publicLabel = () => {
                for (const name of ['aria-label', 'placeholder', 'title']) {
                    const value = destination.getAttribute(name);
                    if (value !== null && value.trim() !== '')
                        return safe(value, 160) ? value.trim() : null;
                }
                const labels = destination.labels;
                if (!labels || labels.length < 1 || labels.length > 4)
                    return null;
                const values = [...labels].map(e => text(e, 160)).filter(s => s !== null);
                return values.length === 1 ? values[0] : null;
            };
            if (publicLabel() !== 'Destination' || sensitive(destination)) {
                destinationProof = 'unsafe';
                return empty('query-unverified');
            }
            const getter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.get;
            if (!getter) {
                destinationProof = 'unsafe';
                return empty('query-unverified');
            }
            const value = getter.call(destination) as string;
            readiness.destination = value.trim() === '' ? 'visible-empty' : 'visible';
            destinationProof = value.trim() === '' ? 'missing' : !safe(value, 160) ? 'unsafe' : place(value) !== place(q.destination) ? 'mismatch' : 'verified';
            if (destinationProof !== 'verified')
                return empty('query-unverified');
            const buttons = all.filter(e => e.tagName === 'BUTTON' && visible(e) && publicContext(e));
            const dateHeader = (kind: string, v: string) => {
                const month = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][Number(v.slice(5, 7)) - 1], day = String(Number(v.slice(8, 10)));
                const wanted = new RegExp('^CHECK ' + kind + '\\s*(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun),?\\s*' + month + '\\s+' + day + '$', 'i');
                return buttons.map(e => text(e, 160)).filter(s => s !== null && wanted.test(s)).length === 1;
            };
            const inputGetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.get;
            const publicInputs = (name: string) => all.filter((e): e is HTMLInputElement => e instanceof HTMLInputElement && e.getAttribute('name') === name && (e.getAttribute('type') ?? 'text').toLowerCase() === 'text' && e.getAttribute('role') === 'textbox' && e.hasAttribute('readonly') && visible(e) && publicContext(e) && !sensitive(e));
            const dates = publicInputs('input-text-Dates'), guests = buttons.filter(e => e.id === 'rooms_and_guests_section'), guestInputs = publicInputs('input-text-Rooms & Guests');
            const parts = (v: string) => ({ year: v.slice(0, 4), month: Number(v.slice(5, 7)), day: String(Number(v.slice(8, 10))) });
            const start = parts(q.checkIn), end = parts(q.checkOut), months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
            const expectedDates = start.year !== end.year ? `${months[start.month - 1]} ${start.day}, ${start.year} - ${months[end.month - 1]} ${end.day}, ${end.year}` : start.month !== end.month ? `${months[start.month - 1]} ${start.day} - ${months[end.month - 1]} ${end.day}` : `${months[start.month - 1]} ${start.day} - ${end.day}`;
            const expectedGuests = '1 Room, ' + q.adults + ' Guest' + (q.adults === 1 ? '' : 's');
            const currentDates = dates.length === 1 && !!inputGetter && inputGetter.call(dates[0]!) === expectedDates;
            const currentGuests = guestInputs.length === 1 && !!inputGetter && inputGetter.call(guestInputs[0]!) === expectedGuests;
            const legacyGuests = guests.length === 1 && new RegExp('^' + expectedGuests + '$', 'i').test(text(guests[0]!, 160) ?? '');
            const legacyEcho = legacyDestinationControl(destination) && dateHeader('IN', q.checkIn) && dateHeader('OUT', q.checkOut) && legacyGuests;
            const currentEcho = currentDestinationControl(destination) && currentDates && currentGuests;
            if (!legacyEcho && !currentEcho)
                return empty('query-unverified');
            const named = buttons.filter(e => !e.hasAttribute('type')).map(e => ({ element: e, label: text(e, 256) })).filter((x): x is {
                element: Element;
                label: string;
            } => x.label !== null);
            const names = uniqueNames(named);
            const rates: {
                element: Element;
                label: string;
                href: string;
                amount: number;
            }[] = [], failures = new Map<string, number>();
            const reject = (reason: string) => failures.set(reason, (failures.get(reason) ?? 0) + 1);
            for (const e of all) {
                if (e.tagName !== 'A' || !visible(e) || !publicContext(e))
                    continue;
                const s = text(e, 160);
                if (!s)
                    continue;
                let link: URL;
                try {
                    link = new URL(e.getAttribute('href') ?? '', href);
                }
                catch {
                    continue;
                }
                if (link.origin !== 'https://www.marriott.com' || link.username || link.password || link.pathname !== '/search/availabilityCalendar.mi')
                    continue;
                const v = nightly(s);
                if (v === null) {
                    if (/USD|\/\s*Night/i.test(s))
                        reject('invalid-rate');
                    continue;
                }
                rates.push({ element: e, label: s, href: link.href, amount: v });
            }
            const sortControls = all.filter(e => e.getAttribute('aria-label') === 'Sort by options: Distance dropdown' && visible(e) && publicContext(e));
            const summaries = all.map(e => text(e, 80)).filter((s): s is string => s !== null && /^\d+ - \d+ of \d+ Results$/.test(s));
            const summary = summaries.length === 1 ? summaries[0]!.match(/^(\d+) - (\d+) of (\d+) Results$/) : null;
            const paginationRoot = all.filter(e => e.classList.contains('shop-pagination') && visible(e) && publicContext(e));
            const activePages = all.filter(e => e.classList.contains('shop-pagination-item') && e.classList.contains('active') && e.classList.contains('t-label-s') && visible(e) && publicContext(e));
            const next = all.filter(e => e.getAttribute('aria-label') === 'NextPage' && visible(e) && publicContext(e));
            if (sortControls.length !== 1 || !summary || paginationRoot.length !== 1 || activePages.length !== 1 || next.length !== 1)
                return empty('site-changed');
            const from = Number(summary[1]), to = Number(summary[2]), total = Number(summary[3]), pageNumber = Number(activePages[0]!.getAttribute('aria-label'));
            const terminal = next[0]!.classList.contains('disabled');
            if (![from, to, total, pageNumber].every(Number.isSafeInteger) || from < 1 || to < from || total < to || pageNumber < 1 || terminal !== (to === total) || to - from + 1 > 40)
                return empty('site-changed');
            const cards = all.filter(e => e.classList.contains('property-card') && visible(e) && publicContext(e));
            if (cards.length !== to - from + 1)
                return empty('site-changed');
            const properties: MarriottPublicProperty[] = [], seen = new Set<string>();
            let distanceUnknown = 0, matching = 0, boundaryCrossed = false, previousDistance = -1, firstDistanceKm: number | null = null, lastDistanceKm: number | null = null;
            for (const card of cards) {
                if (sensitiveControls.some(e => card.contains(e)))
                    return empty('site-changed');
                const details = [...card.querySelectorAll('.details-container.standard')].filter(e => visible(e) && publicContext(e));
                if (details.length !== 1)
                    return empty('site-changed');
                const raw = details[0]!.getAttribute('data-property') ?? card.getAttribute('data-property'), marsha = details[0]!.getAttribute('data-marsha') ?? card.getAttribute('data-marsha');
                let property: Record<string, unknown> | null = null;
                try { property = JSON.parse(raw ?? '') as Record<string, unknown>; } catch { }
                const propertyKeys = ['lat','long','brand','marshacode','hwsInLanguageMissing','currency','price','hotelName','propMarkerLabel','propMarkerBedLabel'];
                if (!property || Object.keys(property).sort().join('\0') !== [...propertyKeys].sort().join('\0') || typeof marsha !== 'string' || !/^[A-Z0-9]{3,10}$/.test(marsha) || property.marshacode !== marsha || typeof property.lat !== 'number' || !Number.isFinite(property.lat) || typeof property.long !== 'number' || !Number.isFinite(property.long) || typeof property.hotelName !== 'string' || !safe(property.hotelName, 256) || typeof property.brand !== 'string' || !safe(property.brand, 120))
                    return empty('site-changed');
                const availability = [...card.querySelectorAll('a[href]')].filter(e => {
                    try { const u = new URL(e.getAttribute('href') ?? '', href); return u.origin === 'https://www.marriott.com' && u.pathname === '/search/availabilityCalendar.mi' && u.searchParams.getAll('propertyCode').length === 1; } catch { return false; }
                });
                if (availability.length < 1 || availability.some(e => new URL(e.getAttribute('href') ?? '', href).searchParams.get('propertyCode') !== marsha))
                    return empty('site-changed');
                const visibleNames = names.filter(candidate => card.contains(candidate.element) && normalize(candidate.label) === normalize(property!.hotelName as string));
                if (visibleNames.length !== 1 || seen.has(marsha))
                    return empty('site-changed');
                seen.add(marsha);
                const distanceNodes = [...card.querySelectorAll('.distance-section span.distance-value, .reviews-distance-container span.distance-value')].filter(e => visible(e) && publicContext(e));
                const distanceText = distanceNodes.length === 1 ? text(distanceNodes[0]!, 80) : null, distanceMatch = distanceText?.match(/^([0-9]+(?:\.[0-9]+)?) mi from destination$/);
                const matches = (nameFilter === null || normalize(property.hotelName).includes(normalize(nameFilter))) && (brandFilter === null || normalize(property.brand).includes(normalize(brandFilter)));
                if (!distanceMatch) { if (matches) { matching++; distanceUnknown++; } continue; }
                const distanceKm = Number(distanceMatch[1]) * 1.609344;
                if (!Number.isFinite(distanceKm) || distanceKm < previousDistance)
                    return empty('site-changed');
                previousDistance = distanceKm;
                firstDistanceKm ??= distanceKm;
                lastDistanceKm = distanceKm;
                if (matches)
                    matching++;
                if (distanceKm > maxDistanceKm) { boundaryCrossed = true; continue; }
                if (!matches)
                    continue;
                const products = rates.filter(rate => card.contains(rate.element));
                const distinct = new Map(products.map(rate => [JSON.stringify([rate.amount, linkReference(rate.href)]), rate]));
                if (distinct.size > 1)
                    return empty('site-changed');
                const rate = distinct.size === 1 ? [...distinct.values()][0]! : null;
                properties.push({ name: property.hotelName, amount: rate?.amount ?? null, reference: rate ? linkReference(rate.href) : null, propertyCode: marsha, distanceKm, sourcePage: pageNumber });
            }
            function linkReference(value: string): string { const u = new URL(value); return u.origin + u.pathname; }
            properties.sort((a, b) => a.distanceKm - b.distanceKm || a.propertyCode.localeCompare(b.propertyCode));
            const complete = terminal || boundaryCrossed;
            const coverage = { catalogHotels: total, matchingHotels: matching, withinDistanceHotels: properties.length, distanceUnknownHotels: distanceUnknown, selectedHotels: properties.length, attemptedHotels: 0, publicPricedHotels: properties.filter(property => property.amount !== null).length, noVerifiedPriceHotels: 0, failedHotels: 0, unattemptedHotels: properties.length, stopReason: (complete ? 'completed' : 'time-budget') as 'completed' | 'time-budget', maxDistanceKm, basis: 'provider-straight-line-from-resolved-destination' as const, extent: 'provider-pagination' as const };
            const result: MarriottPublicPricePage = { ...metadata(), destinationProof, ratesParsed: true, readiness: { ...readiness }, status: properties.length || complete ? 'ready' : 'pricing-unavailable', properties, failures: [...failures].map(([reason, count]) => ({ reason: reason as any, count })), candidateCount: cards.length, propertyCount: cards.length, pagination: { from, to, total, page: pageNumber, terminal, firstDistanceKm, lastDistanceKm }, coverage, observedAt };
            return new TextEncoder().encode(JSON.stringify(result)).length <= 128 * 1024 ? result : empty('site-changed');
        }
        catch {
            return empty('site-changed');
        }
    };
    // Freshly pair the verified hotel's links, preferring View Rates over its
    // amount-matched nightly link. This mode does not require the listing header.
    const rateLink = ({ name, amount }: MarriottRateLinkMode): MarriottRateLinkPageResult => {
        const original = document, same = () => document === original && ['interactive', 'complete'].includes(document.readyState) && marriottPublicPriceUrlsEquivalent(href, location.href);
        const changed = { outcome: 'context-changed' as const };
        // The same rule as marriottRateLinkHref, repeated because this function is serialized alone.
        const rateHref = (value: string) => {
            if (value.length > 8192 || /[\x00-\x20\x7f]/.test(value))
                return false;
            try {
                const url = new URL(value);
                return url.origin === 'https://www.marriott.com' && !url.username && !url.password && url.pathname === '/search/availabilityCalendar.mi';
            }
            catch {
                return false;
            }
        };
        try {
            if (typeof name !== 'string' || name.length === 0 || name.length > 256 || typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0 || amount > 100000 || !same())
                return changed;
            const all = [...document.querySelectorAll('*')];
            if (all.length > 6000)
                return same() ? { outcome: 'not-found' } : changed;
            // Rate-link reads retain per-element caches only; listing also caches ancestors.
            const { visible, publicContext, sensitiveControls, content } = guards(all, false);
            const text = (e: Element): string | null => {
                if (!visible(e) || !publicContext(e))
                    return null;
                for (const attr of ['aria-label', 'title']) {
                    const label = e.getAttribute(attr);
                    if (label !== null) {
                        if (label.trim() === '')
                            continue;
                        return label.length <= 256 ? label.replace(/\s+/g, ' ').trim() : null;
                    }
                }
                const s = content(e);
                return s && s.length <= 256 ? s : null;
            };
            // Hotel names: typeless public buttons with a label unique on the page.
            const named = all.filter(e => e.tagName === 'BUTTON' && !e.hasAttribute('type')).map(e => ({ element: e, label: text(e) })).filter((x): x is {
                element: Element;
                label: string;
            } => x.label !== null);
            const names = uniqueNames(named);
            const links: {
                element: Element;
                href: string;
                kind: 'view' | 'price';
            }[] = [];
            for (const e of all) {
                if (e.tagName !== 'A' || !visible(e) || !publicContext(e))
                    continue;
                const label = text(e);
                if (label === null || normalize(label) !== 'view rates' && nightly(label) !== amount)
                    continue;
                let link: URL;
                try {
                    link = new URL(e.getAttribute('href') ?? '', location.href);
                }
                catch {
                    continue;
                }
                if (!rateHref(link.href))
                    continue;
                links.push({ element: e, href: link.href, kind: normalize(label) === 'view rates' ? 'view' : 'price' });
                if (links.length > 256)
                    return same() ? { outcome: 'ambiguous' } : changed;
            }
            // Pair each link with the single distinct name its nearest public container holds.
            // Distinct destinations within the chosen control class remain ambiguous.
            const pairedLinks = { view: { matches: new Set<string>(), doubled: false }, price: { matches: new Set<string>(), doubled: false } };
            for (const link of links) {
                let container = link.element.parentElement, paired: string | null = null, several = false;
                for (let depth = 0; container && depth < 12; depth++, container = container.parentElement) {
                    if (!publicContext(container) || sensitiveControls.some(e => container!.contains(e)))
                        break;
                    const inside = new Set(names.filter(n => container!.contains(n.element)).map(n => n.label)), cardHrefs = new Set(links.filter(other => other.kind === link.kind && container!.contains(other.element)).map(other => other.href));
                    if (inside.size > 1)
                        break;
                    if (inside.size === 1) {
                        paired = [...inside][0]!;
                        several = cardHrefs.size > 1;
                        break;
                    }
                }
                if (paired === name) {
                    const group = pairedLinks[link.kind];
                    if (several)
                        group.doubled = true;
                    else
                        group.matches.add(link.href);
                }
            }
            if (!same())
                return changed;
            const { matches, doubled } = pairedLinks.view.doubled || pairedLinks.view.matches.size ? pairedLinks.view : pairedLinks.price;
            if (doubled || matches.size > 1)
                return { outcome: 'ambiguous' };
            if (matches.size === 0)
                return { outcome: 'not-found' };
            return { outcome: 'found', href: [...matches][0]! };
        }
        catch {
            return changed;
        }
    };
    if (q && typeof q === 'object' && 'mode' in q && q.mode === 'rate-link')
        return rateLink(q);
    // Hints inspect only fixed structural attributes, never input values or prices.
    if (mode === 'hints') {
        const changed = (): MarriottPriceHints => ({ state: 'context-changed', destinationHint: false, rateHint: false });
        if (!same())
            return changed();
        let destinationHint = false, rateHint = false;
        const controls = [...document.querySelectorAll('input,select,textarea,button')];
        if (controls.length <= 6000) {
            const { visible, publicContext } = guards(controls), landmarks = controls.filter(destinationLandmark), fields = landmarks.filter(destinationControl);
            destinationHint = landmarks.length === 1 && fields.length === 1 && visible(fields[0]!) && publicContext(fields[0]!);
            const links = document.querySelectorAll('a[href]');
            for (let i = 0; i < Math.min(links.length, 6000); i++) {
                try {
                    const u = new URL(links[i]!.getAttribute('href') ?? '', href);
                    if (u.origin === 'https://www.marriott.com' && !u.username && !u.password && u.pathname === '/search/availabilityCalendar.mi' && visible(links[i]!) && publicContext(links[i]!)) {
                        rateHint = true;
                        break;
                    }
                }
                catch { }
            }
        }
        return same() ? { state: 'sampled', destinationHint, rateHint } : changed();
    }
    const result = collect(q as MarriottPublicQuery, label!, maxDistanceKm!, name, brand);
    // A synchronous collection can still trigger a same-document rewrite/getter.
    if (same()) return result;
    return { ...result, status: 'site-changed', destinationProof: null, ratesParsed: false, readiness: { ...readiness, destination: 'not-evaluated' }, properties: [], failures: [], candidateCount: 0, propertyCount: 0, pagination: { from: 0, to: 0, total: 0, page: 0, terminal: false, firstDistanceKm: null, lastDistanceKm: null }, coverage: { catalogHotels: 0, matchingHotels: 0, withinDistanceHotels: 0, distanceUnknownHotels: 0, selectedHotels: 0, attemptedHotels: 0, publicPricedHotels: 0, noVerifiedPriceHotels: 0, failedHotels: 0, unattemptedHotels: 0, stopReason: 'site-changed', maxDistanceKm: maxDistanceKm!, basis: 'provider-straight-line-from-resolved-destination', extent: 'provider-pagination' }, observedAt: Date.now() };
}
