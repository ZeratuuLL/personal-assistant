import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createAuthAttemptState } from '../../hotel-state/src/auth-attempt.js';
import { Sessions } from '../src/session.js';

const state = createAuthAttemptState();

test('a sign-in attempt is reserved only over the exact record the caller read, per provider and profile', t => {
    // Scratch under the repository's ignored .dev folder, never the system temp folder.
    const scratch = path.resolve(import.meta.dirname, '../../../.dev');
    fs.mkdirSync(scratch, { recursive: true });
    const root = fs.realpathSync(fs.mkdtempSync(path.join(scratch, 'hotel-auth-attempt-'))), sessions = new Sessions(path.join(root, 'profiles'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const hilton = sessions.ensure('hilton', 'transport'), ihg = sessions.ensure('ihg', 'personal');
    const t0 = 1_700_000_000_000, first = 'a'.repeat(32), second = 'b'.repeat(32);
    const reserved = state.reserveAuthAttempt(hilton, 'hilton', 'transport', undefined, first, { now: t0 });
    assert.deepEqual(reserved, { status: 'reserved', attempt: { version: 1, source: 'hilton', profile: 'transport', attemptId: first, attemptedAt: t0 } });
    assert.deepEqual(state.readAuthAttempt(hilton, 'hilton', 'transport'), reserved.attempt);
    // A losing concurrent command observed the old (absent) record: nothing is written.
    assert.deepEqual(state.reserveAuthAttempt(hilton, 'hilton', 'transport', undefined, second, { now: t0 + 1 }), { status: 'changed', attempt: reserved.attempt });
    assert.deepEqual(state.readAuthAttempt(hilton, 'hilton', 'transport'), reserved.attempt);
    assert.deepEqual(state.reserveAuthAttempt(hilton, 'hilton', 'transport', reserved.attempt, second, { now: t0 + 1 }), { status: 'reserved', attempt: { ...reserved.attempt!, attemptId: second, attemptedAt: t0 + 1 } });
    // Records are independent per provider/profile.
    assert.equal(state.readAuthAttempt(ihg, 'ihg', 'personal'), undefined);
});
