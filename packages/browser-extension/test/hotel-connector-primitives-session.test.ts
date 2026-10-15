import test from 'node:test';
import assert from 'node:assert/strict';
import {primitiveFixture, salt} from './fixtures/hotel-primitives.js';
import {memoryStore} from './fixtures/hotel-connector-transport.js';
import {ihgOfferInput} from './fixtures/hotel-connector-wire.js';
import {ConnectorSessions, type PrimitiveExecutor} from '../src/hotel/connector/transport/session.js';
import {ConnectorScheduler} from '../src/hotel/connector/transport/scheduler.js';
import {bounds, methods, type Command} from '../src/hotel/connector/contract.js';

test('G8 N1 and N3 share retained capture, replay and pending-frame buffer accounting', async t => {
    const f = primitiveFixture({href: 'https://www.ihg.com/hotels/us/en/reservation', provider: 'ihg', html: '', extended: true}); t.after(f.close);
    const executor: PrimitiveExecutor = {capabilities: [...f.primitive.capabilities, methods['tab.create'].capability],
        async execute(command, context) {
            if (command.method === 'tab.create') {
                context.bindHandle({handle: f.tab, connected: true, quarantined: false});
                const document = await f.primitive.documentForTab(f.tab, context);
                return {tab: f.tab, document, route: 'ihg.home', ready: 'complete', owned: true};
            }
            return f.primitive.execute(command, context);
        }, settle: (owner, deadline) => f.primitive.settle(owner, deadline)};
    const scheduler = await ConnectorScheduler.create(memoryStore(), 0), sessions = new ConnectorSessions(scheduler, executor);
    const peer = {id: '4'.repeat(32), clientId: f.context.owner.clientId, lane: 'ordinary' as const};
    f.setEpoch(sessions.epoch);
    const send = (command: Command) => sessions.dispatch(peer, command);
    assert.equal((await send(f.command('operation.open', {provider: 'ihg', purpose: 'search'}))).ok, true);
    const created = await send(f.command('tab.create', {route: 'ihg.home', href: f.win.location.href, intentId: '5'.repeat(32)}));
    assert.equal(created.ok, true); if (!created.ok) return;
    const document = (created.result as any).document;
    f.win.eval(`window.APIGEE_ENDPOINT='https://apis.ihg.com/'; window.APIGEE_APIKEY_VALUE='private-api-key'; window.IHG_Page={Data:{brand:'ihg',language:'en',country:'us',locale:'en_US'}};`);
    let calls = 0; const base = JSON.stringify({padding: ''});
    f.win.fetch = async () => { calls++; return new Response(JSON.stringify({padding: ' '.repeat(bounds.ihgOffersMaxBytes - Buffer.byteLength(base))}), {headers: {'content-type': 'application/json'}}); };
    const request = f.command('fetch.read', {document, endpoint: 'ihg.offers', input: ihgOfferInput, salt, maxBodyBytes: bounds.ihgOffersMaxBytes});
    const first = await send(request); assert.equal(first.ok, true);
    const replay = await send({...request, requestId: '6'.repeat(32)}); assert.equal(replay.ok, false); if (!replay.ok) assert.equal(replay.error.code, 'buffer-exhausted');
    assert.equal(calls, 1);
    if (first.ok) {
        const proof = await send(f.command('private.prove', {result: (first.result as any).result})); assert.equal(proof.ok, true); if (proof.ok) assert.deepEqual(proof.result, first.result);
        const outbound = sessions.outbound(first, bounds.outboundBytes); assert.equal(outbound.ok, false); if (!outbound.ok) assert.equal(outbound.error.code, 'buffer-exhausted');
    }
    const closed = await send(f.command('operation.close', {})); assert.equal(closed.ok, true);
});
test('settled read replies stay unreachable and uncounted; duplicates in flight join; released captures leave the budget', async () => {
    const {capability, command, deferred, open, peer} = await import('./fixtures/hotel-connector-transport.js');
    const {jsonBytes} = await import('../src/hotel/connector/schema.js');
    const tab = {kind: 'tab' as const, id: '7'.repeat(32)}, document = {kind: 'document' as const, id: '9'.repeat(32)};
    const state = {tab, document: null, route: 'marriott.home', ready: 'complete', owned: true};
    // About 400 KB of public text per read: 21 settled reads exceed 8 MB if any stay reachable.
    const snapshot = {document, rows: Array.from({length: 50}, () => ({text: 'public text '.repeat(660)})), visitedNodes: 50, complete: true, limit: null};
    let captured = 0, release = false, gate: Promise<void> | undefined; const ids: string[] = [];
    const executor: PrimitiveExecutor = {capabilities: [capability('tab.create'), capability('tab.state'), capability('document.snapshot')], async settle() {return true;},
        async execute(c, context) {
            if (c.method === 'tab.create') { context.bindHandle({handle: tab, connected: true, quarantined: false}); context.bindHandle({handle: document, tab: tab.id, document: document.id, connected: true, quarantined: false}); return state; }
            if (c.method === 'document.snapshot') { await gate; return structuredClone(snapshot); }
            if (release) context.releaseCaptures!(ids.splice(0));
            const id = (++captured).toString(16).padStart(32, '0'); context.capture({result: {kind: 'private-result', id}} as any); ids.push(id);
            return state;
        }};
    const sessions = new ConnectorSessions(await ConnectorScheduler.create(memoryStore(), 0), executor), p = peer();
    try {
        const op = await open(sessions, p);
        assert.equal((await sessions.dispatch(p, command(op.owner, 'tab.create', {route: 'marriott.home', href: 'https://www.marriott.com/', intentId: '8'.repeat(32)}))).ok, true);
        const read = () => command(op.owner, 'document.snapshot', {document, authority: 'marriott.catalog', selectors: ['.property-card']});
        // A duplicate that arrives while the read runs joins it.
        const running = deferred<void>(); gate = running.promise;
        const first = read(), joined = [sessions.dispatch(p, first), sessions.dispatch(p, first)];
        running.resolve(); const [a, b] = await Promise.all(joined); gate = undefined;
        assert.equal(a!.ok && b!.ok, true); assert.equal(a, b);
        for (let i = 0; i < 20; i++) assert.equal((await sessions.dispatch(p, read())).ok, true);
        const again = await sessions.dispatch(p, first); assert.equal(!again.ok && again.error.code, 'invalid-input');
        // What the operation still holds is what it counts: no settled record reaches a reply body.
        const operation = [...(sessions as any).operations.values()][0];
        const retained = (await Promise.all([...operation.records.values()].map(async (r: any) => [r.reply, await r.pending]))).flat();
        assert.ok(retained.every((reply: any) => !reply?.ok || reply.method !== 'document.snapshot'));
        const held = retained.reduce((sum: number, reply: unknown) => sum + jsonBytes(reply ?? null), 0);
        assert.ok(held <= operation.publicBytes + operation.privateBytes + operation.captureBytes, `${held} retained bytes are counted`);
        assert.ok(operation.publicBytes < 1024 * 1024, 'read replies are not charged');
        for (let i = 0; i < bounds.privateResultsPerOperation; i++) assert.equal((await sessions.dispatch(p, command(op.owner, 'tab.state', {tab}))).ok, true);
        const full = await sessions.dispatch(p, command(op.owner, 'tab.state', {tab})); assert.equal(!full.ok && full.error.code, 'buffer-exhausted');
        release = true;
        assert.equal((await sessions.dispatch(p, command(op.owner, 'tab.state', {tab}))).ok, true);
    } finally {sessions.stop();}
});
