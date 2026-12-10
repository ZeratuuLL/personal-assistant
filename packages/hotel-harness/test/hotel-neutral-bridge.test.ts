import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test, {type TestContext} from 'node:test';
import {createHotelBridgeState} from '../../hotel-state/src/bridge.js';
import {authAttemptName} from '../../hotel-state/src/auth-attempt.js';
import {hotelConnectorSetup, readHotelConnection} from '../src/browser-connection.js';
import {readConnectorDiscovery} from '../src/connector/client-discovery.js';
import {LocalHotelState} from '../src/connector/state.js';
import {HotelError} from '../src/errors.js';
import {localFixture} from './fixtures/connector-operation.js';
import {hotelConnectionFixture} from './fixtures/host.js';

// Synthetic roots only. The one real installation is relocated by hand after merge; these
// tests simulate that move and prove no product path finds, reads or moves the old layout.
const bridge = createHotelBridgeState(code => new HotelError(code));
const invalid = (error: unknown) => error instanceof HotelError && error.code === 'HOTEL_BROWSER_STATE_INVALID';
const sources = ['hilton', 'ihg', 'marriott'] as const;
function tree(root: string): Record<string, string> {
    const result: Record<string, string> = {};
    for (const entry of fs.readdirSync(root, {recursive: true, withFileTypes: true})) {
        const file = path.join(entry.parentPath, entry.name), relative = file.slice(root.length);
        if (relative.includes('/.locks')) continue;
        const stat = fs.lstatSync(file);
        result[relative] = (stat.mode & 0o7777).toString(8) + (stat.isSymbolicLink() ? ' -> ' + fs.readlinkSync(file) : stat.isFile() ? ' ' + fs.readFileSync(file, 'utf8') : '');
    }
    return result;
}

test('every provider profile of one name reads the same neutral connection', async t => {
    const f = hotelConnectionFixture(t, {profile: 'personal'});
    for (const source of sources) {
        const snapshot = await new LocalHotelState(source, 'personal', f.sessions).snapshot();
        assert.equal(snapshot.connectionRoot, path.join(f.sessions.root, 'hotels', 'personal', '.hotel-browser-bridge'), source);
        assert.deepEqual(snapshot.connection, f.connection, source);
    }
    // Another name has no connection: profiles are never substituted for each other.
    await assert.rejects(new LocalHotelState('ihg', 'other', f.sessions).snapshot(), invalid);
});

test('ordinary reads validate the shared ancestors and profile marker read-only, as the native accessor does', t => {
    const f = hotelConnectionFixture(t, {profile: 'personal'}), root = f.sessions.root;
    const shared = path.join(root, 'hotels'), profile = path.join(shared, 'personal'), marker = path.join(profile, '.harness-profile.json');
    const original = fs.readFileSync(marker, 'utf8');
    assert.deepEqual(bridge.readHotelBridge(root, 'personal'), f.connection);
    // A dotted name is a valid profile that has no connection here; malformed dots are refused as input.
    assert.throws(() => bridge.readHotelBridge(root, 'lifeng.wei'), invalid);
    for (const name of ['.wei', 'lifeng.', 'lifeng..wei', 'lifeng.wei\n'])
        assert.throws(() => bridge.readHotelBridge(root, name), (error: unknown) => error instanceof HotelError && error.code === 'INVALID_INPUT', JSON.stringify(name));
    const refuse = (label: string) => {
        const before = tree(f.root);
        assert.throws(() => bridge.readHotelBridge(root, 'personal'), invalid, label);
        assert.deepEqual(tree(f.root), before, `${label}: a read never creates, chmods or repairs`);
    };
    // Symlinked shared parent and shared profile directories are never followed.
    const elsewhere = path.join(f.root, 'elsewhere');
    fs.renameSync(shared, elsewhere); fs.symlinkSync(elsewhere, shared);
    refuse('symlinked hotels directory');
    fs.unlinkSync(shared); fs.renameSync(elsewhere, shared);
    fs.renameSync(profile, elsewhere); fs.symlinkSync(elsewhere, profile);
    refuse('symlinked shared profile directory');
    fs.unlinkSync(profile); fs.renameSync(elsewhere, profile);
    // The marker must be a regular, bounded file naming hotels/<profile>.
    fs.rmSync(marker);
    refuse('missing marker');
    for (const [label, contents] of [
        ['marker naming a provider', JSON.stringify({version: 1, source: 'hilton', profile: 'personal'})],
        ['marker for another profile', JSON.stringify({version: 1, source: 'hotels', profile: 'other'})],
        ['marker with another version', JSON.stringify({version: 2, source: 'hotels', profile: 'personal'})],
        ['malformed marker', '{'],
        ['oversized marker', original + ' '.repeat(4096)],
    ] as const) {
        fs.writeFileSync(marker, contents, {mode: 0o600});
        refuse(label);
        fs.rmSync(marker);
    }
    fs.writeFileSync(path.join(f.root, 'marker-elsewhere'), original, {mode: 0o600}); fs.symlinkSync(path.join(f.root, 'marker-elsewhere'), marker);
    refuse('symlinked marker');
    fs.unlinkSync(marker);
    fs.mkdirSync(marker, {mode: 0o700});
    refuse('directory marker');
    fs.rmSync(marker, {recursive: true});
    // Extra marker keys are tolerated, as natively.
    fs.writeFileSync(marker, JSON.stringify({...JSON.parse(original), note: 'kept'}), {mode: 0o600});
    assert.deepEqual(bridge.readHotelBridge(root, 'personal'), f.connection);
});

/** The pre-relocation device: the one installation still in the old Hilton-owned place with
 * its old settings, plus unrelated provider-owned state that must survive untouched. */
async function oldDevice(t: TestContext) {
    const f = await localFixture(t, 'hilton'), root = f.sessions.root, profile = f.profile;
    const neutral = path.join(root, 'hotels', profile), old = path.join(root, 'hilton', profile, '.hotel-browser-bridge');
    fs.renameSync(f.bridge, old);
    fs.rmSync(path.join(root, 'hotels'), {recursive: true});
    fs.writeFileSync(path.join(old, 'hotel.json'), JSON.stringify({version: 2, source: 'hilton', profile}) + '\n', {mode: 0o600});
    const preserved: Record<string, string> = {
        [path.join(root, 'hilton', profile, authAttemptName)]: JSON.stringify({version: 1, source: 'hilton', profile, attemptId: 'a'.repeat(32), attemptedAt: 5}) + '\n',
        [path.join(root, 'ihg', profile, '.ihg-ordinary-route.json')]: '{"synthetic":"retired IHG route"}',
        [path.join(root, 'ihg', profile, '.ihg-session-anchor.json')]: '{"synthetic":"IHG-owned state"}',
        [path.join(root, 'marriott', profile, '.marriott-public-route.json')]: '{"synthetic":"retired Marriott route"}',
        [path.join(root, 'marriott', profile, '.marriott-account-binding.json')]: '{"synthetic":"Marriott-owned state"}',
    };
    for (const source of sources) f.sessions.ensure(source, profile);
    for (const [file, contents] of Object.entries(preserved)) fs.writeFileSync(file, contents, {mode: 0o600});
    const identity = {connection: fs.readFileSync(path.join(old, 'connection.json'), 'utf8'), installationId: (await readConnectorDiscovery(old)).discovery.installationId};
    return {f, root, profile, neutral, old, preserved, identity};
}

test('the old provider-owned layout is ignored: no read, setup or provider discovers, uses or moves it', async t => {
    const d = await oldDevice(t), before = tree(d.f.root);
    for (const source of sources)
        await assert.rejects(new LocalHotelState(source, d.profile, d.f.sessions).snapshot(), invalid, source);
    assert.throws(() => readHotelConnection(d.f.sessions, d.profile), invalid);
    const setup = await hotelConnectorSetup(d.profile, {sessions: d.f.sessions});
    assert.equal(setup.installed, false, 'setup does not detect the old installation');
    assert.match(setup.text, /hotel-connector -- install/);
    const after = tree(d.f.root);
    assert.equal(fs.existsSync(path.join(d.neutral, '.hotel-browser-bridge')), false, 'nothing is moved or created into the neutral connection');
    // Setup's lock may create only the neutral profile marker; everything that existed is unchanged.
    for (const [name, value] of Object.entries(before)) assert.equal(after[name], value, name);
    assert.deepEqual(Object.keys(after).filter(name => !(name in before)).sort(), ['/sessions/hotels', '/sessions/hotels/transport', '/sessions/hotels/transport/.harness-profile.json']);
});

test('a manual relocation followed by one normal setup keeps the connection identity and serves every provider', async t => {
    const d = await oldDevice(t);
    // The coordinator's hand move: only the bridge directory, into the neutral profile.
    fs.mkdirSync(d.neutral, {recursive: true, mode: 0o700});
    fs.renameSync(d.old, path.join(d.neutral, '.hotel-browser-bridge'));
    const moved = path.join(d.neutral, '.hotel-browser-bridge');
    // Until setup, the moved metadata is never accepted as neutral.
    for (const source of sources)
        await assert.rejects(new LocalHotelState(source, d.profile, d.f.sessions).snapshot(), invalid, `${source} before setup`);
    const setup = await hotelConnectorSetup(d.profile, {sessions: d.f.sessions});
    assert.equal(setup.installed, true, setup.text);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(moved, 'hotel.json'), 'utf8')), {version: 2, source: 'hotels', profile: d.profile});
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(d.neutral, '.harness-profile.json'), 'utf8')), {version: 1, source: 'hotels', profile: d.profile});
    assert.equal(fs.readFileSync(path.join(moved, 'connection.json'), 'utf8'), d.identity.connection, 'connection identity retained');
    assert.equal((await readConnectorDiscovery(moved)).discovery.installationId, d.identity.installationId, 'installation identity retained');
    for (const source of sources) {
        const snapshot = await new LocalHotelState(source, d.profile, d.f.sessions).snapshot();
        assert.equal(snapshot.connectionRoot, moved, source);
        assert.equal(JSON.stringify(snapshot.connection) + '\n', d.identity.connection, source);
    }
    for (const [file, contents] of Object.entries(d.preserved)) assert.equal(fs.readFileSync(file, 'utf8'), contents, `${path.basename(file)} preserved`);
    assert.equal(fs.existsSync(d.old), false, 'nothing recreates the old bridge');
});
