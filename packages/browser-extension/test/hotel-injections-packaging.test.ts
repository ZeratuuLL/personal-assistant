// C1b-1 (Ruling 7 item 5): the packaged injections script is a hotel-bundle.json
// script entry built from the generated module alone, the worker loads it with
// one synchronous importScripts right after config.js, and the legacy ordinary
// setup refuses the 1.0 inventory (the file exceeds its 65,536-character cap).
import {isolatedHome} from './fixtures/legacy-install/isolated-home.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {packageDirectory} from '../generate-hotel-primitives.mjs';
import {packagedInjections} from '../hotel-build.mjs';
import {bundleInjections} from './fixtures/hotel-bundled-primitives.js';
import {legacyFixture} from './fixtures/legacy-install/tree.js';

const inventory = JSON.parse(fs.readFileSync(path.join(packageDirectory, 'hotel-bundle.json'), 'utf8')) as {scripts: Record<string, string>; assets: Record<string, string>};

test('hotel-bundle.json carries the packaged injections script entry, built from the generated module', () => {
    assert.equal(inventory.scripts[packagedInjections.file], packagedInjections.source);
    assert.ok(!Object.hasOwn(inventory.assets, packagedInjections.file));
    // S-N9-pairing-b: include the installation page script in the exact scripts inventory.
    assert.deepEqual(Object.keys(inventory.scripts), ['worker.js', 'bridge-wakeup.js', 'bridge-wakeup-worker.js', packagedInjections.file, 'install.js']);
});

test('the shipped worker entry loads it with one synchronous importScripts before connector initialization', () => {
    // R-compose: the inventory's worker.js source is the 1.0 entry; it no longer loads the 0.3 config.js.
    const worker = fs.readFileSync(path.join(packageDirectory, inventory.scripts['worker.js']!), 'utf8');
    const imports = [...worker.matchAll(/^importScripts\(([^)]*)\);/gm)].map(m => m[1]);
    assert.deepEqual(imports, [`'${packagedInjections.file}'`]);
    assert.ok(worker.indexOf(`importScripts('${packagedInjections.file}');`) < worker.indexOf('startConnectorRuntime('), 'loaded before connector initialization');
    assert.doesNotMatch(worker, /generated\/injections|primitives\/executor/, 'the worker entry never bundles the definitions');
    const manifest = JSON.parse(fs.readFileSync(path.join(packageDirectory, 'manifest.hotel.json'), 'utf8'));
    assert.equal(manifest.background.type, undefined, 'classic worker (importScripts), not a module worker');
});

test('legacy ordinary setup refuses the 1.0 inventory with HOTEL_BROWSER_BUILD_REQUIRED before installing (recorded, not repaired)', async () => {
    assert.ok(isolatedHome);
    const f = legacyFixture();
    try {
        const bundle = f.bundle('1.0.0');
        const packaged = bundleInjections().text;
        assert.ok(packaged.length > 65536);
        fs.writeFileSync(path.join(bundle, packagedInjections.file), packaged, {mode: 0o600});
        await assert.rejects(f.setup(bundle), (error: unknown) => (error as {code?: string}).code === 'HOTEL_BROWSER_BUILD_REQUIRED');
        assert.equal(fs.existsSync(f.extension), false, 'no connector installation files written');
    } finally { f.cleanup(); }
});
