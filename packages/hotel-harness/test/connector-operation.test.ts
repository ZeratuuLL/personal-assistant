import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {LocalHotelOperation} from '../src/connector/operation.js';
import {LocalHotelState} from '../src/connector/state.js';
import {Sessions} from '../src/session.js';
import {ConnectorError} from '../src/connector/client.js';
import {HotelError} from '../src/errors.js';
import {connectorSidecarName} from '../src/connector/client-discovery.js';
import {localFixture, TrackedSessions} from './fixtures/connector-operation.js';
import {fixture as transportFixture} from '../../browser-extension/test/fixtures/hotel-connector-transport.js';
import {writePrivateJSON} from './fixtures/host.js';
import {freePort, processHolder} from './fixtures/credential-admission.js';
import {randomHex} from '../../browser-extension/src/hotel/connector/transport/wire.js';
import {acceptsRefusalDiagnostic, negotiate} from '../../browser-extension/src/hotel/connector/contract.js';

for (const version of ['1.0.0', '2.4.1']) test(`G1 N4 CLI logic ${version} uses the same connector without modifying installation or state`, async t => {
    const f = await localFixture(t, 'hilton');
    const files = ['connection.json', 'hotel.json', 'account.json', connectorSidecarName].map(name => path.join(f.bridge, name));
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
        // Hilton's target is its transport; IHG/Marriott read the transport without its lock.
        assert.deepEqual(new Set(locks), new Set([`${source}/${f.profile}`]));
        assert.ok(f.events.includes('admission')); assert.ok(f.events.includes('human.wait')); assert.ok(f.events.includes('accessor'));
    } finally {await op.close();}
});
for (const source of ['ihg', 'marriott'] as const) {
    test(`2.8.1 a bare Hilton transport-lock holder no longer blocks ${source} ordinary transactions`, async t => {
        const f = await localFixture(t, source, {realLocks: true}), op = await f.open();
        try {
            await f.sessions.locked('hilton', 'transport', async () => {
                await op.call('operation.state', {});
                await op.waitForHuman({kind: 'tab', id: 'a'.repeat(32)});
                await f.state.snapshot();
            });
        } finally {await op.close();}
    });
    test(`2.8.1 a real ${source} target-lock holder still fails its transactions at once with PROFILE_BUSY`, async t => {
        const f = await localFixture(t, source, {realLocks: true}), op = await f.open();
        try {
            await f.sessions.locked(source, 'personal', async () => {
                const started = Date.now();
                await assert.rejects(op.call('operation.state', {}), {code: 'PROFILE_BUSY'});
                await assert.rejects(f.state.snapshot(), {code: 'PROFILE_BUSY'});
                assert.ok(Date.now() - started < 5000);
            });
        } finally {await op.close(true);}
    });
    test(`2.8.1 ${source} ordinary transactions do not take credential admission`, async t => {
        const port = await freePort(), f = await localFixture(t, source, {port}), op = await f.open();
        const holder = await processHolder(port);
        try {
            assert.equal(holder.state, 'held');
            await op.call('operation.state', {});
            await op.waitForHuman({kind: 'tab', id: 'a'.repeat(32)});
        } finally {await holder.release(); await op.close();}
    });
}
test('2.8.1 a Hilton transaction waits at admission, before its file-lock attempt, then proceeds after the delivery settles', async t => {
    const port = await freePort(), f = await localFixture(t, 'hilton', {port}), op = await f.open();
    const locks = (f.sessions as TrackedSessions).acquisitions;
    const holder = await processHolder(port);
    try {
        assert.equal(holder.state, 'held');
        const before = locks.length;
        let done = false;
        const call = op.call('operation.state', {}).finally(() => {done = true;});
        await new Promise(resolve => setTimeout(resolve, 300));
        assert.equal(done, false);
        assert.equal(locks.length, before, 'no Hilton file-lock attempt while waiting for admission');
        assert.equal(f.events.includes('operation.state'), false);
        await holder.release();
        await call;
        assert.ok(locks.length > before);
        assert.ok(f.events.includes('operation.state'));
    } finally {await holder.release(); await op.close();}
});
test('2.8.1 a Hilton transaction meets a native IHG delivery (endpoint and real transport lock held) by waiting, never PROFILE_BUSY, while IHG ordinary work continues', async t => {
    const port = await freePort(), f = await localFixture(t, 'ihg', {realLocks: true, port});
    const hilton = await LocalHotelOperation.open({state: new LocalHotelState('hilton', 'transport', f.sessions), logicVersion: '1.0.0', purpose: 'search', requiredMethods: [], connect: f.connect});
    const ihg = await f.open();
    const holder = await processHolder(port);
    try {
        assert.equal(holder.state, 'held');
        let release!: () => void;
        const nativeLocks = new Promise<void>(resolve => {release = resolve;});
        let locked!: () => void;
        const nativeHeld = new Promise<void>(resolve => {locked = resolve;});
        // The stand-in native accessor: the real Hilton transport lock for the delivery's lifetime.
        const native = f.sessions.locked('hilton', 'transport', async () => {locked(); await nativeLocks;});
        await nativeHeld;
        let done = false;
        const call = hilton.call('operation.state', {}).finally(() => {done = true;});
        // The other source keeps working during the delivery.
        await ihg.call('operation.state', {});
        await ihg.waitForHuman({kind: 'tab', id: 'a'.repeat(32)});
        assert.equal(done, false);
        // The accessor exits: native locks first, then the harness permit with the child close.
        release(); await native;
        await holder.release();
        await call;
    } finally {await holder.release(); await ihg.close(); await hilton.close();}
});
test('2.8.1 a Hilton admission wait ends at the original operation deadline or on cancellation, with no file-lock attempt', async t => {
    for (const stop of ['timeout', 'cancelled'] as const) {
        const port = await freePort(), f = await localFixture(t, 'hilton', {port}), controller = new AbortController();
        const op = await f.open({durationMs: 1500, signal: controller.signal}), locks = (f.sessions as TrackedSessions).acquisitions;
        const holder = await processHolder(port);
        try {
            const before = locks.length, started = Date.now();
            const call = op.call('operation.state', {});
            call.catch(() => undefined);
            if (stop === 'cancelled') setTimeout(() => controller.abort(), 200);
            await assert.rejects(call, {code: stop});
            assert.ok(Date.now() - started < 2500, 'never extended past the original deadline');
            assert.equal(locks.length, before);
            assert.equal(f.events.includes('operation.state'), false);
        } finally {await holder.release(); await op.close(true);}
    }
});
test('2.8.1 an endpoint repointed while a Hilton transaction waits for admission is terminal drift, not a switch of endpoint', async t => {
    const port = await freePort(), f = await localFixture(t, 'hilton', {port}), op = await f.open();
    const holder = await processHolder(port);
    try {
        const call = op.call('operation.state', {});
        call.catch(() => undefined); // asserted below; the rejection may arrive while the holder exits
        await new Promise(resolve => setTimeout(resolve, 150));
        const file = path.join(f.bridge, 'connection.json'), value = JSON.parse(fs.readFileSync(file, 'utf8'));
        value.port = port + 20; fs.writeFileSync(file, JSON.stringify(value), {mode: 0o600});
        await holder.release();
        await assert.rejects(call, {code: 'PROFILE_MISMATCH'});
        assert.equal(f.events.includes('operation.state'), false);
    } finally {await holder.release(); await op.close(true);}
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
        if (['connect', 'admission', 'human.wait'].includes(event)) await f.sessions.locked('marriott', 'personal', async () => f.sessions.locked('hilton', 'transport', async () => {}));
    };
    const op = await f.open();
    try {
        await op.waitForHuman({kind: 'tab', id: 'a'.repeat(32)});
        await op.outsideLocks(async () => f.sessions.locked('marriott', 'personal', async () => f.sessions.locked('hilton', 'transport', async () => {})));
    } finally {await op.close();}
});
for (const boundary of ['connect', 'admission', 'human.wait', 'accessor']) test(`G4/G6 state drift during ${boundary} is revalidated before continuation`, async t => {
    const f = await localFixture(t, 'marriott');
    const mutate = () => {const file = path.join(f.bridge, 'connection.json'), value = JSON.parse(fs.readFileSync(file, 'utf8')); value.token = '9'.repeat(64); fs.writeFileSync(file, JSON.stringify(value));};
    f.hooks.event = async event => {if (event === boundary) mutate();};
    if (boundary === 'connect' || boundary === 'admission') await assert.rejects(f.open(), {code: 'PROFILE_MISMATCH'});
    else {
        const op = await f.open();
        try {
            await assert.rejects(boundary === 'human.wait' ? op.waitForHuman({kind: 'tab', id: 'a'.repeat(32)}) : op.outsideLocks(async () => mutate()), {code: 'PROFILE_MISMATCH'});
        } finally {await op.close(true);}
    }
});
test('B5-1 concurrent calls on one operation never contend with themselves for the real profile lock', async t => {
    const f = await localFixture(t, 'hilton', {realLocks: true}), op = await f.open();
    const outcome = (p: Promise<unknown>) => p.then(() => 'ok', (error: {code?: string}) => String(error?.code));
    const codes: string[] = [];
    try {
        for (let i = 0; i < 20; i++) codes.push(...await Promise.all([outcome(op.call('operation.state', {})), outcome(op.call('operation.state', {}))]));
    } finally {await op.close();}
    assert.deepEqual(codes, Array(40).fill('ok'));
});
test('B5-1 a real lock held by another holder still fails at once with PROFILE_BUSY (Hilton: after its admission)', async t => {
    const f = await localFixture(t, 'hilton', {realLocks: true}), op = await f.open();
    try {
        let started = 0, ended = 0;
        await f.sessions.locked('hilton', 'transport', async () => {
            started = Date.now();
            await assert.rejects(op.call('operation.state', {}), {code: 'PROFILE_BUSY'});
            ended = Date.now();
        });
        assert.ok(ended - started < 5000);
    } finally {await op.close(true);}
});
test('G4 operation deadline includes admission and reconnect cannot renew it', async t => {
    const f = await localFixture(t, 'hilton'), op = await f.open({durationMs: 15000});
    try {
        const before = op.reference;
        await op.reconnect();
        assert.deepEqual(op.reference, before);
        assert.equal(f.events.filter(event => event === 'admission').length, 1);
        assert.equal(f.events.filter(event => event === 'resume').length, 1);
    } finally {await op.close();}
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
test('G4 human progress and explicit reconnect share one absolute fifteen-minute window', async t => {
    t.mock.timers.enable({apis: ['Date'], now: Date.now()});
    const f = await localFixture(t, 'hilton'), op = await f.open();
    const durations: number[] = [];
    f.hooks.event = async (event, params) => {if (event === 'human.wait') durations.push((params as {durationMs: number}).durationMs);};
    try {
        await op.waitForHuman({kind: 'tab', id: 'a'.repeat(32)});
        t.mock.timers.tick(899000);
        await op.reconnect();
        await op.waitForHuman({kind: 'tab', id: 'a'.repeat(32)});
        assert.deepEqual(durations, [900000, 1000]);
        t.mock.timers.tick(1001);
        await assert.rejects(op.waitForHuman({kind: 'tab', id: 'a'.repeat(32)}), {code: 'timeout'});
        assert.equal(durations.length, 2);
    } finally {await op.close();}
});
test('G4 an unresolved retained IHG reference prohibits creation until the ledger answers; the transport epoch is not local authority', async t => {
    const f = await localFixture(t, 'ihg'), op = await f.open();
    const create = () => op.call('tab.create', {route: 'ihg.home', href: 'https://www.ihg.com/hotels/us/en/reservation', intentId: randomHex()});
    try {
        const ref = await op.retain({kind: 'tab', id: 'a'.repeat(32)});
        // A locally invalid reference never reaches the ledger and blocks creation.
        await assert.rejects(op.adopt({...ref, purpose: 'other' as never}), {code: 'retained-resource-unresolved'});
        assert.equal(f.events.includes('tab.adopt'), false);
        await assert.rejects(create(), {code: 'retained-resource-unresolved'});
        assert.equal(f.events.includes('tab.create'), false);
        // A different transport epoch (every new worker has one) is presented to the ledger.
        await op.adopt({...ref, epoch: '0'.repeat(32)});
        assert.equal(f.events.filter(e => e === 'tab.adopt').length, 1);
        // A connection failure leaves the anchor unresolved...
        f.hooks.event = async event => {if (event === 'tab.adopt') throw new ConnectorError('effect-unknown');};
        await assert.rejects(op.adopt(ref), {code: 'effect-unknown'});
        await assert.rejects(create(), {code: 'retained-resource-unresolved'});
        assert.equal(f.events.includes('tab.create'), false);
        // ...while a ledger refusal lets the ledger decide a creation.
        f.hooks.event = async event => {if (event === 'tab.adopt') throw new ConnectorError('retained-resource-unresolved');};
        await assert.rejects(op.adopt(ref), {code: 'retained-resource-unresolved'});
        await create();
        assert.equal(f.events.includes('tab.create'), true);
    } finally {await op.close();}
});
test('G4 a definitive missing-reference answer permits one creation; uncertain answers do not', async t => {
    const f = await localFixture(t, 'ihg'), op = await f.open();
    const create = () => op.call('tab.create', {route: 'ihg.home', href: 'https://www.ihg.com/hotels/us/en/reservation', intentId: randomHex()});
    const creates = () => f.events.filter(e => e === 'tab.create').length;
    try {
        const ref = await op.retain({kind: 'tab', id: 'a'.repeat(32)});
        for (const uncertain of ['effect-unknown', 'timeout', 'network-error'] as const) {
            f.hooks.event = async event => {if (event === 'tab.adopt') throw new ConnectorError(uncertain);};
            await assert.rejects(op.adopt(ref), {code: uncertain});
            await assert.rejects(create(), {code: 'retained-resource-unresolved'}, uncertain);
        }
        assert.equal(creates(), 0);
        // The ledger holds no such anchor: the local reference is stale, and creation is the ledger's decision.
        f.hooks.event = async event => {if (event === 'tab.adopt') throw new ConnectorError('ownership-mismatch');};
        await assert.rejects(op.adopt(ref), {code: 'ownership-mismatch'});
        await create();
        assert.equal(creates(), 1);
    } finally {await op.close();}
});
test('Ruling 6 retained-reference adoption requires the identical 64-hex installation value carried by discovery', async t => {
    const f = await localFixture(t, 'ihg'), op = await f.open();
    try {
        const ref = await op.retain({kind: 'tab', id: 'a'.repeat(32)});
        assert.equal(ref.installationId, f.discovery.installationId); assert.match(ref.installationId, /^[a-f0-9]{64}$/);
        for (const installationId of [ref.installationId.slice(0, 32), ref.installationId.toUpperCase(), 'a'.repeat(64), ref.installationId + '0']) {
            f.events.length = 0;
            await assert.rejects(op.adopt({...ref, installationId}), {code: 'retained-resource-unresolved'});
            assert.equal(f.events.includes('tab.adopt'), false);
        }
        f.events.length = 0;
        await op.adopt(ref);
        assert.equal(f.events.includes('tab.adopt'), true);
    } finally {await op.close();}
});

test('N4 refuses checkout and symlinked-checkout private state before creating profiles', async t => {
    const f = await localFixture(t, 'hilton');
    const checkout = path.join(f.root, 'checkout'); fs.mkdirSync(checkout); fs.mkdirSync(path.join(checkout, '.git'));
    const link = path.join(f.root, 'link'); fs.symlinkSync(checkout, link);
    for (const directory of [checkout, link]) assert.throws(() => new LocalHotelState('hilton', 'personal', new Sessions(path.join(directory, 'private'))), {code: 'PROFILE_MISMATCH'});
    assert.deepEqual(fs.readdirSync(checkout), ['.git']);
});
test('G1/G4 N4 uses the real N1 typed client for two logic versions and explicit same-owner resume', async () => {
    const f = await transportFixture();
    const sessions = new TrackedSessions(path.join(f.root, 'profiles'));
    const directory = sessions.ensure('hilton', 'transport'), root = path.join(directory, '.hotel-browser-bridge');
    fs.mkdirSync(root, {mode: 0o700}); fs.mkdirSync(path.join(root, 'extension'), {mode: 0o700});
    for (const file of ['connection.json', connectorSidecarName]) fs.copyFileSync(path.join(f.root, file), path.join(root, file));
    writePrivateJSON(path.join(root, 'hotel.json'), {version: 2, source: 'hilton', profile: 'transport'});
    const original = fs.readFileSync(path.join(root, 'connection.json'), 'utf8');
    try {
        f.transport.wake();
        for (const logicVersion of ['1.0.0', '2.4.1']) {
            const op = await LocalHotelOperation.open({state: new LocalHotelState('hilton', 'transport', sessions), logicVersion, purpose: 'search', requiredMethods: [], admissionMs: 6000});
            try {
                const ref = op.reference;
                assert.equal((await op.call('operation.state', {})).state, 'active');
                await op.reconnect();
                assert.deepEqual(op.reference, ref);
                assert.equal((await op.call('operation.state', {})).state, 'active');
            } finally {await op.close();}
        }
        assert.equal(fs.readFileSync(path.join(root, 'connection.json'), 'utf8'), original);
        assert.deepEqual(fs.readdirSync(path.join(root, 'extension')), []);
    } finally {await f.close();}
});
test('B2-C a stop during the closing revalidation never replaces the work failure, and never publishes a late success', async t => {
    for (const outcome of ['failed', 'succeeded'] as const) {
        const f = await localFixture(t, 'hilton'), controller = new AbortController(), op = await f.open({signal: controller.signal});
        const sessions = f.sessions as TrackedSessions, locked = sessions.locked.bind(sessions);
        let armed = false;
        // The first transaction after the work settles is the closing revalidation; the stop arrives inside it.
        sessions.locked = (async (...args: Parameters<typeof locked>) => {if (armed) {armed = false; controller.abort();} return locked(...args);}) as typeof sessions.locked;
        const work = new HotelError('SITE_CHANGED', 'hilton-booking-hotel-1-reads-2');
        try {
            const result = op.outsideLocks(async () => {armed = true; if (outcome === 'failed') throw work; return 'late';});
            if (outcome === 'failed') await assert.rejects(result, error => error === work);
            else await assert.rejects(result, {code: 'cancelled'});
            assert.equal(controller.signal.aborted, true);
            await assert.rejects(op.outsideLocks(async () => assert.fail('no continuation after the stop')), {code: 'cancelled'});
        } finally {await op.close(true);}
    }
});
test('B2-C a drift or lock failure in the closing revalidation still wins over the work failure', async t => {
    const f = await localFixture(t, 'hilton'), op = await f.open();
    const mutate = () => {const file = path.join(f.bridge, 'connection.json'), value = JSON.parse(fs.readFileSync(file, 'utf8')); value.token = '9'.repeat(64); fs.writeFileSync(file, JSON.stringify(value));};
    try {
        await assert.rejects(op.outsideLocks(async () => {mutate(); throw new HotelError('SITE_CHANGED', 'hilton-booking-hotel-1-reads-2');}), {code: 'PROFILE_MISMATCH'});
    } finally {await op.close(true);}
});

for (const first of ['revalidation', 'admission'] as const) test(`2.8.1 Hilton credential admission and an overlapping ${first === 'revalidation' ? 'earlier revalidation' : 'later revalidation'} on one operation never deadlock`, async t => {
    const port = await freePort(), f = await localFixture(t, 'hilton', {port}), op = await f.open({durationMs: 20000});
    const holder = await processHolder(port);
    const revalidate = f.state.revalidate.bind(f.state);
    let entered!: () => void;
    const inState = new Promise<void>(resolve => {entered = resolve;});
    f.state.revalidate = (async (...args: Parameters<typeof revalidate>) => {entered(); return revalidate(...args);}) as typeof f.state.revalidate;
    try {
        let revalidation: Promise<void>, admission: Promise<void>;
        if (first === 'revalidation') {
            revalidation = op.revalidate();
            await inState; // barrier: the earlier transaction is waiting for the endpoint without a permit
            admission = op.admitCredential();
        } else {
            admission = op.admitCredential();
            revalidation = op.revalidate();
        }
        revalidation.catch(() => undefined); admission.catch(() => undefined);
        await new Promise(resolve => setTimeout(resolve, 200));
        const started = Date.now();
        await holder.release();
        await Promise.all([revalidation, admission]);
        assert.ok(Date.now() - started < 3000, 'both proceed once the external holder releases');
        op.releaseCredential();
    } finally {await holder.release(); await op.close(true);}
});
test('2.8.1 a Hilton provisional discovery that does not authenticate is refused before joining admission', async t => {
    const port = await freePort(), f = await localFixture(t, 'hilton', {port});
    const file = path.join(f.bridge, connectorSidecarName), value = JSON.parse(fs.readFileSync(file, 'utf8'));
    value.proof = '0'.repeat(64); fs.writeFileSync(file, JSON.stringify(value), {mode: 0o600});
    const holder = await processHolder(port);
    try {
        const started = Date.now();
        await assert.rejects(f.open({durationMs: 20000}), {code: 'access-denied'});
        assert.ok(Date.now() - started < 2000, 'no wait at an endpoint selected by unauthenticated discovery');
        assert.equal(f.events.includes('connect'), false);
    } finally {await holder.release();}
});
test('2.8.1 independent default fixtures have independent admission endpoints', async t => {
    const ihg = await localFixture(t, 'ihg'), hilton = await localFixture(t, 'hilton');
    assert.notEqual(ihg.connection.port, hilton.connection.port);
    const op = await ihg.open();
    try {
        await op.admitCredential();
        const other = await hilton.open({durationMs: 2000});
        await other.call('operation.state', {});
        await other.close();
    } finally {op.releaseCredential(); await op.close(true);}
});

for (const source of ['hilton', 'ihg', 'marriott'] as const) test(`2.8.1 ${source} native launch waits for an in-flight transaction of its operation to release the real target lock`, async t => {
    const port = await freePort(), f = await localFixture(t, source, {port, realLocks: true}), op = await f.open();
    const target = source === 'hilton' ? 'transport' : 'personal';
    const locked = f.sessions.locked.bind(f.sessions);
    let armed = false, held!: () => void, resume!: () => void;
    const inLock = new Promise<void>(resolve => {held = resolve;}), gate = new Promise<void>(resolve => {resume = resolve;});
    // Barrier: pause the next state transaction while it holds the real target lock.
    f.sessions.locked = (async (...[lockSource, lockProfile, work]: Parameters<typeof locked>) => locked(lockSource, lockProfile, async directory => {
        if (armed && lockSource === source) {armed = false; held(); await gate;}
        return work(directory);
    })) as typeof f.sessions.locked;
    try {
        await op.admitCredential();
        const id = randomHex();
        await op.reserveAttempt({ticket: {kind: 'credential-ticket', id}} as never);
        armed = true;
        const overlapping = op.revalidate();
        await inLock;
        let launched = false;
        // The stand-in accessor takes the same real, fail-fast target lock at launch.
        const native = op.nativeDelivery(id, () => {launched = true; return locked(source, target, async () => 'failed');});
        await new Promise(resolve => setTimeout(resolve, 200));
        assert.equal(launched, false, 'no launch while an earlier transaction holds the target lock');
        resume();
        await overlapping;
        assert.equal(await native, 'failed', 'never PROFILE_BUSY from self-contention');
        assert.equal(launched, true);
        op.releaseCredential();
    } finally {resume(); await op.close(true);}
});
