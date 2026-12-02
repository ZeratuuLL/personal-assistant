import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createPublicKey, createHash} from 'node:crypto';
import {
  defaultFirefoxRoot, readFirefoxConnection, installFirefox, ensureFirefox,
  readProfileBrowser, writeProfileBrowser, GECKO_ID, updateFirefoxExtension,
} from '../src/firefox-runtime.js';
import {defaultStateRoot} from '../src/install.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ff-runtime-'));
function bundle(): string {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'worker.js'), 'self.BRIDGE;\n');
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({manifest_version: 3, version: '1.0', key: 'CHROMEKEY', permissions: ['tabs']}));
  return dir;
}
const deriveId = (publicKey: string) => {
  const bytes = Buffer.from(publicKey, 'base64');
  createPublicKey({key: bytes, format: 'der', type: 'spki'});
  return [...createHash('sha256').update(bytes).digest('hex').slice(0, 32)].map(c => String.fromCharCode(97 + parseInt(c, 16))).join('');
};

test('defaultFirefoxRoot is a distinct sibling of the Chrome browser-bridge root', () => {
  const ff = defaultFirefoxRoot();
  assert.ok(ff.endsWith(path.join('Personal Assistant', 'firefox-browser')));
  assert.notEqual(ff, defaultStateRoot());
  assert.equal(path.dirname(ff), path.dirname(defaultStateRoot()));
});

test('per-profile browser choice: absence=chrome, round-trip firefox, malformed fails closed', () => {
  const dir = tmp(); fs.chmodSync(dir, 0o700);
  assert.equal(readProfileBrowser(dir), 'chrome'); // absence => chrome
  writeProfileBrowser(dir, 'firefox');
  assert.equal(readProfileBrowser(dir), 'firefox');
  assert.equal(fs.statSync(path.join(dir, '.browser-transport.json')).mode & 0o777, 0o600);
  for (const bad of ['{"version":2,"browser":"firefox"}', '{"version":1,"browser":"edge"}', '{"version":1,"browser":"firefox","x":1}', 'not json']) {
    fs.writeFileSync(path.join(dir, '.browser-transport.json'), bad, {mode: 0o600});
    assert.throws(() => readProfileBrowser(dir), /invalid or unsafe/); // never silently chrome
  }
});

test('installFirefox generates a schema-compatible Connection with a pinned moz origin', async () => {
  const root = tmp(); const b = bundle();
  await installFirefox(root, b);
  const c = readFirefoxConnection(root);
  assert.equal(c.version, 2);
  assert.match(c.token, /^[a-f0-9]{64}$/);
  assert.ok(Number.isInteger(c.port) && c.port >= 1024 && c.port <= 65535);
  assert.equal(c.extensionDirectory, 'extension');
  assert.equal(c.extensionId, deriveId(c.publicKey)); // Chrome-shaped id from a NEW Firefox RSA key
  assert.match(c.origin, /^moz-extension:\/\/[0-9a-f-]{36}$/);
  const uuid = c.origin.slice('moz-extension://'.length);
  // Staged MV2 bundle: config first, gecko id pinned, no Chrome key, token+port wired.
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'extension', 'manifest.json'), 'utf8'));
  assert.equal(manifest.manifest_version, 2);
  assert.deepEqual(manifest.background.scripts, ['config.js', 'worker.js']);
  assert.equal(manifest.browser_specific_settings.gecko.id, GECKO_ID);
  assert.equal(manifest.browser_specific_settings.gecko.strict_min_version, '155.0'); // documentId targeting needs >=155
  assert.equal(manifest.key, undefined);
  const config = fs.readFileSync(path.join(root, 'extension', 'config.js'), 'utf8');
  assert.ok(config.includes(c.token) && config.includes('127.0.0.1:' + c.port));
  // Origin-pinning pref present in the managed profile.
  const prefs = fs.readFileSync(path.join(root, 'profile', 'user.js'), 'utf8');
  assert.ok(prefs.includes('extensions.webextensions.uuids') && prefs.includes(uuid) && prefs.includes(GECKO_ID));
  assert.equal(fs.statSync(path.join(root, 'connection.json')).mode & 0o777, 0o600);
});

test('installFirefox is idempotent: identity/origin stable across reinstall', async () => {
  const root = tmp(); const b = bundle();
  await installFirefox(root, b); const first = readFirefoxConnection(root);
  await installFirefox(root, b); const second = readFirefoxConnection(root);
  assert.deepEqual(second, first);
});

test('tampered connection state fails closed', async () => {
  const root = tmp(); await installFirefox(root, bundle());
  const raw = JSON.parse(fs.readFileSync(path.join(root, 'connection.json'), 'utf8'));
  raw.extensionId = 'a'.repeat(32); // no longer matches publicKey
  fs.writeFileSync(path.join(root, 'connection.json'), JSON.stringify(raw), {mode: 0o600});
  assert.throws(() => readFirefoxConnection(root), /invalid or unsafe/);
});

test('state refuses to live inside a Git checkout', async () => {
  const root = path.join(tmp(), 'repo', 'firefox'); fs.mkdirSync(path.join(tmp(), 'x'), {recursive: true});
  fs.mkdirSync(path.dirname(root), {recursive: true}); fs.mkdirSync(path.join(path.dirname(root), '.git'), {recursive: true});
  await assert.rejects(() => installFirefox(root, bundle()), /outside Git/);
});

test('ensureFirefox reads binaries only from validated runtime.json (no env, no download)', async () => {
  const root = tmp(); await installFirefox(root, bundle());
  // Env must never select executables (signed-worker safety).
  process.env.FLIGHT_FIREFOX_BIN = '/bin/sh'; process.env.FLIGHT_WEB_EXT = '/bin/sh';
  try { await assert.rejects(() => ensureFirefox(root), /setup on this device first/); } // no runtime.json
  finally { delete process.env.FLIGHT_FIREFOX_BIN; delete process.env.FLIGHT_WEB_EXT; }
  // Malformed / non-absolute / missing paths fail closed.
  fs.writeFileSync(path.join(root, 'runtime.json'), JSON.stringify({firefox: 'relative/ff', webext: '/bin/sh'}), {mode: 0o600});
  await assert.rejects(() => ensureFirefox(root), /invalid or unsafe/);
  fs.writeFileSync(path.join(root, 'runtime.json'), JSON.stringify({firefox: '/no/such/ff', webext: '/bin/sh'}), {mode: 0o600});
  await assert.rejects(() => ensureFirefox(root), /invalid or unsafe/);
});

// Routine update of an installed managed Firefox (A1 Firefox delivery): code files only.
test('updateFirefoxExtension replaces only the code and keeps connection, preferences and config', async () => {
  const root = tmp(); await installFirefox(root, bundle());
  const prefsFile = path.join(root, 'profile', 'user.js');
  fs.appendFileSync(prefsFile, 'user_pref("fixture.extra.one", true);\nuser_pref("fixture.extra.two", 2);\n');
  const read = (...p: string[]) => fs.readFileSync(path.join(root, ...p));
  const before = {connection: read('connection.json'), prefs: read('profile', 'user.js'), config: read('extension', 'config.js')};
  const connection = readFirefoxConnection(root);
  const next = bundle(); fs.writeFileSync(path.join(next, 'worker.js'), 'self.BRIDGE; // newer build\n');
  assert.equal(updateFirefoxExtension(root, next), 'updated');
  assert.deepEqual(read('extension', 'worker.js'), fs.readFileSync(path.join(next, 'worker.js')));
  assert.deepEqual(read('connection.json'), before.connection);
  assert.deepEqual(read('profile', 'user.js'), before.prefs);
  assert.deepEqual(read('extension', 'config.js'), before.config);
  assert.deepEqual(readFirefoxConnection(root), connection);
  assert.equal(fs.statSync(path.join(root, 'extension', 'worker.js')).mode & 0o777, 0o600);
});

test('updateFirefoxExtension with the same bundle rewrites nothing and sets no restart mark', async () => {
  const root = tmp(); await installFirefox(root, bundle());
  const next = bundle(); fs.writeFileSync(path.join(next, 'worker.js'), 'self.BRIDGE; // newer build\n');
  assert.equal(updateFirefoxExtension(root, next), 'updated');
  const lock = path.join(root, 'runtime.lock');
  fs.writeFileSync(lock, JSON.stringify({pid: 100, startedAt: 1, mode: 'headless'}) + '\n', {mode: 0o600});
  const files = ['extension/worker.js', 'extension/config.js', 'extension/manifest.json', 'connection.json', 'profile/user.js', 'runtime.lock'];
  const stamp = () => files.map(f => { const s = fs.statSync(path.join(root, f)); return [f, s.ino, s.mtimeMs]; });
  const before = stamp();
  assert.equal(updateFirefoxExtension(root, next), 'unchanged');
  assert.deepEqual(stamp(), before);
  assert.equal(JSON.parse(fs.readFileSync(lock, 'utf8')).mode, 'headless');
});

test('updateFirefoxExtension without an installed Firefox does nothing and creates nothing', () => {
  const parent = tmp(), missing = path.join(parent, 'firefox-browser');
  assert.equal(updateFirefoxExtension(missing, bundle()), 'absent');
  assert.equal(fs.existsSync(missing), false);
  const empty = path.join(parent, 'empty'); fs.mkdirSync(empty, {mode: 0o700});
  assert.equal(updateFirefoxExtension(empty, path.join(parent, 'no-build')), 'absent');
  assert.deepEqual(fs.readdirSync(empty), []);
});
