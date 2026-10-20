import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {Sessions, validate} from '../src/session.js';

test('source and identity must be explicit and cannot escape the profile directory', () => {
  for (const [source, profile] of [[undefined, 'personal'], ['ihg', undefined], ['alaska', 'personal'], ['ihg', '../other']]) {
    assert.throws(() => validate(source, profile));
  }
});
test('private profile persists, detects wrong identity, and serializes access', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hotel-test-'));
  try {
    const store = new Sessions(root);
    const directory = store.ensure('ihg', 'personal');
    assert.equal(fs.statSync(directory).mode & 0o777, 0o700);
    assert.deepEqual(new Sessions(root).list('ihg'), ['personal']);
    await store.locked('ihg', 'personal', async () => {
      await assert.rejects(store.locked('ihg', 'personal', async () => {}), /already in use/);
    });
    await assert.rejects(store.locked('ihg', 'personal', async () => {throw Error('work failed');}));
    await store.locked('ihg', 'personal', async () => {});
    fs.writeFileSync(path.join(directory, '.harness-profile.json'), JSON.stringify({version:1,source:'ihg',profile:'different'}));
    assert.throws(() => store.ensure('ihg', 'personal'), /does not match the requested source/);
  } finally {fs.rmSync(root, {recursive:true, force:true});}
});
test('symlink profiles cannot redirect browser state', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hotel-test-'));
  try {
    fs.mkdirSync(path.join(root, 'ihg'));
    fs.symlinkSync(os.tmpdir(), path.join(root, 'ihg', 'personal'));
    assert.throws(() => new Sessions(root).ensure('ihg', 'personal'), /does not match the requested source/);
  } finally {fs.rmSync(root, {recursive:true, force:true});}
});
