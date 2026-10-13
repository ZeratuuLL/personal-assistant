// P-I-1 (assigned to R-compose): a browser restart advances the ledger epoch and
// quarantines the retained IHG anchor. The anchor record is released only when
// Chrome proves its tab absent; a still-present tab stays quarantined.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createParams, lifecycleFixture, within} from './fixtures/hotel-lifecycle.js';

async function retainedThenRestart() {
    const f = lifecycleFixture(), owner = await f.operation(1, 'ihg');
    const first = await f.lifecycle.create(owner, createParams(1, 'ihg'), within());
    const {resource} = await f.lifecycle.retain(owner, first.tab, within());
    assert.equal(await f.lifecycle.end(owner, within()), true);
    const anchorTab = [...f.tabs.keys()][0]!;
    await f.reload(true); // browser restart: storage.session is gone
    assert.equal(f.saved.anchor?.state, 'quarantined');
    return {f, resource, anchorTab};
}

test('restart with the anchor tab gone: the quarantined anchor is released and IHG create succeeds', async () => {
    const {f, anchorTab} = await retainedThenRestart();
    await f.api.tabs.remove(anchorTab);
    const owner = await f.operation(2, 'ihg');
    const created = await f.lifecycle.create(owner, createParams(2, 'ihg'), within());
    assert.equal(created.owned, true);
    assert.equal(f.saved.anchor, null);
});

test('restart with the anchor tab present: IHG create and adopt stay refused and the tab is untouched', async () => {
    const {f, resource, anchorTab} = await retainedThenRestart();
    const owner = await f.operation(2, 'ihg');
    await assert.rejects(f.lifecycle.create(owner, createParams(2, 'ihg'), within()), {code: 'retained-resource-unresolved'});
    await assert.rejects(f.lifecycle.adopt(owner, resource, within()), {code: 'retained-resource-unresolved'});
    assert.ok(f.tabs.has(anchorTab));
    assert.equal(f.saved.anchor?.state, 'quarantined');
    assert.ok(!f.calls.some(call => call.name === 'remove'));
});

test('restart with the anchor tab gone: adoption alone never releases; the next IHG create does', async () => {
    const {f, resource, anchorTab} = await retainedThenRestart();
    await f.api.tabs.remove(anchorTab);
    const owner = await f.operation(2, 'ihg');
    await assert.rejects(f.lifecycle.adopt(owner, resource, within()), {code: 'retained-resource-unresolved'});
    assert.equal(f.saved.anchor?.state, 'quarantined');
    assert.equal((await f.lifecycle.create(owner, createParams(2, 'ihg'), within())).owned, true);
    assert.equal(f.saved.anchor, null);
});

test('an anchor quarantined within the current epoch (absent root at adoption) is not released', async () => {
    const f = lifecycleFixture(), owner = await f.operation(1, 'ihg');
    const first = await f.lifecycle.create(owner, createParams(1, 'ihg'), within());
    const {resource} = await f.lifecycle.retain(owner, first.tab, within());
    await f.lifecycle.end(owner, within());
    await f.api.tabs.remove([...f.tabs.keys()][0]!);
    const other = await f.operation(2, 'ihg');
    await assert.rejects(f.lifecycle.adopt(other, resource, within()), {code: 'retained-resource-unresolved'});
    await assert.rejects(f.lifecycle.create(other, createParams(2, 'ihg'), within()), {code: 'retained-resource-unresolved'});
});
