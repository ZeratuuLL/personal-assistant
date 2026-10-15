// B2-L: a tabs.create that outlives its caller deadline, on the composed runtime's Chrome
// model (no tabs permission, so the extension's own staging URL is hidden). Chrome's create is
// held with a barrier: Chrome creates the tab at once and only its reply is delayed. Nothing here
// sleeps for a bound. Synthetic Chrome only.
import test from 'node:test';
import assert from 'node:assert/strict';
import {chromeMock} from './fixtures/hotel-connector-runtime.js';
import {HotelTabLifecycle} from '../src/hotel/tab-lifecycle.js';
import {LifecycleDeadline} from '../src/hotel/tab-lifecycle-deadline.js';
import {ownedTabLedgerKey} from '../src/hotel/owned-tab-ledger.js';
import type {HotelBrowserApi} from '../src/hotel/runtime.js';

const extensionId = 'a'.repeat(32);
const within = (ms = 2000) => new LifecycleDeadline(Date.now() + ms);

async function setup({contexts = true} = {}) {
    const chrome = chromeMock({extensionId, pages: () => '<main></main>'});
    const tabs = chrome.api.tabs as any;
    // Chrome reports the extension's own documents to it without the tabs permission.
    if (contexts) (chrome.api.runtime as any).getContexts = async ({contextTypes, tabIds}: {contextTypes: string[]; tabIds: number[]}) =>
        contextTypes.includes('TAB') ? tabIds.map(id => chrome.tabs.get(id)).filter(tab => tab?.url?.startsWith('chrome-extension://' + extensionId + '/'))
            .map(tab => ({contextType: 'TAB', tabId: tab!.id, frameId: 0, documentUrl: tab!.url})) : [];
    // An unrelated tab that the lifecycle must never touch.
    const unrelated = (await tabs.create({windowId: 1, url: 'https://www.ihg.com/unrelated', active: false})).id as number;
    const calls: string[] = [];
    const create = tabs.create, update = tabs.update, get = tabs.get, remove = tabs.remove, query = tabs.query;
    let hold = false, release: (() => void) | undefined, fail: ((error: Error) => void) | undefined, held = () => {};
    tabs.create = (value: unknown) => {
        calls.push('create');
        if (!hold) return create(value);
        const created = create(value);
        held();
        return new Promise((resolve, reject) => { release = () => resolve(created); fail = reject; });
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
    // Hold Chrome's create reply past the caller deadline: the deadline expires once Chrome has
    // the call (no ledger write is in flight), the caller times out, and Chrome keeps creating.
    const timedOut = async () => {
        hold = true;
        const caller = within();
        held = () => caller.tighten(Date.now());
        await assert.rejects(lifecycle.create(owner, params, caller), {code: 'timeout'});
        hold = false;
        assert.deepEqual([intent().stage, intent().tabId], ['intent-recorded', null]);
    };
    // `orFaulted`: a cleanup deadline that expires around a ledger write may fault the ledger,
    // which refuses every later creation (fail closed) instead.
    const nextIhgRefused = async (orFaulted = false) => {
        const next = {...owner, operationId: 'f'.repeat(32)};
        if (orFaulted && lifecycle.ledger.epoch === undefined) return assert.rejects(lifecycle.register(next, 'ihg', within()), {code: 'epoch-unknown'});
        await lifecycle.register(next, 'ihg', within());
        await assert.rejects(lifecycle.create(next, {...params, intentId: '1'.repeat(32)}, within()), {code: 'retained-resource-unresolved'});
    };
    const owned = () => [...chrome.tabs.keys()].filter(id => id !== unrelated);
    // A human navigates the late tab elsewhere (not through the lifecycle); resolves at commit.
    const navigateAway = (url: string) => new Promise<void>(resolve => {
        chrome.onPage((id, committed) => { if (committed === url) resolve(); });
        void update(owned()[0], {url});
    });
    return {chrome, calls, lifecycle, owner, intent, unrelated, owned, timedOut, nextIhgRefused, navigateAway,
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
    assert.equal(await f.lifecycle.end(f.owner, within(300)), false);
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
    assert.equal(await f.lifecycle.end(f.owner, within(500)), false);
    assert.deepEqual([f.intent().tabId, f.intent().closed, f.intent().closing], [null, false, true]);
    assert.equal(f.calls.some(c => c.startsWith('remove:')), false);
    await f.nextIhgRefused(true);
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

test('late create: a late tab that navigated to a hidden foreign page is not closed', async () => {
    const f = await setup();
    await f.timedOut();
    await f.navigateAway('https://example.invalid/human-page');
    const shown = f.chrome.api.tabs.get as any;
    assert.deepEqual([(await shown(f.owned()[0])).url, (await shown(f.owned()[0])).status], [undefined, 'complete'], 'both URLs hidden');
    f.resolve();
    assert.equal(await f.lifecycle.end(f.owner, within()), false);
    assert.equal(f.owned().length, 1, 'the foreign page stays open');
    assert.equal(f.calls.some(c => c.startsWith('remove:')), false);
    assert.deepEqual([f.intent().tabId, f.intent().closed], [null, false]);
    await f.nextIhgRefused();
    untouched(f);
});

test('late create: without extension-context evidence the late tab is left alone', async () => {
    const f = await setup({contexts: false});
    await f.timedOut();
    f.resolve();
    assert.equal(await f.lifecycle.end(f.owner, within()), false);
    assert.equal(f.owned().length, 1);
    assert.equal(f.calls.some(c => c.startsWith('remove:')), false);
    untouched(f);
});
