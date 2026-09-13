import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {recordAuthObservation} from '../src/auth-observations.js';

test('auth observations retain distinct outcomes and reject redirected log writes', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'flight-observations-'));
  try {
    for (const result of ['authenticated', 'NETWORK_ERROR', 'AUTH_INTERACTION_REQUIRED'] as const)
      assert.equal(recordAuthObservation('united', 'fixture', 'auth-check', result, root), true);
    const file = path.join(root, '.auth-observations.jsonl');
    const rows = fs.readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line));
    assert.deepEqual(rows.map(row => row.result), ['authenticated', 'NETWORK_ERROR', 'AUTH_INTERACTION_REQUIRED']);
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    assert.deepEqual(Object.keys(rows[0]).sort(), ['at', 'operation', 'profile', 'result', 'source']);
    fs.unlinkSync(file);
    const sentinel = path.join(root, 'sentinel');
    fs.writeFileSync(sentinel, 'untouched');
    fs.symlinkSync(sentinel, file);
    assert.equal(recordAuthObservation('united', 'fixture', 'auth-check', 'authenticated', root), false);
    assert.equal(fs.readFileSync(sentinel, 'utf8'), 'untouched');
  } finally { fs.rmSync(root, {recursive: true, force: true}); }
});
