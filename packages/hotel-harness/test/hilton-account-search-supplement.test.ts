// The reviewed compatibility supplement: an account document whose own configuration fits no
// profile (no SDK, no login/refusal/challenge evidence) gets one positive-only native guest proof on
// the registered bare search page in an owned secondary tab. Synthetic Hilton pages over the real
// primitives; nothing here is live evidence.
import assert from 'node:assert/strict';
import test, {type TestContext} from 'node:test';
import {ConnectorError} from '../src/connector/client.js';
import {pageSeams} from '../src/connector/page-budget.js';
import {HotelRecoveryPolicy} from '../src/connector/recovery.js';
import type {LocalHotelOperation} from '../src/connector/operation.js';
import {HotelError} from '../src/errors.js';
import {HiltonAccountDriver, hiltonHomeURL} from '../src/providers/hilton/connector-account.js';
import {pageClock, shortPages} from './fixtures/page-guard.js';
import type {ConnectorOperation as HiltonOperation} from '../src/providers/connector-observation.js';
import {cookie, FixtureOperation, guest, json, member, salt, type Scenario} from './fixtures/hilton-connector.js';

/** The account page's own-data configuration as the new account app publishes it: no supported profile. */
const unsupportedEnv = "window.__ENV={APP_NAME:'dx_guests2_app',APP_VER:'dx-guests2:1.0.0'}";
const accountPath = '/en/hilton-honors/guest/my-account/';
type Hook = (method: string, params: any, fixture: FixtureOperation) => void | Promise<void>;
/** The fixture operation with the account page's configuration replaced before each of its reads. */
function harness(t: TestContext, scenario: Scenario = {native: true}, options: {unsupported?: boolean; before?: Hook; after?: (method: string, params: any, value: any, fixture: FixtureOperation) => void} = {}) {
    const fixture = new FixtureOperation(scenario);
    t.after(() => fixture.close());
    const pageOf = (document: {id: string}) => (fixture as any).byDocument.get(document.id);
    const op: HiltonOperation = {
        call: (async (method: string, params: any, callOptions: any) => {
            if (options.unsupported !== false && method === 'sdk.read' && params.operation === 'hilton.configuration') {
                const page = pageOf(params.document);
                if (page?.win.location.pathname === accountPath) page.win.eval(unsupportedEnv);
            }
            await options.before?.(method, params, fixture);
            const value = await fixture.call(method as any, params, callOptions);
            options.after?.(method, params, value, fixture);
            return value;
        }) as HiltonOperation['call'],
        remaining: () => fixture.remaining(), get signal() { return fixture.signal; }, get deadline() { return fixture.deadline; }, reference: fixture.reference,
    };
    return {fixture, op, pageOf, driver: new HiltonAccountDriver({pause: async () => {}})};
}
/** The in-memory decision on the latest configuration sample (private diagnostics only). */
const decisionOf = (driver: HiltonAccountDriver) => driver.trace.configuration?.supplement;
const searchCreates = (fixture: FixtureOperation) => fixture.calls.filter(c => c.method === 'tab.create' && c.params.route === 'hilton.search');
const codeOf = (error: unknown) => (error as {code?: string})?.code;
/** The production recovery policy over the driver; saved and human recovery are counted, never run. */
async function recover(driver: HiltonAccountDriver, op: HiltonOperation) {
    const counts = {reservations: 0, saved: 0, human: 0};
    const local = Object.assign(Object.create(op), {
        purpose: 'authentication', snapshot: {source: 'hilton'},
        outsideLocks: (fn: (signal: AbortSignal, end: number) => unknown) => fn(op.signal, op.deadline),
        reserveAttempt: async () => { counts.reservations++; },
        waitForHuman: async () => { counts.human++; throw new Error('SYNTHETIC_HUMAN_STOP'); },
    }) as LocalHotelOperation;
    const policy = new HotelRecoveryPolicy(local, driver, {invoke: async () => { counts.saved++; throw new Error('SYNTHETIC_SAVED_STOP'); }, receipts: {} as never});
    const error = await policy.run(async () => 'work').then(() => undefined, (caught: unknown) => caught);
    return {counts, error};
}

test('an unsupported account configuration is proved once on the bare search page in a closed secondary tab', async t => {
    const {fixture, op, driver} = harness(t);
    const first = await driver.prove(op, salt);
    assert.equal(first.status, 'authenticated');
    assert.deepEqual(searchCreates(fixture).map(c => c.params.href), ['https://www.hilton.com/en/search/'], 'one bare search page, no stay');
    assert.equal(fixture.guestRequests.length, 1, 'the existing guest read, on the search page');
    assert.equal(fixture.closed.length, 1, 'the secondary tab is closed; the account tab is kept');
    assert.equal(fixture.budget.captures.size, 0, 'every capture of the proof is released');
    // A later proof (the final proof after the work) is supplemented again, once.
    assert.equal((await driver.prove(op, salt)).status, 'authenticated');
    assert.equal(searchCreates(fixture).length, 2);
    assert.equal(fixture.closed.length, 2);
    await driver.settle(op);
    assert.equal(fixture.closed.length, 3, 'settle closes the account tab');
});

test('the human phase\'s in-place proof of an unsupported account page opens or navigates no tab; the ordinary proof keeps its supplement', async t => {
    shortPages(t, 500);
    // Page time moves only with this driver's own poll pauses, so the pending polls reach the 500 ms
    // page end deterministically instead of spinning on the real clock.
    const clock = pageClock(t, Date.now()), {fixture, op} = harness(t);
    const driver = new HiltonAccountDriver({pause: async ms => { clock.advance(ms); }});
    // The human phase's owned sign-in tab, then the site (not the driver) lands it on the account page.
    const tab = await driver.humanTab(op);
    await fixture.call('tab.navigate', {tab, route: 'hilton.home', href: hiltonHomeURL} as never);
    const tabCalls = () => fixture.calls.filter(c => ['tab.create', 'tab.navigate', 'tab.close'].includes(c.method)).length, before = tabCalls();
    const result = await driver.manualProof(op, salt).then(value => value.status, (error: unknown) => error);
    // Human mode keeps its original pending outcome: the step ends at its own page end, never authenticated.
    assert.equal(codeOf(result), 'HOTEL_PAGE_TIMEOUT', String(result));
    assert.equal(tabCalls(), before, 'no tab created, navigated or closed by the in-place proof');
    assert.equal(searchCreates(fixture).length, 0, 'no supplementary search tab');
    assert.equal(fixture.guestRequests.length, 0, 'no guest read anywhere');
    assert.equal(fixture.budget.captures.size, 0, 'every read is released');
    assert.equal(decisionOf(driver), undefined, 'no supplement decision is recorded for the in-place proof');
    // The ordinary proof of the same unsupported page keeps its existing supplement: one secondary search tab.
    const ordinary = harness(t);
    assert.equal((await ordinary.driver.prove(ordinary.op, salt)).status, 'authenticated');
    assert.equal(searchCreates(ordinary.fixture).length, 1);
    assert.equal(ordinary.fixture.closed.length, 1, 'the secondary tab is closed');
});

test('a supported account configuration and an ordinary signed-out page never open the search page', async t => {
    const normal = harness(t, {native: true}, {unsupported: false});
    assert.equal((await normal.driver.prove(normal.op, salt)).status, 'authenticated');
    assert.equal(searchCreates(normal.fixture).length, 0);
    const signedOut = harness(t, {signedIn: false});
    assert.equal((await signedOut.driver.prove(signedOut.op, salt)).status, 'signed-out', 'the recognized signed-out policy is unchanged');
    assert.equal(searchCreates(signedOut.fixture).length, 0);
});

test('anonymous or signed-out search evidence keeps the original failure and never makes recovery eligible', async t => {
    // An anonymous visitor's token on the search page: no guest read, the original outcome stays.
    const anonymous = harness(t, {native: true}, {after: (method, params, value, fixture) => {
        if (method === 'tab.create' && params.route === 'hilton.search') (fixture as any).byDocument.get(value.document.id).win.document.cookie = cookie(guest, {webGuestTokenType: 'app'});
    }});
    const a = await recover(anonymous.driver, anonymous.op);
    assert.deepEqual(a.counts, {reservations: 0, saved: 0, human: 0});
    assert.equal(codeOf(a.error), 'SITE_CHANGED');
    assert.equal(anonymous.fixture.guestRequests.length, 0);
    assert.equal(searchCreates(anonymous.fixture).length, 1, 'a single attempt');
    assert.ok(anonymous.fixture.closed.length >= 1, 'the secondary tab is closed');
    // A 401 from the guest read on the search page is not a signed-out result here.
    const refused = harness(t, {native: true, onGuest: () => json({}, 401)});
    const r = await recover(refused.driver, refused.op);
    assert.deepEqual(r.counts, {reservations: 0, saved: 0, human: 0});
    assert.equal(codeOf(r.error), 'SITE_CHANGED');
    assert.equal(refused.fixture.guestRequests.length, 1);
    assert.equal(searchCreates(refused.fixture).length, 1);
    // Directly: the driver's own step keeps the original unsupported-configuration stage.
    const direct = harness(t, {native: true, onGuest: () => json({}, 401)});
    const kept = await direct.driver.prove(direct.op, salt).then(() => undefined, (error: unknown) => error);
    assert.equal((kept as HotelError).step, 'hilton-account-native-config-unsupported');
});

test('an identity contradiction or a replaced search document is never success', async t => {
    // The guest read answers for a different guest than the page's metadata: a recorded stop.
    const other = harness(t, {native: true, onGuest: () => ({data: {guest: {guestId: '999999999999', hhonors: {hhonorsNumber: member}}}})});
    const contradiction = await other.driver.prove(other.op, salt).then(() => undefined, (error: unknown) => error);
    assert.equal(codeOf(contradiction), 'SITE_CHANGED');
    assert.equal((contradiction as HotelError).step, 'hilton-account-native-response-invalid');
    assert.equal(other.fixture.closed.length, 1);
    // The search document is replaced after the guest read: continuity lost, the original outcome stays.
    const replaced = harness(t);
    replaced.fixture.replaced = 1;
    const lost = await replaced.driver.prove(replaced.op, salt).then(() => undefined, (error: unknown) => error);
    assert.equal(codeOf(lost), 'SITE_CHANGED');
    assert.equal((lost as HotelError).step, 'hilton-account-native-config-unsupported');
    assert.equal(replaced.fixture.closed.length, 1);
});

/** The acceptance cutoff: once armed (after a read's result), the page clock still passes the call's
 * own late-result check and reaches the page end at the very next check, the caller's clock check. */
function cutoff(t: TestContext): () => void {
    const real = pageSeams.clock;
    let phase: 'idle' | 'armed' | 'passed' | 'ended' = 'idle';
    pageSeams.clock = {wall: () => real.wall() + (phase === 'ended' ? 1e9 : 0), mono: () => {
        if (phase === 'armed') phase = 'passed';
        else if (phase === 'passed') phase = 'ended';
        return real.mono() + (phase === 'ended' ? 1e9 : 0);
    }};
    t.after(() => { pageSeams.clock = real; });
    return () => { if (phase === 'idle') phase = 'armed'; };
}
const refusal = (fixture: FixtureOperation, document: {id: string}) => (fixture as any).byDocument.get(document.id).win.document.body.insertAdjacentHTML('beforeend', '<h1>Access Denied</h1>');
const isMetadata = (method: string, params: any) => method === 'sdk.read' && params.operation === 'hilton.native-metadata';

test('a refusal on the account page read just before the page end stays the outcome', async t => {
    const arm = cutoff(t);
    let reads = 0;
    // The account page shows the refusal only by its own metadata read (the session read was clear).
    const {fixture, op, driver} = harness(t, {native: true}, {
        before: (method, params, f) => { if (isMetadata(method, params) && ++reads === 1) refusal(f, params.document); },
        after: (method, params) => { if (isMetadata(method, params) && reads === 1) arm(); },
    });
    const error = await driver.prove(op, salt).then(() => undefined, (caught: unknown) => caught);
    assert.equal(codeOf(error), 'ACCESS_DENIED', String(error));
    assert.equal(searchCreates(fixture).length, 0);
    assert.equal(fixture.budget.captures.size, 0, 'the inspection still releases what it read');
    assert.equal(decisionOf(driver)?.reason, 'account-refused');
});

test('a refusal on the search page read just before the page end stays the outcome and the tab is closed', async t => {
    const arm = cutoff(t);
    let reads = 0;
    const {fixture, op, driver} = harness(t, {native: true}, {
        after: (method, params, value, f) => {
            if (method === 'tab.create' && params.route === 'hilton.search') refusal(f, value.document);
            if (isMetadata(method, params) && ++reads === 2) arm();
        },
    });
    const error = await driver.prove(op, salt).then(() => undefined, (caught: unknown) => caught);
    assert.equal(codeOf(error), 'ACCESS_DENIED', String(error));
    assert.equal(searchCreates(fixture).length, 1);
    assert.equal(fixture.guestRequests.length, 0);
    assert.equal(fixture.closed.length, 1, 'the secondary tab is closed');
    assert.equal(fixture.budget.captures.size, 0);
});

// Readiness (observed 2026-12-13): the unsupported own-data configuration read on a document that is
// still only interactive waits on the same tab within the page step; only a complete document decides.
const isConfiguration = (method: string, params: any) => method === 'sdk.read' && params.operation === 'hilton.configuration';
const onAccount = (fixture: FixtureOperation, document: {id: string}) => (fixture as any).byDocument.get(document.id)?.win.location.pathname === accountPath;
const interactivePins = (fixture: FixtureOperation) => fixture.calls.filter(c => c.method === 'tab.wait' && c.params.ready === 'interactive').length;
/** Waiting is no recovery: the one account tab, never renavigated, and no credential submission. */
function sameTabOnly(fixture: FixtureOperation): void {
    assert.equal(fixture.calls.filter(c => c.method === 'tab.navigate').length, 0, 'no renavigation');
    assert.equal(fixture.calls.filter(c => c.method === 'tab.create' && c.params.route === 'hilton.home').length, 1, 'one account tab');
    assert.equal(fixture.calls.filter(c => String(c.method).startsWith('credentials')).length, 0, 'no credential submission');
}

test('an unsupported configuration on a still-interactive account document waits, then the complete document is supplemented', async t => {
    let accountReads = 0, pins = 0;
    const {fixture, op, driver} = harness(t, {native: true}, {
        before: (method, params, f) => { if (isConfiguration(method, params) && onAccount(f, params.document)) accountReads++; },
        after: (method, params, value) => { if (method === 'tab.wait' && params.ready === 'interactive' && ++pins === 1) value.ready = 'interactive'; },
    });
    assert.equal((await driver.prove(op, salt)).status, 'authenticated');
    assert.equal(accountReads, 2, 'one pending read while interactive, then the complete one');
    assert.equal(interactivePins(fixture), 2, 'one further poll of the same tab');
    assert.equal(searchCreates(fixture).length, 1, 'the existing supplement runs once, on the complete document');
    assert.equal(fixture.guestRequests.length, 1, 'only the supplement\'s guest read; none while waiting');
    assert.equal(fixture.budget.captures.size, 0);
    sameTabOnly(fixture);
});

test('an unsupported configuration on a complete account document is decided at once, as before', async t => {
    let accountReads = 0;
    const {fixture, op, driver} = harness(t, {native: true, onGuest: () => json({}, 401)}, {
        before: (method, params, f) => { if (isConfiguration(method, params) && onAccount(f, params.document)) accountReads++; },
    });
    const error = await driver.prove(op, salt).then(() => undefined, (caught: unknown) => caught);
    assert.equal(codeOf(error), 'SITE_CHANGED', String(error));
    assert.equal((error as HotelError).step, 'hilton-account-native-config-unsupported');
    assert.equal(accountReads, 1, 'no extra poll');
    assert.equal(interactivePins(fixture), 1);
    assert.equal(searchCreates(fixture).length, 1);
    sameTabOnly(fixture);
});

test('an account document that stays interactive with an unsupported configuration ends at the existing page end', async t => {
    const arm = cutoff(t);
    let accountReads = 0;
    const {fixture, op, driver} = harness(t, {native: true}, {
        before: (method, params, f) => { if (isConfiguration(method, params) && onAccount(f, params.document)) accountReads++; },
        after: (method, params, value) => {
            if (method === 'tab.wait' && params.ready === 'interactive') value.ready = 'interactive';
            if (isConfiguration(method, params) && accountReads === 3) arm();
        },
    });
    const error = await driver.prove(op, salt).then(() => undefined, (caught: unknown) => caught);
    assert.equal(codeOf(error), 'HOTEL_PAGE_TIMEOUT', String(error));
    assert.equal(accountReads, 3, 'every poll waited; none decided the unsupported case');
    assert.equal(searchCreates(fixture).length, 0, 'no supplement on an interactive document');
    assert.equal(fixture.guestRequests.length, 0, 'no guest read while waiting');
    assert.equal(fixture.budget.captures.size, 0, 'every read is still released');
    sameTabOnly(fixture);
    assert.equal(decisionOf(driver)?.reason, 'waiting', 'the last read was decided as still waiting');
});

test('a failed secondary-tab cleanup or a cancellation overrides an otherwise authenticated supplement', async t => {
    let closes = 0;
    const cleanup = harness(t, {native: true}, {before: method => { if (method === 'tab.close' && ++closes === 1) throw new ConnectorError('cleanup-unconfirmed'); }});
    const failed = await cleanup.driver.prove(cleanup.op, salt).then(() => undefined, (error: unknown) => error);
    assert.equal(codeOf(failed), 'cleanup-unconfirmed');
    assert.equal(cleanup.fixture.guestRequests.length, 1, 'the proof itself succeeded before the cleanup failed');
    assert.equal(decisionOf(cleanup.driver)?.reason, 'cleanup-failed');
    const cancelled = harness(t, {native: true}, {before: (method, params) => { if (method === 'tab.wait' && params.ready === 'complete') throw new ConnectorError('cancelled'); }});
    const stopped = await cancelled.driver.prove(cancelled.op, salt).then(() => undefined, (error: unknown) => error);
    assert.equal(codeOf(stopped), 'cancelled');
    assert.equal(cancelled.fixture.closed.length, 1, 'the secondary tab is still closed');
    assert.equal(cancelled.fixture.guestRequests.length, 0);
    assert.equal(decisionOf(cancelled.driver)?.reason, 'failed');
});

test('each compatibility case records its branch beside the unchanged outcome', async t => {
    const seven = {'sdk.present': 'false', 'page.refusal': 'false', 'reference-page.present': 'false', 'login-title.present': 'false',
        'page.signin-visible': 'false', 'page.password-visible': 'false', 'app-shell.present': 'false'};
    const outcomeOf = (h: ReturnType<typeof harness>) => h.driver.prove(h.op, salt).then(value => value.status, (error: unknown) => error as HotelError);
    // Success: the driver's own stage and the seven entry facts with the authenticated branch.
    const success = harness(t);
    assert.equal(await outcomeOf(success), 'authenticated');
    assert.equal(success.driver.trace.configuration?.sdkStage, 'sdk-missing');
    assert.deepEqual(success.driver.trace.configuration?.session, seven);
    assert.deepEqual(decisionOf(success.driver), {reason: 'authenticated'});
    // An anonymous visitor on the search page: the metadata branch; the original outcome stays.
    const anonymous = harness(t, {native: true}, {after: (method, params, value, fixture) => {
        if (method === 'tab.create' && params.route === 'hilton.search') (fixture as any).byDocument.get(value.document.id).win.document.cookie = cookie(guest, {webGuestTokenType: 'app'});
    }});
    const a = await outcomeOf(anonymous) as HotelError;
    assert.equal(a.code, 'SITE_CHANGED'); assert.equal(a.step, 'hilton-account-native-config-unsupported');
    assert.equal(decisionOf(anonymous.driver)?.reason, 'search-metadata');
    // A 401 guest answer: the guest-negative branch.
    const refused = harness(t, {native: true, onGuest: () => json({}, 401)});
    const r = await outcomeOf(refused) as HotelError;
    assert.equal(r.code, 'SITE_CHANGED'); assert.equal(r.step, 'hilton-account-native-config-unsupported');
    assert.equal(decisionOf(refused.driver)?.reason, 'guest-not-authenticated');
    // The search document replaced after the guest read: the continuity branch.
    const replaced = harness(t);
    replaced.fixture.replaced = 1;
    const c = await outcomeOf(replaced) as HotelError;
    assert.equal(c.code, 'SITE_CHANGED'); assert.equal(c.step, 'hilton-account-native-config-unsupported');
    assert.equal(decisionOf(replaced.driver)?.reason, 'guest-continuity');
    // A throw before the secondary tab (the account tab's state read): still finalized, as failed.
    let states = 0;
    const early = harness(t, {native: true}, {before: method => { if (method === 'tab.state' && ++states === 1) throw new ConnectorError('cancelled'); }});
    assert.equal(codeOf(await outcomeOf(early)), 'cancelled');
    assert.equal(searchCreates(early.fixture).length, 0);
    assert.equal(decisionOf(early.driver)?.reason, 'failed');
});
