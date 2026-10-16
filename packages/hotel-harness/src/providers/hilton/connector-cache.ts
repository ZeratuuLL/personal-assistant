import {createHash, randomUUID} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {profilePriceResultMatchesRequest, type HiltonProfilePriceRequest, type HiltonProfilePriceResult} from '../../../../browser-extension/src/hotel/providers/hilton/protocol.js';

/** The 15-minute raw-result cache (`.hotel-cache/hilton-native/<key>.json`), revision 7:
 * keyed by provider/profile, the existing transport provenance (the installed extension ID)
 * and the normalized search request, never by an account. Older revisions are misses. A hit
 * is a historical capture of this profile, never a session observation, and never changes
 * the attempt record. */
export const hiltonCacheMaxAgeMs = 900000;
export const hiltonCacheKey = (extensionId: string, request: HiltonProfilePriceRequest): string => createHash('sha256').update(JSON.stringify([7, 'hilton', request.profile, extensionId, request])).digest('hex');
const fileOf = (directory: string, key: string) => path.join(directory, '.hotel-cache', 'hilton-native', key + '.json');
export function readHiltonCache(directory: string, key: string, request: HiltonProfilePriceRequest, now = Date.now()): HiltonProfilePriceResult | undefined {
    try {
        const file = fileOf(directory, key), stat = fs.lstatSync(file);
        if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 262144) return undefined;
        const candidate = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (profilePriceResultMatchesRequest(candidate, request) && ['complete', 'partial'].includes(candidate.status) && now - candidate.observedAt >= 0 && now - candidate.observedAt < hiltonCacheMaxAgeMs) return candidate;
    } catch { /* Read once from the provider if absent or invalid. */ }
    return undefined;
}
export function writeHiltonCache(directory: string, key: string, raw: HiltonProfilePriceResult): void {
    const file = fileOf(directory, key);
    fs.mkdirSync(path.dirname(file), {recursive: true, mode: 0o700});
    const temporary = file + '.' + randomUUID();
    try { fs.writeFileSync(temporary, JSON.stringify(raw), {flag: 'wx', mode: 0o600}); fs.renameSync(temporary, file); } finally { fs.rmSync(temporary, {force: true}); }
}
