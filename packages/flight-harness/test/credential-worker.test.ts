import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {validCredential} from '../../credential-worker/src/recovery.js';

const credential = {username:'fixture-identifier', password:'fixture-password-canary'};
test('worker validates its private input without exposing malformed data', async () => {
  assert.equal(validCredential(credential), true);
  assert.equal(validCredential({...credential, destination:'https://example.com'}), false);
  assert.equal(validCredential({username:'',password:'fixture'}), false);
  const entry = path.resolve('packages/credential-worker/src/entry.ts');
  const child = spawn(process.execPath,['--import','tsx',entry,'alaska','fixture'],{stdio:['pipe','pipe','pipe']});
  let stdout='',stderr='';
  child.stdout.on('data', c => stdout+=c);
  child.stderr.on('data', c => stderr+=c);
  const exited=once(child,'exit');
  child.stdin.end('NOT_JSON_fixture-password-canary');
  const [code]=await exited;
  assert.equal(code,1);
  assert.equal(stdout,'failed\n');
  assert.equal(stderr,'');
});
