import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {ProfileStore} from '../src/profile.js';
import {migrateProfile} from '../src/profile-migration.js';
import {projectRoot, profilesDir} from '../src/config.js';

test('a killed owner releases the OS lock without deleting any lock file', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'flight-crash-'));
  const store = new ProfileStore(root);
  store.create('united', 'fixture');
  const script = `import {ProfileStore} from ${JSON.stringify(new URL('../src/profile.ts', import.meta.url).href)};
    await new ProfileStore(${JSON.stringify(root)}).withLock('united','fixture', async () => {
      console.log('HELD'); await new Promise(() => {});
    });`;
  const child = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script],
    {cwd: projectRoot, stdio: ['ignore', 'pipe', 'ignore']});
  const ended = once(child, 'exit');
  try {
    const [chunk] = await once(child.stdout, 'data');
    assert.match(String(chunk), /HELD/);
    const lock = path.join(root, '.locks/united/fixture.lock');
    assert.equal(JSON.parse(fs.readFileSync(lock, 'utf8')).ownerPid, child.pid);
    await assert.rejects(store.withLock('united', 'fixture', async () => {}), {code: 'PROFILE_BUSY'});
    child.kill('SIGKILL');
    await ended;
    const deadline = Date.now() + 5000;
    while (true) {
      try { await store.withLock('united', 'fixture', async () => {}); break; }
      catch (error) {
        if ((error as {code?: string}).code !== 'PROFILE_BUSY' || Date.now() > deadline) throw error;
        await new Promise(resolve => setTimeout(resolve, 50));
      }
    }
    assert.equal(fs.existsSync(lock), true);
    assert.equal(fs.statSync(lock).mode & 0o777, 0o600);
  } finally { child.kill('SIGKILL'); await ended; fs.rmSync(root, {recursive: true, force: true}); }
});

test('migration preserves the original, rejects live profiles and never overwrites a destination', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'flight-migration-'));
  const old = new ProfileStore(path.join(root, 'checkout/.data/browser-profiles'));
  const device = new ProfileStore(path.join(root, 'device'));
  old.create('united', 'fixture');
  const original = old.directory('united', 'fixture');
  fs.writeFileSync(path.join(original, 'fixture-state'), 'retained');
  try {
    fs.symlinkSync('fixture-host-123', path.join(original, 'SingletonLock'));
    await assert.rejects(migrateProfile('united', 'fixture', old.root, device), {code: 'PROFILE_BUSY'});
    fs.unlinkSync(path.join(original, 'SingletonLock'));
    await migrateProfile('united', 'fixture', old.root, device);
    assert.equal(fs.readFileSync(path.join(original, 'fixture-state'), 'utf8'), 'retained');
    assert.equal(fs.readFileSync(path.join(device.require('united', 'fixture'), 'fixture-state'), 'utf8'), 'retained');
    await assert.rejects(migrateProfile('united', 'fixture', old.root, device), {code: 'PROFILE_ALREADY_EXISTS'});
    fs.rmSync(path.join(root, 'checkout'), {recursive: true});
    assert.equal(device.binding('united', 'fixture').source, 'united');
    assert.equal(fs.existsSync(path.join(device.directory('united', 'fixture'), '.harness-lock')), false);
    assert.equal(profilesDir.startsWith(projectRoot + path.sep), false);
  } finally { fs.rmSync(root, {recursive: true, force: true}); }
});

test('legacy unowned markers and symlink lock files are not blindly reclaimed', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'flight-lock-safety-'));
  const store = new ProfileStore(root);
  store.create('alaska', 'fixture');
  try {
    const marker = path.join(store.directory('alaska', 'fixture'), '.harness-lock');
    fs.mkdirSync(marker);
    await assert.rejects(store.withLock('alaska', 'fixture', async () => {}), {code: 'PROFILE_BUSY'});
    fs.rmdirSync(marker);
    const lock = path.join(root, '.locks/alaska/fixture.lock');
    fs.unlinkSync(lock);
    const sentinel = path.join(root, 'sentinel');
    fs.writeFileSync(sentinel, 'untouched');
    fs.symlinkSync(sentinel, lock);
    await assert.rejects(store.withLock('alaska', 'fixture', async () => {}), {code: 'UNEXPECTED_RESPONSE'});
    assert.equal(fs.readFileSync(sentinel, 'utf8'), 'untouched');
  } finally { fs.rmSync(root, {recursive: true, force: true}); }
});
