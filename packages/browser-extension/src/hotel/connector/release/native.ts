/** TypeScript mirror of the native accessor's shared-connection checks (`HotelBridge.validate`
 * in `HotelBridge.swift`), so the installer can prove its output stays decodable without running Swift:
 * - `FileChecks.requireOwnedDirectory(connectionRoot)` — lstat, real directory, owned;
 * - `FileChecks.requirePrivateOwnedRegularFile(connection.json)` — lstat, regular, owned, mode & 0o077 == 0;
 * - connection.json ≤ 32768 bytes, a JSON object with exactly the six v2 keys, version 2,
 *   extensionId ^[a-p]{32}$, token ^[a-f0-9]{64}$, and an integer port in 1024–65535;
 * - hotel.json private/owned, ≤ 4096 bytes, exactly {version, source, profile}, version 2,
 *   source `hotels` and the bridge's profile. The installer never writes it, so before
 *   `browser setup` it may be absent; it is checked whenever present or expected.
 * The native paths never inspect the extension directory. */
import fs from 'node:fs';
import path from 'node:path';
import {validProfile} from '../../../protocol.js';

export type NativeCheck = {ok: true} | {ok: false; failure: 'root' | 'connection' | 'settings'};
const v2Keys = ['version', 'token', 'port', 'publicKey', 'extensionId', 'extensionDirectory'];
const owned = (stat: fs.Stats) => process.getuid === undefined || stat.uid === process.getuid();
function privateOwnedRegular(file: string): boolean {
    const stat = fs.lstatSync(file, {throwIfNoEntry: false});
    return !!stat && stat.isFile() && !stat.isSymbolicLink() && owned(stat) && (stat.mode & 0o077) === 0;
}
function jsonObject(file: string, limit: number): Record<string, unknown> | undefined {
    try {
        const bytes = fs.readFileSync(file);
        if (bytes.length > limit) return undefined;
        const value: unknown = JSON.parse(bytes.toString('utf8'));
        return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
    } catch { return undefined; }
}
const sameKeys = (value: Record<string, unknown>, keys: string[]) => Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
// Swift `as? Int == 2` accepts an integral JSON number 2, never a boolean or string.
const isTwo = (value: unknown) => typeof value === 'number' && value === 2;
const validPort = (value: unknown) => typeof value === 'number' && Number.isInteger(value) && value >= 1024 && value <= 65535;

export function nativeConnectionCheck(root: string, profile?: string): NativeCheck {
    const stat = fs.lstatSync(root, {throwIfNoEntry: false});
    if (!stat || !stat.isDirectory() || stat.isSymbolicLink() || !owned(stat)) return {ok: false, failure: 'root'};
    const connectionFile = path.join(root, 'connection.json');
    if (!privateOwnedRegular(connectionFile)) return {ok: false, failure: 'connection'};
    const connection = jsonObject(connectionFile, 32768);
    if (!connection || !sameKeys(connection, v2Keys) || !isTwo(connection.version) ||
        typeof connection.extensionId !== 'string' || !/^[a-p]{32}$/.test(connection.extensionId) ||
        typeof connection.token !== 'string' || !/^[a-f0-9]{64}$/.test(connection.token) || !validPort(connection.port)) return {ok: false, failure: 'connection'};
    const settingsFile = path.join(root, 'hotel.json');
    if (profile !== undefined || fs.lstatSync(settingsFile, {throwIfNoEntry: false})) {
        if (!privateOwnedRegular(settingsFile)) return {ok: false, failure: 'settings'};
        const value = jsonObject(settingsFile, 4096);
        if (!value || !sameKeys(value, ['version', 'source', 'profile']) || !isTwo(value.version) || value.source !== 'hotels' ||
            !validProfile(value.profile) || (profile !== undefined && value.profile !== profile)) return {ok: false, failure: 'settings'};
    }
    return {ok: true};
}
