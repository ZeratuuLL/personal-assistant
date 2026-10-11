import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {HotelConnectorClient} from '../src/connector/client.js';
import {connectorSidecarName, readConnectorDiscovery, signConnectorDiscovery} from '../src/connector/client-discovery.js';
import {fixture, hello} from '../../browser-extension/test/fixtures/hotel-connector-transport.js';

test('G1 authenticated private sidecar preserves exact v2 bytes and port; missing or changed discovery fails closed', async () => {
    const f = await fixture(), file = path.join(f.root, connectorSidecarName), original = fs.readFileSync(file, 'utf8');
    try {
        const read = await readConnectorDiscovery(f.root); assert.deepEqual(read.discovery, f.discovery); assert.equal(read.connection.port, f.connection.port);
        const value = JSON.parse(original); value.discovery.ordinaryPorts.reverse(); fs.writeFileSync(file, JSON.stringify(value));
        await assert.rejects(readConnectorDiscovery(f.root), {code: 'access-denied'});
        fs.writeFileSync(file, original); fs.chmodSync(file, 0o644); await assert.rejects(readConnectorDiscovery(f.root), {code: 'update-required'});
        fs.chmodSync(file, 0o600); fs.unlinkSync(file); await assert.rejects(readConnectorDiscovery(f.root), {code: 'update-required'});
        assert.equal(fs.readFileSync(path.join(f.root, 'connection.json'), 'utf8'), f.original);
        await assert.rejects(signConnectorDiscovery({...f.discovery, legacyPort: f.connection.port + 1}, f.connection), {code: 'invalid-input'});
    } finally {await f.close();}
});

test('G1 unsupported protocol/capabilities and disabled feature return update-required without installation', async () => {
    const f = await fixture(), files = fs.readdirSync(f.root), sidecar = fs.readFileSync(path.join(f.root, connectorSidecarName), 'utf8');
    try {
        for (const client of [{...hello(), protocols: [{major: 2, minMinor: 0, maxMinor: 0}]}, {...hello(), requiredCapabilities: ['hotels.future.v1']}]) {
            await assert.rejects(HotelConnectorClient.connect({enabled: true, root: f.root, hello: client}), {code: 'update-required'});
        }
        await assert.rejects(HotelConnectorClient.connect({enabled: false as true, root: f.root, hello: hello()}), {code: 'update-required'});
        assert.deepEqual(fs.readdirSync(f.root), files); assert.equal(fs.readFileSync(path.join(f.root, connectorSidecarName), 'utf8'), sidecar);
        assert.equal(fs.readFileSync(path.join(f.root, 'connection.json'), 'utf8'), f.original);
        assert.deepEqual(fs.readdirSync(path.join(f.root, 'extension')), []);
    } finally {await f.close();}
});

test('G4 listener admission cancellation is bounded and creates no file locks during browser or human waits', async () => {
    const f = await fixture(), abort = new AbortController();
    try {
        const waiting = assert.rejects(HotelConnectorClient.connect({enabled: true, root: f.root, hello: hello(), signal: abort.signal, admissionMs: 5000}), {code: 'cancelled'});
        setTimeout(() => abort.abort(), 20); await waiting;
        assert.deepEqual(fs.readdirSync(f.root).sort(), ['connection.json', 'extension', connectorSidecarName].sort());
        for (const file of ['client.ts', 'client-discovery.ts']) assert.doesNotMatch(fs.readFileSync(path.join('packages/hotel-harness/src/connector', file), 'utf8'), /\.locked\(|acquireLock|flock|\.lock['"]/);
    } finally {await f.close();}
});
