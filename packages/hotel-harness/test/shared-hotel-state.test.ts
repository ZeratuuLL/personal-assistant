import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { extensionId } from '../../browser-extension/src/install.js';
import { hiltonState } from '../../hotel-state/src/hilton.js';
import { ihgState } from '../../hotel-state/src/ihg.js';
import { marriottState as workerMarriott } from '../../hotel-state/src/marriott.js';
import { Sessions } from '../src/session.js';
import { createHiltonState } from '../../hotel-state/src/hilton.js';
import { createIhgState } from '../../hotel-state/src/ihg.js';
import { createMarriottState } from '../../hotel-state/src/marriott.js';
import { HotelError } from '../src/errors.js';
// Legacy binding/marker codecs only (migration input and retained legacy paths): the harness's
// fixed-error instances must agree with the worker's. The live runtime reads none of these files.
const harnessError = (code: ConstructorParameters<typeof HotelError>[0]) => new HotelError(code);
const { readBoundHotelConnection, hiltonRecoverySuppressed, suppressHiltonRecovery } = createHiltonState(harnessError);
const harnessIhg = createIhgState(harnessError), harnessMarriott = createMarriottState(harnessError);
const { ihgRecoverySuppressed, suppressIhgRecovery } = harnessIhg;
const readBoundIhgOrdinaryConnection = (profile: string, sessions: Sessions) => harnessIhg.readIhgState(sessions.directory('ihg', profile), profile);
const readMarriottAccountBinding = (profile: string, sessions: Sessions) => harnessMarriott.read(sessions.directory('marriott', profile), profile);
const marriottRecoverySuppressed = (profile: string, binding: Parameters<typeof harnessMarriott.marriottRecoverySuppressed>[2], sessions: Sessions) => harnessMarriott.marriottRecoverySuppressed(sessions.directory('marriott', profile), profile, binding);
const suppressMarriottRecovery = (profile: string, binding: Parameters<typeof harnessMarriott.suppressMarriottRecovery>[2], sessions: Sessions) => harnessMarriott.suppressMarriottRecovery(sessions.directory('marriott', profile), profile, binding);
// Synthetic pre-existing files: deliberately do not use the codecs under test
// to construct routes, bindings or historical suppression records.
const publicKey = generateKeyPairSync('rsa', { modulusLength: 2048 }).publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
const proof = { salt: 'b'.repeat(64), identityDigest: 'c'.repeat(64) };
const digest = (text: string) => createHash('sha256').update(text).digest('hex');
const identityFingerprint = digest('b'.repeat(64) + '\0' + 'c'.repeat(64));
function fixture() {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'shared-hotel-state-'))), sessions = new Sessions(path.join(root, 'profiles'));
    const hilton = sessions.ensure('hilton', 'transport'), ihg = sessions.ensure('ihg', 'personal'), marriott = sessions.ensure('marriott', 'personal');
    const bridge = path.join(hilton, '.hotel-browser-bridge');
    fs.mkdirSync(bridge, { mode: 0o700 });
    fs.mkdirSync(path.join(bridge, 'extension'), { mode: 0o700 });
    const connection = { version: 2 as const, token: 'a'.repeat(64), port: 23456, publicKey, extensionId: extensionId(publicKey), extensionDirectory: 'extension' };
    const write = (file: string, value: unknown) => fs.writeFileSync(file, JSON.stringify(value) + '\n', { mode: 0o600 });
    write(path.join(bridge, 'connection.json'), connection);
    write(path.join(bridge, 'hotel.json'), { version: 2, source: 'hilton', profile: 'transport' });
    const hiltonBinding = { version: 1 as const, source: 'hilton' as const, profile: 'transport', extensionId: connection.extensionId, establishedAt: 1, ...proof };
    write(path.join(bridge, 'account.json'), hiltonBinding);
    const connectionDigest = digest(JSON.stringify([connection.extensionId, 23456, 'a'.repeat(64)]));
    const ihgBinding = { version: 1 as const, source: 'ihg' as const, profile: 'personal', connectionDigest, installationId: 'd'.repeat(64), establishedAt: 2, ...proof };
    write(path.join(ihg, '.ihg-ordinary-route.json'), { version: 1, source: 'ihg', profile: 'personal', transport: { source: 'hilton', profile: 'transport' }, connectionDigest });
    write(path.join(ihg, '.ihg-ordinary-account.json'), ihgBinding);
    const marriottBinding = { version: 1 as const, source: 'marriott' as const, profile: 'personal', transport: { source: 'hilton' as const, profile: 'transport', extensionId: connection.extensionId }, ...proof, establishedAt: 3 };
    write(path.join(marriott, '.marriott-public-route.json'), { version: 1, source: 'marriott', profile: 'personal', transport: { source: 'hilton', profile: 'transport' } });
    write(path.join(marriott, '.marriott-account-binding.json'), marriottBinding);
    return { root, sessions, hilton, ihg, marriott, bridge, connection, connectionDigest, hiltonBinding, ihgBinding, marriottBinding, write, close: () => fs.rmSync(root, { recursive: true, force: true }) };
}
test('pre-existing provider bindings and explicit Hilton routes are identical in harness and worker', t => {
    const f = fixture();
    t.after(f.close);
    assert.deepEqual(readBoundHotelConnection(f.hilton, 'hilton', 'transport'), hiltonState.readBoundHotelConnection(f.hilton, 'hilton', 'transport'));
    assert.deepEqual(readBoundIhgOrdinaryConnection('personal', f.sessions), ihgState.readIhgState(f.ihg, 'personal'));
    assert.deepEqual(readMarriottAccountBinding('personal', f.sessions), workerMarriott.read(f.marriott, 'personal'));
    assert.equal(ihgState.fingerprint(f.connection), f.connectionDigest);
    assert.notEqual(ihgState.fingerprint({ ...f.connection, port: 23457 }), f.connectionDigest);
    assert.notEqual(ihgState.fingerprint({ ...f.connection, token: 'f'.repeat(64) }), f.connectionDigest);
});
test('historical Hilton v1 and IHG v1 markers retain exact NUL-separated proof fingerprints across runtimes', t => {
    const f = fixture();
    t.after(f.close);
    const hiltonFile = path.join(f.bridge, 'recovery-suppression.json'), ihgFile = path.join(f.ihg, '.ihg-recovery-suppression.json');
    f.write(hiltonFile, { version: 1, source: 'hilton', profile: 'transport', extensionId: f.connection.extensionId, bindingFingerprint: identityFingerprint, reason: 'password-effect-unknown', createdAt: 4 });
    f.write(ihgFile, { version: 1, source: 'ihg', profile: 'personal', connectionDigest: f.connectionDigest, installationId: 'd'.repeat(64), bindingFingerprint: identityFingerprint, reason: 'password-effect-unknown', createdAt: 5 });
    assert.equal(hiltonRecoverySuppressed(f.hilton, f.hiltonBinding), true);
    assert.equal(hiltonState.hiltonRecoverySuppressed(f.hilton, f.hiltonBinding), true);
    assert.equal(ihgRecoverySuppressed(f.ihg, f.ihgBinding), true);
    assert.equal(ihgState.ihgRecoverySuppressed(f.ihg, f.ihgBinding), true);
    const marker = suppressHiltonRecovery(f.hilton, f.hiltonBinding);
    assert.equal(marker.bindingFingerprint, identityFingerprint);
    assert.equal(marker.version, 2);
    assert.deepEqual(JSON.parse(fs.readFileSync(hiltonFile, 'utf8')), marker);
    suppressIhgRecovery(f.ihg, f.ihgBinding);
    assert.equal(JSON.parse(fs.readFileSync(ihgFile, 'utf8')).bindingFingerprint, identityFingerprint);
    assert.equal(ihgState.ihgRecoverySuppressed(f.ihg, f.ihgBinding), true);
});
test('Marriott historical bootstrap and bound-account markers remain distinct and agree across runtimes', t => {
    const f = fixture();
    t.after(f.close);
    const state = workerMarriott.read(f.marriott, 'personal');
    const accountFingerprint = digest(['marriott', 'personal', 'hilton', 'transport', f.connection.extensionId, proof.salt, proof.identityDigest].join('\0'));
    const salt = 'e'.repeat(64), bootstrapFingerprint = digest(['marriott', 'personal', 'hilton', 'transport', f.connection.extensionId, salt, '', ''].join('\0'));
    const bootstrap = path.join(f.marriott, '.marriott-bootstrap-suppression.json'), account = path.join(f.marriott, '.marriott-recovery-suppression.json');
    f.write(bootstrap, { version: 1, source: 'marriott', profile: 'personal', transport: { source: 'hilton', profile: 'transport' }, extensionId: f.connection.extensionId, salt, stateFingerprint: bootstrapFingerprint, reason: 'password-effect-unknown', createdAt: 6 });
    f.write(account, { version: 1, source: 'marriott', profile: 'personal', transport: f.marriottBinding.transport, bindingFingerprint: accountFingerprint, reason: 'password-effect-unknown', createdAt: 7 });
    assert.equal(workerMarriott.suppressed(f.marriott, state), true);
    assert.equal(harnessMarriott.suppressed(f.marriott, state), true);
    assert.equal(workerMarriott.accountSuppressed(f.marriott, state), true);
    assert.equal(marriottRecoverySuppressed('personal', f.marriottBinding, f.sessions), true);
    assert.equal(workerMarriott.clearVerified(f.marriott, 'personal'), true);
    assert.equal(fs.existsSync(account), true);
    suppressMarriottRecovery('personal', f.marriottBinding, f.sessions);
    assert.equal(JSON.parse(fs.readFileSync(account, 'utf8')).bindingFingerprint, accountFingerprint);
    workerMarriott.suppress(f.marriott, state, salt);
    assert.equal(JSON.parse(fs.readFileSync(bootstrap, 'utf8')).stateFingerprint, digest(['marriott', 'personal', 'hilton', 'transport', f.connection.extensionId, salt, proof.salt, proof.identityDigest].join('\0')));
    assert.equal(harnessMarriott.suppressed(f.marriott, state), true);
});
test('IHG verified clear rereads binding and connection and refuses stale context without removing marker', t => {
    const f = fixture();
    t.after(f.close);
    suppressIhgRecovery(f.ihg, f.ihgBinding);
    f.write(path.join(f.ihg, '.ihg-ordinary-account.json'), { ...f.ihgBinding, establishedAt: 9 });
    assert.throws(() => ihgState.clearIhgVerifiedRecoverySuppression(f.ihg, f.ihgBinding));
    assert.equal(ihgRecoverySuppressed(f.ihg, f.ihgBinding), true);
    f.write(path.join(f.ihg, '.ihg-ordinary-account.json'), f.ihgBinding);
    f.write(path.join(f.bridge, 'connection.json'), { ...f.connection, token: 'f'.repeat(64) });
    assert.throws(() => ihgState.clearIhgVerifiedRecoverySuppression(f.ihg, f.ihgBinding));
    assert.equal(ihgRecoverySuppressed(f.ihg, f.ihgBinding), true);
    f.write(path.join(f.bridge, 'connection.json'), f.connection);
    assert.equal(ihgState.clearIhgVerifiedRecoverySuppression(f.ihg, f.ihgBinding), true);
});
test('Marriott clear rereads context and preserves uncertain-submit suppression on stale state or salt', t => {
    const f = fixture();
    t.after(f.close);
    const state = workerMarriott.read(f.marriott, 'personal');
    workerMarriott.suppress(f.marriott, state, proof.salt);
    f.write(path.join(f.marriott, '.marriott-account-binding.json'), { ...f.marriottBinding, establishedAt: 9 });
    assert.throws(() => workerMarriott.clear(f.marriott, state, proof.salt));
    assert.throws(() => workerMarriott.reauthorize(f.marriott, state));
    assert.equal(harnessMarriott.suppressed(f.marriott, state), true);
    f.write(path.join(f.marriott, '.marriott-account-binding.json'), f.marriottBinding);
    assert.throws(() => workerMarriott.clear(f.marriott, state, 'e'.repeat(64)));
    assert.equal(harnessMarriott.suppressed(f.marriott, state), true);
    assert.equal(workerMarriott.clear(f.marriott, state, proof.salt), true);
});
test('Marriott bootstrap release preserves absence, disappearance and unlink-failure behavior for each authority', async t => {
    for (const authority of ['attempt', 'verified', 'reauthorize'] as const)
        for (const fault of ['absent', 'disappeared', 'unlink-failed'] as const)
            await t.test(`${authority}: ${fault}`, child => {
                const f = fixture();
                child.after(f.close);
                const state = harnessMarriott.read(f.marriott, 'personal'), file = path.join(f.marriott, '.marriott-bootstrap-suppression.json');
                const marker = { version: 1, source: 'marriott', profile: 'personal', transport: { source: 'hilton', profile: 'transport' }, extensionId: f.connection.extensionId, salt: proof.salt, stateFingerprint: digest(['marriott', 'personal', 'hilton', 'transport', f.connection.extensionId, proof.salt, proof.salt, proof.identityDigest].join('\0')), reason: 'password-effect-unknown', createdAt: 6 };
                if (fault !== 'absent') f.write(file, marker);
                if (fault === 'disappeared') {
                    const lstat = fs.lstatSync;
                    let probes = 0;
                    child.mock.method(fs, 'lstatSync', (...args: Parameters<typeof fs.lstatSync>) => {
                        if (String(args[0]) === file && ++probes === 2) fs.unlinkSync(file);
                        return Reflect.apply(lstat, fs, args);
                    });
                }
                if (fault === 'unlink-failed') {
                    const unlink = fs.unlinkSync;
                    child.mock.method(fs, 'unlinkSync', (...args: Parameters<typeof fs.unlinkSync>) => {
                        if (String(args[0]) === file) throw Error('synthetic unlink failure');
                        return Reflect.apply(unlink, fs, args);
                    });
                }
                const clear = () => authority === 'attempt' ? harnessMarriott.clear(f.marriott, state, proof.salt) : authority === 'verified' ? harnessMarriott.clearVerified(f.marriott, 'personal') : harnessMarriott.reauthorize(f.marriott, state);
                if (fault === 'absent' || fault === 'disappeared' && authority === 'attempt') assert.equal(clear(), false);
                else assert.throws(clear, { code: 'HOTEL_BROWSER_STATE_INVALID' });
                if (fault === 'unlink-failed') assert.equal(fs.readFileSync(file, 'utf8'), JSON.stringify(marker) + '\n');
                else assert.equal(fs.existsSync(file), false);
            });
});
for (const source of ['hilton', 'ihg', 'marriott'] as const)
    for (const fault of ['symlink', 'public permissions'] as const) {
        test(`${source} shared binding readers refuse ${fault} in both runtimes`, t => {
            const f = fixture();
            t.after(f.close);
            const file = source === 'hilton' ? path.join(f.bridge, 'account.json') : source === 'ihg' ? path.join(f.ihg, '.ihg-ordinary-account.json') : path.join(f.marriott, '.marriott-account-binding.json');
            if (fault === 'symlink') {
                fs.renameSync(file, file + '.original');
                fs.symlinkSync(file + '.original', file);
            }
            else
                fs.chmodSync(file, 0o644);
            const harness = source === 'hilton' ? () => readBoundHotelConnection(f.hilton, 'hilton', 'transport') : source === 'ihg' ? () => readBoundIhgOrdinaryConnection('personal', f.sessions) : () => readMarriottAccountBinding('personal', f.sessions);
            const worker = source === 'hilton' ? () => hiltonState.readBoundHotelConnection(f.hilton, 'hilton', 'transport') : source === 'ihg' ? () => ihgState.readIhgState(f.ihg, 'personal') : () => workerMarriott.read(f.marriott, 'personal');
            assert.throws(harness, { code: 'HOTEL_BROWSER_STATE_INVALID' });
            assert.throws(worker);
        });
    }
for (const source of ['ihg', 'marriott'] as const) {
    test(`${source} current transport settings share one codec and retain v2-only worker policy`, t => {
        const f = fixture();
        t.after(f.close);
        const file = path.join(f.bridge, 'hotel.json');
        const read = source === 'ihg' ? () => ihgState.readIhgState(f.ihg, 'personal') : () => workerMarriott.read(f.marriott, 'personal');
        for (const settings of [{ version: 1, source: 'hilton', profile: 'transport', browserSubdir: 'browser' }, { version: 2, source: 'hilton', profile: 'other' }, { version: 2, source: 'hilton', profile: 'transport', extra: true }]) {
            f.write(file, settings);
            assert.throws(read);
        }
        f.write(file, { version: 2, source: 'hilton', profile: 'transport' });
        assert.doesNotThrow(read);
    });
}
for (const source of ['hilton', 'ihg', 'marriott'] as const) {
    test(`${source} suppression readers refuse public files and writers refuse symlinks without modifying their targets`, t => {
        const f = fixture();
        t.after(f.close);
        const file = source === 'hilton' ? path.join(f.bridge, 'recovery-suppression.json') : source === 'ihg' ? path.join(f.ihg, '.ihg-recovery-suppression.json') : path.join(f.marriott, '.marriott-recovery-suppression.json');
        const write = source === 'hilton' ? () => suppressHiltonRecovery(f.hilton, f.hiltonBinding) : source === 'ihg' ? () => suppressIhgRecovery(f.ihg, f.ihgBinding) : () => suppressMarriottRecovery('personal', f.marriottBinding, f.sessions);
        const harness = source === 'hilton' ? () => hiltonRecoverySuppressed(f.hilton, f.hiltonBinding) : source === 'ihg' ? () => ihgRecoverySuppressed(f.ihg, f.ihgBinding) : () => marriottRecoverySuppressed('personal', f.marriottBinding, f.sessions);
        const worker = source === 'hilton' ? () => hiltonState.hiltonRecoverySuppressed(f.hilton, f.hiltonBinding) : source === 'ihg' ? () => ihgState.ihgRecoverySuppressed(f.ihg, f.ihgBinding) : () => workerMarriott.accountSuppressed(f.marriott, workerMarriott.read(f.marriott, 'personal'));
        write();
        assert.equal(fs.statSync(file).mode & 0o777, 0o600);
        fs.chmodSync(file, 0o644);
        assert.throws(harness, { code: 'HOTEL_BROWSER_STATE_INVALID' });
        assert.throws(worker);
        fs.chmodSync(file, 0o600);
        fs.renameSync(file, file + '.target');
        const before = fs.readFileSync(file + '.target');
        fs.symlinkSync(file + '.target', file);
        assert.throws(write, { code: 'HOTEL_BROWSER_STATE_INVALID' });
        assert.throws(harness);
        assert.throws(worker);
        assert.deepEqual(fs.readFileSync(file + '.target'), before);
        assert.deepEqual(fs.readdirSync(path.dirname(file)).filter(name => name.startsWith(path.basename(file) + '.') && !name.endsWith('.target')), [], 'no leaked temporary writes');
    });
}
