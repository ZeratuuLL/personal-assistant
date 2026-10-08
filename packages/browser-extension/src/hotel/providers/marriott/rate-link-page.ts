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
