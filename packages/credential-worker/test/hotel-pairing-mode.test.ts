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
import {generateIdentity, loadPinned} from '../../browser-extension/src/hotel/connector/credentials/crypto.js';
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
    const identityBefore = fs.readFileSync(path.join(directory, 'identity.json'), 'utf8'), before = fs.readFileSync(path.join(directory, 'pin.json'), 'utf8');
    const mismatch = start(['--hotel-pairing']); let mismatchOutput = ''; mismatch.stdout.on('data', part => {mismatchOutput += part;});
    mismatch.stdin.end(JSON.stringify({action: 'begin', installation: 'upgrade',
        authorization: {mode: 'trusted-deliberate-installation', installationId: randomHex(32)}, bootstrapId: randomHex()}) + '\n');
    await once(mismatch, 'exit');
    assert.deepEqual(JSON.parse(mismatchOutput), {type: 'worker-refused', code: 'identity-mismatch'});
    assert.equal(fs.readFileSync(path.join(directory, 'identity.json'), 'utf8'), identityBefore);
    assert.equal(fs.readFileSync(path.join(directory, 'pin.json'), 'utf8'), before);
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

test('device-global worker lock serializes first installs and releases on close or SIGKILL', {timeout: 30000}, async t => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'fresh-pairing-lock-'));
    const directory = path.join(home, 'Library', 'Application Support', 'Personal Assistant', 'hotel-credential-worker');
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
    const begin = async (installationId: string) => {
        const connector = identityStore(), authorization = {mode: 'trusted-deliberate-installation' as const, installationId}, bootstrapId = randomHex();
        const local = await beginPairing(connector, 'connector', authorization, bootstrapId);
        const child = start(['--hotel-pairing']), lines = readline.createInterface({input: child.stdout})[Symbol.asyncIterator]();
        const read = async () => { const row = await lines.next(); assert.equal(row.done, false); return JSON.parse(row.value!); };
        child.stdin.write(JSON.stringify({action: 'begin', installation: 'first-install', authorization, bootstrapId}) + '\n');
        const offer = await read() as PairingOffer;
        return {child, read, connector, authorization, local, offer};
    };
    const complete = async (pairing: Awaited<ReturnType<typeof begin>>) => {
        const {child, read, connector, authorization, local, offer} = pairing;
        child.stdin.write(JSON.stringify({action: 'sign', offer: local.offer}) + '\n');
        const {signature: workerSignature} = await read();
        const connectorSignature = await pairingSignature(local, offer), closed = once(child, 'close');
        child.stdin.write(JSON.stringify({action: 'finish', connectorSignature, workerSignature, replacePin: false}) + '\n');
        const acceptance = await read(); await closed;
        await finishPairing(connector, local, offer, connectorSignature, workerSignature, authorization);
        return acceptance;
    };

    await complete(await begin(randomHex(32)));
    const winner = await begin(randomHex(32));
    assert.equal(winner.offer.endpoint.installationId, winner.authorization.installationId);
    assert.equal(fs.existsSync(path.join(directory, 'pin.json')), false);

    const loserInstallationId = randomHex(32), loserAuthorization = {mode: 'trusted-deliberate-installation' as const, installationId: loserInstallationId};
    const loser = start(['--hotel-pairing']); let loserOutput = ''; loser.stdout.on('data', part => { loserOutput += part; });
    const loserExited = once(loser, 'exit');
    loser.stdin.end(JSON.stringify({action: 'begin', installation: 'first-install', authorization: loserAuthorization, bootstrapId: randomHex()}) + '\n');
    await loserExited;
    assert.equal(loserOutput, 'failed\n');
    assert.notEqual(loser.exitCode, 0);
    const inProgress = JSON.parse(fs.readFileSync(path.join(directory, 'identity.json'), 'utf8'));
    assert.deepEqual(inProgress.identity, winner.offer.endpoint);

    const acceptance = await complete(winner);
    const persisted = await loadPinned(fileIdentityStore(directory), 'signed-worker');
    assert.equal(persisted.local.identity.installationId, winner.authorization.installationId);
    assert.deepEqual(persisted.local.identity, winner.offer.endpoint);
    assert.deepEqual(persisted.pin.peer, winner.local.local.identity);
    assert.equal(acceptance.worker.keyId, persisted.local.identity.keyId);

    // The descriptor is closed before the parent observes `close`, so the next
    // one-shot process can acquire immediately without a retry or lease delay.
    await complete(await begin(randomHex(32)));
    const killed = await begin(randomHex(32)), killedClosed = once(killed.child, 'close');
    assert.equal(killed.child.kill('SIGKILL'), true); await killedClosed;
    assert.equal(killed.child.signalCode, 'SIGKILL');
    const afterKill = await begin(randomHex(32)); await complete(afterKill);
    const afterKillPersisted = await loadPinned(fileIdentityStore(directory), 'signed-worker');
    assert.equal(afterKillPersisted.local.identity.installationId, afterKill.authorization.installationId);
    assert.deepEqual(fs.readdirSync(directory).sort(), ['identity.json', 'pin.json']);
    assertBrowserUntouched();
});

test('different first install validates corrupt and safe partial worker state before replacement', {timeout: 30000}, async t => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'fresh-pairing-invalid-'));
    const directory = path.join(home, 'Library', 'Application Support', 'Personal Assistant', 'hotel-credential-worker');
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
    const installationId = randomHex(32), authorization = {mode: 'trusted-deliberate-installation' as const, installationId}, bootstrapId = randomHex();
    const connector = identityStore(), local = await beginPairing(connector, 'connector', authorization, bootstrapId);
    const seed = start(['--hotel-pairing']), seedLines = readline.createInterface({input: seed.stdout})[Symbol.asyncIterator]();
    const seedRead = async () => { const row = await seedLines.next(); assert.equal(row.done, false); return JSON.parse(row.value!); };
    seed.stdin.write(JSON.stringify({action: 'begin', installation: 'first-install', authorization, bootstrapId}) + '\n');
    const offer = await seedRead() as PairingOffer;
    seed.stdin.write(JSON.stringify({action: 'sign', offer: local.offer}) + '\n');
    const {signature: workerSignature} = await seedRead();
    const connectorSignature = await pairingSignature(local, offer), seedExited = once(seed, 'exit');
    seed.stdin.write(JSON.stringify({action: 'finish', connectorSignature, workerSignature, replacePin: false}) + '\n');
    await seedRead(); await seedExited;
    await finishPairing(connector, local, offer, connectorSignature, workerSignature, authorization);

    const identityPath = path.join(directory, 'identity.json'), pinPath = path.join(directory, 'pin.json');
    const validIdentityBytes = fs.readFileSync(identityPath), validPinBytes = fs.readFileSync(pinPath);
    const validIdentity = JSON.parse(validIdentityBytes.toString('utf8'));
    const alternate = await generateIdentity('signed-worker', installationId);
    const refuse = async (expected: 'identity-mismatch' | 'failed') => {
        const identityBytes = fs.readFileSync(identityPath), pinBytes = fs.readFileSync(pinPath);
        const child = start(['--hotel-pairing']); let output = ''; child.stdout.on('data', part => { output += part; });
        const exited = once(child, 'exit');
        child.stdin.end(JSON.stringify({action: 'begin', installation: 'first-install', authorization: {
            mode: 'trusted-deliberate-installation', installationId: randomHex(32)}, bootstrapId: randomHex()}) + '\n');
        await exited; assert.notEqual(child.exitCode, 0);
        if (expected === 'identity-mismatch') assert.deepEqual(JSON.parse(output), {type: 'worker-refused', code: 'identity-mismatch'});
        else assert.equal(output, 'failed\n');
        assert.deepEqual(fs.readFileSync(identityPath), identityBytes);
        assert.deepEqual(fs.readFileSync(pinPath), pinBytes);
    };

    for (const field of ['signingPrivateKey', 'sealingPrivateKey'] as const) {
        fs.writeFileSync(identityPath, JSON.stringify({...validIdentity, [field]: alternate[field]}) + '\n');
        await refuse('identity-mismatch');
    }
    fs.writeFileSync(identityPath, validIdentityBytes);
    const invalidPin = JSON.parse(validPinBytes.toString('utf8'));
    invalidPin.local.keyId = '0'.repeat(64);
    fs.writeFileSync(pinPath, JSON.stringify(invalidPin) + '\n');
    await refuse('identity-mismatch');
    fs.writeFileSync(pinPath, '{"version":1}\n');
    await refuse('identity-mismatch');

    const pair = async (nextInstallationId: string) => {
        const nextAuthorization = {mode: 'trusted-deliberate-installation' as const, installationId: nextInstallationId}, nextBootstrapId = randomHex();
        const nextConnector = identityStore(), nextLocal = await beginPairing(nextConnector, 'connector', nextAuthorization, nextBootstrapId);
        const child = start(['--hotel-pairing']), lines = readline.createInterface({input: child.stdout})[Symbol.asyncIterator]();
        const read = async () => { const row = await lines.next(); assert.equal(row.done, false); return JSON.parse(row.value!); };
        child.stdin.write(JSON.stringify({action: 'begin', installation: 'first-install', authorization: nextAuthorization, bootstrapId: nextBootstrapId}) + '\n');
        const nextOffer = await read() as PairingOffer;
        child.stdin.write(JSON.stringify({action: 'sign', offer: nextLocal.offer}) + '\n');
        const {signature: nextWorkerSignature} = await read();
        const nextConnectorSignature = await pairingSignature(nextLocal, nextOffer), exited = once(child, 'exit');
        child.stdin.write(JSON.stringify({action: 'finish', connectorSignature: nextConnectorSignature, workerSignature: nextWorkerSignature, replacePin: false}) + '\n');
        await read(); await exited;
        await finishPairing(nextConnector, nextLocal, nextOffer, nextConnectorSignature, nextWorkerSignature, nextAuthorization);
        return nextOffer;
    };
    fs.writeFileSync(identityPath, validIdentityBytes); fs.writeFileSync(pinPath, validPinBytes); fs.unlinkSync(pinPath);
    const fromIdentityOnly = await pair(randomHex(32));
    assert.equal(fromIdentityOnly.endpoint.installationId, (await loadPinned(fileIdentityStore(directory), 'signed-worker')).local.identity.installationId);
    fs.unlinkSync(identityPath);
    const fromPinOnly = await pair(randomHex(32));
    assert.equal(fromPinOnly.endpoint.installationId, (await loadPinned(fileIdentityStore(directory), 'signed-worker')).local.identity.installationId);
    const sameInstallIdentityBytes = fs.readFileSync(identityPath); fs.unlinkSync(pinPath);
    await pair(fromPinOnly.endpoint.installationId);
    assert.deepEqual(fs.readFileSync(identityPath), sameInstallIdentityBytes);
    assertBrowserUntouched();
});
