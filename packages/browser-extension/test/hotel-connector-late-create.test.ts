// B2-L: a tabs.create that outlives its caller deadline, on the composed runtime's Chrome
// model (no tabs permission, so the extension's own staging URL is hidden). Chrome's create is
// held with a barrier; nothing here sleeps for a bound. Synthetic Chrome only.
import test from 'node:test';
import assert from 'node:assert/strict';
import {chromeMock} from './fixtures/hotel-connector-runtime.js';
import {HotelTabLifecycle} from '../src/hotel/tab-lifecycle.js';
import {LifecycleDeadline} from '../src/hotel/tab-lifecycle-deadline.js';
import {ownedTabLedgerKey} from '../src/hotel/owned-tab-ledger.js';
import type {HotelBrowserApi} from '../src/hotel/runtime.js';

const extensionId = 'a'.repeat(32);
const within = (ms = 2000) => new LifecycleDeadline(Date.now() + ms);

async function setup() {
    const chrome = chromeMock({extensionId, pages: () => '<main></main>'});
    const tabs = chrome.api.tabs as any;
    // An unrelated tab that the lifecycle must never touch.
    const unrelated = (await tabs.create({windowId: 1, url: 'https://www.ihg.com/unrelated', active: false})).id as number;
    const calls: string[] = [];
    const create = tabs.create, update = tabs.update, get = tabs.get, remove = tabs.remove, query = tabs.query;
    let hold = false, release: (() => void) | undefined, fail: ((error: Error) => void) | undefined;
    tabs.create = (value: unknown) => {
        calls.push('create');
        if (!hold) return create(value);
        return new Promise((resolve, reject) => { release = () => resolve(create(value)); fail = reject; });
    };
    tabs.update = (id: number, value: unknown) => { calls.push('update:' + id); return update(id, value); };
    tabs.get = (id: number) => { calls.push('get:' + id); return get(id); };
    let removeFails = false;
    tabs.remove = (id: number) => { calls.push('remove:' + id); return removeFails ? Promise.reject(new Error('remove failed')) : remove(id); };
    tabs.query = () => { calls.push('query'); return query(); };
    const lifecycle = new HotelTabLifecycle(chrome.api as unknown as HotelBrowserApi, 'b'.repeat(64));
    await lifecycle.ledger.ready;
    const owner = {clientId: 'c'.repeat(32), operationId: 'd'.repeat(32), epoch: lifecycle.ledger.epoch!};
    await lifecycle.register(owner, 'ihg', within());
    const params = {route: 'ihg.home', href: 'https://www.ihg.com/hotels/us/en/reservation', intentId: 'e'.repeat(32)} as const;
    const intent = () => (chrome.local[ownedTabLedgerKey] as any).operations.find((o: any) => o.owner.operationId === owner.operationId).intents[0];
    // Hold Chrome's create past a 100 ms caller deadline: the caller times out, Chrome keeps creating.
    const timedOut = async () => {
        hold = true;
        await assert.rejects(lifecycle.create(owner, params, within(100)), {code: 'timeout'});
        hold = false;
        assert.deepEqual([intent().stage, intent().tabId], ['intent-recorded', null]);
    };
    const nextIhgRefused = async () => {
        const next = {...owner, operationId: 'f'.repeat(32)};
        await lifecycle.register(next, 'ihg', within());
        await assert.rejects(lifecycle.create(next, {...params, intentId: '1'.repeat(32)}, within()), {code: 'retained-resource-unresolved'});
    };
    const owned = () => [...chrome.tabs.keys()].filter(id => id !== unrelated);
    return {chrome, calls, lifecycle, owner, intent, unrelated, owned, timedOut, nextIhgRefused,
        resolve: () => release!(), reject: () => fail!(new Error('create failed')), failRemove: () => { removeFails = true; }};
}

const untouched = (f: Awaited<ReturnType<typeof setup>>) => {
    assert.equal(f.chrome.tabs.has(f.unrelated), true);
    assert.equal(f.calls.some(c => c.endsWith(':' + f.unrelated)), false, 'no access to the unrelated tab');
    assert.equal(f.calls.filter(c => c === 'create').length, 1, 'exactly one tabs.create');
    assert.equal(f.calls.some(c => c.startsWith('update:')), false, 'no navigation after cancellation');
};

test('late create: settlement awaits Chrome\'s own create and closes the hidden staging tab', async () => {
    const f = await setup();
    await f.timedOut();
    const ended = f.lifecycle.end(f.owner, within());
    f.resolve();
    assert.equal(await ended, true);
    assert.deepEqual(f.owned(), [], 'the owned staging tab is closed');
    assert.deepEqual([f.intent().stage, f.intent().closed, f.intent().quarantined], ['staging-created', true, false]);
    untouched(f);
});

test('late create: an end that times out before Chrome resolves stays uncertain; a retry after it resolves closes the tab', async () => {
    const f = await setup();
    await f.timedOut();
    assert.equal(await f.lifecycle.end(f.owner, within(100)), false);
    await f.nextIhgRefused();
    f.resolve();
    assert.equal(f.owned().length, 1);
    assert.equal(await f.lifecycle.end(f.owner, within()), true);
    assert.deepEqual(f.owned(), []);
    assert.equal(f.intent().closed, true);
    untouched(f);
});

test('late create: a create that never resolves stays a bounded uncertain refusal', async () => {
    const f = await setup();
    await f.timedOut();
    assert.equal(await f.lifecycle.end(f.owner, within(150)), false);
    assert.deepEqual([f.intent().tabId, f.intent().closed, f.intent().closing], [null, false, true]);
    await f.nextIhgRefused();
    untouched(f);
});

test('late create: a rejected create stays uncertain', async () => {
    const f = await setup();
    await f.timedOut();
    const ended = f.lifecycle.end(f.owner, within());
    f.reject();
    assert.equal(await ended, false);
    assert.equal(f.intent().closed, false);
    await f.nextIhgRefused();
    untouched(f);
});

test('late create: a failed close stays uncertain and keeps the tab', async () => {
    const f = await setup();
    await f.timedOut();
    f.failRemove();
    const ended = f.lifecycle.end(f.owner, within());
    f.resolve();
    assert.equal(await ended, false);
    assert.equal(f.owned().length, 1);
    assert.deepEqual([f.intent().stage, f.intent().closed], ['staging-created', false]);
    await f.nextIhgRefused();
    untouched(f);
});

test('late create: a failed ledger write faults the lifecycle without closing anything', async () => {
    const f = await setup();
    await f.timedOut();
    const ended = f.lifecycle.end(f.owner, within());
    const local = f.chrome.api.storage.local as any;
    local.set = async () => { throw new Error('write failed'); };
    f.resolve();
    assert.equal(await ended, false);
    assert.equal(f.lifecycle.ledger.epoch, undefined, 'faulted');
    assert.equal(f.owned().length, 1);
    assert.equal(f.calls.some(c => c.startsWith('remove:')), false);
    untouched(f);
});

test('late create: a worker epoch change while Chrome creates quarantines the intent, with no sweep or adoption', async () => {
    const f = await setup();
    await f.timedOut();
    await f.lifecycle.ledger.startup();
    f.resolve();
    assert.equal(await f.lifecycle.end(f.owner, within()), false);
    assert.equal(f.owned().length, 1, 'the old-epoch tab is not closed');
    assert.deepEqual([f.intent().closed, f.intent().quarantined], [false, true]);
    assert.equal(f.calls.some(c => c === 'query' || c.startsWith('get:') || c.startsWith('remove:')), false, 'no sweep or adoption');
    untouched(f);
});
