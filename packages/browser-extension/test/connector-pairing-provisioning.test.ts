import './fixtures/legacy-install/isolated-home.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {driverFixture, target, artifact} from './fixtures/connector-pairing-driver.js';
import {ConnectorInstaller} from '../src/hotel/connector/release/installer.js';
import {openPairingIngress} from '../src/hotel/connector/release/pairing-ingress.js';
import {validTransition} from '../src/hotel/connector/release/transition.js';
import {installationCapabilityFile, installationListenerFile} from '../src/hotel/connector/credentials/installation-constants.js';

const testOptions = {timeout: 60000};
async function listener(t: test.TestContext, installer: ConnectorInstaller) {
    const opened = await openPairingIngress({extensionId: installer.transition.extensionId!, expectedBuild: target.build, targetArtifact: target.build,
        installation: 'first-install', intent: 'pair', phase: 'pairing', transactionId: installer.transaction, transitionMarker: installer.transitionDigest});
    t.after(() => opened.close()); return opened;
}
function assertRemoved(extension: string, installer: ConnectorInstaller) {
    for (const name of [installationCapabilityFile, installationListenerFile]) assert.equal(fs.existsSync(path.join(extension, name)), false);
    assert.equal(installer.transition.pairingInventory, undefined); assert.equal(installer.phase, 'release-written');
}

for (const boundary of ['marker:release-written', 'pairing:installation-capability.json', 'pairing:installation-listener.json',
    'pairing-remove:installation-capability.json', 'pairing-remove:installation-listener.json']) {
    test('resume removes stale capability after interruption at ' + boundary, testOptions, async t => {
        const f = await driverFixture(t);
        let armed = false, interrupted = false;
        const installer = await ConnectorInstaller.begin({root: f.root, mode: 'first-install', profileLock: f.profileLock, boundary: name => {
            if (armed && !interrupted && name === boundary) { interrupted = true; throw new Error('synthetic crash'); }
        }}, target);
        const ingress = await listener(t, installer);
        if (boundary.startsWith('pairing-remove:')) {
            await installer.provisionPairing(ingress.files); armed = true;
            await assert.rejects(installer.cleanupPairing());
        } else {
            armed = true; await assert.rejects(installer.provisionPairing(ingress.files));
        }
        assert.equal(interrupted, true);
        const resumed = await ConnectorInstaller.begin({root: f.root, mode: 'first-install', profileLock: f.profileLock}, target);
        assertRemoved(f.extension, resumed);
        assert.equal(fs.existsSync(path.join(f.root, 'hotels-connector-v1.json')), false);
        // A fresh exchange has a distinct capability; the old one is never replayed.
        const next = await listener(t, resumed);
        assert.ok(JSON.parse(next.files[installationCapabilityFile]!).capability !== JSON.parse(ingress.files[installationCapabilityFile]!).capability, 'fresh capability must differ');
        await resumed.provisionPairing(next.files); await resumed.cleanupPairing(); assertRemoved(f.extension, resumed);
    });
}

test('transient files refuse immutable release collisions and extra/foreign files', testOptions, async t => {
    const f = await driverFixture(t), ingress = await listener(t, f.installer);
    await assert.rejects(f.installer.provisionPairing({...ingress.files, 'extra.json': '{}'}), {code: 'invalid-input'});
    fs.writeFileSync(path.join(f.extension, installationCapabilityFile), 'foreign', {mode: 0o600});
    await assert.rejects(f.installer.provisionPairing(ingress.files), {code: 'verification-failed'});
    assert.equal(fs.readFileSync(path.join(f.extension, installationCapabilityFile), 'utf8'), 'foreign');
    fs.unlinkSync(path.join(f.extension, installationCapabilityFile));
    const root = path.join(f.home, 'collision');
    const collision = await ConnectorInstaller.begin({root, mode: 'first-install', profileLock: f.profileLock}, target);
    await collision.writeRelease({...artifact, files: new Map([...artifact.files, [installationListenerFile, '{}']])});
    const collisionIngress = await listener(t, collision);
    await assert.rejects(collision.provisionPairing(collisionIngress.files), {code: 'invalid-input'});
    assert.equal(collision.transition.pairingInventory, undefined);
});

test('provisioning binds mode, target, transaction and exact marker and excludes publication while live', testOptions, async t => {
    const f = await driverFixture(t), ingress = await listener(t, f.installer);
    for (const field of ['installation', 'targetArtifact', 'transactionId', 'transitionMarker']) {
        const config = JSON.parse(ingress.files[installationCapabilityFile]!);
        config[field] = field === 'installation' ? 'upgrade' : field === 'transactionId' ? 'd'.repeat(32) : 'd'.repeat(64);
        await assert.rejects(f.installer.provisionPairing({...ingress.files, [installationCapabilityFile]: JSON.stringify(config)}), {code: 'invalid-input'});
    }
    await f.installer.provisionPairing(ingress.files);
    await assert.rejects(f.installer.publishDiscovery({installationId: 'e'.repeat(64), connector: target}, f.options.configuration), {code: 'transition-active'});
    await assert.rejects(f.installer.writeRelease(artifact), {code: 'transition-active'});
    await f.installer.cleanupPairing(); assertRemoved(f.extension, f.installer);
});

test('malformed transient markers and changed transient bytes fail closed', testOptions, async t => {
    const f = await driverFixture(t), ingress = await listener(t, f.installer);
    await f.installer.provisionPairing(ingress.files);
    const marker = f.installer.transition;
    for (const pairingInventory of [[], marker.pairingInventory!.slice(1), [...marker.pairingInventory!].reverse(),
        [{name: 'foreign.json', sha256: 'a'.repeat(64)}, marker.pairingInventory![1]!]]) assert.equal(validTransition({...marker, pairingInventory}), false);
    const capabilityPath = path.join(f.extension, installationCapabilityFile);
    fs.writeFileSync(capabilityPath, '{}');
    await assert.rejects(f.installer.cleanupPairing(), {code: 'verification-failed'});
    assert.ok(f.installer.transition.pairingInventory);
    // Only the fixture restores its own bytes so the normal cleanup can finish.
    fs.writeFileSync(capabilityPath, ingress.files[installationCapabilityFile]!);
    await f.installer.cleanupPairing(); assertRemoved(f.extension, f.installer);
});
