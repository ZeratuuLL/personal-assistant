import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {once} from 'node:events';
import {WebSocket} from 'ws';
import {build} from 'esbuild';
import {bounds, type Command} from '../src/hotel/connector/contract.js';
import {createConnectorHost, validConnectorUpgrade} from '../src/hotel/connector/transport/host.js';
import {ConnectorScheduler, delay} from '../src/hotel/connector/transport/scheduler.js';
import {ConnectorSessions} from '../src/hotel/connector/transport/session.js';
import {ConnectorTransport} from '../src/hotel/connector/transport/worker.js';
import {parseFrame, prove, randomHex, socketPath, transcript, verify, type Challenge, type ClientProof} from '../src/hotel/connector/transport/wire.js';
import {HotelConnectorClient} from '../../hotel-harness/src/connector/client.js';
import {command, emptyExecutor, fixture, fixtureToken, hello, installationStore, open} from './fixtures/hotel-connector-transport.js';
import {installationStorageKey} from '../src/hotel/installation.js';
import {readConnectorDiscovery, signConnectorDiscovery, connectorSidecarName} from '../../hotel-harness/src/connector/client-discovery.js';
import {validDiscovery} from '../src/hotel/connector/transport/wire.js';

test('G3 ordinary bridge rejects non-loopback, invalid Host/Origin, duplicate headers and wrong path', async () => {
    const f = await fixture(); const h = hello();
    const host = await createConnectorHost({discovery: f.discovery, token: fixtureToken, slot: 0, hello: h});
    try {
        const port = f.discovery.ordinaryPorts[0]!;
        const req = {url: socketPath, headers: {host: `127.0.0.1:${port}`, origin: `chrome-extension://${f.connection.extensionId}`}, rawHeaders: ['Host', `127.0.0.1:${port}`, 'Origin', `chrome-extension://${f.connection.extensionId}`]};
        assert.equal(validConnectorUpgrade(req, '127.0.0.1', f.discovery, 0), true);
        for (const remote of [undefined, '10.0.0.1', '::1', '127.0.0.2']) assert.equal(validConnectorUpgrade(req, remote, f.discovery, 0), false);
        assert.equal(validConnectorUpgrade({...req, rawHeaders: [...req.rawHeaders, 'Host', req.headers.host]}, '127.0.0.1', f.discovery, 0), false);
        for (const change of [{host: `localhost:${port}`}, {origin: 'https://www.hilton.com'}, {origin: 'null'}, {origin: 'chrome-extension://' + 'a'.repeat(32)}]) {
            const ws = new WebSocket(`ws://127.0.0.1:${port}${socketPath}`, {headers: {...req.headers, ...change}});
            await assert.rejects(once(ws, 'open')); ws.terminate();
        }
        const ws = new WebSocket(`ws://127.0.0.1:${port}/browser`, {origin: req.headers.origin}); await assert.rejects(once(ws, 'open')); ws.terminate();
    } finally {await host.close(); await f.close();}
});

test('G3 mutual challenge response binds role, slot, epoch and hello; token never crosses wire', async () => {
    const f = await fixture(), h = hello(), host = await createConnectorHost({discovery: f.discovery, token: fixtureToken, slot: 0, hello: h});
    try {
        f.transport.wake(); const connected = await host.ready(Date.now() + 4000);
        const owner = {clientId: h.clientId, operationId: randomHex(), epoch: connected.epoch};
        const reply = await host.request(command(owner, 'operation.open', {provider: 'hilton', purpose: 'search'})); assert.equal(reply.ok, true);
        assert.ok(f.frames.every(frame => !frame.includes(fixtureToken) && !frame.includes('"token"') && !frame.includes('password')));
        const challenge = JSON.parse(f.frames.find(t => t.includes('connector-challenge'))!) as Challenge;
        const client = JSON.parse(f.frames.find(t => t.includes('client-proof'))!) as ClientProof;
        const text = transcript(f.discovery, challenge, client);
        assert.equal(await verify(fixtureToken, 'client', text, client.proof), true);
        assert.equal(await verify(fixtureToken, 'connector', text, client.proof), false);
        assert.equal(await verify(fixtureToken, 'client', transcript(f.discovery, {...challenge, epoch: randomHex()}, client), client.proof), false);
        assert.equal(await verify(fixtureToken, 'client', transcript(f.discovery, {...challenge, slot: 1}, client), client.proof), false);
        assert.equal(await verify(fixtureToken, 'client', transcript(f.discovery, challenge, {...client, hello: {...h, logicVersion: '2.0.0'}}), client.proof), false);
        assert.equal(await verify('0'.repeat(64), 'client', text, client.proof), false);
    } finally {await host.close(); await f.close();}
});

test('G3 connector impersonation and replayed authentication are rejected by fresh host nonce', async () => {
    const f = await fixture(), h = hello(), host = await createConnectorHost({discovery: f.discovery, token: fixtureToken, slot: 0, hello: h});
    const url = `ws://127.0.0.1:${f.discovery.ordinaryPorts[0]}${socketPath}`, origin = `chrome-extension://${f.connection.extensionId}`;
    const challenge: Challenge = {type: 'connector-challenge', nonce: randomHex(32), epoch: randomHex(), generation: f.discovery.generation, slot: 0, hello: f.discovery.connector};
    let oldProof = '';
    try {
        for (let attempt = 0; attempt < 2; attempt++) {
            const ws = new WebSocket(url, {origin}); ws.on('error', () => {}); await once(ws, 'open');
            const message = once(ws, 'message'); ws.send(JSON.stringify(challenge));
            const [raw] = await message; const client = JSON.parse(raw.toString()) as ClientProof;
            const proof = await prove(fixtureToken, 'connector', transcript(f.discovery, challenge, client));
            if (attempt === 0) {oldProof = proof; ws.send(JSON.stringify({type: 'connector-proof', proof: '0'.repeat(64)}));}
            else {assert.notEqual(proof, oldProof); ws.send(JSON.stringify({type: 'connector-proof', proof: oldProof}));}
            await once(ws, 'close');
        }
        await assert.rejects(host.ready(Date.now() + 25), {code: 'admission-timeout'});
    } finally {await host.close(); await f.close();}
});

test('G1/G4 eight ordinary listeners and reserved ninth lane; two CLI versions share one artifact', async () => {
    const f = await fixture(), clients: HotelConnectorClient[] = [];
    try {
        f.transport.wake();
        const openings = Array.from({length: 8}, (_, i) => HotelConnectorClient.connect({enabled: true, root: f.root, hello: hello(i % 2 ? '2.1.0' : '1.0.0'), admissionMs: 6000}));
        clients.push(...await Promise.all(openings));
        assert.deepEqual(clients.map(c => c.host.slot).sort(), [0, 1, 2, 3, 4, 5, 6, 7]);
        const reserved = await HotelConnectorClient.connect({enabled: true, root: f.root, hello: hello(), lane: 'credential', admissionMs: 6000}); clients.push(reserved); assert.equal(reserved.host.slot, 8);
        await assert.rejects(reserved.open({provider: 'hilton', purpose: 'authentication'}), {code: 'unauthorized-action'});
        await assert.rejects(HotelConnectorClient.connect({enabled: true, root: f.root, hello: hello(), admissionMs: 50}), {code: 'admission-timeout'});
        const waiting = HotelConnectorClient.connect({enabled: true, root: f.root, hello: hello(), admissionMs: 6000});
        const freedSlot = clients[3]!.host.slot;
        await clients[3]!.close(); const excess = await waiting; clients.push(excess); assert.equal(excess.host.slot, freedSlot);
        const a = await clients[0]!.open({provider: 'hilton', purpose: 'search'}), b = await clients[1]!.open({provider: 'ihg', purpose: 'search'});
        assert.notEqual(a.owner.clientId, b.owner.clientId);
        assert.equal((await clients[0]!.call(a, 'operation.state', {})).state, 'active');
        await assert.rejects(clients[1]!.call(a, 'operation.state', {}), {code: 'ownership-mismatch'});
        await clients[0]!.finish(a); await clients[1]!.finish(b);
        assert.equal(fs.readFileSync(f.root + '/connection.json', 'utf8'), f.original);
    } finally {await Promise.all(clients.map(c => c.close())); await f.close();}
});

test('G4 real sockets reconnect to the same operation; worker restart fails old epoch closed', async () => {
    const f = await fixture(); let restarted: ConnectorTransport | undefined;
    const h = hello(); let client: HotelConnectorClient | undefined;
    try {
        f.transport.wake(); client = await HotelConnectorClient.connect({enabled: true, root: f.root, hello: h, admissionMs: 6000});
        const op = await client.open({provider: 'marriott', purpose: 'search'});
        await client.close(); client = await HotelConnectorClient.connect({enabled: true, root: f.root, hello: h, admissionMs: 6000});
        await assert.rejects(client.call(op, 'operation.state', {}), {code: 'ownership-mismatch'});
        const resumed = await client.resume(op); assert.equal(resumed.state, 'active'); assert.equal(resumed.deadline, op.deadline);
        f.transport.stop(); await delay(20);
        const scheduler = await ConnectorScheduler.create(f.store, 0), sessions = new ConnectorSessions(scheduler, emptyExecutor);
        restarted = new ConnectorTransport({enabled: true, discovery: f.discovery, token: fixtureToken}, sessions, f.installation, f.factory); await restarted.wake();
        await assert.rejects(client.resume(op), {code: 'effect-unknown'});
        await assert.rejects(client.open({provider: 'marriott', purpose: 'authentication', admissionMs: 50}), {code: 'admission-timeout'});
        assert.equal(await scheduler.settleRecovered('marriott', async () => true), true);
        const next = await client.open({provider: 'marriott', purpose: 'authentication'}); await client.finish(next);
    } finally {await client?.close(); restarted?.stop(); await f.close();}
});

test('G1/G3 command frame limit is exact UTF-8 bytes including whitespace, with fixed errors', async () => {
    assert.deepEqual(parseFrame('{}'.padEnd(bounds.commandBytes), bounds.commandBytes), {});
    assert.throws(() => parseFrame('{}'.padEnd(bounds.commandBytes + 1), bounds.commandBytes), {code: 'oversized'});
    assert.throws(() => parseFrame('"' + 'é'.repeat(bounds.commandBytes / 2) + '"', bounds.commandBytes), {code: 'oversized'});
    const f = await fixture(), h = hello(), host = await createConnectorHost({discovery: f.discovery, token: fixtureToken, slot: 0, hello: h});
    try {
        f.transport.wake(); const connected = await host.ready(Date.now() + 4000);
        const c = command({clientId: h.clientId, operationId: randomHex(), epoch: connected.epoch}, 'operation.open', {provider: 'hilton', purpose: 'search'});
        assert.equal((await host.request(c)).ok, true);
        const oversize: Command = {...c, requestId: randomHex(), params: {password: 'PRIVATE'.repeat(20000)}};
        await assert.rejects(host.request(oversize), {code: 'invalid-input'});
    } finally {await host.close(); await f.close();}
});

test('G1 feature boundary leaves 0.3 entrypoint dormant and new browser transport bundles without Node dependencies', async () => {
    assert.doesNotMatch(fs.readFileSync('packages/browser-extension/src/hotel/worker.ts', 'utf8'), /connector\/transport/);
    assert.doesNotMatch(fs.readFileSync('packages/hotel-harness/src/cli.ts', 'utf8'), /connector\/client/);
    const result = await build({entryPoints: ['packages/browser-extension/src/hotel/connector/transport/worker.ts'], bundle: true, platform: 'browser', format: 'esm', write: false, target: 'chrome120', logLevel: 'silent'});
    assert.ok(result.outputFiles[0]!.text.includes('ConnectorTransport'));
});

test('G3 authenticated wire rejects oversized commands and replayed client proofs without dispatch', async () => {
    const {WebSocketServer} = await import('ws');
    const f = await fixture(), server = new WebSocketServer({port: f.discovery.ordinaryPorts[0]!, host: '127.0.0.1'});
    const h = hello(); let priorClient: ClientProof | undefined;
    try {
        await once(server, 'listening');
        const incoming = once(server, 'connection'); f.transport.wake(); const [socket] = await incoming as [WebSocket];
        const [first] = await once(socket, 'message'); const challenge = JSON.parse(first.toString()) as Challenge;
        const client = {type: 'client-proof' as const, nonce: randomHex(32), hello: h, proof: ''};
        client.proof = await prove(fixtureToken, 'client', transcript(f.discovery, challenge, client)); priorClient = client;
        let response = once(socket, 'message'); socket.send(JSON.stringify(client)); assert.equal(JSON.parse((await response)[0].toString()).type, 'connector-proof');
        const own = {clientId: h.clientId, operationId: randomHex(), epoch: challenge.epoch};
        response = once(socket, 'message'); socket.send(JSON.stringify(command(own, 'operation.open', {provider: 'hilton', purpose: 'search'}))); assert.equal(JSON.parse((await response)[0].toString()).ok, true);
        for (const length of [bounds.commandBytes - 1, bounds.commandBytes]) {
            response = once(socket, 'message'); socket.send(JSON.stringify(command(own, 'operation.state')).padEnd(length)); assert.equal(JSON.parse((await response)[0].toString()).ok, true);
        }
        response = once(socket, 'message'); const closed = once(socket, 'close'); socket.send(JSON.stringify(command(own, 'operation.state')).padEnd(bounds.commandBytes + 1));
        assert.deepEqual(JSON.parse((await response)[0].toString()), {type: 'transport-error', code: 'oversized'}); await closed;
        const [replacement] = await once(server, 'connection') as [WebSocket];
        const [second] = await once(replacement, 'message'); assert.notEqual(JSON.parse(second.toString()).nonce, challenge.nonce);
        response = once(replacement, 'message'); replacement.send(JSON.stringify(priorClient));
        assert.deepEqual(JSON.parse((await response)[0].toString()), {type: 'transport-error', code: 'access-denied'});
    } finally {await f.close(); for(const socket of server.clients) socket.terminate(); await new Promise<void>(resolve => server.close(() => resolve()));}
});

test('G4 socket loss during an action reports effect-unknown and reconnect returns recorded completion without replay', async () => {
    const {capability, deferred} = await import('./fixtures/hotel-connector-transport.js');
    const tab = {kind: 'tab' as const, id: randomHex()}, begun = deferred<void>(), action = deferred<unknown>(); let effects = 0;
    const state = {tab, document: null, route: 'marriott.home', ready: 'complete', owned: true};
    const f = await fixture({capabilities: [capability('tab.create'), capability('tab.navigate')], async settle() {return true;}, async execute(c, ctx) {
        if (c.method === 'tab.create') {ctx.bindHandle({handle: tab, connected: true, quarantined: false}); return state;}
        effects++; begun.resolve(); return action.promise;
    }});
    const h = hello(); let client: HotelConnectorClient | undefined;
    try {
        f.transport.wake(); client = await HotelConnectorClient.connect({enabled: true, root: f.root, hello: h, admissionMs: 6000});
        const op = await client.open({provider: 'marriott', purpose: 'search'});
        await client.call(op, 'tab.create', {route: 'marriott.home', href: 'https://www.marriott.com/', intentId: randomHex()});
        const params = {tab, route: 'marriott.home' as const, href: 'https://www.marriott.com/', actionId: randomHex()}, requestId = randomHex();
        const unknown = assert.rejects(client.call(op, 'tab.navigate', params, {requestId}), {code: 'effect-unknown'});
        await begun.promise; await client.close(); await unknown; action.resolve(state);
        client = await HotelConnectorClient.connect({enabled: true, root: f.root, hello: h, admissionMs: 6000}); await client.resume(op);
        assert.deepEqual(await client.call(op, 'tab.navigate', params, {requestId}), state);
        assert.deepEqual(await client.call(op, 'tab.navigate', params), state); assert.equal(effects, 1); await client.finish(op);
    } finally {action.resolve(state); await client?.close(); await f.close();}
});

test('G3/G4 wrong-operation replies cannot cross boundaries or erase action uncertainty', async () => {
    const f = await fixture(), h = hello(), host = await createConnectorHost({discovery: f.discovery, token: fixtureToken, slot: 0, hello: h});
    try {
        for (const method of ['operation.state', 'tab.navigate'] as const) {
            const socket = new WebSocket(`ws://127.0.0.1:${f.discovery.ordinaryPorts[0]}${socketPath}`, {origin: `chrome-extension://${f.connection.extensionId}`}); socket.on('error', () => {});
            await once(socket, 'open');
            const challenge: Challenge = {type: 'connector-challenge', nonce: randomHex(32), epoch: randomHex(), generation: f.discovery.generation, slot: 0, hello: f.discovery.connector};
            let message = once(socket, 'message'); socket.send(JSON.stringify(challenge));
            const client = JSON.parse((await message)[0].toString()) as ClientProof;
            socket.send(JSON.stringify({type: 'connector-proof', proof: await prove(fixtureToken, 'connector', transcript(f.discovery, challenge, client))}));
            await host.ready(Date.now() + 3000);
            const owner = {clientId: h.clientId, operationId: randomHex(), epoch: challenge.epoch};
            const c = command(owner, method, method === 'tab.navigate' ? {tab: {kind: 'tab', id: randomHex()}, route: 'marriott.home', href: 'https://www.marriott.com/', actionId: randomHex()} : {});
            message = once(socket, 'message'); const result = assert.rejects(host.request(c), {code: method === 'tab.navigate' ? 'effect-unknown' : 'invalid-result'});
            await message; const closed = once(socket, 'close');
            socket.send(JSON.stringify({protocol: 1, requestId: c.requestId, owner: {...owner, operationId: randomHex()}, method, ok: false, error: {code: 'internal-error'}}));
            await result; await closed;
        }
    } finally {await host.close(); await f.close();}
});

const badInstallations = (current: string): [string, unknown][] => [
    ['32-hex development value', current.slice(0, 32)], ['uppercase', current.toUpperCase()], ['padded', current + '0'], ['truncated', current.slice(1)],
    ['whitespace', ' ' + current.slice(1)], ['non-string', [current]], ['null', null], ['different value', randomHex(32)],
];

test('Ruling 6 discovery carries exactly the 64-hex installation value and rejects 32-hex, uppercase, padded and coerced IDs', async () => {
    const f = await fixture();
    try {
        assert.match(f.discovery.installationId, /^[a-f0-9]{64}$/);
        assert.equal(validDiscovery(f.discovery), true);
        for (const [, value] of badInstallations(f.discovery.installationId).filter(([name]) => name !== 'different value')) {
            assert.equal(validDiscovery({...f.discovery, installationId: value}), false);
            assert.throws(() => new ConnectorTransport({enabled: true, discovery: {...f.discovery, installationId: value} as never, token: fixtureToken}, f.sessions, f.installation, f.factory), {code: 'invalid-input'});
        }
        assert.throws(() => new ConnectorTransport({enabled: true, discovery: f.discovery, token: fixtureToken}, f.sessions, undefined as never, f.factory), {code: 'invalid-input'});
        // Discovery readback is unchanged; the sidecar proof covers the complete value.
        assert.deepEqual((await readConnectorDiscovery(f.root)).discovery, f.discovery);
        const changed = {...f.discovery, installationId: randomHex(32)}, signed = await signConnectorDiscovery(f.discovery, f.connection);
        fs.writeFileSync(f.root + '/' + connectorSidecarName, JSON.stringify({discovery: changed, proof: signed.proof}), {mode: 0o600});
        await assert.rejects(readConnectorDiscovery(f.root), {code: 'access-denied'});
    } finally {await f.close();}
});

test('Ruling 6 bridge transcript binds the complete installation value; frames never carry it', async () => {
    const f = await fixture(), h = hello(), host = await createConnectorHost({discovery: f.discovery, token: fixtureToken, slot: 0, hello: h});
    try {
        await f.transport.wake(); await host.ready(Date.now() + 4000);
        const challenge = JSON.parse(f.frames.find(t => t.includes('connector-challenge'))!) as Challenge;
        const client = JSON.parse(f.frames.find(t => t.includes('client-proof'))!) as ClientProof;
        assert.equal(await verify(fixtureToken, 'client', transcript(f.discovery, challenge, client), client.proof), true);
        const id = f.discovery.installationId;
        for (const other of [randomHex(32), id.slice(0, 63) + (id.endsWith('0') ? '1' : '0')])
            assert.equal(await verify(fixtureToken, 'client', transcript({...f.discovery, installationId: other}, challenge, client), client.proof), false);
        assert.ok(f.frames.every(frame => !frame.includes(id)));
    } finally {await host.close(); await f.close();}
});

test('Ruling 6 wake refuses absent, malformed, unequal or unreadable stored identity: no socket, no generation, admission stopped', async () => {
    const cases: [string, (s: ReturnType<typeof installationStore>, id: string) => void][] = [
        ['absent', s => { delete s.values[installationStorageKey]; }], ['unreadable', s => { s.fail = true; }],
        ...badInstallations('0'.repeat(64)).map(([name]) => [name, (s: ReturnType<typeof installationStore>, id: string) => { s.values[installationStorageKey] = Object.fromEntries(badInstallations(id))[name]; }] as [string, (s: ReturnType<typeof installationStore>, id: string) => void]),
    ];
    for (const [name, mutate] of cases) {
        const f = await fixture();
        let sockets = 0;
        try {
            mutate(f.installation, f.discovery.installationId);
            const before = structuredClone(f.installation.values);
            for (const transport of [f.transport, new ConnectorTransport({enabled: true, discovery: f.discovery, token: fixtureToken},
                new ConnectorSessions(await ConnectorScheduler.create(f.store, 0), emptyExecutor), f.installation, url => { sockets++; return f.factory(url); })]) {
                // First start and after an MV3 restart (fresh instance) both refuse.
                await assert.rejects(transport.wake(), {code: 'invalid-input'}, name);
                await assert.rejects(transport.wake(), {code: 'invalid-input'}, name);
                transport.stop();
            }
            assert.equal(f.sockets.length + sockets, 0, name);
            assert.deepEqual(f.installation.values, before, name);
            const peer = {id: randomHex(), clientId: randomHex(), lane: 'ordinary' as const};
            await assert.rejects(open(f.sessions, peer), /effect-unknown/, name);
        } finally {await f.close();}
    }
});

test('Ruling 6 automatic reconnect re-reads storage; a failed check stops every socket and retry timer and opens nothing', async () => {
    const f = await fixture(), h = hello(), host = await createConnectorHost({discovery: f.discovery, token: fixtureToken, slot: 0, hello: h});
    try {
        await f.transport.wake(); await host.ready(Date.now() + 4000);
        const readsAtStart = f.installation.reads;
        await delay(1300); // unlistened slots retry, each retry passes the same check
        assert.ok(f.installation.reads > readsAtStart);
        f.installation.values[installationStorageKey] = randomHex(32);
        await delay(1300);
        const settled = f.sockets.length;
        await delay(2200);
        assert.equal(f.sockets.length, settled, 'no new connector WebSocket after a failed reconnect check');
        assert.ok(f.sockets.every(socket => socket.readyState === WebSocket.CLOSED || socket.readyState === WebSocket.CLOSING));
        await assert.rejects(f.transport.wake(), {code: 'invalid-input'});
        await assert.rejects(open(f.sessions, {id: randomHex(), clientId: randomHex(), lane: 'ordinary'}), /effect-unknown/);
    } finally {await host.close(); await f.close();}
});

test('Ruling 6 a running transport that loses its stored identity refuses reconnect even when the socket that dropped was authenticated', async () => {
    const f = await fixture(), h = hello();
    let host = await createConnectorHost({discovery: f.discovery, token: fixtureToken, slot: 0, hello: h});
    try {
        await f.transport.wake(); await host.ready(Date.now() + 4000);
        delete f.installation.values[installationStorageKey];
        await host.close();
        host = await createConnectorHost({discovery: f.discovery, token: fixtureToken, slot: 0, hello: h});
        await assert.rejects(host.ready(Date.now() + 2500), {code: 'admission-timeout'});
        assert.equal(Object.hasOwn(f.installation.values, installationStorageKey), false, 'nothing generated');
    } finally {await host.close(); await f.close();}
});
