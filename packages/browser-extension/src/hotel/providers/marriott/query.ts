import { exactKeys } from '../../../protocol.js';
const privatePath = /account|profile|password|passcode|credential|username|email|auth|sign[_.-]?in|log[_.-]?in|member|loyalty|bonvoy|confirmation|reservation|payment|receipt|checkout|recent|history|saved|token|secret|api[_.-]?key/i;
export function publicMarriottPath(path: unknown): path is string { return typeof path === 'string' && path.length <= 512 && /^\/(?!\/)[A-Za-z0-9/_.~-]*$/.test(path) && !privatePath.test(path) && new URL(path, 'https://www.marriott.com').pathname === path; }
export interface MarriottPublicQuery {
    destination: string;
    checkIn: string;
    checkOut: string;
    adults: number;
}
export function normalizeMarriottPlace(value: string): string {
    return value.normalize('NFKC').replace(/(?:,|\s)\s*(?:United States|USA|US)\s*$/i, ', USA').replace(/[^\p{L}\p{N}]/gu, '').toLowerCase();
}
const date = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v) && Number.isFinite(Date.parse(v + 'T00:00:00Z')) && new Date(v + 'T00:00:00Z').toISOString().slice(0, 10) === v;
export function validMarriottPublicQuery(q: MarriottPublicQuery): boolean { return !!q && typeof q.destination === 'string' && q.destination.trim().length > 0 && q.destination.length <= 120 && !/[\x00-\x1f\x7f]/.test(q.destination) && date(q.checkIn) && date(q.checkOut) && q.checkOut > q.checkIn && Number.isInteger(q.adults) && q.adults >= 1 && q.adults <= 3; }
const displayDate = (v: string) => v.slice(5, 7) + '/' + v.slice(8, 10) + '/' + v.slice(0, 4);
const incoming = ['fromDate', 'fromDateDefaultFormat', 't-start'], outgoing = ['toDate', 'toDateDefaultFormat', 'fromToDate_submit', 't-end'];
export function marriottManagedValues(q: MarriottPublicQuery): Record<string, string> { return Object.fromEntries([...incoming.map(k => [k, displayDate(q.checkIn)]), ...outgoing.map(k => [k, displayDate(q.checkOut)]), ['lengthOfStay', String((Date.parse(q.checkOut) - Date.parse(q.checkIn)) / 86400000)], ['roomCount', '1'], ['numAdultsPerRoom', String(q.adults)], ['childrenCount', '0'], ['useRewardsPoints', 'false']]); }
export function buildMarriottDirectResultsUrl(q: MarriottPublicQuery): string | null {
    if (!validMarriottPublicQuery(q))
        return null;
    return 'https://www.marriott.com/search/findHotels.mi?' + new URLSearchParams({ 'destinationAddress.destination': q.destination, ...marriottManagedValues(q) }).toString();
}
function parsed(href: string, label: string): URL | null {
    try {
        if (href.length > 16 * 1024)
            return null;
        const u = new URL(href);
        if (u.origin !== 'https://www.marriott.com' || u.username || u.password || !publicMarriottPath(u.pathname) || u.pathname !== '/search/findHotels.mi' || [...u.searchParams].length > 256)
            return null;
        if (u.searchParams.getAll('destinationAddress.destination').length !== 1 || normalizeMarriottPlace(u.searchParams.get('destinationAddress.destination') ?? '') !== normalizeMarriottPlace(label))
            return null;
        for (const k of [...incoming, ...outgoing, 'lengthOfStay', 'roomCount', 'numAdultsPerRoom', 'childrenCount', 'useRewardsPoints'])
            if (u.searchParams.getAll(k).length !== 1)
                return null;
        return u;
    }
    catch {
        return null;
    }
}
export function buildMarriottRequestedUrl(href: string, label: string, q: MarriottPublicQuery): string | null {
    if (!validMarriottPublicQuery(q))
        return null;
    const u = parsed(href, label);
    if (!u)
        return null;
    const toIso = (s: string | null) => s && /^\d{2}\/\d{2}\/\d{4}$/.test(s) ? s.slice(6) + '-' + s.slice(0, 2) + '-' + s.slice(3, 5) : '';
    const old = { destination: label, checkIn: toIso(u.searchParams.get('fromDate')), checkOut: toIso(u.searchParams.get('toDate')), adults: Number(u.searchParams.get('numAdultsPerRoom')) };
    if (!validMarriottPublicQuery(old))
        return null;
    const current = marriottManagedValues(old);
    if (Object.entries(current).some(([k, v]) => u.searchParams.get(k) !== v))
        return null;
    const values = marriottManagedValues(q), segments = u.search.slice(1).split('&');
    const updated = segments.map(segment => {
        const at = segment.indexOf('=');
        let name: string;
        try {
            name = decodeURIComponent((at < 0 ? segment : segment.slice(0, at)).replace(/\+/g, ' '));
        }
        catch {
            return null;
        }
        return Object.hasOwn(values, name) ? (at < 0 ? segment : segment.slice(0, at)) + '=' + encodeURIComponent(values[name]!) : segment;
    });
    if (updated.some(x => x === null))
        return null;
    return u.origin + u.pathname + '?' + updated.join('&');
}
export function matchesMarriottRequestedUrl(href: string, label: string, q: MarriottPublicQuery): boolean {
    const u = parsed(href, label);
    return validMarriottPublicQuery(q) && !!u && Object.entries(marriottManagedValues(q)).every(([k, v]) => u.searchParams.get(k) === v);
}
export const marriottPriceManagedQueryKeys = ['childrenCount', 'destinationAddress.destination', 'fromDate', 'fromDateDefaultFormat', 'fromToDate_submit', 'lengthOfStay', 'numAdultsPerRoom', 'roomCount', 't-end', 't-start', 'toDate', 'toDateDefaultFormat', 'useRewardsPoints'] as const;
export const marriottPriceUrlChangeKinds = ['unavailable', 'origin-changed', 'path-changed', 'managed-query-changed', 'other-query-changed', 'fragment-only', 'equivalent'] as const;
export interface MarriottPriceUrlChange {
    kind: typeof marriottPriceUrlChangeKinds[number];
    changedManagedKeys: typeof marriottPriceManagedQueryKeys[number][];
    addedKeyCount: number | null;
    removedKeyCount: number | null;
}
export function validMarriottPriceUrlChange(v: unknown): v is MarriottPriceUrlChange {
    if (!exactKeys(v, ['kind', 'changedManagedKeys', 'addedKeyCount', 'removedKeyCount']) || !marriottPriceUrlChangeKinds.includes(v.kind as any) || !Array.isArray(v.changedManagedKeys) || v.changedManagedKeys.length > marriottPriceManagedQueryKeys.length || v.changedManagedKeys.some(k => !marriottPriceManagedQueryKeys.includes(k as any)) || new Set(v.changedManagedKeys).size !== v.changedManagedKeys.length || JSON.stringify(v.changedManagedKeys) !== JSON.stringify([...v.changedManagedKeys].sort()))
        return false;
    if (v.kind === 'unavailable')
        return v.changedManagedKeys.length === 0 && v.addedKeyCount === null && v.removedKeyCount === null;
    if (!Number.isSafeInteger(v.addedKeyCount) || Number(v.addedKeyCount) < 0 || Number(v.addedKeyCount) > 128 || !Number.isSafeInteger(v.removedKeyCount) || Number(v.removedKeyCount) < 0 || Number(v.removedKeyCount) > 128)
        return false;
    if (v.kind === 'managed-query-changed' && v.changedManagedKeys.length === 0 || ['other-query-changed', 'fragment-only', 'equivalent'].includes(String(v.kind)) && v.changedManagedKeys.length !== 0)
        return false;
    return !['fragment-only', 'equivalent'].includes(String(v.kind)) || v.addedKeyCount === 0 && v.removedKeyCount === 0;
}
// This is an in-memory comparison of already-read metadata, never a browser read.
export function classifyMarriottPriceUrlChange(expected: unknown, current: unknown): MarriottPriceUrlChange {
    const unavailable = (): MarriottPriceUrlChange => ({ kind: 'unavailable', changedManagedKeys: [], addedKeyCount: null, removedKeyCount: null });
    const parse = (value: unknown) => {
        if (typeof value !== 'string' || value.length === 0 || value.length > 8192 || /[\x00-\x20\x7f]/.test(value))
            return null;
        try {
            decodeURIComponent(value);
            const url = new URL(value);
            if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password)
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
            return { url, query };
        }
        catch {
            return null;
        }
    };
    const before = parse(expected), after = parse(current);
    if (!before || !after)
        return unavailable();
    const keys = new Set([...before.query.keys(), ...after.query.keys()]);
    const changed = [...keys].filter(key => JSON.stringify(before.query.get(key)) !== JSON.stringify(after.query.get(key)));
    const changedManagedKeys = marriottPriceManagedQueryKeys.filter(key => changed.includes(key));
    const addedKeyCount = [...after.query.keys()].filter(key => !before.query.has(key)).length, removedKeyCount = [...before.query.keys()].filter(key => !after.query.has(key)).length;
    const kind: MarriottPriceUrlChange['kind'] = before.url.origin !== after.url.origin ? 'origin-changed' : before.url.pathname !== after.url.pathname ? 'path-changed' : changedManagedKeys.length ? 'managed-query-changed' : changed.length ? 'other-query-changed' : before.url.hash !== after.url.hash ? 'fragment-only' : 'equivalent';
    return { kind, changedManagedKeys, addedKeyCount, removedKeyCount };
}
// Price reads alone tolerate the two observed presentation pairs and literal #/0/.
// This must stay equivalent to the self-contained serialized-page comparator.
export function marriottPublicPriceUrlsEquivalent(expected: unknown, current: unknown): boolean {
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
