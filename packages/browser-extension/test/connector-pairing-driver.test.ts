import './fixtures/legacy-install/isolated-home.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {driverFixture} from './fixtures/connector-pairing-driver.js';
import {installationCapabilityFile, installationListenerFile} from '../src/hotel/connector/credentials/installation-constants.js';
import {consumedStorageKey} from '../src/hotel/connector/credentials/installation-ingress.js';
import {readTransition} from '../src/hotel/connector/release/transition.js';
import {digest} from '../src/hotel/connector/credentials/crypto.js';

const testOptions = {timeout: 60000};
function assertClean(f: Awaited<ReturnType<typeof driverFixture>>, published = false) {
    for (const name of [installationCapabilityFile, installationListenerFile]) assert.equal(fs.existsSync(path.join(f.extension, name)), false);
    assert.equal(readTransition(f.root)?.kind === 'install' && 'pairingInventory' in readTransition(f.root)!, false);
    assert.equal(fs.existsSync(path.join(f.root, 'hotels-connector-v1.json')), published);
}
const corruptOutput = (expression: string) => `const originalWrite = process.stdout.write.bind(process.stdout); let replies = 0;
process.stdout.write = function(chunk, ...args) { replies++; ${expression}; return originalWrite(chunk, ...args); };`;


test('wrong ingress build refuses before worker spawn and cleans the capability', testOptions, async t => {
    const f = await driverFixture(t); f.ingressOptions.build = 'a'.repeat(64);
    await assert.rejects(f.run(), {code: 'build-mismatch'});
    assert.equal(f.verificationCalls, 0); assert.equal(f.connector.identity, undefined); assertClean(f);
});

test('worker verification refusal redacts errors, never spawns, and cleans files', testOptions, async t => {
    const f = await driverFixture(t);
    f.options.worker.verifyBundle = async () => { throw new Error(f.capability + ' sentinel-password'); };
    await assert.rejects(f.run(), error => { assert.equal((error as Error).message, 'worker-verification'); return true; });
    assert.equal(fs.existsSync(f.invocations), false); assertClean(f);
});

for (const [name, mutation, code] of [
    ['malformed output with secrets', "if (replies === 1) chunk = 'sentinel-password\\n'; process.stderr.write('sentinel-password');", 'worker-protocol'],
    ['oversized line', "if (replies === 1) chunk = 'x'.repeat(8193);", 'worker-protocol'],
    ['unsolicited second line', "if (replies === 1) chunk += '{}\\n';", 'worker-protocol'],
] as const) test(name + ' fails closed with fixed errors and cleanup', testOptions, async t => {
    const f = await driverFixture(t, corruptOutput(mutation));
    await assert.rejects(f.run(), error => { assert.equal((error as Error).message, code); return true; });
    assert.equal(f.connector.pin, undefined); assertClean(f);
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

test('pre-cancelled driver does not provision or spawn', testOptions, async t => {
    const f = await driverFixture(t); f.options.signal = AbortSignal.abort();
    await assert.rejects(f.run(), {code: 'cancelled'});
    assert.equal(f.verificationCalls, 0); assertClean(f);
});
