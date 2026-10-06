import { exactKeys } from '../../../protocol.js';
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
