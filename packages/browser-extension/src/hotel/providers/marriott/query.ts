import { exactKeys } from '../../../protocol.js';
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
