import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {build} from 'esbuild';
import {beginPairing, finishPairing, pairingSignature} from '../../browser-extension/src/hotel/connector/credentials/bootstrap.js';
import {loadPinned} from '../../browser-extension/src/hotel/connector/credentials/crypto.js';
import {randomHex} from '../../browser-extension/src/hotel/connector/transport/wire.js';
import type {PairingOffer} from '../../browser-extension/src/hotel/connector/pairing.js';
import {fileIdentityStore} from '../src/hotel-credential-channel/store.js';
import {identityStore} from './fixtures/hotel-channel.js';

test('G3 signed-worker pairing mode is credential-free and absent from ordinary recover arguments', {timeout: 15000}, async t => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'n5-pairing-')), directory = path.join(home, 'Library', 'Application Support', 'Personal Assistant', 'hotel-credential-worker');
    const children: ReturnType<typeof spawn>[] = [];
    t.after(async () => {
        await Promise.all(children.map(async child => {
            if (child.exitCode !== null || child.signalCode !== null) return;
            const exited = once(child, 'exit'); child.kill(); await exited;
        }));
        fs.rmSync(home, {recursive: true, force: true});
    });
    fs.mkdirSync(directory, {recursive: true, mode: 0o700});
    // Compile the real entry once, as the packaged worker does, instead of charging
    // four independent tsx module-graph startups to the unchanged 15-second test cap.
    const entry = path.join(home, 'entry.mjs');
    await build({entryPoints: ['packages/credential-worker/src/entry.ts'], outfile: entry, bundle: true, platform: 'node', format: 'esm', target: 'node22', external: ['playwright-core', 'ws'], logLevel: 'silent'});
    fs.symlinkSync(fs.realpathSync('node_modules'), path.join(home, 'node_modules'), 'dir');
    const start = (args: string[]) => {
        const child = spawn(process.execPath, [entry, ...args], {env: {...process.env, HOME: home}, stdio: ['pipe', 'pipe', 'ignore']});
        children.push(child); return child;
    };
    const child = start(['--hotel-pairing']), lines = readline.createInterface({input: child.stdout})[Symbol.asyncIterator]();
    const read = async () => {const row = await lines.next(); assert.equal(row.done, false); return JSON.parse(row.value!);};
    const send = (value: unknown) => child.stdin.write(JSON.stringify(value) + '\n');
    const connector = identityStore(), authorization = {mode: 'trusted-deliberate-installation' as const, installationId: randomHex()}, bootstrapId = randomHex();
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
