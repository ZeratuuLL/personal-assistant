// `browser setup` is Chrome-only. A former firefox-browser folder beside the state
// folder (Firefox-era data) is left exactly as it is. Setup refuses state inside a
// Git checkout, so the scratch root is a uniquely named folder under the account's
// Personal Assistant directory (never a system temp directory). HOME points at that
// scratch root while the test runs, the CLI is loaded only after that, and every
// folder the test reads or writes lies inside it; it is removed afterwards.
import test, {type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {randomBytes} from 'node:crypto';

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
  const realHome = os.userInfo().homedir, previousHome = process.env.HOME;
  const parent = path.join(realHome, 'Library', 'Application Support', 'Personal Assistant', '.test-scratch', 'chrome-setup-' + process.pid + '-' + randomBytes(6).toString('hex'));
  fs.mkdirSync(parent, {recursive: true, mode: 0o700});
  t.after(() => {
    process.env.HOME = previousHome; fs.rmSync(parent, {recursive: true, force: true});
    try { fs.rmdirSync(path.dirname(parent)); } catch { /* other scratch folders remain */ }
  });
  process.env.HOME = parent;
  assert.equal(os.homedir(), parent);
  const {main} = await import('../src/cli.js');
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

test('a browser command writes its run log under the application folder, never the system temp folder', async (t: TestContext) => {
  const realHome = os.userInfo().homedir, previousHome = process.env.HOME;
  const parent = path.join(realHome, 'Library', 'Application Support', 'Personal Assistant', '.test-scratch', 'cli-log-' + process.pid + '-' + randomBytes(6).toString('hex'));
  fs.mkdirSync(parent, {recursive: true, mode: 0o700});
  t.after(() => {
    process.env.HOME = previousHome; fs.rmSync(parent, {recursive: true, force: true});
    try { fs.rmdirSync(path.dirname(parent)); } catch { /* other scratch folders remain */ }
  });
  process.env.HOME = parent;
  const {main} = await import('../src/cli.js');
  // Read-only listing of the temp folder: no new browser-extension run folder may appear.
  const tempRuns = () => fs.readdirSync(os.tmpdir()).filter(name => name.startsWith('browser-extension-')).sort();
  const tempBefore = tempRuns();
  const lines: string[] = [];
  const log = t.mock.method(console, 'log', () => {});
  const error = t.mock.method(console, 'error', (...args: unknown[]) => { lines.push(args.join(' ')); });
  // No built bundle in this repository: setup fails after its log starts, and says where the log is.
  let code: number;
  try { code = await main(['setup', '--state-dir', path.join(parent, 'browser-bridge')], {repository: () => path.join(parent, 'repository')}); }
  finally { log.mock.restore(); error.mock.restore(); }
  assert.equal(code, 1);
  const runs = path.join(parent, 'runs', 'browser-extension');
  const folders = fs.readdirSync(runs);
  assert.equal(folders.length, 1);
  const file = path.join(runs, folders[0]!, 'diagnostic.json');
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), {events: ['start', 'BRIDGE_BUILD_REQUIRED']});
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.equal(fs.statSync(path.join(runs, folders[0]!)).mode & 0o777, 0o700);
  assert.ok(lines.some(line => line.includes('Logs: ' + file)), lines.join('\n'));
  assert.deepEqual(tempRuns(), tempBefore);
});
