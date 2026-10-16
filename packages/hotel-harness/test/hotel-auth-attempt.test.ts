import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { extensionId } from '../../browser-extension/src/install.js';
import * as attemptModule from '../../hotel-state/src/auth-attempt.js';
import { authAttemptName, createAuthAttemptState, type AuthAttempt } from '../../hotel-state/src/auth-attempt.js';
import { createHiltonState } from '../../hotel-state/src/hilton.js';
import { createIhgState } from '../../hotel-state/src/ihg.js';
import { createMarriottState } from '../../hotel-state/src/marriott.js';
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
const snapshot = (files: string[]) => files.map(file => fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : undefined);
const hiltonV1 = (createdAt: number) => ({ version: 1, source: 'hilton', profile: 'transport', extensionId: 'p'.repeat(32), bindingFingerprint: 'b'.repeat(64), reason: 'password-effect-unknown', createdAt });
const hiltonV2 = (createdAt: number) => ({ ...hiltonV1(createdAt), version: 2, attemptId: 'c'.repeat(32) });
const ihgV1 = (createdAt: number) => ({ version: 1, source: 'ihg', profile: 'personal', connectionDigest: 'd'.repeat(64), installationId: 'e'.repeat(64), bindingFingerprint: 'b'.repeat(64), reason: 'password-effect-unknown', createdAt });
const marriottAccount = (createdAt: number) => ({ version: 1, source: 'marriott', profile: 'personal', transport: { source: 'hilton', profile: 'transport', extensionId: 'p'.repeat(32) }, bindingFingerprint: 'b'.repeat(64), reason: 'password-effect-unknown', createdAt });
const marriottBootstrap = (createdAt: number) => ({ version: 1, source: 'marriott', profile: 'personal', transport: { source: 'hilton', profile: 'transport' }, extensionId: 'p'.repeat(32), salt: 'f'.repeat(64), stateFingerprint: '1'.repeat(64), reason: 'password-effect-unknown', createdAt });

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

test('every retired legacy marker format, including both Marriott markers, is never read, imported or touched', t => {
    const f = fixture();
    t.after(f.close);
    const cases: [string, 'hilton' | 'ihg' | 'marriott', string, [string, unknown][]][] = [
        ['Hilton v1', 'hilton', 'transport', [[path.join(f.bridge, 'recovery-suppression.json'), hiltonV1(1_111)]]],
        ['Hilton v2', 'hilton', 'transport', [[path.join(f.bridge, 'recovery-suppression.json'), hiltonV2(2_222)]]],
        ['IHG v1', 'ihg', 'personal', [[path.join(f.ihg, '.ihg-recovery-suppression.json'), ihgV1(3_333)]]],
        ['Marriott account', 'marriott', 'personal', [[path.join(f.marriott, '.marriott-recovery-suppression.json'), marriottAccount(4_444)]]],
        ['Marriott bootstrap', 'marriott', 'personal', [[path.join(f.marriott, '.marriott-bootstrap-suppression.json'), marriottBootstrap(5_555)]]],
        ['Marriott both', 'marriott', 'personal', [[path.join(f.marriott, '.marriott-recovery-suppression.json'), marriottAccount(7_777)], [path.join(f.marriott, '.marriott-bootstrap-suppression.json'), marriottBootstrap(Date.now() + hour)]]],
        ['malformed IHG', 'ihg', 'personal', [[path.join(f.ihg, '.ihg-recovery-suppression.json'), 'not json']]],
    ];
    for (const [name, source, profile, markers] of cases) {
        const directory = source === 'hilton' ? f.hilton : source === 'ihg' ? f.ihg : f.marriott;
        fs.rmSync(path.join(directory, authAttemptName), { force: true });
        for (const file of [path.join(f.bridge, 'recovery-suppression.json'), path.join(f.ihg, '.ihg-recovery-suppression.json'), path.join(f.marriott, '.marriott-recovery-suppression.json'), path.join(f.marriott, '.marriott-bootstrap-suppression.json')])
            fs.rmSync(file, { force: true });
        for (const [file, value] of markers) f.write(file, value);
        const before = snapshot(markers.map(([file]) => file));
        assert.equal(state.readAuthAttempt(directory, source, profile), undefined, `${name}: no synthetic record`);
        assert.equal(exists(directory), false, `${name}: nothing written`);
        // A new reservation is never blocked by the retired history and leaves it untouched.
        const id = createHash('sha256').update(name).digest('hex').slice(0, 32);
        assert.equal(state.reserveAuthAttempt(directory, source, profile, undefined, id, { now: 50_000 }).status, 'reserved', name);
        assert.deepEqual(record(directory), { version: 1, source, profile, attemptId: id, attemptedAt: 50_000 }, name);
        assert.deepEqual(snapshot(markers.map(([file]) => file)), before, `${name}: legacy bytes untouched`);
    }
});

test('unsafe retired legacy files are never opened: no refusal, no record and their bytes stay', t => {
    const f = fixture();
    t.after(f.close);
    const marker = path.join(f.ihg, '.ihg-recovery-suppression.json');
    for (const unsafe of ['mode', 'symlink', 'size'] as const) {
        fs.rmSync(path.join(f.ihg, authAttemptName), { force: true });
        fs.rmSync(marker, { force: true });
        if (unsafe === 'symlink') {
            f.write(path.join(f.root, 'target'), ihgV1(5));
            fs.symlinkSync(path.join(f.root, 'target'), marker);
        } else {
            f.write(marker, unsafe === 'size' ? 'x'.repeat(5000) : ihgV1(5));
            if (unsafe === 'mode') fs.chmodSync(marker, 0o644);
        }
        const before = fs.readFileSync(marker, 'utf8');
        assert.equal(state.readAuthAttempt(f.ihg, 'ihg', 'personal'), undefined, unsafe);
        assert.equal(exists(f.ihg), false, unsafe);
        assert.equal(fs.readFileSync(marker, 'utf8'), before);
    }
});

test('bindings alone, including an old Marriott consumer-ID binding set aside, create no record', t => {
    const f = fixture();
    t.after(f.close);
    f.write(path.join(f.bridge, 'account.json'), { version: 1, source: 'hilton', profile: 'transport', extensionId: f.connection.extensionId, establishedAt: 1, salt: 'b'.repeat(64), identityDigest: 'c'.repeat(64) });
    f.write(path.join(f.ihg, '.ihg-ordinary-account.json'), { synthetic: 'binding' });
    f.write(path.join(f.marriott, '.marriott-account-binding.json.moved-aside'), { version: 1, source: 'marriott', consumerId: 'synthetic' });
    assert.equal(state.readAuthAttempt(f.hilton, 'hilton', 'transport'), undefined);
    assert.equal(state.readAuthAttempt(f.ihg, 'ihg', 'personal'), undefined);
    assert.equal(state.readAuthAttempt(f.marriott, 'marriott', 'personal'), undefined);
    assert.deepEqual([exists(f.hilton), exists(f.ihg), exists(f.marriott)], [false, false, false]);
});

test('a crash around atomic replacement leaves the prior record; a destination symlink is never followed', t => {
    const f = fixture();
    t.after(f.close);
    // Leftover temporary file from an interrupted write is inert.
    f.write(path.join(f.ihg, authAttemptName + '.0123456789abcdef01234567'), '{"partial":');
    assert.equal(state.readAuthAttempt(f.ihg, 'ihg', 'personal'), undefined);
    const first = state.reserveAuthAttempt(f.ihg, 'ihg', 'personal', undefined, 'a'.repeat(32), { now: 3_000 });
    assert.equal(first.status, 'reserved');
    const prior = first.attempt!;
    assert.equal(fs.statSync(path.join(f.ihg, authAttemptName)).mode & 0o777, 0o600);
    // A failed replacement (read-only directory) writes nothing and keeps the record.
    fs.chmodSync(f.ihg, 0o500);
    try {
        assert.throws(() => state.reserveAuthAttempt(f.ihg, 'ihg', 'personal', prior, 'b'.repeat(32), { now: 50_000 }), invalid);
    } finally { fs.chmodSync(f.ihg, 0o700); }
    assert.deepEqual(record(f.ihg), prior);
    assert.deepEqual(state.readAuthAttempt(f.ihg, 'ihg', 'personal'), prior, 'the next read sees the prior record unchanged');
    // A destination symlink is never followed.
    fs.rmSync(path.join(f.ihg, authAttemptName));
    fs.symlinkSync(path.join(f.root, 'nowhere'), path.join(f.ihg, authAttemptName));
    assert.throws(() => state.reserveAuthAttempt(f.ihg, 'ihg', 'personal', undefined, 'b'.repeat(32)), invalid);
    assert.equal(fs.existsSync(path.join(f.root, 'nowhere')), false);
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

test('route-only readers need no account binding and still check the configured transport', t => {
    const f = fixture();
    t.after(f.close);
    const hilton = createHiltonState(), ihg = createIhgState(), marriott = createMarriottState();
    assert.deepEqual(hilton.readHotelProfileConnection(f.hilton, 'transport').connection, f.connection);
    const ihgRoute = ihg.readIhgRouteState(f.ihg, 'personal');
    assert.deepEqual(ihgRoute.connection, f.connection);
    assert.equal(ihgRoute.route.connectionDigest, f.connectionDigest);
    const marriottRoute = marriott.readRoute(f.marriott, 'personal');
    assert.deepEqual(marriottRoute.connection, f.connection);
    // Obsolete or mismatching bindings are ignored by the route-only readers.
    f.write(path.join(f.ihg, '.ihg-ordinary-account.json'), { obsolete: true });
    f.write(path.join(f.marriott, '.marriott-account-binding.json'), { version: 1, source: 'marriott', profile: 'personal', transport: { source: 'hilton', profile: 'transport', extensionId: 'e'.repeat(32) }, consumerId: 'synthetic' });
    f.write(path.join(f.bridge, 'account.json'), { obsolete: true });
    assert.deepEqual(ihg.readIhgRouteState(f.ihg, 'personal'), ihgRoute);
    assert.deepEqual(marriott.readRoute(f.marriott, 'personal'), marriottRoute);
    assert.deepEqual(hilton.readHotelProfileConnection(f.hilton, 'transport').connection, f.connection);
    // Wrong profile, wrong transport digest and wrong settings still fail.
    assert.throws(() => hilton.readHotelProfileConnection(f.hilton, 'other'), invalid);
    assert.throws(() => marriott.readRoute(f.marriott, 'other'), /INVALID_INPUT|MARRIOTT_PUBLIC_ROUTE_REQUIRED|HOTEL_BROWSER_STATE_INVALID/);
    fs.rmSync(path.join(f.ihg, '.ihg-ordinary-route.json'));
    f.write(path.join(f.ihg, '.ihg-ordinary-route.json'), { version: 1, source: 'ihg', profile: 'personal', transport: { source: 'hilton', profile: 'transport' }, connectionDigest: '0'.repeat(64) });
    assert.throws(() => ihg.readIhgRouteState(f.ihg, 'personal'), invalid);
    fs.rmSync(path.join(f.bridge, 'hotel.json'));
    f.write(path.join(f.bridge, 'hotel.json'), { version: 2, source: 'hilton', profile: 'other' });
    assert.throws(() => marriott.readRoute(f.marriott, 'personal'), invalid);
});
