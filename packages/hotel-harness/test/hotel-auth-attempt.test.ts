import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {authAttemptName, createAuthAttemptState} from '../../hotel-state/src/auth-attempt.js';

const invalid = /HOTEL_BROWSER_STATE_INVALID/;
const state = createAuthAttemptState(code => Object.assign(new Error(code), {code}));
const directory = () => fs.mkdtempSync(path.join(os.tmpdir(), 'hotel-attempt-'));
const legacy = ['.hotel-browser-bridge/recovery-suppression.json', '.ihg-recovery-suppression.json', '.marriott-recovery-suppression.json', '.marriott-bootstrap-suppression.json'];

test('absent common state stays absent and retired legacy markers are never read or imported', () => {
  for (const source of ['hilton', 'ihg', 'marriott'] as const) {
    const dir = directory();
    try {
      for (const name of legacy) { const file = path.join(dir, name); fs.mkdirSync(path.dirname(file), {recursive: true}); fs.writeFileSync(file, 'not json\n'); }
      assert.equal(state.readAuthAttempt(dir, source, 'personal'), undefined);
      assert.equal(fs.existsSync(path.join(dir, authAttemptName)), false);
      for (const name of legacy) assert.equal(fs.readFileSync(path.join(dir, name), 'utf8'), 'not json\n');
    } finally { fs.rmSync(dir, {recursive: true, force: true}); }
  }
});

test('the common record is strict and corruption is never treated as absence', () => {
  const dir = directory();
  try {
    fs.writeFileSync(path.join(dir, authAttemptName), '{"version":1}\n', {mode: 0o600});
    assert.throws(() => state.readAuthAttempt(dir, 'ihg', 'personal'), invalid);
    assert.throws(() => state.reserveAuthAttempt(dir, 'ihg', 'personal', undefined, 'a'.repeat(32)), invalid);
  } finally { fs.rmSync(dir, {recursive: true, force: true}); }
});

test('old, recent and future timestamps never block a matching reservation', () => {
  const dir = directory();
  try {
    let expected;
    for (const [id, now] of [['a'.repeat(32), 1], ['b'.repeat(32), 1_700_000_000_000], ['c'.repeat(32), 1_000]] as const) {
      const result = state.reserveAuthAttempt(dir, 'hilton', 'personal', expected, id, {now});
      assert.equal(result.status, 'reserved');
      if (result.status === 'reserved') expected = result.attempt;
    }
    assert.deepEqual(state.readAuthAttempt(dir, 'hilton', 'personal'), expected);
  } finally { fs.rmSync(dir, {recursive: true, force: true}); }
});

test('reservation keeps exact expected-record comparison and validates input', () => {
  const dir = directory();
  try {
    const first = state.reserveAuthAttempt(dir, 'marriott', 'personal', undefined, 'a'.repeat(32), {now: 10});
    assert.equal(first.status, 'reserved');
    if (first.status !== 'reserved') return;
    assert.deepEqual(state.reserveAuthAttempt(dir, 'marriott', 'personal', undefined, 'b'.repeat(32), {now: 11}), {status: 'changed', attempt: first.attempt});
    assert.throws(() => state.reserveAuthAttempt(dir, 'marriott', 'personal', first.attempt, 'not-a-ticket'), /INVALID_INPUT/);
    assert.throws(() => state.readAuthAttempt(dir, 'unknown' as never, 'personal'), /INVALID_INPUT/);
  } finally { fs.rmSync(dir, {recursive: true, force: true}); }
});
