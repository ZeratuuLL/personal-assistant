import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { bounds, outputSchemas } from '../src/hotel/connector/contract.js';
import { LifecycleDeadline } from '../src/hotel/tab-lifecycle-deadline.js';
import { HotelTabLedger, ownedTabLedgerKey, ownedTabSessionKey, type TabLedgerState } from '../src/hotel/owned-tab-ledger.js';
import { lifecycleFixture, fixtureId, fixtureInstallationId, createParams, within } from './fixtures/hotel-lifecycle.js';

test('R2 registered navigation journals before atomic dispatch and preserves ownership and target guards', async () => {
    const f=lifecycleFixture(), owner=await f.operation();
    const {tab}=await f.lifecycle.create(owner,createParams(),within());
    const target={recipe:'marriott.requested-results' as const,sourceHref:createParams().href,href:'https://www.marriott.com/search/findHotels.mi?opaque=private'};
    let dispatches=0;
    const dispatch=async(id:number)=>{assert.equal(id,10);assert.equal(f.saved.operations[0]!.intents[0]!.stage,'ledger-recorded');dispatches++;f.tabs.get(id)!.url=target.href;};
    for(const bad of [{...target,href:target.href+'#/1/'},{...target,href:'https://evil.example/search/availabilityCalendar.mi'},{...target,recipe:'ihg.redirect-results' as const}])await assert.rejects(f.lifecycle.navigateRegistered(owner,tab,bad,dispatch,within()),{code:'unauthorized-origin'});
    const foreign=await f.operation(2);await assert.rejects(f.lifecycle.navigateRegistered(foreign,tab,target,dispatch,within()),{code:'ownership-mismatch'});
    await f.lifecycle.navigateRegistered(owner,tab,target,dispatch,within());
    assert.equal(dispatches,1);assert.equal(f.saved.operations[0]!.intents[0]!.stage,'navigated');assert.equal(f.saved.operations[0]!.intents[0]!.route,'marriott.search');
    assert.doesNotMatch(JSON.stringify(f.saved),/opaque|private/);
    await assert.rejects(f.lifecycle.navigateRegistered(owner,tab,target,dispatch,within()),{code:'document-changed'});
    assert.equal(dispatches,1);
});

test('R2 navigation stops on lost dispatch acknowledgment and worker restart never replays it', async () => {
    const f=lifecycleFixture(),owner=await f.operation();const {tab}=await f.lifecycle.create(owner,createParams(),within());
    const target={recipe:'marriott.requested-results' as const,sourceHref:createParams().href,href:createParams().href+'?fromDate=11%2F23%2F2026'};
    let dispatches=0;const lost=async()=>{dispatches++;throw Error('lost private acknowledgment')};
    await assert.rejects(f.lifecycle.navigateRegistered(owner,tab,target,lost,within()),{code:'effect-unknown'});
    assert.equal(f.saved.operations[0]!.stopped,true);assert.equal(f.saved.operations[0]!.intents[0]!.stage,'ledger-recorded');
    await assert.rejects(f.lifecycle.navigateRegistered(owner,tab,target,lost,within()),{code:'cleanup-unconfirmed'});
    await f.reload();await assert.rejects(f.lifecycle.navigateRegistered(owner,tab,target,lost,within()),{code:'cleanup-unconfirmed'});assert.equal(dispatches,1);
});

test('R2 navigation rechecks source removal close epoch and deadline after the durable checkpoint', async () => {
    for(const race of ['source','removed','close','epoch','deadline','storage']as const){
        const f=lifecycleFixture(),owner=await f.operation();const {tab}=await f.lifecycle.create(owner,createParams(),within());
        const target={recipe:'marriott.requested-results' as const,sourceHref:createParams().href,href:createParams().href+'?fromDate=11%2F23%2F2026'};
        let dispatches=0,triggered=false;const deadline=within();let late:Promise<unknown>|undefined;
        f.setHook((point,value)=>{
            if(triggered||point!=='local.set.after'||(value as any)?.[ownedTabLedgerKey]?.operations[0]?.intents[0]?.stage!=='ledger-recorded')return;
            triggered=true;
            if(race==='source')f.tabs.get(10)!.url=target.sourceHref+'?changed=1';
            if(race==='removed'){for(const listener of f.removed)listener(10);f.tabs.set(10,{id:10,url:target.sourceHref});}
            if(race==='close')late=f.lifecycle.close(owner,tab,within());
            if(race==='epoch')late=f.lifecycle.ledger.startup();
            if(race==='deadline')deadline.tighten(Date.now());
            if(race==='storage')throw Error('storage interrupted');
        });
        await assert.rejects(f.lifecycle.navigateRegistered(owner,tab,target,async()=>{dispatches++},deadline));
        f.setHook(()=>{});await late?.catch(()=>{});assert.equal(triggered,true);assert.equal(dispatches,0,race);
    }
});

test('N2 staging, intent and ledger precede provider navigation without page markers', async () => {
    const f = lifecycleFixture(), owner = await f.operation();
    const stages: string[] = [];
    f.setHook((point, value) => {
        if (point === 'local.set.after') {
            const item = (value as Record<string, TabLedgerState>)[ownedTabLedgerKey]?.operations[0]?.intents[0];
            if (item) stages.push(item.stage);
        }
        if (point === 'create.before') assert.equal(f.saved.operations[0]!.intents[0]!.stage, 'intent-recorded');
        if (point === 'update.before') assert.equal(f.saved.operations[0]!.intents[0]!.stage, 'ledger-recorded');
    });
    const result = await f.lifecycle.create(owner, createParams(), within());
    assert.ok(outputSchemas['tab.create'].check(result));
    assert.deepEqual(stages, ['intent-recorded', 'staging-created', 'ledger-recorded', 'navigated']);
    assert.match(f.calls.find(c => c.name === 'create')!.url!, /^chrome-extension:\/\/synthetic\/staging.html#[a-f0-9]{32}$/);
    assert.equal(result.document, null);
    assert.equal(await f.lifecycle.end(owner, within()), true);
    assert.equal(f.tabs.size, 0);
});

test('Marriott tabs open active in one unfocused extension window, reused while it exists; others stay inactive in the user window', async () => {
    const f = lifecycleFixture(), first = await f.operation(1, 'marriott');
    await f.lifecycle.create(first, createParams(1), within());
    assert.deepEqual([f.tabs.get(10)!.windowId, f.tabs.get(10)!.active], [2, true]);
    assert.equal(await f.lifecycle.end(first, within()), true);
    await f.reload(); // a worker restart still finds the window
    const owner = await f.operation(2, 'marriott');
    await f.lifecycle.create(owner, createParams(2), within());
    assert.deepEqual([f.tabs.get(11)!.windowId, f.tabs.get(11)!.active], [2, true]);
    assert.deepEqual(f.windows.slice(1), [{id: 2, type: 'normal', focused: false}]);
    assert.ok(!f.calls.some(c => c.name === 'focus'));
    f.windows.splice(1);
    await f.lifecycle.create(owner, createParams(3), within());
    assert.equal(f.tabs.get(12)!.windowId, 3, 'a closed window is replaced on the next create');
    assert.equal(f.calls.filter(c => c.name === 'window').length, 2);
    const hilton = await f.operation(3, 'hilton');
    await f.lifecycle.create(hilton, createParams(4, 'hilton'), within());
    assert.deepEqual([f.tabs.get(13)!.windowId, f.tabs.get(13)!.active], [1, false]);
});

test('N2 staging asset is packaged, inert and not web-accessible', async () => {
    const inventory = JSON.parse(await fs.readFile('packages/browser-extension/hotel-bundle.json', 'utf8'));
    const html = await fs.readFile('packages/browser-extension/' + inventory.assets['staging.html'], 'utf8');
    assert.match(html, /default-src 'none'/);
    assert.doesNotMatch(html, /<script|<form|http-equiv="refresh"/i);
    const manifest = JSON.parse(await fs.readFile('packages/browser-extension/manifest.hotel.json', 'utf8'));
    assert.ok(!(manifest.web_accessible_resources ?? []).some((v: {resources: string[]}) => v.resources.includes('staging.html') || v.resources.includes('*')));
});

test('N2 delayed startup beyond three seconds after onInstalled never sweeps or adopts reused IDs', async t => {
    t.mock.timers.enable({apis: ['Date'], now: Date.now()});
    const f = lifecycleFixture(), owner = await f.operation(1, 'ihg');
    const first = await f.lifecycle.create(owner, createParams(1, 'ihg'), within());
    const {resource} = await f.lifecycle.retain(owner, first.tab, within());
    await f.lifecycle.end(owner, within());
    const old = f.saved, url = f.tabs.get(10)!.url;
    const human = {id: 10, windowId: 1, url};
    f.tabs.set(10, {...human}); // a different human tab (new document) reuses the old ID and URL
    f.calls.length = 0;
    const scripts = f.attempted.length, executed = f.executed.length;
    await f.reload(true);
    f.lifecycle.ledger.installed('update');
    t.mock.timers.tick(10000);
    const beforeStartup = await f.operation(2, 'ihg');
    // Accepted anchor rule: the exact-document proof fails in the human tab, so adoption is
    // refused; creation then retires the expired IHG metadata and opens one fresh tab.
    await assert.rejects(f.lifecycle.adopt(beforeStartup, resource, within()), {code: 'retained-resource-unresolved'});
    assert.equal((await f.lifecycle.create(beforeStartup, createParams(2, 'ihg'), within())).owned, true);
    assert.ok(f.saved.operations.every(o => o.owner.epoch !== old.epoch), 'expired IHG records are retired, not adopted');
    assert.notEqual(f.saved.epoch, old.epoch);
    await f.lifecycle.ledger.startup();
    assert.equal(f.tabs.size, 2);
    assert.deepEqual(f.tabs.get(10), human);
    // The reused ID is never read, navigated, closed, injected by tab ID or executed in.
    assert.ok(!f.calls.some(c => c.id === 10), 'no tab effect against an unknown/old epoch');
    assert.ok(f.attempted.slice(scripts).every(a => a.tabId !== 10 || a.documentIds !== undefined && a.frameIds === undefined));
    assert.ok(!f.executed.slice(executed).some(e => e.tabId === 10));
});

test('N2 missing startup, installed-only and old epochs quarantine records without dropping them', async () => {
    for (const installed of [false, true]) {
        const f = lifecycleFixture(), owner = await f.operation();
        await f.lifecycle.create(owner, createParams(), within());
        f.calls.length = 0;
        await f.reload(true);
        if (installed) f.lifecycle.ledger.installed('update');
        assert.equal(await f.lifecycle.end(owner, within()), false);
        assert.equal(f.saved.operations[0]!.intents.length, 1);
        assert.equal(f.saved.operations[0]!.intents[0]!.quarantined, true);
        assert.deepEqual(f.calls, []);
    }
});

test('N2 positive session continuity allows worker reload cleanup; cross-operation handles fail', async () => {
    const f = lifecycleFixture(), owner = await f.operation();
    const tab = await f.lifecycle.create(owner, createParams(), within());
    await f.reload();
    assert.equal(f.lifecycle.ledger.epoch, owner.epoch);
    await f.lifecycle.register(owner, 'marriott', within());
    const other = await f.operation(2);
    await assert.rejects(f.lifecycle.resolve(other, tab.tab, within()), {code: 'ownership-mismatch'});
    assert.equal(await f.lifecycle.resolve(owner, tab.tab, within()), 10);
    assert.equal(await f.lifecycle.end(owner, within()), true);
    assert.equal(f.tabs.size, 0);
});

test('N2 removed-event tombstones protect reused IDs even within a running worker', async () => {
    const f = lifecycleFixture(), owner = await f.operation();
    const tab = await f.lifecycle.create(owner, createParams(), within());
    for (const listener of f.removed) listener(10);
    f.tabs.set(10, {id: 10, windowId: 1, url: createParams().href});
    f.calls.length = 0;
    await assert.rejects(f.lifecycle.resolve(owner, tab.tab, within()), {code: 'stale-handle'});
    await f.lifecycle.close(owner, tab.tab, within());
    assert.equal(f.tabs.size, 1);
    assert.deepEqual(f.calls, []);
});

const crashPoints = [
    'before-intent', 'after-intent', 'before-create', 'after-create',
    'before-staging-ledger', 'after-staging-ledger', 'before-ledger', 'after-ledger',
    'before-navigation', 'after-navigation', 'before-navigated-ledger', 'after-navigated-ledger',
] as const;
for (const crashPoint of crashPoints) test('N2 creation crash: ' + crashPoint, async () => {
    const f = lifecycleFixture(), owner = await f.operation();
    let crashed = false;
    f.setHook((point, value) => {
        if (crashed) throw Error('synthetic worker stopped');
        const item = point.startsWith('local.set') ? (value as Record<string, TabLedgerState>)[ownedTabLedgerKey]?.operations[0]?.intents[0] : undefined;
        const stageName = item && ({'intent-recorded': 'intent', 'staging-created': 'staging-ledger', 'ledger-recorded': 'ledger', navigated: 'navigated-ledger'} as const)[item.stage];
        const label = stageName ? (point.endsWith('before') ? 'before-' : 'after-') + stageName :
            point === 'create.before' ? 'before-create' : point === 'create.after' ? 'after-create' : point === 'update.before' ? 'before-navigation' : point === 'update.after' ? 'after-navigation' : '';
        if (label === crashPoint) { crashed = true; throw Error('synthetic worker stopped'); }
    });
    await assert.rejects(f.lifecycle.create(owner, createParams(), within()));
    assert.equal(crashed, true);
    f.setHook(() => {});
    await f.reload();
    const creates = f.calls.filter(c => c.name === 'create').length;
    if (f.saved.operations[0]!.intents.length) await assert.rejects(f.lifecycle.create(owner, createParams(), within()), {code: 'cleanup-unconfirmed'});
    assert.equal(f.calls.filter(c => c.name === 'create').length, creates, 'never re-dispatch ambiguous creation');
    const complete = await f.lifecycle.end(owner, within());
    assert.equal(complete, !['after-intent', 'before-create'].includes(crashPoint), 'unmaterialized intents remain unresolved');
    assert.equal(f.tabs.size, 0, 'all recoverable staging/provider tabs close');
});

test('N2 an ambiguous or missing staging match is quarantined from cleanup authority', async () => {
    const f = lifecycleFixture(), owner = await f.operation();
    f.setHook(point => { if (point === 'create.after') throw Error('lost create reply'); });
    await assert.rejects(f.lifecycle.create(owner, createParams(), within()));
    f.setHook(() => {});
    const original = f.tabs.get(10)!;
    f.tabs.set(20, {...original, id: 20});
    f.calls.length = 0;
    assert.equal(await f.lifecycle.end(owner, within()), false);
    assert.equal(f.tabs.size, 2);
    assert.ok(!f.calls.some(c => c.name === 'remove'));
    f.tabs.delete(10);
    assert.equal(await f.lifecycle.end(owner, within()), false, 'ambiguity cannot turn into ownership after one duplicate disappears');
    assert.ok(f.tabs.has(20));
});

test('N2 failed closure blocks another property, another intent, and creation after worker reload', async () => {
    const f = lifecycleFixture(), owner = await f.operation();
    const first = await f.lifecycle.create(owner, createParams(), within());
    f.setHook(point => { if (point === 'remove.before') throw Error('synthetic refusal'); });
    await assert.rejects(f.lifecycle.close(owner, first.tab, within()), {code: 'cleanup-unconfirmed'});
    await assert.rejects(f.lifecycle.create(owner, createParams(2), within()), {code: 'cleanup-unconfirmed'});
    f.setHook(() => {});
    await f.reload();
    await assert.rejects(f.lifecycle.create(owner, createParams(3), within()), {code: 'cleanup-unconfirmed'});
    await f.lifecycle.close(owner, first.tab, within());
    await assert.rejects(f.lifecycle.create(owner, createParams(4), within()), {code: 'cleanup-unconfirmed'});
    assert.equal(f.calls.filter(c => c.name === 'create').length, 1);
});

// Controlled clock: Date and setTimeout advance together, so "the deadline has passed" has one
// meaning. Real timers can fire up to 1 ms before Date.now() reaches the absolute end; a nested
// call issued in that final millisecond is then still inside the deadline, yet lands after
// close() has already rejected (observed under load: one extra remove after a 35 ms deadline).
for (const nested of ['get', 'remove.before', 'local.set.before'] as const) test('N2 total cleanup deadline includes nested ' + nested + ' and no late continuation', async t => {
    const f = lifecycleFixture(), owner = await f.operation();
    const tab = await f.lifecycle.create(owner, createParams(), within());
    t.mock.timers.enable({apis: ['Date', 'setTimeout'], now: Date.now()});
    const flush = async () => { for (let i = 0; i < 50; i++) await new Promise<void>(resolve => setImmediate(resolve)); };
    let release!: () => void, reached!: () => void;
    const delayed = new Promise<void>(resolve => { release = resolve; });
    const nestedCall = new Promise<void>(resolve => { reached = resolve; });
    f.setHook(point => { if (point !== nested) return; reached(); return delayed; });
    const start = Date.now();
    let outcome: {error: unknown} | undefined;
    const closing = f.lifecycle.close(owner, tab.tab, within(35)).then(() => { outcome = {error: undefined}; }, error => { outcome = {error}; });
    await nestedCall;
    t.mock.timers.tick(34);
    await flush();
    assert.equal(outcome, undefined, 'nested call uses the remaining time, not a fresh 2s/5s: still pending before the deadline');
    t.mock.timers.tick(1);
    await closing;
    assert.equal(Date.now() - start, 35);
    assert.ok(outcome!.error, 'close rejects once the total deadline passes');
    const count = f.calls.length;
    release();
    await flush();
    t.mock.timers.tick(15);
    await flush();
    assert.equal(f.calls.length, count, 'no further Chrome call after deadline');
    f.setHook(() => {});
    await assert.rejects(f.lifecycle.create(owner, createParams(2), within()));
});

test('N2 cleanup query and serial queue share the deadline; expired queued creation dispatches nothing', async () => {
    const f = lifecycleFixture(), owner = await f.operation();
    f.setHook(point => { if (point === 'create.before') throw Error('lost create'); });
    await assert.rejects(f.lifecycle.create(owner, createParams(), within()));
    let release!: () => void;
    const delayed = new Promise<void>(resolve => { release = resolve; });
    f.setHook(point => point === 'query' ? delayed : undefined);
    const ending = f.lifecycle.end(owner, within(40));
    await assert.rejects(f.lifecycle.create(owner, createParams(2), within(10)), {code: 'timeout'});
    assert.equal(await ending, false);
    release();
    await new Promise(resolve => setTimeout(resolve, 15));
    assert.ok(!f.calls.some(c => c.name === 'create'));
});

test('N2 ledger corruption, failed reads and failed session writes fail closed without tab effects', async () => {
    for (const scenario of ['corrupt', 'read', 'session-write']) {
        const f = lifecycleFixture(); await f.lifecycle.ledger.ready;
        if (scenario === 'corrupt') f.local[ownedTabLedgerKey] = {version: 1, operations: []};
        else f.setHook(point => { if (point === (scenario === 'read' ? 'local.get' : 'session.set.before')) throw Error('storage failed'); });
        await assert.rejects(f.reload(true), {code: 'epoch-unknown'});
        assert.deepEqual(f.calls, []);
    }
});

test('N2 retained IHG anchor transfers only after lease end with fresh owned handles', async () => {
    const f = lifecycleFixture(), firstOwner = await f.operation(1, 'ihg');
    const first = await f.lifecycle.create(firstOwner, createParams(1, 'ihg'), within());
    const retained = await f.lifecycle.retain(firstOwner, first.tab, within());
    const waitingOwner = await f.operation(2, 'ihg');
    await assert.rejects(f.lifecycle.adopt(waitingOwner, retained.resource, within()), {code: 'retained-resource-unresolved'});
    assert.equal(await f.lifecycle.end(firstOwner, within()), true);
    assert.equal(f.tabs.size, 1);
    await f.reload();
    const nextOwner = await f.operation(3, 'ihg');
    const adopted = await f.lifecycle.adopt(nextOwner, retained.resource, within());
    assert.notEqual(adopted.tab.id, first.tab.id);
    await assert.rejects(f.lifecycle.resolve(firstOwner, first.tab, within()), {code: 'stale-handle'});
    assert.equal(await f.lifecycle.resolve(nextOwner, adopted.tab, within()), 10);
    assert.equal(await f.lifecycle.end(nextOwner, within()), true);
    assert.equal(f.tabs.size, 0);
    assert.equal(f.saved.anchor, null);
});

test('N2 stale IHG anchor absence, foreign navigation and close ambiguity never authorize a second anchor', async () => {
    for (const situation of ['foreign', 'close-error']) {
        const f = lifecycleFixture(), owner = await f.operation(1, 'ihg');
        const tab = await f.lifecycle.create(owner, createParams(1, 'ihg'), within());
        const {resource} = await f.lifecycle.retain(owner, tab.tab, within());
        await f.lifecycle.end(owner, within());
        if (situation === 'foreign') f.tabs.get(10)!.pendingUrl = 'https://example.org/';
        if (situation === 'close-error') {
            f.setHook(point => { if (point === 'remove.before') throw Error('ambiguous'); });
            await assert.rejects(f.lifecycle.close(owner, tab.tab, within()), {code: 'cleanup-unconfirmed'});
        }
        const other = await f.operation(2, 'ihg');
        await assert.rejects(f.lifecycle.adopt(other, resource, within()), {code: 'retained-resource-unresolved'});
        await assert.rejects(f.lifecycle.create(other, createParams(2, 'ihg'), within()), {code: 'retained-resource-unresolved'});
        assert.equal(f.calls.filter(c => c.name === 'create').length, 1);
    }
});

test('N2 unknown legacy IHG anchors remain untouched and occupy the retained slot', async () => {
    for (const record of [{synthetic: {root: 10, generation: 'old'}}, 'invalid']) {
        const f = lifecycleFixture(), owner = await f.operation(1, 'ihg');
        f.local.hotelIhgHumanOwnershipV1 = record;
        await assert.rejects(f.lifecycle.create(owner, createParams(1, 'ihg'), within()), {code: 'retained-resource-unresolved'});
        assert.deepEqual(f.local.hotelIhgHumanOwnershipV1, record);
        assert.deepEqual(f.calls, []);
    }
});

test('N2 sign-in presentation has one durable 15-minute end without renewal on reconnect', async t => {
    t.mock.timers.enable({apis: ['Date'], now: Date.now()});
    const f = lifecycleFixture(), owner = await f.operation(1, 'hilton');
    const tab = await f.lifecycle.create(owner, createParams(1, 'hilton'), within());
    const params = {tab: tab.tab, purpose: 'sign-in' as const};
    const end = await f.lifecycle.presentSignIn(owner, params, within(2 * bounds.humanWaitMs));
    assert.equal(end, Date.now() + bounds.humanWaitMs);
    t.mock.timers.tick(10000);
    await f.reload();
    assert.equal(await f.lifecycle.presentSignIn(owner, params, within(2 * bounds.humanWaitMs)), end);
    t.mock.timers.tick(bounds.humanWaitMs);
    const count = f.calls.length;
    await assert.rejects(f.lifecycle.presentSignIn(owner, params, within(2 * bounds.humanWaitMs)), {code: 'timeout'});
    assert.ok(f.calls.slice(count).every(c => c.name === 'get'));
});

test('N2 Hilton sign-in presentation alone accepts its observed page-owned query rewrite', async () => {
    const f = lifecycleFixture(), owner = await f.operation(1, 'hilton');
    const created = await f.lifecycle.create(owner, createParams(1, 'hilton'), within());
    const tabId = [...f.tabs.keys()][0]!;
    await f.api.tabs.update(tabId, {url: 'https://www.hilton.com/en/hilton-honors/login/?opaque=PRIVATE'});
    await f.lifecycle.presentSignIn(owner, {tab: created.tab, purpose: 'sign-in'}, within());
    assert.equal(f.tabs.get(tabId)!.active, true);

    const other = lifecycleFixture(), otherOwner = await other.operation(1, 'marriott');
    const otherCreated = await other.lifecycle.create(otherOwner, {intentId: fixtureId(1), route: 'marriott.login', href: 'https://www.marriott.com/sign-in.mi'}, within());
    const otherTabId = [...other.tabs.keys()][0]!;
    await other.api.tabs.update(otherTabId, {url: 'https://www.marriott.com/sign-in.mi?opaque=PRIVATE'});
    await assert.rejects(other.lifecycle.presentSignIn(otherOwner, {tab: otherCreated.tab, purpose: 'sign-in'}, within()), {code: 'unauthorized-action'});
    assert.ok(!other.calls.some(c => c.name === 'focus'));
});

test('N2 price pages cannot be presented as a human sign-in wait', async () => {
    const f = lifecycleFixture(), owner = await f.operation();
    const tab = await f.lifecycle.create(owner, createParams(), within());
    await assert.rejects(f.lifecycle.presentSignIn(owner, {tab: tab.tab, purpose: 'sign-in'}, within()), {code: 'unauthorized-action'});
    assert.ok(!f.calls.some(c => c.name === 'focus'));
});

test('N2 cancellation after staging preserves cleanup and prevents late provider navigation', async () => {
    const f = lifecycleFixture(), owner = await f.operation();
    const controller = new AbortController();
    f.setHook(point => { if (point === 'create.after') controller.abort(); });
    await assert.rejects(f.lifecycle.create(owner, createParams(), new LifecycleDeadline(Date.now() + 2000, controller.signal)), {code: 'cancelled'});
    f.setHook(() => {});
    assert.ok(!f.calls.some(c => c.name === 'update'));
    assert.equal(await f.lifecycle.end(owner, new LifecycleDeadline(Date.now() + 2000, controller.signal)), true);
});

test('N2 expired and queued-out close latch creation stop before dispatch and across worker recovery', async () => {
    for (const queued of [false, true]) {
        const f = lifecycleFixture(), owner = await f.operation();
        const tab = await f.lifecycle.create(owner, createParams(), within());
        let release = () => {};
        let blocked: Promise<unknown> = Promise.resolve();
        if (queued) {
            const wait = new Promise<void>(resolve => { release = resolve; });
            f.setHook(point => point === 'get' ? wait : undefined);
            blocked = f.lifecycle.state(owner, tab.tab, within(1000));
        }
        const deadline = queued ? within(15) : new LifecycleDeadline(Date.now() - 1);
        await assert.rejects(f.lifecycle.close(owner, tab.tab, deadline), {code: 'timeout'});
        // Node timers run on a monotonic clock and can fire ~1 ms before Date.now()
        // reaches the deadline. Releasing then would let the queued close start inside
        // its window and time out mid-write, which by design poisons the ledger
        // (epoch-unknown). Release only once the deadline is expired by Date.now().
        while (Date.now() < deadline.end) await new Promise(resolve => setTimeout(resolve, 1));
        release(); await blocked;
        f.setHook(() => {});
        assert.equal(await f.lifecycle.creationStopped(owner, within()), true);
        await assert.rejects(f.lifecycle.create(owner, createParams(2), within()), {code: 'cleanup-unconfirmed'});
        await f.reload();
        await assert.rejects(f.lifecycle.create(owner, createParams(3), within()), {code: 'cleanup-unconfirmed'});
        assert.equal(f.calls.filter(c => c.name === 'create').length, 1);
    }
});

test('N2 completed leases compact while unresolved and quarantined records remain', async () => {
    const f = lifecycleFixture();
    for (let i = 1; i <= 300; i++) {
        const owner = await f.operation(i);
        assert.equal(await f.lifecycle.end(owner, within()), true);
    }
    assert.ok(f.saved.operations.length < 256);
    const owner = await f.operation(301);
    await f.lifecycle.create(owner, createParams(), within());
    await f.reload(true);
    await f.operation(302);
    assert.ok(f.saved.operations.some(o => o.owner.operationId === owner.operationId && o.intents[0]?.quarantined));
});

test('N2 descendant created during removal shares cleanup deadline and cannot escape the result', async () => {
    for (const fails of [false, true]) {
        const f = lifecycleFixture(), owner = await f.operation();
        await f.lifecycle.create(owner, createParams(), within());
        f.setHook((point, value) => {
            if (point === 'remove.before' && value === 10) {
                const child = {id: 11, openerTabId: 10, windowId: 1, url: 'about:blank'};
                f.tabs.set(11, child);
                for (const listener of f.created) listener(child);
            }
            if (fails && point === 'remove.before' && value === 11) return new Promise<void>(() => {});
        });
        const start = Date.now();
        assert.equal(await f.lifecycle.end(owner, within(fails ? 70 : 2000)), !fails);
        if (fails) assert.ok(Date.now() - start < 1000);
        if (!fails) assert.equal(f.tabs.size, 0);
        else assert.equal(f.tabs.size, 1);
    }
});

test('N2 orphan IHG anchor descendant blocks adoption and a replacement anchor', async () => {
    const f = lifecycleFixture(), owner = await f.operation(1, 'ihg');
    const first = await f.lifecycle.create(owner, createParams(1, 'ihg'), within());
    const {resource} = await f.lifecycle.retain(owner, first.tab, within());
    await f.lifecycle.end(owner, within());
    f.setHook(point => { if (point === 'remove.before') throw Error('refused popup close'); });
    const child = {id: 11, openerTabId: 10, windowId: 1, url: 'about:blank'};
    f.tabs.set(11, child); for (const fn of f.created) fn(child);
    const other = await f.operation(2, 'ihg');
    await assert.rejects(f.lifecycle.adopt(other, resource, within()), {code: 'retained-resource-unresolved'});
    await assert.rejects(f.lifecycle.create(other, createParams(2, 'ihg'), within()), {code: 'retained-resource-unresolved'});
});

test('N2 acknowledged removals retry within the same deadline; provider and pending foreign URLs stay untouched', async () => {
    const f = lifecycleFixture(), owner = await f.operation();
    const tab = await f.lifecycle.create(owner, createParams(), within());
    const remove = f.api.tabs.remove; let attempts = 0;
    f.api.tabs.remove = async id => { if (++attempts === 2) await remove(id); };
    await f.lifecycle.close(owner, tab.tab, within(200));
    assert.equal(attempts, 2);
    const next = await f.lifecycle.create(owner, createParams(2), within());
    f.tabs.get(11)!.pendingUrl = 'https://example.org/foreign';
    await assert.rejects(f.lifecycle.close(owner, next.tab, within()), {code: 'cleanup-unconfirmed'});
    assert.equal(f.tabs.size, 1);
    assert.equal(f.saved.operations[0]!.intents[1]!.quarantined, true);
});

test('N2 browser exceptions remain fixed codes on all lifecycle entry points', async () => {
    const f = lifecycleFixture(), owner = await f.operation(1, 'ihg');
    const tab = await f.lifecycle.create(owner, createParams(1, 'ihg'), within());
    f.setHook(point => { if (point === 'get') throw Error('private browser exception must not escape'); });
    for (const request of [() => f.lifecycle.state(owner, tab.tab, within()), () => f.lifecycle.resolve(owner, tab.tab, within()),
        () => f.lifecycle.retain(owner, tab.tab, within()), () => f.lifecycle.presentSignIn(owner, {tab: tab.tab, purpose: 'sign-in'}, within())]) {
        await assert.rejects(request(), error => error instanceof Error && ['internal-error', 'stale-handle'].includes(error.message));
    }
});

test('N2 back-to-back popup descendants retain active sign-in lineage and all close at operation end', async () => {
    const f = lifecycleFixture(), owner = await f.operation(1, 'ihg');
    await f.lifecycle.create(owner, createParams(1, 'ihg'), within());
    for (const [id, openerTabId] of [[11, 10], [12, 11]]) {
        const child = {id, openerTabId, windowId: 1, url: 'about:blank'};
        f.tabs.set(id!, child); for (const listener of f.created) listener(child);
    }
    // This queues behind both event journals; active sign-in popups stay open.
    await f.lifecycle.creationStopped(owner, within());
    assert.equal(f.tabs.size, 3);
    assert.equal(f.saved.operations[0]!.intents.length, 3);
    assert.equal(await f.lifecycle.end(owner, within()), true);
    assert.equal(f.tabs.size, 0);
});

test('N2 end tightens a descendant cleanup already in flight and prevents late removal', async () => {
    const f = lifecycleFixture(), owner = await f.operation(1, 'ihg');
    const root = await f.lifecycle.create(owner, createParams(1, 'ihg'), within());
    await f.lifecycle.retain(owner, root.tab, within());
    await f.lifecycle.end(owner, within());
    let release!: () => void, entered!: () => void;
    const blocked = new Promise<void>(resolve => { release = resolve; });
    const started = new Promise<void>(resolve => { entered = resolve; });
    f.setHook((point, value) => { if (point === 'get' && value === 11) { entered(); return blocked; } });
    const child = {id: 11, openerTabId: 10, windowId: 1, url: 'about:blank'};
    f.tabs.set(11, child); for (const listener of f.created) listener(child);
    await started;
    assert.equal(await f.lifecycle.end(owner, within(40)), false);
    const count = f.calls.length;
    release(); await new Promise(resolve => setTimeout(resolve, 15));
    assert.equal(f.calls.length, count);
    assert.ok(!f.calls.some(c => c.name === 'remove' && c.id === 11));
});

for (const during of ['read', 'transfer-write']) test('N2 descendant during anchor adoption ' + during + ' blocks transfer authority and replacement creation', async () => {
    const f = lifecycleFixture(), firstOwner = await f.operation(1, 'ihg');
    const root = await f.lifecycle.create(firstOwner, createParams(1, 'ihg'), within());
    const {resource} = await f.lifecycle.retain(firstOwner, root.tab, within());
    await f.lifecycle.end(firstOwner, within());
    const nextOwner = await f.operation(2, 'ihg');
    let emitted = false;
    f.setHook((point, value) => {
        const transfer = point === 'local.set.after' && (value as Record<string, TabLedgerState>)[ownedTabLedgerKey]?.anchor?.owner.operationId === nextOwner.operationId;
        if (!emitted && (during === 'read' ? point === 'get' && value === 10 : transfer)) {
            emitted = true;
            const child = {id: 99, openerTabId: 10, windowId: 1, url: 'about:blank'};
            f.tabs.set(99, child); for (const listener of f.created) listener(child);
        }
        if (point === 'remove.before' && value === 99) throw Error('ambiguous popup close');
    });
    await assert.rejects(f.lifecycle.adopt(nextOwner, resource, within()), {code: 'retained-resource-unresolved'});
    await assert.rejects(f.lifecycle.create(nextOwner, createParams(2, 'ihg'), within()));
    assert.equal(emitted, true);
    assert.equal(f.calls.filter(c => c.name === 'create').length, 1);
});

test('N2 an expired descendant journal survives cleanup retry until its tab is settled', async () => {
    const f = lifecycleFixture(), owner = await f.operation(1, 'ihg');
    const root = await f.lifecycle.create(owner, createParams(1, 'ihg'), within());
    const {resource} = await f.lifecycle.retain(owner, root.tab, within());
    await f.lifecycle.end(owner, within());
    const child = {id: 99, openerTabId: 10, windowId: 1, url: 'about:blank'};
    f.tabs.set(99, child); for (const listener of f.created) listener(child);
    assert.equal(await f.lifecycle.end(owner, new LifecycleDeadline(Date.now() - 1)), false);
    assert.equal(await f.lifecycle.end(owner, within()), true);
    assert.deepEqual([...f.tabs.keys()], [10]);
    const next = await f.operation(2, 'ihg');
    await f.lifecycle.adopt(next, resource, within());
});

test('N2 worker recovery discovers an unjournaled anchor popup without adopting or replacing the anchor', async () => {
    const f = lifecycleFixture(), owner = await f.operation(1, 'ihg');
    const root = await f.lifecycle.create(owner, createParams(1, 'ihg'), within());
    const {resource} = await f.lifecycle.retain(owner, root.tab, within());
    await f.lifecycle.end(owner, within());
    // No onCreated callback survived this synthetic worker death.
    f.tabs.set(99, {id: 99, openerTabId: 10, windowId: 1, url: 'about:blank'});
    await f.reload();
    const next = await f.operation(2, 'ihg');
    await assert.rejects(f.lifecycle.adopt(next, resource, within()), {code: 'retained-resource-unresolved'});
    await assert.rejects(f.lifecycle.create(next, createParams(2, 'ihg'), within()), {code: 'retained-resource-unresolved'});
    assert.equal(f.saved.operations[0]!.intents.length, 2);
    assert.deepEqual([...f.tabs.keys()], [10, 99]);
});

for (const duringQuery of [false, true]) test('N2 a reused retained root grants no authority over human descendants: ' + (duringQuery ? 'query race' : 'prior removal'), async () => {
    const f = lifecycleFixture(), owner = await f.operation(1, 'ihg');
    const root = await f.lifecycle.create(owner, createParams(1, 'ihg'), within());
    const {resource} = await f.lifecycle.retain(owner, root.tab, within());
    await f.lifecycle.end(owner, within());
    const replace = () => {
        for (const listener of f.removed) listener(10);
        f.tabs.set(10, {id: 10, windowId: 1, url: createParams(1, 'ihg').href});
        f.tabs.set(99, {id: 99, openerTabId: 10, windowId: 1, url: 'https://www.ihg.com/hotels/us/en/reservation'});
    };
    if (duringQuery) f.setHook(point => { if (point === 'query') replace(); });
    else replace();
    const next = await f.operation(2, 'ihg');
    await assert.rejects(f.lifecycle.adopt(next, resource, within()), {code: 'retained-resource-unresolved'});
    f.setHook(() => {});
    await f.lifecycle.end(owner, within());
    assert.deepEqual([...f.tabs.keys()], [10, 99]);
    assert.equal(f.saved.operations[0]!.intents.length, 1);
    assert.ok(!f.calls.some(c => c.name === 'remove'));
});

/** Retained IHG anchor recorded and lease ended, ready for adoption under positive continuity. */
async function retainedAnchor() {
    const f = lifecycleFixture(), owner = await f.operation(1, 'ihg');
    const first = await f.lifecycle.create(owner, createParams(1, 'ihg'), within());
    const {resource} = await f.lifecycle.retain(owner, first.tab, within());
    assert.equal(await f.lifecycle.end(owner, within()), true);
    return {f, resource};
}

test('Ruling 6 the ledger accepts only the exact 64-hex installation value', () => {
    const f = lifecycleFixture();
    for (const bad of [fixtureId(999), fixtureInstallationId.toUpperCase(), fixtureInstallationId + '0', fixtureInstallationId.slice(1), 7])
        assert.throws(() => new HotelTabLedger(f.api, bad as never), {code: 'invalid-input'});
    assert.match(f.lifecycle.ledger.installationId, /^[a-f0-9]{64}$/);
});

test('Ruling 6 persisted ledger or anchor under a 32-hex or different installation value is epoch-unknown, untouched and never adopted', async () => {
    const other = 'a7'.repeat(32);
    const mutations: [string, (s: TabLedgerState) => void, string?][] = [
        ['32-hex ledger', s => { s.installationId = fixtureId(999); if (s.anchor) s.anchor.installationId = fixtureId(999); }],
        ['32-hex anchor', s => { s.anchor!.installationId = fixtureId(999); }],
        ['different anchor', s => { s.anchor!.installationId = other; }],
        ['different ledger', () => {}, other],
    ];
    for (const [name, mutate, reloadAs] of mutations) {
        const {f, resource} = await retainedAnchor();
        const state = f.saved; mutate(state); f.local[ownedTabLedgerKey] = state;
        const bytes = JSON.stringify(f.local[ownedTabLedgerKey]), marker = JSON.stringify(f.session[ownedTabSessionKey]);
        f.calls.length = 0;
        await assert.rejects(f.reload(false, reloadAs), {code: 'epoch-unknown'}, name);
        const next = {clientId: fixtureId(100), operationId: fixtureId(3), epoch: fixtureId(1)};
        await assert.rejects(f.lifecycle.register(next, 'ihg', within()), {code: 'epoch-unknown'}, name);
        await assert.rejects(f.lifecycle.adopt(next, resource, within()), name);
        assert.equal(JSON.stringify(f.local[ownedTabLedgerKey]), bytes, name);
        assert.equal(JSON.stringify(f.session[ownedTabSessionKey]), marker, name);
        assert.deepEqual(f.calls, [], name);
    }
});

test('Ruling 6 missing, malformed or mismatched session markers advance the epoch and quarantine records and anchor without changing the installation', async () => {
    const markers: [string, (m: {installationId: string; epoch: string}) => unknown][] = [
        ['missing', () => undefined], ['32-hex', m => ({...m, installationId: fixtureId(999)})], ['uppercase', m => ({...m, installationId: m.installationId.toUpperCase()})],
        ['different installation', m => ({...m, installationId: 'a7'.repeat(32)})], ['different epoch', m => ({...m, epoch: fixtureId(77)})], ['extra key', m => ({...m, extra: true})],
    ];
    for (const [name, change] of markers) {
        const {f, resource} = await retainedAnchor();
        const before = f.saved, marker = f.session[ownedTabSessionKey] as {installationId: string; epoch: string};
        const replaced = change(marker);
        if (replaced === undefined) delete f.session[ownedTabSessionKey]; else f.session[ownedTabSessionKey] = replaced;
        f.calls.length = 0;
        await f.reload(false);
        const after = f.saved;
        assert.notEqual(after.epoch, before.epoch, name);
        assert.equal(after.installationId, fixtureInstallationId, name);
        assert.equal(after.anchor?.installationId, fixtureInstallationId, name);
        assert.equal(after.anchor?.state, 'quarantined', name); assert.equal(after.anchor?.continuityProven, false, name);
        assert.ok(after.operations.every(op => op.stopped && op.intents.every(i => i.closed || i.quarantined)), name);
        assert.deepEqual(f.session[ownedTabSessionKey], {installationId: fixtureInstallationId, epoch: after.epoch}, name);
        assert.equal(after.anchor?.recoverable, true, name);
        // Accepted anchor rule: only session evidence changed and the owned document is
        // unchanged, so adoption recovers the same tab by exact-document proof. Before that
        // proof nothing touched the tab; afterwards there is no navigation, close or creation,
        // and the tab is never injected by tab ID.
        const next = await f.operation(3, 'ihg'), scripts = f.attempted.length;
        const adopted = await f.lifecycle.adopt(next, resource, within());
        assert.equal(adopted.owned, true, name);
        assert.deepEqual(f.attempted.slice(scripts).map(a => [a.tabId, a.documentIds, a.frameIds]), [[10, [f.documentOf(10)], undefined]], name);
        assert.deepEqual(f.calls, [{name: 'get', id: 10}], name);
    }
});

test('Ruling 6 retained-anchor adoption succeeds when ledger, marker and anchor carry the identical 64-hex value', async () => {
    const {f, resource} = await retainedAnchor();
    assert.equal(f.saved.anchor?.installationId, fixtureInstallationId);
    await f.reload(false);
    const next = await f.operation(3, 'ihg');
    const adopted = await f.lifecycle.adopt(next, resource, within());
    assert.equal(adopted.tab.kind, 'tab');
    assert.equal(f.saved.installationId, fixtureInstallationId);
    assert.ok(!JSON.stringify(adopted).includes(fixtureInstallationId));
});

test('N10a tab.state classifies a registered navigation target with the observation rule: extra query keys stay on the route', async () => {
    const f=lifecycleFixture(),owner=await f.operation(1,'ihg');
    const {tab}=await f.lifecycle.create(owner,{...createParams(1,'ihg'),route:'ihg.public-root',href:'https://www.ihg.com/'},within());
    const results='https://www.ihg.com/hotels/us/en/find-hotels/hotel-search?qDest=Miami%2C+Florida&qCiD=23&qCoD=25&qCiMy=102026&qCoMy=102026&qAdlt=2&qRms=1&qChld=0&qRtP=6CBARC&opaque=a&opaque=b';
    await f.lifecycle.navigateRegistered(owner,tab,{recipe:'ihg.redirect-results',sourceHref:'https://www.ihg.com/',href:results},async id=>{f.tabs.get(id)!.url=results;},within());
    assert.equal((await f.lifecycle.state(owner,tab,within())).route,'ihg.search');
});

// N3: Marriott's sign-in completes on the account landing; the wait ends there (the CLI proves
// afresh), while a tab that already left the sign-in page is refused before presentation.
const marriottLogin = (n = 1) => ({intentId: fixtureId(n), route: 'marriott.login' as const, href: 'https://www.marriott.com/sign-in.mi'});
const settle = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
test('N3 a Marriott sign-in wait completes when the tab settles on the account landing', async () => {
    const f = lifecycleFixture(), owner = await f.operation(1, 'marriott');
    const created = await f.lifecycle.create(owner, marriottLogin(), within());
    const tabId = [...f.tabs.keys()][0]!;
    let ended: string | undefined;
    const waiting = f.lifecycle.humanWait(owner, {tab: created.tab, purpose: 'sign-in'}, within(bounds.humanWaitMs)).then(value => { ended = value; return value; });
    await settle(600);
    await f.api.tabs.update(tabId, {url: 'https://www.marriott.com/mi/phoenix-account-auth/unregistered.mi'});
    await settle(1200);
    assert.equal(ended, undefined, 'an unregistered page is followed, not completion');
    await f.api.tabs.update(tabId, {url: 'https://www.marriott.com/loyalty/myAccount/default.mi'});
    assert.equal(await waiting, 'completed');
    assert.equal(f.tabs.get(tabId)!.active, true);
    // The landing is no route at all: wait completion only (see runtime-marriott-landing for the pin).
    assert.equal((await f.lifecycle.state(owner, created.tab, within())).route, null);
});
test('N3 a Marriott sign-in tab already on the account landing is refused before presentation', async () => {
    const f = lifecycleFixture(), owner = await f.operation(1, 'marriott');
    const created = await f.lifecycle.create(owner, marriottLogin(), within());
    const tabId = [...f.tabs.keys()][0]!;
    await f.api.tabs.update(tabId, {url: 'https://www.marriott.com/loyalty/myAccount/default.mi'});
    await assert.rejects(f.lifecycle.humanWait(owner, {tab: created.tab, purpose: 'sign-in'}, within()), {code: 'unauthorized-action'});
    assert.ok(!f.calls.some(c => c.name === 'focus'));
});
test('N3 review 2: a Marriott sign-in tab that redirects while being presented completes the wait (the CLI must prove)', async () => {
    const f = lifecycleFixture(), owner = await f.operation(1, 'marriott');
    const created = await f.lifecycle.create(owner, marriottLogin(), within());
    const tabId = [...f.tabs.keys()][0]!;
    let raced = false;
    f.setHook(async (point, value) => {
        if (raced || point !== 'update.before' || (value as {active?: boolean})?.active !== true) return;
        raced = true; f.tabs.get(tabId)!.url = 'https://www.marriott.com/loyalty/myAccount/default.mi';
    });
    assert.equal(await f.lifecycle.humanWait(owner, {tab: created.tab, purpose: 'sign-in'}, within(bounds.humanWaitMs)), 'completed');
    assert.equal(raced, true);
});
