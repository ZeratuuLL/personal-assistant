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
const helperModule = new URL('../src/credential-helper.ts', import.meta.url).href;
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
  const executable = path.join(support, 'PersonalAssistantHelper.app', 'Contents', 'MacOS', 'PersonalAssistantHelper');
  const script = path.join(home, 'synthetic-helper.cjs');
  const log = path.join(home, 'helper-calls.jsonl');
  fs.mkdirSync(path.dirname(executable), {recursive:true});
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
    calls:():Invocation[] => fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line) as Invocation) : [],
    diagnostic:(stdout:string):{code?:string; status:string} => {
      const file = /^Authorization diagnostics: (.+)$/m.exec(stdout)?.[1];
      assert.ok(file, 'The authorization command must report its diagnostic path');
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
const authorize = (source='delta') => [cli, 'auth', 'authorize', '--source', source, '--profile', profile];
const invokeScript = (body:string) => ['--input-type=module', '-e', `import {callCredentialHelper} from ${JSON.stringify(helperModule)};\n${body}`];
const expectedCalls = (source='delta') => [['authorize', source, profile], ['status', source, profile, '--verify-access']];

test('one-process authorization does not report reusable access when the next helper is denied', async t => {
  const fake = fixture(t, [enrolled, {output:'access-denied\n', exit:1}]);
  const result = await fake.run(authorize());
  assert.equal(result.exit, exitCodes.KEYCHAIN_ACCESS_DENIED, result.stderr);
  assert.equal(fake.diagnostic(result.stdout).code, 'KEYCHAIN_ACCESS_DENIED');
  assert.match(result.stderr, /request normal macOS authorization/);
  assert.doesNotMatch(result.stdout, /access .*is verified/i);
  assert.match(result.stdout, /If the OS offers Always Allow/);
  const calls = fake.calls();
  assert.deepEqual(calls.map(call => call.argv), expectedCalls());
  assert.equal(new Set(calls.map(call => call.pid)).size, 2, 'Verification must run in a fresh helper process');
});

for (const source of ['alaska', 'delta', 'united']) test(`${source} authorization reports background access only after both helper processes succeed`, async t => {
  const fake = fixture(t, [enrolled, enrolled]);
  const result = await fake.run(authorize(source));
  assert.equal(result.exit, 0, result.stderr);
  assert.equal(result.stderr, '');
  assert.match(result.stdout, /Background helper access to the enrolled Keychain credential is verified/);
  assert.match(result.stdout, /Provider login has not been checked/);
  assert.equal(fake.diagnostic(result.stdout).status, 'complete');
  assert.deepEqual(fake.calls().map(call => call.argv), expectedCalls(source));
  assert.equal(new Set(fake.calls().map(call => call.pid)).size, 2);
});

const failures = [
  ['access-denied', 'KEYCHAIN_ACCESS_DENIED'], ['vault-locked', 'KEYCHAIN_LOCKED'], ['cancelled', 'LOGIN_CANCELLED'],
  ['not-enrolled', 'KEYCHAIN_SETUP_REQUIRED'], ['helper-invalid', 'KEYCHAIN_SETUP_REQUIRED'], ['invalid-input', 'INVALID_INPUT'],
  ['unsupported', 'KEYCHAIN_RECOVERY_UNAVAILABLE'], ['profile-busy', 'PROFILE_BUSY'], ['credential-rejected', 'CREDENTIAL_REJECTED'],
  ['unknown-page', 'SITE_CHANGED'], ['network-error', 'NETWORK_ERROR'], ['failed', 'UNEXPECTED_RESPONSE'],
  ['verification-required', 'UNEXPECTED_RESPONSE'],
] as const;
for (const phase of ['authorization', 'verification']) for (const [response, code] of failures) {
  test(`${phase} preserves ${response} without retries or enrollment`, async t => {
    const failure = {output:response + '\n', exit:1};
    const fake = fixture(t, phase === 'authorization' ? [failure] : [enrolled, failure]);
    const result = await fake.run(authorize());
    assert.equal(result.exit, exitCodes[code], result.stderr);
    assert.equal(fake.diagnostic(result.stdout).code, code);
    assert.doesNotMatch(result.stdout, /access .*is verified/i);
    assert.deepEqual(fake.calls().map(call => call.argv), expectedCalls().slice(0, phase === 'authorization' ? 1 : 2));
  });
}

for (const phase of ['authorization', 'verification']) test(`${phase} rejects malformed or unsuccessful success output`, async t => {
  for (const invalid of [{output:'enrolled\n', exit:1}, {output:'enrolled\nSYNTHETIC_PRIVATE_DETAIL\n', exit:0}, {output:'authenticated\n', exit:0}]) {
    const fake = fixture(t, phase === 'authorization' ? [invalid] : [enrolled, invalid]);
    const result = await fake.run(authorize());
    assert.equal(result.exit, exitCodes.UNEXPECTED_RESPONSE, result.stderr);
    assert.doesNotMatch(result.stdout + result.stderr, /access .*is verified|SYNTHETIC_PRIVATE_DETAIL/i);
    assert.deepEqual(fake.calls().map(call => call.argv), expectedCalls().slice(0, phase === 'authorization' ? 1 : 2));
  }
});

test('verifyAccess validates operation and boolean input before any helper launch', async t => {
  const fake = fixture(t, []);
  const result = await fake.run(invokeScript(`
const cases = [
  ...['authorize', 'enroll', 'recover'].flatMap(operation => [true, false].map(verifyAccess => ({operation, options:{verifyAccess}}))),
  ...['true', 1, null, [], {}].map(verifyAccess => ({operation:'status', options:{verifyAccess}})),
  {operation:'status', options:{verifyAccess:true, route:{browser:'firefox', humanPolicy:'after-password'}}},
];
const results = [];
for (const {operation, options} of cases) {
  try { await callCredentialHelper(operation, 'delta', ${JSON.stringify(profile)}, undefined, undefined, options); results.push('unexpected success'); }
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
    ...['alaska', 'delta', 'united'].map(source => ({operation:'recover', source, options:{}, args:[]})),
    ...[{source:'delta', browser:'firefox'}, {source:'delta', browser:'chrome'}, {source:'united', browser:'chrome'}]
      .flatMap(({source, browser}) => ['allow', 'after-password'].map(humanPolicy => ({
        operation:'recover', source, options:{route:{browser, humanPolicy}}, args:['--browser', browser, '--human-policy', humanPolicy],
      }))),
  ];
  const fake = fixture(t, invocations.map(({operation}) => ({output:operation === 'status' ? 'enrolled\n' : 'authenticated\n', exit:0})));
  const result = await fake.run(invokeScript(`
const results = [];
for (const {operation, source, options} of ${JSON.stringify(invocations)}) {
  results.push(await callCredentialHelper(operation, source, ${JSON.stringify(profile)}, undefined, undefined, options));
}
console.log(JSON.stringify(results));
`));
  assert.equal(result.exit, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), invocations.map(({operation}) => operation === 'status' ? 'enrolled' : 'authenticated'));
  assert.deepEqual(fake.calls().map(call => call.argv), invocations.map(({operation, source, args}) => [operation, source, profile, ...args]));
});
