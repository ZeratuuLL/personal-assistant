// Child process of login-window.test.ts (B14): the real `npm run hotel` entry (src/cli.ts, imported
// below so that its own `main` runs and sets the process exit status) against the composed 1.0 worker
// runtime and a synthetic Chrome in this same process, on a simulated clock. Hilton's profile is
// signed out and nobody signs in. HOME is a private folder the parent test created under the
// application's `.test-scratch` folder (outside every checkout: the product refuses connection secrets
// inside one; not a system temporary directory), and TMPDIR is inside it, so the reused fixtures write
// nowhere else; no real browser, profile, Keychain or provider is reached, and with no
// sealed worker under that HOME the saved-password layer is unavailable, so the command goes to the
// human sign-in step.
//
// The clock: `Date.now` and `setTimeout` are simulated. Before the prompt it runs ahead of real time
// (the provider's pacing waits pass quickly); from the prompt on only this script moves it, in the
// connector's own 500 ms polling steps. One stderr line reports the simulated times.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const home = process.env.HOME ?? '';
if (!home || process.env.PA_LOGIN_WINDOW_CLI_HOME !== home || !home.includes(`${path.sep}.test-scratch${path.sep}login-window-cli-`) || os.homedir() !== home || !os.tmpdir().startsWith(home + path.sep)) throw new Error('login-window-cli needs the private HOME and TMPDIR its test created');
if (!process.env.NODE_TEST_CONTEXT) throw new Error('login-window-cli runs only under the test runner (the CLI then never opens Chrome)');

// ---- simulated clock ------------------------------------------------------------------------------
const realSetTimeout = globalThis.setTimeout, realClearTimeout = globalThis.clearTimeout;
let now = Date.now(), sequence = 0;
const timers = new Map<object, {at: number; order: number; run: () => void}>();
globalThis.setTimeout = ((fn: (...args: unknown[]) => void, ms = 0, ...args: unknown[]) => {
    const handle = {ref() { return handle; }, unref() { return handle; }, hasRef() { return true; }, refresh() { return handle; }};
    timers.set(handle, {at: now + Math.max(0, Number(ms) || 0), order: sequence++, run: () => fn(...args)});
    return handle;
}) as never;
globalThis.clearTimeout = ((handle: unknown) => { if (!timers.delete(handle as object)) realClearTimeout(handle as never); }) as never;
Date.now = () => now;
function tick(ms: number): void {
    const end = now + ms;
    for (;;) {
        let next: [object, {at: number; order: number; run: () => void}] | undefined;
        for (const entry of timers) if (entry[1].at <= end && (!next || entry[1].at < next[1].at || entry[1].at === next[1].at && entry[1].order < next[1].order)) next = entry;
        if (!next) break;
        timers.delete(next[0]); now = Math.max(now, next[1].at); next[1].run();
    }
    now = end;
}
const turn = () => new Promise<void>(resolve => setImmediate(resolve));
async function settle(turns = 6) { for (let i = 0; i < turns; i++) await turn(); }
let held = false, stopped = false, last = performance.now(), owed = 0;
const speed = 5;
const pump = () => {
    if (stopped) return;
    const real = performance.now();
    owed = held ? 0 : owed + (real - last) * speed; last = real;
    const whole = Math.floor(owed);
    if (whole >= 1) { owed -= whole; tick(whole); }
    setImmediate(pump);
};
setImmediate(pump);
// Real-time guard: this script never waits; a hang ends it with its own status.
realSetTimeout(() => { process.stderr.write('login-window-cli: guard\n'); process.exit(97); }, 60000).unref();

// ---- composed connector and synthetic Chrome, as connector-composed-cli.test.ts sets them up ------
const {ConnectorRuntime} = await import('../../../browser-extension/src/hotel/connector/runtime/composition.js');
const {transportConfigurationFile} = await import('../../../browser-extension/src/hotel/connector/runtime/configuration.js');
const {randomHex} = await import('../../../browser-extension/src/hotel/connector/transport/wire.js');
const {bundledPrimitiveInjections} = await import('../../../browser-extension/test/fixtures/hotel-primitives.js');
const {chromeMock, connectionRoot} = await import('../../../browser-extension/test/fixtures/hotel-connector-runtime.js');
const {hotelBridgeState} = await import('../../../hotel-state/src/bridge.js');
const {connectorSidecarName} = await import('../../src/connector/client-discovery.js');
const {Sessions} = await import('../../src/session.js');
const {configure: configureHilton} = await import('./hilton-connector.js');

const build = 'c'.repeat(64);
const profilesRoot = path.join(home, 'Library', 'Application Support', 'Personal Assistant', 'browser-profiles');
const root = await connectionRoot(build, randomHex(32));
const sessions = new Sessions(profilesRoot); sessions.ensure('hotels', 'personal');
const bridge = sessions.bridgeRoot('personal');
fs.mkdirSync(path.join(bridge, 'extension'), {recursive: true, mode: 0o700});
for (const name of ['connection.json', connectorSidecarName]) { fs.copyFileSync(path.join(root.root, name), path.join(bridge, name)); fs.chmodSync(path.join(bridge, name), 0o600); }
hotelBridgeState.writeHotelBridgeSettings(profilesRoot, 'personal');
const chrome = chromeMock({extensionId: root.connection.extensionId, pages: () => '<main></main>'});
Object.assign(chrome.local, root.storage);
// Hilton's pages for a signed-out browser, and they stay signed out.
const hiltonLog = {requests: [], guest: [], catalogs: []};
chrome.onPage((id: number, url: string) => {
    const dom = chrome.documents.get(id)?.dom;
    if (dom && new URL(url).hostname === 'www.hilton.com') configureHilton({win: dom.window as never, dom}, url, {signedIn: false}, hiltonLog);
});
const runtime = new ConnectorRuntime(chrome.api, {build, readFile: async name => name === transportConfigurationFile ? root.configuration : undefined, socketFactory: root.socketFactory, injections: bundledPrimitiveInjections, requestIntervalMs: 0});
if (!await runtime.activate()) throw new Error('login-window-cli: the composed runtime did not start');

// ---- the person never signs in --------------------------------------------------------------------
const startedAt = now, report: {promptedAfterMs?: number; prompts: number; pendingAt599s?: boolean; endedAfterMs?: number} = {prompts: 0};
let promptedAt = 0, printed = false;
const log = console.log.bind(console), error = console.error.bind(console);
console.log = (...values: unknown[]) => {
    if (!printed) {
        printed = true;
        if (promptedAt) report.endedAfterMs = now - promptedAt;
        // Without a prompt nothing below runs: report and stop once the command has finished.
        else setImmediate(() => { void finish(); });
    }
    log(...values);
};
console.error = (...values: unknown[]) => {
    if (String(values[0]).includes('needs to sign in in the Chrome tab')) {
        report.prompts++;
        if (!promptedAt) {
            // The tab is handed over now: the clock stops and moves only below.
            promptedAt = now; held = true; report.promptedAfterMs = now - startedAt;
            setImmediate(() => { void wait(); });
        }
    }
    error(...values);
};
async function wait(): Promise<void> {
    await settle();
    for (let elapsed = 0; elapsed < 599000; elapsed += 500) { tick(500); await settle(2); }
    await settle();
    report.pendingAt599s = !printed && now - promptedAt === 599000;
    tick(500); await settle();
    report.pendingAt599s &&= !printed;
    tick(500);
    // The window has ended: the command's own cleanup and output follow on the running clock.
    held = false; last = performance.now();
    for (let i = 0; i < 20000 && !printed; i++) await turn();
    await finish();
}
async function finish(): Promise<void> {
    await settle(50);
    process.stderr.write('login-window-cli ' + JSON.stringify(report) + '\n');
    (await runtime.compose().catch(() => undefined))?.transport.stop(); chrome.dispose(); root.cleanup();
    stopped = true;
}

// ---- the command ----------------------------------------------------------------------------------
process.argv = [process.argv[0]!, path.resolve(import.meta.dirname, '../../src/cli.ts'), 'points', '--source', 'hilton', '--profile', 'personal'];
await import('../../src/cli.js');
