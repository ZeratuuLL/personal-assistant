import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {ConnectorError} from '../src/connector/client.js';
import {LocalHotelOperation} from '../src/connector/operation.js';
import {LocalHotelState} from '../src/connector/state.js';
import {connectorSidecarName} from '../src/connector/client-discovery.js';
import {localFixture, TrackedSessions} from './fixtures/connector-operation.js';
import {fixture as transportFixture} from '../../browser-extension/test/fixtures/hotel-connector-transport.js';
import {writePrivateJSON} from './fixtures/host.js';
import {randomHex} from '../../browser-extension/src/hotel/connector/transport/wire.js';
import {acceptsRefusalDiagnostic, negotiate} from '../../browser-extension/src/hotel/connector/contract.js';

test('G1 N4 the CLI uses the connector without modifying installation or state', async t => {
    const version = '1.0.0';
    const f = await localFixture(t, 'hilton');
    const files = ['connection.json', 'hotel.json', connectorSidecarName].map(name => path.join(f.bridge, name));
    const before = files.map(file => fs.readFileSync(file, 'utf8'));
    const op = await f.open({logicVersion: version});
    await op.close();
    assert.deepEqual(files.map(file => fs.readFileSync(file, 'utf8')), before);
    assert.equal(op.hello.logicVersion, version);
    // 2.7.1: the ordinary-lane hello opts in to the error diagnostic and still negotiates the 1.0 connector.
    assert.deepEqual(op.hello.protocols, [{major: 1, minMinor: 0, maxMinor: 1}]);
    assert.equal(acceptsRefusalDiagnostic(op.hello), true);
    assert.deepEqual(negotiate(op.hello, f.discovery.connector), {ok: true, protocol: {major: 1, minor: 0}});
    assert.deepEqual(fs.readdirSync(path.join(f.bridge, 'extension')), []);
});
for (const incompatibility of ['protocol', 'capability']) test(`G1 N4 incompatible ${incompatibility} stops before admission without installation`, async t => {
    const f = await localFixture(t, 'hilton');
    const connector = incompatibility === 'protocol' ? {...f.discovery.connector, protocol: {major: 2, minor: 0}} :
        {...f.discovery.connector, capabilities: f.discovery.connector.capabilities.filter(value => value !== 'hotels.human.wait.v1')};
    await f.writeDiscovery({...f.discovery, connector});
    const before = fs.readFileSync(path.join(f.bridge, connectorSidecarName), 'utf8');
    await assert.rejects(f.open(), {code: 'update-required'});
    assert.deepEqual(f.events, []);
    assert.equal(fs.readFileSync(path.join(f.bridge, connectorSidecarName), 'utf8'), before);
});
for (const source of ['hilton', 'ihg', 'marriott'] as const) test(`2.8.1 G4/G6 ${source} transactions acquire only their own target lock and release before admission, human wait and accessor`, async t => {
    const f = await localFixture(t, source), op = await f.open();
    try {
        await op.waitForHuman({kind: 'tab', id: 'a'.repeat(32)});
        await op.outsideLocks(async () => {f.unlocked(); f.events.push('accessor');});
        const locks = (f.sessions as TrackedSessions).acquisitions;
        assert.ok(locks.length > 0);
        // Every provider reads the shared hotels connection without its lock.
        assert.deepEqual(new Set(locks), new Set([`${source}/${f.profile}`]));
        assert.ok(f.events.includes('admission')); assert.ok(f.events.includes('human.wait')); assert.ok(f.events.includes('accessor'));
    } finally {await op.close();}
});
for (const source of ['hilton', 'ihg', 'marriott'] as const) {
    test(`2.8.1 a shared hotels lock holder never blocks ${source} ordinary transactions`, async t => {
        const f = await localFixture(t, source, {realLocks: true}), op = await f.open();
        try {
            await f.sessions.locked('hotels', f.profile, async () => {
                await op.call('operation.state', {});
                await op.waitForHuman({kind: 'tab', id: 'a'.repeat(32)});
                await f.state.snapshot();
            });
        } finally {await op.close();}
    });
    test(`2.8.1 a real ${source} target-lock holder still fails its transactions at once with PROFILE_BUSY`, async t => {
        const f = await localFixture(t, source, {realLocks: true}), op = await f.open();
        try {
            await f.sessions.locked(source, f.profile, async () => {
                const started = Date.now();
                await assert.rejects(f.state.snapshot(), {code: 'PROFILE_BUSY'});
                assert.ok(Date.now() - started < 5000);
            });
        } finally {await op.close(true);}
    });
}
test('2.8.1 a Hilton transaction proceeds at once while an in-process IHG native delivery holds the shared hotels lock, and IHG ordinary work continues', async t => {
    const f = await localFixture(t, 'ihg', {realLocks: true}), ihg = await f.open(), id = randomHex();
    try {
        await ihg.admitCredential();
        await ihg.reserveAttempt({ticket: {kind: 'credential-ticket', id}} as never);
        let release!: () => void, locked!: () => void;
        const nativeLocks = new Promise<void>(resolve => {release = resolve;}), nativeHeld = new Promise<void>(resolve => {locked = resolve;});
        // The stand-in native accessor: the real target lock, then the shared hotels lock, for the delivery's lifetime.
        const native = ihg.nativeDelivery(id, () => f.sessions.locked('ihg', 'personal', () => f.sessions.locked('hotels', 'personal', async () => {locked(); await nativeLocks;})));
        await nativeHeld;
        // The same-name Hilton profile reads the same connection under its own lock only.
        assert.equal((await new LocalHotelState('hilton', 'personal', f.sessions).snapshot()).connectionRoot, f.bridge);
        await ihg.call('operation.state', {});
        ihg.releaseCredential();
        release(); await native;
    } finally {await ihg.close(true);}
});
test('2.8.1 reservation and native delivery require this operation\'s own admission', async t => {
    const f = await localFixture(t, 'hilton'), op = await f.open();
    try {
        await assert.rejects(op.reserveAttempt({ticket: {kind: 'credential-ticket', id: randomHex()}} as never), {code: 'unauthorized-action'});
        assert.throws(() => op.nativeDelivery(randomHex(), async () => 'failed'), {code: 'effect-unknown'});
        await op.admitCredential();
        await assert.rejects(op.admitCredential(), {code: 'unauthorized-action'}, 'one permit per operation');
        assert.throws(() => op.nativeDelivery(randomHex(), async () => 'failed'), {code: 'effect-unknown'}, 'no delivery before the exact reservation');
        op.releaseCredential();
        await assert.rejects(op.reserveAttempt({ticket: {kind: 'credential-ticket', id: randomHex()}} as never), {code: 'unauthorized-action'}, 'never after release');
    } finally {await op.close(true);}
});
test('G4 real profile locks are available to another transaction during browser admission and human waits', async t => {
    const f = await localFixture(t, 'marriott', {realLocks: true});
    f.hooks.event = async event => {
        if (['connect', 'admission', 'human.wait'].includes(event)) await f.sessions.locked('marriott', 'personal', async () => f.sessions.locked('hotels', 'personal', async () => {}));
    };
    const op = await f.open();
    try {
        await op.waitForHuman({kind: 'tab', id: 'a'.repeat(32)});
        await op.outsideLocks(async () => f.sessions.locked('marriott', 'personal', async () => f.sessions.locked('hotels', 'personal', async () => {})));
    } finally {await op.close();}
});
// Live round 3 (2026-10-18): three hotels searched in three separate processes while another
// source's native delivery held the shared lock. With one neutral connection no provider's
// transaction takes that lock, so the contention cannot arise.
test('live 3: a Hilton transaction proceeds while another process holds the shared hotels lock', async t => {
    const f = await localFixture(t, 'hilton', {realLocks: true}), op = await f.open();
    try {
        let acquired!: () => void, finish!: () => void;
        const ready = new Promise<void>(resolve => {acquired = resolve;}), finished = new Promise<void>(resolve => {finish = resolve;});
        // The other process: a real flock holder (its own helper child), released only after the snapshot.
        const holder = f.sessions.locked('hotels', 'transport', async () => {acquired(); await finished;});
        await ready;
        assert.equal((await f.state.snapshot()).source, 'hilton');
        finish(); await holder;
    } finally {await op.close(true);}
});
test('G4 shorter admitted deadline bounds accessor work, signals cancellation and never publishes a late result', async t => {
    t.mock.timers.enable({apis: ['Date'], now: Date.now()});
    const f = await localFixture(t, 'hilton'); f.hooks.acceptedDuration = 100;
    const op = await f.open({durationMs: 60000}); let signal: AbortSignal | undefined;
    try {
        assert.equal(op.deadline, op.reference.deadline);
        await assert.rejects(op.outsideLocks(async (current, deadline) => {
            signal = current; assert.equal(deadline, op.reference.deadline);
            return new Promise(() => {});
        }), {code: 'timeout'});
        assert.equal(signal?.aborted, true);
        await assert.rejects(op.outsideLocks(async () => assert.fail('no late continuation')), {code: 'timeout'});
    } finally {await op.close(true);}
});
test('G4 cancellation during admission cancels a late owner without redispatch', async t => {
    const f = await localFixture(t, 'hilton'), controller = new AbortController();
    let release!: () => void;
    const admitted = new Promise<void>(resolve => {release = resolve;});
    f.hooks.event = async event => {if (event === 'admission') {controller.abort(); await admitted;}};
    await assert.rejects(f.open({signal: controller.signal}), {code: 'cancelled'});
    release(); await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(f.events.filter(event => event === 'admission').length, 1);
    assert.ok(f.events.includes('cancel'));
});
test('G4 human progress shares one absolute ten-minute window', async t => {
    t.mock.timers.enable({apis: ['Date'], now: Date.now()});
    const f = await localFixture(t, 'hilton'), op = await f.open();
    const durations: number[] = [];
    f.hooks.event = async (event, params) => {if (event === 'human.wait') durations.push((params as {durationMs: number}).durationMs);};
    try {
        await op.waitForHuman({kind: 'tab', id: 'a'.repeat(32)});
        t.mock.timers.tick(599000);
        await op.waitForHuman({kind: 'tab', id: 'a'.repeat(32)});
        assert.deepEqual(durations, [600000, 1000]);
        t.mock.timers.tick(1001);
        await assert.rejects(op.waitForHuman({kind: 'tab', id: 'a'.repeat(32)}), {code: 'LOGIN_TIMEOUT'});
        assert.equal(durations.length, 2);
    } finally {await op.close();}
});
test('N1 a remote timeout well before the window\'s fixed end keeps its own outcome and never stops the operation as LOGIN_TIMEOUT', async t => {
    t.mock.timers.enable({apis: ['Date'], now: Date.now()});
    const f = await localFixture(t, 'hilton'), op = await f.open();
    f.hooks.event = async event => { if (event === 'human.wait') throw new ConnectorError('timeout'); };
    try {
        const end = op.beginHuman();
        await assert.rejects(op.waitForHuman({kind: 'tab', id: 'a'.repeat(32)}), (error: unknown) => error instanceof ConnectorError && error.code === 'timeout');
        assert.ok(Date.now() < end, 'the window had not ended');
        op.check(); // nothing stopped the operation as an expired window
        assert.equal(op.beginHuman(), end, 'the window is unchanged');
    } finally {await op.close(true);}
});
test('N1 the human phase fixes one end, keeps the working clock still throughout and reports a closed wait without cancelling', async t => {
    t.mock.timers.enable({apis: ['Date'], now: Date.now()});
    const f = await localFixture(t, 'hilton');
    // The connector reports the tab's confirmed disappearance.
    const connect: typeof f.connect = async options => {
        const client = await f.connect(options), call = client.call.bind(client) as (...args: unknown[]) => Promise<unknown>;
        return {...client, call: (async (...args: unknown[]) => { const result = await call(...args); return args[1] === 'human.wait' ? {ended: 'closed'} : result; }) as unknown as typeof client.call};
    };
    const op = await f.open({connect});
    try {
        const working = op.deadline, end = op.beginHuman();
        assert.equal(end, Date.now() + 600000);
        t.mock.timers.tick(120000);
        assert.equal(await op.waitForHuman({kind: 'tab', id: 'a'.repeat(32)}), 'closed');
        op.check(); // a closed wait is an observation: the operation stays live
        assert.equal(op.beginHuman(), end, 'the window is never restarted or extended');
        t.mock.timers.tick(60000);
        op.endHuman();
        assert.equal(op.humanMs, 180000); assert.equal(op.deadline, working + 180000, 'the phase time is outside the working time');
    } finally {await op.close();}
});
test('G1/G4 N4 uses the real N1 typed client', async () => {
    const f = await transportFixture();
    const sessions = new TrackedSessions(path.join(f.root, 'profiles'));
    sessions.ensure('hotels', 'transport'); const root = sessions.bridgeRoot('transport');
    fs.mkdirSync(root, {mode: 0o700}); fs.mkdirSync(path.join(root, 'extension'), {mode: 0o700});
    for (const file of ['connection.json', connectorSidecarName]) fs.copyFileSync(path.join(f.root, file), path.join(root, file));
    writePrivateJSON(path.join(root, 'hotel.json'), {version: 2, source: 'hotels', profile: 'transport'});
    const original = fs.readFileSync(path.join(root, 'connection.json'), 'utf8');
    try {
        f.transport.wake();
        const op = await LocalHotelOperation.open({state: new LocalHotelState('hilton', 'transport', sessions), logicVersion: '1.0.0', purpose: 'search', requiredMethods: [], admissionMs: 6000});
        try {assert.equal((await op.call('operation.state', {})).state, 'active');} finally {await op.close();}
        assert.equal(fs.readFileSync(path.join(root, 'connection.json'), 'utf8'), original);
        assert.deepEqual(fs.readdirSync(path.join(root, 'extension')), []);
    } finally {await f.close();}
});
