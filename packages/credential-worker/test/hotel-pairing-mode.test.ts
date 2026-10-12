import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {beginPairing, finishPairing, pairingSignature} from '../../browser-extension/src/hotel/connector/credentials/bootstrap.js';
import {loadPinned} from '../../browser-extension/src/hotel/connector/credentials/crypto.js';
import {randomHex} from '../../browser-extension/src/hotel/connector/transport/wire.js';
import type {PairingOffer} from '../../browser-extension/src/hotel/connector/pairing.js';
import {fileIdentityStore} from '../src/hotel-credential-channel/store.js';
import {identityStore} from './fixtures/hotel-channel.js';

test('G3 signed-worker pairing mode is credential-free and absent from ordinary recover arguments', {timeout: 15000}, async t => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'n5-pairing-')), directory = path.join(home, 'Library', 'Application Support', 'Personal Assistant', 'hotel-credential-worker');
    t.after(() => fs.rmSync(home, {recursive: true, force: true})); fs.mkdirSync(directory, {recursive: true, mode: 0o700});
    const start = (args: string[]) => spawn(process.execPath, ['--import', 'tsx', 'packages/credential-worker/src/entry.ts', ...args], {env: {...process.env, HOME: home}, stdio: ['pipe', 'pipe', 'ignore']});
    const child = start(['--hotel-pairing']), lines = readline.createInterface({input: child.stdout})[Symbol.asyncIterator]();
    t.after(() => child.kill());
    const read = async () => {const row = await lines.next(); assert.equal(row.done, false); return JSON.parse(row.value!);};
    const send = (value: unknown) => child.stdin.write(JSON.stringify(value) + '\n');
    const connector = identityStore(), authorization = {mode: 'trusted-deliberate-installation' as const, installationId: randomHex(32)}, bootstrapId = randomHex();
    const local = await beginPairing(connector, 'connector', authorization, bootstrapId);
    send({action: 'begin', authorization, bootstrapId}); const offer = await read() as PairingOffer;
    assert.equal(offer.endpoint.role, 'signed-worker'); assert.ok(!JSON.stringify(offer).includes('PrivateKey'));
    send({action: 'sign', offer: local.offer}); const {signature: workerSignature} = await read();
    const connectorSignature = await pairingSignature(local, offer);
    const exited = once(child, 'exit'); send({action: 'finish', connectorSignature, workerSignature, replacePin: false});
    const acceptance = await read(); assert.equal(acceptance.mode, 'credential-free-pairing'); await exited;
    await finishPairing(connector, local, offer, connectorSignature, workerSignature, authorization);
    const persisted = await loadPinned(fileIdentityStore(directory), 'signed-worker'); assert.deepEqual(persisted.pin.peer, local.local.identity);
    const before = fs.readFileSync(path.join(directory, 'pin.json'), 'utf8');
    for (const args of [['hilton', 'fixture', '--hotel-pairing'], ['hilton', 'fixture']]) {
        const ordinary = start(args); let output = ''; ordinary.stdout.on('data', part => {output += part;});
        ordinary.stdin.end('{}'); await once(ordinary, 'exit'); assert.equal(output, 'failed\n');
        assert.equal(fs.readFileSync(path.join(directory, 'pin.json'), 'utf8'), before);
    }
    const invalid = start(['--hotel-pairing']); let output = ''; invalid.stdout.on('data', part => {output += part;});
    invalid.stdin.end(JSON.stringify({action: 'begin', authorization, bootstrapId: randomHex(), credential: {username: 'sentinel-user', password: 'sentinel-password'}}) + '\n');
    await once(invalid, 'exit'); assert.equal(output, 'failed\n'); assert.equal(fs.readFileSync(path.join(directory, 'pin.json'), 'utf8'), before);
});

test('Ruling 6 pairing mode refuses 32-hex, uppercase and padded installation IDs before generating any worker identity', {timeout: 30000}, async t => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'n9-iid-pairing-')), directory = path.join(home, 'Library', 'Application Support', 'Personal Assistant', 'hotel-credential-worker');
    t.after(() => fs.rmSync(home, {recursive: true, force: true})); fs.mkdirSync(directory, {recursive: true, mode: 0o700});
    const id = randomHex(32);
    for (const installationId of [id.slice(0, 32), id.toUpperCase(), id + '0', id.slice(1), 7]) {
        const child = spawn(process.execPath, ['--import', 'tsx', 'packages/credential-worker/src/entry.ts', '--hotel-pairing'], {env: {...process.env, HOME: home}, stdio: ['pipe', 'pipe', 'ignore']});
        let output = ''; child.stdout.on('data', part => {output += part;});
        child.stdin.end(JSON.stringify({action: 'begin', authorization: {mode: 'trusted-deliberate-installation', installationId}, bootstrapId: randomHex()}) + '\n');
        await once(child, 'exit');
        assert.equal(output, 'failed\n'); assert.deepEqual(fs.readdirSync(directory), []);
    }
});
