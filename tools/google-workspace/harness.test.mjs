import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, mkdirSync, copyFileSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { ensureReady, scopes } from './harness.mjs';

const saved = {
  auth_method: 'oauth2', client_config_exists: true,
  encryption_valid: true, has_refresh_token: true, scopes,
};

test('saved refresh token is reused even when the access token expired', async () => {
  await ensureReady({
    inspect: () => ({ ...saved, token_valid: false }),
    login: () => assert.fail('must not request consent'),
  });
});

test('missing consent starts login once and verifies the result', async () => {
  let logins = 0;
  await ensureReady({
    inspect: () => logins ? saved : { ...saved, has_refresh_token: false },
    login: () => { logins++; },
  });
  assert.equal(logins, 1);
});

test('incomplete consent stops after one attempt', async () => {
  let logins = 0;
  await assert.rejects(ensureReady({
    inspect: () => ({ ...saved, scopes: [] }),
    login: () => { logins++; },
  }), /GOOGLE_CONSENT_INCOMPLETE/);
  assert.equal(logins, 1);
});

for (const [name, status, error] of [
  ['Keychain restriction', { ...saved, encryption_valid: false }, /GOOGLE_KEYCHAIN_ACCESS/],
  ['missing client', { auth_method: 'none', client_config_exists: false }, /GOOGLE_CLIENT_REQUIRED/],
]) {
  test(`${name} provides guidance without starting consent`, async () => {
    await assert.rejects(ensureReady({
      inspect: () => status,
      login: () => assert.fail('must not request consent'),
    }), error);
  });
}

function fixture(t, status = saved, result = 0) {
  const root = mkdtempSync(join(tmpdir(), 'google-harness-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'node_modules/.bin'), { recursive: true });
  copyFileSync(new URL('./harness.mjs', import.meta.url), join(root, 'harness.mjs'));
  const log = join(root, 'calls.jsonl');
  writeFileSync(join(root, 'node_modules/.bin/gws'), `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + '\\n');
if (args[0] === 'auth' && args[1] === 'status') console.log(${JSON.stringify(JSON.stringify(status))});
else { console.log('operation-result'); process.exitCode = ${result}; }
`, { mode: 0o700 });
  return {
    run: args => spawnSync(process.execPath, [join(root, 'harness.mjs'), ...args], { encoding: 'utf8' }),
    calls: () => readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line)),
  };
}

test('ready launcher executes the original command exactly once with intact arguments', t => {
  const f = fixture(t);
  const args = ['gmail', 'users', 'messages', 'list', '--params', '{"q":"subject:hello $(echo unsafe)"}'];
  const result = f.run(args);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), 'operation-result');
  assert.deepEqual(f.calls(), [['auth', 'status'], args]);
});

test('missing setup blocks the requested operation', t => {
  const f = fixture(t, { auth_method: 'none', client_config_exists: false });
  const result = f.run(['calendar', 'events', 'insert']);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /GOOGLE_CLIENT_REQUIRED/);
  assert.deepEqual(f.calls(), [['auth', 'status']]);
});

test('failed invitation is not replayed or followed by automatic login', t => {
  const f = fixture(t, saved, 1);
  const args = ['calendar', 'events', 'insert'];
  const result = f.run(args);
  assert.equal(result.status, 1);
  assert.deepEqual(f.calls(), [['auth', 'status'], args]);
});

test('help remains accessible without authorization', t => {
  const f = fixture(t, { auth_method: 'none' });
  assert.equal(f.run(['gmail', '--help']).status, 0);
  assert.deepEqual(f.calls(), [['gmail', '--help']]);
});
