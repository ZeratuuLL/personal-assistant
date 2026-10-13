import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test,{ type TestContext } from 'node:test';
import { createHotelHost,HotelHostError,type HotelHost } from '../../browser-extension/src/hotel/host.js';
import type { HotelAccountRequest,HotelAccountResult } from '../../browser-extension/src/hotel/protocol.js';
import { readDeviceConnection,type Connection } from '../../browser-extension/src/install.js';
import { activateHotelBrowser,hasHotelConnection,hotelConnectionRoot,openHotelBrowser,readHotelActivationURL,readHotelBrowserBinding,setupHotelBrowser } from '../src/browser-connection.js';
import { HotelError } from '../src/errors.js';
import { hasHiltonRecoverySuppression,readHotelBrowserSettings,suppressHiltonRecovery } from '../src/browser-connection.js';
import { Sessions } from '../src/session.js';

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
  'worker.js': '// synthetic worker', 'staging.html': 'synthetic staging',
  'connect.html': '<script src="connect.js"></script>', 'connect.js': '// synthetic confirmation',
  'sites.html':'<script src="sites.js"></script>','sites.js':'// synthetic sites',
  'bridge-wakeup.html':'<script src="bridge-wakeup.js"></script>',
  'bridge-wakeup.js':'// synthetic wakeup page','bridge-wakeup-worker.js':'// synthetic wakeup worker',
  'reload.html':'<script src="reload.js"></script>','reload.js':'// synthetic safe reload page',
  'hotel-injections.js':'// synthetic packaged injections', // C1b-1 lease (Ruling 7 item 5): new inventory name only.
  'install.html':'<script src="install.js"></script>','install.js':'// synthetic installation page', // S-N9-pairing-b: include both installation inventory names.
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
 const host: HotelHost = {marriottPublicPrices:async()=>{throw Error("Legacy fixture must not request Marriott public prices");},
  async recover(){throw Error("Fixture must not submit a credential");},
  async search(){throw new Error("Fixture must not request hotel prices");},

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
 const rename=fs.renameSync;
 let instructionWrites=0;
 t.mock.method(fs,'renameSync',(from:fs.PathLike,to:fs.PathLike)=>{
  if(to===path.join(f.bridge,'instructions.txt'))instructionWrites++;
  return rename(from,to);
 });
 const first = await f.setup();
 t.mock.restoreAll();
 assert.equal(instructionWrites,1,'hotel instructions are published once');
 assert.equal(fs.readFileSync(first.instructions,'utf8'),first.instructionsText);
 // S-N9-pairing-b: include both installation inventory names in the installed file list.
 assert.deepEqual(fs.readdirSync(first.extension).sort(),['bridge-wakeup-worker.js','bridge-wakeup.html','bridge-wakeup.js','config.js','connect.html','connect.js','hotel-injections.js','install.html','install.js','manifest.json','reload.html','reload.js','sites.html','sites.js','staging.html','worker.js'].sort());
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
 assert.match(first.instructionsText, /browser activate --source hilton --profile personal/);
 assert.match(first.instructionsText, /If Chrome reports a load error, click Retry.*click Reload/);
 assert.match(first.instructionsText, /Do not Remove it/);
 assert.match(first.instructionsText, /auth attach --source hilton --profile personal/);
 assert.match(first.instructionsText, /www\.hilton\.com/);
 assert.equal(first.activationURL,`chrome-extension://${original.extensionId}/reload.html?version=0.0.1`);
 assert.match(first.instructionsText,new RegExp(first.activationURL.replace(/[.?]/g,'\\$&')));
 assert.equal(JSON.stringify(first).includes(original.token), false);
 assert.equal(first.activationURL.includes(original.token),false);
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

test('browser activation opens only the installed Hotels self-update URL without exposing private connection state', testOptions, async t => {
 const f=await initialized(t),connection=readDeviceConnection(f.bridge);
 const expected=`chrome-extension://${connection.extensionId}/reload.html?version=0.0.1`;
 assert.equal(readHotelActivationURL(source,profile,f.sessions),expected);
 const opened:string[]=[];
 assert.equal(await activateHotelBrowser(source,profile,f.sessions,async url=>{opened.push(url);}),expected);
 assert.deepEqual(opened,[expected]);
 assert.equal(expected.includes(connection.token),false);
 await denied(activateHotelBrowser('ihg',profile,f.sessions,async()=>{assert.fail('unsupported source must not open Chrome');}),'HOTEL_BROWSER_UNSUPPORTED');
 fs.writeFileSync(path.join(f.installed.extension,'manifest.json'),JSON.stringify({manifest_version:3,name:'Personal Assistant — Hotels',version:'0.0.2',key:'wrong'}),{mode:0o600});
 await denied(activateHotelBrowser(source,profile,f.sessions,async()=>{assert.fail('changed installation identity must not open Chrome');}),'HOTEL_BROWSER_STATE_INVALID');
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