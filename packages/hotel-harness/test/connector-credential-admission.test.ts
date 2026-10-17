import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import {admitCredentialDelivery, admissionRetryMs} from '../src/connector/credential-admission.js';
import {endpointFree, freePort, processHolder} from './fixtures/credential-admission.js';

// 2.8.1: the harness-only cross-process admission resource. Occupancy is an exclusively bound
// UDP socket at 127.0.0.1:<credentialPort>; the worker keeps TCP at the same number.

const settled = <T>(promise: Promise<T>) => {
    const state: {done: boolean; value?: T; error?: unknown} = {done: false};
    promise.then(value => {state.done = true; state.value = value;}, error => {state.done = true; state.error = error;});
    return state;
};
const tick = (ms = 0) => new Promise(resolve => setTimeout(resolve, ms));

test('2.8.1 admission excludes an independent process in both directions through the OS bind', async () => {
    const port = await freePort();
    // An independent process holds the endpoint: this process waits, then is admitted after release.
    const holder = await processHolder(port);
    assert.equal(holder.state, 'held');
    const owner = {};
    const waiting = settled(admitCredentialDelivery(port, {owner, deadline: Date.now() + 20000}));
    await tick(4 * admissionRetryMs);
    assert.equal(waiting.done, false, 'no admission while another process holds the endpoint');
    const released = Date.now();
    await holder.release();
    while (!waiting.done) await tick(5);
    assert.ok(waiting.value, String(waiting.error));
    assert.ok(Date.now() - released < 1000, 'the retry delay is short');
    // Reverse: this process's permit excludes another process.
    const other = await processHolder(port);
    assert.equal(other.state, 'EADDRINUSE');
    await other.release();
    waiting.value!.release(owner);
    await waiting.value!.released;
});

test('2.8.1 the worker TCP listener at the same number is unaffected by a held UDP permit', async () => {
    const port = await freePort(), owner = {};
    const permit = await admitCredentialDelivery(port, {owner, deadline: Date.now() + 5000});
    const server = net.createServer();
    await new Promise<void>((resolve, reject) => {server.once('error', reject); server.listen({host: '127.0.0.1', port, exclusive: true}, resolve);});
    await new Promise<void>(resolve => server.close(() => resolve()));
    permit.release(owner); await permit.released;
    assert.equal(await endpointFree(port), true);
});

test('2.8.1 expiry and cancellation before admission are the terminal timeout and cancellation; the original deadline is never extended', async () => {
    const port = await freePort(), owner = {};
    const held = await admitCredentialDelivery(port, {owner, deadline: Date.now() + 10000});
    try {
        const start = Date.now(), deadline = start + 300;
        await assert.rejects(admitCredentialDelivery(port, {owner: {}, deadline}), {code: 'timeout'});
        assert.ok(Date.now() - deadline < 250, 'expiry at the original deadline, no fresh window');
        const controller = new AbortController();
        const pending = admitCredentialDelivery(port, {owner: {}, deadline: Date.now() + 60000, signal: controller.signal});
        await tick(80); controller.abort();
        await assert.rejects(pending, {code: 'cancelled'});
        await assert.rejects(admitCredentialDelivery(port, {owner: {}, deadline: Date.now() - 1}), {code: 'timeout'});
        const aborted = new AbortController(); aborted.abort();
        await assert.rejects(admitCredentialDelivery(port, {owner: {}, deadline: Date.now() + 1000, signal: aborted.signal}), {code: 'cancelled'});
    } finally {held.release(owner); await held.released;}
    // Nothing was left bound by the abandoned waiters.
    assert.equal(await endpointFree(port), true);
});

test('2.8.1 in-process waiters are admitted in arrival order', async () => {
    const port = await freePort(), first = {};
    const holder = await admitCredentialDelivery(port, {owner: first, deadline: Date.now() + 10000});
    const order: number[] = [];
    const owners = [{}, {}, {}];
    const waiters = owners.map((owner, index) => admitCredentialDelivery(port, {owner, deadline: Date.now() + 10000}).then(permit => {order.push(index); return permit;}));
    await tick(3 * admissionRetryMs);
    assert.deepEqual(order, []);
    holder.release(first);
    for (const [index, waiter] of waiters.entries()) {
        const permit = await waiter;
        assert.deepEqual(order, Array.from({length: index + 1}, (_, i) => i));
        permit.release(owners[index]!);
    }
});

test('2.8.1 a permit is scoped to its owner and endpoint, unusable while native runs or after release, and released only when the native delivery settles', async () => {
    const port = await freePort(), owner = {}, other = {};
    const permit = await admitCredentialDelivery(port, {owner, deadline: Date.now() + 10000});
    permit.use(owner, port);
    assert.throws(() => permit.use(other, port), {code: 'effect-unknown'}, 'no reuse by another operation');
    assert.throws(() => permit.use(owner, port + 1), {code: 'PROFILE_MISMATCH'}, 'never another endpoint under the old permit');
    assert.throws(() => permit.native(other, async () => 'x'), {code: 'effect-unknown'});
    let finish!: (value: string) => void;
    const native = permit.native(owner, () => new Promise<string>(resolve => {finish = resolve;}));
    assert.throws(() => permit.use(owner, port), {code: 'effect-unknown'}, 'no state transaction while the accessor holds its native locks');
    assert.throws(() => permit.native(owner, async () => 'second'), {code: 'effect-unknown'}, 'one native delivery per permit');
    // The holder stops awaiting (a lost race, deadline or abort): the endpoint stays held.
    permit.release(owner);
    assert.equal(permit.live, false);
    await tick(3 * admissionRetryMs);
    assert.equal(await endpointFree(port), false, 'the permit stays held until the accessor promise settles');
    finish('failed');
    assert.equal(await native, 'failed');
    await permit.released;
    assert.equal(await endpointFree(port), true);
    assert.throws(() => permit.use(owner, port), {code: 'effect-unknown'}, 'no reuse after release');
    permit.release(owner); // idempotent for the owner
    assert.throws(() => permit.release(other), {code: 'effect-unknown'});
});

test('2.8.1 a native start that throws or rejects still settles and releases the endpoint', async () => {
    for (const fault of ['throw', 'reject'] as const) {
        const port = await freePort(), owner = {};
        const permit = await admitCredentialDelivery(port, {owner, deadline: Date.now() + 10000});
        const run = permit.native(owner, fault === 'throw' ? () => {throw Error('spawn failed');} : async () => {throw Error('child failed');});
        await assert.rejects(run);
        permit.release(owner);
        await permit.released;
        assert.equal(await endpointFree(port), true, fault);
    }
});

test('2.8.1 invalid endpoints are refused before any bind', async () => {
    for (const port of [0, 65536, 1.5, Number.NaN]) await assert.rejects(admitCredentialDelivery(port, {owner: {}, deadline: Date.now() + 1000}), {code: 'invalid-input'});
});

for (const stop of ['cancelled', 'timeout'] as const) test(`2.8.1 a ${stop} newest waiter never lets a later arrival overtake an older waiter`, async () => {
    const port = await freePort(), a = {}, b = {}, d = {};
    const holder = await admitCredentialDelivery(port, {owner: a, deadline: Date.now() + 10000});
    const order: string[] = [];
    const older = admitCredentialDelivery(port, {owner: b, deadline: Date.now() + 10000}).then(permit => {order.push('older'); return permit;});
    const controller = new AbortController();
    const newest = admitCredentialDelivery(port, {owner: {}, deadline: Date.now() + (stop === 'timeout' ? 150 : 10000), signal: controller.signal});
    if (stop === 'cancelled') setTimeout(() => controller.abort(), 100);
    await assert.rejects(newest, {code: stop});
    holder.release(a);
    const later = admitCredentialDelivery(port, {owner: d, deadline: Date.now() + 10000}).then(permit => {order.push('later'); return permit;});
    const first = await older;
    await tick(3 * admissionRetryMs);
    assert.deepEqual(order, ['older'], 'the later arrival waits behind the surviving older waiter');
    first.release(b);
    (await later).release(d);
    assert.deepEqual(order, ['older', 'later']);
});
