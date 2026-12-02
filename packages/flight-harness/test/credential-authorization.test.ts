import test, {type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {projectRoot} from '../src/config.js';
import {exitCodes} from '../src/errors.js';

const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url));
const accessorModule = new URL('../src/credential-accessor.ts', import.meta.url).href;
const profile = 'synthetic-authorization';
type Invocation = {pid:number; argv:string[]};
type Reply = {output:string; exit:number};
const enrolled:Reply = {output:'enrolled\n', exit:0};

// CLI/helper subprocesses resolve HOME and TMPDIR to this synthetic fixture. These
// fixtures exercise real process boundaries; they never use the installed helper,
// a Keychain item, a browser, a worker, or provider credentials.
function fixture(t:TestContext, replies:Reply[]) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'flight-authorization-'));
  t.after(() => fs.rmSync(home, {recursive:true, force:true}));
  const support = path.join(home, 'Library', 'Application Support', 'Personal Assistant');
  for (const source of ['alaska', 'delta', 'united']) {
    const directory = path.join(support, 'browser-profiles', source, profile);
    fs.mkdirSync(directory, {recursive:true});
    fs.writeFileSync(path.join(directory, '.harness-profile.json'), JSON.stringify({version:1, source, profile}));
  }
  // The installed worker declares that it recovers Alaska in the everyday Chrome.
  const workerManifest = path.join(support, 'PersonalAssistantWorker.app', 'Contents', 'Resources', 'worker', 'manifest.json');
  fs.mkdirSync(path.dirname(workerManifest), {recursive:true});
  fs.writeFileSync(workerManifest, JSON.stringify({sources:['alaska','delta','united'], flightAlaskaRecovery:'extension-v1'}));
  const executable = path.join(support, 'PersonalAssistantKeychainAccessor.app', 'Contents', 'MacOS', 'PersonalAssistantKeychainAccessor');
  const script = path.join(home, 'synthetic-helper.cjs');
  const log = path.join(home, 'helper-calls.jsonl');
  fs.mkdirSync(path.dirname(executable), {recursive:true});
  fs.writeFileSync(path.join(support, 'PersonalAssistantKeychainAccessor.app', 'Contents', 'Info.plist'), `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict><key>CFBundleIdentifier</key><string>com.personal-assistant.keychain-accessor</string><key>PAAccessorProtocolVersion</key><integer>4</integer></dict></plist>`);
  fs.writeFileSync(script, `const fs = require('node:fs');
const log = ${JSON.stringify(log)};
const replies = ${JSON.stringify(replies)};
const index = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\\n').length : 0;
fs.appendFileSync(log, JSON.stringify({pid:process.pid, argv:process.argv.slice(2)}) + '\\n');
const reply = replies[index] || {output:'invalid-input\\n', exit:2};
process.stdout.write(reply.output, () => { process.exitCode = reply.exit; });
`);
  const quote = (value:string) => "'" + value.replaceAll("'", "'\\''") + "'";
  fs.writeFileSync(executable, `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(script)} "$@"\n`, {mode:0o700});
  return {
    home,
    calls:():Invocation[] => fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line) as Invocation) : [],
    diagnostic:(stdout:string):{code?:string; status:string} => {
      const file = /^Credential migration diagnostics: (.+)$/m.exec(stdout)?.[1];
      assert.ok(file, 'The migration command must report its diagnostic path');
      assert.ok(file.startsWith(home + path.sep), 'Diagnostics must stay in the synthetic HOME');
      return JSON.parse(fs.readFileSync(file, 'utf8'));
    },
    run:(args:string[]) => new Promise<{stdout:string; stderr:string; exit:number|null}>((resolve, reject) => {
      const child = spawn(process.execPath, ['--import', 'tsx', ...args], {
        cwd:projectRoot, env:{...process.env, HOME:home, TMPDIR:home}, stdio:['ignore', 'pipe', 'pipe'], timeout:20_000, killSignal:'SIGKILL',
      });
      let stdout = '', stderr = '';
      child.stdout.on('data', chunk => { stdout += String(chunk); });
      child.stderr.on('data', chunk => { stderr += String(chunk); });
      child.once('error', reject);
      child.once('close', exit => resolve({stdout, stderr, exit}));
    }),
  };
}
const migrate = (source='delta') => [cli, 'auth', 'migrate', '--source', source, '--profile', profile];
const invokeScript = (body:string) => ['--input-type=module', '-e', `import {callCredentialAccessor} from ${JSON.stringify(accessorModule)};\n${body}`];
const expectedCalls = (source='delta') => [['migrate', source, profile]];

test('native migration does not report reusable access when fresh-process verification is incomplete', async t => {
  const fake = fixture(t, [{output:'authorization-incomplete\n', exit:21}]);
  const result = await fake.run(migrate());
  assert.equal(result.exit, exitCodes.KEYCHAIN_AUTHORIZATION_INCOMPLETE, result.stderr);
  assert.equal(fake.diagnostic(result.stdout).code, 'KEYCHAIN_AUTHORIZATION_INCOMPLETE');
  assert.doesNotMatch(result.stdout, /access .*is verified/i);
  const calls = fake.calls();
  assert.deepEqual(calls.map(call => call.argv), expectedCalls());
  assert.equal(new Set(calls.map(call => call.pid)).size, 1);
});

for (const source of ['alaska', 'delta', 'united']) test(`${source} migration reports success only after the accessor verifies fresh-process access`, async t => {
  const fake = fixture(t, [enrolled]);
  const result = await fake.run(migrate(source));
  assert.equal(result.exit, 0, result.stderr);
  assert.equal(result.stderr, '');
  assert.match(result.stdout, /shared Keychain credential is migrated and fresh-process access is verified/);
  assert.match(result.stdout, /Provider login has not been checked/);
  assert.equal(fake.diagnostic(result.stdout).status, 'complete');
  assert.deepEqual(fake.calls().map(call => call.argv), expectedCalls(source));
  assert.equal(new Set(fake.calls().map(call => call.pid)).size, 1);
});

const failures = [
  ['access-denied', 'KEYCHAIN_ACCESS_DENIED'], ['vault-locked', 'KEYCHAIN_LOCKED'], ['cancelled', 'LOGIN_CANCELLED'],
  ['not-enrolled', 'KEYCHAIN_SETUP_REQUIRED'], ['accessor-invalid', 'KEYCHAIN_SETUP_REQUIRED'], ['invalid-input', 'INVALID_INPUT'],
  ['unsupported', 'KEYCHAIN_RECOVERY_UNAVAILABLE'], ['profile-busy', 'PROFILE_BUSY'], ['credential-rejected', 'CREDENTIAL_REJECTED'],
  ['unknown-page', 'SITE_CHANGED'], ['network-error', 'NETWORK_ERROR'], ['failed', 'UNEXPECTED_RESPONSE'],
  ['verification-required', 'UNEXPECTED_RESPONSE'],
] as const;
for (const [response, code] of failures) {
  test(`migration preserves ${response} without retries or enrollment`, async t => {
    const failure = {output:response + '\n', exit:1};
    const fake = fixture(t, [failure]);
    const result = await fake.run(migrate());
    assert.equal(result.exit, exitCodes[code], result.stderr);
    assert.equal(fake.diagnostic(result.stdout).code, code);
    assert.doesNotMatch(result.stdout, /access .*is verified/i);
    assert.deepEqual(fake.calls().map(call => call.argv), expectedCalls());
  });
}

test('migration rejects malformed or unsuccessful success output', async t => {
  for (const invalid of [{output:'enrolled\n', exit:1}, {output:'enrolled\nSYNTHETIC_PRIVATE_DETAIL\n', exit:0}, {output:'authenticated\n', exit:0}]) {
    const fake = fixture(t, [invalid]);
    const result = await fake.run(migrate());
    assert.equal(result.exit, exitCodes.UNEXPECTED_RESPONSE, result.stderr);
    assert.doesNotMatch(result.stdout + result.stderr, /access .*is verified|SYNTHETIC_PRIVATE_DETAIL/i);
    assert.deepEqual(fake.calls().map(call => call.argv), expectedCalls());
  }
});

test('verifyAccess validates operation and boolean input before any helper launch', async t => {
  const fake = fixture(t, []);
  const result = await fake.run(invokeScript(`
const cases = [
  ...['migrate', 'enroll', 'recover'].flatMap(operation => [true, false].map(verifyAccess => ({operation, options:{verifyAccess}}))),
  ...['true', 1, null, [], {}].map(verifyAccess => ({operation:'status', options:{verifyAccess}})),
  {operation:'status', options:{verifyAccess:true, route:{browser:'chrome', humanPolicy:'allow'}}},
];
const results = [];
for (const {operation, options} of cases) {
  try { await callCredentialAccessor(operation, 'delta', ${JSON.stringify(profile)}, undefined, undefined, options); results.push('unexpected success'); }
  catch (error) { results.push(error.code); }
}
console.log(JSON.stringify(results));
`));
  assert.equal(result.exit, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), Array(12).fill('INVALID_INPUT'));
  assert.deepEqual(fake.calls(), []);
});

test('ordinary status and recovery keep their exact helper arguments', async t => {
  const invocations = [
    {operation:'status', source:'delta', options:{}, args:[]},
    {operation:'status', source:'delta', options:{verifyAccess:false}, args:[]},
    ...['delta', 'united'].map(source => ({operation:'recover', source, options:{}, args:[]})),
    // Alaska's Chrome route is implied: no flag is sent, because the accessor accepts none for it.
    {operation:'recover', source:'alaska', options:{route:{browser:'chrome', humanPolicy:'allow'}}, args:[]},
    ...[{source:'delta', browser:'chrome'}, {source:'united', browser:'chrome'}]
      .flatMap(({source, browser}) => ['allow', 'after-password'].map(humanPolicy => ({
        operation:'recover', source, options:{route:{browser, humanPolicy}}, args:['--browser', browser, '--human-policy', humanPolicy],
      }))),
  ];
  const fake = fixture(t, invocations.map(({operation}) => ({output:operation === 'status' ? 'enrolled\n' : 'authenticated\n', exit:0})));
  const result = await fake.run(invokeScript(`
const results = [];
for (const {operation, source, options} of ${JSON.stringify(invocations)}) {
  results.push(await callCredentialAccessor(operation, source, ${JSON.stringify(profile)}, undefined, undefined, options));
}
console.log(JSON.stringify(results));
`));
  assert.equal(result.exit, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), invocations.map(({operation}) => operation === 'status' ? 'enrolled' : 'authenticated'));
  assert.deepEqual(fake.calls().map(call => call.argv), invocations.map(({operation, source, args}) => [operation, source, profile, ...args]));
});

test('an Alaska recovery is never sent without its route, or to a worker without the Chrome marker', async t => {
  const fake = fixture(t, []);
  const support = path.join(fake.home, 'Library', 'Application Support', 'Personal Assistant');
  const manifest = path.join(support, 'PersonalAssistantWorker.app', 'Contents', 'Resources', 'worker', 'manifest.json');
  const attempt = (options:unknown) => fake.run(invokeScript(`
try { await callCredentialAccessor('recover', 'alaska', ${JSON.stringify(profile)}, undefined, undefined, ${JSON.stringify(options)}); console.log('unexpected success'); }
catch (error) { console.log(error.code); }
`));
  const route = {browser:'chrome', humanPolicy:'allow'};
  assert.equal((await attempt({})).stdout.trim(), 'INVALID_INPUT');
  assert.equal((await attempt({route:{browser:'chrome', humanPolicy:'after-password'}})).stdout.trim(), 'INVALID_INPUT');
  fs.writeFileSync(manifest, JSON.stringify({sources:['alaska','delta','united']}));
  assert.equal((await attempt({route})).stdout.trim(), 'KEYCHAIN_SETUP_REQUIRED');
  fs.rmSync(manifest);
  assert.equal((await attempt({route})).stdout.trim(), 'KEYCHAIN_SETUP_REQUIRED');
  assert.deepEqual(fake.calls(), [], 'The accessor was never started');
});
