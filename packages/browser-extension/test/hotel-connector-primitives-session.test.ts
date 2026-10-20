import test from 'node:test';
import assert from 'node:assert/strict';
import {primitiveFixture, salt} from './fixtures/hotel-primitives.js';
import {memoryStore} from './fixtures/hotel-connector-transport.js';
import {ihgOfferInput} from './fixtures/hotel-connector-wire.js';
import {ConnectorSessions, type PrimitiveExecutor} from '../src/hotel/connector/transport/session.js';
import {ConnectorScheduler} from '../src/hotel/connector/transport/scheduler.js';
import {bounds, methods, type Command} from '../src/hotel/connector/contract.js';

/** The real N3 executor behind N1, on an IHG reservation page whose offers endpoint returns `body(n)` for the n-th call. */
async function ihgSession(t: {after(fn: () => void): void}, body: (call: number) => unknown) {
    const f = primitiveFixture({href: 'https://www.ihg.com/hotels/us/en/reservation', provider: 'ihg', html: '', extended: true}); t.after(f.close);
    const executor: PrimitiveExecutor = {capabilities: [...f.primitive.capabilities, methods['tab.create'].capability],
        async execute(command, context) {
            if (command.method === 'tab.create') {
                context.bindHandle({handle: f.tab, connected: true, quarantined: false});
                const document = await f.primitive.documentForTab(f.tab, context);
                return {tab: f.tab, document, route: 'ihg.home', ready: 'complete', owned: true};
            }
            return f.primitive.execute(command, context);
        }, settle: (owner, deadline) => f.primitive.settle(owner, deadline), discardResult: (owner, id) => f.primitive.discardResult(owner, id)};
    const scheduler = await ConnectorScheduler.create(memoryStore(), 0), sessions = new ConnectorSessions(scheduler, executor);
    t.after(() => sessions.stop());
    const peer = {id: '4'.repeat(32), clientId: f.context.owner.clientId, lane: 'ordinary' as const, refusalDiagnostic: true};
    f.setEpoch(sessions.epoch);
    const send = (command: Command) => sessions.dispatch(peer, command);
    assert.equal((await send(f.command('operation.open', {provider: 'ihg', purpose: 'search'}))).ok, true);
    const created = await send(f.command('tab.create', {route: 'ihg.home', href: f.win.location.href, intentId: '5'.repeat(32)}));
    assert.equal(created.ok, true);
    const document = (created as any).result.document;
    f.win.eval(`window.APIGEE_ENDPOINT='https://apis.ihg.com/'; window.APIGEE_APIKEY_VALUE='private-api-key'; window.IHG_Page={Data:{brand:'ihg',language:'en',country:'us',locale:'en_US'}};`);
    let calls = 0;
    f.win.fetch = async () => new Response(JSON.stringify(body(++calls)), {headers: {'content-type': 'application/json'}});
    const operation = () => [...(sessions as any).operations.values()][0];
    return {f, sessions, peer, send, document, operation, calls: () => calls};
}
const padded = (bytes: number) => ({padding: ' '.repeat(bytes - Buffer.byteLength(JSON.stringify({padding: ''})))});

test('G8 N1 and N3 share retained capture and pending-frame accounting; an undeliverable reply releases its capture', async t => {
    const {f, sessions, peer, send, document, operation, calls} = await ihgSession(t, () => padded(bounds.ihgOffersMaxBytes));
    const request = f.command('fetch.read', {document, endpoint: 'ihg.offers', input: ihgOfferInput, salt, maxBodyBytes: bounds.ihgOffersMaxBytes});
    const first = await send(request); assert.equal(first.ok, true);
    // The raw 4 MiB body is not retained after projection, so a second 4 MiB read dispatches.
    const second = await send({...request, requestId: '6'.repeat(32)}); assert.equal(second.ok, true); assert.equal(calls(), 2);
    if (!first.ok || !second.ok) return;
    const proof = await send(f.command('private.prove', {result: (first.result as any).result})); assert.equal(proof.ok, true); if (proof.ok) assert.deepEqual(proof.result, first.result);
    const op = operation(), before = {private: op.privateBytes, capture: op.captureBytes, captures: op.captures.size};
    // A socket backlog that leaves no room replaces the reply: its private result is released everywhere.
    const outbound = sessions.outbound(second, bounds.operationBufferedBytes, peer); assert.equal(outbound.ok, false);
    if (!outbound.ok) { assert.equal(outbound.error.code, 'buffer-exhausted'); assert.equal(outbound.error.diagnostic?.budgetStage, 'outbound'); assert.equal(outbound.error.diagnostic?.budgetLimitKiB, bounds.operationBufferedBytes / 1024); }
    assert.equal(op.captures.size, before.captures - 1); assert.ok(op.captureBytes < before.capture); assert.ok(op.privateBytes < before.private);
    const lost = await send(f.command('private.prove', {result: (second.result as any).result})); assert.equal(!lost.ok && lost.error.code, 'ownership-mismatch');
    // Idempotent: a repeated replacement changes nothing more.
    sessions.outbound(second, bounds.operationBufferedBytes, peer); assert.equal(op.captures.size, before.captures - 1);
    // A peer without the diagnostic opt-in receives the code only.
    const plain = sessions.outbound(first, bounds.operationBufferedBytes); assert.deepEqual(!plain.ok && plain.error, {code: 'buffer-exhausted'});
    const closed = await send(f.command('operation.close', {})); assert.equal(closed.ok, true);
});

test('a reply replaced by buffer-exhausted at delivery discards its capture; the next read dispatches and succeeds', async () => {
    const {capability, command, peer} = await import('./fixtures/hotel-connector-transport.js');
    const {endpoints} = await import('../src/hotel/connector/security-registry.js');
    const tab = {kind: 'tab' as const, id: '7'.repeat(32)}, document = {kind: 'document' as const, id: '9'.repeat(32)};
    const discarded: string[] = []; let reads = 0, executorBytes = 0;
    const executor: PrimitiveExecutor = {capabilities: [capability('tab.create'), capability('fetch.read')], async settle() {return true;},
        discardResult(_owner, id) { discarded.push(id); executorBytes = 0; return executorBytes; },
        async execute(c, context) {
            if (c.method === 'tab.create') { context.bindHandle({handle: tab, connected: true, quarantined: false}); context.bindHandle({handle: document, tab: tab.id, document: document.id, connected: true, quarantined: false}); return {tab, document, route: 'ihg.home', ready: 'complete', owned: true}; }
            const large = ++reads === 1, result = {kind: 'private-result' as const, id: reads.toString(16).padStart(32, '0')};
            const observation = {result, salt, capturedAt: Date.now(), structure: [], identities: [], facts: [], complete: true, limit: null,
                public: Array.from({length: large ? 900 : 1}, (_, i) => ({path: ['hotels', 0, 'productDefinitions', i, 'description'], value: 'Room description words. '.repeat(160)}))};
            context.bindHandle({handle: result, tab: tab.id, document: document.id, connected: true, quarantined: false});
            context.capture({projection: endpoints['ihg.offers'].projection, identities: [], facts: [], salt, result, observation});
            // The executor's own retained copy (raw plus observation) for this result.
            executorBytes = large ? 5 * 1024 * 1024 : 4096; context.retainPrivateBytes(executorBytes);
            return observation;
        }};
    const sessions = new ConnectorSessions(await ConnectorScheduler.create(memoryStore(), 0), executor), p = {...peer(), refusalDiagnostic: true};
    try {
        const o = {clientId: p.clientId, operationId: '1'.repeat(32), epoch: sessions.epoch};
        assert.equal((await sessions.dispatch(p, command(o, 'operation.open', {provider: 'ihg', purpose: 'search'}))).ok, true);
        assert.equal((await sessions.dispatch(p, command(o, 'tab.create', {route: 'ihg.home', href: 'https://www.ihg.com/hotels/us/en/reservation', intentId: '8'.repeat(32)}))).ok, true);
        const read = () => command(o, 'fetch.read', {document, endpoint: 'ihg.offers', input: ihgOfferInput, salt});
        const refused = await sessions.dispatch(p, read());
        assert.equal(!refused.ok && refused.error.code, 'buffer-exhausted');
        if (!refused.ok) assert.equal(refused.error.diagnostic?.budgetStage, 'reply');
        const op = [...(sessions as any).operations.values()][0];
        assert.deepEqual(discarded, ['1'.padStart(32, '0')]);
        assert.equal(op.captures.size, 0); assert.equal(op.captureBytes, 0); assert.equal(op.privateBytes, 0);
        assert.equal(op.handles.has('1'.padStart(32, '0')), false);
        const next = await sessions.dispatch(p, read());
        assert.equal(next.ok, true); assert.equal(reads, 2); assert.equal(op.captures.size, 1);
    } finally {sessions.stop();}
});

test('settled commands refund their payload bytes: 200 large offers reads with release stay within one operation budget', async t => {
    const {f, send, document, operation, calls} = await ihgSession(t, () => padded(1024 * 1024));
    // 256 registered public paths make each command about 23 KiB (charged three times while it runs).
    const publicPaths = Array.from({length: 256}, (_, i) => ['hotels', i % 16, 'rateDetails', 'offers', i >> 4, 'totalRate', 'feeTaxSubTotals', 0, 'feeTaxGroups', 0, 'amount']);
    let after10 = 0;
    for (let i = 0; i < 200; i++) {
        const read = await send(f.command('fetch.read', {document, endpoint: 'ihg.offers', input: ihgOfferInput, salt, maxBodyBytes: 2 * 1024 * 1024, publicPaths}));
        assert.equal(read.ok, true, `read ${i}: ${read.ok ? '' : JSON.stringify(read.error)}`); if (!read.ok) return;
        const released = await send(f.command('private.release', {result: (read.result as any).result})); assert.equal(released.ok, true);
        if (i === 9) after10 = operation().publicBytes;
    }
    assert.equal(calls(), 200);
    const op = operation();
    assert.equal(op.captures.size, 0); assert.equal(op.captureBytes, 0);
    // Only fixed per-record bytes remain: no payload grows with the operation.
    assert.ok(op.publicBytes < 512 * 1024, String(op.publicBytes));
    assert.ok((op.publicBytes - after10) / 190 < 4096, 'per-hotel growth is a bounded record only');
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

test('B1-release: through real ConnectorSessions a release frees both ledgers, deletes the binding and adds no site pacing', async t => {
    const f = primitiveFixture({href: 'https://www.ihg.com/hotels/us/en/reservation', provider: 'ihg', html: ''}); t.after(f.close);
    f.win.eval("window.APIGEE_ENDPOINT='https://apis.ihg.com/';window.APIGEE_APIKEY_VALUE='PRIVATE_KEY';window.IHG_Page={Data:{brand:'6c',country:'us',language:'en',locale:'us/en'}}");
    f.win.fetch = async () => new Response(JSON.stringify([{clarifiedLocation: 'Miami', searchContext: {documentId: 'public-doc'}}]), {headers: {'content-type': 'application/json'}});
    let lose = false;
    const executor: PrimitiveExecutor = {capabilities: [...f.primitive.capabilities, methods['tab.create'].capability],
        async execute(command, context) {
            if (command.method === 'tab.create') {
                context.bindHandle({handle: f.tab, connected: true, quarantined: false});
                return {tab: f.tab, document: await f.primitive.documentForTab(f.tab, context), route: 'ihg.home', ready: 'complete', owned: true};
            }
            const result = await f.primitive.execute(command, context);
            // A reply that arrives after the caller's timeout: the release itself still completes.
            if (lose && command.method === 'private.release') await new Promise(resolve => setTimeout(resolve, 200));
            return result;
        }, settle: (owner, deadline) => f.primitive.settle(owner, deadline)};
    // A one-second site interval: any pacing charge for release would be visible.
    const scheduler = await ConnectorScheduler.create(memoryStore(), 1000), sessions = new ConnectorSessions(scheduler, executor);
    t.after(() => sessions.stop());
    const peer = {id: '4'.repeat(32), clientId: f.context.owner.clientId, lane: 'ordinary' as const};
    f.setEpoch(sessions.epoch);
    const send = (command: Command) => sessions.dispatch(peer, command);
    assert.equal((await send(f.command('operation.open', {provider: 'ihg', purpose: 'authentication'}))).ok, true);
    const created = await send(f.command('tab.create', {route: 'ihg.home', href: f.win.location.href, intentId: '5'.repeat(32)}));
    assert.equal(created.ok, true); if (!created.ok) return;
    const document = (created.result as any).document;
    const read = async () => { const reply = await send(f.command('fetch.read', {document, endpoint: 'ihg.destinations', input: {destination: 'Miami', chainCode: '6c'}, salt})); assert.equal(reply.ok, true); return (reply as any).result; };
    const n1 = [...(sessions as any).operations.values()][0], n3 = () => [...(f.primitive as any).operations.values()][0];
    const ledgers = () => ({n1Captures: n1.captures.size, n1Bytes: n1.captureBytes, n1Private: n1.privateBytes, n3Captures: n3().captures.size, n3Bytes: n3().privateBytes});
    const kept = await read();
    const before = ledgers(), records = n1.publicBytes;
    const polled = await read();
    assert.equal(ledgers().n1Captures, before.n1Captures + 1);
    const paced = (scheduler as any).nextRequestAt, started = Date.now();
    const release = f.command('private.release', {result: polled.result});
    const acknowledged = await send(release);
    assert.deepEqual(acknowledged, {protocol: 1, requestId: release.requestId, owner: f.context.owner, method: 'private.release', ok: true, result: {acknowledged: true}});
    assert.ok(Date.now() - started < 500, 'no site pacing wait'); assert.equal((scheduler as any).nextRequestAt, paced, 'the pacing timestamp did not move');
    assert.deepEqual(ledgers(), before, 'both capture ledgers and their retained bytes return to their prior values');
    assert.ok(n1.publicBytes > records, 'ordinary command record costs remain');
    assert.equal(n1.handles.has(polled.result.id), false);
    assert.deepEqual(await send(release), acknowledged, 'the same request ID replays its record');
    const refused = async (method: any, params: unknown) => { const reply = await send(f.command(method, params)); assert.equal(!reply.ok && reply.error.code, 'ownership-mismatch', method); };
    await refused('private.release', {result: polled.result});
    await refused('private.prove', {result: polled.result});
    const catalog = {detailsInput: {rebrandStartDate: '2099-11-23', geoLocationDistance: {distanceType: 'STRAIGHT_LINE', distanceUnit: 'MI'}, size: 120, sortBy: 'DISTANCE'}};
    await refused('fetch.read', {document, endpoint: 'ihg.catalog', input: catalog, salt, privateInputs: [{pair: 'ihg.search-context', result: polled.result, indices: [0]}]});
    await refused('fetch.read', {document, endpoint: 'ihg.catalog', input: catalog, salt, configurationSource: polled.result});
    await refused('url.observe', {document, source: 'ihg.redirect', result: polled.result});
    const proof = await send(f.command('private.prove', {result: kept.result}));
    assert.equal(proof.ok, true, 'an unrelated retained proof stays valid'); if (proof.ok) assert.deepEqual(proof.result, kept);
    // A lost reply: the caller times out, yet the binding is deleted inside the task before the next command runs.
    const late = await read(); lose = true;
    const timed = await send(f.command('private.release', {result: late.result}, 50));
    assert.equal(!timed.ok && timed.error.code, 'timeout');
    await refused('private.prove', {result: late.result});
    assert.equal(n1.captures.has(late.result.id), false);
});

test('2.7.1: a pending read joined after a resume by a peer that did not opt in delivers that peer the code-only error', async t => {
    const {frozenBaseContract} = await import('./fixtures/frozen-contract.js');
    const {replyMatchesCommand} = await import('../src/hotel/connector/contract.js');
    const base = await frozenBaseContract();
    const results = 'https://www.ihg.com/hotels/us/en/find-hotels/hotel-search?qDest=Tampa%2C%20FL&qCiD=4&qCoD=6&qCiMy=102026&qCoMy=102026&qAdlt=2&qRms=1&qChld=0&qRtP=6CBARC';
    const f = primitiveFixture({href: results, provider: 'ihg', html: '<main></main>', extended: true}); t.after(f.close);
    const executor: PrimitiveExecutor = {capabilities: [...f.primitive.capabilities, methods['tab.create'].capability],
        async execute(command, context) {
            if (command.method !== 'tab.create') return f.primitive.execute(command, context);
            context.bindHandle({handle: f.tab, connected: true, quarantined: false});
            return {tab: f.tab, document: await f.primitive.documentForTab(f.tab, context), route: 'ihg.search', ready: 'complete', owned: true};
        }, settle: (owner, deadline) => f.primitive.settle(owner, deadline)};
    const sessions = new ConnectorSessions(await ConnectorScheduler.create(memoryStore(), 0), executor);
    f.setEpoch(sessions.epoch);
    const opted = {id: '4'.repeat(32), clientId: f.context.owner.clientId, lane: 'ordinary' as const, refusalDiagnostic: true};
    const older = {id: '5'.repeat(32), clientId: f.context.owner.clientId, lane: 'ordinary' as const, refusalDiagnostic: false};
    const opened = await sessions.dispatch(opted, f.command('operation.open', {provider: 'ihg', purpose: 'search'}));
    assert.equal(opened.ok, true); if (!opened.ok) return;
    const created = await sessions.dispatch(opted, f.command('tab.create', {route: 'ihg.search', href: results, intentId: '6'.repeat(32)}));
    assert.equal(created.ok, true); if (!created.ok) return;
    // Hold Chrome's tab read, then report a same-document move off the registered route (the refresh refusal).
    let release!: () => void; const held = new Promise<void>(resolve => { release = resolve; });
    f.api.tabs.get = (async () => { await held; return {id: 5, url: results.replace('/hotel-search?', '/hotel-elsewhere?')}; }) as never;
    const read = f.command('sdk.read', {document: (created.result as any).document, operation: 'ihg.configuration', salt});
    let executions = 0; const execute = executor.execute; executor.execute = (command, context) => { if (command.method === 'sdk.read') executions++; return execute(command, context); };
    const first = sessions.dispatch(opted, read);
    await new Promise(resolve => setTimeout(resolve, 20));
    // The same client resumes with a hello that did not opt in, and joins the pending read.
    const resumed = await sessions.dispatch(older, f.command('operation.resume', {resumeProof: (opened.result as any).resumeProof}));
    assert.equal(resumed.ok, true);
    const joined = sessions.dispatch(older, read);
    release();
    const [toOpted, toOlder] = await Promise.all([first, joined]);
    assert.equal(executions, 1, 'the joined read is not executed again');
    assert.deepEqual(toOpted.ok ? null : toOpted.error, {code: 'document-changed', diagnostic: {refusalClass: 'path', addedUnregisteredOnly: false, registeredSame: false,
        channel: {originSame: true, pathSame: false, routeBefore: 'ihg.search', routeAfter: 'none', fragmentBefore: false, fragmentAfter: false, keysAdded: [], keysRemoved: [], keysAddedCount: 0, keysRemovedCount: 0}}});
    assert.deepEqual(toOlder.ok ? null : toOlder.error, {code: 'document-changed'});
    // The frozen pre-2.7.1 reader accepts what the non-opted-in receiver gets.
    const wire = JSON.parse(JSON.stringify(toOlder));
    assert.equal(base.replyMatchesCommand(wire, read), true);
    assert.equal(replyMatchesCommand(wire, read), true);
    assert.equal(base.replyMatchesCommand(JSON.parse(JSON.stringify(toOpted)), read), false, 'the opted-in reply is not for an older reader');
    // The completed read keeps its existing replay refusal for either peer.
    const replay = await sessions.dispatch(older, read);
    assert.deepEqual(replay.ok ? null : replay.error, {code: 'invalid-input'});
    assert.equal(executions, 1);
});
