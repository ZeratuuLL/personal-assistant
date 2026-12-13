// Adapted from the accepted production change 10088844: a Hilton hotel search proves its session on
// that query's registered search page; every other command keeps the account (home) page. Synthetic
// page models only; nothing here is live evidence.
import test from 'node:test';
import assert from 'node:assert/strict';
import {HiltonAccountDriver} from '../src/providers/hilton/connector-account.js';
import {hiltonLayers, hiltonMethods} from '../src/providers/hilton/layers.js';
import {hiltonSearchURL} from '../src/providers/hilton/requests.js';
import {runWork} from '../src/providers/connector-run.js';
import {HotelError} from '../src/errors.js';
import {ConnectorError} from '../src/connector/client.js';
import {hiltonEntry, hiltonChrome, signedInSdk} from './fixtures/account-diagnostics.js';
import {salt, member} from './fixtures/hilton-connector.js';

const query = {destination: 'Miami, FL', checkIn: '2099-11-23', checkOut: '2099-11-26', adults: 2, currency: 'USD', payments: ['cash' as const]};
const href = hiltonSearchURL(query);

test('search native initial and final proofs use the query route with unchanged deadline and captures', async t => {
    const h = await hiltonEntry(t, {native: true}), before = await h.attempt(), deadlines: number[] = [];
    const driver = new HiltonAccountDriver({searchProofHref: href}), prove = driver.prove.bind(driver);
    driver.prove = async (op, salt) => { deadlines.push(op.deadline); return prove(op, salt); };
    assert.equal(await runWork({source: 'hilton', profile: 'transport', methods: hiltonMethods, driver, seams: h.connector}, async () => 'verified'), 'verified');
    assert.equal(h.client.stats.admissions, 1); assert.equal(h.sent.calls.invoked, 0);
    assert.equal(deadlines.length, 2); assert.equal(deadlines[0], deadlines[1]);
    assert.equal(h.pages.guestRequests.length, 2); assert.equal(h.pages.budget.captures.size, 0); assert.equal(h.pages.closed.length, 2);
    assert.deepEqual(await h.attempt(), before);
    const transitions = h.pages.calls.filter(call => call.method === 'tab.create' || call.method === 'tab.navigate');
    assert.equal(transitions.length, 2);
    for (const call of transitions) assert.deepEqual({route: call.params.route, href: call.params.href}, {route: 'hilton.search', href});
});

test('post-human SDK proof stays on its login/redirect page; ordinary fresh proof then uses search', async t => {
    const h = await hiltonChrome(t, {onPage: win => win.eval(signedInSdk())}), driver = new HiltonAccountDriver({searchProofHref: href});
    await driver.humanTab(h.op);
    (driver as any).humanNativeChecks = 1; (driver as any).nativeDocuments.add('prior-document');
    assert.equal((await driver.prove(h.op, salt)).status, 'authenticated');
    assert.equal(h.calls.filter(call => call.method === 'tab.navigate').length, 0, 'no forced navigation after human wait');
    assert.equal(h.calls[0]!.params.route, 'hilton.login');
    assert.equal((driver as any).humanNativeChecks, 1); assert.ok((driver as any).nativeDocuments.has('prior-document'));
    assert.equal((await driver.prove(h.op, salt)).status, 'authenticated');
    const navigation = h.calls.filter(call => call.method === 'tab.navigate');
    assert.equal(navigation.length, 1); assert.equal(navigation[0]!.params.route, 'hilton.search'); assert.equal(navigation[0]!.params.href, href);
});

for (const state of ['signed-out', 'challenge', 'thrown-challenge'] as const) test(`search route preserves ordinary ${state} escalation and human recovery`, async t => {
    const h = await hiltonEntry(t, {}, method => { if (method === 'human.wait') throw new ConnectorError('cancelled'); });
    let notices = 0, proofs = 0;
    t.mock.method(HiltonAccountDriver.prototype as any, 'inspect', async (_op: unknown, _salt: unknown, outcomes: any) => {
        proofs++; if (state === 'thrown-challenge') throw new HotelError('VERIFICATION_REQUIRED');
        const value = {state};
        if (state === 'challenge') outcomes.observe(value); else outcomes.confirm(value);
        return value;
    });
    await assert.rejects(runWork({source: 'hilton', profile: 'transport', methods: hiltonMethods,
        driver: () => new HiltonAccountDriver({searchProofHref: href}), seams: h.connector, onHumanLogin: () => { notices++; }}, async () => assert.fail('no authenticated proof')),
        (error: unknown) => error instanceof HotelError && error.code === 'LOGIN_CANCELLED');
    assert.equal(h.client.stats.admissions, 2, 'shared search escalates once to authentication');
    assert.ok(proofs >= 2); assert.equal(notices, 1);
    assert.equal(h.sent.calls.invoked, state === 'signed-out' ? 1 : 0, 'challenge still vetoes saved credentials');
});

test('registered search chooses search proof; other entrypoints retain home and native identity checks', async t => {
    const scenario = {native: true, onGuest: () => ({data: {guest: {guestId: '999999999999', hhonors: {hhonorsNumber: member}}}})};
    const search = await hiltonEntry(t, scenario);
    await assert.rejects(hiltonLayers.search({profile: 'transport', query, payments: ['cash']}, {connector: search.connector}), (error: unknown) => error instanceof HotelError && error.code === 'SITE_CHANGED');
    assert.equal(search.pages.calls[0]!.params.route, 'hilton.search'); assert.equal(search.pages.calls[0]!.params.href, href);
    assert.equal(search.client.stats.admissions, 1); assert.equal(search.sent.calls.invoked, 0);
    const points = await hiltonEntry(t, scenario);
    await assert.rejects(hiltonLayers.points({profile: 'transport'}, {connector: points.connector}), (error: unknown) => error instanceof HotelError && error.code === 'SITE_CHANGED');
    assert.equal(points.pages.calls[0]!.params.route, 'hilton.home');
});

test('proof URL remains confined to the registered Hilton search route', () => {
    for (const invalid of ['https://evil.example/en/search/', 'https://www.hilton.com/en/hilton-honors/login/', href + '&private=1']) assert.throws(() => new HiltonAccountDriver({searchProofHref: invalid}), {code: 'invalid-input'});
});
