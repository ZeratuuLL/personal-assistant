import test from 'node:test';
import assert from 'node:assert/strict';
import { OwnedHotelTabs } from '../src/hotel/owned-tabs.js';
import { hotelTabFixture } from './fixtures/hotel-tabs.js';

function owner() {
    const f = hotelTabFixture();
    const controller = new AbortController();
    const tabs = new OwnedHotelTabs(f.api, controller.signal, 'https://www.hilton.com/*');
    return {...f, tabs, browserTabs: f.tabs, controller};
}

test('owned cleanup preserves unrelated tabs added to the same existing window', async () => {
    const f = owner();
    await f.tabs.initialize();
    const id = await f.tabs.openBlank();
    f.browserTabs.set(50, {id: 50, windowId: 1, url: 'https://unrelated.example/new'});
    const descendant = {id: 51, windowId: 1, openerTabId: id};
    f.browserTabs.set(51, descendant);
    for (const created of f.created) created(descendant);
    assert.equal(await f.tabs.close(), true);
    assert.deepEqual([...f.browserTabs.keys()], [1, 50]);
});

test('ownership snapshots cannot adopt an unrelated tab or remove ownership', async () => {
    const f = owner();
    await f.tabs.initialize();
    const id = await f.tabs.openBlank();
    const snapshot = f.tabs.ownedIds as Set<number>;
    snapshot.clear();
    snapshot.add(1);
    assert.equal(f.tabs.owns(id), true);
    assert.equal(f.tabs.owns(1), false);
    assert.equal(await f.tabs.closeOwned(1), 'failed');
    assert.equal(await f.tabs.close(), true);
    assert.deepEqual([...f.browserTabs.keys()], [1]);
});

test('common injection refuses unowned targets and discards a cancelled late result', async () => {
    const f = owner();
    await f.tabs.initialize();
    const id = await f.tabs.openBlank();
    const options = (tabId:number) => ({target: {tabId, documentIds: ['document-a']}, injectImmediately: true as const, world: 'ISOLATED' as const, func: () => 'ready', args: []});
    await assert.rejects(f.tabs.inject(options(1), 1000), {reason: 'site-changed'});
    assert.equal(f.injections.length, 0);
    const execute = f.api.scripting.executeScript;
    f.api.scripting.executeScript = async options => {
        const result = await execute(options);
        f.controller.abort();
        return result;
    };
    await assert.rejects(f.tabs.inject(options(id), 1000), {reason: 'cancelled'});
    assert.equal(await f.tabs.close(), true);
    assert.deepEqual([...f.browserTabs.keys()], [1]);
});
