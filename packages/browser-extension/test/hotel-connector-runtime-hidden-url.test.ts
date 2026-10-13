// N9b-1 fix: real Chrome without the tabs permission hides the extension's own staging
// URL (url/pendingUrl undefined) and reports url "" while a navigation is pending.
// The lifecycle relies on the tab ID it created during staging, never accepts a
// visible URL that is not allowed, and applies the route checks once URLs are visible.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createParams, lifecycleFixture, within} from './fixtures/hotel-lifecycle.js';
import type {HotelTab} from '../src/hotel/runtime.js';
import {ownedTabLedgerKey, type TabLedgerState} from '../src/hotel/owned-tab-ledger.js';

function realistic(f: ReturnType<typeof lifecycleFixture>, staging: (tab: HotelTab) => void = tab => { tab.url = undefined; tab.pendingUrl = undefined; }, pending: 'empty' | 'undefined' = 'empty') {
    f.setHook((point, value) => {
        if (point === 'create.after') { const tab = f.tabs.get((value as HotelTab).id!)!; tab.status = 'loading'; staging(tab); }
        if (point === 'update.after' && (value as {url?: string}).url) {
            const tab = [...f.tabs.values()].find(t => t.url === (value as {url: string}).url)!;
            tab.pendingUrl = tab.url; tab.url = pending === 'empty' ? '' : undefined; tab.status = 'loading';
        }
    });
}
const commit = (f: ReturnType<typeof lifecycleFixture>, id: number, url?: string) => { const tab = f.tabs.get(id)!; tab.url = url ?? tab.pendingUrl; tab.pendingUrl = undefined; tab.status = 'complete'; };

test('a hidden staging URL and a pending navigation are accepted by tab ID; the route appears once complete', async () => {
    const f = lifecycleFixture(); realistic(f);
    const owner = await f.operation(1, 'hilton');
    const created = await f.lifecycle.create(owner, createParams(1, 'hilton'), within());
    assert.equal(created.ready, 'loading'); assert.equal(created.route, null);
    const id = [...f.tabs.keys()][0]!;
    commit(f, id);
    const state = await f.lifecycle.state(owner, created.tab, within());
    assert.equal(state.route, 'hilton.login'); assert.equal(state.ready, 'complete');
    assert.equal(f.saved.operations[0]!.intents[0]!.quarantined, false);
});

test("a visible staging URL that is not this intent's is refused and quarantined", async () => {
    const f = lifecycleFixture(); realistic(f, tab => { tab.url = 'chrome-extension://synthetic/staging.html#other'; });
    const owner = await f.operation(1, 'hilton');
    await assert.rejects(f.lifecycle.create(owner, createParams(1, 'hilton'), within()), {code: 'ownership-mismatch'});
    assert.equal(f.saved.operations[0]!.intents[0]!.quarantined, true);
});

test('after provider navigation a hidden committed URL (another origin) or a visible foreign URL is refused', async () => {
    for (const url of [undefined, 'https://example.org/']) {
        const f = lifecycleFixture(); realistic(f);
        const owner = await f.operation(1, 'hilton');
        const created = await f.lifecycle.create(owner, createParams(1, 'hilton'), within());
        commit(f, [...f.tabs.keys()][0]!, url);
        if (url === undefined) f.tabs.get([...f.tabs.keys()][0]!)!.url = undefined;
        await assert.rejects(f.lifecycle.state(owner, created.tab, within()), {code: 'ownership-mismatch'}, String(url));
    }
});

test('N9b-2: while navigating away from the hidden staging page url is undefined; an allowed pendingUrl keeps ownership', async () => {
    const f = lifecycleFixture(); realistic(f, undefined, 'undefined');
    const owner = await f.operation(1, 'hilton');
    const created = await f.lifecycle.create(owner, createParams(1, 'hilton'), within());
    assert.equal(created.ready, 'loading'); assert.equal(created.route, null);
    commit(f, [...f.tabs.keys()][0]!);
    assert.equal((await f.lifecycle.state(owner, created.tab, within())).route, 'hilton.login');
});

test('N9b-2: at the navigated stage a hidden URL with a hidden or disallowed pendingUrl is refused', async () => {
    for (const pending of [undefined, 'https://example.org/']) {
        const f = lifecycleFixture(); realistic(f, undefined, 'undefined');
        const owner = await f.operation(1, 'hilton');
        const created = await f.lifecycle.create(owner, createParams(1, 'hilton'), within());
        const tab = f.tabs.get([...f.tabs.keys()][0]!)!;
        tab.url = undefined; tab.pendingUrl = pending;
        await assert.rejects(f.lifecycle.state(owner, created.tab, within()), {code: 'ownership-mismatch'}, String(pending));
    }
});

test('review: a later navigation that commits to a hidden foreign page never regains staging authority; cleanup quarantines, never removes', async () => {
    const f = lifecycleFixture(); realistic(f, undefined, 'undefined');
    const owner = await f.operation(1, 'marriott');
    const created = await f.lifecycle.create(owner, createParams(1, 'marriott'), within());
    const id = [...f.tabs.keys()][0]!;
    commit(f, id);
    assert.equal((await f.lifecycle.state(owner, created.tab, within())).route, 'marriott.search');
    // During the next navigation's ledger checkpoint the tab commits to an unpermitted origin
    // (url and pendingUrl hidden, complete); the navigation itself then fails ambiguously.
    f.setHook(point => {
        if (point === 'local.set.after' && f.saved.operations[0]?.intents[0]?.stage === 'ledger-recorded') { const tab = f.tabs.get(id)!; tab.url = undefined; tab.pendingUrl = undefined; tab.status = 'complete'; }
        if (point === 'update.before') throw Error('navigation interrupted');
    });
    await assert.rejects(f.lifecycle.navigate(owner, {tab: created.tab, route: 'marriott.search', href: 'https://www.marriott.com/search/findHotels.mi', actionId: '9'.repeat(32)}, within()), {code: 'effect-unknown'});
    assert.equal(f.saved.operations[0]!.intents[0]!.stage, 'ledger-recorded');
    f.setHook(() => {});
    f.calls.length = 0;
    assert.equal(await f.lifecycle.end(owner, within()), false, 'cleanup is not confirmed');
    assert.ok(f.tabs.has(id)); assert.ok(!f.calls.some(call => call.name === 'remove'), 'the hidden foreign tab is never removed');
    assert.equal(f.saved.operations[0]!.intents[0]!.quarantined, true);
});

/** A stored ledger record written without the flag (an older record), reloaded in the same session. */
async function withoutFlag(f: ReturnType<typeof lifecycleFixture>, change: (state: TabLedgerState) => void = () => {}) {
    const state = f.local[ownedTabLedgerKey] as TabLedgerState;
    for (const op of state.operations) for (const item of op.intents) delete item.providerNavigation;
    change(state);
    await f.reload(false);
}
const hideForeign = (f: ReturnType<typeof lifecycleFixture>, id: number) => { const tab = f.tabs.get(id)!; tab.url = undefined; tab.pendingUrl = undefined; tab.status = 'complete'; };

test('review 3: an adopted anchor from a record without the flag never regains staging authority', async () => {
    const f = lifecycleFixture(); realistic(f, undefined, 'undefined');
    const owner = await f.operation(1, 'ihg');
    const created = await f.lifecycle.create(owner, createParams(1, 'ihg'), within());
    const id = [...f.tabs.keys()][0]!;
    commit(f, id);
    const {resource} = await f.lifecycle.retain(owner, created.tab, within());
    assert.equal(await f.lifecycle.end(owner, within()), true);
    // The stored anchor intent carries no flag and sits at a non-final stage.
    await withoutFlag(f, state => { state.operations[0]!.intents[0]!.stage = 'ledger-recorded'; });
    const next = await f.operation(2, 'ihg');
    await f.lifecycle.adopt(next, resource, within());
    hideForeign(f, id);
    f.calls.length = 0;
    assert.equal(await f.lifecycle.end(next, within()), false);
    assert.ok(f.tabs.has(id)); assert.ok(!f.calls.some(call => call.name === 'remove'));
    assert.ok(f.saved.operations.find(op => op.owner.operationId === next.operationId)!.intents.every(item => item.quarantined));
});

test('review 3: a record without the flag left at ledger-recorded never regains staging authority', async () => {
    const f = lifecycleFixture(); realistic(f, undefined, 'undefined');
    const owner = await f.operation(1, 'marriott');
    await f.lifecycle.create(owner, createParams(1, 'marriott'), within());
    const id = [...f.tabs.keys()][0]!;
    commit(f, id);
    await withoutFlag(f, state => { state.operations[0]!.intents[0]!.stage = 'ledger-recorded'; });
    hideForeign(f, id);
    f.calls.length = 0;
    assert.equal(await f.lifecycle.end(owner, within()), false);
    assert.ok(f.tabs.has(id)); assert.ok(!f.calls.some(call => call.name === 'remove'));
    assert.equal(f.saved.operations[0]!.intents[0]!.quarantined, true);
});
