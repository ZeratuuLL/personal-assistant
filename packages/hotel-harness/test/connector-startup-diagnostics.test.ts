// B5-2: value-free labels for the local connector boundary a failure crossed, with real profile
// locks, the real N1 client and synthetic connector replies. Labels never change a top-level code,
// provider steps win, and only complete steps of the closed grammar leave the process.
import {isolatedHome} from '../../browser-extension/test/fixtures/legacy-install/isolated-home.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn, spawnSync} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {build as esbuild} from 'esbuild';
import {hotelAccountProof} from '../../browser-extension/src/hotel/proof.js';
import {ConnectorRuntime} from '../../browser-extension/src/hotel/connector/runtime/composition.js';
import {transportConfigurationFile} from '../../browser-extension/src/hotel/connector/runtime/configuration.js';
import {randomHex} from '../../browser-extension/src/hotel/connector/transport/wire.js';
import {bounds} from '../../browser-extension/src/hotel/connector/contract.js';
import {bundledPrimitiveInjections} from '../../browser-extension/test/fixtures/hotel-primitives.js';
import {chromeMock, connectionRoot} from '../../browser-extension/test/fixtures/hotel-connector-runtime.js';
import {hiltonState} from '../../hotel-state/src/hilton.js';
import {ihgState} from '../../hotel-state/src/ihg.js';
import {hotelConnectionRoot} from '../src/browser-connection.js';
import {connectorSidecarName} from '../src/connector/client-discovery.js';
import {setupIhgOrdinaryRoute} from '../src/providers/ihg/account.js';
import {Sessions} from '../src/session.js';
import {member} from './fixtures/hilton-connector.js';
import {IhgFixtureOperation, uid} from './fixtures/ihg-connector.js';
import {ConnectorError} from '../src/connector/client.js';
import {attachConnectorStep, connectorStepLines, validConnectorStep, withConnectorStep} from '../src/connector/diagnostics.js';
import {mapConnectorError} from '../src/browser-connection.js';
import {validatedAccountStep} from '../src/comparison.js';
import {HotelError} from '../src/errors.js';
import {HiltonAccountTrace, labelHiltonAccountError} from '../src/providers/hilton/account-errors.js';
import {localFixture} from './fixtures/connector-operation.js';
import {runWork} from '../src/providers/connector-run.js';

/** What leaves the process for a local failure: mapped, then the output projection. */
const surfaced = (error: unknown, kind: 'search' | 'account' = 'search') => withConnectorStep(mapConnectorError(error, kind));
const failure = async (work: Promise<unknown>): Promise<unknown> => work.then(() => assert.fail('expected a failure'), (error: unknown) => error);
/** Another holder of the real lock (its own helper process), until `release`. */
async function holdLock(sessions: {locked: (source: string, profile: string, work: (directory: string) => Promise<unknown>) => Promise<unknown>}) {
    let release!: () => void, acquired!: () => void;
    const released = new Promise<void>(resolve => { release = resolve; }), ready = new Promise<void>(resolve => { acquired = resolve; });
    const held = sessions.locked('hilton', 'transport', async () => { acquired(); await released; });
    await ready;
    return async () => { release(); await held; };
}

test('B5-2 a real lock held by another holder gives PROFILE_BUSY with its lock phase', async t => {
    const f = await localFixture(t, 'hilton', {realLocks: true});
    // snapshot: held before the operation opens; nothing reaches the connector.
    let release = await holdLock(f.sessions);
    try { assert.deepEqual([surfaced(await failure(f.open()))].map(e => [e.code, e.step]), [['PROFILE_BUSY', 'connector-lock-snapshot']]); }
    finally { await release(); }
    assert.deepEqual(f.events, []);
    // open-revalidate: taken while the connection is being made.
    f.hooks.event = async event => { if (event === 'connect') release = await holdLock(f.sessions); };
    try { const error = surfaced(await failure(f.open())); assert.deepEqual([error.code, error.step], ['PROFILE_BUSY', 'connector-lock-open-revalidate']); }
    finally { await release(); f.hooks.event = undefined; }
    assert.deepEqual(f.events, ['connect', 'disconnect'], 'no extra connector call');
    // call-before / call-after with the method.
    f.events.length = 0;
    const op = await f.open();
    try {
        release = await holdLock(f.sessions);
        try { const error = surfaced(await failure(op.call('operation.state', {}))); assert.deepEqual([error.code, error.step], ['PROFILE_BUSY', 'connector-lock-call-before-operation-state']); }
        finally { await release(); }
        f.hooks.event = async event => { if (event === 'operation.state') release = await holdLock(f.sessions); };
        try { const error = surfaced(await failure(op.call('operation.state', {}))); assert.deepEqual([error.code, error.step], ['PROFILE_BUSY', 'connector-lock-call-after-operation-state']); }
        finally { await release(); f.hooks.event = undefined; }
        // The policy's own outside-lock work has no method.
        release = await holdLock(f.sessions);
        try { const error = surfaced(await failure(op.outsideLocks(async () => undefined))); assert.deepEqual([error.code, error.step], ['PROFILE_BUSY', 'connector-lock-call-before']); }
        finally { await release(); }
    } finally { await op.close(true); }
    assert.deepEqual(f.events, ['connect', 'admission', 'operation.state', 'cancel', 'disconnect'], 'labels add no connector call');
});

test('B5-2 review: the ordinary search entry reports a held external lock at its first snapshot', async t => {
    const f = await localFixture(t, 'hilton', {realLocks: true});
    const release = await holdLock(f.sessions);
    try {
        const raw = await failure(runWork({source: 'hilton', profile: f.profile, action: 'search', methods: [], driver: f.driver,
            seams: {sessions: f.sessions, assertWorker: () => undefined, connect: f.connect}}, async () => assert.fail('browser work must not run')));
        assert.ok(raw instanceof HotelError);
        const error = withConnectorStep(raw);
        assert.deepEqual([error.code, error.step], ['PROFILE_BUSY', 'connector-lock-snapshot']);
    } finally { await release(); }
    assert.deepEqual(f.events, [], 'nothing reached the connector');
});

test('B5-2 a pending connection (no extension) gives HOTEL_BROWSER_CONNECTION_REQUIRED at connect', async t => {
    const f = await localFixture(t, 'hilton');
    // The real N1 client: it listens on the discovery ports and nothing ever connects.
    const error = surfaced(await failure(f.open({connect: undefined, admissionMs: 300})));
    assert.deepEqual([error.code, error.step], ['HOTEL_BROWSER_CONNECTION_REQUIRED', 'connector-connect-admission-timeout']);
});

test('B5-2 a queued same-site admission that expires gives the admission step', async t => {
    const f = await localFixture(t, 'ihg');
    // The connector answers a queued open (the site lease stays busy) with admission-timeout.
    f.hooks.event = async event => { if (event === 'admission') throw new ConnectorError('admission-timeout'); };
    const error = surfaced(await failure(f.open()));
    assert.deepEqual([error.code, error.step], ['HOTEL_BROWSER_CONNECTION_REQUIRED', 'connector-admission-admission-timeout']);
});

test('B5-2 an account-phase remote timeout keeps HOTEL_SEARCH_TIMEOUT / LOGIN_TIMEOUT and names the method', async t => {
    const f = await localFixture(t, 'ihg');
    let late: Promise<void> | undefined;
    // The connector's timer answers `timeout`; the browser's work is still pending after the caller gave up.
    f.hooks.event = async event => {
        if (event === 'tab.create' || event === 'sdk.read') { late = new Promise(resolve => setTimeout(resolve, 200)); throw new ConnectorError('timeout'); }
    };
    const op = await f.open({requiredMethods: ['tab.create', 'sdk.read']});
    try {
        for (const [method, step] of [['tab.create', 'connector-call-tab-create-timeout'], ['sdk.read', 'connector-call-sdk-read-timeout']] as const) {
            const raw = await failure(method === 'tab.create' ? op.call('tab.create', {route: 'ihg.home', href: 'https://www.ihg.com/hotels/us/en/reservation', intentId: 'a'.repeat(32)}) :
                op.call('sdk.read', {document: {kind: 'document', id: 'a'.repeat(32)}, operation: 'ihg.account', salt: 'b'.repeat(64)}));
            for (const [kind, code] of [['search', 'HOTEL_SEARCH_TIMEOUT'], ['account', 'LOGIN_TIMEOUT']] as const) {
                const error = surfaced(raw, kind);
                assert.deepEqual([error.code, error.step], [code, step]);
            }
            await late;
        }
    } finally { await op.close(true); }
});

test('B5-2 close unconfirmed gives HOTEL_CLEANUP_FAILED at cleanup', async t => {
    const f = await localFixture(t, 'hilton');
    const op = await f.open({connect: async options => ({...await f.connect(options), finish: async () => ({closed: true, cleanup: 'unconfirmed'}) as const})});
    const error = surfaced(await failure(op.close()));
    assert.deepEqual([error.code, error.step], ['HOTEL_CLEANUP_FAILED', 'connector-cleanup-cleanup-unconfirmed']);
});

test('B5-2 provider steps win; the mapped error still carries the bare code for provider labelling', () => {
    const raw = new ConnectorError('timeout');
    const mapped = mapConnectorError(raw, 'search');
    assert.equal(mapped.step, undefined, 'provider labellers still see the unlabelled mapping');
    const trace = new HiltonAccountTrace(); trace.beginProof(); trace.enter('session-read');
    const labelled = labelHiltonAccountError(mapped, trace) as HotelError;
    assert.equal(withConnectorStep(labelled), labelled);
    assert.match(labelled.step!, /^hilton-account-initial-session-read-code-timeout/);
    // A provider step on the error itself also wins over an attached connector step.
    const provider = attachConnectorStep(new HotelError('SITE_CHANGED', 'ihg-account-origin-mismatch'), 'connector-call-tab-create-timeout');
    assert.equal(withConnectorStep(provider).step, 'ihg-account-origin-mismatch');
    // A bare connector code is replaced; the top-level code never changes.
    const bare = attachConnectorStep(new HotelError('LOGIN_CANCELLED', 'cancelled'), 'connector-call-sdk-read-cancelled');
    assert.deepEqual([withConnectorStep(bare).code, withConnectorStep(bare).step], ['LOGIN_CANCELLED', 'connector-call-sdk-read-cancelled']);
    // Only a complete grammar step can be attached.
    const refused = attachConnectorStep(new HotelError('LOGIN_CANCELLED', 'cancelled'), 'connector-call-sdk-read-cancelled-https://x');
    assert.equal(withConnectorStep(refused).step, 'cancelled');
});

test('B5-2 the closed grammar rejects values', () => {
    for (const step of ['connector-lock-snapshot', 'connector-lock-call-after-operation-state', 'connector-connect-admission-timeout', 'connector-admission-admission-timeout',
        'connector-call-tab-create-timeout', 'connector-call-sdk-read-timeout', 'connector-cleanup-cleanup-unconfirmed']) {
        assert.equal(validConnectorStep(step), true, step);
        assert.equal(validatedAccountStep(step), step);
        assert.ok(connectorStepLines(step).length > 0);
    }
    for (const step of ['connector-call-tab-create-timeout\nInjected: canary@example.invalid', 'connector-call-tab-create-timeout https://www.ihg.com/x?id=8675309',
        'connector-lock-snapshot-8675309', 'connector-call-tab-create-timeout-Tampa', 'connector-call-secret-timeout', 'connector-lock-close', 'connector-connect-secret',
        'connector-call-tab-create-timeout Injected', 'connector-' + 'x'.repeat(5000), 'connector', 'connectorcall-tab-create-timeout', 'connector-call-tab.create-timeout']) {
        assert.equal(validConnectorStep(step), false, step);
        assert.equal(validatedAccountStep(step), undefined, step);
        assert.deepEqual(connectorStepLines(step), []);
    }
});

// The real CLI process, the real composed 1.0 worker runtime and synthetic Chrome. The CLI runs with a
// temporary HOME. Chrome's work for the timed-out method is still pending when the CLI gives up.
test('B5-2 composed: an IHG account-phase tab.create or sdk.read timeout reaches stderr, the diagnostic and comparison output with its method', {timeout: 120000}, async t => {
    const build = 'c'.repeat(64), cliPath = path.resolve('packages/hotel-harness/src/cli.ts'), salt = 'a'.repeat(64);
    const profilesRoot = path.join(isolatedHome, 'Library', 'Application Support', 'Personal Assistant', 'browser-profiles');
    const manifest = path.join(isolatedHome, 'Library', 'Application Support', 'Personal Assistant', 'PersonalAssistantWorker.app', 'Contents', 'Resources', 'worker', 'manifest.json');
    fs.mkdirSync(path.dirname(manifest), {recursive: true});
    fs.writeFileSync(manifest, JSON.stringify({hotelCredentialChannel: 1, accessorProtocol: {minimum: 3, maximum: 3}}), {mode: 0o600});
    const root = await connectionRoot(build, randomHex(32));
    const sessions = new Sessions(profilesRoot), hilton = sessions.ensure('hilton', 'transport'), bridge = hotelConnectionRoot(hilton);
    fs.mkdirSync(path.join(bridge, 'extension'), {recursive: true, mode: 0o700});
    for (const name of ['connection.json', connectorSidecarName]) { fs.copyFileSync(path.join(root.root, name), path.join(bridge, name)); fs.chmodSync(path.join(bridge, name), 0o600); }
    hiltonState.writeHotelBrowserSettings(hilton, {version: 2, source: 'hilton', profile: 'transport'});
    hiltonState.establishHotelBrowserBinding(hilton, {version: 1, source: 'hilton', profile: 'transport', extensionId: root.connection.extensionId, establishedAt: 1, ...await hotelAccountProof(salt, member)});
    await setupIhgOrdinaryRoute('personal', 'hilton', 'transport', sessions);
    ihgState.writeIhgBinding(sessions.ensure('ihg', 'personal'), {version: 1, source: 'ihg', profile: 'personal', connectionDigest: ihgState.fingerprint(root.connection), installationId: root.installationId, establishedAt: 1, ...await hotelAccountProof(salt, uid)});
    const chrome = chromeMock({extensionId: root.connection.extensionId, pages: () => '<main></main>'});
    Object.assign(chrome.local, root.storage);
    const site = new IhgFixtureOperation({});
    const ihgRoute = (href: string) => { const p = new URL(href).pathname; return p === '/' ? 'ihg.public-root' : p === '/hotels/us/en/reservation' ? 'ihg.home' : p === '/hotels/us/en/find-hotels/hotel-search' ? 'ihg.search' : 'ihg.rooms'; };
    chrome.onPage((id, url) => { const win = chrome.documents.get(id)?.dom.window; if (win && new URL(url).hostname === 'www.ihg.com') (site as any).page(win, ihgRoute(url)); });
    // Hold the chosen Chrome call: it stays pending after the connector's timer answers, and finishes late.
    let hold: 'tabs.create' | 'sdk.read' | undefined;
    const pending: (() => void)[] = [], tabs = chrome.api.tabs as any, scripting = chrome.api.scripting as any;
    const create = tabs.create, execute = scripting.executeScript;
    // A held create materializes the tab in Chrome at once; only its reply is delayed.
    tabs.create = (value: unknown) => { if (hold !== 'tabs.create') return create(value); const created = create(value); return new Promise(resolve => pending.push(() => resolve(created))); };
    scripting.executeScript = (script: {args?: unknown[]; world?: string}) => hold === 'sdk.read' && JSON.stringify(script.args ?? []).includes('ihg.account') ? new Promise(resolve => pending.push(() => resolve(execute(script)))) : execute(script);
    // B2-L: Chrome reports the extension's own tab documents to it without the tabs permission.
    (chrome.api.runtime as any).getContexts = async ({contextTypes, tabIds}: {contextTypes: string[]; tabIds?: number[]}) => contextTypes.includes('TAB') ? (tabIds ?? []).map(id => chrome.tabs.get(id))
        .filter(tab => tab?.url?.startsWith('chrome-extension://' + root.connection.extensionId + '/')).map(tab => ({contextType: 'TAB', tabId: tab!.id, frameId: 0, documentUrl: tab!.url})) : [];
    // B2-L: Chrome calls in order, and an unrelated tab the connector must never touch.
    const unrelated = (await create({windowId: 1, url: 'https://www.ihg.com/unrelated', active: false})).id as number;
    const calls: {name: string; id?: number; at: number}[] = [], log = (name: string, id?: number) => { calls.push({name, id, at: Date.now()}); };
    for (const name of ['create', 'update', 'get', 'remove'] as const) {
        const call = tabs[name];
        tabs[name] = (...args: any[]) => { log(name, name === 'create' ? undefined : args[0]); return call(...args); };
    }
    const held = scripting.executeScript;
    scripting.executeScript = (script: {target: {tabId: number}; args?: unknown[]}) => { log(JSON.stringify(script.args ?? []).includes('ihg.account') ? 'account' : 'script', script.target.tabId); return held(script); };
    const runtime = new ConnectorRuntime(chrome.api, {build, readFile: async name => name === transportConfigurationFile ? root.configuration : undefined, socketFactory: root.socketFactory, injections: bundledPrimitiveInjections, requestIntervalMs: 0});
    assert.equal(await runtime.activate(), true);
    t.after(async () => { hold = undefined; for (const finish of pending) finish(); (await runtime.compose().catch(() => undefined))?.transport.stop(); chrome.dispose(); root.cleanup(); });
    const cli = (args: string[]) => new Promise<{code: number | null; stdout: string; stderr: string}>(resolve => {
        const child = spawn(process.execPath, ['--import', 'tsx', cliPath, ...args], {cwd: path.resolve('.'), env: {...process.env, HOME: isolatedHome}});
        let stdout = '', stderr = '';
        child.stdout.on('data', chunk => { stdout += chunk; }); child.stderr.on('data', chunk => { stderr += chunk; });
        child.on('close', code => resolve({code, stdout, stderr}));
    });
    const stay = ['--source', 'ihg', '--profile', 'personal', '--destination', 'Miami, FL, United States', '--check-in', '2026-11-23', '--check-out', '2026-11-26', '--adults', '2', '--payments', 'cash'];

    hold = 'sdk.read';
    const compare = await cli(['compare', ...stay, '--json']);
    assert.equal(compare.code, 1, compare.stderr);
    assert.ok(pending.length > 0, 'the account read was still executing when the CLI gave up');
    const outcome = JSON.parse(compare.stdout).outcomes[0];
    assert.deepEqual([outcome.status, outcome.error.code, outcome.error.step], ['error', 'HOTEL_SEARCH_TIMEOUT', 'connector-call-sdk-read-timeout']);
    hold = undefined; for (const finish of pending.splice(0)) finish();

    hold = 'tabs.create';
    const search = await cli(['search', ...stay]);
    assert.equal(search.code, 1);
    assert.ok(pending.length > 0, 'Chrome was still creating the tab when the CLI gave up');
    assert.match(search.stderr, /^IHG HOTEL_SEARCH_TIMEOUT: .* Connector boundary: call\. Method: tab\.create\. Error: timeout\.\nDiagnostic: /);
    assert.equal(JSON.parse(fs.readFileSync(/Diagnostic: (.*)/.exec(search.stderr)![1]!.trim(), 'utf8')).step, 'connector-call-tab-create-timeout');

    // B2-L: create first, then the next same-site command. Chrome finishes the create only after the
    // CLI has ended; the connector closes that owned staging tab before the next command's account work.
    const createStage = calls.length - calls.slice().reverse().findIndex(c => c.name === 'create') - 1;
    const start = Date.now();
    hold = undefined; for (const finish of pending.splice(0)) finish();
    hold = 'sdk.read';
    const next = await cli(['compare', ...stay, '--json']);
    assert.equal(next.code, 1, next.stderr);
    assert.ok(pending.length > 0, 'the next command reached account work');
    const nextOutcome = JSON.parse(next.stdout).outcomes[0];
    assert.deepEqual([nextOutcome.status, nextOutcome.error.code, nextOutcome.error.step], ['error', 'HOTEL_SEARCH_TIMEOUT', 'connector-call-sdk-read-timeout']);
    const late = calls.slice(createStage), lateTab = late.find(c => c.name === 'remove')?.id;
    const account = late.findIndex(c => c.name === 'account'), removed = late.findIndex(c => c.name === 'remove' && c.id === lateTab);
    assert.ok(lateTab !== undefined && removed >= 0 && removed < account, 'the late tab closed before the next command held the same-site lease');
    assert.ok(!chrome.tabs.has(lateTab!), 'the late staging tab is gone');
    assert.ok(late[account]!.at - start < bounds.admissionDefaultMs, 'account work within the admission bound');
    assert.equal(late.slice(0, account).filter(c => c.name === 'create').length, 2, 'exactly one create per command');
    assert.ok(!late.some(c => c.id === lateTab && (c.name === 'update' || c.name === 'script' || c.name === 'account')), 'no navigation or injection in the late tab');
    assert.ok(!calls.some(c => c.id === unrelated) && chrome.tabs.has(unrelated), 'no access to the unrelated tab');
    hold = undefined; for (const finish of pending.splice(0)) finish();
});

// The real CLI error, comparison and diagnostic sinks with only the search engine replaced: a connector step,
// on the error or attached beside it, leaves the process only as a complete step of the closed grammar.
test('B5-2 stderr, the diagnostic JSON and comparison output print only grammar connector steps', {timeout: 120000}, async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'connector-cli-step-'));
    try {
        const outfile = path.join(root, 'cli.mjs'), src = path.resolve('packages/hotel-harness/src');
        fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({name: 'personal-assistant', type: 'module'}));
        fs.symlinkSync(path.resolve('node_modules'), path.join(root, 'node_modules'));
        await esbuild({entryPoints: [path.join(src, 'cli.ts')], outfile, bundle: true, platform: 'node', format: 'esm', external: ['playwright-core', 'ws'], logLevel: 'silent', plugins: [{name: 'synthetic-search', setup(b) {
            b.onResolve({filter: /\/search\.js$/}, args => path.resolve(args.resolveDir, args.path) === path.join(src, 'search.js') ? {path: 'search', namespace: 'fixture'} : undefined);
            b.onLoad({filter: /.*/, namespace: 'fixture'}, () => ({contents: `import {HotelError} from ${JSON.stringify(path.join(src, 'errors.ts'))};
                import {attachConnectorStep} from ${JSON.stringify(path.join(src, 'connector/diagnostics.ts'))};
                export async function searchHotels(){throw attachConnectorStep(new HotelError(process.env.SYNTHETIC_CODE,process.env.SYNTHETIC_STEP||undefined),process.env.SYNTHETIC_ATTACH||undefined);}
                export function hotelJSON(){} export function renderHotels(){} export function renderScanCoverage(){return '';} export function hotelQuoteCapture(){return '';}`, loader: 'js', resolveDir: path.resolve('.')}));
        }}]});
        const stay = ['--destination', 'Miami, FL', '--check-in', '2099-11-04', '--check-out', '2099-11-06', '--adults', '2', '--payments', 'cash'];
        const spawnCli = (args: string[], env: Record<string, string>) => {
            const home = fs.mkdtempSync(path.join(root, 'home-'));
            return spawnSync(process.execPath, [outfile, ...args], {encoding: 'utf8', timeout: 20000, env: {...process.env, HOME: home, TMPDIR: home, SYNTHETIC_CODE: 'HOTEL_SEARCH_TIMEOUT', SYNTHETIC_STEP: '', SYNTHETIC_ATTACH: '', ...env}});
        };
        const search = (source: string, env: Record<string, string>) => {
            const child = spawnCli(['search', '--source', source, '--profile', 'synthetic', ...stay], env), lines = child.stderr.split('\n');
            assert.equal(child.status, 1); assert.equal(lines.length, 3, child.stderr);
            return {line: lines[0]!, diagnostic: fs.readFileSync(lines[1]!.slice('Diagnostic: '.length), 'utf8')};
        };
        const compare = (source: string, env: Record<string, string>, json: boolean) => spawnCli(['compare', '--source', source, '--profile', 'synthetic', ...stay, ...json ? ['--json'] : []], env).stdout;
        const valid = 'connector-call-tab-create-timeout';
        for (const source of ['ihg', 'hilton', 'marriott']) for (const env of [{SYNTHETIC_STEP: valid}, {SYNTHETIC_ATTACH: valid}] as Record<string, string>[]) {
            const {line, diagnostic} = search(source, env);
            assert.match(line, / Connector boundary: call\. Method: tab\.create\. Error: timeout\.$/, source);
            assert.equal(JSON.parse(diagnostic).step, valid);
            assert.equal(JSON.parse(compare(source, env, true)).outcomes[0].error.step, valid);
            assert.ok(compare(source, env, false).includes('Connector boundary: call\nMethod: tab.create\nError: timeout'));
        }
        // An attached step never displaces a provider step.
        const provider = search('ihg', {SYNTHETIC_CODE: 'SITE_CHANGED', SYNTHETIC_STEP: 'ihg-account-origin-mismatch', SYNTHETIC_ATTACH: valid});
        assert.equal(JSON.parse(provider.diagnostic).step, 'ihg-account-origin-mismatch');
        assert.doesNotMatch(provider.line, /Connector boundary/);
        const canaries = ['canary@example.invalid', 'https:', '8675309', 'Tampa', 'Injected', 'secret'];
        const tampered = ['connector-call-tab-create-timeout\nInjected: canary@example.invalid', 'connector-call-tab-create-timeout https://www.ihg.com/x?id=8675309', 'connector-lock-snapshot-8675309',
            'connector-call-tab-create-timeout-Tampa', 'connector-call-secret-timeout', 'connector-call-tab-create-timeout\u2028Injected', 'connectorsecret'];
        for (const source of ['ihg', 'hilton', 'marriott']) for (const step of tampered) for (const code of ['HOTEL_SEARCH_TIMEOUT', 'DESTINATION_AMBIGUOUS']) {
            const {line, diagnostic} = search(source, {SYNTHETIC_CODE: code, SYNTHETIC_STEP: step});
            assert.equal(JSON.parse(diagnostic).step, undefined, step);
            const json = compare(source, {SYNTHETIC_CODE: code, SYNTHETIC_STEP: step}, true), plain = compare(source, {SYNTHETIC_CODE: code, SYNTHETIC_STEP: step}, false);
            assert.equal(JSON.parse(json).outcomes[0].error.step, undefined, step);
            for (const output of [line, diagnostic, json, plain]) {
                assert.doesNotMatch(output, /Connector boundary|connector-/, step);
                for (const canary of canaries) assert.ok(!output.includes(canary), canary + ' ' + step);
            }
        }
    } finally { fs.rmSync(root, {recursive: true, force: true}); }
});
