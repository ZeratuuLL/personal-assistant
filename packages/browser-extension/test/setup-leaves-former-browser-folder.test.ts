// `browser setup` is Chrome-only. A former firefox-browser folder beside the state
// folder (Firefox-era data) is left exactly as it is. HOME is replaced first; every
// root is a temporary directory outside Git; the built bundle is a fixture.
import './fixtures/legacy-install/isolated-home.js';
import test, {type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {main} from '../src/cli.js';

function snapshot(root: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, {withFileTypes: true})) {
      const full = path.join(dir, entry.name), rel = path.relative(root, full);
      const stat = fs.lstatSync(full);
      out[rel] = `${stat.mode}:${stat.mtimeMs}:${entry.isDirectory() ? 'dir' : fs.readFileSync(full, 'base64')}`;
      if (entry.isDirectory()) walk(full);
    }
  };
  walk(root);
  return out;
}

test('setup updates only the Chrome copy and leaves a former firefox-browser folder byte-identical', async (t: TestContext) => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'chrome-setup-'));
  t.after(() => fs.rmSync(parent, {recursive: true, force: true}));
  const bundle = path.join(parent, 'repository', 'dist', 'browser-extension');
  fs.mkdirSync(bundle, {recursive: true});
  fs.writeFileSync(path.join(bundle, 'worker.js'), '// chrome fixture\n');
  fs.writeFileSync(path.join(bundle, 'manifest.json'), JSON.stringify({manifest_version: 3, name: 'Personal Assistant — Browser', version: '0.4.0'}));
  for (const name of ['reload.html', 'reload.js']) fs.writeFileSync(path.join(bundle, name), '// ' + name + '\n');
  const former = path.join(parent, 'firefox-browser');
  fs.mkdirSync(path.join(former, 'extension'), {recursive: true, mode: 0o700});
  fs.mkdirSync(path.join(former, 'profile'), {recursive: true, mode: 0o700});
  fs.writeFileSync(path.join(former, 'connection.json'), '{"version":2}\n', {mode: 0o600});
  fs.writeFileSync(path.join(former, 'extension', 'worker.js'), '// former code\n', {mode: 0o600});
  fs.writeFileSync(path.join(former, 'profile', 'user.js'), 'user_pref("fixture", true);\n', {mode: 0o600});
  const before = snapshot(former);
  const lines: string[] = [];
  for (let run = 0; run < 2; run++) {
    const log = t.mock.method(console, 'log', (...args: unknown[]) => { lines.push(...String(args.join(' ')).split('\n')); });
    const error = t.mock.method(console, 'error', (...args: unknown[]) => { lines.push('ERROR ' + args.join(' ')); });
    try { assert.equal(await main(['setup', '--state-dir', path.join(parent, 'browser-bridge')], {repository: () => path.join(parent, 'repository')}), 0); }
    finally { log.mock.restore(); error.mock.restore(); }
  }
  assert.ok(lines.includes('Browser extension: prepared.'), lines.join('\n'));
  assert.ok(lines.includes('Browser extension: already prepared; connection identity preserved.'), lines.join('\n'));
  assert.equal(lines.some(line => /firefox/i.test(line)), false);
  assert.deepEqual(snapshot(former), before);
});
