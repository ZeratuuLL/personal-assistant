// B2: the rooms document's pricing configuration is awaited before its first pricing fetch, through the
// real CLI process, the real composed 1.0 worker runtime (packaged injections) and synthetic Chrome pages.
// The CLI runs with a temporary HOME; nothing real is touched.
import {isolatedHome} from '../../browser-extension/test/fixtures/legacy-install/isolated-home.js';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test, {after, before} from 'node:test';
import {hotelAccountProof} from '../../browser-extension/src/hotel/proof.js';
import {ConnectorRuntime} from '../../browser-extension/src/hotel/connector/runtime/composition.js';
import {transportConfigurationFile} from '../../browser-extension/src/hotel/connector/runtime/configuration.js';
import {randomHex} from '../../browser-extension/src/hotel/connector/transport/wire.js';
import {bundledPrimitiveInjections} from '../../browser-extension/test/fixtures/hotel-primitives.js';
import {chromeMock, connectionRoot} from '../../browser-extension/test/fixtures/hotel-connector-runtime.js';
import {hiltonState} from '../../hotel-state/src/hilton.js';
import {hotelConnectionRoot} from '../src/browser-connection.js';
import {connectorSidecarName} from '../src/connector/client-discovery.js';
import {Sessions} from '../src/session.js';
import {configure as configureHilton, member, type Scenario, type SentRequest} from './fixtures/hilton-connector.js';

const build = 'c'.repeat(64), cliPath = path.resolve('packages/hotel-harness/src/cli.ts');
const profilesRoot = path.join(isolatedHome, 'Library', 'Application Support', 'Personal Assistant', 'browser-profiles');
const salt = 'a'.repeat(64), delayMs = 1500;
const isRooms = (url: string) => new URL(url).pathname === '/en/book/reservation/rooms/';

let scenario: Scenario = {}, log: {requests: SentRequest[]; guest: SentRequest[]; catalogs: SentRequest[]; rooms?: number; published?: number[]};
let held = false, stop = async () => {};
before(async () => {
    const manifest = path.join(isolatedHome, 'Library', 'Application Support', 'Personal Assistant', 'PersonalAssistantWorker.app', 'Contents', 'Resources', 'worker', 'manifest.json');
    fs.mkdirSync(path.dirname(manifest), {recursive: true});
    fs.writeFileSync(manifest, JSON.stringify({hotelCredentialChannel: 1, accessorProtocol: {minimum: 3, maximum: 3}}), {mode: 0o600});
    const root = await connectionRoot(build, randomHex(32));
    const sessions = new Sessions(profilesRoot), hilton = sessions.ensure('hilton', 'transport'), bridge = hotelConnectionRoot(hilton);
    fs.mkdirSync(path.join(bridge, 'extension'), {recursive: true, mode: 0o700});
    for (const name of ['connection.json', connectorSidecarName]) { fs.copyFileSync(path.join(root.root, name), path.join(bridge, name)); fs.chmodSync(path.join(bridge, name), 0o600); }
    hiltonState.writeHotelBrowserSettings(hilton, {version: 2, source: 'hilton', profile: 'transport'});
    hiltonState.establishHotelBrowserBinding(hilton, {version: 1, source: 'hilton', profile: 'transport', extensionId: root.connection.extensionId, establishedAt: 1, ...await hotelAccountProof(salt, member)});
    // A held rooms document: Chrome keeps the tab loading while the document is interactive, until the configuration is published.
    const chrome = chromeMock({extensionId: root.connection.extensionId, pages: () => '<main></main>', heldLoading: url => held && isRooms(url)});
    Object.assign(chrome.local, root.storage);
    chrome.onPage((id, url) => {
        const dom = chrome.documents.get(id)?.dom;
        if (!dom || new URL(url).hostname !== 'www.hilton.com') return;
        const win = dom.window as any;
        const impl = Object.getOwnPropertySymbols(win.location).map(symbol => win.location[symbol]).find(value => value && typeof value.assign === 'function');
        if (impl) impl.assign = (value: string) => { setTimeout(() => { void chrome.api.tabs.update(id, {url: value}).catch(() => undefined); }, 5); };
        configureHilton({win, dom}, url, scenario, log);
        if (held && isRooms(url)) setTimeout(() => { try { chrome.finishLoading(id); } catch { /* tab closed */ } }, delayMs + 50);
    });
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
const search = () => cli(['search', '--source', 'hilton', '--profile', 'transport', '--destination', 'Miami, FL, United States', '--check-in', '2026-11-23', '--check-out', '2026-11-26', '--adults', '2', '--payments', 'cash', '--json', '--refresh']);
const fresh = (change: Partial<Scenario>, loading: boolean) => { scenario = {roomsEnvDelayMs: delayMs, ...change}; held = loading; log = {requests: [], guest: [], catalogs: []}; };

for (const [name, loading] of [['an interactive loading tab', true], ['a complete tab', false]] as const)
    test(`${name}: the rooms configuration published after interactive is awaited, then pricing proceeds`, async () => {
        fresh({}, loading);
        const result = await search();
        assert.equal(result.code, 0, result.stderr);
        const found = JSON.parse(result.stdout);
        assert.ok(found.hotels.length >= 1 && found.hotels[0].offers.length >= 1);
        assert.equal(log.published!.length, 1);
        assert.ok(log.requests.length > 0 && log.requests.every(r => r.at! >= log.published![0]!), 'no pricing fetch before the configuration');
    });
