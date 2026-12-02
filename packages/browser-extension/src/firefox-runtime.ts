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
import {requestFirefoxQuit} from './firefox-quit.js';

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
// Returns whether any extension file was written; unchanged files are left alone.
function stageBundle(root: string, state: FirefoxState, bundleDir: string): boolean {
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
  let wrote = false;
  for (const [name, contents] of [['worker.js', worker], ['config.js', config], ['manifest.json', JSON.stringify(staged, null, 2) + '\n']] as const) {
    const file = path.join(extension, name);
    const exists = fs.lstatSync(file, {throwIfNoEntry: false});
    if (!exists || privateRead(file, 2 * 1024 * 1024) !== contents) { atomicWrite(file, contents); wrote = true; }
  }
  return wrote;
}

export type FirefoxExtensionUpdate = 'absent' | 'updated' | 'unchanged';
/**
 * Routine update of an already installed managed Firefox: stage the built bundle's
 * code files into its extension folder. Without a saved connection it does nothing
 * and creates nothing. It never writes connection.json, the profile (user.js
 * included), runtime.json or the browser files; config.js is derived from the saved
 * connection, so it stays as it is. A written file marks the runtime for a normal
 * restart, so the next flight command that uses Firefox loads the new code.
 */
export function updateFirefoxExtension(root: string, bundleDir: string): FirefoxExtensionUpdate {
  if (!fs.lstatSync(stateFile(root), {throwIfNoEntry: false})) return 'absent';
  const wrote = stageBundle(root, readState(root), bundleDir);
  if (wrote) invalidateFirefoxRuntime(root);
  return wrote ? 'updated' : 'unchanged';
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
// C2r1 managed-runtime lifecycle. The caller must already hold the global fixed-port
// lease (createAccountHost bind), so ensureFirefox is single-flight per operation and
// needs no internal launch lock. A mode switch (headless<->headed, or legacy/untrusted
// metadata) asks Firefox to quit normally and verifies its final session write before
// stopping a childless launcher or relaunching; it never force-kills or touches a
// non-owned process. Ownership is matched on whole-argument boundaries and the expected
// launcher/browser command shape; anything ambiguous fails closed as PROFILE_BUSY.
export type FirefoxRuntimeMode = 'headed' | 'headless';
const SHUTDOWN_MS = 15000, CHILD_WAIT_MS = 10000, POLL_MS = 200;

// A narrow, injectable view of the OS process table so the lifecycle is testable without
// a real browser (tests supply a fake). Real impl scans `ps` and spawns detached.
export interface ProcessRuntime {
  now(): number;
  list(): {pid: number; ppid?: number; command: string}[];
  kill(pid: number, signal: 'SIGINT'): void;
  quit(input: {port:number; pid:number; profile:string; timeoutMs:number; signal?:AbortSignal; beforeQuit:()=>void}): Promise<{acknowledged:boolean}>;
  checkpoint(profile:string): SessionCheckpoint;
  launch(command: string, args: string[], env: NodeJS.ProcessEnv): number;
  sleep(ms: number, signal?: AbortSignal): Promise<void>;
}
export interface SessionCheckpoint { modifiedMs:number; complete:boolean; sessionFile:boolean; }
// Read only the bounded shutdown checkpoint; the session file is stat-only.
// Firefox controls these file modes inside the already owner-only profile directory.
function sessionCheckpoint(profile:string):SessionCheckpoint {
  const file=path.join(profile,'sessionCheckpoints.json');let fd:number|undefined;
  try {
    const stat=fs.lstatSync(file,{throwIfNoEntry:false});
    if(!stat)return {modifiedMs:0,complete:false,sessionFile:false};
    if(!stat.isFile()||stat.isSymbolicLink())throw Error();
    fd=fs.openSync(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW??0)|(fs.constants.O_NONBLOCK??0));
    const checked=fs.fstatSync(fd);
    if(!checked.isFile()||checked.size>8192||(process.getuid&&checked.uid!==process.getuid()))throw Error();
    const data=JSON.parse(fs.readFileSync(fd,'utf8'));
    const session=fs.lstatSync(path.join(profile,'sessionstore.jsonlz4'),{throwIfNoEntry:false});
    const sessionFile=!!session&&session.isFile()&&!session.isSymbolicLink()&&session.size>0&&(!process.getuid||session.uid===process.getuid());
    return {modifiedMs:checked.mtimeMs,complete:data?.['sessionstore-final-state-write-complete']===true,sessionFile};
  }catch{throw new BridgeError('BROWSER_CONNECTION_REQUIRED');}
  finally{if(fd!==undefined)fs.closeSync(fd);}
}
function abortError(): BridgeError { return new BridgeError('CANCELLED'); }
function throwIfAborted(signal?: AbortSignal): void { if (signal?.aborted) throw abortError(); }
// Await a runtime sleep, normalizing any abort during the wait to CANCELLED regardless of
// the injected runtime's rejection value (the real runtime already rejects CANCELLED).
async function guardedSleep(proc: ProcessRuntime, ms: number, signal?: AbortSignal): Promise<void> {
  try { await proc.sleep(ms, signal); } catch (error) { throwIfAborted(signal); throw error; }
}
export const systemProcessRuntime: ProcessRuntime = {
  now: () => Date.now(),
  quit: requestFirefoxQuit,
  checkpoint: sessionCheckpoint,
  list() {
    const out: {pid: number; ppid?: number; command: string}[] = [];
    const text = execFileSync('ps', ['-Ao', 'pid=,ppid=,command='], {encoding: 'utf8', maxBuffer: 8 * 1024 * 1024});
    for (const line of text.split('\n')) { const m = line.match(/^\s*(\d+)\s+(\d+)\s+(.+)$/); if (m) out.push({pid: Number(m[1]), ppid: Number(m[2]), command: m[3]!}); }
    return out;
  },
  kill: (pid, signal) => process.kill(pid, signal),
  launch(command, args, env) {
    const child = spawn(command, args, {detached: true, stdio: 'ignore', env});
    child.on('error', () => {}); child.unref();
    if (!Number.isInteger(child.pid)) throw new BridgeError('BROWSER_CONNECTION_REQUIRED');
    return child.pid as number;
  },
  sleep: (ms, signal) => new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(abortError());
    const done = (fn: () => void) => { clearTimeout(timer); signal?.removeEventListener('abort', onAbort); fn(); };
    const onAbort = () => done(() => reject(abortError()));
    const timer = setTimeout(() => done(resolve), ms);
    signal?.addEventListener('abort', onAbort, {once: true});
  }),
};

// `token` occurs in `command` as a whole space-delimited argument (paths may contain
// spaces, so only the surrounding boundaries are checked, not the token's interior).
function refsToken(command: string, token: string): boolean {
  for (let from = 0; ; from = command.indexOf(token, from) + 1) {
    const i = command.indexOf(token, from);
    if (i < 0) return false;
    const before = i === 0 ? ' ' : command[i - 1];
    const after = i + token.length >= command.length ? ' ' : command[i + token.length];
    if (before === ' ' && after === ' ') return true;
  }
}
const startsWithToken = (command: string, token: string): boolean => command === token || command.startsWith(token + ' ');
// Our launch line: `<node> <webext> run … --firefox-profile <profile> …`. The Firefox
// child: `<firefox> … -profile <profile> …`. Both must reference the profile as a whole arg.
const isLauncher = (command: string, webext: string, profile: string): boolean => {
  const suffix = ' ' + webext + ' run ';
  const index = command.indexOf(suffix);
  if(index < 0)return false;
  const node = command.slice(0,index);
  return (node === 'node' || node.endsWith('/node')) && refsToken(command, '--firefox-profile ' + profile);
};
const isFirefox = (command: string, firefox: string, profile: string): boolean => startsWithToken(command, firefox) && (refsToken(command, '-profile ' + profile) || refsToken(command, '--profile ' + profile));
// Mode from an actual command line, matched on flag boundaries so a path segment that
// merely contains "-headless" is not mistaken for the flag. Launcher: `--arg=-headless`;
// child: `-headless`.
const HEADLESS = /(?:^|\s)(?:--arg=)?-headless(?:\s|$)/;
function commandMode(command: string): FirefoxRuntimeMode { return HEADLESS.test(command) ? 'headless' : 'headed'; }

interface OwnedRuntime { launcher?: {pid: number; command: string}; firefox?: {pid: number; command: string}; helpers: {pid:number; command:string}[]; }
function helperExecutable(command:string,firefox:string):boolean {
  const directory=path.dirname(firefox);
  return ['plugin-container.app/Contents/MacOS/plugin-container','gpu-helper.app/Contents/MacOS/Firefox GPU Helper','plugin-container']
    .some(relative=>startsWithToken(command,path.join(directory,relative)));
}
// Discover owned processes from the live table (source of truth), independent of a
// possibly-stale recorded pid. Exactly one launcher and one Firefox are expected; a
// duplicate, or any other process holding this profile, is ambiguous -> fail closed.
function scanOwned(profile: string, webext: string, firefox: string, proc: ProcessRuntime, previousHelpers: OwnedRuntime['helpers'] = []): OwnedRuntime {
  let procs: {pid: number; ppid?:number; command: string}[];
  try { procs = proc.list(); } catch { throw new BridgeError('BROWSER_CONNECTION_REQUIRED'); } // cannot observe -> fail closed
  const launchers = procs.filter(p => isLauncher(p.command, webext, profile));
  const firefoxes = procs.filter(p => isFirefox(p.command, firefox, profile));
  const helpers = procs.filter(p=>refsToken(p.command,'-profile '+profile) && helperExecutable(p.command,firefox) && (
    firefoxes.some(parent=>p.ppid===parent.pid && refsToken(p.command,'-parentPid '+parent.pid)) ||
    previousHelpers.some(prior=>prior.pid===p.pid && prior.command===p.command)
  ));
  const holders = procs.filter(p => refsToken(p.command, profile) && !isLauncher(p.command, webext, profile) && !isFirefox(p.command, firefox, profile) && !helpers.some(helper=>helper.pid===p.pid));
  if (launchers.length > 1 || firefoxes.length > 1 || holders.length > 0) throw new BridgeError('PROFILE_BUSY');
  return {launcher: launchers[0], firefox: firefoxes[0], helpers};
}
// The recorded mode, or undefined for an absent/legacy/malformed lock (=> restart). An
// unsafe lock (symlink/wrong perms/owner) throws via privateRead and is NOT swallowed.
function recordedMode(root: string): FirefoxRuntimeMode | undefined {
  const lock = path.join(root, 'runtime.lock');
  if (!fs.lstatSync(lock, {throwIfNoEntry: false})) return undefined;
  const raw = privateRead(lock, 4096); // safety errors propagate (fail closed)
  try { const m = JSON.parse(raw).mode; return m === 'headed' || m === 'headless' ? m : undefined; } catch { return undefined; }
}
interface PendingShutdown {version:1; pid:number; launcherPid:number|null; modifiedMs:number;}
function pendingShutdown(root:string):PendingShutdown|undefined {
  const file=path.join(root,'runtime.shutdown.json');
  if(!fs.lstatSync(file,{throwIfNoEntry:false}))return undefined;
  let value:unknown;try{value=JSON.parse(privateRead(file,4096));}catch{throw new BridgeError('BROWSER_CONNECTION_REQUIRED');}
  if(!value||typeof value!=='object'||!exactKeys(value,['version','pid','launcherPid','modifiedMs']))throw new BridgeError('BROWSER_CONNECTION_REQUIRED');
  const p=value as unknown as PendingShutdown;
  if(p.version!==1||!Number.isSafeInteger(p.pid)||p.pid<=0||!(p.launcherPid===null||Number.isSafeInteger(p.launcherPid)&&p.launcherPid>0)||!Number.isFinite(p.modifiedMs)||p.modifiedMs<0)throw new BridgeError('BROWSER_CONNECTION_REQUIRED');
  return p;
}
function debuggerPort(command:string):number {
  const matches=[...command.matchAll(/(?:^|\s)-start-debugger-server\s+(\d+)(?=\s|$)/g)];
  const port=matches.length===1?Number(matches[0]![1]):0;
  if(!Number.isInteger(port)||port<1024||port>65535)throw new BridgeError('BROWSER_CONNECTION_REQUIRED');
  return port;
}
// An uncertain or interrupted Quit leaves a durable gate. A later call may finish
// observing it or make one guarded normal-Quit retry, but never bypass its baseline.
async function finishShutdown(root:string,profile:string,webext:string,firefox:string,owned:OwnedRuntime,gate:PendingShutdown,proc:ProcessRuntime,deadline:number,signal?:AbortSignal):Promise<void> {
  let previousHelpers=owned.helpers,launcherSignalled=false;
  for(;;){
    throwIfAborted(signal);
    const current=scanOwned(profile,webext,firefox,proc,previousHelpers);previousHelpers=current.helpers;
    if(current.firefox&&current.firefox.pid!==gate.pid||current.launcher&&current.launcher.pid!==gate.launcherPid)throw new BridgeError('BROWSER_CONNECTION_REQUIRED');
    if(!current.firefox&&current.helpers.length===0){
      const after=proc.checkpoint(profile);
      if(after.modifiedMs<=gate.modifiedMs||!after.complete||!after.sessionFile)throw new BridgeError('BROWSER_CONNECTION_REQUIRED');
      if(!current.launcher){
        // privateRead above validated the gate; refuse a substituted symlink.
        pendingShutdown(root);
        fs.unlinkSync(path.join(root,'runtime.shutdown.json'));
        return;
      }
      if(!launcherSignalled){
        // This verified launcher already produced the now-exited browser. web-ext
        // --no-reload does not start a replacement. Never signal a launcher-only
        // startup whose Firefox may still be appearing.
        try{proc.kill(current.launcher.pid,'SIGINT');}catch{throw new BridgeError('BROWSER_CONNECTION_REQUIRED');}
        launcherSignalled=true;
      }
    }
    if(proc.now()>=deadline)throw new BridgeError('BROWSER_CONNECTION_REQUIRED');
    await guardedSleep(proc,POLL_MS,signal);
  }
}
async function gracefulShutdown(root:string,profile:string,webext:string,firefox:string,owned:OwnedRuntime,proc:ProcessRuntime,signal?:AbortSignal):Promise<void> {
  try{
    const pending=pendingShutdown(root);
    if(pending&&!owned.firefox){await finishShutdown(root,profile,webext,firefox,owned,pending,proc,proc.now()+SHUTDOWN_MS,signal);return;}
    if(pending&&owned.firefox?.pid!==pending.pid)throw new BridgeError('BROWSER_CONNECTION_REQUIRED');
    if(pending&&owned.launcher&&owned.launcher.pid!==pending.launcherPid)throw new BridgeError('BROWSER_CONNECTION_REQUIRED');
    // A launcher without a verified child is still starting. Preserve it if the
    // child does not appear; signalling it could kill a late Firefox before flush.
    if(!owned.firefox&&owned.launcher){
      const startupLauncher=owned.launcher;
      const until=proc.now()+CHILD_WAIT_MS;
      while(!owned.firefox){
        if(proc.now()>=until)throw new BridgeError('BROWSER_CONNECTION_REQUIRED');
        await guardedSleep(proc,POLL_MS,signal);
        owned=scanOwned(profile,webext,firefox,proc,owned.helpers);
        if(owned.launcher&&(owned.launcher.pid!==startupLauncher.pid||owned.launcher.command!==startupLauncher.command))throw new BridgeError('BROWSER_CONNECTION_REQUIRED');
      }
    }
    if(!owned.firefox)return;
    throwIfAborted(signal);
    const browser=owned.firefox,checkpoint=proc.checkpoint(profile),deadline=proc.now()+SHUTDOWN_MS;
    const gate:PendingShutdown=pending??{version:1,pid:browser.pid,launcherPid:owned.launcher?.pid??null,modifiedMs:checkpoint.modifiedMs};
    await proc.quit({port:debuggerPort(browser.command),pid:browser.pid,profile:fs.realpathSync(profile),timeoutMs:SHUTDOWN_MS,signal,beforeQuit:()=>{
      throwIfAborted(signal);
      const current=scanOwned(profile,webext,firefox,proc,owned.helpers);
      if(current.firefox?.pid!==browser.pid||current.firefox.command!==browser.command||current.launcher?.pid!==owned.launcher?.pid||current.launcher?.command!==owned.launcher?.command)throw new BridgeError('BROWSER_CONNECTION_REQUIRED');
      if(!pending)atomicWrite(path.join(root,'runtime.shutdown.json'),JSON.stringify(gate)+'\n');
    }});
    // ACK may be lost when Firefox closes RDP; only actual exit+fresh write counts.
    await finishShutdown(root,profile,webext,firefox,owned,gate,proc,deadline,signal);
  }catch(error){
    invalidateFirefoxRuntime(root);
    throwIfAborted(signal);
    throw error;
  }
}

/**
 * Ensure the single managed Firefox is running in the requested mode; return its handle.
 * The caller holds the global port lease. Reuse requires a live owned launcher whose
 * recorded and actual mode both equal the request AND a live Firefox child in the same
 * mode (bounded wait for the child on a launch race; otherwise BROWSER_CONNECTION_REQUIRED,
 * leaving the launcher alive for a retry). Mismatch / legacy-or-untrusted lock / a
 * wrong-mode or orphaned process trigger a graceful stop and relaunch. Headless passes
 * `--arg=-headless`; both modes strip inherited MOZ_HEADLESS so a headed human flow is
 * never silently made invisible. Cancellation-safe (BridgeError CANCELLED).
 */
export async function ensureFirefox(root = defaultFirefoxRoot(), mode: FirefoxRuntimeMode = 'headed', signal?: AbortSignal, proc: ProcessRuntime = systemProcessRuntime): Promise<{pid: number; port: number; origin: string}> {
  throwIfAborted(signal);
  if(mode!=='headed'&&mode!=='headless')throw new BridgeError('INVALID_INPUT');
  const state = readState(root);
  const {firefox, webext} = binaries(root);
  const webextReal = fs.realpathSync(webext);
  const extension = path.join(root, 'extension'); secureDir(extension);
  const profile = path.join(root, 'profile'); secureDir(profile);
  const handle = {pid: 0, port: state.port, origin: state.origin};

  const wanted = recordedMode(root); // may throw on an unsafe lock (fail closed)
  let owned = scanOwned(profile, webextReal, firefox, proc);
  if(pendingShutdown(root)){await gracefulShutdown(root,profile,webextReal,firefox,owned,proc,signal);owned=scanOwned(profile,webextReal,firefox,proc);}
  if (owned.launcher && wanted === mode && commandMode(owned.launcher.command) === mode) {
    const startupLauncher=owned.launcher;
    // Do not claim a live browser from the launcher alone: confirm a same-mode child,
    // waiting a bounded time for a launch race before failing connection-required.
    const deadline = proc.now() + CHILD_WAIT_MS;
    for (;;) {
      if(owned.launcher&&(owned.launcher.pid!==startupLauncher.pid||owned.launcher.command!==startupLauncher.command))throw new BridgeError('BROWSER_CONNECTION_REQUIRED');
      if (owned.firefox) { if (owned.launcher && commandMode(owned.firefox.command) === mode) return {...handle, pid: owned.launcher.pid}; break; } // orphan or wrong-mode child -> verified restart
      if (proc.now() >= deadline) throw new BridgeError('BROWSER_CONNECTION_REQUIRED'); // preserve launcher for retry
      throwIfAborted(signal);
      await guardedSleep(proc, POLL_MS, signal);
      owned = scanOwned(profile, webextReal, firefox, proc);
      // A disappearing launcher is not proof its child finished starting. Keep
      // observing until a child is verified or return connection-required.
    }
  }
  if (owned.launcher || owned.firefox) await gracefulShutdown(root, profile, webextReal, firefox, owned, proc, signal);

  throwIfAborted(signal);
  const args = ['run', '--source-dir', extension, '--firefox', firefox, '--firefox-profile', profile,
    '--keep-profile-changes', '--profile-create-if-missing', '--no-input', '--no-reload',
    ...(mode === 'headless' ? ['--arg=-headless'] : [])];
  const env = {...process.env}; delete env.MOZ_HEADLESS; // the requested mode alone decides visibility
  handle.pid = proc.launch(process.execPath, [webextReal, ...args], env);
  atomicWrite(path.join(root, 'runtime.lock'), JSON.stringify({pid: handle.pid, startedAt: proc.now(), mode}) + '\n');
  // A new launcher is not proof of a live browser either. Observe its child
  // before the host allows commands, preserving the process on timeout/cancel.
  const deadline=proc.now()+CHILD_WAIT_MS;
  for(;;){
    throwIfAborted(signal);
    const current=scanOwned(profile,webextReal,firefox,proc);
    if(current.launcher&&current.launcher.pid!==handle.pid)throw new BridgeError('PROFILE_BUSY');
    if(current.launcher&&current.firefox){
      if(commandMode(current.launcher.command)!==mode||commandMode(current.firefox.command)!==mode)throw new BridgeError('BROWSER_CONNECTION_REQUIRED');
      return handle;
    }
    if(proc.now()>=deadline)throw new BridgeError('BROWSER_CONNECTION_REQUIRED');
    await guardedSleep(proc,POLL_MS,signal);
  }
}

/** Called under the host lease when owned-tab cleanup was not acknowledged. */
export function invalidateFirefoxRuntime(root=defaultFirefoxRoot()):void {
  const file=path.join(root,'runtime.lock');
  if(!fs.lstatSync(file,{throwIfNoEntry:false}))return;
  const raw=privateRead(file,4096);let record:Record<string,unknown>;
  try{record=JSON.parse(raw);}catch{record={};}
  // Missing mode already means verified restart; do not alter browser state.
  atomicWrite(file,JSON.stringify({pid:record?.pid,startedAt:record?.startedAt})+'\n');
}
