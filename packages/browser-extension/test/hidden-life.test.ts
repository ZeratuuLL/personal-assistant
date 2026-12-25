/** The `hidden` summary of `grant.close`: known sequences of Chrome events around one emulated tab,
 * and the exact summary the executor and its production placement return for each. */
import test from 'node:test';
import assert from 'node:assert/strict';
import type {ChromeApi, ChromeTab} from '../src/chrome/api.js';
import {tabScopes} from '../src/chrome/tab-scope.js';
import {lanePrimitiveChrome} from '../src/flight/primitive-executor.js';
import {createPrimitiveExecutor, type PrimitiveChrome} from '../src/primitives/executor.js';
import {connectorSession} from '../src/primitives/handshake.js';
import {acceptPolicy, policyDigest} from '../src/primitives/policy.js';
import type {CommandName} from '../src/primitives/wire.js';
import {hex, hiltonPolicy, hostPermissions} from './fixtures/primitives-lane.js';

const url = 'https://www.hilton.com/en/', tabId = 7, childId = 8;
const clean = {created: 1, removed: 1, front: 0, presented: 0, detached: 0, replaced: 0, childFront: 0, complete: true};

function event<A extends unknown[]>() {
    const listeners = new Set<(...args: A) => void>();
    return {addListener: (l: (...args: A) => void) => { listeners.add(l); }, removeListener: (l: (...args: A) => void) => { listeners.delete(l); }, fire: (...args: A) => { for (const l of [...listeners]) l(...args); }};
}
interface Steps {active?: boolean | null; windows?: object[]; onCreate?(e: Events): void | Promise<void>; onAttach?(e: Events): void | Promise<void>; onCommand?(): void | Promise<void>; onRemove?(e: Events): void; removeErrors?: number;
    /** Chrome knows the tab, and its page answers each request with this. */
    page?(request: {op: string}): unknown}
type Events = ReturnType<typeof events>;
const events = () => ({onCreated: event<[ChromeTab]>(), onUpdated: event<[number, object, ChromeTab]>(), onRemoved: event<[number]>(), onActivated: event<[{tabId: number; windowId: number}]>(),
    onReplaced: event<[number, number]>(), onDetach: event<[{tabId?: number}, string]>()});

/** `view`: how a connection hands Chrome to the executor; hotels pass it whole. */
async function lane(steps: Steps = {}, view = (chrome: ChromeApi) => chrome as unknown as PrimitiveChrome) {
    const e = events(), {onDetach, ...tabEvents} = e, calls: unknown[][] = [];
    let failures = steps.removeErrors ?? 0, attached = false;
    const chrome = {
        tabs: {...tabEvents,
            create: async (o: object) => { calls.push(['create', o]); await steps.onCreate?.(e); return {id: tabId, windowId: 1, ...steps.active === null ? {} : {active: steps.active ?? false}}; },
            update: async (id: number, o: object) => { calls.push(['update', id, o]); return {id}; },
            get: async (id: number) => { if (!steps.page) throw new Error('lookup failed'); return {id, url}; },
            remove: async (id: number) => { calls.push(['remove', id]); steps.onRemove?.(e); if (failures-- > 0) throw new Error('remove failed'); attached = false; e.onDetach.fire({tabId: id}, 'target_closed'); e.onRemoved.fire(id); }},
        scripting: {executeScript: async (o: {args: [{op: string}]}) => { calls.push(['page', o.args[0].op]); return [{documentId: 'document', result: {ok: true, result: steps.page!(o.args[0])}}]; }},
        windows: {getAll: async () => steps.windows ?? [{id: 1, type: 'normal', focused: true, incognito: false}], create: async (o: object) => { calls.push(['window', o]); return {}; }},
        debugger: {onDetach,
            attach: async (t: object) => { calls.push(['attach', t]); await steps.onAttach?.(e); attached = true; },
            sendCommand: async (_t: object, method: string, params: object) => { calls.push([method, params]); await steps.onCommand?.(); },
            detach: async (t: object) => { calls.push(['detach', t]); if (!attached) throw new Error('Debugger is not attached'); attached = false; }},
    } as unknown as ChromeApi;
    const session = connectorSession({installation: 'installation', epoch: 'epoch', session: hex(16), lane: 'hilton'}), policy = hiltonPolicy();
    const accepted = await acceptPolicy({session, envelope: {type: 'policy', source: 'hilton', policy, digest: await policyDigest(policy)}, hostPermissions});
    assert.ok(accepted.ok);
    const executor = createPrimitiveExecutor({chrome: view(chrome), session, policy: accepted.policy, maxReplyBytes: 100_000, suppression: {async has() { return false; }, async add() {}},
        emit() {}, openTab: tabScopes(chrome).placement('hilton'), leases: {retain: async () => { calls.push(['retain']); return {resource: hex(16)}; }, adopt: async () => ({refused: 'none'})}});
    let grant: string | undefined;
    const send = async (command: CommandName, params: object, acts = false): Promise<any> => {
        const reply = await executor.execute({v: 1, id: hex(16), ...grant ? {grant} : {}, ...acts ? {actionId: hex(16)} : {}, command, params, timeoutMs: 5000});
        return reply.ok ? reply.result : reply.error;
    };
    grant = (await send('grant.open', {classes: ['tab', 'read', 'credential'], ttlMs: 60_000})).grant;
    return {e, calls, attached: () => attached, send, executor, grant: grant!, create: (focus = true) => send('tab.create', {url, placement: 'inactive-tab', ...focus ? {focus: 'emulated'} : {}}, true), close: () => send('grant.close', {})};
}

test('an emulated tab opens blank and hidden, is emulated before it navigates, and a clean life is reported', async () => {
    const l = await lane();
    assert.equal(typeof (await l.create()).tab, 'string');
    l.e.onUpdated.fire(tabId, {status: 'loading'}, {id: tabId, pendingUrl: url});
    l.e.onUpdated.fire(tabId, {url, status: 'complete'}, {id: tabId, url});
    l.e.onActivated.fire({tabId: 99, windowId: 1});
    assert.deepEqual(l.calls, [['create', {windowId: 1, url: 'about:blank', active: false}], ['attach', {tabId}], ['Emulation.setFocusEmulationEnabled', {enabled: true}], ['update', tabId, {url}]]);
    assert.deepEqual(await l.close(), {cleanup: 'confirmed', hidden: clean});
});

test('a flight lane opens an ordinary tab with the same single Chrome call, and can emulate one', async () => {
    const ordinary = await lane({}, lanePrimitiveChrome), hidden = await lane({}, lanePrimitiveChrome);
    await ordinary.create(false); await hidden.create();
    assert.deepEqual(ordinary.calls, [['create', {windowId: 1, url, active: false}]]);
    assert.deepEqual(await ordinary.close(), {cleanup: 'confirmed'});
    assert.deepEqual(hidden.calls.map(c => c[0]), ['create', 'attach', 'Emulation.setFocusEmulationEnabled', 'update']);
    assert.deepEqual(await hidden.close(), {cleanup: 'confirmed', hidden: clean});
});

test('an ordinary tab.create makes the same single Chrome call, and its grant reports nothing hidden', async () => {
    const l = await lane();
    await l.create(false);
    assert.deepEqual(l.calls, [['create', {windowId: 1, url, active: false}]]);
    assert.deepEqual(await l.close(), {cleanup: 'confirmed'});
});

const summaries: [string, Steps, (l: Awaited<ReturnType<typeof lane>>, tab: string) => unknown, object][] = [
    ['activated before Chrome returned the tab', {onCreate: e => e.onActivated.fire({tabId, windowId: 1})}, () => {}, {front: 1}],
    ['active when created', {active: true}, () => {}, {front: 1}],
    ['no active flag from Chrome', {active: null}, () => {}, {complete: false}],
    ['activated while its grant is closing', {onRemove: e => e.onActivated.fire({tabId, windowId: 1})}, () => {}, {front: 1}],
    ['closed by its own command first', {}, (l, tab) => l.send('tab.close', {tab}), {}],
    ['Cancel on Chrome\'s bar', {}, l => l.e.onDetach.fire({tabId}, 'canceled_by_user'), {detached: 1}],
    ['swapped by Chrome, then activated', {}, l => { l.e.onReplaced.fire(70, tabId); l.e.onActivated.fire({tabId: 70, windowId: 1}); }, {replaced: 1, front: 1}],
    ['left the lane\'s pages', {}, l => l.e.onUpdated.fire(tabId, {status: 'complete'}, {id: tabId}), {detached: 1}],
    ['opened a tab in front that closed again', {}, l => { l.e.onCreated.fire({id: childId, openerTabId: tabId, active: true}); l.e.onRemoved.fire(childId); }, {childFront: 1}],
    ['opened a tab that came to front after its opener closed', {}, async (l, tab) => {
        l.e.onCreated.fire({id: childId, openerTabId: tabId, active: false}); await l.send('tab.close', {tab}); l.e.onActivated.fire({tabId: childId, windowId: 1}); l.e.onRemoved.fire(childId); }, {childFront: 1}],
    ['opened a tab that is still open', {}, l => l.e.onCreated.fire({id: childId, openerTabId: tabId, active: false}), {complete: false}],
];
for (const [name, steps, act, expected] of summaries) test('hidden summary: ' + name, async () => {
    const l = await lane(steps);
    await act(l, (await l.create()).tab);
    assert.deepEqual((await l.close()).hidden, {...clean, ...expected});
});

test('with no ordinary window an emulated create is refused and nothing is created', async () => {
    const l = await lane({windows: [{id: 2, type: 'normal', focused: true, incognito: true}]});
    assert.deepEqual(await l.create(), {code: 'tab-gone', effect: 'none'});
    assert.deepEqual(l.calls, []);
    assert.deepEqual((await l.close()).hidden, {...clean, created: 0, removed: 0});
});

test('a tab whose emulation failed is removed, never navigates, and is counted', async () => {
    const l = await lane({onAttach: () => { throw new Error('refused'); }});
    assert.deepEqual(await l.create(), {code: 'internal-error', effect: 'none'});
    assert.deepEqual(l.calls.map(c => c[0]), ['create', 'attach', 'remove']);
    assert.deepEqual((await l.close()).hidden, clean);
});

test('an attach that completes after the grant closed never navigates the tab', async () => {
    let attached!: () => void, attaching!: () => void;
    const reached = new Promise<void>(resolve => { attaching = resolve; });
    const l = await lane({onAttach: () => { attaching(); return new Promise<void>(resolve => { attached = resolve; }); }});
    const creating = l.create();
    await reached;
    assert.deepEqual((await l.close()).hidden, clean);
    attached();
    assert.equal((await creating).code, 'internal-error');
    assert.equal(l.calls.some(c => c[0] === 'update'), false);
});

for (const pending of ['onAttach', 'onCommand'] as const) test(`a grant that closes during ${pending} and cannot remove the tab leaves no debugger on it`, async () => {
    let finish!: () => void, started!: () => void;
    const reached = new Promise<void>(resolve => { started = resolve; });
    const l = await lane({removeErrors: 9, [pending]: () => { started(); return new Promise<void>(resolve => { finish = resolve; }); }});
    const creating = l.create();
    await reached;
    assert.equal((await l.close()).cleanup, 'unconfirmed');
    finish();
    const created = await creating;
    assert.equal(l.attached(), false);
    assert.deepEqual(created, {code: 'internal-error', effect: 'unknown'});
});

test('a grant that closes while an emulated tab is still being created does not confirm its cleanup, and does not wait', async () => {
    let finish!: () => void, started!: () => void;
    const reached = new Promise<void>(resolve => { started = resolve; });
    const l = await lane({removeErrors: 9, onCreate: () => { started(); return new Promise<void>(resolve => { finish = resolve; }); }});
    const creating = l.create();
    await reached;
    assert.deepEqual(await l.close(), {cleanup: 'unconfirmed', hidden: {...clean, created: 0, removed: 0, complete: false}});
    finish();
    assert.deepEqual(await creating, {code: 'internal-error', effect: 'unknown'});
    assert.equal(l.calls.some(c => c[0] === 'attach'), false);
});

test('two closes at once of a grant with an emulated tab give one result', async () => {
    for (const [removeErrors, cleanup] of [[9, 'unconfirmed'], [0, 'confirmed']] as const) {
        const l = await lane({removeErrors});
        await l.create();
        const [first, second] = await Promise.all([l.close(), l.close()]);
        assert.equal(first.cleanup, cleanup);
        assert.deepEqual(second, first);
        assert.equal(l.calls.filter(c => c[0] === 'remove').length, 1);
    }
});

test('a failed lookup does not take an emulated tab as gone: grant close still removes it', async () => {
    const l = await lane();
    assert.equal((await l.send('tab.state', {tab: (await l.create()).tab})).code, 'tab-gone');
    assert.deepEqual(await l.close(), {cleanup: 'confirmed', hidden: clean});
    assert.equal(l.attached(), false);
});

test('a failed removal is never counted for an emulated tab, and grant close confirms it or ends its debugger', async () => {
    const once = await lane({removeErrors: 1}), always = await lane({removeErrors: 9});
    for (const l of [once, always]) assert.deepEqual(await l.send('tab.close', {tab: (await l.create()).tab}), {confirmed: false});
    assert.deepEqual(await once.close(), {cleanup: 'confirmed', hidden: clean});
    assert.deepEqual(await always.close(), {cleanup: 'unconfirmed', hidden: {...clean, removed: 0, detached: 1}});
    assert.equal(always.attached(), false);
});

test('a failed removal of a tab Chrome already reported removed is confirmed', async () => {
    const l = await lane({removeErrors: 1, onRemove: e => e.onRemoved.fire(tabId)});
    assert.deepEqual(await l.send('tab.close', {tab: (await l.create()).tab}), {confirmed: true});
    assert.deepEqual(await l.close(), {cleanup: 'confirmed', hidden: clean});
});

test('an ordinary tab whose removal and lookup both fail is still taken as gone', async () => {
    const l = await lane({removeErrors: 1});
    assert.deepEqual(await l.send('tab.close', {tab: (await l.create(false)).tab}), {confirmed: true});
    assert.deepEqual(await l.close(), {cleanup: 'confirmed'});
});

test('no saved password is prepared for or filled in an emulated tab, even after a detach and a swap; an ordinary tab takes one', async () => {
    const facts = {submit: 'none', check: null, mode: 'native-set'};
    const page = ({op}: {op: string}) => op === 'bind' ? {origin: new URL(url).origin, readyState: 'complete'} : op === 'cred.prepare' ? {facts, canonical: JSON.stringify(facts)} : 'filled';
    const fill = async (emulated: boolean) => {
        const l = await lane({page}), {tab} = await l.create(emulated);
        l.e.onDetach.fire({tabId}, 'canceled_by_user'); l.e.onReplaced.fire(70, tabId);
        const {document} = await l.send('document.bind', {tab});
        const prepared = await l.send('credential.prepare', {document, targets: {password: hex(16)}, mode: 'native-set', submit: 'none', world: 'ISOLATED'});
        // Nothing is prepared for the emulated tab, so its fill can only name an unknown handle.
        const secret = {password: 'made-up'};
        const filled = await l.executor.fillPrepared({grant: l.grant, targets: prepared.targets ?? hex(16), factsDigest: prepared.factsDigest ?? '', actionId: hex(16), expiresAt: Date.now() + 5000, secret});
        return {refused: prepared.code && {code: prepared.code, effect: prepared.effect}, filled, secret, page: l.calls.filter(c => c[0] === 'page').map(c => c[1])};
    };
    const secret = {password: ''}, submitted = 'not-dispatched';
    assert.deepEqual(await fill(true), {refused: {code: 'unauthorized-action', effect: 'none'}, filled: {filled: false, submitted, stage: 'refused'}, secret, page: ['bind']});
    assert.deepEqual(await fill(false), {refused: undefined, filled: {filled: true, submitted, stage: 'done'}, secret, page: ['bind', 'cred.prepare', 'cred.fill']});
});

test('an emulated tab is never retained for another grant, even after a detach and a swap; an ordinary tab is', async () => {
    const retain = async (emulated: boolean) => {
        const l = await lane({page: () => ({origin: new URL(url).origin, readyState: 'complete'})}), {tab} = await l.create(emulated);
        l.e.onDetach.fire({tabId}, 'canceled_by_user'); l.e.onReplaced.fire(70, tabId);
        const reply = await l.send('tab.retain', {tab, purpose: 'anchor', profile: hex(16)}, true);
        return {code: reply.code, resource: typeof reply.resource, stored: l.calls.some(c => c[0] === 'retain'), closed: (await l.close()).cleanup, removed: l.calls.some(c => c[0] === 'remove')};
    };
    assert.deepEqual(await retain(true), {code: 'unauthorized-action', resource: 'undefined', stored: false, closed: 'confirmed', removed: true});
    assert.deepEqual(await retain(false), {code: undefined, resource: 'string', stored: true, closed: 'confirmed', removed: false});
});
