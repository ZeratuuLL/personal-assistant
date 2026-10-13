import {createHash, randomUUID} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {priceResultMatchesRequest, type HiltonPriceRequest, type HiltonPriceResult} from '../../../../browser-extension/src/hotel/providers/hilton/protocol.js';

/** The 15-minute binding-keyed raw-result cache of the 0.3 path, unchanged on disk
 * (`.hotel-cache/hilton-native/<key>.json`, revision 6). Historical results are never
 * account observations; callers read this only inside recovery-policy work. */
export const hiltonCacheMaxAgeMs = 900000;
export const hiltonCacheKey = (binding: unknown, request: HiltonPriceRequest): string => createHash('sha256').update(JSON.stringify([6, JSON.stringify(binding), request])).digest('hex');
const fileOf = (directory: string, key: string) => path.join(directory, '.hotel-cache', 'hilton-native', key + '.json');
export function readHiltonCache(directory: string, key: string, request: HiltonPriceRequest, now = Date.now()): HiltonPriceResult | undefined {
    try {
        const file = fileOf(directory, key), stat = fs.lstatSync(file);
        if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 262144) return undefined;
        const candidate = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (priceResultMatchesRequest(candidate, request) && ['complete', 'partial'].includes(candidate.status) && now - candidate.observedAt >= 0 && now - candidate.observedAt < hiltonCacheMaxAgeMs) return candidate;
    } catch { /* Read once from the provider if absent or invalid. */ }
    return undefined;
}
export function writeHiltonCache(directory: string, key: string, raw: HiltonPriceResult): void {
    const file = fileOf(directory, key);
    fs.mkdirSync(path.dirname(file), {recursive: true, mode: 0o700});
    const temporary = file + '.' + randomUUID();
    try { fs.writeFileSync(temporary, JSON.stringify(raw), {flag: 'wx', mode: 0o600}); fs.renameSync(temporary, file); } finally { fs.rmSync(temporary, {force: true}); }
}
