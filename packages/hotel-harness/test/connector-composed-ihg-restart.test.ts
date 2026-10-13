// F-ihg: the retained IHG anchor across worker and browser restarts, through the real CLI
// process and the real composed 1.0 worker runtime (R-compose fixture, synthetic Chrome).
// A worker restart keeps the browser session (ledger epoch) and adopts the anchor; a browser
// restart that removed the anchor tab releases it and creates a new one; a browser restart
// whose old tab ID now belongs to a human tab stays refused and never touches that tab.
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
import {ownedTabLedgerKey} from '../../browser-extension/src/hotel/owned-tab-ledger.js';
import {hiltonState} from '../../hotel-state/src/hilton.js';
import {ihgState} from '../../hotel-state/src/ihg.js';
import {hotelConnectionRoot} from '../src/browser-connection.js';
import {connectorSidecarName} from '../src/connector/client-discovery.js';
import {setupIhgOrdinaryRoute} from '../src/providers/ihg/account.js';
import {ihgAnchorReferenceName} from '../src/providers/ihg/connector-anchor.js';
import {Sessions} from '../src/session.js';
import {member} from './fixtures/hilton-connector.js';
import {IhgFixtureOperation, uid} from './fixtures/ihg-connector.js';

const build = 'c'.repeat(64), cliPath = path.resolve('packages/hotel-harness/src/cli.ts');
const profilesRoot = path.join(isolatedHome, 'Library', 'Application Support', 'Personal Assistant', 'browser-profiles');
const salt = 'a'.repeat(64), humanURL = 'https://www.ihg.com/hotels/us/en/reservation';
const ihgRoute = (href: string) => { const p = new URL(href).pathname; return p === '/' ? 'ihg.public-root' : p === '/hotels/us/en/reservation' ? 'ihg.home' : p === '/hotels/us/en/find-hotels/hotel-search' ? 'ihg.search' : 'ihg.rooms'; };

let chrome: ReturnType<typeof chromeMock>, root: Awaited<ReturnType<typeof connectionRoot>>, runtime: ConnectorRuntime, reference: string;
const start = async () => {
    runtime = new ConnectorRuntime(chrome.api, {build, readFile: async name => name === transportConfigurationFile ? root.configuration : undefined, socketFactory: root.socketFactory, injections: bundledPrimitiveInjections, requestIntervalMs: 0});
    assert.equal(await runtime.activate(), true);
};
/** The service worker dies: its transport and ledger listeners go; Chrome state stays. */
const stopWorker = async () => { const composed = await runtime.compose(); composed?.transport.stop(); composed?.lifecycle.dispose(); };
/** The browser restarts: the worker dies, storage.session and every tab are gone. */
const restartBrowser = async () => {
    await stopWorker();
    for (const key of Object.keys(chrome.session)) delete chrome.session[key];
    for (const id of [...chrome.tabs.keys()]) await chrome.api.tabs.remove(id);
};
const anchor = () => (chrome.local[ownedTabLedgerKey] as {anchor: {state: string} | null}).anchor;
const anchorId = () => (JSON.parse(fs.readFileSync(reference, 'utf8')) as {resource: {id: string}}).resource.id;

before(async () => {
    const manifest = path.join(isolatedHome, 'Library', 'Application Support', 'Personal Assistant', 'PersonalAssistantWorker.app', 'Contents', 'Resources', 'worker', 'manifest.json');
    fs.mkdirSync(path.dirname(manifest), {recursive: true});
    fs.writeFileSync(manifest, JSON.stringify({hotelCredentialChannel: 1, accessorProtocol: {minimum: 3, maximum: 3}}), {mode: 0o600});
    root = await connectionRoot(build, randomHex(32));
    const sessions = new Sessions(profilesRoot), hilton = sessions.ensure('hilton', 'transport'), bridge = hotelConnectionRoot(hilton);
    fs.mkdirSync(path.join(bridge, 'extension'), {recursive: true, mode: 0o700});
    for (const name of ['connection.json', connectorSidecarName]) { fs.copyFileSync(path.join(root.root, name), path.join(bridge, name)); fs.chmodSync(path.join(bridge, name), 0o600); }
    hiltonState.writeHotelBrowserSettings(hilton, {version: 2, source: 'hilton', profile: 'transport'});
    hiltonState.establishHotelBrowserBinding(hilton, {version: 1, source: 'hilton', profile: 'transport', extensionId: root.connection.extensionId, establishedAt: 1, ...await hotelAccountProof(salt, member)});
    await setupIhgOrdinaryRoute('personal', 'hilton', 'transport', sessions);
    const ihg = sessions.ensure('ihg', 'personal');
    ihgState.writeIhgBinding(ihg, {version: 1, source: 'ihg', profile: 'personal', connectionDigest: ihgState.fingerprint(root.connection), installationId: root.installationId, establishedAt: 1, ...await hotelAccountProof(salt, uid)});
    reference = path.join(ihg, ihgAnchorReferenceName);
    chrome = chromeMock({extensionId: root.connection.extensionId, pages: () => '<main></main>'});
    Object.assign(chrome.local, root.storage);
    const site = new IhgFixtureOperation({});
    chrome.onPage((id, url) => { const win = chrome.documents.get(id)?.dom.window; if (win && new URL(url).hostname === 'www.ihg.com') (site as any).page(win, ihgRoute(url)); });
    await start();
});
after(async () => { await stopWorker().catch(() => undefined); chrome.dispose(); root.cleanup(); });

function cli(args: string[]): Promise<{code: number | null; stdout: string; stderr: string}> {
    return new Promise(resolve => {
        const child = spawn(process.execPath, ['--import', 'tsx', cliPath, ...args], {cwd: path.resolve('.'), env: {...process.env, HOME: isolatedHome}});
        let stdout = '', stderr = '';
        child.stdout.on('data', chunk => { stdout += chunk; }); child.stderr.on('data', chunk => { stderr += chunk; });
        child.on('close', code => resolve({code, stdout, stderr}));
    });
}
/** The fixed error step from the CLI's diagnostic file. */
const step = (stderr: string) => JSON.parse(fs.readFileSync(/Diagnostic: (.*)/.exec(stderr)![1]!.trim(), 'utf8')).step;
const authCheck = () => cli(['auth', 'check', '--source', 'ihg', '--profile', 'personal']);

test('the first account check retains its tab as the anchor', async () => {
    const result = await authCheck();
    assert.equal(result.code, 0, result.stderr);
    assert.equal(chrome.tabs.size, 1);
    assert.ok(fs.existsSync(reference));
});
test('worker restart, same browser session: the next check adopts the anchor', async () => {
    const [tab] = [...chrome.tabs.keys()], before = anchorId();
    await stopWorker(); await start();
    const result = await authCheck();
    assert.equal(result.code, 0, result.stderr);
    assert.deepEqual([...chrome.tabs.keys()], [tab], 'the anchor tab was adopted; nothing was created');
    assert.equal(anchorId(), before, 'the ledger keeps the same retained resource');
});
test('browser restart with the anchor tab gone: the anchor is released and a new one is created', async () => {
    const before = anchorId();
    await restartBrowser(); await start();
    const result = await authCheck();
    assert.equal(result.code, 0, result.stderr);
    assert.equal(chrome.tabs.size, 1, 'one new anchor tab');
    assert.notEqual(anchorId(), before, 'a new anchor replaced the released one');
});
test('browser restart with the old tab ID reused by a human tab: refused, the human tab is never adopted or touched', async () => {
    const [old] = [...chrome.tabs.keys()], reference0 = fs.readFileSync(reference, 'utf8');
    await restartBrowser();
    const human = {id: old!, windowId: 1, url: humanURL, status: 'complete', active: true};
    chrome.tabs.set(old!, {...human});
    await start();
    const scripts = chrome.scripts.length;
    const result = await authCheck();
    assert.notEqual(result.code, 0, result.stdout); assert.equal(step(result.stderr), 'retained-resource-unresolved');
    assert.deepEqual([...chrome.tabs.entries()], [[old, human]], 'no tab was created and the human tab is unchanged');
    assert.equal(chrome.scripts.slice(scripts).length, 0, 'nothing ran in the human tab');
    assert.equal(anchor()?.state, 'quarantined');
    assert.equal(fs.readFileSync(reference, 'utf8'), reference0, 'the reference is kept and the next check is refused again');
    const again = await authCheck();
    assert.notEqual(again.code, 0); assert.equal(step(again.stderr), 'retained-resource-unresolved');
    assert.deepEqual([...chrome.tabs.entries()], [[old, human]]);
});
