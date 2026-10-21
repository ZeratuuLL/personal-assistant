// B1: Hilton account failures keep a validated, value-free step through the ordinary account
// and layered entrypoints (`points` stands for every layered read: one operation, proof, work, proof). Labels never change a proof, a call or an error code.
import assert from 'node:assert/strict';
import test, {type TestContext} from 'node:test';
import {errorCodes, methods} from '../../browser-extension/src/hotel/connector/contract.js';
import {hotelAccountStages} from '../../browser-extension/src/hotel/protocol.js';
import {ConnectorError} from '../src/connector/client.js';
import {HotelError} from '../src/errors.js';
import {hiltonAccount, hiltonMethods} from '../src/providers/hilton/account.js';
import {HiltonAccountDriver} from '../src/providers/hilton/connector-account.js';
import {verifyAccount} from '../src/providers/connector-run.js';
import {hiltonLayers} from '../src/providers/hilton/layers.js';
import {HiltonAccountTrace, hiltonAccountErrorDisplay, hiltonAccountPhases, hiltonDocumentClasses, labelHiltonAccountError} from '../src/providers/hilton/account-errors.js';
import {clock, hiltonEntry, hiltonQuery, pendingHome} from './fixtures/account-diagnostics.js';
import {shortPages} from './fixtures/page-guard.js';
import {pageStepLines} from '../src/connector/page-budget.js';
import type {Scenario} from './fixtures/hilton-connector.js';

const prefix = 'hilton-account-';
test('the display accepts every phase and every closed suffix and nothing else', () => {
    for (const phase of hiltonAccountPhases) {
        assert.deepEqual(hiltonAccountErrorDisplay(prefix + phase), ['Stage: ' + phase]);
        assert.deepEqual(hiltonAccountErrorDisplay(prefix + phase + '-at-tab-wait-code-timeout-stage-sdk-false-document-incomplete-document-interactive-polls-99'),
            ['Stage: ' + phase, 'Method: tab.wait', 'Error: timeout', 'Account stage: sdk-false-document-incomplete', 'Document: interactive', 'Polls: 99']);
    }
    for (const method of Object.keys(methods)) assert.deepEqual(hiltonAccountErrorDisplay(prefix + 'initial-session-read-at-' + method.replace('.', '-')), ['Stage: initial-session-read', 'Method: ' + method]);
    for (const code of errorCodes) assert.deepEqual(hiltonAccountErrorDisplay(prefix + 'cleanup-code-' + code), ['Stage: cleanup', 'Error: ' + code]);
    // Every account stage and document class decomposes one way only.
    for (const stage of hotelAccountStages) for (const document of hiltonDocumentClasses)
        assert.deepEqual(hiltonAccountErrorDisplay(prefix + 'final-expired-stage-' + stage + '-document-' + document), ['Stage: final-expired', 'Account stage: ' + stage, 'Document: ' + document]);
    for (const kind of ['initial', 'reproof', 'final']) assert.deepEqual(hiltonAccountErrorDisplay(prefix + kind + '-expired-polls-3'), ['Stage: ' + kind + '-expired', 'Polls: 3']);
    const tampered = [undefined, '', 'hilton-account', prefix, prefix + 'unknown', prefix + 'sdk-missing', prefix + 'initial-expired-secret', prefix + 'initial-expired-polls-100', prefix + 'initial-expired-polls-0',
        prefix + 'initial-expired-polls-876543219876', prefix + 'initial-expired-code-timeout-at-tab-wait', prefix + 'initial-expired\nInjected: x', prefix + 'initial-expired x', prefix + 'initial-expired\u0000',
        prefix + 'initial-expired-at-secret-method', prefix + 'initial-expired-code-https://www.hilton.com/en/?token=1', prefix + 'initial-expired-stage-876543219876', prefix + 'initial-expired-document-https:',
        prefix + 'initial-expired-code-timeout-Tampa', 'x' + prefix + 'initial-expired', prefix + 'x'.repeat(1000), 'https://www.hilton.com/en/hilton-honors/guest/my-account/?member=876543219876'];
    for (const step of tampered) assert.deepEqual(hiltonAccountErrorDisplay(step), [], String(step));
});

test('labelling keeps foreign steps, relabels driver steps and connector codes, and collapses malformed or tampered steps', () => {
    const trace = new HiltonAccountTrace();
    const early = new HotelError('PROFILE_BUSY');
    assert.equal(labelHiltonAccountError(early, trace), early, 'nothing ran yet');
    assert.equal(labelHiltonAccountError(new HotelError('SESSION_UNKNOWN'), undefined) instanceof HotelError, true);
    trace.beginProof(); trace.enter('session-read'); trace.call('sdk.read'); trace.failed(new ConnectorError('network-error'));
    for (const foreign of ['hilton-pricing-hotel-1-reads-3-at-fetch-rooms-code-network-error', 'hilton-catalog-response-received', 'credential-document']) {
        const error = new HotelError('SITE_CHANGED', foreign);
        assert.equal(labelHiltonAccountError(error, trace), error, foreign);
    }
    const driver = labelHiltonAccountError(new HotelError('NETWORK_ERROR', 'hilton-account-native-request-failed'), trace) as HotelError;
    assert.equal(driver.code, 'NETWORK_ERROR');
    assert.equal(driver.step, 'hilton-account-initial-session-read-at-sdk-read-code-network-error-stage-native-request-failed');
    const bare = labelHiltonAccountError(new HotelError('ACCESS_DENIED', 'hilton-account'), trace) as HotelError;
    assert.equal(bare.step, 'hilton-account-initial-session-read-at-sdk-read-code-network-error');
    const code = labelHiltonAccountError(new HotelError('LOGIN_CANCELLED', 'cancelled'), trace) as HotelError;
    assert.equal(code.step, 'hilton-account-initial-session-read-at-sdk-read-code-cancelled');
    const timeout = labelHiltonAccountError(new HotelError('HOTEL_SEARCH_TIMEOUT'), trace) as HotelError;
    assert.equal(timeout.code, 'HOTEL_SEARCH_TIMEOUT'); assert.equal(timeout.step, 'hilton-account-initial-session-read-at-sdk-read-code-timeout');
    const valid = new HotelError('SESSION_UNKNOWN', 'hilton-account-initial-expired-stage-sdk-pending');
    assert.equal(labelHiltonAccountError(valid, trace), valid);
    for (const step of ['hilton-account-initial-expired\n-canary@example.invalid', 'hilton-account-member-876543219876', 'hilton-account-' + 'x'.repeat(2000)]) {
        const collapsed = labelHiltonAccountError(new HotelError('SESSION_UNKNOWN', step), trace) as HotelError;
        assert.equal(collapsed.code, 'SESSION_UNKNOWN'); assert.equal(collapsed.step, undefined, step);
    }
    // Tampered trace fields collapse to no step; unlisted values never enter one.
    trace.inspected('876543219876' as never); trace.failed({code: 'https://www.hilton.com/'});
    assert.equal(trace.stage, undefined);
    (trace as unknown as {phase: string}).phase = 'initial-expired\n-canary';
    assert.equal(trace.step('timeout'), undefined);
    assert.equal((labelHiltonAccountError(new HotelError('LOGIN_TIMEOUT'), trace) as HotelError).step, undefined);
    // A throwing trace leaves the error unchanged.
    const broken = Object.assign(new HiltonAccountTrace(), {step: () => { throw new Error('TRACE_CANARY'); }});
    const kept = new HotelError('SESSION_UNKNOWN');
    assert.equal(labelHiltonAccountError(kept, broken), kept);
});

/** Each inspection ends with its document sample; moving the clock there ends the 20 s page step.
 * Page-side capture times keep the real clock, so a run that must authenticate resets it first. */
const expireEach = (t: TestContext) => { const c = clock(t); return Object.assign((method: string) => { if (method === 'tab.state') c.skip(25000); }, {reset: c.reset}); };

test('account check: a pending proof that reaches its page end is a page timeout: no human layer, password or marker change', async t => {
    const h = await hiltonEntry(t, {...pendingHome}, expireEach(t));
    const before = await h.attempt(), notices: string[] = [];
    const error = await hiltonAccount.connect('transport', 'check', {sessions: h.f.sessions, onHumanLogin: message => notices.push(message), connector: h.connector}).then(() => undefined, caught => caught as HotelError);
    assert.equal(error?.code, 'HOTEL_PAGE_TIMEOUT');
    assert.equal(error!.step, 'page-initial-proof-usable-timeout');
    assert.deepEqual(pageStepLines(error!.step), ['Page: initial-proof', 'Page phase: usable']);
    assert.equal(notices.length, 0, 'no human prompt');
    assert.equal(h.pages.calls.filter(call => call.method === 'human.wait').length, 0, 'pending or timeout never selects the human layer');
    assert.equal(h.sent.calls.invoked, 0, 'no password dispatch');
    assert.deepEqual(await h.attempt(), before, 'marker bytes unchanged');
});

test('search: an initial proof that reaches its page end never escalates', async t => {
    const h = await hiltonEntry(t, {...pendingHome}, expireEach(t));
    const before = await h.attempt();
    await assert.rejects(hiltonLayers.points({profile: hiltonQuery.profile}, {connector: h.connector}), (error: unknown) => error instanceof HotelError && error.code === 'HOTEL_PAGE_TIMEOUT' && error.step === 'page-initial-proof-usable-timeout');
    assert.equal(h.pages.calls.filter(call => call.method === 'human.wait').length, 0);
    assert.equal(h.pages.catalogRequests.length + h.pages.requests.length, 0);
    assert.equal(h.client.stats.admissions, 1, 'a page timeout is no escalation');
    assert.equal(h.sent.calls.invoked, 0);
    assert.deepEqual(await h.attempt(), before);
});

test('a final proof that reaches its page end is labelled final and never initiates recovery', async t => {
    const scenario: Scenario = {};
    let homes = 0, skip: ((method: string) => void) | undefined;
    const c = clock(t);
    const h = await hiltonEntry(t, scenario, (method, params) => {
        // Homes: the initial proof, the points page, then the final proof.
        if (method === 'tab.create' && params.route === 'hilton.home' && ++homes === 3) { Object.assign(scenario, pendingHome); skip = name => { if (name === 'tab.state') c.skip(25000); }; }
        skip?.(method);
    });
    await assert.rejects(hiltonLayers.points({profile: hiltonQuery.profile}, {connector: h.connector}), (error: unknown) => error instanceof HotelError && error.code === 'HOTEL_PAGE_TIMEOUT' && error.step === 'page-final-proof-usable-timeout');
    assert.ok(h.pages.calls.some(call => call.method === 'dom.read'), 'the work ran between the proofs');
    assert.equal(h.client.stats.admissions, 1); assert.equal(h.sent.calls.invoked, 0);
    assert.equal(h.pages.calls.some(call => call.method === 'human.wait'), false);
});

test('the fresh proof after a human sign-in is its own post-human page step', async t => {
    // Signed out with no enrolled credential: the saved layer hands over to the human layer.
    const scenario: Scenario = {signedIn: false}, c = clock(t);
    let skip = false;
    const h = await hiltonEntry(t, scenario, method => { if (skip && method === 'tab.state') c.skip(25000); });
    let shown = 0;
    h.pages.onHuman = async () => { shown++; Object.assign(scenario, pendingHome); skip = true; };
    const error = await hiltonAccount.connect('transport', 'login', {sessions: h.f.sessions, onHumanLogin: () => undefined, connector: h.connector}).then(() => undefined, caught => caught as HotelError);
    assert.equal(shown, 1);
    assert.equal(h.sent.calls.invoked, 1, 'the one saved attempt found no enrolled credential');
    assert.equal(error?.code, 'HOTEL_PAGE_TIMEOUT');
    assert.equal(error!.step, 'page-post-human-usable-timeout');
});

test('a timeout keeps the method in flight; a cancellation keeps its code', async t => {
    // A readiness wait that times out with time left is only pending; an effect's timeout is terminal.
    const failing = (code: 'timeout' | 'cancelled', at = code === 'timeout' ? 'tab.create' : 'tab.wait') => async (method: string) => { if (method === at) throw new ConnectorError(code); };
    const account = await hiltonEntry(t, {}, failing('timeout'));
    const error = await hiltonAccount.connect('transport', 'check', {sessions: account.f.sessions, connector: account.connector}).then(() => undefined, caught => caught as HotelError);
    assert.equal(error?.code, 'LOGIN_TIMEOUT');
    assert.match(error!.step!, /^hilton-account-initial-tab-create-at-tab-create-code-timeout$/);
    const search = await hiltonEntry(t, {}, failing('timeout'));
    await assert.rejects(hiltonLayers.points({profile: hiltonQuery.profile}, {connector: search.connector}), (caught: unknown) => caught instanceof HotelError && caught.code === 'HOTEL_SEARCH_TIMEOUT' && /^hilton-account-initial-tab-create-at-tab-create-code-timeout/.test(caught.step!));
    const cancelled = await hiltonEntry(t, {}, failing('cancelled'));
    await assert.rejects(hiltonLayers.points({profile: hiltonQuery.profile}, {connector: cancelled.connector}), (caught: unknown) => caught instanceof HotelError && caught.code === 'LOGIN_CANCELLED' && /^hilton-account-initial-tab-ready-at-tab-wait-code-cancelled/.test(caught.step!));
});

test('a terminal driver step keeps its stage and gains the proof phase', async t => {
    const h = await hiltonEntry(t, {native: true, onGuest: () => ({data: {guest: {guestId: '999999999999', hhonors: {hhonorsNumber: '876543219876'}}}})});
    const error = await hiltonLayers.points({profile: hiltonQuery.profile}, {connector: h.connector}).then(() => undefined, caught => caught as HotelError);
    assert.equal(error?.code, 'SITE_CHANGED');
    assert.equal(error!.step, 'hilton-account-initial-native-read-stage-native-response-invalid-document-complete-polls-1');
});

/** The method sequence the page model saw. */
const sequence = (calls: {method: string; params: any}[]) => calls.map(call => call.method + (call.params?.operation ? ':' + call.params.operation : call.params?.endpoint ? ':' + call.params.endpoint : ''));
test('labels change no call, no result and no error code, and a throwing trace changes nothing either', async t => {
    const run = async (scenario: Scenario, action: 'check' | 'search') => {
        const expire = scenario === pendingHome ? expireEach(t) : undefined;
        const h = await hiltonEntry(t, {...scenario}, expire);
        const outcome = action === 'check' ? await hiltonAccount.connect('transport', 'check', {sessions: h.f.sessions, connector: h.connector}).then(value => value, (error: HotelError) => error.code)
            : await hiltonLayers.points({profile: hiltonQuery.profile}, {connector: h.connector}).then(value => value.balance, (error: HotelError) => error.code);
        expire?.reset();
        return {outcome, calls: sequence(h.pages.calls), invoked: h.sent.calls.invoked, markers: await h.attempt()};
    };
    const cases: [Scenario, 'check' | 'search'][] = [[{}, 'check'], [{}, 'search'], [pendingHome, 'check'], [pendingHome, 'search']];
    const normal = [];
    for (const [scenario, action] of cases) normal.push(await run(scenario, action));
    const methodsOf = (prototype: object) => Object.getOwnPropertyNames(prototype).filter(name => name !== 'constructor' && name !== 'step');
    for (const name of methodsOf(HiltonAccountTrace.prototype)) t.mock.method(HiltonAccountTrace.prototype as any, name, () => { throw new Error('TRACE_CANARY'); });
    for (const [index, [scenario, action]] of cases.entries()) {
        const broken = await run(scenario, action);
        assert.deepEqual(broken, normal[index], JSON.stringify(cases[index]));
        assert.equal(broken.invoked, 0);
    }
    assert.deepEqual(normal.map(value => value.outcome), ['Hilton profile transport: session verified; owned tabs closed.', '1,000 points', 'HOTEL_PAGE_TIMEOUT', 'HOTEL_PAGE_TIMEOUT']);
});

test('a pending proof that polls past the 64-capture budget releases each inspection and ends at its page end', async t => {
    // Discovery B1-1: pending reads used to stay captured until the budget refused every read.
    // Each inspection now releases what it read, so the step ends at its own page end. A test-only
    // longer page step gives the polls room.
    shortPages(t, 45000);
    const c = clock(t);
    const h = await hiltonEntry(t, {...pendingHome});
    let driver: HiltonAccountDriver | undefined, reads = 0, peak = 0;
    const call = h.pages.call.bind(h.pages);
    h.pages.call = (async (method: any, params: any, options: any) => {
        if (method === 'sdk.read' || method === 'fetch.read') reads++;
        const result = await call(method, params, options);
        peak = Math.max(peak, h.pages.budget.captures.size);
        return result;
    }) as typeof h.pages.call;
    const error = await verifyAccount({source: 'hilton', profile: 'transport', action: 'check', methods: hiltonMethods, signal: new AbortController().signal, seams: h.connector,
        driver: () => driver = new HiltonAccountDriver({pause: async ms => { c.skip(ms); }})}).then(() => undefined, caught => labelHiltonAccountError(caught, driver?.trace) as HotelError);
    assert.equal(error?.code, 'HOTEL_PAGE_TIMEOUT');
    assert.equal(error!.step, 'page-initial-proof-usable-timeout');
    // The expired label keeps the last stage. Whether it also names a read is timing-dependent: a read
    // whose pre-call revalidation carries the clock past the page end is refused at its dispatch point
    // (`timeout`), and the trace keeps that method and code in the expiry. The outcome above is the same.
    assert.match(driver!.trace.step()!, /^hilton-account-initial-expired(?:-at-sdk-read-code-timeout)?-stage-sdk-missing(?:-app-shell)?-document-complete-polls-\d+$/, 'the driver trace keeps the last stage');
    assert.ok(reads > 64, `${reads} reads`);
    assert.ok(peak <= 3, `at most one inspection's captures were held (${peak})`);
    assert.equal(h.pages.budget.captures.size, 0);
    assert.equal(h.sent.calls.invoked, 0);
});

test('both entrypoints require private.release: an older connector is update-required, never a fallback', async t => {
    for (const entry of ['check', 'search'] as const) {
        const h = await hiltonEntry(t, {});
        await h.f.writeDiscovery({...h.f.discovery, connector: {...h.f.discovery.connector, capabilities: h.f.discovery.connector.capabilities.filter(c => c !== methods['private.release'].capability)}});
        const run = entry === 'check' ? hiltonAccount.connect('transport', 'check', {sessions: h.f.sessions, connector: h.connector}) : hiltonLayers.points({profile: hiltonQuery.profile}, {connector: h.connector});
        const error = await run.then(() => undefined, caught => caught);
        assert.ok(error instanceof HotelError || error instanceof ConnectorError, String(error));
        assert.match(String((error as {code?: string}).code), /UPDATE_REQUIRED|update-required/, entry);
        assert.equal(h.client.stats.admissions, 0, 'no operation opened'); assert.equal(h.pages.calls.length, 0);
    }
});
