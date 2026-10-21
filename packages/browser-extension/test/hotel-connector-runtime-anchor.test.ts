// Accepted IHG anchor rule across ledger epoch changes (extension self-reload, browser
// restore). The retained anchor is reused only when its recorded top-level document is
// positively identified by a documentIds-targeted probe and its previous lease ended
// cleanly; otherwise the expired IHG metadata is retired at the next IHG tab.create without
// any read, navigation, injection by tab ID or close of the old tab, and one fresh anchor
// is created. Same-epoch behaviour is unchanged.
import test from 'node:test';
import assert from 'node:assert/strict';
import {ownedTabLedgerKey, type TabLedgerState} from '../src/hotel/owned-tab-ledger.js';
import {createParams, lifecycleFixture, pinProbe, within} from './fixtures/hotel-lifecycle.js';

type Fixture = ReturnType<typeof lifecycleFixture>;
async function retained() {
    const f = lifecycleFixture(), owner = await f.operation(1, 'ihg');
    const first = await f.lifecycle.create(owner, createParams(1, 'ihg'), within());
    const {resource} = await f.lifecycle.retain(owner, first.tab, within());
    assert.equal(await f.lifecycle.end(owner, within()), true);
    const anchorTab = [...f.tabs.keys()][0]!;
    return {f, owner, first, resource, anchorTab};
}
const mark = (f: Fixture) => ({calls: f.calls.length, attempted: f.attempted.length, executed: f.executed.length});
/** No effect of any kind on `id` after `from`: no tab read, update or remove, no injection by
 * tab ID, nothing executed (only documentIds-targeted attempts, which Chrome refuses). */
function untouched(f: Fixture, id: number, from: ReturnType<typeof mark>) {
    assert.ok(!f.calls.slice(from.calls).some(c => c.id === id), 'no tab API call on the old tab');
    assert.ok(f.attempted.slice(from.attempted).every(a => a.tabId !== id || a.documentIds !== undefined && a.frameIds === undefined), 'never injection by tab ID');
    assert.ok(!f.executed.slice(from.executed).some(e => e.tabId === id), 'nothing executed in the old tab');
}

test('retain captures the top-level document with the packaged pin probe, pinned to the validated URL', async () => {
    const {f, anchorTab} = await retained();
    assert.equal(f.saved.anchor?.documentId, f.documentOf(anchorTab));
    assert.deepEqual(f.attempted, [{tabId: anchorTab, frameIds: [0], documentIds: undefined, world: 'ISOLATED'}]);
    assert.equal(f.executed[0]!.func, pinProbe, 'the packaged reference itself, never a worker-defined function');
    assert.deepEqual(f.executed[0]!.args, [f.tabs.get(anchorTab)!.url]);
});

test('extension reload, same document: the clean anchor is recovered on the same physical tab with a new handle', async () => {
    const {f, first, resource, anchorTab} = await retained();
    await f.reload(true);
    assert.equal(f.saved.anchor?.state, 'quarantined');
    assert.equal(f.saved.anchor?.recoverable, true);
    const owner = await f.operation(2, 'ihg'), before = mark(f);
    const adopted = await f.lifecycle.adopt(owner, resource, within());
    assert.notEqual(adopted.tab.id, first.tab.id);
    assert.equal(await f.lifecycle.resolve(owner, adopted.tab, within()), anchorTab);
    await assert.rejects(f.lifecycle.resolve(owner, first.tab, within()), {code: 'ownership-mismatch'});
    assert.deepEqual(f.attempted.slice(before.attempted), [{tabId: anchorTab, documentIds: [f.documentOf(anchorTab)], frameIds: undefined, world: 'ISOLATED'}]);
    const probe = f.executed.at(-1)!;
    assert.equal(probe.func, pinProbe); assert.deepEqual(probe.args, ['']);
    assert.ok(!f.calls.slice(before.calls).some(c => ['create', 'remove', 'update'].includes(c.name)));
    const saved = f.saved;
    assert.equal(saved.anchor?.state, 'claimed'); assert.equal(saved.anchor?.epoch, saved.epoch);
    assert.equal(saved.anchor?.resource.id, resource.id, 'the retained resource ID is preserved');
    assert.ok(saved.operations.every(o => o.owner.epoch === saved.epoch), 'the expired owner is retired, not revived');
    // The recovered anchor settles and is retained again like any current-epoch anchor.
    const {resource: again} = await f.lifecycle.retain(owner, adopted.tab, within());
    assert.equal(again.id, resource.id);
    assert.equal(await f.lifecycle.end(owner, within()), true);
    const next = await f.operation(3, 'ihg');
    assert.equal(await f.lifecycle.resolve(next, (await f.lifecycle.adopt(next, again, within())).tab, within()), anchorTab);
    assert.equal(f.tabs.size, 1);
});

for (const situation of ['absent', 'restored', 'reused human tab', 'missing evidence', 'old-format record', 'unended lease', 'open sibling'] as const) test('epoch change, ' + situation + ': no recovery, no effect on the old tab, one fresh anchor', async () => {
    const f = lifecycleFixture(), owner = await f.operation(1, 'ihg');
    const first = await f.lifecycle.create(owner, createParams(1, 'ihg'), within());
    if (situation === 'missing evidence') f.setHook(point => { if (point === 'script') throw Error('Cannot access contents of the page.'); });
    const {resource} = await f.lifecycle.retain(owner, first.tab, within());
    f.setHook(() => {});
    if (situation === 'open sibling') {
        await f.lifecycle.create(owner, createParams(9, 'ihg'), within());
        f.setHook(point => { if (point === 'remove.before') throw Error('ambiguous'); });
        assert.equal(await f.lifecycle.end(owner, within()), false);
        f.setHook(() => {});
    } else if (situation !== 'unended lease') assert.equal(await f.lifecycle.end(owner, within()), true);
    const anchorTab = 10, url = f.tabs.get(anchorTab)!.url;
    if (situation === 'absent') { await f.reload(true); f.tabs.delete(anchorTab); }
    else if (situation === 'restored') await f.restore();
    else if (situation === 'reused human tab') { await f.restore({[anchorTab]: 77}); f.tabs.set(anchorTab, {id: anchorTab, windowId: 1, url, status: 'complete'}); }
    else if (situation === 'old-format record') {
        // Stranded by the earlier rule: already quarantined, without any provenance fields.
        await f.reload(true);
        const state = f.saved; delete state.anchor!.documentId; delete state.anchor!.recoverable; f.local[ownedTabLedgerKey] = state;
        await f.reload(true);
        assert.equal(f.saved.anchor?.recoverable, false);
    } else await f.reload(true);
    if (situation === 'missing evidence') assert.equal(f.saved.anchor?.documentId, undefined);
    if (situation === 'unended lease' || situation === 'open sibling') assert.equal(f.saved.anchor?.recoverable, false);
    const next = await f.operation(2, 'ihg'), before = mark(f), human = f.tabs.get(anchorTab) && {...f.tabs.get(anchorTab)!};
    await assert.rejects(f.lifecycle.adopt(next, resource, within()), {code: 'retained-resource-unresolved'});
    assert.equal(f.saved.anchor?.resource.id, resource.id, 'the record is kept until creation retires it');
    const created = await f.lifecycle.create(next, createParams(2, 'ihg'), within());
    assert.equal(created.owned, true);
    untouched(f, anchorTab, before);
    if (situation === 'open sibling') untouched(f, 11, before);
    if (human) assert.deepEqual(f.tabs.get(anchorTab), human);
    const saved = f.saved;
    assert.equal(saved.anchor, null);
    assert.ok(saved.operations.every(o => o.owner.epoch === saved.epoch), 'expired IHG operations and sibling intents are retired');
    assert.equal(f.calls.slice(before.calls).filter(c => c.name === 'create').length, 1);
    // The fresh anchor is an ordinary current-epoch anchor.
    const {resource: fresh} = await f.lifecycle.retain(next, created.tab, within());
    assert.equal(await f.lifecycle.end(next, within()), true);
    const third = await f.operation(3, 'ihg');
    assert.equal((await f.lifecycle.adopt(third, fresh, within())).owned, true);
});

test('an expired anchor reaching tab.create without a usable reference is abandoned, not rebased to the creator', async () => {
    const {f, anchorTab} = await retained();
    await f.reload(true);
    const next = await f.operation(2, 'ihg'), before = mark(f);
    const created = await f.lifecycle.create(next, createParams(2, 'ihg'), within());
    assert.equal(created.owned, true);
    untouched(f, anchorTab, before);
    assert.equal(f.saved.anchor, null);
    assert.equal(f.tabs.size, 2, 'the unproven old tab may coexist with its replacement');
});

test('a current-epoch anchor whose root was closed refuses adoption, and the next creation retires it', async () => {
    const f = lifecycleFixture(), owner = await f.operation(1, 'ihg');
    const first = await f.lifecycle.create(owner, createParams(1, 'ihg'), within());
    const {resource} = await f.lifecycle.retain(owner, first.tab, within());
    await f.lifecycle.end(owner, within());
    const other = await f.operation(2, 'ihg');
    // A root that still exists keeps the slot blocked.
    await assert.rejects(f.lifecycle.create(other, createParams(2, 'ihg'), within()), {code: 'retained-resource-unresolved'});
    await f.api.tabs.remove(10);
    await f.reload(); // a new worker missed the removal event: only Chrome's tabs.get answer remains
    const next = await f.operation(3, 'ihg');
    await assert.rejects(f.lifecycle.adopt(next, resource, within()), {code: 'retained-resource-unresolved'});
    const before = f.calls.length;
    assert.equal((await f.lifecycle.create(next, createParams(3, 'ihg'), within())).owned, true);
    assert.ok(f.calls.slice(before).some(c => c.name === 'get' && c.id === 10), 'Chrome reported the root absent');
    assert.equal(f.saved.anchor, null);
    await assert.rejects(f.lifecycle.adopt(next, resource, within()), {code: 'ownership-mismatch'});
});

test('repeated epoch changes neither manufacture eligibility nor erase a candidate, and the ledger stays bounded', async () => {
    const {f, resource, anchorTab} = await retained();
    await f.reload(true); await f.reload(true); await f.reload(true);
    assert.equal(f.saved.anchor?.recoverable, true, 'a candidate survives initializers setting its stop flag');
    let owner = await f.operation(2, 'ihg');
    const adopted = await f.lifecycle.adopt(owner, resource, within());
    assert.equal(await f.lifecycle.resolve(owner, adopted.tab, within()), anchorTab);
    // A claimed anchor whose lease never ended is not a candidate, however many epochs pass.
    await f.reload(true); await f.reload(true);
    assert.equal(f.saved.anchor?.recoverable, false);
    for (let i = 3; i < 13; i++) {
        owner = await f.operation(i, 'ihg');
        const tab = await f.lifecycle.create(owner, createParams(i, 'ihg'), within());
        await f.lifecycle.retain(owner, tab.tab, within());
        assert.equal(await f.lifecycle.end(owner, within()), true);
        await f.reload(true);
    }
    assert.ok(f.saved.operations.length <= 1, String(f.saved.operations.length));
});

test('proof lost before transfer, a failed transfer write or an expired deadline transfer nothing and touch no tab', async () => {
    for (const fault of ['removed after proof', 'write fails', 'deadline']) {
        const {f, resource, anchorTab} = await retained();
        await f.reload(true);
        const owner = await f.operation(2, 'ihg'), before = mark(f);
        if (fault === 'removed after proof') f.setHook(point => { if (point === 'get') { f.tabs.delete(anchorTab); for (const fn of f.removed) fn(anchorTab); } });
        if (fault === 'write fails') f.setHook(point => { if (point === 'local.set.before') throw Error('storage failed'); });
        await assert.rejects(f.lifecycle.adopt(owner, resource, fault === 'deadline' ? within(-1) : within()), fault);
        f.setHook(() => {});
        const saved = f.local[ownedTabLedgerKey] as TabLedgerState;
        assert.equal(saved.anchor?.state, 'quarantined', fault);
        assert.ok(!f.calls.slice(before.calls).some(c => ['update', 'remove', 'create'].includes(c.name)), fault);
    }
});
