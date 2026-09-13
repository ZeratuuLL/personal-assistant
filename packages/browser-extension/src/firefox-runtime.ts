// Firefox managed-runtime side of E2 (Claude-owned). Provides a Firefox-specific
// account bridge Connection (schema-compatible with the Chrome Connection plus a
// pinned moz-extension `origin`), device-local install/launch of a single managed
// Firefox that hosts per-(source,profile) containers, and the private per-profile
// browser-choice reader/writer. Identity/token/port/origin are wholly separate
// from Chrome. No shared file is edited; small private-file helpers are re-derived
// locally to avoid depending on install.ts internals.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import {spawn, execFileSync} from 'node:child_process';
import {createHash, createPublicKey, generateKeyPairSync, randomBytes, randomUUID} from 'node:crypto';
import {BridgeError} from './errors.js';
import {exactKeys} from './protocol.js';
import type {Connection} from './install.js';

export const GECKO_ID = 'personal-assistant@local.invalid';
export type FirefoxConnection = Connection & {origin: string};
// Superset persisted on disk: Connection fields + origin + the moz UUID and gecko
// id used to pin that origin via the profile's extensions.webextensions.uuids pref.
interface FirefoxState extends FirefoxConnection {uuid: string; gecko: string}

export function defaultFirefoxRoot(): string {
  const home = os.homedir();
  const base = process.platform === 'darwin' ? path.join(home, 'Library', 'Application Support') :
    process.platform === 'win32' ? process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local') :
    process.env.XDG_DATA_HOME || path.join(home, '.local', 'share');
  // Sibling of the Chrome `browser-bridge` root; never inside a checkout.
  return path.join(base, 'Personal Assistant', 'firefox-browser');
}

// --- private-file helpers (0700 dirs, 0600 files, no symlinks, outside Git) ---
function outsideCheckout(root: string): void {
  if (!path.isAbsolute(root)) throw new BridgeError('INVALID_INPUT');
  let current = root;
  while (!fs.existsSync(current)) current = path.dirname(current);
  current = fs.realpathSync(current);
  for (;;) {
    if (fs.existsSync(path.join(current, '.git'))) throw new BridgeError('BRIDGE_STATE_IN_REPOSITORY');
    const parent = path.dirname(current); if (parent === current) break; current = parent;
  }
}
function secureDir(dir: string, create = false): void {
  if (create) fs.mkdirSync(dir, {recursive: true, mode: 0o700});
  const stat = fs.lstatSync(dir, {throwIfNoEntry: false});
  if (!stat) throw new BridgeError('BRIDGE_SETUP_REQUIRED');
  if (!stat.isDirectory() || stat.isSymbolicLink() || (process.getuid && stat.uid !== process.getuid()) ||
      (process.platform !== 'win32' && (stat.mode & 0o777) !== 0o700)) throw new BridgeError('BRIDGE_STATE_INVALID');
}
function privateRead(file: string, limit = 32768): string {
  let fd: number | undefined;
  try {
    if (fs.lstatSync(file).isSymbolicLink()) throw new BridgeError('BRIDGE_STATE_INVALID');
    fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0));
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size > limit || (process.getuid && stat.uid !== process.getuid()) ||
        (process.platform !== 'win32' && (stat.mode & 0o777) !== 0o600)) throw new BridgeError('BRIDGE_STATE_INVALID');
    return fs.readFileSync(fd, 'utf8');
  } catch (error) { if (error instanceof BridgeError) throw error; throw new BridgeError('BRIDGE_STATE_INVALID'); }
  finally { if (fd !== undefined) fs.closeSync(fd); }
}
function atomicWrite(file: string, contents: string, mode = 0o600): void {
  if (fs.lstatSync(file, {throwIfNoEntry: false})?.isSymbolicLink()) throw new BridgeError('BRIDGE_STATE_INVALID');
  const temp = file + '.' + randomBytes(8).toString('hex');
  try { fs.writeFileSync(temp, contents, {mode, flag: 'wx'}); fs.renameSync(temp, file); }
  finally { fs.rmSync(temp, {force: true}); }
}
function firefoxExtensionId(key: string): string {
  const bytes = Buffer.from(key, 'base64');
  const parsed = createPublicKey({key: bytes, format: 'der', type: 'spki'});
  if (parsed.asymmetricKeyType !== 'rsa' || (parsed.asymmetricKeyDetails?.modulusLength ?? 0) < 2048) throw new BridgeError('BRIDGE_STATE_INVALID');
  return [...createHash('sha256').update(bytes).digest('hex').slice(0, 32)].map(c => String.fromCharCode(97 + parseInt(c, 16))).join('');
}
function validState(v: Record<string, unknown>): boolean {
  return v.version === 2 && typeof v.token === 'string' && /^[a-f0-9]{64}$/.test(v.token) &&
    Number.isInteger(v.port) && Number(v.port) >= 1024 && Number(v.port) <= 65535 &&
    typeof v.publicKey === 'string' && /^[A-Za-z0-9+/]+={0,2}$/.test(v.publicKey) &&
    typeof v.extensionId === 'string' && v.extensionId === firefoxExtensionId(v.publicKey) &&
    v.extensionDirectory === 'extension' &&
    typeof v.uuid === 'string' && /^[0-9a-f-]{36}$/.test(v.uuid) && v.origin === 'moz-extension://' + v.uuid &&
    v.gecko === GECKO_ID;
}
async function unusedPort(): Promise<number> {
  const server = net.createServer();
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const port = (server.address() as net.AddressInfo).port;
  await new Promise<void>(resolve => server.close(() => resolve()));
  return port;
}

function stateFile(root: string): string { return path.join(root, 'connection.json'); }

function readState(root: string): FirefoxState {
  outsideCheckout(root); secureDir(root);
  const file = stateFile(root);
  if (!fs.lstatSync(file, {throwIfNoEntry: false})) throw new BridgeError('BRIDGE_SETUP_REQUIRED');
  let value: unknown;
  try { value = JSON.parse(privateRead(file)); } catch { throw new BridgeError('BRIDGE_STATE_INVALID'); }
  if (typeof value !== 'object' || value === null ||
      !exactKeys(value, ['version', 'token', 'port', 'publicKey', 'extensionId', 'extensionDirectory', 'origin', 'uuid', 'gecko']) ||
      !validState(value as Record<string, unknown>)) throw new BridgeError('BRIDGE_STATE_INVALID');
  return value as unknown as FirefoxState;
}

/** Public: validated Firefox connection (Connection fields + pinned moz origin). */
export function readFirefoxConnection(root = defaultFirefoxRoot()): FirefoxConnection {
  const s = readState(root);
  return {version: s.version, token: s.token, port: s.port, publicKey: s.publicKey,
    extensionId: s.extensionId, extensionDirectory: s.extensionDirectory, origin: s.origin};
}

// Generate identity/state once (idempotent). Distinct RSA key, token, port, UUID.
function ensureState(root: string): FirefoxState {
  outsideCheckout(root); secureDir(root, true);
  if (fs.lstatSync(stateFile(root), {throwIfNoEntry: false})) return readState(root);
  const key = generateKeyPairSync('rsa', {modulusLength: 2048, publicKeyEncoding: {type: 'spki', format: 'der'}, privateKeyEncoding: {type: 'pkcs8', format: 'der'}});
  const publicKey = key.publicKey.toString('base64'); key.privateKey.fill(0);
  const uuid = randomUUID();
  const state: FirefoxState = {
    version: 2, token: randomBytes(32).toString('hex'), port: 0, publicKey,
    extensionId: firefoxExtensionId(publicKey), extensionDirectory: 'extension',
    origin: 'moz-extension://' + uuid, uuid, gecko: GECKO_ID,
  };
  return state; // port filled by caller (async) before publish
}

// --- per-profile browser choice (read by CLI and the installed worker) ---
export function readProfileBrowser(directory: string): 'chrome' | 'firefox' {
  const file = path.join(directory, '.browser-transport.json');
  if (!fs.lstatSync(file, {throwIfNoEntry: false})) return 'chrome'; // absence => chrome
  let value: unknown;
  try { value = JSON.parse(privateRead(file, 4096)); } catch { throw new BridgeError('BRIDGE_STATE_INVALID'); }
  if (typeof value !== 'object' || value === null || !exactKeys(value, ['version', 'browser']) ||
      (value as {version: unknown}).version !== 1 || !['chrome', 'firefox'].includes((value as {browser: unknown}).browser as string))
    throw new BridgeError('BRIDGE_STATE_INVALID'); // malformed => fail closed, never silent chrome
  return (value as {browser: 'chrome' | 'firefox'}).browser;
}
/** Write the browser choice into an already-resolved, locked logical-profile dir. */
export function writeProfileBrowser(directory: string, browser: 'firefox'): void {
  secureDir(directory);
  atomicWrite(path.join(directory, '.browser-transport.json'), JSON.stringify({version: 1, browser}) + '\n');
}

// --- bundle staging (installFirefox) ---
function stageBundle(root: string, state: FirefoxState, bundleDir: string): void {
  const extension = path.join(root, 'extension'); secureDir(extension, true);
  let worker: string, manifest: Record<string, unknown>;
  try {
    worker = fs.readFileSync(path.join(bundleDir, 'worker.js'), 'utf8');
    manifest = JSON.parse(fs.readFileSync(path.join(bundleDir, 'manifest.json'), 'utf8'));
    if (!worker || worker.length > 2 * 1024 * 1024) throw Error();
  } catch { throw new BridgeError('BRIDGE_BUILD_REQUIRED'); }
  const config = 'const BRIDGE = ' + JSON.stringify({url: 'ws://127.0.0.1:' + state.port + '/browser', token: state.token}) + ';\n';
  // MV2, config first so BRIDGE is defined before worker.js; pin the gecko id used
  // for the moz-extension origin. Never inject the RSA key into a Firefox manifest.
  const staged = {
    ...manifest, manifest_version: 2, name: 'Personal Assistant — Browser',
    background: {scripts: ['config.js', 'worker.js']},
    browser_specific_settings: {gecko: {id: GECKO_ID, strict_min_version: '155.0'}},
  } as Record<string, unknown>;
  delete (staged as {key?: unknown}).key;
  for (const [name, contents] of [['worker.js', worker], ['config.js', config], ['manifest.json', JSON.stringify(staged, null, 2) + '\n']] as const) {
    const file = path.join(extension, name);
    const exists = fs.lstatSync(file, {throwIfNoEntry: false});
    if (!exists || privateRead(file, 2 * 1024 * 1024) !== contents) atomicWrite(file, contents);
  }
}

/**
 * Explicit heavy setup: generate identity/state, allocate the bridge port, stage
 * the extension bundle, and pin the moz-extension origin UUID in the managed
 * Firefox profile. The official Firefox + web-ext binaries must already be present
 * in device-local state (recorded in runtime.json by a coordinated acquisition
 * step); this call never downloads or discovers repo binaries.
 */
export async function installFirefox(root = defaultFirefoxRoot(), bundleDir?: string): Promise<void> {
  const state = ensureState(root);
  if (!fs.lstatSync(stateFile(root), {throwIfNoEntry: false})) {
    state.port = await unusedPort();
    atomicWrite(stateFile(root), JSON.stringify(state) + '\n');
  }
  const published = readState(root);
  const resolvedBundle = bundleDir ?? path.join(root, 'bundle-src');
  stageBundle(root, published, resolvedBundle);
  // Managed profile + UUID-pin pref (origin stability). Container/session state lives here.
  const profile = path.join(root, 'profile'); secureDir(profile, true);
  const prefs = [
    'user_pref("privacy.userContext.enabled", true);',
    'user_pref("extensions.webextensions.keepStorageOnUninstall", true);',
    `user_pref("extensions.webextensions.uuids", ${JSON.stringify(JSON.stringify({[GECKO_ID]: published.uuid}))});`,
    'user_pref("browser.shell.checkDefaultBrowser", false);',
    'user_pref("browser.startup.page", 3);',
  ].join('\n') + '\n';
  atomicWrite(path.join(profile, 'user.js'), prefs);
}

// --- managed launch / live reuse ---
function binaries(root: string): {firefox: string; webext: string} {
 const file=path.join(root,'runtime.json');
 if(!fs.lstatSync(file,{throwIfNoEntry:false}))throw new BridgeError('BRIDGE_SETUP_REQUIRED');
 let record:unknown;try{record=JSON.parse(privateRead(file,8192));}catch{throw new BridgeError('BRIDGE_STATE_INVALID');}
 if(!exactKeys(record,['firefox','webext']))throw new BridgeError('BRIDGE_STATE_INVALID');
 const {firefox,webext}=record;
 if(typeof firefox!=='string'||typeof webext!=='string'||!path.isAbsolute(firefox)||!path.isAbsolute(webext)||!fs.existsSync(firefox)||!fs.existsSync(webext))throw new BridgeError('BRIDGE_STATE_INVALID');
 return {firefox,webext};
}
function ownedProcessAlive(root: string): number | undefined {
  const lock = path.join(root, 'runtime.lock');
  if (!fs.lstatSync(lock, {throwIfNoEntry: false})) return undefined;
  let pid: number;
  try { pid = JSON.parse(privateRead(lock, 4096)).pid; } catch { throw new BridgeError('BRIDGE_STATE_INVALID'); }
  if (!Number.isInteger(pid)||pid<=0) throw new BridgeError('BRIDGE_STATE_INVALID');
  try { process.kill(pid, 0); } catch(error) { if((error as NodeJS.ErrnoException).code==='ESRCH')return undefined;throw new BridgeError('PROFILE_BUSY'); } // not alive
  try { // verify it is OUR managed Firefox (its command line references our profile)
    const cmd = execFileSync('ps', ['-p', String(pid), '-o', 'command='], {encoding: 'utf8'});
    if (!cmd.includes(path.join(root, 'profile'))) throw new BridgeError('PROFILE_BUSY');
  } catch (error) { if (error instanceof BridgeError) throw error; throw new BridgeError('PROFILE_BUSY'); }
  return pid;
}

/**
 * Ensure the single managed Firefox is running and return its handle. Reuses a
 * verified live instance; otherwise launches web-ext + Firefox on the persisted
 * profile, detached, and records ownership. Never stops another browser or steals
 * an occupied port. Uses already-installed binaries only.
 */
export async function ensureFirefox(root = defaultFirefoxRoot()): Promise<{pid: number; port: number; origin: string}> {
  const state = readState(root);
  const existing = ownedProcessAlive(root);
  if (existing) return {pid: existing, port: state.port, origin: state.origin};
  const {firefox, webext} = binaries(root);
  const profile = path.join(root, 'profile'); secureDir(profile);
  const extension = path.join(root, 'extension'); secureDir(extension);
  const args = ['run', '--source-dir', extension, '--firefox', firefox, '--firefox-profile', profile,
    '--keep-profile-changes', '--profile-create-if-missing', '--no-input', '--no-reload'];
  const child = spawn(process.execPath, [fs.realpathSync(webext), ...args], {detached: true, stdio: 'ignore'});
  child.on('error',()=>{});
  child.unref();
  if (!Number.isInteger(child.pid)) throw new BridgeError('BROWSER_CONNECTION_REQUIRED');
  atomicWrite(path.join(root, 'runtime.lock'), JSON.stringify({pid: child.pid, startedAt: Date.now()}) + '\n');
  return {pid: child.pid!, port: state.port, origin: state.origin};
}
