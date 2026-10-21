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

/** Bundle the real worker entry once per test HOME, with Playwright replaced by a
 * substitute that records any access. Each spawn then avoids a fresh tsx
 * module-graph startup, which under root-suite load can exceed the test cap. */
async function bundledPairingWorker(home: string, children: ReturnType<typeof spawn>[]) {
    // Compile the real entry once, as the packaged worker does, instead of charging
    // independent tsx module-graph startups to the unchanged test caps.
    const entry = path.join(home, 'entry.mjs');
    const browserAccess = path.join(home, 'playwright-access.log'), playwright = path.join(home, 'playwright-substitute.mjs');
    // Any browser-object access must fail this test even if the worker catches the
    // exception. The macOS hotel-native-abi.test.ts keeps the bundle's real Playwright import.
    fs.writeFileSync(playwright, `import {appendFileSync} from 'node:fs';
function unexpectedBrowserAccess() {
    appendFileSync(${JSON.stringify(browserAccess)}, 'access\\n');
    throw new Error('Unexpected Playwright access');
}
export const chromium = new Proxy(unexpectedBrowserAccess, {
    get: unexpectedBrowserAccess, set: unexpectedBrowserAccess, apply: unexpectedBrowserAccess,
    construct: unexpectedBrowserAccess, has: unexpectedBrowserAccess, ownKeys: unexpectedBrowserAccess,
    getOwnPropertyDescriptor: unexpectedBrowserAccess, defineProperty: unexpectedBrowserAccess,
    deleteProperty: unexpectedBrowserAccess, getPrototypeOf: unexpectedBrowserAccess,
    setPrototypeOf: unexpectedBrowserAccess, isExtensible: unexpectedBrowserAccess, preventExtensions: unexpectedBrowserAccess,
});
`);
    await build({entryPoints: ['packages/credential-worker/src/entry.ts'], outfile: entry, bundle: true, platform: 'node', format: 'esm', target: 'node22', external: ['ws'], alias: {'playwright-core': playwright}, logLevel: 'silent'});
    const assertBrowserUntouched = () => assert.equal(fs.existsSync(browserAccess), false, 'worker touched the forbidden Playwright substitute');
    fs.symlinkSync(fs.realpathSync('node_modules'), path.join(home, 'node_modules'), 'dir');
    const start = (args: string[]) => {
        const child = spawn(process.execPath, [entry, ...args], {env: {...process.env, HOME: home}, stdio: ['pipe', 'pipe', 'ignore']});
        children.push(child); return child;
    };
    return {start, assertBrowserUntouched};
}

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
    const {start, assertBrowserUntouched} = await bundledPairingWorker(home, children);
    const child = start(['--hotel-pairing']), lines = readline.createInterface({input: child.stdout})[Symbol.asyncIterator]();
    const read = async () => {const row = await lines.next(); assert.equal(row.done, false); return JSON.parse(row.value!);};
    const send = (value: unknown) => child.stdin.write(JSON.stringify(value) + '\n');
    const connector = identityStore(), authorization = {mode: 'trusted-deliberate-installation' as const, installationId: randomHex(32)}, bootstrapId = randomHex();
    const local = await beginPairing(connector, 'connector', authorization, bootstrapId);
    send({action: 'begin', installation: 'first-install', authorization, bootstrapId}); const offer = await read() as PairingOffer;
    assert.equal(offer.endpoint.role, 'signed-worker'); assert.ok(!JSON.stringify(offer).includes('PrivateKey'));
    send({action: 'sign', offer: local.offer}); const {signature: workerSignature} = await read();
    const connectorSignature = await pairingSignature(local, offer);
    const exited = once(child, 'exit'); send({action: 'finish', connectorSignature, workerSignature, replacePin: false});
    const acceptance = await read(); assert.equal(acceptance.mode, 'credential-free-pairing'); await exited; assertBrowserUntouched();
    await finishPairing(connector, local, offer, connectorSignature, workerSignature, authorization);
    const persisted = await loadPinned(fileIdentityStore(directory), 'signed-worker'); assert.deepEqual(persisted.pin.peer, local.local.identity);
    const before = fs.readFileSync(path.join(directory, 'pin.json'), 'utf8');
    for (const args of [['hilton', 'fixture', '--hotel-pairing'], ['hilton', 'fixture']]) {
        const ordinary = start(args); let output = ''; ordinary.stdout.on('data', part => {output += part;});
        ordinary.stdin.end('{}'); await once(ordinary, 'exit'); assert.equal(output, 'failed\n');
        assertBrowserUntouched();
        assert.equal(fs.readFileSync(path.join(directory, 'pin.json'), 'utf8'), before);
    }
    const invalid = start(['--hotel-pairing']); let output = ''; invalid.stdout.on('data', part => {output += part;});
    invalid.stdin.end(JSON.stringify({action: 'begin', installation: 'first-install', authorization, bootstrapId: randomHex(), credential: {username: 'sentinel-user', password: 'sentinel-password'}}) + '\n');
    await once(invalid, 'exit'); assert.equal(output, 'failed\n'); assert.equal(fs.readFileSync(path.join(directory, 'pin.json'), 'utf8'), before);
    assertBrowserUntouched();
});

test('Ruling 6 pairing mode refuses 32-hex, uppercase and padded installation IDs before generating any worker identity', {timeout: 30000}, async t => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'n9-iid-pairing-')), directory = path.join(home, 'Library', 'Application Support', 'Personal Assistant', 'hotel-credential-worker');
    const children: ReturnType<typeof spawn>[] = [];
    t.after(async () => {
        await Promise.all(children.map(async child => {
            if (child.exitCode !== null || child.signalCode !== null) return;
            const exited = once(child, 'exit'); child.kill(); await exited;
        }));
        fs.rmSync(home, {recursive: true, force: true});
    });
    fs.mkdirSync(directory, {recursive: true, mode: 0o700});
    const {start, assertBrowserUntouched} = await bundledPairingWorker(home, children);
    const id = randomHex(32);
    for (const installationId of [id.slice(0, 32), id.toUpperCase(), id + '0', id.slice(1), 7]) {
        const child = start(['--hotel-pairing']);
        let output = ''; child.stdout!.on('data', part => {output += part;});
        child.stdin!.end(JSON.stringify({action: 'begin', installation: 'first-install', authorization: {mode: 'trusted-deliberate-installation', installationId}, bootstrapId: randomHex()}) + '\n');
        await once(child, 'exit');
        assert.equal(output, 'failed\n'); assert.deepEqual(fs.readdirSync(directory), []);
        assertBrowserUntouched();
    }
});
