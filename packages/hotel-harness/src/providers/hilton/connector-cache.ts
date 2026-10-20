import {createHash, randomUUID} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {profilePriceResultMatchesRequest, type HiltonProfilePriceRequest, type HiltonProfilePriceResult} from '../../../../browser-extension/src/hotel/providers/hilton/protocol.js';
import {validHiltonListings, type HiltonListings} from './listing.js';

/** The 15-minute raw-result cache (`.hotel-cache/hilton-native/<key>.json`), revision 8:
 * keyed by provider/profile, the existing transport provenance (the installed extension ID)
 * and the normalized search request, never by an account. Older revisions are misses. A hit
 * is a historical capture of this profile, never a session observation, and never changes
 * the attempt record. Revision 8 keeps each hotel's listed rates beside the raw result. */
export const hiltonCacheMaxAgeMs = 900000;
/** Listed rates for every hotel (up to 150 hotels, about 10 KiB each live) fit well under this. */
const hiltonCacheBytes = 8 * 1024 * 1024;
export interface HiltonCacheEntry {raw: HiltonProfilePriceResult; listings: HiltonListings}
export const hiltonCacheKey = (extensionId: string, request: HiltonProfilePriceRequest): string => createHash('sha256').update(JSON.stringify([8, 'hilton', request.profile, extensionId, request])).digest('hex');
const fileOf = (directory: string, key: string) => path.join(directory, '.hotel-cache', 'hilton-native', key + '.json');
export function readHiltonCache(directory: string, key: string, request: HiltonProfilePriceRequest, now = Date.now()): HiltonCacheEntry | undefined {
    try {
        const file = fileOf(directory, key), stat = fs.lstatSync(file);
        if (!stat.isFile() || stat.isSymbolicLink() || stat.size > hiltonCacheBytes) return undefined;
        const candidate = JSON.parse(fs.readFileSync(file, 'utf8'));
        const raw = candidate?.raw;
        if (candidate && Object.keys(candidate).sort().join(',') === 'listings,raw' && profilePriceResultMatchesRequest(raw, request) && ['complete', 'partial'].includes(raw.status) && now - raw.observedAt >= 0 && now - raw.observedAt < hiltonCacheMaxAgeMs && validHiltonListings(candidate.listings, raw.hotels.map(h => h.code))) return {raw, listings: candidate.listings};
    } catch { /* Read once from the provider if absent or invalid. */ }
    return undefined;
}
export function writeHiltonCache(directory: string, key: string, entry: HiltonCacheEntry): void {
    const file = fileOf(directory, key);
    fs.mkdirSync(path.dirname(file), {recursive: true, mode: 0o700});
    const temporary = file + '.' + randomUUID();
    try { fs.writeFileSync(temporary, JSON.stringify({raw: entry.raw, listings: entry.listings}), {flag: 'wx', mode: 0o600}); fs.renameSync(temporary, file); } finally { fs.rmSync(temporary, {force: true}); }
}
