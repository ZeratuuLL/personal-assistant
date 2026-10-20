import test from 'node:test';
import assert from 'node:assert/strict';
import {ConnectorScheduler, delay} from '../src/hotel/connector/transport/scheduler.js';
import {ConnectorSessions, type PrimitiveExecutor} from '../src/hotel/connector/transport/session.js';
import type {Handle} from '../src/hotel/connector/contract.js';
import {randomHex} from '../src/hotel/connector/transport/wire.js';
import {capability, command, deferred, memoryStore, open, peer} from './fixtures/hotel-connector-transport.js';
import {actionId, primitiveFixture, salt, searchURL} from './fixtures/hotel-primitives.js';

const marriott = 'https://www.marriott.com/';

test('5a parallel reads: two reads of one operation overlap, the connector keeps 100 ms spacing, an effect keeps the turn', async () => {
    const tab: Handle = {kind: 'tab', id: randomHex()};
    const state = {tab, document: null, route: 'marriott.home', ready: 'complete', owned: true};
    const held: {method: string; at: number; done: ReturnType<typeof deferred<unknown>>}[] = [];
    const executor: PrimitiveExecutor = {capabilities: ['tab.create', 'tab.navigate', 'tab.state'].map(m => capability(m as 'tab.create')), async settle() { return true; }, async execute(c, ctx) {
        if (c.method === 'tab.create') { ctx.bindHandle({handle: tab, connected: true, quarantined: false}); return state; }
        const done = deferred<unknown>(); held.push({method: c.method, at: Date.now(), done}); return done.promise;
    }};
    const sessions = new ConnectorSessions(await ConnectorScheduler.create(memoryStore(), 100), executor), p = peer();
    try {
        const op = await open(sessions, p);
        await sessions.dispatch(p, command(op.owner, 'tab.create', {route: 'marriott.home', href: marriott, intentId: randomHex()}));
        const first = sessions.dispatch(p, command(op.owner, 'tab.state', {tab}));
        const second = sessions.dispatch(p, command(op.owner, 'tab.state', {tab}));
        while (held.length < 2) await delay(5);
        // Both reads run at once; the second still waited for its own spacing slot.
        assert.deepEqual(held.map(h => h.method), ['tab.state', 'tab.state']);
        assert.ok(held[1]!.at - held[0]!.at >= 95, `spacing kept (${held[1]!.at - held[0]!.at} ms)`);
        // An effect starts after the yielded reads and keeps the turn: a later read waits for it.
        const effect = sessions.dispatch(p, command(op.owner, 'tab.navigate', {tab, route: 'marriott.home', href: marriott, actionId: randomHex()}));
        while (held.length < 3) await delay(5);
        assert.equal(held[2]!.method, 'tab.navigate');
        const after = sessions.dispatch(p, command(op.owner, 'tab.state', {tab}));
        await delay(250); assert.equal(held.length, 3, 'the read after an effect waits for its settlement');
        held[2]!.done.resolve(state);
        assert.ok((await effect).ok);
        while (held.length < 4) await delay(5);
        assert.ok(held[3]!.at - held[2]!.at >= 95, 'spacing after the effect');
        for (const h of held) h.done.resolve(state);
        assert.ok((await first).ok && (await second).ok && (await after).ok);
    } finally { for (const h of held) h.done.resolve(state); sessions.stop(); }
});

test('5a reader/writer tab fence: same-document fetch.read reads overlap; an exclusive command waits for both', async t => {
    const f = primitiveFixture({href: marriott, html: '<title>Home</title>'}); t.after(f.close);
    const document = await f.pin();
    const finish: (() => void)[] = [];
    f.win.fetch = () => new Promise(resolve => { finish.push(() => resolve(new Response('{}', {headers: {'content-type': 'application/json'}}))); });
    const a = f.execute('fetch.read', {document, endpoint: 'marriott.identity', input: {}, salt}, 5000);
    const b = f.execute('fetch.read', {document, endpoint: 'marriott.identity', input: {}, salt}, 5000);
    while (finish.length < 2) await delay(2);
    let exclusiveDone = false;
    const exclusive = f.execute('dom.read', {document, selector: 'title', fields: ['count']}, 5000).then(value => { exclusiveDone = true; return value; });
    await delay(50); assert.equal(exclusiveDone, false, 'the exclusive read waits for the shared reads');
    finish[0]!(); await a; await delay(20); assert.equal(exclusiveDone, false, 'still one shared read in flight');
    finish[1]!(); await b;
    assert.equal((await exclusive).total, 1);
});

const page = `<title>Results</title><div id="list"><div data-testid="card">Card</div></div>
<nav><a class="next" aria-label="NextPage" href="">Next</a><a class="away" href="https://evil.example/next">Away</a><a class="blank" href="/x" target="_blank">Blank</a><a class="js" href="javascript:void(0)">JS</a></nav>
<form id="external" action="https://evil.example/post"><button type="button" class="ext">Go</button></form>
<form id="login" action="/signin"><input type="password" name="pw"><button class="signin">Sign in</button><button type="button" class="toggle">Show</button></form>
<form id="pay" action="/pay"><input type="text" autocomplete="cc-number"><button type="button" class="pay">Pay</button></form>
<div id="card-region" role="dialog"><input type="text" name="cvc"><span class="cvc-help">Help</span></div><div><input type="password" name="elsewhere"></div><button type="button" class="beside">Beside</button>
<form id="plain" action="/search/findHotels.mi"><button class="find">Find</button></form>
<button class="disabled" disabled>Off</button><input type="file" class="file">`;
const node = async (f: ReturnType<typeof primitiveFixture>, document: Handle & {kind: 'document'}, selector: string) =>
    (await f.execute('dom.read', {document, selector, fields: ['node']})).rows[0].node;

test('dom.click and dom.scroll act only on dom.read nodes of the owned document, under channel invariants', async t => {
    const f = primitiveFixture({href: searchURL, html: page}); t.after(f.close);
    const scrolled: unknown[] = [];
    f.win.Element.prototype.scrollIntoView = function (this: Element, options: unknown) { scrolled.push([this.className, options]); };
    const clicks: string[] = [];
    f.win.document.addEventListener('click', event => { clicks.push((event.target as Element).className); event.preventDefault(); });
    const document = await f.pin();
    // A scroll and a click on dom.read nodes.
    const card = await node(f, document, '[data-testid="card"]');
    const scroll = await f.execute('dom.scroll', {document, node: card, actionId: actionId(), block: 'end'});
    assert.deepEqual(scroll, {actionId: scroll.actionId, effect: 'performed', document});
    assert.deepEqual(JSON.parse(JSON.stringify(scrolled)), [['', {block: 'end', inline: 'nearest', behavior: 'instant'}]]);
    const next = await node(f, document, 'a.next'), id = actionId();
    const clicked = await f.execute('dom.click', {document, node: next, actionId: id});
    assert.deepEqual(clicked, {actionId: id, effect: 'performed', document, clicked: true, documentSame: true, urlChanged: false});
    assert.deepEqual(clicks, ['next']);
    // Single use: the same request replays the receipt without a second click; another request with the ID is refused.
    assert.deepEqual(await f.execute('dom.click', {document, node: next, actionId: id}), clicked); assert.deepEqual(clicks, ['next']);
    await assert.rejects(f.execute('dom.click', {document, node: card, actionId: id}), (e: any) => e.code === 'effect-unknown');
    // A plain same-origin form button is allowed.
    await f.execute('dom.click', {document, node: await node(f, document, 'button.find'), actionId: actionId()});
    // A password field elsewhere on the page (not in the element's form, fieldset or dialog) does not refuse it.
    await f.execute('dom.click', {document, node: await node(f, document, 'button.beside'), actionId: actionId()});
    assert.deepEqual(clicks, ['next', 'find', 'beside']);
    // Channel refusals: nothing is clicked.
    for (const selector of ['a.away', 'a.blank', 'a.js', 'button.ext', 'button.signin', 'button.toggle', 'button.pay', 'span.cvc-help', 'button.disabled', 'input.file']) {
        await assert.rejects(f.execute('dom.click', {document, node: await node(f, document, selector), actionId: actionId()}), (e: any) => e.code === 'unauthorized-action', selector);
    }
    assert.deepEqual(clicks, ['next', 'find', 'beside']);
    // Only dom.read nodes: an unknown handle is stale; a node from another document is refused.
    await assert.rejects(f.execute('dom.click', {document, node: {kind: 'node', id: '9'.repeat(32)}, actionId: actionId()}), (e: any) => ['stale-handle', 'ownership-mismatch'].includes(e.code));
    // A removed node is replaced, never re-resolved.
    const gone = await node(f, document, '[data-testid="card"]'); f.win.document.getElementById('list')!.innerHTML = '';
    await assert.rejects(f.execute('dom.scroll', {document, node: gone, actionId: actionId()}), (e: any) => e.code === 'node-replaced');
});

test('dom.click receipt reports a URL the click changed', async t => {
    const f = primitiveFixture({href: searchURL, html: '<button class="go">Go</button>'}); t.after(f.close);
    f.win.document.addEventListener('click', () => { f.win.history.pushState({}, '', searchURL + '#/2/'); });
    const document = await f.pin();
    const result = await f.execute('dom.click', {document, node: await node(f, document, 'button.go'), actionId: actionId()});
    assert.equal(result.clicked, true); assert.equal(result.urlChanged, true); assert.equal(result.documentSame, true);
});
