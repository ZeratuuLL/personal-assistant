import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {execFileSync, spawnSync} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, {type TestContext} from 'node:test';
import {randomHex} from '../../browser-extension/src/hotel/connector/transport/wire.js';
import {hiltonState} from '../../hotel-state/src/hilton.js';
import {marriottState} from '../../hotel-state/src/marriott.js';
import {ConnectorError} from '../src/connector/client.js';
import {HotelError} from '../src/errors.js';
import {hotelConnectorSetup} from '../src/browser-connection.js';
import {authAttemptState} from '../../hotel-state/src/auth-attempt.js';
import {hiltonAccount} from '../src/providers/hilton/account.js';
import {searchHilton} from '../src/providers/hilton/adapter.js';
import {marriottAccount} from '../src/providers/marriott/account.js';
import {runWork} from '../src/providers/connector-run.js';
import type {HotelQuery} from '../src/types.js';
import {hotelConnectionFixture} from './fixtures/host.js';
import {localFixture, identity} from './fixtures/connector-operation.js';
import {FixtureOperation, member} from './fixtures/hilton-connector.js';
import {marriottEngineFixture} from './fixtures/marriott-connector.js';

const noGate = () => undefined;
const tree = (root: string): string[] => fs.readdirSync(root, {recursive: true, withFileTypes: true}).map(entry => path.join(entry.parentPath, entry.name).slice(root.length)).filter(entry => !entry.includes('/.locks')).sort();
const codeOf = (code: string) => (error: unknown) => { assert.ok(error instanceof HotelError, String(error)); assert.equal(error.code, code); return true; };

// ---- browser setup: a non-installing diagnostic -------------------------------------------------

test('browser setup without an installed connector prints the install line and creates nothing', async t => {
    const f = hotelConnectionFixture(t, {configured: false});
    const before = tree(f.root);
    const result = await hotelConnectorSetup('hilton', 'transport', {sessions: f.sessions});
    assert.equal(result.installed, false);
    assert.match(result.text, /npm run hotel-connector -- install --root '.+' --profile transport/);
    assert.deepEqual(tree(f.root), before);
});
test('browser setup with a connection but no valid discovery prints the upgrade line and changes nothing', async t => {
    const f = hotelConnectionFixture(t);
    const settings = path.join(f.bridge, 'hotel.json'), original = fs.readFileSync(settings, 'utf8'), before = tree(f.root);
    const result = await hotelConnectorSetup('hilton', 'transport', {sessions: f.sessions});
    assert.equal(result.installed, false);
    assert.match(result.text, /npm run hotel-connector -- upgrade --root '.+' --profile transport/);
    assert.equal(fs.readFileSync(settings, 'utf8'), original);
    assert.deepEqual(tree(f.root), before);
});
test('browser setup with the installed connector writes hotel.json and reports the release', async t => {
    const f = await localFixture(t, 'hilton');
    const settings = path.join(f.bridge, 'hotel.json');
    fs.rmSync(settings);
    const result = await hotelConnectorSetup('hilton', 'transport', {sessions: f.sessions});
    assert.equal(result.installed, true); assert.equal(result.release, '1.0.0');
    assert.match(result.text, /Hotels connector 1\.0\.0 is installed/);
    assert.deepEqual(JSON.parse(fs.readFileSync(settings, 'utf8')), {version: 2, source: 'hilton', profile: 'transport'});
    assert.equal(fs.lstatSync(settings).mode & 0o777, 0o600);
});
test('the CLI retires browser activate and auth reauthorize, and browser setup never installs', () => {
    const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'hotel-cli-home-')));
    try {
        const run = (...args: string[]) => spawnSync(process.execPath, ['--import', 'tsx', path.resolve('packages/hotel-harness/src/cli.ts'), ...args], {encoding: 'utf8', env: {...process.env, HOME: home}, timeout: 60000});
        const activate = run('browser', 'activate', '--source', 'hilton', '--profile', 'transport');
        assert.equal(activate.status, 0, activate.stderr); assert.match(activate.stdout, /retired/); assert.match(activate.stdout, /hotel-connector -- upgrade --root '/);
        const reauthorize = run('auth', 'reauthorize', '--source', 'hilton', '--profile', 'transport');
        assert.equal(reauthorize.status, 1); assert.match(reauthorize.stderr, /INVALID_INPUT/);
        const setup = run('browser', 'setup', '--source', 'hilton', '--profile', 'transport');
        assert.equal(setup.status, 0, setup.stderr); assert.match(setup.stdout, /installation required\. Run:\n  npm run hotel-connector -- install --root '/);
        // The default root contains spaces: the printed command must survive a shell and keep it as one argument.
        const line = setup.stdout.split('\n').find(entry => entry.includes('hotel-connector -- install'))!.trim();
        const argv = execFileSync('sh', ['-c', `printf '%s\\n' ${line.slice(line.indexOf('--root'))}`], {encoding: 'utf8'}).trim().split('\n');
        assert.deepEqual(argv, ['--root', path.join(home, 'Library', 'Application Support', 'Personal Assistant', 'browser-profiles'), '--profile', 'transport']);
        const created = tree(home).filter(entry => /connection\.json|extension|hotel\.json|hotels-connector/.test(entry));
        assert.deepEqual(created, [], 'nothing that an installation would create exists');
        assert.match(run('--help').stdout, /browser setup\|open/); assert.doesNotMatch(run('--help').stdout, /reauthorize/);
    } finally { fs.rmSync(home, {recursive: true, force: true}); }
});

// ---- ordinary commands never install or pair ----------------------------------------------------

test('ordinary commands never install, pair or repair: a missing discovery fails with the update line and writes nothing', async t => {
    const f = hotelConnectionFixture(t);
    const before = tree(f.root);
    let connected = 0;
    const connector = {assertWorker: noGate, sessions: f.sessions, connect: async () => { connected++; throw new Error('must not connect'); }};
    await assert.rejects(hiltonAccount.connect('transport', 'attach', {connector}), codeOf('HOTEL_BROWSER_UPDATE_REQUIRED'));
    await assert.rejects(marriottAccount.connect('personal', 'check', {connector}), (error: unknown) => error instanceof HotelError);
    assert.equal(connected, 0);
    assert.deepEqual(tree(f.root).filter(entry => !/personal|marriott/.test(entry)), before);
    assert.equal(tree(f.root).some(entry => /hotels-connector|pins?|extension\/worker/.test(entry)), false);
});
test('a valid session needs no sealed worker; only the saved-credential branch checks it, before any reservation', async t => {
    const f = await localFixture(t, 'hilton');
    const home = process.env.HOME, isolated = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'hotel-gate-home-')));
    process.env.HOME = isolated;
    try {
        const {verifyAccount} = await import('../src/providers/connector-run.js');
        const run = {source: 'hilton', profile: 'transport', action: 'check', methods: ['human.wait'], driver: f.driver, seams: {sessions: f.sessions, connect: f.connect}} as const;
        await verifyAccount(run);
        f.hooks.proof = async () => ({status: 'signed-out'});
        await assert.rejects(verifyAccount(run), codeOf('SIGNED_OUT'));
        assert.equal(authAttemptState.readAuthAttempt(f.directory, 'hilton', 'transport'), undefined, 'nothing reserved');
        assert.equal(f.events.filter(event => event === 'human.wait').length, 1, 'pre-reservation unavailability enters the human layer');
    } finally { process.env.HOME = home; fs.rmSync(isolated, {recursive: true, force: true}); }
});
test('search and check need no account binding: a signed-in session runs them', async t => {
    const f = await localFixture(t, 'hilton', {bound: false});
    for (const action of ['search', 'check'] as const)
        assert.equal(await runWork({source: 'hilton', profile: 'transport', action, methods: ['human.wait'], driver: f.driver, seams: {assertWorker: noGate, sessions: f.sessions, connect: f.connect}}, async () => 'done'), 'done');
    assert.equal(f.events.includes('consent.request'), false);
});

// ---- recovery wiring ----------------------------------------------------------------------------

const spy = () => { const calls = {made: 0, invoked: 0}; return {calls, credentials: async () => { calls.made++; return {invoke: async () => { calls.invoked++; return 'dispatched' as const; }, receipts: {consume: async () => 'submitted'} as never}; }}; };
test('a final-proof failure never recovers: no credentials are built and the original work ran once', async t => {
    const f = await localFixture(t, 'hilton');
    let proofs = 0, work = 0;
    f.hooks.proof = async (operation, salt) => ++proofs === 1 ? f.authenticated(operation, salt) : {status: 'signed-out'};
    const s = spy();
    await assert.rejects(runWork({source: 'hilton', profile: 'transport', action: 'search', methods: ['human.wait'], driver: f.driver, seams: {assertWorker: noGate, sessions: f.sessions, connect: f.connect, credentials: s.credentials}}, async () => ++work), codeOf('SIGNED_OUT'));
    assert.equal(work, 1); assert.equal(s.calls.made, 0);
    assert.equal(f.events.includes('human-tab'), false); assert.equal(f.events.filter(event => event === 'admission').length, 1, 'one operation, no second attempt');
});
test('a search whose first proof is signed out closes with confirmed cleanup and reopens once as authentication with one saved attempt', async t => {
    const f = await localFixture(t, 'hilton');
    let proofs = 0, work = 0;
    f.hooks.proof = async (operation, salt) => ++proofs === 1 || proofs === 2 ? {status: 'signed-out'} : f.authenticated(operation, salt);
    const s = spy();
    const result = await runWork({source: 'hilton', profile: 'transport', action: 'search', methods: ['human.wait'], driver: f.driver, onHumanLogin: () => assert.fail('no human notice'),
        seams: {assertWorker: noGate, sessions: f.sessions, connect: f.connect, credentials: s.credentials}}, async () => ++work);
    assert.equal(result, 1); assert.equal(work, 1); assert.equal(s.calls.invoked, 1);
    assert.equal(f.events.filter(event => event === 'admission').length, 2, 'search operation, then the exclusive authentication operation');
    assert.equal(f.events.indexOf('cancel') < f.events.lastIndexOf('admission'), true, 'the shared operation closed first');
    assert.equal(f.events.includes('human.wait'), false);
});
test('an unconfirmed cleanup of the shared search never reopens it', async t => {
    const f = await localFixture(t, 'hilton');
    f.hooks.proof = async () => ({status: 'signed-out'});
    f.hooks.event = async event => { if (event === 'cancel') throw new ConnectorError('cleanup-unconfirmed'); };
    await assert.rejects(runWork({source: 'hilton', profile: 'transport', action: 'search', methods: ['human.wait'], driver: f.driver, seams: {assertWorker: noGate, sessions: f.sessions, connect: f.connect, credentials: spy().credentials}}, async () => assert.fail()), codeOf('HOTEL_CLEANUP_FAILED'));
    assert.equal(f.events.filter(event => event === 'admission').length, 1);
});
test('a recent attempt does not block a new saved attempt; failed recovery falls through to the human layer', async t => {
    const f = await localFixture(t, 'hilton'); await f.suppress();
    f.hooks.proof = async () => ({status: 'signed-out'});
    const s = spy();
    await assert.rejects(runWork({source: 'hilton', profile: 'transport', action: 'search', methods: ['human.wait'], driver: f.driver, seams: {assertWorker: noGate, sessions: f.sessions, connect: f.connect, credentials: s.credentials}}, async () => assert.fail()), codeOf('SIGNED_OUT'));
    assert.equal(s.calls.invoked, 1); assert.equal(f.events.filter(event => event === 'human.wait').length, 1);
});
test('auth login may make one saved attempt inside the interval; no human step when it signs in', async t => {
    const f = await localFixture(t, 'hilton'); await f.suppress();
    let proofs = 0;
    f.hooks.proof = async (operation, salt) => ++proofs === 1 ? {status: 'signed-out'} : f.authenticated(operation, salt);
    const s = spy(), {verifyAccount} = await import('../src/providers/connector-run.js');
    await verifyAccount({source: 'hilton', profile: 'transport', action: 'login', methods: ['human.wait'], driver: f.driver, onHumanLogin: () => assert.fail('no human notice'), seams: {assertWorker: noGate, sessions: f.sessions, connect: f.connect, credentials: s.credentials}});
    assert.equal(s.calls.invoked, 1); assert.equal(f.events.includes('human.wait'), false);
});

// ---- setup and attach are aliases of the session check ------------------------------------------

test('Marriott attach and setup only check the session: no consent, no binding, no attempt', async t => {
    for (const action of ['attach', 'setup'] as const) {
        const f = await marriottEngineFixture(t, () => ({html: '<main></main>'}), {bound: false});
        const before = tree(f.directory);
        assert.match(await marriottAccount.connect('personal', action, {sessions: f.sessions, connector: {assertWorker: noGate, connect: f.siteConnect}}), /session verified/);
        assert.equal(f.site.calls.some(call => call.method === 'consent.request'), false);
        assert.deepEqual(tree(f.directory), before);
    }
});

// ---- the Hilton 15-minute cache -----------------------------------------------------------------

const query: HotelQuery = {source: 'hilton', profile: 'transport', destination: 'Miami, FL, United States', checkIn: '2026-11-23', checkOut: '2026-11-26', occupancy: [{adults: 1, childAges: []}], currency: 'USD', payments: ['cash']};
test('the profile cache serves a repeat without a browser, also inside the attempt interval; refresh goes live', async t => {
    const f = await localFixture(t, 'hilton', {bound: false});
    const salt = 'b'.repeat(64);
    hiltonState.establishHotelBrowserBinding(f.directory, {version: 1, source: 'hilton', profile: 'transport', extensionId: f.connection.extensionId, establishedAt: 1, salt, identityDigest: createHash('sha256').update(salt + '\0' + member).digest('hex')});
    const pages = new FixtureOperation({});
    t.after(() => pages.close());
    let admissions = 0;
    const connect = async (options: {hello: {clientId: string}}) => {
        const reference = {owner: {clientId: options.hello.clientId, operationId: randomHex(), epoch: randomHex()}, resumeProof: 'f'.repeat(64), deadline: 0};
        return {async open(params: {durationMs?: number}) { admissions++; reference.deadline = Date.now() + (params.durationMs ?? 60000); return reference; },
            call: async (_reference: unknown, method: any, params: any, options: any) => pages.call(method, params, options),
            async resume() { return {state: 'active', deadline: reference.deadline, creationStopped: false}; },
            async cancel() { return {cancelled: true, effects: 'none', cleanup: 'complete'}; }, async finish() { return {closed: true, cleanup: 'complete'}; }, async close() {}} as any;
    };
    const connector = {assertWorker: noGate, sessions: f.sessions, connect};
    const live = await searchHilton(query, {connector});
    assert.equal(live.cached, false); assert.equal(admissions, 1);
    const again = await searchHilton(query, {connector});
    assert.equal(again.cached, true); assert.equal(admissions, 1, 'the repeat opened no operation');
    assert.equal(again.accountProvenance.method, 'profile-historical-capture');
    // The attempt record is a rate-limit fact, not a cache blocker; a hit never changes it.
    await f.suppress();
    const attempt = authAttemptState.readAuthAttempt(f.directory, 'hilton', 'transport');
    assert.equal((await searchHilton(query, {connector})).cached, true); assert.equal(admissions, 1);
    assert.deepEqual(authAttemptState.readAuthAttempt(f.directory, 'hilton', 'transport'), attempt);
    const refreshed = await searchHilton(query, {connector, refresh: true});
    assert.equal(refreshed.cached, false); assert.equal(admissions, 2);
});
test('a changed request never reuses another request\'s cache entry; binding files do not matter', async t => {
    const f = await localFixture(t, 'hilton', {bound: false});
    const bind = (salt: string) => hiltonState.establishHotelBrowserBinding(f.directory, {version: 1, source: 'hilton', profile: 'transport', extensionId: f.connection.extensionId, establishedAt: 1, salt, identityDigest: createHash('sha256').update(salt + '\0' + member).digest('hex')});
    bind('b'.repeat(64));
    const all: FixtureOperation[] = [];
    let pages = new FixtureOperation({});
    t.after(() => { for (const p of all) p.close(); });
    let admissions = 0;
    const connect = async (options: {hello: {clientId: string}}) => {
        const reference = {owner: {clientId: options.hello.clientId, operationId: randomHex(), epoch: randomHex()}, resumeProof: 'f'.repeat(64), deadline: 0};
        return {async open(params: {durationMs?: number}) { admissions++; pages = new FixtureOperation({}); all.push(pages); reference.deadline = Date.now() + (params.durationMs ?? 60000); return reference; },
            call: async (_reference: unknown, method: any, params: any, options: any) => pages.call(method, params, options),
            async resume() { return {state: 'active', deadline: reference.deadline, creationStopped: false}; },
            async cancel() { return {cancelled: true, effects: 'none', cleanup: 'complete'}; }, async finish() { return {closed: true, cleanup: 'complete'}; }, async close() {}} as any;
    };
    const connector = {assertWorker: noGate, sessions: f.sessions, connect};
    await searchHilton(query, {connector}); assert.equal(admissions, 1);
    assert.equal((await searchHilton(query, {connector})).cached, true); assert.equal(admissions, 1);
    for (const [label, change] of [['destination', {destination: 'Miami, FL, USA'}], ['dates', {checkOut: '2026-11-27'}], ['payments', {payments: ['cash', 'points']}]] as const) {
        const seen: number = admissions;
        assert.equal((await searchHilton({...query, ...change} as HotelQuery, {connector})).cached, false, label); assert.equal(admissions, seen + 1, label);
    }
    const distant: number = admissions;
    assert.equal((await searchHilton(query, {connector, maxDistanceKm: 20})).cached, false, 'distance'); assert.equal(admissions, distant + 1);
    // No account is part of the key: replacing the legacy binding file changes nothing.
    fs.rmSync(path.join(f.bridge, 'account.json')); bind('c'.repeat(64));
    const rebound: number = admissions;
    assert.equal((await searchHilton(query, {connector})).cached, true, 'binding ignored'); assert.equal(admissions, rebound);
});
void identity; void marriottState;

// Review cea6f21 [P2]: the escalation keeps the original absolute deadline; once confirmed cleanup
// of the shared search has used it up, no authentication operation opens.
test('a search never reopens once the shared operation cleanup exhausts the original deadline', async t => {
    const {bounds} = await import('../../browser-extension/src/hotel/connector/contract.js');
    const f = await localFixture(t, 'hilton'), real = Date.now.bind(Date);
    let offset = 0, proofs = 0, work = 0;
    t.mock.method(Date, 'now', () => real() + offset);
    f.hooks.proof = async (operation, salt) => ++proofs === 1 ? {status: 'signed-out'} : f.authenticated(operation, salt);
    f.hooks.event = async event => { if (event === 'cancel') offset += bounds.operationDefaultMs + 1000; };
    await assert.rejects(runWork({source: 'hilton', profile: 'transport', action: 'search', methods: ['human.wait'], driver: () => f.driver, seams: {assertWorker: noGate, sessions: f.sessions, connect: f.connect, credentials: spy().credentials}}, async () => ++work), codeOf('HOTEL_SEARCH_TIMEOUT'));
    assert.equal(f.events.filter(event => event === 'admission').length, 1); assert.equal(work, 0);
});
test('the reopened authentication operation inherits the remaining original budget, not a fresh one', async t => {
    const f = await localFixture(t, 'hilton'), durations: number[] = [];
    let proofs = 0;
    f.hooks.proof = async (operation, salt) => ++proofs === 1 ? {status: 'signed-out'} : f.authenticated(operation, salt);
    f.hooks.event = async (event, params) => { if (event === 'admission') durations.push((params as {durationMs: number}).durationMs); };
    await runWork({source: 'hilton', profile: 'transport', action: 'search', methods: ['human.wait'], driver: () => f.driver, seams: {assertWorker: noGate, sessions: f.sessions, connect: f.connect, credentials: spy().credentials}}, async () => 1);
    assert.equal(durations.length, 2); assert.ok(durations[1]! <= durations[0]!, JSON.stringify(durations));
});
