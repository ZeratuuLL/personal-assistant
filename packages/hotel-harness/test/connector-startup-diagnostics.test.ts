// B5-2: value-free labels for the local connector boundary a failure crossed, with real profile
// locks, the real N1 client and synthetic connector replies. Labels never change a top-level code,
// provider steps win, and only complete steps of the closed grammar leave the process.
import test from 'node:test';
import assert from 'node:assert/strict';
import {ConnectorError} from '../src/connector/client.js';
import {withConnectorStep} from '../src/connector/diagnostics.js';
import {mapConnectorError} from '../src/browser-connection.js';
import {HotelError} from '../src/errors.js';
import {localFixture} from './fixtures/connector-operation.js';
import {runWork} from '../src/providers/connector-run.js';
import {sharedLock} from '../src/connector/credential-lane.js';
import {configureExtensionWake, defaultExtensionWake, wakeNote} from '../src/connector/wake.js';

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

test('B5-2 a real lock held by another holder gives PROFILE_BUSY at the opening snapshot', async t => {
    // The shared Hilton lock is waited for (bounded); one still held after the wait is PROFILE_BUSY.
    const saved = {...sharedLock}; Object.assign(sharedLock, {waitMs: 400, pollMs: 50}); t.after(() => {Object.assign(sharedLock, saved);});
    const f = await localFixture(t, 'hilton', {realLocks: true});
    // snapshot: held before the operation opens; nothing reaches the connector.
    let release = await holdLock(f.sessions);
    try { assert.deepEqual([surfaced(await failure(f.open()))].map(e => [e.code, e.step]), [['PROFILE_BUSY', 'connector-lock-snapshot']]); }
    finally { await release(); }
    assert.deepEqual(f.events, []);
});

test('B5-2 review: the ordinary search entry reports a held external lock at its first snapshot', async t => {
    // The shared Hilton lock is waited for (bounded); one still held after the wait is PROFILE_BUSY.
    const saved = {...sharedLock}; Object.assign(sharedLock, {waitMs: 400, pollMs: 50}); t.after(() => {Object.assign(sharedLock, saved);});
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
    assert.deepEqual([error.code, error.step], ['HOTEL_BROWSER_ADMISSION_TIMEOUT', 'connector-admission-admission-timeout']);
});

test('wake: a connect timeout with no dial opens the wake page exactly once and retries connect once', async t => {
    const f = await localFixture(t, 'hilton');
    const wakes: string[] = [], windows: number[] = [];
    let dials = 0;
    const op = await f.open({
        wake: async extensionId => { wakes.push(extensionId); return true; },
        connect: async options => { windows.push(options.admissionMs!); if (dials++ === 0) throw new ConnectorError('admission-timeout'); return f.connect(options); },
    });
    try {
        assert.deepEqual(wakes, [f.discovery.extensionId]);
        assert.equal(windows.length, 2);
        assert.ok(windows[1]! <= 20000, 'the retry is bounded to the wake window');
    } finally { await op.close(true); }
});

test('wake: still no dial after the one wake and retry says Chrome has not started the extension', async t => {
    const f = await localFixture(t, 'hilton');
    let wakes = 0, dials = 0;
    const error = surfaced(await failure(f.open({
        wake: async () => { wakes++; return true; },
        connect: async () => { dials++; throw new ConnectorError('admission-timeout'); },
    })));
    assert.deepEqual([wakes, dials], [1, 2]);
    assert.deepEqual([error.code, error.step], ['HOTEL_EXTENSION_NOT_STARTED', 'connector-connect-admission-timeout']);
    assert.match(error.message, /^Chrome hasn't started the Hotels extension; open chrome:\/\/extensions and click Reload on Personal Assistant — Hotels/);
    assert.doesNotMatch(error.message, /upgrade/);
});

test('wake: other connect failures, and admission timeouts, never wake', async t => {
    const f = await localFixture(t, 'hilton');
    let wakes = 0;
    const wake = async () => { wakes++; return true; };
    const refused = surfaced(await failure(f.open({wake, connect: async () => { throw new ConnectorError('access-denied'); }})));
    assert.equal(refused.code, 'ACCESS_DENIED');
    f.hooks.event = async event => { if (event === 'admission') throw new ConnectorError('admission-timeout'); };
    assert.equal(surfaced(await failure(f.open({wake}))).code, 'HOTEL_BROWSER_ADMISSION_TIMEOUT');
    assert.equal(wakes, 0);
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

test('wake: the CLI-configured wake opens the extension wake page once per process, with one note', async t => {
    assert.equal(defaultExtensionWake(), undefined, 'no opener unless the CLI entry configures one');
    const opened: string[] = [], notes: string[] = [];
    configureExtensionWake({open: async url => { opened.push(url); }, note: line => notes.push(line)});
    t.after(() => configureExtensionWake({open: undefined, note: undefined}));
    const f = await localFixture(t, 'hilton');
    const fail = async () => { throw new ConnectorError('admission-timeout'); };
    // Two operations whose connect timed out (for example two sources of one compare) share the one wake.
    const errors = await Promise.all([failure(f.open({connect: fail})), failure(f.open({connect: fail}))]);
    for (const error of errors) assert.equal(surfaced(error).code, 'HOTEL_EXTENSION_NOT_STARTED');
    assert.deepEqual(opened, [`chrome-extension://${f.discovery.extensionId}/bridge-wakeup.html`]);
    assert.deepEqual(notes, [wakeNote]);
});
