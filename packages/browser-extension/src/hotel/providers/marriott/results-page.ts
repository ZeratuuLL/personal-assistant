import type { MarriottPublicQuery } from './query.js';
import type { MarriottDestinationProof, MarriottPublicPricePage, MarriottPublicProperty, MarriottPriceReadiness, MarriottPriceHints } from './protocol.js';
import type { MarriottRateLinkPageResult } from './rate-link-page.js';
type MarriottRateLinkMode = { mode: 'rate-link'; name: string; amount: number };
// Serialized alone. A rate-link href stays internal to the owned navigation; listing
// results export no source href, field value or account evidence.
export function marriottPublicPricePage(href: string, q: MarriottPublicQuery, label: string, limit: number, mode?: 'snapshot' | 'hints', captureResponseStatus?: boolean): MarriottPublicPricePage | MarriottPriceHints;
export function marriottPublicPricePage(href: string, q: MarriottRateLinkMode): MarriottRateLinkPageResult;
export function marriottPublicPricePage(href: string, q: MarriottPublicQuery | MarriottRateLinkMode, label?: string, limit?: number, mode: 'snapshot' | 'hints' = 'snapshot', captureResponseStatus = true): MarriottPublicPricePage | MarriottPriceHints | MarriottRateLinkPageResult {
    const readiness: MarriottPriceReadiness = { destination: 'not-evaluated', destinationHint: null, rateHint: null, wait: 'not-needed', waitMs: 0, passes: 1 };
    const root = document.documentElement;
    // The serialized reader cannot reference the imported URL helper.
    function marriottPublicPriceUrlsEquivalent(expected: unknown, current: unknown): boolean {
        const parse = (value: unknown) => {
            if (typeof value !== 'string' || value.length === 0 || value.length > 8192 || /[\x00-\x20\x7f]/.test(value))
                return null;
            const fragment = value.indexOf('#');
            if (fragment !== -1 && value.slice(fragment) !== '#/0/')
                return null;
            try {
                decodeURIComponent(value);
                const url = new URL(value);
                if (url.origin !== 'https://www.marriott.com' || url.pathname !== '/search/findHotels.mi' || url.username || url.password || url.hash !== (fragment === -1 ? '' : '#/0/'))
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
    const collect = (q: MarriottPublicQuery, label: string, limit: number): MarriottPublicPricePage => {
        readiness.destination = 'not-evaluated';
        let destinationProof: MarriottDestinationProof | null = null, initialResponseStatus: number | null = null;
        const metadata = () => captureResponseStatus ? { initialResponseStatus } : {};
        const observedAt = Date.now(), empty = (status: MarriottPublicPricePage['status']): MarriottPublicPricePage => ({ ...metadata(), status, destinationProof, ratesParsed: false, readiness: { ...readiness }, properties: [], failures: [], candidateCount: 0, propertyCount: 0, truncated: false, observedAt });
        const privateText = /[\x00-\x1f\x7f]|[\w.+-]+@[\w.-]+\.[a-z]{2,}|bearer\s|(?:api[_-]?key|token|secret|authorization)\s*[:=]|(?:access|refresh|session)[_-]?token|eyJ[A-Za-z0-9_-]{16}|\d{7,}|account|profile|password|passcode|credential|username|email|authenticat|sign[\s_-]?(?:in|out)|log[\s_-]?(?:in|out)|member|loyalty|bonvoy|confirmation|payment|receipt|recent|history|saved/i;
        const safe = (s: string, max: number) => s.trim().length > 0 && s.length <= max && !privateText.test(s) && !/[<>]|https?:\/\//i.test(s);
        const place = (s: string) => s.normalize('NFKC').replace(/(?:,|\s)\s*(?:United States|USA|US)\s*$/i, ', USA').replace(/[^\p{L}\p{N}]/gu, '').toLowerCase();
        try {
            if (!same() || !Number.isInteger(limit) || limit < 1 || limit > 40)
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
                if (rates.length > 2048)
                    return empty('site-changed');
            }
            const properties: MarriottPublicProperty[] = [], seen = new Set<string>();
            let truncated = false;
            for (const rate of rates) {
                let container = rate.element.parentElement, paired = false, reason = 'ancestor-limit';
                for (let depth = 0; container && depth < 12; depth++, container = container.parentElement) {
                    if (!publicContext(container) || sensitiveControls.some(e => container!.contains(e))) {
                        reason = 'private-context';
                        break;
                    }
                    const eligible = names.filter(n => container!.contains(n.element)), products = rates.filter(r => container!.contains(r.element));
                    const distinctNames = new Map(eligible.map(n => [normalize(n.label), n.label])), distinctRates = new Set(products.map(r => JSON.stringify([normalize(r.label), r.href])));
                    if (distinctNames.size > 1) {
                        reason = 'name-ambiguous';
                        break;
                    }
                    if (distinctRates.size > 1) {
                        reason = 'rate-ambiguous';
                        break;
                    }
                    if (distinctNames.size === 1 && distinctRates.size === 1) {
                        const name = [...distinctNames.values()][0]!, key = normalize(name);
                        if (!seen.has(key)) {
                            seen.add(key);
                            if (properties.length < limit)
                                properties.push({ name, amount: rate.amount, reference: linkReference(rate.href) });
                            else
                                truncated = true;
                        }
                        paired = true;
                        break;
                    }
                    reason = 'name-missing';
                }
                if (!paired)
                    reject(reason);
            }
            function linkReference(value: string): string { const u = new URL(value); return u.origin + u.pathname; }
            const result: MarriottPublicPricePage = { ...metadata(), destinationProof, ratesParsed: true, readiness: { ...readiness }, status: properties.length ? 'ready' : 'pricing-unavailable', properties, failures: [...failures].map(([reason, count]) => ({ reason: reason as any, count })), candidateCount: rates.length, propertyCount: seen.size, truncated, observedAt };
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
    const result = collect(q as MarriottPublicQuery, label!, limit!);
    // A synchronous collection can still trigger a same-document rewrite/getter.
    return same() ? result : { status: 'site-changed', destinationProof: null, ratesParsed: false, readiness: { ...readiness, destination: 'not-evaluated' }, properties: [], failures: [], candidateCount: 0, propertyCount: 0, truncated: false, observedAt: Date.now() };
}
