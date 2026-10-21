import './fixtures/legacy-install/isolated-home.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createInterface} from 'node:readline';
import {driverFixture, modeOf, target} from './fixtures/connector-pairing-driver.js';
import {memoryIdentityStore} from './fixtures/connector-pairing-ingress.js';
import {installationCapabilityFile, installationListenerFile} from '../src/hotel/connector/credentials/installation-constants.js';
import {installationStorageKey} from '../src/hotel/installation.js';
import {consumedStorageKey} from '../src/hotel/connector/credentials/installation-ingress.js';
import {readTransition} from '../src/hotel/connector/release/transition.js';
import {fileIdentityStore} from '../../credential-worker/src/hotel-credential-channel/store.js';
import {digest, generateIdentity, loadPinned} from '../src/hotel/connector/credentials/crypto.js';
import {beginPairing, finishPairing, pairingSignature} from '../src/hotel/connector/credentials/bootstrap.js';
import {openPairingIngress} from '../src/hotel/connector/release/pairing-ingress.js';
import {workerLaunch} from '../src/hotel/connector/release/pairing-worker.js';
import {randomHex} from '../src/hotel/connector/transport/wire.js';

const testOptions = {timeout: 60000};
function assertClean(f: Awaited<ReturnType<typeof driverFixture>>, published = false) {
    for (const name of [installationCapabilityFile, installationListenerFile]) assert.equal(fs.existsSync(path.join(f.extension, name)), false);
    assert.equal(readTransition(f.root)?.kind === 'install' && 'pairingInventory' in readTransition(f.root)!, false);
    assert.equal(fs.existsSync(path.join(f.root, 'hotels-connector-v1.json')), published);
}
const corruptOutput = (expression: string) => `const originalWrite = process.stdout.write.bind(process.stdout); let replies = 0;
process.stdout.write = function(chunk, ...args) { replies++; ${expression}; return originalWrite(chunk, ...args); };`;

async function seedWorkerPairing(directory: string, installationId: string) {
    const connector = memoryIdentityStore(), worker = fileIdentityStore(directory);
    const authorization = {mode: 'trusted-deliberate-installation' as const, installationId}, bootstrapId = randomHex();
    const c = await beginPairing(connector, 'connector', authorization, bootstrapId);
    const w = await beginPairing(worker, 'signed-worker', authorization, bootstrapId);
    const connectorSignature = await pairingSignature(c, w.offer), workerSignature = await pairingSignature(w, c.offer);
    await finishPairing(worker, w, c.offer, connectorSignature, workerSignature, authorization);
    await finishPairing(connector, c, w.offer, connectorSignature, workerSignature, authorization);
    return loadPinned(worker, 'signed-worker');
}

test('fresh install replaces a prior installation worker identity and pin without backups', testOptions, async t => {
    const f = await driverFixture(t), installationA = 'a'.repeat(64);
    const previous = await seedWorkerPairing(f.workerDirectory, installationA);
    const identityBefore = fs.readFileSync(path.join(f.workerDirectory, 'identity.json'));
    const pinBefore = fs.readFileSync(path.join(f.workerDirectory, 'pin.json'));
    const discovery = await f.run();
    assert.notEqual(discovery.installationId, installationA);
    const current = await loadPinned(fileIdentityStore(f.workerDirectory), 'signed-worker');
    assert.equal(current.local.identity.installationId, discovery.installationId);
    assert.equal(current.pin.peer.installationId, discovery.installationId);
    assert.notEqual(current.local.identity.keyId, previous.local.identity.keyId);
    assert.notDeepEqual(fs.readFileSync(path.join(f.workerDirectory, 'identity.json')), identityBefore);
    assert.notDeepEqual(fs.readFileSync(path.join(f.workerDirectory, 'pin.json')), pinBefore);
    assert.deepEqual(fs.readdirSync(f.workerDirectory).sort(), ['identity.json', 'pin.json']);
    assert.equal(modeOf(f.workerDirectory), 0o700);
    assert.equal(modeOf(path.join(f.workerDirectory, 'identity.json')), 0o600);
    assert.equal(modeOf(path.join(f.workerDirectory, 'pin.json')), 0o600);
    assertClean(f, true);
});

test('first-install and upgrade pair through real ingress/worker before publication, preserve identity, and keep all waits unlocked', testOptions, async t => {
    const f = await driverFixture(t);
    const page = f.options.openInstallationPage;
    f.options.openInstallationPage = async (...args) => {
        assert.equal(modeOf(f.extension), 0o700);
        for (const name of [installationCapabilityFile, installationListenerFile]) assert.equal(modeOf(path.join(f.extension, name)), 0o600);
        assert.equal(fs.existsSync(path.join(f.root, 'hotels-connector-v1.json')), false);
        assert.equal(f.installer.transition.pairingInventory?.length, 2);
        await page(...args);
    };
    const discovery = await f.run();
    assert.equal(discovery.installationId, f.storage.data[installationStorageKey]);
    const worker = await loadPinned(fileIdentityStore(f.workerDirectory), 'signed-worker');
    assert.equal(worker.pin.peer.keyId, f.connector.pin!.local.keyId);
    assert.equal(worker.pin.pairingTranscriptDigest, f.connector.pin!.pairingTranscriptDigest);
    assertClean(f, true);
    const originalIdentity = fs.readFileSync(path.join(f.workerDirectory, 'identity.json'));
    const connection = fs.readFileSync(path.join(f.root, 'connection.json'));
    f.options.openInstallationPage = page;
    await f.upgrade(discovery.installationId);
    const upgraded = await f.run();
    assert.equal(upgraded.installationId, discovery.installationId);
    assert.deepEqual(fs.readFileSync(path.join(f.workerDirectory, 'identity.json')), originalIdentity);
    assert.deepEqual(fs.readFileSync(path.join(f.root, 'connection.json')), connection);
    assertClean(f, true);
    assert.equal(f.verificationCalls, 2);
    const invocations = fs.readFileSync(f.invocations, 'utf8').trim().split('\n').map(row => JSON.parse(row));
    assert.deepEqual(invocations.map(row => row.args), [['--hotel-pairing'], ['--hotel-pairing']]);
    assert.equal(new Set(invocations.map(row => row.pid)).size, 2);
    for (const output of [...f.wire, ...f.urls, JSON.stringify(invocations)]) assert.equal(output.includes(f.capability), false);
    for (const url of f.urls) assert.equal(url.includes(discovery.installationId), false);
    await f.installer.protect(); await f.installer.complete();
    assert.equal(modeOf(f.extension), 0o500);
    for (const name of fs.readdirSync(f.extension)) assert.equal(modeOf(path.join(f.extension, name)), 0o400);
});

test('wrong ingress build refuses before worker spawn and cleans the capability', testOptions, async t => {
    const f = await driverFixture(t); f.ingressOptions.build = 'a'.repeat(64);
    await assert.rejects(f.run(), {code: 'build-mismatch'});
    assert.equal(f.verificationCalls, 0); assert.equal(f.connector.identity, undefined); assertClean(f);
});

test('wrong post-publication handshake build keeps the transition unfinished and pins intact', testOptions, async t => {
    const f = await driverFixture(t);
    f.options.verifyHandshake = async () => ({...target, build: 'a'.repeat(64)});
    await assert.rejects(f.run(), {code: 'build-mismatch'});
    assert.equal(f.installer.phase, 'discovery-published');
    assert.ok(f.connector.pin); assert.ok(fs.existsSync(path.join(f.workerDirectory, 'pin.json')));
    assertClean(f, true); assert.equal(modeOf(f.extension), 0o700);
});

test('upgrade expected identity mismatch refuses before worker invocation and preserves existing pins', testOptions, async t => {
    const f = await driverFixture(t), first = await f.run(), pin = structuredClone(f.connector.pin);
    await f.upgrade('d'.repeat(64));
    await assert.rejects(f.run(), {code: 'identity-mismatch'});
    assert.equal(f.storage.data[installationStorageKey], first.installationId);
    assert.equal(f.verificationCalls, 1); assert.deepEqual(f.connector.pin, pin); assertClean(f, true);
});

test('worker verification refusal redacts errors, never spawns, and cleans files', testOptions, async t => {
    const f = await driverFixture(t);
    f.options.worker.verifyBundle = async () => { throw new Error(f.capability + ' sentinel-password'); };
    await assert.rejects(f.run(), error => { assert.equal((error as Error).message, 'worker-verification'); return true; });
    assert.equal(fs.existsSync(f.invocations), false); assertClean(f);
});

test('worker exits after signing: abort, never respawn, no pins or discovery', testOptions, async t => {
    const f = await driverFixture(t, corruptOutput("if (replies === 2) { originalWrite(chunk); process.exit(0); }"));
    await assert.rejects(f.run(), error => { assert.ok(['worker-exited', 'worker-protocol'].includes((error as {code: string}).code)); return true; });
    assert.equal(f.verificationCalls, 1);
    assert.equal(fs.readFileSync(f.invocations, 'utf8').trim().split('\n').length, 1);
    assert.equal(f.connector.pin, undefined); assert.equal(fs.existsSync(path.join(f.workerDirectory, 'pin.json')), false); assertClean(f);
});

for (const [name, mutation, code] of [
    ['malformed output with secrets', "if (replies === 1) chunk = 'sentinel-password\\n'; process.stderr.write('sentinel-password');", 'worker-protocol'],
    ['oversized line', "if (replies === 1) chunk = 'x'.repeat(8193);", 'worker-protocol'],
    ['unsolicited second line', "if (replies === 1) chunk += '{}\\n';", 'worker-protocol'],
    ['structured worker refusal', "if (replies === 1) chunk = JSON.stringify({type: 'worker-refused', code: 'identity-mismatch'}) + '\\n';", 'identity-mismatch'],
    ['identity mismatch', "if (replies === 1) { const v = JSON.parse(chunk); v.endpoint.installationId = 'a'.repeat(64); chunk = JSON.stringify(v) + '\\n'; }", 'identity-mismatch'],
    ['acceptance mismatch', "if (replies === 3) { const v = JSON.parse(chunk); v.transcriptDigest = 'a'.repeat(64); chunk = JSON.stringify(v) + '\\n'; }", 'pins-disagree'],
] as const) test(name + ' fails closed with fixed errors and cleanup', testOptions, async t => {
    const f = await driverFixture(t, corruptOutput(mutation));
    await assert.rejects(f.run(), error => { assert.equal((error as Error).message, code); return true; });
    assert.equal(f.connector.pin, undefined); assertClean(f);
});

test('partial connector pin write publishes no discovery and preserves the worker pin', testOptions, async t => {
    const f = await driverFixture(t); f.connector.failPin = true;
    await assert.rejects(f.run(), {code: 'refused', connectorCode: 'internal-error'});
    assert.equal(f.connector.pin, undefined); assert.ok(fs.existsSync(path.join(f.workerDirectory, 'pin.json'))); assertClean(f);
    const identity = fs.readFileSync(path.join(f.workerDirectory, 'identity.json'));
    f.connector.failPin = false;
    await f.run();
    assert.deepEqual(fs.readFileSync(path.join(f.workerDirectory, 'identity.json')), identity);
    assertClean(f, true);
});

test('expired capability and durably consumed replay refuse before worker effects', testOptions, async t => {
    for (const kind of ['expired', 'replay'] as const) await t.test(kind, async t => {
        const f = await driverFixture(t), page = f.options.openInstallationPage;
        f.options.openInstallationPage = async (...args) => {
            const config = JSON.parse(fs.readFileSync(path.join(f.extension, installationCapabilityFile), 'utf8'));
            if (kind === 'expired') f.ingressOptions.now = () => config.expiresAt + 1;
            else {
                // Seed the exact tombstone which a previous worker durably wrote.
                f.storage.data[consumedStorageKey] = {version: 2, consumed: [{marker: await digest({consumedInstallationCapability: config.capability}), expiresAt: config.expiresAt}]};
            }
            await page(...args);
        };
        await assert.rejects(f.run(), error => {
            const failure = error as {code: string; connectorCode?: string};
            // The relay can observe the disconnect before its refusal frame.
            assert.ok(failure.code === 'closed' || (failure.code === 'refused' && failure.connectorCode === (kind === 'expired' ? 'timeout' : 'access-denied')));
            return true;
        });
        assert.equal(f.verificationCalls, 0); assert.equal(f.connector.identity, undefined); assert.equal(f.connector.pin, undefined); assertClean(f);
    });
});

test('pair intent cannot replace the worker pin even with an obsolete replacement option', testOptions, async t => {
    const f = await driverFixture(t), first = await f.run();
    await f.upgrade(first.installationId);
    const workerBefore = fs.readFileSync(path.join(f.workerDirectory, 'pin.json')), connectorBefore = structuredClone(f.connector.pin);
    f.connector.identity = await generateIdentity('connector', first.installationId);
    // JavaScript callers can supply excess fields despite the narrowed API.
    Object.assign(f.options.worker, {replacePin: true});
    await assert.rejects(f.run(), error => {
        assert.ok(['worker-protocol', 'worker-exited'].includes((error as {code: string}).code)); return true;
    });
    assert.deepEqual(fs.readFileSync(path.join(f.workerDirectory, 'pin.json')), workerBefore);
    assert.deepEqual(f.connector.pin, connectorBefore); assertClean(f, true);
});

test('re-pair commits the connector first; a refused write preserves the worker pin and retry succeeds', testOptions, async t => {
    const f = await driverFixture(t), first = await f.run();
    await f.upgrade(first.installationId); f.options.intent = 're-pair';
    f.connector.identity = await generateIdentity('connector', first.installationId);
    const workerBefore = fs.readFileSync(path.join(f.workerDirectory, 'pin.json')), connectorBefore = structuredClone(f.connector.pin);
    const sidecarBefore = fs.readFileSync(path.join(f.root, 'hotels-connector-v1.json'));
    const writePin = f.connector.writePin;
    f.connector.writePin = async () => { f.connector.writePin = writePin; throw new Error('one-shot connector write failure'); };
    await assert.rejects(f.run(), {code: 'refused', connectorCode: 'internal-error'});
    assert.deepEqual(fs.readFileSync(path.join(f.workerDirectory, 'pin.json')), workerBefore);
    assert.deepEqual(f.connector.pin, connectorBefore);
    assert.deepEqual(fs.readFileSync(path.join(f.root, 'hotels-connector-v1.json')), sidecarBefore);
    assert.equal(f.installer.phase, 'release-written'); assertClean(f, true);
    const previousCapability = f.capability;
    const recovered = await f.run(); // No pin edits, settlement, or installer reset.
    assert.equal(recovered.installationId, first.installationId);
    assert.equal(previousCapability === f.capability, false);
    const worker = await loadPinned(fileIdentityStore(f.workerDirectory), 'signed-worker');
    assert.equal(worker.pin.peer.keyId, f.connector.identity.identity.keyId);
    assert.equal(worker.pin.pairingTranscriptDigest, f.connector.pin!.pairingTranscriptDigest); assertClean(f, true);
});

test('re-pair retries a worker failure after the connector commit without any repair step', testOptions, async t => {
    const f = await driverFixture(t, `process.stdin.on('data', chunk => {
        const flag = process.env.HOME + '/fail-finish-once';
        if (String(chunk).includes('"action":"finish"') && fs.existsSync(flag)) { fs.unlinkSync(flag); process.exit(1); }
    });`);
    const first = await f.run(); await f.upgrade(first.installationId); f.options.intent = 're-pair';
    f.connector.identity = await generateIdentity('connector', first.installationId);
    const workerBefore = fs.readFileSync(path.join(f.workerDirectory, 'pin.json'));
    const sidecarBefore = fs.readFileSync(path.join(f.root, 'hotels-connector-v1.json'));
    fs.writeFileSync(path.join(f.home, 'worker-home/fail-finish-once'), '', {mode: 0o600});
    await assert.rejects(f.run(), error => {
        assert.ok(['worker-protocol', 'worker-exited'].includes((error as {code: string}).code)); return true;
    });
    assert.equal(f.connector.pin!.local.keyId, f.connector.identity.identity.keyId);
    assert.deepEqual(fs.readFileSync(path.join(f.workerDirectory, 'pin.json')), workerBefore);
    assert.deepEqual(fs.readFileSync(path.join(f.root, 'hotels-connector-v1.json')), sidecarBefore);
    assert.equal(f.installer.phase, 'release-written'); assertClean(f, true);
    await f.run();
    const worker = await loadPinned(fileIdentityStore(f.workerDirectory), 'signed-worker');
    assert.equal(worker.pin.peer.keyId, f.connector.identity.identity.keyId);
    assert.equal(worker.pin.pairingTranscriptDigest, f.connector.pin!.pairingTranscriptDigest); assertClean(f, true);
});

test('re-pair converges retained worker-first pins from a failed earlier re-pair', testOptions, async t => {
    const f = await driverFixture(t), first = await f.run();
    await f.upgrade(first.installationId); f.options.intent = 're-pair';
    f.connector.identity = await generateIdentity('connector', first.installationId);
    const connectorBefore = structuredClone(f.connector.pin), sidecarBefore = fs.readFileSync(path.join(f.root, 'hotels-connector-v1.json'));
    const writePin = f.connector.writePin;
    f.connector.writePin = async () => { f.connector.writePin = writePin; throw new Error('one-shot connector write failure'); };
    // Reproduce the previous driver's worker-first order with the real ingress
    // and synthetic process. Its failure leaves exactly the state under review.
    const listener = await openPairingIngress({extensionId: f.installer.transition.extensionId!, expectedBuild: target.build,
        targetArtifact: target.build, transitionMarker: f.installer.transitionDigest, transactionId: f.installer.transaction,
        phase: 'pairing', installation: 'upgrade', intent: 're-pair'});
    const controller = new AbortController();
    let child: ReturnType<typeof spawn> | undefined, closure: Promise<unknown> | undefined;
    try {
        await f.installer.provisionPairing(listener.files);
        const accepted = listener.accept(controller.signal);
        await f.options.openInstallationPage(`chrome-extension://${f.installer.transition.extensionId}/install.html`, controller.signal);
        const exchange = await accepted, connector = await exchange.begin(randomHex(), first.installationId);
        await f.options.worker.verifyBundle(f.executable);
        const launch = workerLaunch(f.executable);
        child = spawn(launch.node, [launch.entry, '--hotel-pairing'], {stdio: ['pipe', 'pipe', 'ignore']});
        closure = once(child, 'close');
        const lines = createInterface({input: child.stdout!})[Symbol.asyncIterator]();
        const request = async (value: unknown) => {
            child!.stdin!.write(JSON.stringify(value) + '\n');
            const line = await lines.next(); assert.equal(line.done, false); return JSON.parse(line.value!);
        };
        const worker = await request({action: 'begin', installation: 'upgrade', authorization: {mode: 'trusted-deliberate-installation', installationId: first.installationId}, bootstrapId: connector.bootstrapId});
        const signed = await request({action: 'sign', offer: connector}), connectorSignature = await exchange.sign(worker);
        await request({action: 'finish', connectorSignature, workerSignature: signed.signature, replacePin: true});
        await closure;
        await assert.rejects(exchange.finish(signed.signature), {code: 'refused', connectorCode: 'internal-error'});
    } finally {
        if (child && child.exitCode === null) child.kill('SIGKILL');
        if (closure) await closure;
        controller.abort(); await listener.close(); await f.installer.cleanupPairing();
    }
    const partialWorker = await loadPinned(fileIdentityStore(f.workerDirectory), 'signed-worker');
    assert.equal(partialWorker.pin.peer.keyId, f.connector.identity.identity.keyId);
    assert.deepEqual(f.connector.pin, connectorBefore);
    assert.deepEqual(fs.readFileSync(path.join(f.root, 'hotels-connector-v1.json')), sidecarBefore);
    assert.equal(f.installer.phase, 'release-written'); assertClean(f, true);
    await f.run(); // Only a fresh deliberate re-pair is needed to converge.
    const worker = await loadPinned(fileIdentityStore(f.workerDirectory), 'signed-worker');
    assert.equal(worker.pin.peer.keyId, f.connector.pin!.local.keyId);
    assert.equal(worker.pin.pairingTranscriptDigest, f.connector.pin!.pairingTranscriptDigest); assertClean(f, true);
});

test('cancellation during worker bundle verification aborts without a late spawn and cleans files', testOptions, async t => {
    const f = await driverFixture(t), controller = new AbortController();
    f.options.signal = controller.signal;
    let finish!: () => void;
    f.options.worker.verifyBundle = async () => { controller.abort(); await new Promise<void>(resolve => { finish = resolve; }); };
    await assert.rejects(f.run(), {code: 'cancelled'});
    finish(); await new Promise(resolve => setImmediate(resolve));
    assert.equal(fs.existsSync(f.invocations), false); assertClean(f);
});

test('absolute expiry after asynchronous worker bundle verification refuses even before timer delivery', testOptions, async t => {
    const f = await driverFixture(t);
    f.options.worker.verifyBundle = async () => {
        const expiresAt = JSON.parse(fs.readFileSync(path.join(f.extension, installationCapabilityFile), 'utf8')).expiresAt;
        await Promise.resolve();
        t.mock.method(Date, 'now', () => expiresAt);
    };
    await assert.rejects(f.run(), {code: 'timeout'});
    assert.equal(fs.existsSync(f.invocations), false); assertClean(f);
});

test('partial worker pin write refuses before connector pin or discovery publication', testOptions, async t => {
    const f = await driverFixture(t);
    const protectedTarget = path.join(f.home, 'foreign-pin');
    fs.writeFileSync(protectedTarget, 'unchanged', {mode: 0o600});
    fs.symlinkSync(protectedTarget, path.join(f.workerDirectory, 'pin.json'));
    await assert.rejects(f.run(), error => {
        assert.ok(['worker-protocol', 'worker-exited'].includes((error as {code: string}).code)); return true;
    });
    assert.equal(fs.readFileSync(protectedTarget, 'utf8'), 'unchanged');
    assert.equal(f.connector.pin, undefined); assertClean(f);
});

test('a signed worker dying after its acceptance is partial state, never permission to publish', testOptions, async t => {
    const f = await driverFixture(t, corruptOutput("if (replies === 3) { originalWrite(chunk); process.exit(1); }"));
    await assert.rejects(f.run(), {code: 'worker-exited'});
    assert.ok(fs.existsSync(path.join(f.workerDirectory, 'pin.json')));
    assert.equal(f.connector.pin, undefined); assertClean(f);
});

test('pre-cancelled driver does not provision or spawn', testOptions, async t => {
    const f = await driverFixture(t); f.options.signal = AbortSignal.abort();
    await assert.rejects(f.run(), {code: 'cancelled'});
    assert.equal(f.verificationCalls, 0); assertClean(f);
});
