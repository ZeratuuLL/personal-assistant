import fs from 'node:fs';
import path from 'node:path';
import { privateRead, readDeviceConnection, type Connection } from '../../browser-extension/src/install.js';
import { exactKeys } from '../../browser-extension/src/protocol.js';
import {installationInstance} from '../../browser-extension/src/installation-instance.mjs';
import {assertInstallationTarget, readInstallationConnection, type InstallationTarget} from '../../browser-extension/src/installation-target.js';
import { writePrivate, stateError, type StateErrorFactory } from './private-file.js';
// Device-only state readers are shared with the installed credential worker.
// Keep this module independent of Sessions and repository/configuration discovery.

/** One provider-neutral Hotels extension connection per profile name, used directly by
 * every hotel provider's profile of the same name:
 * `<profiles-root>/hotels/<profile>/.hotel-browser-bridge`. Provider accounts, sessions
 * and attempt records stay under `<profiles-root>/<source>/<profile>`. */
export const hotelBridgeNamespace = 'hotels';
const bridgeName = '.hotel-browser-bridge';
const settingsName = 'hotel.json';
// 1-32 characters: segments of a-z, 0-9, _ or -, joined by single dots (never leading, trailing or doubled).
const profilePattern = /^(?=.{1,32}$)[a-z0-9_-]+(?:\.[a-z0-9_-]+)*$/;
export type HotelBridgeSettings = { version: 2; source: typeof hotelBridgeNamespace; profile: string };
export const hotelBridgeDirectory = (profilesRoot: string, profile: string) => path.join(profilesRoot, hotelBridgeNamespace, profile);
export const hotelBridgeRoot = (profilesRoot: string, profile: string, target: InstallationTarget = {kind:'legacy'}) => {
    assertInstallationTarget(target);
    return path.join(hotelBridgeDirectory(profilesRoot, profile), target.kind === 'joint' ? installationInstance().hotelFolder : bridgeName);
};
/** The profiles root above a provider profile directory `<profiles-root>/<source>/<profile>`. */
export const profilesRootOf = (providerDirectory: string) => path.dirname(path.dirname(providerDirectory));
// Configure error translation once at the caller boundary; codecs hold no state,
// acquire no locks, and perform no browser or recovery work.
export function createHotelBridgeState(error: StateErrorFactory = stateError) {
    function invalid(): never { throw error('HOTEL_BROWSER_STATE_INVALID'); }
    function checkProfile(profile: string): void { if (!profilePattern.test(profile)) throw error('INVALID_INPUT'); }
    const owned = (stat: fs.Stats) => !process.getuid || stat.uid === process.getuid();
    function privateDirectory(directory: string): void {
        const stat = fs.lstatSync(directory, { throwIfNoEntry: false });
        if (!stat?.isDirectory() || stat.isSymbolicLink() || !owned(stat) || (process.platform !== 'win32' && (stat.mode & 0o077) !== 0))
            invalid();
    }
    /** Read-only, as the native accessor's `ProfileLayout.validate` for the `hotels` layout:
     * the profiles root, `hotels` and `hotels/<profile>` are real owned directories, and
     * `.harness-profile.json` is a regular owned file of at most 4096 bytes whose JSON has
     * `version` 1 and names `hotels`/`<profile>` (other keys tolerated). Never creates or repairs. */
    function sharedProfile(profilesRoot: string, profile: string): void {
        const directory = hotelBridgeDirectory(profilesRoot, profile);
        for (const item of [profilesRoot, path.dirname(directory), directory]) {
            const stat = fs.lstatSync(item, { throwIfNoEntry: false });
            if (!stat?.isDirectory() || stat.isSymbolicLink() || !owned(stat))
                invalid();
        }
        let value: unknown;
        try {
            const marker = path.join(directory, '.harness-profile.json');
            const stat = fs.lstatSync(marker);
            if (!stat.isFile() || stat.isSymbolicLink() || !owned(stat) || stat.size > 4096)
                invalid();
            value = JSON.parse(fs.readFileSync(marker, 'utf8'));
        }
        catch {
            invalid();
        }
        const record = value as Record<string, unknown> | null;
        if (!record || typeof record !== 'object' || Array.isArray(record) || record.version !== 1 || record.source !== hotelBridgeNamespace || record.profile !== profile)
            invalid();
    }
    /** Settings and the device connection only; never an account binding. Callers choose
     * their locks: setup and the installer hold the shared hotels profile lock. */
    function readHotelBridge(profilesRoot: string, profile: string, target: InstallationTarget = {kind:'legacy'}): Connection {
        checkProfile(profile);
        sharedProfile(profilesRoot, profile);
        const root = hotelBridgeRoot(profilesRoot, profile, target);
        privateDirectory(root);
        let value: unknown;
        try {
            value = JSON.parse(privateRead(path.join(root, settingsName), 4096));
        }
        catch {
            invalid();
        }
        if (!exactKeys(value, ['version', 'source', 'profile']) || value.version !== 2 || value.source !== hotelBridgeNamespace || value.profile !== profile)
            invalid();
        const connection = readDeviceConnection(root);
        if (target.kind === 'joint') {
            const device = readInstallationConnection(target);
            if (connection.extensionId !== target.extensionId || connection.publicKey !== device.publicKey) invalid();
        }
        return connection;
    }
    function writeHotelBridgeSettings(profilesRoot: string, profile: string, target: InstallationTarget = {kind:'legacy'}): void {
        checkProfile(profile);
        const settings: HotelBridgeSettings = { version: 2, source: hotelBridgeNamespace, profile };
        writePrivate(path.join(hotelBridgeRoot(profilesRoot, profile, target), settingsName), settings, invalid, false, invalid);
    }
    return { readHotelBridge, writeHotelBridgeSettings };
}
export const hotelBridgeState = createHotelBridgeState(() => new Error('invalid hotel bridge state'));
