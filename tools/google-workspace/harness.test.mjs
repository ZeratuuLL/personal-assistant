import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, mkdirSync, copyFileSync, writeFileSync, readFileSync, rmSync, symlinkSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { ensureReady, scopes, configurationDirectory } from './harness.mjs';

const saved = {
  auth_method: 'oauth2', client_config_exists: true,
  encryption_valid: true, has_refresh_token: true, scopes,
};

test('Google configuration overrides cannot store credentials inside linked or symlinked checkouts', t => {
  const root=mkdtempSync(join(tmpdir(),'gws-device-path-'));
  const original=process.env.GOOGLE_WORKSPACE_CLI_CONFIG_DIR;
  t.after(()=>{
    if(original===undefined)delete process.env.GOOGLE_WORKSPACE_CLI_CONFIG_DIR;
    else process.env.GOOGLE_WORKSPACE_CLI_CONFIG_DIR=original;
    rmSync(root,{recursive:true,force:true});
  });
  const checkout=join(root,'checkout');mkdirSync(checkout);writeFileSync(join(checkout,'.git'),'gitdir: fixture');
  const link=join(root,'linked');symlinkSync(checkout,link);
  for(const target of [join(checkout,'private'),join(link,'private'),'relative-state']){
    process.env.GOOGLE_WORKSPACE_CLI_CONFIG_DIR=target;
    assert.throws(configurationDirectory,/GOOGLE_DEVICE_STORAGE/);
  }
  process.env.GOOGLE_WORKSPACE_CLI_CONFIG_DIR=join(root,'device','gws');
  assert.equal(configurationDirectory(),join(root,'device','gws'));
});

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
    run: (args, env = process.env) => spawnSync(process.execPath, [join(root, 'harness.mjs'), ...args], { encoding: 'utf8', env }),
    calls: () => existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line)) : [],
  };
}

test('unsafe config override blocks the actual launcher before any provider call', t => {
  const f=fixture(t);
  const checkout=mkdtempSync(join(tmpdir(),'gws-unsafe-checkout-'));
  t.after(()=>rmSync(checkout,{recursive:true,force:true}));
  writeFileSync(join(checkout,'.git'),'gitdir: fixture');
  const result=f.run(['auth','status'],{...process.env,GOOGLE_WORKSPACE_CLI_CONFIG_DIR:join(checkout,'saved')});
  assert.equal(result.status,1);
  assert.match(result.stderr,/GOOGLE_DEVICE_STORAGE/);
  assert.deepEqual(f.calls(),[]);
});

test('resolved home bounds the checkout guard while nested and outside repositories remain blocked', t => {
  const root = mkdtempSync(join(tmpdir(), 'gws-home-boundary-'));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  const home = join(root, 'home');
  mkdirSync(home);
  mkdirSync(join(home, '.git'));
  // Neither a dotfiles checkout nor a repository above home disqualifies a
  // device directory. The same ancestor outside home must still be rejected.
  mkdirSync(join(root, '.git'));
  const homeLink = join(root, 'home-link');
  symlinkSync(home, homeLink);
  const project = join(home, 'project');
  mkdirSync(project);
  writeFileSync(join(project, '.git'), 'gitdir: fixture');
  const projectLink = join(home, 'project-link');
  symlinkSync(project, projectLink);
  const outsideLink = join(home, 'outside-link');
  symlinkSync(root, outsideLink);

  for (const homePath of [home, homeLink]) {
    for (const target of [join(home, '.config', 'gws'), join(homeLink, '.config', 'gws')]) {
      const f = fixture(t);
      const result = f.run(['auth', 'status'], {...process.env, HOME: homePath, GOOGLE_WORKSPACE_CLI_CONFIG_DIR: target});
      assert.equal(result.status, 0, result.stderr);
      assert.deepEqual(f.calls(), [['auth', 'status']]);
    }
    for (const target of [join(project, 'gws'), join(projectLink, 'gws'), join(root, 'outside', 'gws'), join(outsideLink, 'gws')]) {
      const f = fixture(t);
      const result = f.run(['auth', 'status'], {...process.env, HOME: homePath, GOOGLE_WORKSPACE_CLI_CONFIG_DIR: target});
      assert.equal(result.status, 1, result.stderr);
      assert.match(result.stderr, /GOOGLE_DEVICE_STORAGE/);
      assert.deepEqual(f.calls(), []);
    }
  }
});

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
