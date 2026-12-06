import './isolated-home.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {randomBytes} from 'node:crypto';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {projectRoot} from '../src/config.js';

test('a killed process leaves its last complete diagnostic checkpoint on disk', async () => {
  const root = path.join(projectRoot, '.dev', 'flight-diagnostics-tests', 'checkpoint-' + randomBytes(4).toString('hex'));
  fs.mkdirSync(root, {recursive: true});
  const script = `import {withDiagnostics, startDiagnosticLog, diagnosticStep} from ${JSON.stringify(new URL('../src/diagnostics.ts', import.meta.url).href)};
    await withDiagnostics(async () => {
      const logPath = startDiagnosticLog({source:'united',profile:'fixture',operation:'auth-login'}, ${JSON.stringify(root)});
      diagnosticStep('network-http-428');
      console.log(logPath);
      setInterval(() => {}, 1000);
      await new Promise(() => {});
    });`;
  const child = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script],
    {cwd: projectRoot, stdio: ['ignore', 'pipe', 'ignore']});
  const stopped = once(child, 'exit');
  try {
    const [data] = await once(child.stdout, 'data');
    const file = String(data).trim();
    child.kill('SIGKILL');
    await stopped;
    const log = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(log.status, 'running', 'A checkpoint must not invent a completion outcome');
    assert.deepEqual(log.events.map((e: {step: string}) => e.step), ['network-http-428']);
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  } finally { child.kill('SIGKILL'); await stopped; fs.rmSync(root, {recursive: true, force: true}); }
});
