import fs from 'node:fs';
import path from 'node:path';
import { privateRead, readDeviceConnection, type Connection } from '../../browser-extension/src/install.js';
import { exactKeys } from '../../browser-extension/src/protocol.js';
import { writePrivate, stateError, type StateErrorFactory } from './private-file.js';
// Device-only state readers are shared with the installed credential worker.
// Keep this module independent of Sessions and repository/configuration discovery.
export const hotelSettingsName = 'hotel.json';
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
    // Profile/transport-only read for the profile-session policy: settings and the
    // device connection, never an account binding. The caller holds the profile lock.
    function readHotelProfileConnection(directory: string, profile: string): { connection: Connection } {
        readHotelBrowserSettings(directory, 'hilton', profile);
        return { connection: readDeviceConnection(hotelConnectionRoot(directory)) };
    }
    function writeHotelBrowserSettings(directory: string, settings: HotelBrowserSettings): void {
        writePrivate(path.join(hotelConnectionRoot(directory), hotelSettingsName), settings, invalidHotelBrowserState, false, invalidHotelBrowserState);
    }
    return { readHotelTransportConnection, writeHotelBrowserSettings, hotelConnectionRoot, invalidHotelBrowserState, assertHotelBrowserSource, readHotelBrowserSettings, readHotelProfileConnection };
}
export const hiltonState = createHiltonState();
