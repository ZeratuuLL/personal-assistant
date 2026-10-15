// F-ihg: the retained IHG anchor across worker and browser restarts, through the real CLI
// process and the real composed 1.0 worker runtime (R-compose fixture, synthetic Chrome).
// A worker restart keeps the browser session (ledger epoch) and adopts the anchor. After a
// ledger epoch change the accepted anchor rule applies: an extension self-reload keeps the
// owned document, so the first check recovers the same tab by exact-document proof; a browser
// restore gives the tab a new document (or its ID to a human tab), and an already-stranded
// old-format record has no provenance, so the first check abandons the old metadata without
// touching that tab and creates one fresh anchor. Each first check succeeds; the next adopts.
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
/** The extension reloads itself (an upgrade): the worker dies and storage.session is cleared;
 * every tab and its document stay. */
const selfReload = async () => { await stopWorker(); for (const key of Object.keys(chrome.session)) delete chrome.session[key]; await start(); };
const ledger = () => chrome.local[ownedTabLedgerKey] as {epoch: string; anchor: {state: string; documentId?: string; recoverable?: boolean; resource: {id: string}} | null; operations: {owner: {epoch: string}}[]};
const anchorTab = () => { const state = ledger() as any; const op = state.operations.find((o: any) => o.owner.operationId === state.anchor.owner.operationId); return op.intents.find((i: any) => i.intentId === state.anchor.intentId).tabId as number; };
/** The next check adopts the current anchor: same tab, no creation, account read executed there. */
async function adoptsAgain() {
    const tabs = [...chrome.tabs.keys()], tab = anchorTab(), executed = chrome.executed.length;
    const result = await authCheck();
    assert.equal(result.code, 0, result.stderr);
    assert.deepEqual([...chrome.tabs.keys()], tabs, 'no further account tab');
    assert.equal(anchorTab(), tab);
    assert.ok(chrome.executed.slice(executed).some(script => script.tabId === tab), 'the proof ran in the adopted anchor');
}
const mark = () => ({executed: chrome.executed.length, scripts: chrome.scripts.length});
/** Nothing ran in, navigated or closed the abandoned tab after `from`. */
function untouched(id: number, before: unknown, from: ReturnType<typeof mark>) {
    assert.deepEqual(chrome.tabs.get(id), before, 'the old tab is unchanged');
    assert.ok(!chrome.executed.slice(from.executed).some(script => script.tabId === id), 'nothing executed in the old tab');
    assert.ok(chrome.scripts.slice(from.scripts).every(script => script.tabId !== id || script.documentIds !== undefined && script.frameIds === undefined), 'never injected by tab ID');
}

test('extension self-reload (upgrade): the first check recovers the same anchor tab by document proof', async () => {
    const tab = anchorTab(), before = anchorId(), document = ledger().anchor!.documentId, executed = chrome.executed.length;
    assert.ok(document, 'retention recorded the owned document');
    await selfReload();
    assert.equal(ledger().anchor?.recoverable, true);
    const result = await authCheck();
    assert.equal(result.code, 0, result.stderr);
    assert.deepEqual([...chrome.tabs.keys()], [tab], 'same tab, no replacement');
    assert.equal(anchorId(), before, 'the ledger keeps the same retained resource');
    const probe = chrome.executed.slice(executed).find(script => script.documentIds?.[0] === document);
    assert.ok(probe && probe.tabId === tab && probe.frameIds === undefined && probe.world === 'ISOLATED', 'the exact-document probe executed');
    await adoptsAgain();
});
test('browser restart restoring the tab with a new document: the first check abandons it and creates one fresh anchor', async () => {
    const old = anchorTab(), before = anchorId();
    await stopWorker(); chrome.restore(); await start();
    const kept = structuredClone(chrome.tabs.get(old)), from = mark();
    const result = await authCheck();
    assert.equal(result.code, 0, result.stderr);
    assert.equal(chrome.tabs.size, 2, 'one new anchor beside the unproven restored tab');
    assert.notEqual(anchorTab(), old);
    assert.notEqual(anchorId(), before);
    assert.ok(chrome.scripts.slice(from.scripts).some(script => script.tabId === old && script.documentIds !== undefined), 'the exact-document probe was attempted and refused');
    untouched(old, kept, from);
    assert.ok(ledger().operations.every(op => op.owner.epoch === ledger().epoch), 'expired IHG metadata is retired');
    await adoptsAgain();
    for (const id of [...chrome.tabs.keys()]) if (id !== anchorTab()) await chrome.api.tabs.remove(id); // the human closes the stale tab
});
test('browser restart with the old tab ID reused by a human tab: the human tab is never adopted or touched; a fresh anchor serves the check', async () => {
    const old = anchorTab();
    await stopWorker(); chrome.restore({[old]: 90}); await start();
    const human = {id: old, windowId: 1, url: humanURL, status: 'complete', active: true};
    chrome.tabs.set(old, {...human});
    const from = mark();
    const result = await authCheck();
    assert.equal(result.code, 0, result.stderr);
    untouched(old, human, from);
    assert.ok(![old, 90].includes(anchorTab()));
    await adoptsAgain();
    for (const id of [...chrome.tabs.keys()]) if (id !== anchorTab()) await chrome.api.tabs.remove(id);
});
test('an already-stranded old-format record (no provenance) falls back to one fresh anchor in the first check', async () => {
    const old = anchorTab(), state = ledger() as any;
    // As the previous rule left it after an upgrade: quarantined, its operation stopped, no evidence.
    delete state.anchor.documentId; delete state.anchor.recoverable; state.anchor.state = 'quarantined'; state.anchor.continuityProven = false;
    for (const op of state.operations) { op.stopped = true; for (const i of op.intents) if (!i.closed) i.quarantined = true; }
    await selfReload();
    const kept = structuredClone(chrome.tabs.get(old)), from = mark();
    const result = await authCheck();
    assert.equal(result.code, 0, result.stderr);
    untouched(old, kept, from);
    assert.notEqual(anchorTab(), old);
    await adoptsAgain();
});
test('browser restart with the anchor tab gone: the anchor is retired and a new one is created', async () => {
    const before = anchorId();
    await restartBrowser(); await start();
    const result = await authCheck();
    assert.equal(result.code, 0, result.stderr);
    assert.equal(chrome.tabs.size, 1, 'one new anchor tab');
    assert.notEqual(anchorId(), before, 'a new anchor replaced the retired one');
    await adoptsAgain();
});
