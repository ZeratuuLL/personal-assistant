import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import test from 'node:test';
import {ConnectorError} from '../src/connector/client.js';
import {delay, HiltonAccountDriver} from '../src/providers/hilton/connector-account.js';
import type {HiltonOperation} from '../src/providers/hilton/connector-observation.js';
import {HotelError} from '../src/errors.js';
import {hiltonChrome, pendingHome, signedInSdk, signedOutSdk} from './fixtures/account-diagnostics.js';
import {FixtureOperation, guest, member, salt, type Scenario} from './fixtures/hilton-connector.js';

const digest = (value: string) => createHash('sha256').update(salt + '\0' + value).digest('hex');
const quick = {pause: async () => {}};
async function prove(scenario: Scenario, options: ConstructorParameters<typeof HiltonAccountDriver>[0] = quick) {
    const op = new FixtureOperation(scenario), driver = new HiltonAccountDriver(options);
    try { return {evidence: await driver.prove(op, salt), op, driver}; } finally { await driver.settle(op); op.close(); }
}

test('an SDK session proves a signed-in session; no member value or digest leaves the driver', async () => {
    const {evidence, op} = await prove({});
    assert.equal(evidence.status, 'authenticated');
    if (evidence.status !== 'authenticated') return;
    assert.deepEqual(Object.keys(evidence).sort(), ['capturedAt', 'owner', 'status']);
    assert.equal(JSON.stringify(evidence).includes(digest(member)), false);
    assert.deepEqual(evidence.owner, op.reference.owner);
    assert.deepEqual(op.calls.map(c => c.method).slice(0, 3), ['tab.create', 'tab.wait', 'sdk.read']);
    assert.equal(op.closed.length, 1, 'settle closes the owned tab');
});
test('without the SDK the native guest read proves the session, with the nested guest id cross-checked', async () => {
    const {evidence, op} = await prove({native: true});
    assert.equal(evidence.status, 'authenticated');
    if (evidence.status !== 'authenticated') return;
    assert.deepEqual(Object.keys(evidence).sort(), ['capturedAt', 'owner', 'status']);
    assert.equal(op.guestRequests.length, 1);
    assert.equal(op.guestRequests[0]!.variables.guestId, guest, 'the connector bound the cookie guest id');
    assert.ok(op.calls.some(c => c.method === 'sdk.read' && c.params.operation === 'hilton.native-metadata'));
});
test('a native response for a different guest id is rejected as an invalid response', async () => {
    await assert.rejects(prove({native: true, onGuest: request => ({data: {guest: {guestId: '999999999999', hhonors: {hhonorsNumber: member}}}})}), (error: unknown) => error instanceof HotelError && error.code === 'SITE_CHANGED' && error.step === 'hilton-account-native-response-invalid');
});
test('native session changed by the request is rejected', async () => {
    const change = (_request: unknown, page: {cookie: (value: string) => void}) => { page.cookie('webGuestMetadata=' + encodeURIComponent(JSON.stringify({guestId: '222222222222', webGuestTokenType: 'user', userRealm: 'guest'}))); return undefined; };
    await assert.rejects(prove({native: true, onGuest: change}), (error: unknown) => error instanceof HotelError && error.code === 'SITE_CHANGED' && error.step === 'hilton-account-native-session-changed');
});
test('an invalid member number is a stage, not an identity', async () => {
    const op = new FixtureOperation({}), driver = new HiltonAccountDriver(quick);
    const created = await op.call('tab.create', {route: 'hilton.home', href: 'https://www.hilton.com/en/hilton-honors/guest/my-account/', intentId: 'e'.repeat(32)});
    (op as any).byDocument.get(created.document!.id).win.eval("window.authClient={getIsLoggedIn:()=>true,guestInfoPromise:Promise.resolve({guest:{hhonors:{hhonorsNumber:'12'}}})}");
    (driver as any).tab = created.tab;
    (driver as any).human = true;
    await assert.rejects(driver.prove(op, salt), (error: unknown) => error instanceof HotelError && error.code === 'SITE_CHANGED' && error.step === 'hilton-account-member-identity-invalid');
    op.close();
});
test('each inspection releases every result it read: classification is the last consumer', async () => {
    const op = new FixtureOperation({native: true}), driver = new HiltonAccountDriver(quick);
    try {
        const evidence = await driver.prove(op, salt);
        assert.equal(evidence.status, 'authenticated');
        if (evidence.status !== 'authenticated') return;
        const reads = op.calls.filter(c => c.method === 'sdk.read' || c.method === 'fetch.read').length;
        const released = op.calls.filter(c => c.method === 'private.release').map(c => c.params.result);
        assert.equal(reads, 4, 'session, configuration, metadata and guest reads');
        assert.equal(released.length, reads);
        assert.deepEqual([...op.budget.captures.keys()], [], 'no capture stays in the ledger');
        await assert.rejects(op.call('private.prove', {result: released[0]}), (error: unknown) => error instanceof ConnectorError && error.code === 'ownership-mismatch');
    } finally { await driver.settle(op); op.close(); }
});
test('a release failure ends the proof instead of becoming another pending poll; cleanup failure remains visible even after an inspection failure', async () => {
    const failing = (scenario: Scenario, fail: (method: string, params: any) => string | undefined) => {
        const op = new FixtureOperation(scenario), call = op.call.bind(op);
        op.call = (async (method: any, params: any, options: any) => { const code = fail(method, params); if (code) { op.calls.push({method, params}); throw new ConnectorError(code as never); } return call(method, params, options); }) as typeof op.call;
        return op;
    };
    const release = failing({native: true, signedIn: false}, method => method === 'private.release' ? 'internal-error' : undefined);
    await assert.rejects(new HiltonAccountDriver(quick).prove(release, salt), (error: unknown) => error instanceof ConnectorError && error.code === 'internal-error');
    assert.equal(release.calls.filter(c => c.method === 'sdk.read' && c.params.operation === 'hilton.session').length, 1, 'no further poll');
    release.close();
    const both = failing({native: true}, (method, params) => method === 'private.release' ? 'internal-error' : method === 'fetch.read' && params.endpoint === 'hilton.guest' ? 'cancelled' : undefined);
    await assert.rejects(new HiltonAccountDriver(quick).prove(both, salt), (error: unknown) => error instanceof ConnectorError && error.code === 'internal-error');
    assert.equal(both.calls.filter(c => c.method === 'private.release').length, 3, 'every delivered capture gets a release attempt despite the failures');
    both.close();
});
test('the pending pause doubles from 150 ms to 1.5 s, resets for each proof and is clamped to the window end', async t => {
    // A fully controlled clock: only the requested pauses move time (real elapsed time never counts).
    let now = Date.now(); t.mock.method(Date, 'now', () => now);
    const c = {skip: (ms: number) => { now += ms; }}, pauses: number[][] = [[], []];
    const op = new FixtureOperation(pendingHome);
    let proof = 0;
    const driver = new HiltonAccountDriver({windowMs: 8000, pause: async ms => { pauses[proof]!.push(ms); c.skip(ms); }});
    try {
        for (; proof < 2; proof++) {
            const started = Date.now();
            assert.equal((await driver.prove(op, salt)).status, 'unavailable');
            assert.ok(Date.now() - started <= 8000, 'never waits past the window');
            await driver.settle(op);
        }
    } finally { op.close(); }
    for (const sequence of pauses) {
        assert.deepEqual(sequence.slice(0, 6), [150, 300, 600, 1200, 1500, 1500]);
        assert.ok(sequence.every(ms => ms > 0 && ms <= 1500));
        assert.equal(sequence.reduce((a, b) => a + b, 0) <= 8000, true);
    }
});
test('a signed-out SDK with visible sign-in evidence is signed out only after the stability samples', async () => {
    const {evidence, op} = await prove({signedIn: false});
    assert.deepEqual(evidence, {status: 'signed-out'});
    assert.equal(op.calls.filter(c => c.method === 'sdk.read').length, 3, 'one read plus the 1.5 s and 3 s resamples');
});
test('a refused page is a terminal access-denied error with its stage', async () => {
    await assert.rejects(prove({heading: 'Access Denied', native: true}), (error: unknown) => error instanceof HotelError && error.code === 'ACCESS_DENIED');
});
test('the human tab uses the login route and keeps a loaded login form', async () => {
    const op = new FixtureOperation({signedIn: false}), driver = new HiltonAccountDriver(quick);
    const first = await driver.humanTab(op);
    assert.equal(op.calls[0]!.method, 'tab.create');
    assert.equal(op.calls[0]!.params.route, 'hilton.login');
    const again = await driver.humanTab(op);
    assert.deepEqual(again, first);
    assert.equal(op.calls.filter(c => c.method === 'tab.navigate').length, 0);
    await driver.settle(op);
    op.close();
});

// ---- B1: Chrome-shaped documents under the composed executor and the real tab lifecycle ----
// Loading tabs with a committed interactive DOM, configuration arriving later, a complete DOM in a
// loading tab, same-URL replacement and a hidden foreign destination. Missing data stays unknown.
const short = {windowMs: 1500, documentCompleteMs: 1500, pause: (ms: number, signal: AbortSignal) => delay(Math.min(ms, 100), signal)};
const sdkReads = (calls: {method: string; params: any}[]) => calls.filter(c => c.method === 'sdk.read' && c.params.operation === 'hilton.session');
const outcome = (driver: HiltonAccountDriver, op: HiltonOperation) => driver.prove(op, salt).then(value => value.status, (error: unknown) => error);

test('a loading tab with a committed interactive DOM is proved in place', async t => {
    const h = await hiltonChrome(t, {held: () => true, onPage: win => win.eval(signedInSdk())});
    const driver = new HiltonAccountDriver(short);
    assert.equal(await outcome(driver, h.op), 'authenticated');
    assert.equal(h.chrome.tabs.get(h.tabId())!.status, 'loading', 'Chrome never reported complete');
    assert.equal(sdkReads(h.calls).length, 1);
    assert.equal(driver.trace.document, 'interactive');
});
test('an SDK that arrives later on the same Chrome document is proved on that document', async t => {
    const h = await hiltonChrome(t, {held: () => true, onPage: win => setTimeout(() => { try { win.eval(signedInSdk()); } catch { /* closed */ } }, 400)});
    const driver = new HiltonAccountDriver({...short, windowMs: 5000});
    assert.equal(await outcome(driver, h.op), 'authenticated');
    const documents = new Set(sdkReads(h.calls).map(c => c.params.document.id));
    assert.equal(documents.size, 1, 'one Chrome document, one handle');
    assert.ok(sdkReads(h.calls).length > 1, 'pending reads before the SDK arrived');
    assert.equal(h.calls.some(c => c.method === 'tab.navigate'), false);
});
test('a complete DOM in a tab Chrome still reports loading is never read: the wait is a bounded timeout', async t => {
    const h = await hiltonChrome(t, {held: () => true, onPage: (win, _url, id) => { win.eval(signedInSdk()); h.chrome.setReady(id, 'complete'); }});
    h.state.deadline = Date.now() + 1500;
    const driver = new HiltonAccountDriver(short);
    const error = await outcome(driver, h.op);
    assert.ok(error instanceof ConnectorError && error.code === 'timeout', String(error));
    assert.equal(sdkReads(h.calls).length, 0);
    assert.equal(driver.trace.step('timeout'), 'hilton-account-initial-tab-ready-at-tab-wait-code-timeout-document-none');
});
test('a same-URL replacement gets a new handle; the old one is refused and the proof uses the new document', async t => {
    let pages = 0;
    const h = await hiltonChrome(t, {held: () => true, onPage: win => { if (++pages > 1) win.eval(signedInSdk()); }});
    let old: any;
    const op: HiltonOperation = {...h.op, deadline: h.op.deadline, call: (async (method: string, params: any) => {
        const result = await h.op.call(method as any, params);
        if (method === 'sdk.read' && !old) { old = params.document; const id = h.tabId(); h.chrome.replaceDocument(id); setTimeout(() => h.chrome.setReady(id, 'interactive'), 50); }
        return result;
    }) as HiltonOperation['call']};
    const driver = new HiltonAccountDriver({...short, windowMs: 5000});
    assert.equal(await outcome(driver, op), 'authenticated');
    const reads = sdkReads(h.calls).map(c => c.params.document.id);
    assert.ok(new Set(reads).size >= 2 && reads.at(-1) !== old.id, 'the proof read the replacement document');
    await assert.rejects(h.op.call('sdk.read', {document: old, operation: 'hilton.session', salt}), (error: unknown) => error instanceof ConnectorError);
});
test('a hidden foreign destination: the outgoing document is read until commit, then refused; the ownership refusal is terminal', async t => {
    const h = await hiltonChrome(t, {});
    let old: any, executedAtCommit = -1;
    const op: HiltonOperation = {...h.op, deadline: h.op.deadline, call: (async (method: string, params: any) => {
        const result = await h.op.call(method as any, params);
        if (method === 'sdk.read' && !old) {
            old = params.document; const id = h.tabId();
            h.chrome.navigatePending(id, 'https://foreign.example/');
            assert.equal((await h.chrome.api.tabs.get(id)).pendingUrl, undefined, 'the destination is hidden');
            assert.equal(h.chrome.documents.get(id)!.dom.window.location.href, h.home, 'the outgoing DOM stays current');
            setTimeout(() => { executedAtCommit = h.chrome.executed.length; h.chrome.commit(id); }, 300);
        }
        return result;
    }) as HiltonOperation['call']};
    const driver = new HiltonAccountDriver(short);
    // The owned tab committed a foreign page: the connector's ownership refusal ends the proof, never signed-out or authenticated.
    const error = await outcome(driver, op);
    assert.ok(error instanceof ConnectorError && error.code === 'ownership-mismatch', String(error));
    assert.ok(executedAtCommit >= 0);
    assert.equal(h.chrome.executed.slice(executedAtCommit).some(record => /hilton\.session/.test(JSON.stringify(record.args))), false, 'no account read on the foreign document');
    await assert.rejects(h.op.call('sdk.read', {document: old, operation: 'hilton.session', salt}), (error: unknown) => error instanceof ConnectorError);
    assert.match(driver.trace.step('ownership-mismatch')!, /^hilton-account-initial-[a-z-]+-code-ownership-mismatch/);
});
test('genuine positive and negative SDK outcomes are retained; an unfinished or empty page stays unknown', async t => {
    const prove = async (options: Parameters<typeof hiltonChrome>[1]) => { const h = await hiltonChrome(t, options); const driver = new HiltonAccountDriver(short); return {status: await outcome(driver, h.op), driver}; };
    assert.equal((await prove({onPage: win => win.eval(signedInSdk())})).status, 'authenticated');
    // A negative needs the full 1.5 s and 3 s stabilization delays inside the proof window.
    const long = async (options: Parameters<typeof hiltonChrome>[1]) => outcome(new HiltonAccountDriver({...short, windowMs: 10000}), (await hiltonChrome(t, options)).op);
    assert.equal(await long({onPage: win => win.eval(signedOutSdk)}), 'signed-out');
    assert.equal((await prove({onPage: win => win.eval(signedOutSdk)})).status, 'unavailable', 'a 1.5 s window cannot hold the stabilization delays');
    let chrome: Awaited<ReturnType<typeof hiltonChrome>>['chrome'] | undefined;
    const finishing = await hiltonChrome(t, {held: () => true, onPage: (win, _url, id) => { win.eval(signedOutSdk); setTimeout(() => chrome?.finishLoading(id), 300); }});
    chrome = finishing.chrome;
    assert.equal(await outcome(new HiltonAccountDriver({...short, windowMs: 5000}), finishing.op), 'signed-out', 'signed out once the same document completes');
    const loading = await prove({held: () => true, onPage: win => win.eval(signedOutSdk)});
    assert.equal(loading.status, 'unavailable');
    assert.match(loading.driver.trace.step()!, /^hilton-account-initial-expired-stage-sdk-false-document-incomplete-document-interactive-polls-\d+$/);
    // Deterministic window end: the injected pause outlasts the whole window, so the single inspection (all bounded
    // calls) completes long before the end and the window always ends inside the pause, never inside a bounded call.
    const emptyDriver = new HiltonAccountDriver({...short, windowMs: 3000, documentCompleteMs: 3000, pause: (_ms, signal) => delay(3200, signal)});
    const empty = await outcome(emptyDriver, (await hiltonChrome(t, {})).op);
    assert.equal(empty, 'unavailable');
    assert.match(emptyDriver.trace.step()!, /^hilton-account-initial-expired-stage-native-config-pending-document-complete-polls-1$/);
});
test('a cached sign-in tab that is still loading is not a credential document until Chrome reports it complete', async t => {
    const form = '<script id="__NEXT_DATA__" type="application/json">{}</script><form><input type="text" name="username"><input type="password" name="password"><button type="submit">Sign In</button></form>';
    const h = await hiltonChrome(t, {held: url => url.startsWith('https://www.hilton.com/en/hilton-honors/login/'), login: form});
    const created = await h.op.call('tab.create', {route: 'hilton.login', href: h.login, intentId: 'e'.repeat(32)});
    const id = h.tabId();
    const driver = new HiltonAccountDriver({...short, loginFormMs: 5000});
    h.state.deadline = Date.now() + 800;
    await assert.rejects(driver.credentialDocument(h.op, async () => created.tab), (error: unknown) => error instanceof ConnectorError && error.code === 'timeout');
    assert.equal((h.chrome.documents.get(id)!.dom.window.document.querySelector('input[type=password]') as HTMLInputElement).value, '', 'nothing filled');
    h.state.deadline = Date.now() + 20000;
    h.chrome.finishLoading(id);
    const document = await driver.credentialDocument(h.op, async () => created.tab);
    assert.equal(document.kind, 'document');
});
