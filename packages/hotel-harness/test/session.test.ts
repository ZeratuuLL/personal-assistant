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
test('a profile name joins its segments with single dots only, within the same 32 characters', () => {
  for (const profile of ['lifeng.wei', 'a.b-c_d.9', 'a'.repeat(15) + '.' + 'b'.repeat(16)]) validate('ihg', profile);
  for (const profile of ['.', '..', '.x', 'x.', 'a..b', 'a./b', 'lifeng.wei\n', 'a.b\u0000', 'a'.repeat(16) + '.' + 'b'.repeat(16)]) {
    assert.throws(() => validate('ihg', profile), {code: 'INVALID_INPUT'}, JSON.stringify(profile));
    // The shared `hotels` namespace has its own check and refuses the same names.
    assert.throws(() => new Sessions('/unused').bridgeRoot(profile), {code: 'INVALID_INPUT'}, JSON.stringify(profile));
  }
});
test('private profile persists, detects wrong identity, and serializes access', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hotel-test-'));
  try {
    const store = new Sessions(root);
    const directory = store.ensure('ihg', 'personal');
    assert.equal(fs.statSync(directory).mode & 0o777, 0o700);
    assert.deepEqual(new Sessions(root).list('ihg'), ['personal']);
    assert.equal(store.ensure('ihg', 'lifeng.wei'), path.join(root, 'ihg', 'lifeng.wei'));
    assert.equal(store.bridgeRoot('lifeng.wei'), path.join(root, 'hotels', 'lifeng.wei', '.hotel-browser-bridge'));
    assert.deepEqual(store.list('ihg'), ['lifeng.wei', 'personal']);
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
