// Browser setup through the real CLI process and the real composed 1.0 worker runtime (R-compose
// fixture) over a mocked Chrome with empty pages. The CLI runs with a temporary HOME (state root, sealed-worker manifest); nothing real is touched.
import {isolatedHome} from '../../browser-extension/test/fixtures/legacy-install/isolated-home.js';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test, {after, before} from 'node:test';
import {ConnectorRuntime} from '../../browser-extension/src/hotel/connector/runtime/composition.js';
import {transportConfigurationFile} from '../../browser-extension/src/hotel/connector/runtime/configuration.js';
import {randomHex} from '../../browser-extension/src/hotel/connector/transport/wire.js';
import {bundledPrimitiveInjections} from '../../browser-extension/test/fixtures/hotel-primitives.js';
import {chromeMock, connectionRoot} from '../../browser-extension/test/fixtures/hotel-connector-runtime.js';
import {hotelBridgeState} from '../../hotel-state/src/bridge.js';
import {connectorSidecarName} from '../src/connector/client-discovery.js';
import {Sessions} from '../src/session.js';

const build = 'c'.repeat(64), cliPath = path.resolve('packages/hotel-harness/src/cli.ts');
const profilesRoot = path.join(isolatedHome, 'Library', 'Application Support', 'Personal Assistant', 'browser-profiles');

// ---- state under the temporary HOME -------------------------------------------------------------
let stop = async () => {};
before(async () => {
    const manifest = path.join(isolatedHome, 'Library', 'Application Support', 'Personal Assistant', 'PersonalAssistantWorker.app', 'Contents', 'Resources', 'worker', 'manifest.json');
    fs.mkdirSync(path.dirname(manifest), {recursive: true});
    fs.writeFileSync(manifest, JSON.stringify({hotelCredentialChannel: 1, accessorProtocol: {minimum: 4, maximum: 4}}), {mode: 0o600});

    const root = await connectionRoot(build, randomHex(32));
    // One neutral connection for profile `personal`, used by all three providers.
    const sessions = new Sessions(profilesRoot); sessions.ensure('hotels', 'personal');
    const bridge = sessions.bridgeRoot('personal');
    fs.mkdirSync(path.join(bridge, 'extension'), {recursive: true, mode: 0o700});
    for (const name of ['connection.json', connectorSidecarName]) { fs.copyFileSync(path.join(root.root, name), path.join(bridge, name)); fs.chmodSync(path.join(bridge, name), 0o600); }
    hotelBridgeState.writeHotelBridgeSettings(profilesRoot, 'personal');

    const chrome = chromeMock({extensionId: root.connection.extensionId, pages: () => '<main></main>'});
    Object.assign(chrome.local, root.storage);
    const runtime = new ConnectorRuntime(chrome.api, {build, readFile: async name => name === transportConfigurationFile ? root.configuration : undefined, socketFactory: root.socketFactory, injections: bundledPrimitiveInjections, requestIntervalMs: 0});
    assert.equal(await runtime.activate(), true);
    stop = async () => { (await runtime.compose().catch(() => undefined))?.transport.stop(); chrome.dispose(); root.cleanup(); };
});
after(async () => { await stop(); });

function cli(args: string[]): Promise<{code: number | null; stdout: string; stderr: string}> {
    return new Promise(resolve => {
        const child = spawn(process.execPath, ['--import', 'tsx', cliPath, ...args], {cwd: path.resolve('.'), env: {...process.env, HOME: isolatedHome}});
        let stdout = '', stderr = '';
        child.stdout.on('data', chunk => { stdout += chunk; }); child.stderr.on('data', chunk => { stderr += chunk; });
        child.on('close', code => resolve({code, stdout, stderr}));
    });
}

test('one browser setup serves every provider profile of the same name through the CLI, without routes', async () => {
    const settings = path.join(profilesRoot, 'hotels', 'personal', '.hotel-browser-bridge', 'hotel.json');
    fs.rmSync(settings);
    const setup = await cli(['browser', 'setup', '--profile', 'personal']);
    assert.equal(setup.code, 0, setup.stderr);
    assert.match(setup.stdout, /Hotels connector 1\.0\.0 is installed for profile personal; Hilton, IHG and Marriott profile personal use it/);
    assert.deepEqual(JSON.parse(fs.readFileSync(settings, 'utf8')), {version: 2, source: 'hotels', profile: 'personal'});
    for (const args of [['--source', 'ihg', '--profile', 'personal'], ['--profile', 'personal', '--transport-source', 'hilton', '--transport-profile', 'personal'], ['--profile', 'personal', '--browser-directory', 'browser']]) {
        const refused = await cli(['browser', 'setup', ...args]);
        assert.notEqual(refused.code, 0, args.join(' '));
        assert.match(refused.stderr, /INVALID_INPUT/);
    }
});
