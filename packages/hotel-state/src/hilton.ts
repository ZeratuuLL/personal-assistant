import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { privateRead, readDeviceConnection, type Connection } from '../../browser-extension/src/install.js';
import { exactKeys } from '../../browser-extension/src/protocol.js';
import { validProof, type AccountProof } from '../../browser-extension/src/account-protocol.js';
import { writePrivate, stateError, type StateErrorFactory } from './private-file.js';
// Device-only state readers are shared with the installed credential worker.
// Keep this module independent of Sessions and repository/configuration discovery.
export const hotelSettingsName = 'hotel.json', hotelBindingName = 'account.json';
const hiltonSuppressionName = 'recovery-suppression.json';
export type HotelBrowserSettings = {
    version: 2;
    source: 'hilton';
    profile: string;
} | {
    version: 1;
    source: 'hilton';
    profile: string;
    browserSubdir: string;
};
export interface HotelBrowserBinding extends AccountProof {
    version: 1;
    source: 'hilton';
    profile: string;
    extensionId: string;
    establishedAt: number;
}
// v1 markers (no attempt identifier) remain readable and keep suppressing; only
// a v2 marker carries the random attemptId that lets its own attempt remove it.
export type HiltonRecoverySuppression = {
    version: 1;
    source: 'hilton';
    profile: string;
    extensionId: string;
    bindingFingerprint: string;
    reason: 'password-effect-unknown';
    createdAt: number;
} | {
    version: 2;
    source: 'hilton';
    profile: string;
    extensionId: string;
    bindingFingerprint: string;
    reason: 'password-effect-unknown';
    createdAt: number;
    attemptId: string;
};
// Configure error translation once at the caller boundary; codecs hold no state,
// acquire no locks, and perform no browser or recovery work.
export function createHiltonState(error: StateErrorFactory = stateError) {
    const hotelConnectionRoot = (directory: string) => path.join(directory, '.hotel-browser-bridge');
    function invalidHotelBrowserState(): never { throw error('HOTEL_BROWSER_STATE_INVALID'); }
    function assertHotelBrowserSource(source: string): asserts source is 'hilton' { if (source !== 'hilton')
        throw error('HOTEL_BROWSER_UNSUPPORTED'); }
    function privateDirectory(directory: string): void {
        const stat = fs.lstatSync(directory, { throwIfNoEntry: false });
        if (!stat?.isDirectory() || stat.isSymbolicLink() || (process.getuid && stat.uid !== process.getuid()) || (process.platform !== 'win32' && (stat.mode & 0o077) !== 0))
            invalidHotelBrowserState();
    }
    const legacyBrowserSubdir = /^(?:\.hotel-browser-chrome|\.account-session-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}|browser)$/;
    function validSettings(value: unknown, source: string, profile: string, legacyAllowed: boolean): value is HotelBrowserSettings {
        const current = exactKeys(value, ['version', 'source', 'profile']) && value.version === 2;
        const legacy = legacyAllowed && exactKeys(value, ['version', 'source', 'profile', 'browserSubdir']) && value.version === 1 && typeof value.browserSubdir === 'string' && legacyBrowserSubdir.test(value.browserSubdir);
        return (current || legacy) && (value as HotelBrowserSettings).source === source && (value as HotelBrowserSettings).profile === profile;
    }
    // Routed providers require v2 settings. Keep their smaller read limit and do not
    // inspect the Hilton account: this connection is only their explicit transport.
    function readHotelTransportConnection(directory: string, profile: string): Connection {
        const root = hotelConnectionRoot(directory);
        let value: unknown;
        try {
            value = JSON.parse(privateRead(path.join(root, hotelSettingsName), 4096));
        }
        catch {
            invalidHotelBrowserState();
        }
        if (!validSettings(value, 'hilton', profile, false))
            invalidHotelBrowserState();
        return readDeviceConnection(root);
    }
    function readHotelBrowserSettings(directory: string, source: string, profile: string): HotelBrowserSettings {
        assertHotelBrowserSource(source);
        const root = hotelConnectionRoot(directory);
        privateDirectory(root);
        let value: unknown;
        try {
            value = JSON.parse(privateRead(path.join(root, hotelSettingsName)));
        }
        catch {
            invalidHotelBrowserState();
        }
        // Legacy directory names remain inert metadata. Never inspect or prepare their
        // paths when using an already-installed everyday Chrome connection.
        if (!validSettings(value, source, profile, true))
            invalidHotelBrowserState();
        return value;
    }
    function readHotelBrowserBinding(directory: string, source: string, profile: string, connection: Connection): HotelBrowserBinding | undefined {
        assertHotelBrowserSource(source);
        const root = hotelConnectionRoot(directory);
        privateDirectory(root);
        const file = path.join(root, hotelBindingName);
        if (!fs.lstatSync(file, { throwIfNoEntry: false }))
            return;
        let value: unknown;
        try {
            value = JSON.parse(privateRead(file, 4096));
        }
        catch {
            invalidHotelBrowserState();
        }
        if (!exactKeys(value, ['version', 'source', 'profile', 'extensionId', 'establishedAt', 'salt', 'identityDigest']) || value.version !== 1 || value.source !== source || value.profile !== profile || value.extensionId !== connection.extensionId || !Number.isSafeInteger(value.establishedAt) || Number(value.establishedAt) <= 0 || !validProof({ salt: value.salt, identityDigest: value.identityDigest }))
            invalidHotelBrowserState();
        return value as unknown as HotelBrowserBinding;
    }
    // The caller holds the normal profile lock (including the native accessor's lock).
    // These reads never prepare a profile or establish/replace an account binding.
    function readBoundHotelConnection(directory: string, source: string, profile: string) {
        readHotelBrowserSettings(directory, source, profile);
        const connection = readDeviceConnection(hotelConnectionRoot(directory));
        const binding = readHotelBrowserBinding(directory, source, profile, connection);
        if (!binding)
            throw error('HOTEL_ACCOUNT_CONNECT_REQUIRED');
        return { connection, binding };
    }
    // Profile/transport-only read for the profile-session policy: settings and the
    // device connection, never an account binding. The caller holds the profile lock.
    function readHotelProfileConnection(directory: string, profile: string): { connection: Connection } {
        readHotelBrowserSettings(directory, 'hilton', profile);
        return { connection: readDeviceConnection(hotelConnectionRoot(directory)) };
    }
    function suppressionFingerprint(binding: HotelBrowserBinding): string {
        return createHash('sha256').update(binding.salt + '\0' + binding.identityDigest).digest('hex');
    }
    function suppressionFile(directory: string): string { return path.join(hotelConnectionRoot(directory), hiltonSuppressionName); }
    function hasHiltonRecoverySuppression(directory: string): boolean { return !!fs.lstatSync(suppressionFile(directory), { throwIfNoEntry: false }); }
    function validSuppression(value: unknown, binding: HotelBrowserBinding): value is HiltonRecoverySuppression {
        const v2 = !!value && typeof value === 'object' && (value as {
            version?: unknown;
        }).version === 2;
        if (!exactKeys(value, ['version', 'source', 'profile', 'extensionId', 'bindingFingerprint', 'reason', 'createdAt', ...(v2 ? ['attemptId'] : [])]))
            return false;
        return (value.version === 1 || v2 && typeof value.attemptId === 'string' && /^[a-f0-9]{32}$/.test(value.attemptId)) && value.source === 'hilton' && value.profile === binding.profile && value.extensionId === binding.extensionId &&
            value.bindingFingerprint === suppressionFingerprint(binding) && value.reason === 'password-effect-unknown' &&
            Number.isSafeInteger(value.createdAt) && Number(value.createdAt) > 0;
    }
    function readSuppression(file: string, binding: HotelBrowserBinding): HiltonRecoverySuppression {
        let value: unknown;
        try {
            value = JSON.parse(privateRead(file, 4096));
        }
        catch {
            invalidHotelBrowserState();
        }
        if (!validSuppression(value, binding))
            invalidHotelBrowserState();
        return value;
    }
    function hiltonRecoverySuppressed(directory: string, binding: HotelBrowserBinding): boolean {
        const file = suppressionFile(directory), entry = fs.lstatSync(file, { throwIfNoEntry: false });
        if (!entry)
            return false;
        readSuppression(file, binding);
        return true;
    }
    // Writes a v2 marker with a fresh random attemptId and returns exactly what was
    // written, so the arming attempt can later remove only its own marker.
    function suppressHiltonRecovery(directory: string, binding: HotelBrowserBinding): HiltonRecoverySuppression {
        const root = hotelConnectionRoot(directory);
        privateDirectory(root);
        const value: HiltonRecoverySuppression = { version: 2, source: 'hilton', profile: binding.profile, extensionId: binding.extensionId, bindingFingerprint: suppressionFingerprint(binding), reason: 'password-effect-unknown', createdAt: Date.now(), attemptId: randomBytes(16).toString('hex') };
        writePrivate(suppressionFile(directory), value, invalidHotelBrowserState, false, invalidHotelBrowserState);
        return { ...value };
    }
    // Without `expected`, any valid marker for this binding is removed (existing
    // explicit callers). With `expected`, the file is removed only if every field,
    // including createdAt and attemptId, equals that exact marker; a replaced or
    // legacy marker is left in place and reported as not cleared.
    function clearHiltonRecoverySuppression(directory: string, binding: HotelBrowserBinding, expected?: HiltonRecoverySuppression): boolean {
        const file = suppressionFile(directory), entry = fs.lstatSync(file, { throwIfNoEntry: false });
        if (!entry)
            return false;
        const current = readSuppression(file, binding);
        if (expected) {
            const keys = Object.keys(expected).sort();
            if (Object.keys(current).sort().join() !== keys.join() || keys.some(key => (current as unknown as Record<string, unknown>)[key] !== (expected as unknown as Record<string, unknown>)[key]))
                return false;
        }
        try {
            fs.unlinkSync(file);
            return true;
        }
        catch {
            invalidHotelBrowserState();
        }
    }
    function writeHotelBrowserSettings(directory: string, settings: HotelBrowserSettings): void {
        writePrivate(path.join(hotelConnectionRoot(directory), hotelSettingsName), settings, invalidHotelBrowserState, false, invalidHotelBrowserState);
    }
    function establishHotelBrowserBinding(directory: string, binding: HotelBrowserBinding): void {
        writePrivate(path.join(hotelConnectionRoot(directory), hotelBindingName), binding, invalidHotelBrowserState, true, invalidHotelBrowserState);
    }
    return { readHotelTransportConnection, writeHotelBrowserSettings, establishHotelBrowserBinding, hotelConnectionRoot, invalidHotelBrowserState, assertHotelBrowserSource, readHotelBrowserSettings, readHotelBrowserBinding, readBoundHotelConnection, readHotelProfileConnection, hasHiltonRecoverySuppression, hiltonRecoverySuppressed, suppressHiltonRecovery, clearHiltonRecoverySuppression };
}
export const hiltonState = createHiltonState();
