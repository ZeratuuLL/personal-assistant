// The verified cash hotel's own site-displayed rate-calendar link. The full href is
// returned only to the extension, which navigates its own inactive tab to exactly
// that link; it never enters a result.
export type MarriottRateLinkPageResult = {
    outcome: 'found';
    href: string;
} | {
    outcome: 'not-found' | 'ambiguous' | 'context-changed';
};
export function validMarriottRateLinkPageResult(value: unknown): value is MarriottRateLinkPageResult {
    if (!value || typeof value !== 'object' || Array.isArray(value))
        return false;
    const record = value as Record<string, unknown>, keys = Object.keys(record).sort().join(',');
    if (record.outcome === 'found')
        return keys === 'href,outcome' && marriottRateLinkHref(record.href);
    return keys === 'outcome' && ['not-found', 'ambiguous', 'context-changed'].includes(String(record.outcome));
}
/** Exactly a same-origin rate-calendar link: no userinfo, no control characters, bounded. */
export function marriottRateLinkHref(href: unknown): href is string {
    if (typeof href !== 'string' || href.length === 0 || href.length > 8192 || /[\x00-\x20\x7f]/.test(href))
        return false;
    try {
        const url = new URL(href);
        return url.origin === 'https://www.marriott.com' && !url.username && !url.password && url.pathname === '/search/availabilityCalendar.mi';
    }
    catch {
        return false;
    }
}
// Serialized alone in ISOLATED, read-only, on the pinned cash results document. A card
// pairs exactly one unique public hotel-name button with its public rate links (the
// cash reader's container rule): "View Rates", or the nightly price anchor whose label
// is exactly the verified cash `amount` in USD per night. Anchors sharing one href are
// one destination. Prefer a unique View Rates destination; price anchors are a fallback
// only when no View Rates anchor pairs with the requested hotel.
export function marriottRateLinkPage(href: string, name: string, amount: number): MarriottRateLinkPageResult {
    // Self-contained copy of marriottPublicPriceUrlsEquivalent (marriott-price-url-change.ts).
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
    const original = document, same = () => document === original && ['interactive', 'complete'].includes(document.readyState) && marriottPublicPriceUrlsEquivalent(href, location.href);
    const changed = { outcome: 'context-changed' as const };
    const accountContext = /[\w.+-]+@[\w.-]+\.[a-z]{2,}|bearer\s|(?:api[_-]?key|token|secret|authorization)\s*[:=]|(?:access|refresh|session)[_-]?token|eyJ[A-Za-z0-9_-]{16}|account|profile|password|passcode|credential|username|email|authenticat|sign[\s_-]?(?:in|out)|log[\s_-]?(?:in|out)|register|enroll|member|loyalty|confirmation|payment|receipt|checkout/i;
    const sensitive = (e: Element) => {
        if (!['INPUT', 'SELECT', 'TEXTAREA', 'BUTTON'].includes(e.tagName))
            return false;
        const type = (e.getAttribute('type') ?? '').toLowerCase(), autocomplete = e.getAttribute('autocomplete') ?? '';
        return ['password', 'email'].includes(type) || autocomplete.length > 256 || autocomplete.split(/\s+/).some(token => /^(?:cc-.*|current-password|new-password|one-time-code|username|email)$/i.test(token));
    };
    const normalize = (s: string) => s.normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();
    const skipped = new Set(['SCRIPT', 'STYLE', 'TEMPLATE', 'NOSCRIPT', 'IFRAME', 'INPUT', 'SELECT', 'TEXTAREA']);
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
    // The cash reader's nightly price label rule (marriott-public-price-page.ts).
    const nightly = (s: string): number | null => { const m = s.match(/^((?:[1-9]\d{0,5}|[1-9]\d{0,2}(?:,\d{3})+)(?:\.\d{2})?)\s*USD\s*\/\s*Night$/i); if (!m)
        return null; const v = Number(m[1]!.replace(/,/g, '')); return v > 0 && v <= 100000 ? v : null; };
    try {
        if (typeof name !== 'string' || name.length === 0 || name.length > 256 || typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0 || amount > 100000 || !same())
            return changed;
        const all = [...document.querySelectorAll('*')];
        if (all.length > 6000)
            return same() ? { outcome: 'not-found' } : changed;
        const sensitiveControls = all.filter(sensitive), authForms = new Set<Element>();
        for (const e of sensitiveControls) {
            const form = (e as HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement | HTMLButtonElement).form;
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
                    if (v !== null && (v.length > 512 || accountContext.test(v) || /recent|history|saved/i.test(v))) {
                        ok = false;
                        break;
                    }
                }
                const classes = current.getAttribute('class') ?? '';
                if (classes.length <= 2048 && /(?:^|[\s_-])(?:account|profile|password|credential|login|signin|member|loyalty|payment|recent|history|saved)(?:$|[\s_-])/i.test(classes))
                    ok = false;
                if (!ok)
                    break;
                current = current.parentElement;
            }
            contextCache.set(e, ok);
            return ok;
        };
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
            return s && s.length <= 256 ? s : null;
        };
        // Hotel names: typeless public buttons with a label unique on the page.
        const named = all.filter(e => e.tagName === 'BUTTON' && !e.hasAttribute('type')).map(e => ({ element: e, label: text(e) })).filter((x): x is {
            element: Element;
            label: string;
        } => x.label !== null);
        const counts = new Map<string, number>();
        for (const x of named)
            counts.set(normalize(x.label), (counts.get(normalize(x.label)) ?? 0) + 1);
        const names = named.filter(x => counts.get(normalize(x.label)) === 1 && x.label !== 'Go To Details opens in New window');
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
}
