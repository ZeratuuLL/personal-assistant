import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { extensionId } from '../../browser-extension/src/install.js';
import { authAttemptName, automaticAttemptIntervalMs, automaticAttemptOpen, createAuthAttemptState, type AuthAttempt } from '../../hotel-state/src/auth-attempt.js';
import { createHiltonState } from '../../hotel-state/src/hilton.js';
import { createIhgState } from '../../hotel-state/src/ihg.js';
import { createMarriottState } from '../../hotel-state/src/marriott.js';
import { Sessions } from '../src/session.js';
// Isolated synthetic state only. Legacy files are written by hand, never with the
// codecs under test, and their bytes are compared after every import.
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

test('the interval opens exactly at expiry and never on a future timestamp or clock rollback', () => {
    assert.equal(automaticAttemptIntervalMs, 6 * hour);
    const attempt: AuthAttempt = { version: 1, source: 'hilton', profile: 'transport', attemptId: 'a'.repeat(32), attemptedAt: 1_000_000_000_000 };
    assert.equal(automaticAttemptOpen(undefined, 5), true);
    assert.equal(automaticAttemptOpen(attempt, attempt.attemptedAt + automaticAttemptIntervalMs - 1), false);
    assert.equal(automaticAttemptOpen(attempt, attempt.attemptedAt + automaticAttemptIntervalMs), true);
    assert.equal(automaticAttemptOpen(attempt, attempt.attemptedAt + automaticAttemptIntervalMs + 1), true);
    assert.equal(automaticAttemptOpen(attempt, attempt.attemptedAt), false);
    assert.equal(automaticAttemptOpen(attempt, attempt.attemptedAt - 7 * hour), false, 'clock moved backward');
    assert.equal(automaticAttemptOpen({ ...attempt, attemptedAt: Date.now() + 24 * hour }, Date.now()), false, 'future record');
});

test('a corrupt or unsafe new record is state-invalid and never counts as absent', t => {
    const f = fixture();
    t.after(f.close);
    const file = path.join(f.ihg, authAttemptName), good = { version: 1, source: 'ihg', profile: 'personal', attemptId: 'a'.repeat(32), attemptedAt: 5 };
    assert.equal(state.readAuthAttempt(f.ihg, 'ihg', 'personal'), undefined);
    f.write(file, good);
    assert.deepEqual(state.readAuthAttempt(f.ihg, 'ihg', 'personal'), good);
    f.write(path.join(f.ihg, '.ihg-recovery-suppression.json'), ihgV1(9_000));
    for (const bad of ['{', '[]', { ...good, version: 2 }, { ...good, source: 'hilton' }, { ...good, profile: 'other' }, { ...good, attemptId: 'A'.repeat(32) },
        { ...good, attemptedAt: 0 }, { ...good, attemptedAt: 1.5 }, { ...good, attemptedAt: '5' }, { ...good, extra: true }]) {
        fs.rmSync(file);
        f.write(file, bad);
        assert.throws(() => state.readAuthAttempt(f.ihg, 'ihg', 'personal'), invalid);
        assert.throws(() => state.loadAuthAttempt(f.ihg, 'ihg', 'personal', 10_000), invalid, 'no fallback to the legacy marker');
        assert.throws(() => state.reserveAuthAttempt(f.ihg, 'ihg', 'personal', undefined, 'b'.repeat(32), { explicitLogin: true }), invalid);
    }
    fs.rmSync(file);
    f.write(file, good);
    fs.chmodSync(file, 0o644);
    assert.throws(() => state.readAuthAttempt(f.ihg, 'ihg', 'personal'), invalid);
    fs.rmSync(file);
    f.write(path.join(f.root, 'elsewhere'), good);
    fs.symlinkSync(path.join(f.root, 'elsewhere'), file);
    assert.throws(() => state.readAuthAttempt(f.ihg, 'ihg', 'personal'), invalid);
    assert.throws(() => state.readAuthAttempt(f.ihg, 'ihg', 'Bad Profile'), /INVALID_INPUT/);
});

test('every legacy marker format imports its timestamp once and stays untouched', t => {
    const f = fixture();
    t.after(f.close);
    const cases: [string, 'hilton' | 'ihg' | 'marriott', string, [string, unknown][], number][] = [
        ['Hilton v1', 'hilton', 'transport', [[path.join(f.bridge, 'recovery-suppression.json'), hiltonV1(1_111)]], 1_111],
        ['Hilton v2', 'hilton', 'transport', [[path.join(f.bridge, 'recovery-suppression.json'), hiltonV2(2_222)]], 2_222],
        ['IHG v1', 'ihg', 'personal', [[path.join(f.ihg, '.ihg-recovery-suppression.json'), ihgV1(3_333)]], 3_333],
        ['Marriott account', 'marriott', 'personal', [[path.join(f.marriott, '.marriott-recovery-suppression.json'), marriottAccount(4_444)]], 4_444],
        ['Marriott bootstrap', 'marriott', 'personal', [[path.join(f.marriott, '.marriott-bootstrap-suppression.json'), marriottBootstrap(5_555)]], 5_555],
        ['Marriott both (maximum)', 'marriott', 'personal', [[path.join(f.marriott, '.marriott-recovery-suppression.json'), marriottAccount(7_777)], [path.join(f.marriott, '.marriott-bootstrap-suppression.json'), marriottBootstrap(6_666)]], 7_777],
    ];
    const seen = new Set<string>();
    for (const [name, source, profile, markers, expected] of cases) {
        const directory = source === 'hilton' ? f.hilton : source === 'ihg' ? f.ihg : f.marriott;
        fs.rmSync(path.join(directory, authAttemptName), { force: true });
        for (const file of [path.join(f.bridge, 'recovery-suppression.json'), path.join(f.ihg, '.ihg-recovery-suppression.json'), path.join(f.marriott, '.marriott-recovery-suppression.json'), path.join(f.marriott, '.marriott-bootstrap-suppression.json')])
            fs.rmSync(file, { force: true });
        for (const [file, value] of markers) f.write(file, value);
        const before = snapshot(markers.map(([file]) => file));
        const imported = state.loadAuthAttempt(directory, source, profile, 99_999)!;
        assert.equal(imported.attemptedAt, expected, name);
        assert.deepEqual({ ...imported, attemptId: '' }, { version: 1, source, profile, attemptId: '', attemptedAt: expected }, name);
        assert.match(imported.attemptId, /^[a-f0-9]{32}$/);
        assert.ok(!seen.has(imported.attemptId), 'fresh random attempt ID per import');
        seen.add(imported.attemptId);
        assert.deepEqual(record(directory), imported);
        assert.equal(fs.statSync(path.join(directory, authAttemptName)).mode & 0o777, 0o600);
        assert.deepEqual(snapshot(markers.map(([file]) => file)), before, `${name}: legacy bytes untouched`);
        // Idempotent: the new file is authoritative, even if a legacy marker changes.
        f.write(markers[0]![0], { ...(markers[0]![1] as object), createdAt: 88_888 });
        assert.deepEqual(state.loadAuthAttempt(directory, source, profile, 100_000), imported, `${name}: no re-import`);
    }
});

test('unusable legacy contents start the interval at migration time; unsafe files are refused untouched', t => {
    const f = fixture();
    t.after(f.close);
    const marker = path.join(f.ihg, '.ihg-recovery-suppression.json');
    for (const contents of ['not json', '{}', JSON.stringify({ ...ihgV1(5), createdAt: 'yesterday' }), JSON.stringify({ ...ihgV1(5), profile: 'other' }), JSON.stringify({ ...ihgV1(5), unknown: 1 }), JSON.stringify(hiltonV1(5)),
        JSON.stringify({ ...ihgV1(5), version: 99 }), JSON.stringify({ ...ihgV1(5), version: null }), JSON.stringify({ ...ihgV1(5), version: '1' }), JSON.stringify({ ...ihgV1(5), version: 2 }),
        JSON.stringify({ ...ihgV1(5), reason: 'other' })]) {
        fs.rmSync(path.join(f.ihg, authAttemptName), { force: true });
        fs.rmSync(marker, { force: true });
        f.write(marker, contents);
        assert.equal(state.loadAuthAttempt(f.ihg, 'ihg', 'personal', 42_000)!.attemptedAt, 42_000, contents);
        assert.equal(fs.readFileSync(marker, 'utf8'), contents);
    }
    // Mismatched version/key-set combinations in the other formats are unknown too.
    const hiltonMarker = path.join(f.bridge, 'recovery-suppression.json');
    for (const contents of [{ ...hiltonV1(5), version: 2 }, { ...hiltonV2(5), version: 1 }, { ...hiltonV1(5), version: 3 }, { ...hiltonV1(5), version: true }]) {
        fs.rmSync(path.join(f.hilton, authAttemptName), { force: true });
        fs.rmSync(hiltonMarker, { force: true });
        f.write(hiltonMarker, contents);
        const attempt = state.loadAuthAttempt(f.hilton, 'hilton', 'transport', 1_700_000_000_000)!;
        assert.equal(attempt.attemptedAt, 1_700_000_000_000, JSON.stringify(contents));
        assert.equal(automaticAttemptOpen(attempt, 1_700_000_000_000), false);
    }
    fs.rmSync(hiltonMarker);
    for (const [file, contents] of [['.marriott-recovery-suppression.json', { ...marriottAccount(5), version: 2 }], ['.marriott-bootstrap-suppression.json', { ...marriottBootstrap(5), version: 0 }]] as const) {
        fs.rmSync(path.join(f.marriott, authAttemptName), { force: true });
        for (const name of ['.marriott-recovery-suppression.json', '.marriott-bootstrap-suppression.json']) fs.rmSync(path.join(f.marriott, name), { force: true });
        f.write(path.join(f.marriott, file), contents);
        assert.equal(state.loadAuthAttempt(f.marriott, 'marriott', 'personal', 42_000)!.attemptedAt, 42_000, file);
    }
    fs.rmSync(path.join(f.marriott, authAttemptName), { force: true });
    for (const name of ['.marriott-recovery-suppression.json', '.marriott-bootstrap-suppression.json']) fs.rmSync(path.join(f.marriott, name), { force: true });
    // A malformed marker never lowers a valid one's later timestamp, and vice versa.
    fs.rmSync(path.join(f.marriott, authAttemptName), { force: true });
    f.write(path.join(f.marriott, '.marriott-recovery-suppression.json'), 'garbage');
    f.write(path.join(f.marriott, '.marriott-bootstrap-suppression.json'), marriottBootstrap(50_000));
    assert.equal(state.loadAuthAttempt(f.marriott, 'marriott', 'personal', 42_000)!.attemptedAt, 50_000);
    // Unsafe: group-readable, symlinked or oversized. No new record is written.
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
        assert.throws(() => state.loadAuthAttempt(f.ihg, 'ihg', 'personal', 42_000), invalid, unsafe);
        assert.equal(exists(f.ihg), false, unsafe);
        assert.equal(fs.readFileSync(marker, 'utf8'), before);
    }
});

test('bindings alone, including an old Marriott consumer-ID binding set aside, create no cooldown', t => {
    const f = fixture();
    t.after(f.close);
    f.write(path.join(f.bridge, 'account.json'), { version: 1, source: 'hilton', profile: 'transport', extensionId: f.connection.extensionId, establishedAt: 1, salt: 'b'.repeat(64), identityDigest: 'c'.repeat(64) });
    f.write(path.join(f.ihg, '.ihg-ordinary-account.json'), { synthetic: 'binding' });
    f.write(path.join(f.marriott, '.marriott-account-binding.json.moved-aside'), { version: 1, source: 'marriott', consumerId: 'synthetic' });
    assert.equal(state.loadAuthAttempt(f.hilton, 'hilton', 'transport'), undefined);
    assert.equal(state.loadAuthAttempt(f.ihg, 'ihg', 'personal'), undefined);
    assert.equal(state.loadAuthAttempt(f.marriott, 'marriott', 'personal'), undefined);
    assert.deepEqual([exists(f.hilton), exists(f.ihg), exists(f.marriott)], [false, false, false]);
});

test('a crash before atomic replacement leaves the prior state and import repeats safely', t => {
    const f = fixture();
    t.after(f.close);
    const marker = path.join(f.ihg, '.ihg-recovery-suppression.json');
    f.write(marker, ihgV1(3_000));
    // Leftover temporary file from an interrupted write is inert.
    f.write(path.join(f.ihg, authAttemptName + '.0123456789abcdef01234567'), '{"partial":');
    const imported = state.loadAuthAttempt(f.ihg, 'ihg', 'personal', 9_000)!;
    assert.equal(imported.attemptedAt, 3_000);
    // A failed replacement (read-only directory) writes nothing and keeps the record.
    fs.chmodSync(f.ihg, 0o500);
    try {
        assert.throws(() => state.reserveAuthAttempt(f.ihg, 'ihg', 'personal', imported, 'b'.repeat(32), { explicitLogin: true, now: 50_000 }), invalid);
    } finally { fs.chmodSync(f.ihg, 0o700); }
    assert.deepEqual(record(f.ihg), imported);
    // An import that cannot complete leaves the legacy marker for the next read.
    fs.rmSync(path.join(f.ihg, authAttemptName));
    fs.chmodSync(f.ihg, 0o500);
    try {
        assert.throws(() => state.loadAuthAttempt(f.ihg, 'ihg', 'personal', 9_000), invalid);
    } finally { fs.chmodSync(f.ihg, 0o700); }
    assert.equal(exists(f.ihg), false);
    assert.equal(state.loadAuthAttempt(f.ihg, 'ihg', 'personal', 9_000)!.attemptedAt, 3_000);
    // A destination symlink is never followed.
    fs.rmSync(path.join(f.ihg, authAttemptName));
    fs.rmSync(marker);
    fs.symlinkSync(path.join(f.root, 'nowhere'), path.join(f.ihg, authAttemptName));
    assert.throws(() => state.reserveAuthAttempt(f.ihg, 'ihg', 'personal', undefined, 'b'.repeat(32), { explicitLogin: false }), invalid);
    assert.equal(fs.existsSync(path.join(f.root, 'nowhere')), false);
});

test('reservation is exact, rate-limited and durable; only explicit login bypasses the interval', t => {
    const f = fixture();
    t.after(f.close);
    const t0 = 1_700_000_000_000, first = 'a'.repeat(32), second = 'b'.repeat(32);
    const reserved = state.reserveAuthAttempt(f.hilton, 'hilton', 'transport', undefined, first, { explicitLogin: false, now: t0 });
    assert.deepEqual(reserved, { status: 'reserved', attempt: { version: 1, source: 'hilton', profile: 'transport', attemptId: first, attemptedAt: t0 } });
    assert.deepEqual(record(f.hilton), reserved.attempt);
    assert.deepEqual(state.readAuthAttempt(f.hilton, 'hilton', 'transport'), reserved.attempt);
    // A losing concurrent command observed the old (absent) record: nothing is written.
    assert.deepEqual(state.reserveAuthAttempt(f.hilton, 'hilton', 'transport', undefined, second, { explicitLogin: false, now: t0 + 7 * hour }), { status: 'changed', attempt: reserved.attempt });
    assert.deepEqual(state.reserveAuthAttempt(f.hilton, 'hilton', 'transport', undefined, second, { explicitLogin: true, now: t0 + 1 }), { status: 'changed', attempt: reserved.attempt });
    // Automatic: closed just before expiry, open exactly at it.
    assert.deepEqual(state.reserveAuthAttempt(f.hilton, 'hilton', 'transport', reserved.attempt, second, { explicitLogin: false, now: t0 + automaticAttemptIntervalMs - 1 }), { status: 'interval-closed', attempt: reserved.attempt });
    assert.deepEqual(state.reserveAuthAttempt(f.hilton, 'hilton', 'transport', reserved.attempt, second, { explicitLogin: false, now: t0 - hour }), { status: 'interval-closed', attempt: reserved.attempt }, 'clock rollback');
    assert.deepEqual(record(f.hilton), reserved.attempt);
    // Explicit login may reserve inside the interval and starts a new one.
    const login = state.reserveAuthAttempt(f.hilton, 'hilton', 'transport', reserved.attempt, second, { explicitLogin: true, now: t0 + hour });
    assert.deepEqual(login, { status: 'reserved', attempt: { ...reserved.attempt, attemptId: second, attemptedAt: t0 + hour } });
    assert.equal(automaticAttemptOpen(login.attempt, t0 + automaticAttemptIntervalMs), false);
    const third = 'c'.repeat(32);
    assert.equal(state.reserveAuthAttempt(f.hilton, 'hilton', 'transport', login.attempt, third, { explicitLogin: false, now: t0 + hour + automaticAttemptIntervalMs }).status, 'reserved');
    // Records are independent per provider/profile.
    assert.equal(state.readAuthAttempt(f.ihg, 'ihg', 'personal'), undefined);
    assert.equal(state.reserveAuthAttempt(f.ihg, 'ihg', 'personal', undefined, first, { explicitLogin: false, now: t0 }).status, 'reserved');
    assert.equal(record(f.hilton).attemptId, third);
    assert.throws(() => state.reserveAuthAttempt(f.marriott, 'marriott', 'personal', undefined, 'not-a-ticket', { explicitLogin: true }), /INVALID_INPUT/);
    assert.equal(exists(f.marriott), false);
});

test('reservation imports legacy history first, so an unimported marker is never bypassed', t => {
    const f = fixture();
    t.after(f.close);
    const now = 1_700_000_000_000;
    f.write(path.join(f.marriott, '.marriott-bootstrap-suppression.json'), marriottBootstrap(now - hour));
    const result = state.reserveAuthAttempt(f.marriott, 'marriott', 'personal', undefined, 'a'.repeat(32), { explicitLogin: false, now });
    assert.equal(result.status, 'changed');
    assert.equal(result.attempt!.attemptedAt, now - hour);
    assert.deepEqual(state.reserveAuthAttempt(f.marriott, 'marriott', 'personal', result.attempt, 'a'.repeat(32), { explicitLogin: false, now }), { status: 'interval-closed', attempt: result.attempt });
    assert.equal(state.reserveAuthAttempt(f.marriott, 'marriott', 'personal', result.attempt, 'a'.repeat(32), { explicitLogin: false, now: now - hour + automaticAttemptIntervalMs }).status, 'reserved');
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
