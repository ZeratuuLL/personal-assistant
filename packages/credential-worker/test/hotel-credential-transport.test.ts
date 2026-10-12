import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {paired, identityStore, ticket as newTicket} from './fixtures/hotel-channel.js';
import {fixture, command, hello, peer, open, memoryStore} from '../../browser-extension/test/fixtures/hotel-connector-transport.js';
import {HotelCredentialChannel} from '../../browser-extension/src/hotel/connector/credentials/channel.js';
import {ConnectorTransport} from '../../browser-extension/src/hotel/connector/transport/worker.js';
import {ConnectorSessions, type PrimitiveExecutor} from '../../browser-extension/src/hotel/connector/transport/session.js';
import {ConnectorScheduler} from '../../browser-extension/src/hotel/connector/transport/scheduler.js';
import {createConnectorHost} from '../../browser-extension/src/hotel/connector/transport/host.js';
import {methods} from '../../browser-extension/src/hotel/connector/contract.js';
import {canonical, offerSchema, seal, sign, type CredentialHello} from '../../browser-extension/src/hotel/connector/credentials/crypto.js';
import {randomHex} from '../../browser-extension/src/hotel/connector/transport/wire.js';
import {submitHotelCredential} from '../src/hotel-credential-channel/recovery.js';
import {fileIdentityStore, receiptAccess} from '../src/hotel-credential-channel/store.js';
import {ReceiptConsumer} from '../../hotel-harness/src/connector/receipts.js';

function executor(channel: HotelCredentialChannel, document = {kind: 'document' as const, id: randomHex()}): PrimitiveExecutor {
    return {capabilities: [...channel.capabilities, methods['tab.create'].capability],
        async execute(c, context) {
            if (c.method === 'credentials.submit') return channel.execute(c, context);
            const tab = {kind: 'tab' as const, id: randomHex()};
            context.bindHandle({handle: document, tab: tab.id, document: document.id, connected: true, quarantined: false});
            context.bindHandle({handle: tab, tab: tab.id, connected: true, quarantined: false});
            return {tab, document, route: 'hilton.login', ready: 'complete', owned: true};
        }, settle: owner => channel.settle(owner)};
}

for (const delivery of ['receipt', 'lost-ack'] as const) test(`G3/G6 reserved sealed lane ${delivery}: failed status, secret-free traffic and no replay`, async t => {
    const store = identityStore(), document = {kind: 'document' as const, id: randomHex()}; let submissions = 0;
    const channel = new HotelCredentialChannel(store, {submit: async (_doc, secret) => {
        submissions++; assert.deepEqual(secret, {username: 'sentinel-user', password: 'sentinel-password'}); return 'submitted';
    }});
    const f = await fixture(executor(channel, document)), p = await paired(f.discovery.installationId);
    store.identity = p.connector.identity; store.pin = p.connector.pin;
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'n5-receipt-')), pinDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'n5-pin-'));
    t.after(() => {fs.rmSync(directory, {recursive: true, force: true}); fs.rmSync(pinDirectory, {recursive: true, force: true});});
    const pins = fileIdentityStore(pinDirectory); await pins.writeIdentity(p.w.local); await pins.writePin(p.worker.pin!);
    const transport = new ConnectorTransport({enabled: true, discovery: f.discovery, token: f.connection.token}, f.sessions, f.installation, f.factory, (peer, value) => channel.handle(f.sessions, peer, value));
    const client = hello(), host = await createConnectorHost({discovery: f.discovery, token: f.connection.token, slot: 0, hello: client});
    try {
        transport.wake(); const challenge = await host.ready(Date.now() + 3000);
        const owner = {clientId: client.clientId, operationId: randomHex(), epoch: challenge.epoch}, end = Date.now() + 10000;
        assert.equal((await host.request(command(owner, 'operation.open', {provider: 'hilton', purpose: 'authentication'}, {deadline: end}))).ok, true);
        assert.equal((await host.request(command(owner, 'tab.create', {route: 'hilton.login', href: 'https://www.hilton.com/en/hilton-honors/login/', intentId: randomHex()}, {deadline: end}))).ok, true);
        const ticket = {...newTicket(), owner, expiresAt: end}, secret = {username: 'sentinel-user', password: 'sentinel-password'}, start = Date.now();
        assert.equal(await submitHotelCredential({directory, store: p.worker, dispatch: {version: 1, ticket, document}, credential: secret,
            discovery: f.discovery, token: f.connection.token, signal: new AbortController().signal,
            hostFactory: async options => {
                const real = await createConnectorHost(options);
                return {...real, credentialExchange: async (value, deadline, signal) => {
                    const result = await real.credentialExchange(value, deadline, signal);
                    // The connector already performed the effect and signed its
                    // acknowledgment. Lose only that acknowledgment at the worker.
                    if (delivery === 'lost-ack' && value && typeof value === 'object' && 'ciphertext' in value) throw Error('fixture-lost-ack');
                    return result;
                }};
            }}), 'failed');
        assert.equal(submissions, 1); assert.deepEqual(secret, {username: '', password: ''});
        const receipt = new ReceiptConsumer(await receiptAccess(directory, pinDirectory)).consume(ticket, start, end);
        if (delivery === 'receipt') assert.equal(await receipt, 'submitted');
        else await assert.rejects(receipt, {code: 'receipt-invalid'});
        for (const frame of f.frames) for (const forbidden of ['sentinel-user', 'sentinel-password', f.connection.token, 'authenticated']) assert.ok(!frame.includes(forbidden));
        assert.ok(f.frames.some(frame => frame.includes('X25519-HKDF-SHA256-AES256GCM-Ed25519')));
        const oldEnvelope = JSON.parse(f.frames.find(frame => frame.includes('X25519-HKDF-SHA256-AES256GCM-Ed25519'))!);
        await assert.rejects(channel.handle(f.sessions, {id: randomHex(), clientId: owner.clientId, lane: 'credential'}, oldEnvelope), {code: 'effect-unknown'});
    } finally {await host.close(); transport.stop(); await f.close();}
});

for (const fault of ['replay', 'wrong-operation', 'missing-pin', 'changed-pin', 'cancelled', 'timeout', 'reload'] as const) test(`G3/G6 ${fault} cannot redispatch a sealed credential`, async () => {
    const p = await paired(), document = {kind: 'document' as const, id: randomHex()}; let effects = 0;
    const channel = new HotelCredentialChannel(p.connector, {submit: async () => {effects++; return 'submitted';}});
    const journal = memoryStore(), scheduler = await ConnectorScheduler.create(journal, 0), sessions = new ConnectorSessions(scheduler, executor(channel, document));
    const ordinary = peer(), admitted = await open(sessions, ordinary, {provider: 'hilton', purpose: 'authentication'});
    const worker = {...peer(ordinary.clientId), lane: 'credential' as const};
    try {
        assert.equal((await sessions.dispatch(ordinary, command(admitted.owner, 'tab.create', {route: 'hilton.login', href: 'https://www.hilton.com/en/hilton-honors/login/', intentId: randomHex()}))).ok, true);
        const ticket = {...newTicket(), owner: admitted.owner, expiresAt: Math.min(admitted.deadline, Date.now() + 10000)};
        const body = {type: 'credential-hello' as const, ticket, document, workerKeyId: p.w.local.identity.keyId, connectorKeyId: p.c.local.identity.keyId, nonce: randomHex(32)};
        const hello: CredentialHello = {...body, signature: await sign(p.w.local, 'hello', body)};
        const offer = await channel.handle(sessions, worker, hello); assert.ok(offerSchema.check(offer));
        const envelope = await seal(p.w.local, p.worker.pin!, offer, {username: 'fixture-user', password: 'fixture-password'});
        if (fault === 'replay') {await channel.handle(sessions, worker, envelope); assert.equal(effects, 1);}
        if (fault === 'wrong-operation') envelope.ticket.owner = {...envelope.ticket.owner, operationId: randomHex()};
        if (fault === 'missing-pin') p.connector.pin = undefined;
        if (fault === 'changed-pin') p.connector.pin!.peer = (await paired(p.authorization.installationId)).w.local.identity;
        if (fault === 'cancelled') await sessions.dispatch(ordinary, command(admitted.owner, 'operation.cancel', {}));
        if (fault === 'timeout') envelope.ticket.expiresAt = Date.now() - 1;
        if (fault === 'reload') {
            sessions.stop();
            const next = new HotelCredentialChannel(p.connector, {submit: async () => {effects++; return 'submitted';}});
            await assert.rejects(next.handle(sessions, worker, envelope), {code: 'effect-unknown'});
            await assert.rejects(next.handle(sessions, worker, hello));
        } else await assert.rejects(channel.handle(sessions, worker, envelope));
        assert.equal(effects, fault === 'replay' ? 1 : 0);
        assert.ok(!canonical(envelope).includes('fixture-password'));
    } finally {sessions.stop();}
});
