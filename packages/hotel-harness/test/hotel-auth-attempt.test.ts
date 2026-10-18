import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { extensionId } from '../../browser-extension/src/install.js';
import * as attemptModule from '../../hotel-state/src/auth-attempt.js';
import { authAttemptName, createAuthAttemptState, type AuthAttempt } from '../../hotel-state/src/auth-attempt.js';
import { Sessions } from '../src/session.js';
// Isolated synthetic state only. Legacy files are written by hand, never with the
// codecs under test, and their bytes are compared after every read.
const state = createAuthAttemptState();
const invalid = /HOTEL_BROWSER_STATE_INVALID/;
const publicKey = generateKeyPairSync('rsa', { modulusLength: 2048 }).publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
const hour = 60 * 60 * 1000;
function fixture() {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'hotel-auth-attempt-'))), sessions = new Sessions(path.join(root, 'profiles'));
    const hilton = sessions.ensure('hilton', 'transport'), ihg = sessions.ensure('ihg', 'personal'), marriott = sessions.ensure('marriott', 'personal');
    const bridge = path.join(hilton, '.hotel-browser-bridge');
    fs.mkdirSync(bridge, { mode: 0o700 });
    fs.mkdirSync(path.join(bridge, 'extension'), { mode: 0o700 });
    const connection = { version: 2 as const, token: 'a'.repeat(64), port: 23456, publicKey, extensionId: extensionId(publicKey), extensionDirectory: 'extension' };
    const write = (file: string, value: unknown) => fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value) + '\n', { mode: 0o600 });
    write(path.join(bridge, 'connection.json'), connection);
    write(path.join(bridge, 'hotel.json'), { version: 2, source: 'hilton', profile: 'transport' });
    const connectionDigest = createHash('sha256').update(JSON.stringify([connection.extensionId, 23456, 'a'.repeat(64)])).digest('hex');
    write(path.join(ihg, '.ihg-ordinary-route.json'), { version: 1, source: 'ihg', profile: 'personal', transport: { source: 'hilton', profile: 'transport' }, connectionDigest });
    write(path.join(marriott, '.marriott-public-route.json'), { version: 1, source: 'marriott', profile: 'personal', transport: { source: 'hilton', profile: 'transport' } });
    return { root, sessions, hilton, ihg, marriott, bridge, connection, connectionDigest, write, close: () => fs.rmSync(root, { recursive: true, force: true }) };
}
const record = (directory: string) => JSON.parse(fs.readFileSync(path.join(directory, authAttemptName), 'utf8')) as AuthAttempt;
const exists = (directory: string) => fs.existsSync(path.join(directory, authAttemptName));
const hiltonV1 = (createdAt: number) => ({ version: 1, source: 'hilton', profile: 'transport', extensionId: 'p'.repeat(32), bindingFingerprint: 'b'.repeat(64), reason: 'password-effect-unknown', createdAt });
const ihgV1 = (createdAt: number) => ({ version: 1, source: 'ihg', profile: 'personal', connectionDigest: 'd'.repeat(64), installationId: 'e'.repeat(64), bindingFingerprint: 'b'.repeat(64), reason: 'password-effect-unknown', createdAt });

test('no interval, eligibility predicate or import API remains: a timestamp is evidence only', () => {
    for (const name of ['automaticAttemptIntervalMs', 'automaticAttemptOpen', 'loadAuthAttempt', 'legacyMarkers', 'legacyAttemptTime']) {
        assert.equal(name in attemptModule, false, name);
        assert.equal(name in state, false, name);
    }
    assert.deepEqual(Object.keys(state).sort(), ['readAuthAttempt', 'reserveAuthAttempt']);
});

test('a corrupt or unsafe new record is state-invalid and never counts as absent', t => {
    const f = fixture();
    t.after(f.close);
    const file = path.join(f.ihg, authAttemptName), good = { version: 1, source: 'ihg', profile: 'personal', attemptId: 'a'.repeat(32), attemptedAt: 5 };
    assert.equal(state.readAuthAttempt(f.ihg, 'ihg', 'personal'), undefined);
    f.write(file, good);
    assert.deepEqual(state.readAuthAttempt(f.ihg, 'ihg', 'personal'), good);
    // A readable retired marker beside a corrupt record is never a fallback.
    f.write(path.join(f.ihg, '.ihg-recovery-suppression.json'), ihgV1(9_000));
    for (const bad of ['{', '[]', { ...good, version: 2 }, { ...good, source: 'hilton' }, { ...good, profile: 'other' }, { ...good, attemptId: 'A'.repeat(32) },
        { ...good, attemptedAt: 0 }, { ...good, attemptedAt: 1.5 }, { ...good, attemptedAt: '5' }, { ...good, extra: true }]) {
        fs.rmSync(file);
        f.write(file, bad);
        assert.throws(() => state.readAuthAttempt(f.ihg, 'ihg', 'personal'), invalid, JSON.stringify(bad));
        assert.throws(() => state.reserveAuthAttempt(f.ihg, 'ihg', 'personal', undefined, 'b'.repeat(32)), invalid, 'never reserved over a corrupt record');
        assert.equal(fs.readFileSync(file, 'utf8'), typeof bad === 'string' ? bad : JSON.stringify(bad) + '\n', 'never repaired');
    }
    fs.rmSync(file);
    f.write(file, good);
    fs.chmodSync(file, 0o644);
    assert.throws(() => state.readAuthAttempt(f.ihg, 'ihg', 'personal'), invalid, 'group-readable');
    fs.rmSync(file);
    f.write(path.join(f.root, 'elsewhere'), good);
    fs.symlinkSync(path.join(f.root, 'elsewhere'), file);
    assert.throws(() => state.readAuthAttempt(f.ihg, 'ihg', 'personal'), invalid, 'symlinked');
    assert.throws(() => state.readAuthAttempt(f.ihg, 'ihg', 'Bad Profile'), /INVALID_INPUT/);
});

test('reservation is exact and durable; old, recent and future timestamps never block it', t => {
    const f = fixture();
    t.after(f.close);
    const t0 = 1_700_000_000_000, first = 'a'.repeat(32), second = 'b'.repeat(32), third = 'c'.repeat(32);
    const reserved = state.reserveAuthAttempt(f.hilton, 'hilton', 'transport', undefined, first, { now: t0 });
    assert.deepEqual(reserved, { status: 'reserved', attempt: { version: 1, source: 'hilton', profile: 'transport', attemptId: first, attemptedAt: t0 } });
    assert.deepEqual(record(f.hilton), reserved.attempt);
    assert.equal(fs.statSync(path.join(f.hilton, authAttemptName)).mode & 0o777, 0o600);
    assert.deepEqual(state.readAuthAttempt(f.hilton, 'hilton', 'transport'), reserved.attempt);
    // A losing concurrent command observed the old (absent) record: nothing is written.
    assert.deepEqual(state.reserveAuthAttempt(f.hilton, 'hilton', 'transport', undefined, second, { now: t0 + 1 }), { status: 'changed', attempt: reserved.attempt });
    assert.deepEqual(state.reserveAuthAttempt(f.hilton, 'hilton', 'transport', { ...reserved.attempt!, attemptedAt: t0 + 1 }, second, { now: t0 + 2 }), { status: 'changed', attempt: reserved.attempt }, 'exact record comparison');
    assert.deepEqual(record(f.hilton), reserved.attempt);
    // Immediately afterwards, an hour earlier (clock rollback) or far in the future: all reserve.
    const immediate = state.reserveAuthAttempt(f.hilton, 'hilton', 'transport', reserved.attempt, second, { now: t0 + 1 });
    assert.deepEqual(immediate, { status: 'reserved', attempt: { ...reserved.attempt!, attemptId: second, attemptedAt: t0 + 1 } });
    const rollback = state.reserveAuthAttempt(f.hilton, 'hilton', 'transport', immediate.attempt, third, { now: t0 - hour });
    assert.equal(rollback.status, 'reserved');
    assert.equal(state.reserveAuthAttempt(f.hilton, 'hilton', 'transport', rollback.attempt, first, { now: t0 + 24 * hour }).status, 'reserved');
    assert.equal(record(f.hilton).attemptId, first);
    // Records are independent per provider/profile.
    assert.equal(state.readAuthAttempt(f.ihg, 'ihg', 'personal'), undefined);
    assert.equal(state.reserveAuthAttempt(f.ihg, 'ihg', 'personal', undefined, second, { now: t0 }).status, 'reserved');
    assert.equal(record(f.hilton).attemptId, first);
    assert.equal(record(f.ihg).attemptId, second);
    assert.throws(() => state.reserveAuthAttempt(f.marriott, 'marriott', 'personal', undefined, 'not-a-ticket'), /INVALID_INPUT/);
    assert.throws(() => state.readAuthAttempt(f.marriott, 'unknown' as never, 'personal'), /INVALID_INPUT/);
    assert.equal(exists(f.marriott), false);
});

