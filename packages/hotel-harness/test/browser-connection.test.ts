import test, {type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {connectHotelBrowser, hasHotelConnection, hotelConnectionRoot, openHotelBrowser, readHotelBrowserBinding, setupHotelBrowser} from '../src/browser-connection.js';
import {Sessions} from '../src/session.js';
import {hasHiltonRecoverySuppression,readHotelBrowserSettings,suppressHiltonRecovery} from '../src/hotel-browser-state.js';
import {HotelError} from '../src/errors.js';
import {readDeviceConnection, type Connection} from '../../browser-extension/src/install.js';
import {createHotelHost, HotelHostError, type HotelHost} from '../../browser-extension/src/hotel/host.js';
import type {HotelAccountRequest, HotelAccountResult} from '../../browser-extension/src/hotel/protocol.js';

// Only synthetic bundle files and temporary, private Sessions roots are used.
// Browser workflow tests inject the host; no Chrome, credentials or saved profiles are accessed.
const source = 'hilton';
const profile = 'personal';
const digest = 'e'.repeat(64);
const candidate = '.account-session-12345678-1234-1234-1234-123456789abc';
const testOptions = {timeout: 20000};
function fixture(t: TestContext) {
 const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'hotel-browser-workflow-')));
 t.after(() => fs.rmSync(root, {recursive: true, force: true}));
 const sessions = new Sessions(path.join(root, 'sessions'));
 const directory = sessions.ensure(source, profile);
 const bridge = hotelConnectionRoot(directory);
 const bundle = path.join(root, 'bundle');
 fs.mkdirSync(bundle, {mode: 0o700});
 for (const [name, contents] of Object.entries({
  'manifest.json': JSON.stringify({manifest_version: 3, name: 'Personal Assistant — Hotels', version: '0.0.1', permissions: ['tabs'], host_permissions: ['https://www.hilton.com/*']}),
  'worker.js': '// synthetic worker', 'reload.html': '<script src="reload.js"></script>', 'reload.js': '// synthetic reload',
  'connect.html': '<script src="connect.js"></script>', 'connect.js': '// synthetic confirmation',
  'sites.html':'<script src="sites.js"></script>','sites.js':'// synthetic sites',
  'bridge-wakeup.html':'<script src="bridge-wakeup.js"></script>',
  'bridge-wakeup.js':'// synthetic wakeup page','bridge-wakeup-worker.js':'// synthetic wakeup worker',
 })) fs.writeFileSync(path.join(bundle, name), contents, {mode: 0o600});
 return {root, sessions, directory, bridge, bundle, bindingFile: path.join(bridge, 'account.json'), settingsFile: path.join(bridge, 'hotel.json'),
  setup: (browserDirectory?: string) => setupHotelBrowser(source, profile, {sessions, bundleDirectory: bundle, ...(browserDirectory !== undefined ? {browserDirectory} : {})})};
}
type Fixture = ReturnType<typeof fixture>;
async function initialized(t: TestContext) {
 const f = fixture(t);
 const installed = await f.setup();
 return {...f, installed, connection: readDeviceConnection(f.bridge)};
}
function writeJSON(file: string, value: unknown): void {fs.writeFileSync(file, JSON.stringify(value) + '\n', {mode: 0o600});}
function readJSON(file: string): Record<string, unknown> {return JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;}
function success(request: HotelAccountRequest): HotelAccountResult {
 return {status: 'authenticated', proof: request.action === 'attach' ? {salt: request.salt, identityDigest: digest} : request.expected,
  confirmation: request.action === 'attach' ? request.nonce : null,...(request.action!=='attach'?{loginObservation:{version:1,rows:[],truncated:false}}:{})};
}
function double(options: {
 run?: (request: HotelAccountRequest) => HotelAccountResult | Promise<HotelAccountResult>;
 wait?: () => void | Promise<void>;
 close?: () => void | Promise<void>;
} = {}) {
 const requests: HotelAccountRequest[] = [];
 const connections: Pick<Connection, 'port' | 'token' | 'extensionId'>[] = [];
 const events: string[] = [];
 const host: HotelHost = {marriottPublicPrices:async()=>{throw Error("Legacy fixture must not request Marriott public prices");},marriottNativeSearch:async()=>{throw Error("Must not submit Marriott native search");},marriottDestination:async()=>{throw Error("Must not mutate Marriott destination");},cacheAssets:async()=>{throw Error("Must not read static cache");},
  async recover(){throw Error("Fixture must not submit a credential");},
  async search(){throw new Error("Fixture must not request hotel prices");},
  async discover(){throw new Error('Account fixture must not discover entries');},
  async observe(){throw new Error('Account fixture must not observe searches');},
  async wait() {events.push('wait'); await options.wait?.();},
  async run(request) {
   events.push('run'); requests.push(structuredClone(request));
   const result=await (options.run ? options.run(request) : success(request));
   return request.source==='hilton'&&request.action==='check'&&!Object.hasOwn(result,'loginObservation')
    ?{...result,loginObservation:{version:1,rows:[],truncated:false}}:result;
  },
  async close() {events.push('close'); await options.close?.();},
 };
 const hostFactory: typeof createHotelHost = async connection => {connections.push({...connection}); return host;};
 return {hostFactory, requests, connections, events};
}
function connect(f: Fixture, action: 'setup' | 'attach' | 'check' | 'manual', host: ReturnType<typeof double>): Promise<void> {
 return connectHotelBrowser(source, profile, action, {sessions: f.sessions, signal: new AbortController().signal, hostFactory: host.hostFactory, recover:async()=>{assert.fail('Unexpected credential recovery');}});
}
function denied(promise: Promise<unknown>, code: HotelError['code']): Promise<void> {
 return assert.rejects(promise, error => error instanceof HotelError && error.code === code);
}
function deferred<T = void>() {
 let resolve!: (value: T | PromiseLike<T>) => void;
 let reject!: (error: unknown) => void;
 const promise = new Promise<T>((resolvePromise, rejectPromise) => {resolve = resolvePromise; reject = rejectPromise;});
 return {promise, resolve, reject};
}
function binding(f: Fixture, connection: Connection) {return readHotelBrowserBinding(f.directory, source, profile, connection);}

// Installation and configuration boundaries.
test('setup creates one private connection, reuses its identity and updates only fixture bundle content', testOptions, async t => {
 const f = fixture(t);
 assert.equal(hasHotelConnection(source, profile, f.sessions), false);
 const first = await f.setup();
 const original = readDeviceConnection(f.bridge);
 for(const name of ['bridge-wakeup.html','bridge-wakeup.js','bridge-wakeup-worker.js']) {
  assert.equal(fs.readFileSync(path.join(first.extension,name),'utf8'),fs.readFileSync(path.join(f.bundle,name),'utf8'));
 }
 assert.equal(first.created, true);
 assert.equal(first.changed, true);
 assert.equal(Object.hasOwn(first, 'browserDirectory'), false);
 assert.deepEqual(readJSON(f.settingsFile), {version: 2, source, profile});
 assert.deepEqual(fs.readdirSync(f.directory).sort(), ['.harness-profile.json', '.hotel-browser-bridge']);
 assert.equal(hasHotelConnection(source, profile, f.sessions), true);
 assert.equal(hasHotelConnection(source, 'other', f.sessions), false);
 for (const directory of [f.bridge, first.extension]) assert.equal(fs.statSync(directory).mode & 0o777, 0o700);
 for (const file of [f.settingsFile, path.join(f.bridge, 'connection.json'), first.instructions, path.join(first.extension, 'connect.js')]) {
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
 }
 assert.equal(readJSON(path.join(first.extension, 'manifest.json')).name, 'Personal Assistant — Hotels');
 assert.match(first.instructionsText, /Install Personal Assistant — Hotels/);
 assert.match(first.instructionsText, /click Retry.*otherwise click Reload/);
 assert.match(first.instructionsText, /Do not Remove it/);
 assert.match(first.instructionsText, /auth attach --source hilton --profile personal/);
 assert.match(first.instructionsText, /www\.hilton\.com/);
 assert.equal(JSON.stringify(first).includes(original.token), false);
 const again = await f.setup();
 assert.equal(again.created, false);
 assert.equal(again.changed, false);
 assert.deepEqual(readDeviceConnection(f.bridge), original);
 fs.writeFileSync(path.join(f.bundle, 'connect.js'), '// updated synthetic confirmation');
 assert.equal((await f.setup()).changed, true);
 assert.equal(fs.readFileSync(path.join(first.extension, 'connect.js'), 'utf8'), '// updated synthetic confirmation');
 assert.deepEqual(readDeviceConnection(f.bridge), original);
 const other = await setupHotelBrowser(source, 'other', {sessions: f.sessions, bundleDirectory: f.bundle});
 const otherConnection = readDeviceConnection(hotelConnectionRoot(f.sessions.directory(source, 'other')));
 assert.notEqual(otherConnection.token, original.token);
 assert.notEqual(otherConnection.extensionId, original.extensionId);
 assert.notEqual(other.extension, first.extension);
});

test('legacy settings stay inert and setup upgrades only metadata while preserving connection and account', testOptions, async t => {
 const f = await initialized(t);
 await connect(f, 'attach', double());
 const bindingBytes = fs.readFileSync(f.bindingFile);
 const connectionBytes = fs.readFileSync(path.join(f.bridge, 'connection.json'));
 const saved = path.join(f.directory, candidate);
 fs.mkdirSync(saved, {mode: 0o700});
 const canary = path.join(saved, 'synthetic-state.txt');
 fs.writeFileSync(canary, 'preserve synthetic login state', {mode: 0o600});
 const stateBytes = fs.readFileSync(canary);
 const legacy = {version: 1, source, profile, browserSubdir: candidate};
 writeJSON(f.settingsFile, legacy);
 const legacyBytes = fs.readFileSync(f.settingsFile);
 const originalLstat = fs.lstatSync;
 const noLegacyRead = t.mock.method(fs, 'lstatSync', (...args: Parameters<typeof fs.lstatSync>) => {
  assert.ok(String(args[0]) !== saved && !String(args[0]).startsWith(saved + path.sep), 'legacy browser directory must not be inspected');
  return Reflect.apply(originalLstat, fs, args);
 });
 try {
  assert.deepEqual(readHotelBrowserSettings(f.directory, source, profile), legacy);
  await connect(f, 'check', double());
  assert.deepEqual(fs.readFileSync(f.settingsFile), legacyBytes, 'ordinary use does not rewrite legacy settings');
  const updated = await f.setup();
  assert.equal(Object.hasOwn(updated, 'browserDirectory'), false);
  assert.deepEqual(readJSON(f.settingsFile), {version: 2, source, profile});
  assert.deepEqual(readDeviceConnection(f.bridge), f.connection);
  assert.deepEqual(fs.readFileSync(path.join(f.bridge, 'connection.json')), connectionBytes);
  assert.deepEqual(fs.readFileSync(f.bindingFile), bindingBytes);
 } finally {noLegacyRead.mock.restore();}
 assert.deepEqual(fs.readFileSync(canary), stateBytes);
 assert.deepEqual(fs.readdirSync(saved), ['synthetic-state.txt']);
});

test('validated legacy settings need no existing browser directory and reject malformed directory metadata', testOptions, async t => {
 const f = await initialized(t);
 for (const browserSubdir of ['.hotel-browser-chrome', candidate, 'browser']) {
  writeJSON(f.settingsFile, {version: 1, source, profile, browserSubdir});
  assert.equal(fs.existsSync(path.join(f.directory, browserSubdir)), false);
  assert.equal(readHotelBrowserSettings(f.directory, source, profile).version, 1);
  await connect(f, 'attach', double());
 }
 for (const browserSubdir of ['', '../browser', '/tmp/browser', 'nested/browser', null, 1]) {
  writeJSON(f.settingsFile, {version: 1, source, profile, browserSubdir});
  await denied(f.setup(), 'HOTEL_BROWSER_STATE_INVALID');
 }
});

test('all explicit browser-directory selections fail before session access or setup writes', testOptions, async t => {
 const f = await initialized(t);
 const settingsBytes = fs.readFileSync(f.settingsFile);
 const connectionBytes = fs.readFileSync(path.join(f.bridge, 'connection.json'));
 const forbidden = new Proxy(f.sessions, {get(){assert.fail('browser selection must fail before session access');}});
 for (const browserDirectory of ['', 'browser', '/tmp/browser', path.join(f.directory, candidate)]) {
  await denied(setupHotelBrowser(source, profile, {sessions: forbidden, bundleDirectory: f.bundle, browserDirectory}), 'HOTEL_BROWSER_OPEN_UNSUPPORTED');
  assert.deepEqual(fs.readFileSync(f.settingsFile), settingsBytes);
  assert.deepEqual(fs.readFileSync(path.join(f.bridge, 'connection.json')), connectionBytes);
 }
 const fresh = fixture(t);
 await denied(fresh.setup(path.join(fresh.directory, candidate)), 'HOTEL_BROWSER_OPEN_UNSUPPORTED');
 assert.equal(fs.existsSync(fresh.bridge), false);
 assert.deepEqual(fs.readdirSync(fresh.directory), ['.harness-profile.json']);
});

test('browser open uses fixed provider account routes without reading sessions', testOptions, async t => {
 const f = fixture(t);
 const forbidden = new Proxy(f.sessions, {get(){assert.fail('browser open must not inspect or prepare a profile');}});
 const routes={
  ihg:'https://www.ihg.com/rewardsclub/us/en/sign-in',
  hilton:'https://www.hilton.com/en/hilton-honors/login/',
  marriott:'https://www.marriott.com/sign-in.mi',
  hyatt:'https://www.hyatt.com/en-US/member/sign-in/traditional?returnUrl=https%3A%2F%2Fwww.hyatt.com',
 } as const;
 for(const [provider,url] of Object.entries(routes)){
  const opened:string[]=[];
  assert.equal(await openHotelBrowser(provider as keyof typeof routes,profile,forbidden,async value=>{opened.push(value);}),url);
  assert.deepEqual(opened,[url]);
 }
 await denied(openHotelBrowser(source, '../invalid', forbidden), 'INVALID_INPUT');
 await denied(openHotelBrowser(source,profile,forbidden,async()=>{throw new Error('synthetic launch failure');}),'BROWSER_ERROR');
 assert.equal(fs.existsSync(f.bridge), false);
});

test('account routes include Hyatt traditional password login instead of email-first login', testOptions, async () => {
 const forbidden=new Proxy({} as Sessions,{get(){assert.fail('browser open must not inspect sessions');}});
 const opened:string[]=[];
 assert.equal(await openHotelBrowser('hyatt',profile,forbidden,async url=>{opened.push(url);}),
  'https://www.hyatt.com/en-US/member/sign-in/traditional?returnUrl=https%3A%2F%2Fwww.hyatt.com');
 assert.deepEqual(opened,['https://www.hyatt.com/en-US/member/sign-in/traditional?returnUrl=https%3A%2F%2Fwww.hyatt.com']);
});

test('hotel source and profile are explicit before any setup or host dispatch', testOptions, async t => {
 const f = fixture(t);
 for (const otherSource of ['ihg', 'marriott'] as const) {
  await denied(setupHotelBrowser(otherSource, profile, {sessions: f.sessions, bundleDirectory: f.bundle}), 'HOTEL_BROWSER_UNSUPPORTED');
  await denied(connectHotelBrowser(otherSource, profile, 'setup', {sessions: f.sessions, hostFactory: double().hostFactory}), 'HOTEL_BROWSER_UNSUPPORTED');
 }
 for (const badProfile of ['', '../other', 'Uppercase', 'a'.repeat(33)]) {
  await denied(setupHotelBrowser(source, badProfile, {sessions: f.sessions, bundleDirectory: f.bundle}), 'INVALID_INPUT');
  await denied(connectHotelBrowser(source, badProfile, 'check', {sessions: f.sessions, hostFactory: double().hostFactory}), 'INVALID_INPUT');
 }
 assert.equal(fs.existsSync(f.bridge), false);
});

test('settings enforce exact source/profile/schema and retain the configured route when state is corrupt', testOptions, async t => {
 const f = await initialized(t);
 const settings = readJSON(f.settingsFile);
 const host = double();
 for (const value of [null, {...settings, source: 'ihg'}, {...settings, profile: 'other'}, {...settings, version: 3}, {version: 1, source, profile},
  {...settings, browserSubdir: '../browser'}, {...settings, unexpected: true}]) {
  writeJSON(f.settingsFile, value);
  assert.equal(hasHotelConnection(source, profile, f.sessions), true, 'corrupt configured state cannot silently route to a managed browser');
  await denied(connect(f, 'setup', host), 'HOTEL_BROWSER_STATE_INVALID');
  await denied(f.setup(), 'HOTEL_BROWSER_STATE_INVALID');
 }
 assert.equal(host.connections.length, 0);
 writeJSON(f.settingsFile, settings);
});

test('private settings, connection and directory modes are checked before a host is created', testOptions, async t => {
 const f = await initialized(t);
 const host = double();
 for (const [file, originalMode, invalidMode] of [
  [f.settingsFile, 0o600, 0o644], [path.join(f.bridge, 'connection.json'), 0o600, 0o644],
  [f.bridge, 0o700, 0o755], [f.installed.extension, 0o700, 0o755],
 ] as const) {
  fs.chmodSync(file, invalidMode);
  await denied(connect(f, 'setup', host), 'HOTEL_BROWSER_STATE_INVALID');
  fs.chmodSync(file, originalMode);
 }
 assert.equal(host.connections.length, 0);
});

test('symlinked settings, connection records, bridge roots and extension directories are rejected', testOptions, async t => {
 const f = await initialized(t);
 const host = double();
 for (const file of [f.settingsFile, path.join(f.bridge, 'connection.json'), f.installed.extension, f.bridge]) {
  const saved = path.join(f.root, 'moved-' + path.basename(file));
  fs.renameSync(file, saved);
  fs.symlinkSync(saved, file);
  try {
   await denied(connect(f, 'setup', host), 'HOTEL_BROWSER_STATE_INVALID');
   await denied(f.setup(), 'HOTEL_BROWSER_STATE_INVALID');
  } finally {fs.unlinkSync(file); fs.renameSync(saved, file);}
 }
 assert.equal(host.connections.length, 0);
});

test('missing or malformed confirmation bundle files return an actionable build error', testOptions, async t => {
 for (const scenario of ['missing-html', 'missing-js', 'empty-js', 'oversized-html']) await t.test(scenario, async child => {
  const f = fixture(child);
  if (scenario === 'missing-html') fs.unlinkSync(path.join(f.bundle, 'connect.html'));
  if (scenario === 'missing-js') fs.unlinkSync(path.join(f.bundle, 'connect.js'));
  if (scenario === 'empty-js') fs.writeFileSync(path.join(f.bundle, 'connect.js'), '');
  if (scenario === 'oversized-html') fs.writeFileSync(path.join(f.bundle, 'connect.html'), 'x'.repeat(65537));
  await denied(f.setup(), 'HOTEL_BROWSER_BUILD_REQUIRED');
  assert.equal(fs.existsSync(f.bindingFile), false);
  assert.equal(hasHotelConnection(source, profile, f.sessions), false, 'bundle preflight must precede publishing connection state');
 });
});

// Account workflow boundaries with an injected host.
test('missing setup or binding provides actionable guidance without starting a host', testOptions, async t => {
 const f = fixture(t);
 const host = double();
 await assert.rejects(connect(f, 'setup', host), error => error instanceof HotelError && error.code === 'HOTEL_BROWSER_SETUP_REQUIRED' && /browser setup/.test(error.message));
 await f.setup();
 await assert.rejects(connect(f, 'check', host), error => error instanceof HotelError && error.code === 'HOTEL_ACCOUNT_CONNECT_REQUIRED' && /auth attach/.test(error.message));
 assert.equal(host.connections.length, 0);
 assert.equal(fs.existsSync(f.bindingFile), false);
});

test('first setup sends a fresh attach nonce and persists only salted proof after successful close', testOptions, async t => {
 const f = await initialized(t);
 const host = double({
  run(request) {
   assert.equal(request.action, 'attach');
   assert.equal(fs.existsSync(f.bindingFile), false);
   return success(request);
  },
  close() {assert.equal(fs.existsSync(f.bindingFile), false, 'binding must still be absent while the host closes');},
 });
 await connect(f, 'setup', host);
 assert.deepEqual(host.events, ['wait', 'run', 'close']);
 assert.deepEqual(host.connections, [f.connection]);
 const request = host.requests[0]!;
 assert.equal(request.action, 'attach');
 if (request.action !== 'attach') throw new Error('expected attach');
 assert.match(request.salt, /^[a-f0-9]{64}$/);
 assert.match(request.nonce, /^[a-f0-9]{64}$/);
 assert.notEqual(request.nonce, request.salt);
 const established = binding(f, f.connection)!;
 assert.deepEqual(Object.keys(established).sort(), ['establishedAt', 'extensionId', 'identityDigest', 'profile', 'salt', 'source', 'version']);
 assert.equal(established.salt, request.salt);
 assert.equal(established.identityDigest, digest);
 assert.equal(established.extensionId, f.connection.extensionId);
 assert.equal(established.source, source);
 assert.equal(established.profile, profile);
 assert.ok(established.establishedAt > 0);
 assert.equal(fs.statSync(f.bindingFile).mode & 0o777, 0o600);
 assert.equal(fs.readFileSync(f.bindingFile, 'utf8').includes(request.nonce), false);
});

test('a pending close keeps both the binding absent and the profile locked', testOptions, async t => {
 const f = await initialized(t);
 const enteredClose = deferred();
 const releaseClose = deferred();
 const host = double({close: async () => {enteredClose.resolve(); await releaseClose.promise;}});
 const pending = connect(f, 'attach', host);
 void pending.catch(() => {});
 try {
  await enteredClose.promise;
  assert.equal(fs.existsSync(f.bindingFile), false);
  const competing = double();
  await denied(connect(f, 'attach', competing), 'PROFILE_BUSY');
  assert.equal(competing.connections.length, 0);
 } finally {releaseClose.resolve();}
 await pending;
 assert.ok(binding(f, f.connection));
});

test('host close failure prevents an otherwise valid authentication from establishing a binding', testOptions, async t => {
 const f = await initialized(t);
 const host = double({close: () => {throw new HotelHostError('cleanup-failed');}});
 await denied(connect(f, 'attach', host), 'HOTEL_CLEANUP_FAILED');
 assert.deepEqual(host.events, ['wait', 'run', 'close']);
 assert.equal(fs.existsSync(f.bindingFile), false);
});

test('wrong or missing confirmation, invalid salt and extra proof fields cannot establish a binding', testOptions, async t => {
 const f = await initialized(t);
 const requests: HotelAccountRequest[] = [];
 for (const scenario of ['nonce', 'confirmation', 'salt', 'digest', 'extra-proof', 'extra-result']) {
  const host = double({run(request) {
   requests.push(request);
   const outcome = success(request);
   assert.equal(outcome.status, 'authenticated');
   if (outcome.status !== 'authenticated') throw new Error('expected authenticated');
   if (scenario === 'nonce') outcome.confirmation = 'f'.repeat(64);
   if (scenario === 'confirmation') outcome.confirmation = null;
   if (scenario === 'salt') outcome.proof.salt = 'f'.repeat(64);
   if (scenario === 'digest') outcome.proof.identityDigest = 'not-a-digest';
   if (scenario === 'extra-proof') return {...outcome, proof: {...outcome.proof, rawIdentity: 'synthetic'}} as HotelAccountResult;
   if (scenario === 'extra-result') return {...outcome, rawIdentity: 'synthetic'} as HotelAccountResult;
   return outcome;
  }});
  await denied(connect(f, 'attach', host), 'UNEXPECTED_RESPONSE');
  assert.equal(fs.existsSync(f.bindingFile), false);
  assert.equal(host.events.at(-1), 'close');
 }
 const nonces = requests.map(request => request.action === 'attach' ? request.nonce : '');
 assert.equal(new Set(nonces).size, requests.length, 'each unbound attempt uses a new confirmation nonce');
});

test('existing bindings route attach/setup/check to check and manual to manual without overwriting', testOptions, async t => {
 const f = await initialized(t);
 await connect(f, 'attach', double());
 const existing = fs.readFileSync(f.bindingFile, 'utf8');
 const established = binding(f, f.connection)!;
 for (const action of ['attach', 'setup', 'check', 'manual'] as const) {
  const host = double();
  await connect(f, action, host);
  assert.deepEqual(host.requests, [{source, profile, action: action === 'manual' ? 'manual' : 'check', expected: {salt: established.salt, identityDigest: established.identityDigest}}]);
  assert.equal(fs.readFileSync(f.bindingFile, 'utf8'), existing);
 }
 const saved = path.join(f.directory, candidate);
 fs.mkdirSync(saved, {mode: 0o700});
 await denied(f.setup(saved), 'HOTEL_BROWSER_OPEN_UNSUPPORTED');
 assert.equal(fs.readFileSync(f.bindingFile, 'utf8'), existing);
 assert.deepEqual(readJSON(f.settingsFile), {version: 2, source, profile});
});

test('a cleaned authenticated check clears only the matching stale Hilton suppression',testOptions,async t=>{
 const f=await initialized(t);await connect(f,'attach',double());const existing=fs.readFileSync(f.bindingFile,'utf8'),established=binding(f,f.connection)!;
 suppressHiltonRecovery(f.directory,established);assert.equal(hasHiltonRecoverySuppression(f.directory),true);
 await connect(f,'check',double());assert.equal(hasHiltonRecoverySuppression(f.directory),false);assert.equal(fs.readFileSync(f.bindingFile,'utf8'),existing);
});

test('changed account proof or unexpected confirmation on a bound check never replaces the binding', testOptions, async t => {
 const f = await initialized(t);
 await connect(f, 'attach', double());
 const existing = fs.readFileSync(f.bindingFile, 'utf8');
 for (const changed of ['digest', 'salt', 'confirmation']) {
  const host = double({run(request) {
   const outcome = success(request);
   if (outcome.status !== 'authenticated') throw new Error('expected authenticated');
   return {...outcome, proof: {...outcome.proof, ...(changed === 'digest' ? {identityDigest: 'f'.repeat(64)} : changed === 'salt' ? {salt: 'f'.repeat(64)} : {})},
    confirmation: changed === 'confirmation' ? 'f'.repeat(64) : null};
  }});
  await denied(connect(f, 'attach', host), 'UNEXPECTED_RESPONSE');
  assert.equal(fs.readFileSync(f.bindingFile, 'utf8'), existing);
 }
});

test('binding publication is exclusive even if another binding appears during the operation', testOptions, async t => {
 const f = await initialized(t);
 const competing = {version: 1, source, profile, extensionId: f.connection.extensionId, establishedAt: Date.now(), salt: 'a'.repeat(64), identityDigest: 'b'.repeat(64)};
 const host = double({close: () => writeJSON(f.bindingFile, competing)});
 await denied(connect(f, 'attach', host), 'HOTEL_BROWSER_STATE_INVALID');
 assert.deepEqual(readJSON(f.bindingFile), competing);
 assert.equal(fs.readdirSync(f.bridge).filter(name => name.startsWith('account.json.')).length, 0, 'failed exclusive publish removes its temporary file');
});

test('binding fields, private mode and symlink boundaries are checked before dispatch', testOptions, async t => {
 const f = await initialized(t);
 await connect(f, 'attach', double());
 const original = readJSON(f.bindingFile);
 const host = double();
 for (const changed of [{source: 'ihg'}, {profile: 'other'}, {extensionId: 'a'.repeat(32)}, {version: 2}, {establishedAt: 0}, {establishedAt: 1.5},
  {salt: 'short'}, {identityDigest: 'short'}, {rawIdentity: 'synthetic'}]) {
  writeJSON(f.bindingFile, {...original, ...changed});
  await denied(connect(f, 'check', host), 'HOTEL_BROWSER_STATE_INVALID');
 }
 writeJSON(f.bindingFile, original);
 fs.chmodSync(f.bindingFile, 0o644);
 await denied(connect(f, 'check', host), 'HOTEL_BROWSER_STATE_INVALID');
 fs.chmodSync(f.bindingFile, 0o600);
 const moved = path.join(f.root, 'saved-binding.json');
 fs.renameSync(f.bindingFile, moved);
 fs.symlinkSync(moved, f.bindingFile);
 await denied(connect(f, 'check', host), 'HOTEL_BROWSER_STATE_INVALID');
 assert.deepEqual(readJSON(moved), original);
 assert.equal(host.connections.length, 0);
});

test('host and provider failures stay distinct, always close and never establish a binding', testOptions, async t => {
 const f = await initialized(t);
 for (const [reason, code] of [
  ['connection-required', 'HOTEL_BROWSER_CONNECTION_REQUIRED'], ['update-required', 'HOTEL_BROWSER_UPDATE_REQUIRED'],
  ['cancelled', 'LOGIN_CANCELLED'], ['timeout', 'LOGIN_TIMEOUT'], ['cleanup-failed', 'HOTEL_CLEANUP_FAILED'],
 ] as const) {
  const host = double({wait: () => {throw new HotelHostError(reason);}});
  await denied(connect(f, 'attach', host), code);
  assert.deepEqual(host.events, ['wait', 'close']);
  assert.equal(fs.existsSync(f.bindingFile), false);
 }
 for (const [status, code] of [
  ['signed-out', 'SIGNED_OUT'], ['identity-mismatch', 'IDENTITY_MISMATCH'], ['access-denied', 'ACCESS_DENIED'],
  ['permission-required', 'HOTEL_BROWSER_PERMISSION_REQUIRED'], ['site-changed', 'SESSION_UNKNOWN'],
  ['network-error', 'NETWORK_ERROR'], ['cleanup-failed', 'HOTEL_CLEANUP_FAILED'],
 ] as const) {
  const host = double({run: () => ({status})});
  await denied(connect(f, 'attach', host), code);
  assert.deepEqual(host.events, ['wait', 'run', 'close']);
  assert.equal(fs.existsSync(f.bindingFile), false);
 }
});

test('validated account stages reach HotelError.step without creating a binding or suggesting another login',testOptions,async t=>{
 const f=await initialized(t);
 const host=double({run:()=>({status:'site-changed',stage:'guest-promise-missing'})});
 await assert.rejects(connect(f,'attach',host),error=>{
  assert.ok(error instanceof HotelError);assert.equal(error.code,'SESSION_UNKNOWN');assert.equal(error.step,'guest-promise-missing');
  assert.match(error.message,/account state could not be read/);assert.doesNotMatch(error.message,/auth login|sign.in manually/);return true;
 });
 assert.deepEqual(host.events,['wait','run','close']);assert.equal(fs.existsSync(f.bindingFile),false);
 for(const result of [{status:'site-changed',stage:'PRIVATE'}, {status:'site-changed',stage:'sdk-missing',detail:'PRIVATE'}]){
  await denied(connect(f,'attach',double({run:()=>result as any})),'UNEXPECTED_RESPONSE');
  assert.equal(fs.existsSync(f.bindingFile),false);
 }
});

test('bound Hilton check reports only the closed login-shape trace and never reaches recovery',testOptions,async t=>{
 const f=await initialized(t);await connect(f,'attach',double());
 const observation={version:1 as const,rows:[{epoch:1,transition:'initial' as const,shape:'ambiguous' as const,submit:'none' as const,settled:false,gap:'initial' as const}],truncated:false};
 const host=double({run:()=>({status:'site-changed',stage:'sdk-missing-login-app',loginObservation:observation})});
 await assert.rejects(connect(f,'check',host),error=>{
  assert.ok(error instanceof HotelError);assert.equal(error.code,'SESSION_UNKNOWN');
  assert.equal(error.step,'sdk-missing-login-app|e1:initial:ambiguous:none:unsettled:initial');
  return true;
 });
 assert.deepEqual(host.events,['wait','run','close']);
});

test('the exported binding reader rejects a public or symlinked connection root on its own', testOptions, async t => {
 const f = await initialized(t);
 await connect(f, 'attach', double());
 const original = binding(f, f.connection);
 assert.ok(original);
 fs.chmodSync(f.bridge, 0o755);
 assert.throws(() => binding(f, f.connection), error => error instanceof HotelError && error.code === 'HOTEL_BROWSER_STATE_INVALID');
 fs.chmodSync(f.bridge, 0o700);
 const moved = path.join(f.root, 'saved-bridge');
 fs.renameSync(f.bridge, moved);
 fs.symlinkSync(moved, f.bridge);
 assert.throws(() => binding(f, f.connection), error => error instanceof HotelError && error.code === 'HOTEL_BROWSER_STATE_INVALID');
 assert.deepEqual(readJSON(path.join(moved, 'account.json')), original);
});


test('bound auth setup and check recover only positive signed-out state after closing and unlocking',testOptions,async t=>{
 for(const action of ['setup','check'] as const)await t.test(action,async child=>{
  const f=await initialized(child);await connect(f,'attach',double());const prior=fs.readFileSync(f.bindingFile,'utf8');let recoveries=0;
  const host=double({run:request=>recoveries?success(request):{status:'signed-out'}});
  await connectHotelBrowser(source,profile,action,{sessions:f.sessions,hostFactory:host.hostFactory,recover:async()=>{
   assert.deepEqual(host.events,['wait','run','run','close']);
   await f.sessions.locked(source,profile,async()=>{recoveries++;});
  }});
  assert.equal(recoveries,1);assert.deepEqual(host.requests[1],host.requests[0]);assert.deepEqual(host.requests[2],host.requests[0]);assert.deepEqual(host.events,['wait','run','run','close','wait','run','close']);
  assert.equal(fs.readFileSync(f.bindingFile,'utf8'),prior);
 });
});

test('auth does not recover unknown, malformed, access, general error, manual or attachment failures',testOptions,async t=>{
 const f=await initialized(t);await connect(f,'attach',double());let recoveries=0;
 for(const result of [{status:'site-changed',stage:'sdk-missing'},{status:'site-changed',stage:'native-session-missing'},{status:'network-error'},{status:'access-denied',stage:'native-session-missing'},
  {status:'site-changed',stage:'native-session-missing',extra:true}] as const){
  const host=double({run:()=>result as HotelAccountResult});
  await assert.rejects(connectHotelBrowser(source,profile,'check',{sessions:f.sessions,hostFactory:host.hostFactory,recover:async()=>{recoveries++;}}));
 }
 for(const action of ['manual','attach'] as const){
  const host=double({run:()=>({status:'site-changed',stage:'native-session-missing',...(action==='manual'?{loginObservation:{version:1 as const,rows:[],truncated:false}}:{})})});
  await denied(connectHotelBrowser(source,profile,action,{sessions:f.sessions,hostFactory:host.hostFactory,recover:async()=>{recoveries++;}}),'SESSION_UNKNOWN');
 }
 const host=double({run:()=>{throw new HotelError('SIGNED_OUT');}});
 await denied(connectHotelBrowser(source,profile,'check',{sessions:f.sessions,hostFactory:host.hostFactory,recover:async()=>{recoveries++;}}),'SIGNED_OUT');
 assert.equal(recoveries,0);
});

test('auth recovery checks full connection and account continuity before the fresh check',testOptions,async t=>{
 for(const change of ['connection','binding','deleted'] as const)await t.test(change,async child=>{
  const f=await initialized(child);await connect(f,'attach',double());let recoveries=0;
  const host=double({run:()=>({status:'signed-out'})});
  await denied(connectHotelBrowser(source,profile,'check',{sessions:f.sessions,hostFactory:host.hostFactory,recover:async()=>{
   recoveries++;
   if(change==='connection')writeJSON(path.join(f.bridge,'connection.json'),{...f.connection,token:'f'.repeat(64)});
   else if(change==='binding')writeJSON(f.bindingFile,{...readJSON(f.bindingFile),identityDigest:'f'.repeat(64)});
   else fs.rmSync(f.bindingFile);
  }}),'PROFILE_MISMATCH');
  assert.equal(recoveries,1);assert.equal(host.requests.length,2);
 });
});

test('auth recovery has one attempt and second missing state becomes RECOVERY_FAILED',testOptions,async t=>{
 const f=await initialized(t);await connect(f,'attach',double());let recoveries=0;
 const host=double({run:()=>({status:'signed-out'})});
 await denied(connectHotelBrowser(source,profile,'check',{sessions:f.sessions,hostFactory:host.hostFactory,recover:async()=>{recoveries++;}}),'RECOVERY_FAILED');
 assert.equal(recoveries,1);assert.equal(host.requests.length,3);
});

// The post-recovery failure keeps the same validated, finite Hilton login trace
// as the ordinary failure path; still one recovery, no retry, binding untouched.
test('post-recovery RECOVERY_FAILED preserves the validated Hilton login trace without a second recovery',testOptions,async t=>{
 const observation={version:1 as const,rows:[{epoch:1,transition:'initial' as const,shape:'password-only' as const,submit:'sign-in' as const,settled:true,gap:'initial' as const}],truncated:false};
 const cases:[string,HotelAccountResult,string][]=[
  ['observed login shape',{status:'signed-out',stage:'sdk-missing-login-app',loginObservation:observation},'sdk-missing-login-app|e1:initial:password-only:sign-in:settled:initial'],
  // The host always carries a (here empty) observation for a Hilton check.
  ['empty observation',{status:'signed-out'},'no-stage|no-rows'],
 ];
 for(const [name,last,step] of cases)await t.test(name,async child=>{
  const f=await initialized(child);await connect(f,'attach',double());const prior=fs.readFileSync(f.bindingFile,'utf8');let recoveries=0,runs=0;
  // Initial check and preflight are signed-out (missing); the check after recovery returns `last`.
  const host=double({run:()=>++runs<3?{status:'signed-out'}:last});
  await assert.rejects(connectHotelBrowser(source,profile,'check',{sessions:f.sessions,hostFactory:host.hostFactory,recover:async()=>{recoveries++;}}),error=>{
   assert.ok(error instanceof HotelError);assert.equal(error.code,'RECOVERY_FAILED');assert.equal(error.step,step);return true;
  });
  assert.equal(recoveries,1);assert.equal(host.requests.length,3);assert.deepEqual(host.events,['wait','run','run','close','wait','run','close']);
  assert.equal(fs.readFileSync(f.bindingFile,'utf8'),prior);
 });
});

test('known staged Hilton forms never invoke preflight or the credential recovery callback',testOptions,async t=>{
 for(const stage of ['sdk-missing-stable-identifier-form','sdk-missing-stable-password-form'] as const)await t.test(stage,async child=>{
  const f=await initialized(child);await connect(f,'attach',double());let recoveries=0;
  const host=double({run:()=>({status:'signed-out',stage})});
  await denied(connectHotelBrowser(source,profile,'check',{sessions:f.sessions,hostFactory:host.hostFactory,recover:async()=>{recoveries++;}}),'CREDENTIAL_RECOVERY_UNAVAILABLE');
  assert.equal(recoveries,0);assert.equal(host.requests.length,1);assert.deepEqual(host.events,['wait','run','close']);
 });
});

test('stable combined Hilton form reuses a fresh session before credential recovery',testOptions,async t=>{
 for(const action of ['setup','check'] as const)await t.test(action,async child=>{
  const f=await initialized(child);await connect(f,'attach',double());let recoveries=0;
  let checks=0;
  const host=double({run:request=>++checks===1?{status:'signed-out',stage:'sdk-missing-stable-login-form'}:success(request)});
  await connectHotelBrowser(source,profile,action,{sessions:f.sessions,hostFactory:host.hostFactory,recover:async()=>{recoveries++;}});
  assert.equal(recoveries,0);assert.equal(checks,2);assert.equal(host.requests.length,2);
  assert.deepEqual(host.events,['wait','run','run','close']);
 });
});

test('stable combined Hilton form hands off once only after a fresh missing-session preflight',testOptions,async t=>{
 const f=await initialized(t);await connect(f,'attach',double());let recoveries=0,hosts=0;
 const first=double({run:()=>({status:'signed-out',stage:'sdk-missing-stable-login-form'})});
 const second=double();
 await connectHotelBrowser(source,profile,'check',{sessions:f.sessions,hostFactory:async connection=>{
  hosts++;return (hosts===1?first:second).hostFactory(connection);
 },recover:async()=>{assert.deepEqual(first.events,['wait','run','run','close']);recoveries++;}});
 assert.equal(recoveries,1);assert.equal(first.requests.length,2);assert.equal(second.requests.length,1);
 assert.deepEqual(first.events,['wait','run','run','close']);assert.deepEqual(second.events,['wait','run','close']);
});

test('stable combined Hilton preflight preserves continuity and cancellation before credential handoff',testOptions,async t=>{
 for(const change of ['binding','connection','cancel'] as const)await t.test(change,async child=>{
  const f=await initialized(child);await connect(f,'attach',double());const controller=new AbortController();let recoveries=0;
  const host=double({run:()=>({status:'signed-out',stage:'sdk-missing-stable-login-form'}),close(){
   if(change==='binding')writeJSON(f.bindingFile,{...readJSON(f.bindingFile),establishedAt:2});
   else if(change==='connection')writeJSON(path.join(f.bridge,'connection.json'),{...f.connection,token:'f'.repeat(64)});
   else controller.abort();
  }});
  await denied(connectHotelBrowser(source,profile,'check',{sessions:f.sessions,signal:controller.signal,hostFactory:host.hostFactory,recover:async()=>{recoveries++;}}),change==='cancel'?'LOGIN_CANCELLED':'PROFILE_MISMATCH');
  assert.equal(recoveries,0);assert.deepEqual(host.events,['wait','run','run','close']);
 });
});

test('stable combined Hilton form still fails closed after the one recovery attempt',testOptions,async t=>{
 const f=await initialized(t);await connect(f,'attach',double());let recoveries=0;
 const host=double({run:()=>({status:'signed-out',stage:'sdk-missing-stable-login-form'})});
 await denied(connectHotelBrowser(source,profile,'check',{sessions:f.sessions,hostFactory:host.hostFactory,recover:async()=>{recoveries++;}}),'RECOVERY_FAILED');
 assert.equal(recoveries,1);assert.equal(host.requests.length,3);assert.deepEqual(host.events,['wait','run','run','close','wait','run','close']);
});

test('malformed stable combined Hilton result cannot authorize credential recovery',testOptions,async t=>{
 const f=await initialized(t);await connect(f,'attach',double());let recoveries=0;
 const host=double({run:()=>({status:'signed-out',stage:'sdk-missing-stable-login-form',extra:true} as unknown as HotelAccountResult)});
 await denied(connectHotelBrowser(source,profile,'check',{sessions:f.sessions,hostFactory:host.hostFactory,recover:async()=>{recoveries++;}}),'UNEXPECTED_RESPONSE');
 assert.equal(recoveries,0);assert.deepEqual(host.events,['wait','run','close']);
});

test('bound setup and check complete from a same-host session preflight without touching credentials or checking a third time',testOptions,async t=>{
 for(const action of ['setup','check'] as const)await t.test(action,async child=>{
  const f=await initialized(child);await connect(f,'attach',double());const prior=fs.readFileSync(f.bindingFile,'utf8'),bound=binding(f,f.connection)!;
  let checks=0,recoveries=0,closed=false;
  const host=double({async run(request){
   if(++checks===1)return {status:'signed-out'};
   assert.deepEqual(host.events,['wait','run','run']);
   await denied(f.sessions.locked(source,profile,async()=>{}),'PROFILE_BUSY');
   assert.deepEqual(request,{source,profile,action:'check',expected:{salt:bound.salt,identityDigest:bound.identityDigest}});
   return success(request);
  },async close(){await Promise.resolve();closed=true;}});
  await connectHotelBrowser(source,profile,action,{sessions:f.sessions,hostFactory:host.hostFactory,recover:async()=>{recoveries++;throw new HotelError('CREDENTIAL_ACCESS_DENIED');}});
  assert.equal(recoveries,0);assert.equal(checks,2);assert.equal(closed,true);assert.deepEqual(host.connections,[f.connection]);assert.deepEqual(host.events,['wait','run','run','close']);
  assert.equal(fs.readFileSync(f.bindingFile,'utf8'),prior);
 });
});

test('bound auth preflight timeout, malformed proof, and terminal refusal close before failing without recovery',testOptions,async t=>{
 const cases:[string,(request:HotelAccountRequest)=>HotelAccountResult,HotelError['code']][]=[
  ['timeout with missing stage',()=>({status:'timeout',stage:'native-session-missing'}),'LOGIN_TIMEOUT'],
  ['access refusal',()=>({status:'access-denied'}),'ACCESS_DENIED'],
  ['cleanup failure',()=>({status:'cleanup-failed'}),'HOTEL_CLEANUP_FAILED'],
  ['wrong proof',request=>({...success(request),proof:{salt:'a'.repeat(64),identityDigest:'b'.repeat(64)}}),'UNEXPECTED_RESPONSE'],
  ['unexpected confirmation',request=>({...success(request),confirmation:'b'.repeat(64)}),'UNEXPECTED_RESPONSE'],
  ['extra fields',request=>({...success(request),extra:true} as unknown as HotelAccountResult),'UNEXPECTED_RESPONSE'],
 ];
 for(const [name,result,code] of cases)await t.test(name,async child=>{
  const f=await initialized(child);await connect(f,'attach',double());const prior=fs.readFileSync(f.bindingFile,'utf8');let checks=0,recoveries=0;
  const host=double({run:request=>++checks===1?{status:'signed-out'}:result(request)});
  await denied(connectHotelBrowser(source,profile,'check',{sessions:f.sessions,hostFactory:host.hostFactory,recover:async()=>{recoveries++;}}),code);
  assert.equal(recoveries,0);assert.deepEqual(host.events,['wait','run','run','close']);assert.equal(fs.readFileSync(f.bindingFile,'utf8'),prior);
 });
});

test('auth preflight context changes and cancellation on either side never hand off to credentials',testOptions,async t=>{
 for(const phase of ['before','after'] as const)for(const change of ['binding','connection','cancel'] as const)await t.test(phase+' '+change,async child=>{
  const f=await initialized(child);await connect(f,'attach',double());const controller=new AbortController();let checks=0,recoveries=0;
  const mutate=()=>{
   if(change==='binding')writeJSON(f.bindingFile,{...readJSON(f.bindingFile),establishedAt:2});
   else if(change==='connection')writeJSON(path.join(f.bridge,'connection.json'),{...f.connection,token:'f'.repeat(64)});
   else controller.abort();
  };
  const host=double({run(request){if(++checks===1){if(phase==='before')mutate();return {status:'signed-out'};}if(phase==='after')mutate();return success(request);}});
  await denied(connectHotelBrowser(source,profile,'check',{sessions:f.sessions,signal:controller.signal,hostFactory:host.hostFactory,recover:async()=>{recoveries++;}}),change==='cancel'?'LOGIN_CANCELLED':'PROFILE_MISMATCH');
  assert.equal(recoveries,0);assert.equal(checks,phase==='before'?1:2);assert.equal(host.events.at(-1),'close');assert.equal(host.connections.length,1);
 });
});

test('auth closes after a thrown preflight and treats close failure as terminal for reused and missing sessions',testOptions,async t=>{
 for(const path of ['check-throw','reused-close','missing-close'] as const)await t.test(path,async child=>{
  const f=await initialized(child);await connect(f,'attach',double());let checks=0,recoveries=0;
  const host=double({run(request){if(++checks===1)return {status:'signed-out'};if(path==='check-throw')throw new HotelHostError('timeout');return path==='reused-close'?success(request):{status:'signed-out'};},close(){if(path!=='check-throw')throw new HotelHostError('cleanup-failed');}});
  await denied(connectHotelBrowser(source,profile,'check',{sessions:f.sessions,hostFactory:host.hostFactory,recover:async()=>{recoveries++;}}),path==='check-throw'?'LOGIN_TIMEOUT':'HOTEL_CLEANUP_FAILED');
  assert.equal(recoveries,0);assert.deepEqual(host.events,['wait','run','run','close']);assert.equal(host.connections.length,1);
 });
});

test('auth context changes and cancellation during close block reused success and missing-session credential handoff',testOptions,async t=>{
 for(const reused of [true,false])for(const cancel of [true,false])await t.test((reused?'reused':'missing')+(cancel?' cancelled':' context changed'),async child=>{
  const f=await initialized(child);await connect(f,'attach',double());const controller=new AbortController();let checks=0,recoveries=0;
  const host=double({run:request=>++checks===2&&reused?success(request):{status:'signed-out'},async close(){await Promise.resolve();if(cancel)controller.abort();else writeJSON(f.bindingFile,{...readJSON(f.bindingFile),establishedAt:2});}});
  await denied(connectHotelBrowser(source,profile,'check',{sessions:f.sessions,signal:controller.signal,hostFactory:host.hostFactory,recover:async()=>{recoveries++;}}),cancel?'LOGIN_CANCELLED':'PROFILE_MISMATCH');
  assert.equal(recoveries,0);assert.deepEqual(host.events,['wait','run','run','close']);assert.equal(host.connections.length,1);
 });
});

test('developer entry discovery uses selected installation without attaching or changing account state',testOptions,async t=>{
 const {discoverHotelEntry}=await import('../src/hotel-discovery.js');
 const {emptyDiscovery}=await import('../../browser-extension/src/hotel/discovery-flow.js');
 const f=await initialized(t),events:string[]=[];
 const previous=process.env.HOTEL_DEV_OBSERVATION;process.env.HOTEL_DEV_OBSERVATION='1';t.after(()=>{if(previous===undefined)delete process.env.HOTEL_DEV_OBSERVATION;else process.env.HOTEL_DEV_OBSERVATION=previous;});
 assert.equal(fs.existsSync(f.bindingFile),false);
 const host:HotelHost={marriottPublicPrices:async()=>{throw Error("Legacy fixture must not request Marriott public prices");},marriottNativeSearch:async()=>{throw Error("Must not submit Marriott native search");},marriottDestination:async()=>{throw Error("Must not mutate Marriott destination");},cacheAssets:async()=>{throw Error("Must not read static cache");},recover:async()=>{throw Error("Fixture must not submit a credential");},search:async()=>{throw Error("Fixture must not request hotel prices");},wait:async()=>{events.push('wait');},run:async()=>{throw Error('Must not check or attach target account');},observe:async()=>{throw Error('Must not perform Hilton search');},discover:async request=>{events.push('discover');return emptyDiscovery(request,'permission-required');},close:async()=>{events.push('close');}};
 const result=await discoverHotelEntry('hyatt','synthetic',{source,profile},{sessions:f.sessions,hostFactory:async()=>host});
 assert.equal(result.source,'hyatt');assert.equal(result.context,'unverified-browser');assert.equal(result.outcome,'permission-required');assert.deepEqual(events,['wait','discover','close']);assert.equal(fs.existsSync(f.bindingFile),false);
 await assert.rejects(connect(f,'check',double()),(error:any)=>error.code==='HOTEL_ACCOUNT_CONNECT_REQUIRED');
});

test('fixed cache developer path requires opt-in and never attaches an account or requests credentials',testOptions,async t=>{
 const {readHyattStaticCache}=await import('../src/hotel-static-cache.js');
 const {emptyStaticCache}=await import('../../browser-extension/src/hotel/static-cache-protocol.js');
 const f=await initialized(t),events:string[]=[],previous=process.env.HOTEL_DEV_OBSERVATION;
 t.after(()=>{if(previous===undefined)delete process.env.HOTEL_DEV_OBSERVATION;else process.env.HOTEL_DEV_OBSERVATION=previous;});
 delete process.env.HOTEL_DEV_OBSERVATION;await denied(readHyattStaticCache('synthetic',profile,{sessions:f.sessions}),'INVALID_SEARCH');
 process.env.HOTEL_DEV_OBSERVATION='1';
 const forbidden=async()=>{throw Error('Cache development cannot invoke account, recovery, entry or prices');};
 const host:HotelHost={marriottPublicPrices:async()=>{throw Error("Legacy fixture must not request Marriott public prices");},marriottNativeSearch:async()=>{throw Error("Must not submit Marriott native search");},marriottDestination:async()=>{throw Error("Must not mutate Marriott destination");},run:forbidden,search:forbidden,recover:forbidden,discover:forbidden,observe:forbidden,wait:async()=>{events.push('wait');},close:async()=>{events.push('close');},cacheAssets:async request=>{events.push('cache');assert.deepEqual(request,{source:'hyatt',profile:'synthetic',action:'dev-read-hyatt-static-cache-v3'});return emptyStaticCache(request,'permission-required');}};
 const result=await readHyattStaticCache('synthetic',profile,{sessions:f.sessions,hostFactory:async()=>host});
 assert.equal(result.outcome,'permission-required');assert.deepEqual(events,['wait','cache','close']);assert.equal(fs.existsSync(f.bindingFile),false);
 events.length=0;host.cacheAssets=async request=>({...emptyStaticCache(request,'permission-required'),profile:'different'});
 await denied(readHyattStaticCache('synthetic',profile,{sessions:f.sessions,hostFactory:async()=>host}),'UNEXPECTED_RESPONSE');assert.deepEqual(events,['wait','close']);
});

test('Marriott destination developer wrapper validates before I/O and holds the selected connection lock through close',testOptions,async t=>{
 const {observeMarriottDestination}=await import('../src/marriott-destination.js');
 const {emptyMarriottDestination}=await import('../../browser-extension/src/hotel/marriott-destination-protocol.js');
 const f=await initialized(t),events:string[]=[],previous=process.env.HOTEL_DEV_OBSERVATION;
 t.after(()=>{if(previous===undefined)delete process.env.HOTEL_DEV_OBSERVATION;else process.env.HOTEL_DEV_OBSERVATION=previous;});
 const selection={source,profile},forbidden=async()=>{throw Error('Destination cannot invoke account, credentials, catalog or prices');};
 let enter!:()=>void,release!:()=>void;const entered=new Promise<void>(resolve=>{enter=resolve;}),released=new Promise<void>(resolve=>{release=resolve;});
 const host:HotelHost={marriottPublicPrices:async()=>{throw Error("Legacy fixture must not request Marriott public prices");},marriottNativeSearch:async()=>{throw Error("Must not submit Marriott native search");},run:forbidden,search:forbidden,recover:forbidden,discover:forbidden,observe:forbidden,cacheAssets:forbidden,wait:async()=>{events.push('wait');},close:async()=>{events.push('close');enter();await released;},marriottDestination:async request=>{events.push('destination');assert.deepEqual(request,{source:'marriott',profile:'target',action:'dev-observe-marriott-destination-v1',destination:'Miami'});return emptyMarriottDestination(request,'permission-required');}};
 const options={sessions:f.sessions,hostFactory:async()=>host};
 delete process.env.HOTEL_DEV_OBSERVATION;await denied(observeMarriottDestination('marriott','target','Miami',selection,options),'MARRIOTT_DESTINATION_DEVELOPMENT_ONLY');process.env.HOTEL_DEV_OBSERVATION='1';
 for(const destination of ['person@example.com','password=private','x'.repeat(121)])await denied(observeMarriottDestination('marriott','target',destination,selection,options),'INVALID_MARRIOTT_DESTINATION_INPUT');
 await denied(observeMarriottDestination('hyatt','target','Miami',selection,options),'INVALID_MARRIOTT_DESTINATION_INPUT');
 await denied(observeMarriottDestination('marriott','target','Miami',{source:'marriott',profile},options),'INVALID_MARRIOTT_DESTINATION_INPUT');
 assert.deepEqual(events,[]);
 const answer=observeMarriottDestination('marriott','target','Miami',selection,options);void answer.catch(()=>{});
 try{await entered;await denied(observeMarriottDestination('marriott','target','Miami',selection,options),'PROFILE_BUSY');}finally{release();}
 const result=await answer;assert.equal(result.outcome,'permission-required');assert.deepEqual(events,['wait','destination','close']);assert.equal(fs.existsSync(f.bindingFile),false);
 for(const stage of ['input-readiness','pre-fill-reacquisition','refocus','input-reacquisition'] as const){
  events.length=0;host.marriottDestination=async request=>({...emptyMarriottDestination(request,'site-changed','destination',{stage,reason:'context-account'}),failureContext:stage==='input-readiness'?{status:'read-failed',page:null}:null});
  const diagnosed=await observeMarriottDestination('marriott','target','Miami',selection,options);assert.deepEqual(diagnosed.diagnostic,{stage,reason:'context-account'});assert.equal(diagnosed.evidence,null);assert.deepEqual(events,['wait','close']);
 }
 events.length=0;host.marriottDestination=async request=>({...emptyMarriottDestination(request,'permission-required'),profile:'different'});
 await denied(observeMarriottDestination('marriott','target','Miami',selection,options),'UNEXPECTED_RESPONSE');assert.deepEqual(events,['wait','close']);
});


test('Hyatt activation comparison is explicitly selected and rejects mode-confused results before account work',testOptions,async t=>{
 const {discoverHotelEntry}=await import('../src/hotel-discovery.js');
 const {emptyDiscovery}=await import('../../browser-extension/src/hotel/discovery-flow.js');
 const f=await initialized(t),events:string[]=[],previous=process.env.HOTEL_DEV_OBSERVATION;
 process.env.HOTEL_DEV_OBSERVATION='1';t.after(()=>{if(previous===undefined)delete process.env.HOTEL_DEV_OBSERVATION;else process.env.HOTEL_DEV_OBSERVATION=previous;});
 const forbidden=async()=>{throw Error('No credentials, account actions, prices or other observation');};
 const host:HotelHost={marriottPublicPrices:async()=>{throw Error("Legacy fixture must not request Marriott public prices");},marriottNativeSearch:async()=>{throw Error("Must not submit Marriott native search");},run:forbidden,search:forbidden,recover:forbidden,observe:forbidden,cacheAssets:forbidden,marriottDestination:forbidden,wait:async()=>{events.push('wait');},close:async()=>{events.push('close');},discover:async request=>{events.push(request.step);return emptyDiscovery(request,'permission-required');}};
 const opts={sessions:f.sessions,hostFactory:async()=>host,activeTabCheck:true};
 const result=await discoverHotelEntry('hyatt','fixture',{source,profile},opts);
 assert.equal(result.comparison,null);assert.deepEqual(events,['wait','entry-activation-check','close']);assert.equal(fs.existsSync(f.bindingFile),false);
 events.length=0;await denied(discoverHotelEntry('marriott','fixture',{source,profile},opts),'INVALID_SEARCH');assert.deepEqual(events,[]);
 host.discover=async request=>{const {comparison,...ordinary}=emptyDiscovery(request,'permission-required');return ordinary;};
 await denied(discoverHotelEntry('hyatt','fixture',{source,profile},opts),'UNEXPECTED_RESPONSE');assert.deepEqual(events,['wait','close']);
});


for(const entrySource of ['marriott','hyatt'] as const)test(entrySource+': existing entry wrapper validates before I/O and rejects provenance confusion without account work',testOptions,async t=>{
 const {discoverHotelEntry}=await import('../src/hotel-discovery.js');
 const {emptyDiscovery}=await import('../../browser-extension/src/hotel/discovery-flow.js');
 const f=await initialized(t),events:string[]=[],previous=process.env.HOTEL_DEV_OBSERVATION;
 process.env.HOTEL_DEV_OBSERVATION='1';t.after(()=>{if(previous===undefined)delete process.env.HOTEL_DEV_OBSERVATION;else process.env.HOTEL_DEV_OBSERVATION=previous;});
 const forbidden=async()=>{throw Error('No account, credential, price or other action');};
 const host:HotelHost={marriottPublicPrices:async()=>{throw Error("Legacy fixture must not request Marriott public prices");},marriottNativeSearch:async()=>{throw Error("Must not submit Marriott native search");},run:forbidden,search:forbidden,recover:forbidden,observe:forbidden,cacheAssets:forbidden,marriottDestination:forbidden,wait:async()=>{events.push('wait');},close:async()=>{events.push('close');},discover:async request=>{assert.equal(request.source,entrySource);assert.equal(request.profile,'fixture');assert.equal(request.step,'existing-entry');assert.equal(request.tabId,321);events.push(request.step);return emptyDiscovery(request,'permission-required');}};
 const opts={sessions:f.sessions,hostFactory:async()=>host,existingTabId:321};
 const result=await discoverHotelEntry(entrySource,'fixture',{source,profile},opts);
 assert.equal(result.inspection,'existing-tab');assert.deepEqual(events,['wait','existing-entry','close']);assert.equal(fs.existsSync(f.bindingFile),false);
 events.length=0;
 for(const changes of [{existingTabId:0},{existingTabId:1.5},{existingTabId:2147483648},{activeTabCheck:true}])await denied(discoverHotelEntry(entrySource,'fixture',{source,profile},{...opts,...changes}),'INVALID_SEARCH');
 await denied(discoverHotelEntry('ihg','fixture',{source,profile},opts),'INVALID_SEARCH');assert.deepEqual(events,[]);
 host.discover=async request=>{const {inspection,...ordinary}=emptyDiscovery(request,'permission-required');return ordinary;};
 await denied(discoverHotelEntry(entrySource,'fixture',{source,profile},opts),'UNEXPECTED_RESPONSE');assert.deepEqual(events,['wait','close']);assert.equal(fs.existsSync(f.bindingFile),false);
 events.length=0;host.discover=async request=>({...emptyDiscovery(request,'permission-required'),source:entrySource==='hyatt'?'marriott':'hyatt'});
 await denied(discoverHotelEntry(entrySource,'fixture',{source,profile},opts),'UNEXPECTED_RESPONSE');assert.deepEqual(events,['wait','close']);assert.equal(fs.existsSync(f.bindingFile),false);
});

test('Marriott cache wrapper validates before device I/O, preserves source scope and closes its selected host',testOptions,async t=>{
 const {readHotelStaticCache}=await import('../src/hotel-static-cache.js');const {emptyStaticCache}=await import('../../browser-extension/src/hotel/static-cache-protocol.js');
 const previous=process.env.HOTEL_DEV_OBSERVATION;t.after(()=>{if(previous===undefined)delete process.env.HOTEL_DEV_OBSERVATION;else process.env.HOTEL_DEV_OBSERVATION=previous;});
 let accessed=false;const blocked=new Proxy({},{get(){accessed=true;throw Error('Unexpected I/O');}});
 process.env.HOTEL_DEV_OBSERVATION='1';for(const source of ['hilton','ihg','MARriott'])await denied(readHotelStaticCache(source as never,'synthetic',profile,{sessions:blocked as Sessions}),'INVALID_SEARCH');
 await denied(readHotelStaticCache('marriott','INVALID',profile,{sessions:blocked as Sessions}),'INVALID_SEARCH');assert.equal(accessed,false);
 const f=await initialized(t),events:string[]=[],forbidden=async()=>{throw Error('Cannot access account credentials search or entry');};
 const host:HotelHost={marriottPublicPrices:async()=>{throw Error("Legacy fixture must not request Marriott public prices");},marriottNativeSearch:async()=>{throw Error("Must not submit Marriott native search");},run:forbidden,search:forbidden,recover:forbidden,discover:forbidden,observe:forbidden,marriottDestination:forbidden,wait:async()=>{events.push('wait');},close:async()=>{events.push('close');},cacheAssets:async request=>{events.push('cache');assert.deepEqual(request,{source:'marriott',profile:'synthetic',action:'dev-read-marriott-static-cache-v1'});return emptyStaticCache(request,'permission-required');}};
 const options={sessions:f.sessions,hostFactory:async()=>host};delete process.env.HOTEL_DEV_OBSERVATION;await denied(readHotelStaticCache('marriott','synthetic',profile,options),'INVALID_SEARCH');assert.deepEqual(events,[]);
 process.env.HOTEL_DEV_OBSERVATION='1';assert.equal((await readHotelStaticCache('marriott','synthetic',profile,options)).source,'marriott');assert.deepEqual(events,['wait','cache','close']);assert.equal(fs.existsSync(f.bindingFile),false);
 events.length=0;host.cacheAssets=async request=>({...emptyStaticCache(request,'permission-required'),source:'hyatt'});await denied(readHotelStaticCache('marriott','synthetic',profile,options),'UNEXPECTED_RESPONSE');assert.deepEqual(events,['wait','close']);
});

test('Marriott native-search wrapper validates before I/O and holds explicit installed connection lock through cleanup',testOptions,async t=>{
 const {submitMarriottNativeSearch}=await import('../src/marriott-native-search.js');
 const {emptyMarriottNativeSearch}=await import('../../browser-extension/src/hotel/marriott-native-search-protocol.js');
 const f=await initialized(t),events:string[]=[],previous=process.env.HOTEL_DEV_OBSERVATION;
 t.after(()=>{if(previous===undefined)delete process.env.HOTEL_DEV_OBSERVATION;else process.env.HOTEL_DEV_OBSERVATION=previous;});
 const selection={source,profile},label='MiamiFL, USA',forbidden=async()=>{throw Error('Native search cannot invoke account, credentials, observation, cache or pricing');};
 let enter!:()=>void,release!:()=>void;const entered=new Promise<void>(resolve=>{enter=resolve;}),released=new Promise<void>(resolve=>{release=resolve;});
 const host:HotelHost={marriottPublicPrices:async()=>{throw Error("Legacy fixture must not request Marriott public prices");},run:forbidden,search:forbidden,recover:forbidden,discover:forbidden,observe:forbidden,cacheAssets:forbidden,marriottDestination:forbidden,wait:async()=>{events.push('wait');},close:async()=>{events.push('close');enter();await released;},marriottNativeSearch:async request=>{events.push('native');assert.deepEqual(request,{source:'marriott',profile:'target',action:'dev-marriott-native-search-v1',destination:'Miami',optionLabel:label});return emptyMarriottNativeSearch(request,'permission-required');}};
 const options={sessions:f.sessions,hostFactory:async()=>host};
 delete process.env.HOTEL_DEV_OBSERVATION;await denied(submitMarriottNativeSearch('marriott','target','Miami',label,selection,options),'MARRIOTT_NATIVE_SEARCH_DEVELOPMENT_ONLY');process.env.HOTEL_DEV_OBSERVATION='1';
 for(const optionLabel of ['person@example.com','password=private','x'.repeat(161),''])await denied(submitMarriottNativeSearch('marriott','target','Miami',optionLabel,selection,options),'INVALID_MARRIOTT_NATIVE_SEARCH_INPUT');
 await denied(submitMarriottNativeSearch('hyatt','target','Miami',label,selection,options),'INVALID_MARRIOTT_NATIVE_SEARCH_INPUT');await denied(submitMarriottNativeSearch('marriott','target','Miami',label,{source:'marriott',profile},options),'INVALID_MARRIOTT_NATIVE_SEARCH_INPUT');assert.deepEqual(events,[]);
 const answer=submitMarriottNativeSearch('marriott','target','Miami',label,selection,options);void answer.catch(()=>{});
 try{await entered;await denied(submitMarriottNativeSearch('marriott','target','Miami',label,selection,options),'PROFILE_BUSY');}finally{release();}
 assert.equal((await answer).outcome,'permission-required');assert.deepEqual(events,['wait','native','close']);assert.equal(fs.existsSync(f.bindingFile),false);
 events.length=0;host.marriottNativeSearch=async request=>({...emptyMarriottNativeSearch(request,'permission-required'),optionLabel:'Orlando'});await denied(submitMarriottNativeSearch('marriott','target','Miami',label,selection,options),'UNEXPECTED_RESPONSE');assert.deepEqual(events,['wait','close']);
});

test('r4 native wrapper delivers mandatory readiness context and rejects it on unrelated failures',testOptions,async t=>{
 const {submitMarriottNativeSearch}=await import('../src/marriott-native-search.js');
 const {emptyMarriottNativeSearch}=await import('../../browser-extension/src/hotel/marriott-native-search-protocol.js');
 const f=await initialized(t),events:string[]=[],previous=process.env.HOTEL_DEV_OBSERVATION;process.env.HOTEL_DEV_OBSERVATION='1';
 t.after(()=>{if(previous===undefined)delete process.env.HOTEL_DEV_OBSERVATION;else process.env.HOTEL_DEV_OBSERVATION=previous;});
 const context={status:'captured' as const,page:{state:'ready' as const,evidence:{readyState:'complete' as const,controls:[],links:[],scripts:[],config:{nextData:false,nextRoot:false,envKeys:[]},layout:{totalElements:48,nativeControls:3,visibleNativeControls:2,authExcludedControls:1,openShadowHosts:0,frames:0}}}};
 const forbidden=async()=>{throw Error('Only native operation authorized in wrapper fixture');};
 const host:HotelHost={marriottPublicPrices:async()=>{throw Error("Legacy fixture must not request Marriott public prices");},run:forbidden,search:forbidden,recover:forbidden,discover:forbidden,observe:forbidden,cacheAssets:forbidden,marriottDestination:forbidden,wait:async()=>{events.push('wait');},close:async()=>{events.push('close');},marriottNativeSearch:async request=>{events.push('native');return {...emptyMarriottNativeSearch(request,'site-changed','selection',{stage:'input-readiness',reason:'input-missing'}),failureContext:context};}};
 const selection={source,profile},options={sessions:f.sessions,hostFactory:async()=>host};
 const result=await submitMarriottNativeSearch('marriott','target','Miami','MiamiFL, USA',selection,options);assert.deepEqual(result.failureContext,context);assert.equal(result.controls,null);assert.equal(result.outcome,'site-changed');assert.equal(result.submission,'not-attempted');assert.deepEqual(events,['wait','native','close']);assert.equal(fs.existsSync(f.bindingFile),false);
 events.length=0;host.marriottNativeSearch=async request=>({...emptyMarriottNativeSearch(request,'timeout','selection'),failureContext:context});await denied(submitMarriottNativeSearch('marriott','target','Miami','MiamiFL, USA',selection,options),'UNEXPECTED_RESPONSE');assert.deepEqual(events,['wait','close']);
});

test('r5 wrapper explicitly forwards current tab ID and rejects owned/borrowed provenance confusion before accepting results',testOptions,async t=>{
 const {submitMarriottNativeSearch}=await import('../src/marriott-native-search.js');const {emptyMarriottNativeSearch}=await import('../../browser-extension/src/hotel/marriott-native-search-protocol.js');
 const f=await initialized(t),events:string[]=[],previous=process.env.HOTEL_DEV_OBSERVATION;process.env.HOTEL_DEV_OBSERVATION='1';t.after(()=>{if(previous===undefined)delete process.env.HOTEL_DEV_OBSERVATION;else process.env.HOTEL_DEV_OBSERVATION=previous;});
 const forbidden=async()=>{throw Error('Only native borrowed operation allowed');};
 const host:HotelHost={marriottPublicPrices:async()=>{throw Error("Legacy fixture must not request Marriott public prices");},run:forbidden,search:forbidden,recover:forbidden,discover:forbidden,observe:forbidden,cacheAssets:forbidden,marriottDestination:forbidden,wait:async()=>{events.push('wait');},close:async()=>{events.push('close');},marriottNativeSearch:async request=>{events.push('native');assert.equal(request.tabId,321);return emptyMarriottNativeSearch(request,'permission-required');}};
 const selection={source,profile},options={sessions:f.sessions,hostFactory:async()=>host,existingTabId:321};
 for(const existingTabId of [null,0,-1,1.2,'321',true,2147483648])await denied(submitMarriottNativeSearch('marriott','target','Miami','MiamiFL, USA',selection,{...options,existingTabId} as any),'INVALID_MARRIOTT_NATIVE_SEARCH_INPUT');assert.deepEqual(events,[]);
 const result=await submitMarriottNativeSearch('marriott','target','Miami','MiamiFL, USA',selection,options);assert.equal(result.inspection,'existing-tab');assert.equal(Object.hasOwn(result,'tabId'),false);assert.deepEqual(events,['wait','native','close']);assert.equal(fs.existsSync(f.bindingFile),false);
 events.length=0;host.marriottNativeSearch=async request=>{const {inspection,...missing}=emptyMarriottNativeSearch(request,'permission-required');return missing;};await denied(submitMarriottNativeSearch('marriott','target','Miami','MiamiFL, USA',selection,options),'UNEXPECTED_RESPONSE');assert.deepEqual(events,['wait','close']);
 events.length=0;host.marriottNativeSearch=async request=>({...emptyMarriottNativeSearch(request,'permission-required'),inspection:'existing-tab'});await denied(submitMarriottNativeSearch('marriott','target','Miami','MiamiFL, USA',selection,{sessions:f.sessions,hostFactory:async()=>host}),'UNEXPECTED_RESPONSE');assert.deepEqual(events,['wait','close']);
});


test('r7 native wrapper delivers every selection reason and rejects missing/null/uncoupled reason fields',testOptions,async t=>{
 const {submitMarriottNativeSearch}=await import('../src/marriott-native-search.js');const {emptyMarriottNativeSearch}=await import('../../browser-extension/src/hotel/marriott-native-search-protocol.js');
 const f=await initialized(t),previous=process.env.HOTEL_DEV_OBSERVATION;process.env.HOTEL_DEV_OBSERVATION='1';t.after(()=>{if(previous===undefined)delete process.env.HOTEL_DEV_OBSERVATION;else process.env.HOTEL_DEV_OBSERVATION=previous;});
 const forbidden=async()=>{throw Error('Only fixed native operation allowed');};let reason:any='no-option';
 const host:HotelHost={marriottPublicPrices:async()=>{throw Error("Legacy fixture must not request Marriott public prices");},run:forbidden,search:forbidden,recover:forbidden,discover:forbidden,observe:forbidden,cacheAssets:forbidden,marriottDestination:forbidden,wait:async()=>{},close:async()=>{},marriottNativeSearch:async request=>({...emptyMarriottNativeSearch(request,'selection-unverified','completed'),selectionReason:reason,selectionEvidence:reason==='post-click'?{reason:'value-mismatch' as const,acceptedDestination:'Miami Area'}:null})};
 const selection={source,profile},options={sessions:f.sessions,hostFactory:async()=>host,existingTabId:321};
 for(reason of ['no-option','ambiguous','option-unusable','post-click']){const result=await submitMarriottNativeSearch('marriott','target','Miami','MiamiFL, USA',selection,options);assert.equal(result.selectionReason,reason);assert.equal(result.inspection,'existing-tab');assert.equal(Object.hasOwn(result,'tabId'),false);assert.deepEqual(result.selectionEvidence,reason==='post-click'?{reason:'value-mismatch',acceptedDestination:'Miami Area'}:null);}
 for(reason of [undefined,null,['no-option'],'unknown'])await denied(submitMarriottNativeSearch('marriott','target','Miami','MiamiFL, USA',selection,options),'UNEXPECTED_RESPONSE');
 host.marriottNativeSearch=async request=>({...emptyMarriottNativeSearch(request,'permission-required'),selectionReason:'no-option',selectionEvidence:null});await denied(submitMarriottNativeSearch('marriott','target','Miami','MiamiFL, USA',selection,options),'UNEXPECTED_RESPONSE');assert.equal(fs.existsSync(f.bindingFile),false);
});


test('r8 native wrapper rejects uncoupled or unsafe post-click field evidence',testOptions,async t=>{
 const {submitMarriottNativeSearch}=await import('../src/marriott-native-search.js');const {emptyMarriottNativeSearch}=await import('../../browser-extension/src/hotel/marriott-native-search-protocol.js');const f=await initialized(t),previous=process.env.HOTEL_DEV_OBSERVATION;process.env.HOTEL_DEV_OBSERVATION='1';t.after(()=>{if(previous===undefined)delete process.env.HOTEL_DEV_OBSERVATION;else process.env.HOTEL_DEV_OBSERVATION=previous;});
 let evidence:any=null;const forbidden=async()=>{throw Error('Only fixed native allowed');};const host:HotelHost={marriottPublicPrices:async()=>{throw Error("Legacy fixture must not request Marriott public prices");},run:forbidden,search:forbidden,recover:forbidden,discover:forbidden,observe:forbidden,cacheAssets:forbidden,marriottDestination:forbidden,wait:async()=>{},close:async()=>{},marriottNativeSearch:async request=>({...emptyMarriottNativeSearch(request,'selection-unverified','completed'),selectionReason:'post-click',selectionEvidence:evidence})};
 for(evidence of [undefined,null,{reason:'catalog-invalid',acceptedDestination:'Miami'},{reason:'value-mismatch',acceptedDestination:'Register now'},{reason:'value-mismatch',acceptedDestination:'person@example.com'},{reason:'value-mismatch',acceptedDestination:'x'.repeat(161)},{reason:'value-mismatch',acceptedDestination:null,raw:'never-export'}])await denied(submitMarriottNativeSearch('marriott','target','Miami','MiamiFL, USA',{source,profile},{sessions:f.sessions,hostFactory:async()=>host}),'UNEXPECTED_RESPONSE');
 assert.equal(fs.existsSync(f.bindingFile),false);
});
