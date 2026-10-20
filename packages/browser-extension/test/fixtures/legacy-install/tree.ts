// Synthetic 0.3 hotel connection trees for legacy characterization tests.
// Every root is a private temporary directory; nothing here reads a real profile.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {assertIsolated} from './isolated-home.js';
import {hotelBridgeNamespace, hotelBridgeState} from '../../../../hotel-state/src/bridge.js';
import {install} from '../../../src/install.js';
import {Sessions} from '../../../../hotel-harness/src/session.js';

/** The neutral hotels namespace that owns the one connection for `profile`. */
export const namespace = hotelBridgeNamespace;
export const profile = 'personal';
const inventoryFile = fileURLToPath(new URL('../../../hotel-bundle.json', import.meta.url));
const inventory = JSON.parse(fs.readFileSync(inventoryFile, 'utf8')) as {scripts: Record<string, string>; assets: Record<string, string>};
/** Shipped names in the repository inventory order (scripts, then assets). */
export const inventoryNames = [...Object.keys(inventory.scripts), ...Object.keys(inventory.assets)];
/** Caller-owned assets the 0.3 setup passed to `install()`. */
const extraAssetNames = inventoryNames.filter(name => name !== 'worker.js' && name !== 'manifest.json');

export function writeBundle(directory: string, version: string, marker = version): string {
    assertIsolated(directory);
    fs.mkdirSync(directory, {recursive: true, mode: 0o700});
    for (const name of inventoryNames) {
        const contents = name === 'manifest.json'
            ? JSON.stringify({manifest_version: 3, name: 'Personal Assistant — Hotels', version, permissions: ['storage'], host_permissions: ['https://www.hilton.com/*']})
            : `// synthetic ${name} ${marker}\n`;
        fs.writeFileSync(path.join(directory, name), contents, {mode: 0o600});
    }
    return directory;
}

export interface Entry {type: 'file' | 'directory' | 'symlink' | 'other'; mode: number; size?: number; sha256?: string; target?: string}
export type Snapshot = Record<string, Entry>;
/** Every entry under `root` (recursive, not following links) with type, permission bits and content digest. */
export function snapshot(root: string): Snapshot {
    const result: Snapshot = {};
    const walk = (directory: string, prefix: string) => {
        for (const name of fs.readdirSync(directory).sort()) {
            const file = path.join(directory, name), relative = prefix ? prefix + '/' + name : name, stat = fs.lstatSync(file);
            const mode = stat.mode & 0o7777;
            if (stat.isSymbolicLink()) result[relative] = {type: 'symlink', mode, target: fs.readlinkSync(file)};
            else if (stat.isDirectory()) {
                result[relative] = {type: 'directory', mode};
                // Read a protected directory without leaving its mode changed.
                if ((stat.mode & 0o500) !== 0o500) { fs.chmodSync(file, mode | 0o500); try { walk(file, relative); } finally { fs.chmodSync(file, mode); } }
                else walk(file, relative);
            } else if (stat.isFile()) {
                let bytes: Buffer;
                if ((stat.mode & 0o400) === 0) { fs.chmodSync(file, mode | 0o400); try { bytes = fs.readFileSync(file); } finally { fs.chmodSync(file, mode); } }
                else bytes = fs.readFileSync(file);
                result[relative] = {type: 'file', mode, size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex')};
            } else result[relative] = {type: 'other', mode};
        }
    };
    walk(root, '');
    return result;
}
export function sha256(file: string): string { return createHash('sha256').update(fs.readFileSync(file)).digest('hex'); }
/** Make a tree removable again after a test applied read-only modes. */
export function unprotect(root: string): void {
    if (!fs.existsSync(root)) return;
    const stat = fs.lstatSync(root);
    if (stat.isSymbolicLink()) return;
    if (stat.isDirectory()) { fs.chmodSync(root, 0o700); for (const name of fs.readdirSync(root)) unprotect(path.join(root, name)); }
    else fs.chmodSync(root, 0o600);
}
/** Clause-16 style protection applied to the extension directory only. */
export function protect(extension: string, directoryMode = 0o500, fileMode = 0o400): void {
    for (const name of fs.readdirSync(extension)) fs.chmodSync(path.join(extension, name), fileMode);
    fs.chmodSync(extension, directoryMode);
}

export function legacyFixture() {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'hotel-legacy-install-')));
    assertIsolated(root);
    fs.chmodSync(root, 0o700);
    const sessions = new Sessions(path.join(root, 'browser-profiles'));
    const directory = sessions.ensure(namespace, profile);
    const bridge = sessions.bridgeRoot(profile);
    const bundles = path.join(root, 'bundles');
    const bundle = (version: string, marker?: string) => writeBundle(path.join(bundles, version + (marker ? '-' + marker : '')), version, marker);
    // What the retired 0.3 setup did: the shared `install()` plus the hotel.json settings file.
    const setup = async (bundleDirectory: string) => {
        const extraAssets = new Map(extraAssetNames.map(name => [name, fs.readFileSync(path.join(bundleDirectory, name), 'utf8')] as const));
        const installed = await install(bridge, undefined, undefined, bundleDirectory, extraAssets, {renderInstructions: () => ''});
        hotelBridgeState.writeHotelBridgeSettings(sessions.root, profile);
        return installed;
    };
    return {root, sessions, directory, bridge, extension: path.join(bridge, 'extension'), bundle, setup,
        cleanup() { unprotect(root); fs.rmSync(root, {recursive: true, force: true}); }};
}
