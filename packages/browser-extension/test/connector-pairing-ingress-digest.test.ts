import './fixtures/legacy-install/isolated-home.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {artifactDigest, artifactDigestExcludedFiles} from '../src/hotel/connector/release/artifact-digest.mjs';
import {installationConfigFiles} from '../src/hotel/connector/credentials/installation-constants.js';
import {openPairingIngress} from '../src/hotel/connector/release/pairing-ingress.js';

const embedded = 'a'.repeat(64);
const tree = () => new Map<string, Buffer>([
    ['worker.js', Buffer.from(`globalThis.d=${JSON.stringify(embedded)};`)],
    ['manifest.json', Buffer.from(JSON.stringify({manifest_version: 3, name: 'Synthetic', version: '1.0.0'}))],
    ['install.html', Buffer.from('<p id="status"></p>')],
]);

test('per-installation pairing configuration files are excluded from the artifact digest', async () => {
    for (const name of installationConfigFiles) assert.ok(artifactDigestExcludedFiles.includes(name), name);
    const listener = await openPairingIngress({extensionId: 'abcdefghijklmnopabcdefghijklmnop', expectedBuild: 'b'.repeat(64), phase: 'pairing',
        installation: 'first-install', intent: 'pair', targetArtifact: 'b'.repeat(64), transitionMarker: '0'.repeat(64)});
    try {
        assert.deepEqual(Object.keys(listener.files).sort(), [...installationConfigFiles].sort());
        const base = artifactDigest(tree(), embedded);
        const installed = tree();
        for (const [name, contents] of Object.entries(listener.files)) installed.set(name, Buffer.from(contents));
        // Provisioning, rotation and removal never change the release digest.
        assert.equal(artifactDigest(installed, embedded), base);
        installed.set('installation-capability.json', Buffer.from('rotated'));
        assert.equal(artifactDigest(installed, embedded), base);
        // Only the exact names are excluded; any other file, including a case variant, is hashed.
        for (const variant of ['Installation-capability.json', 'installation-capability.json.bak', 'installation-listener.js']) {
            const other = tree(); other.set(variant, Buffer.from('x'));
            assert.notEqual(artifactDigest(other, embedded), base, variant);
        }
    } finally { await listener.close(); }
});

test('the injectivity argument names the per-installation configuration exclusion', () => {
    const source = fs.readFileSync(new URL('../src/hotel/connector/release/artifact-digest.mjs', import.meta.url), 'utf8');
    const e1 = source.slice(source.indexOf('(E1)'), source.indexOf('(E2)'));
    for (const name of installationConfigFiles) assert.ok(e1.includes(name), name);
});
