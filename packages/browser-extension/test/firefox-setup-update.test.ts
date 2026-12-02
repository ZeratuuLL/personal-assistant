// `browser setup` also updates an installed managed Firefox beside the state folder.
// HOME is replaced first; every root is a temporary directory outside Git, and the
// built bundles come from a fixture repository passed through main's test seam.
import './fixtures/legacy-install/isolated-home.js';
import test, {type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {main} from '../src/cli.js';
import {installFirefox, readFirefoxConnection} from '../src/firefox-runtime.js';

function fixtureRepository(parent: string, firefoxWorker = 'self.BRIDGE; // built\n'): string {
  const repository = path.join(parent, 'repository');
  const chrome = path.join(repository, 'dist', 'browser-extension'), firefox = path.join(repository, 'dist', 'firefox-extension');
  fs.mkdirSync(chrome, {recursive: true}); fs.mkdirSync(firefox, {recursive: true});
  fs.writeFileSync(path.join(chrome, 'worker.js'), '// chrome fixture\n');
  fs.writeFileSync(path.join(chrome, 'manifest.json'), JSON.stringify({manifest_version: 3, name: 'Personal Assistant — Browser', version: '0.4.0'}));
  for (const name of ['reload.html', 'reload.js']) fs.writeFileSync(path.join(chrome, name), '// ' + name + '\n');
  fs.writeFileSync(path.join(firefox, 'worker.js'), firefoxWorker);
  fs.writeFileSync(path.join(firefox, 'manifest.json'), JSON.stringify({manifest_version: 3, name: 'Personal Assistant — Browser', version: '0.4.0'}));
  return repository;
}
async function setup(t: TestContext, stateDir: string, repository: string): Promise<{code: number; lines: string[]}> {
  const lines: string[] = [];
  const log = t.mock.method(console, 'log', (...args: unknown[]) => { lines.push(...String(args.join(' ')).split('\n')); });
  const error = t.mock.method(console, 'error', (...args: unknown[]) => { lines.push('ERROR ' + args.join(' ')); });
  try { return {code: await main(['setup', '--state-dir', stateDir], {repository: () => repository}), lines}; }
  finally { log.mock.restore(); error.mock.restore(); }
}
const chromeLines = (lines: string[]) => lines.filter(line => !line.startsWith('Extension folder: ') && !line.startsWith('Installation instructions: '));

test('setup with a sibling managed Firefox updates its code and reports it', async t => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-setup-'));
  t.after(() => fs.rmSync(parent, {recursive: true, force: true}));
  const firefoxRoot = path.join(parent, 'firefox-browser');
  const old = path.join(parent, 'old-build'); fs.mkdirSync(old);
  fs.writeFileSync(path.join(old, 'worker.js'), 'self.BRIDGE; // old\n');
  fs.writeFileSync(path.join(old, 'manifest.json'), JSON.stringify({manifest_version: 3, version: '0.3.0'}));
  await installFirefox(firefoxRoot, old);
  const connection = readFirefoxConnection(firefoxRoot), prefs = fs.readFileSync(path.join(firefoxRoot, 'profile', 'user.js'));
  const repository = fixtureRepository(parent);
  const first = await setup(t, path.join(parent, 'browser-bridge'), repository);
  assert.equal(first.code, 0, first.lines.join('\n'));
  assert.deepEqual(chromeLines(first.lines), [
    'Browser extension: prepared.',
    'Authentication unverified. Install separately on each device; do not copy connection state.',
    'Firefox extension: updated; the managed Firefox restarts with the next flight command that uses it.',
  ]);
  assert.deepEqual(fs.readFileSync(path.join(firefoxRoot, 'extension', 'worker.js')), fs.readFileSync(path.join(repository, 'dist', 'firefox-extension', 'worker.js')));
  assert.deepEqual(readFirefoxConnection(firefoxRoot), connection);
  assert.deepEqual(fs.readFileSync(path.join(firefoxRoot, 'profile', 'user.js')), prefs);
  const second = await setup(t, path.join(parent, 'browser-bridge'), repository);
  assert.equal(second.code, 0, second.lines.join('\n'));
  assert.deepEqual(chromeLines(second.lines), [
    'Browser extension: already prepared; connection identity preserved.',
    'Authentication unverified. Install separately on each device; do not copy connection state.',
    'Firefox extension: already current.',
  ]);
});

test('setup without a sibling managed Firefox prints exactly the Chrome output and creates no Firefox folder', async t => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-setup-'));
  t.after(() => fs.rmSync(parent, {recursive: true, force: true}));
  const repository = fixtureRepository(parent);
  fs.rmSync(path.join(repository, 'dist', 'firefox-extension'), {recursive: true});
  const result = await setup(t, path.join(parent, 'browser-bridge'), repository);
  assert.equal(result.code, 0, result.lines.join('\n'));
  assert.equal(result.lines.length, 4);
  assert.deepEqual(chromeLines(result.lines), [
    'Browser extension: prepared.',
    'Authentication unverified. Install separately on each device; do not copy connection state.',
  ]);
  assert.equal(fs.existsSync(path.join(parent, 'firefox-browser')), false);
});
