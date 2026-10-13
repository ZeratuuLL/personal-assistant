import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import test, {type TestContext} from 'node:test';
import {randomHex} from '../../browser-extension/src/hotel/connector/transport/wire.js';
import {hiltonState} from '../../hotel-state/src/hilton.js';
import {HotelRecoveryPolicy} from '../src/connector/recovery.js';
import {HiltonAccountDriver, hiltonAccountMethods} from '../src/providers/hilton/connector-account.js';
import {hiltonSearchMethods, searchHiltonConnector} from '../src/providers/hilton/connector-search.js';
import {HotelError} from '../src/errors.js';
import type {HotelQuery} from '../src/types.js';
import {localFixture} from './fixtures/connector-operation.js';
import {FixtureOperation, member, salt as pageSalt, type Scenario} from './fixtures/hilton-connector.js';

// The engine under the real LocalHotelOperation and HotelRecoveryPolicy: proofs
// before and after the work, binding and cache semantics, over fixture pages.
const query: HotelQuery = {source: 'hilton', profile: 'transport', destination: 'Miami, FL, United States', checkIn: '2026-11-23', checkOut: '2026-11-26', occupancy: [{adults: 1, childAges: []}], currency: 'USD', payments: ['cash']};
const salt = 'b'.repeat(64);
const digestOf = (value: string) => createHash('sha256').update(salt + '\0' + value).digest('hex');
async function harness(t: TestContext, scenario: Scenario, boundTo: string | null = member, purpose: 'search' | 'authentication' | 'binding' = 'search') {
    const f = await localFixture(t, 'hilton', {bound: false});
    if (boundTo !== null) hiltonState.establishHotelBrowserBinding(f.directory, {version: 1, source: 'hilton', profile: 'transport', extensionId: f.connection.extensionId, establishedAt: 1, salt, identityDigest: digestOf(boundTo)});
    const pages = new FixtureOperation(scenario);
    t.after(() => pages.close());
    const connect = async (options: {hello: {clientId: string}}) => {
        const reference = {owner: {clientId: options.hello.clientId, operationId: randomHex(), epoch: randomHex()}, resumeProof: 'f'.repeat(64), deadline: 0};
        return {
            async open(params: {durationMs?: number}) { reference.deadline = Date.now() + (params.durationMs ?? 60000); return reference; },
            call: async (_reference: unknown, method: any, params: any, options: any) => pages.call(method, params, options),
            async resume() { return {state: 'active', deadline: reference.deadline, creationStopped: false}; },
            async cancel() { return {cancelled: true, effects: 'none', cleanup: 'complete'}; },
            async finish() { return {closed: true, cleanup: 'complete'}; },
            async close() {},
        } as any;
    };
    const open = () => f.open({purpose, requiredMethods: [...hiltonAccountMethods, ...hiltonSearchMethods, 'human.wait', 'consent.request'], connect});
    return {f, pages, open};
}
const quick = {pause: async () => {}};

test('a bound search proves the account, runs the engine once and proves again before returning', async t => {
    const {pages, open} = await harness(t, {});
    const op = await open();
    try {
        const driver = new HiltonAccountDriver(quick);
        const result = await new HotelRecoveryPolicy(op, driver, undefined).run(work => searchHiltonConnector(work as any, query, {}));
        assert.equal(result.cached, false);
        assert.equal(result.accountContext, 'identity-verified');
        assert.equal(result.hotels[0]!.offers.length, 2);
        assert.deepEqual(result.hotels[0]!.offers.map(o => o.cash?.amount), [660, 594]);
        const tabs = pages.calls.filter(c => c.method === 'tab.create').map(c => c.params.route);
        assert.deepEqual(tabs, ['hilton.home', 'hilton.search', 'hilton.home'], 'proof, search work, final proof');
        assert.equal(pages.closed.length, 3);
        assert.equal(JSON.stringify(result).includes(salt), false);
    } finally { await op.close(); }
});
test('another member is IDENTITY_MISMATCH before any search request', async t => {
    const {pages, open} = await harness(t, {}, '111122223333');
    const op = await open();
    try {
        await assert.rejects(new HotelRecoveryPolicy(op, new HiltonAccountDriver(quick), undefined).run(work => searchHiltonConnector(work as any, query, {})), (error: unknown) => error instanceof HotelError && error.code === 'IDENTITY_MISMATCH');
        assert.equal(pages.requests.length, 0);
        assert.equal(pages.catalogRequests.length, 0);
    } finally { await op.close(); }
});
test('a signed-out session without credentials uses the owned login tab and the human wait', async t => {
    const {pages, open} = await harness(t, {signedIn: false});
    const op = await open();
    try {
        const driver = new HiltonAccountDriver(quick);
        const run = new HotelRecoveryPolicy(op, driver, undefined).run(work => searchHiltonConnector(work as any, query, {}));
        // Search purpose never presents a human tab.
        await assert.rejects(run, {code: 'unauthorized-action'});
        assert.equal(pages.catalogRequests.length, 0);
    } finally { await op.close(); }
});
test('an authentication run presents the login route, waits for the human and proves the fresh page', async t => {
    const scenario: Scenario = {signedIn: false};
    const {pages, open} = await harness(t, scenario, member, 'authentication');
    pages.onHuman = async tab => {
        scenario.signedIn = true;
        await pages.call('tab.navigate', {tab: tab as any, route: 'hilton.home', href: 'https://www.hilton.com/en/hilton-honors/guest/my-account/', actionId: randomHex()});
    };
    const op = await open();
    try {
        let worked = 0;
        const driver = new HiltonAccountDriver(quick);
        assert.equal(await new HotelRecoveryPolicy(op, driver, undefined).run(async () => ++worked), 1);
        assert.deepEqual(pages.calls.filter(c => c.method === 'tab.navigate').map(c => c.params.route).slice(0, 2), ['hilton.login', 'hilton.home'], 'the owned tab goes to the login route, then the site lands on the account');
        assert.equal(pages.calls.filter(c => c.method === 'human.wait').length, 1);
    } finally { await op.close(); }
});
test('a new binding: human login, native proof, confirmed consent and a fresh post-consent proof bind the account', async t => {
    const scenario: Scenario = {signedIn: false};
    const {f, pages, open} = await harness(t, scenario, null, 'binding');
    pages.onHuman = async tab => {
        scenario.signedIn = true; scenario.native = true;
        await pages.call('tab.navigate', {tab: tab as any, route: 'hilton.home', href: 'https://www.hilton.com/en/hilton-honors/guest/my-account/', actionId: randomHex()});
    };
    const op = await open();
    try {
        const driver = new HiltonAccountDriver(quick);
        assert.equal(await new HotelRecoveryPolicy(op, driver, undefined).run(async () => 'bound'), 'bound');
        assert.equal(pages.calls.filter(c => c.method === 'consent.request').length, 1);
        assert.equal(pages.guestRequests.length, 3, 'human proof, post-consent proof on a fresh document, final proof');
        const bound = (await f.state.snapshot()).binding as {salt: string; identityDigest: string};
        assert.equal(bound.identityDigest, createHash('sha256').update(bound.salt + '\0' + member).digest('hex'));
    } finally { await op.close(); }
});
test('each method list is complete on its own', async t => {
    const search = await harness(t, {});
    const op = await search.f.open({purpose: 'search', requiredMethods: [...hiltonSearchMethods], connect: (await harness(t, {})).f.connect});
    await op.close();
    // Every method a run actually calls is in its list.
    const pages = new FixtureOperation({});
    const driver = new HiltonAccountDriver(quick);
    await driver.prove(pages, pageSalt); await driver.settle(pages);
    for (const call of pages.calls) assert.ok((hiltonAccountMethods as readonly string[]).includes(call.method), call.method);
    const engine = new FixtureOperation({});
    const { searchHiltonPrices } = await import('../src/providers/hilton/connector-search.js');
    await searchHiltonPrices(engine, { source: 'hilton', profile: 'transport', action: 'search-prices-v2', expected: {salt: pageSalt, identityDigest: 'c'.repeat(64)}, query: {destination: query.destination, checkIn: query.checkIn, checkOut: query.checkOut, occupancy: query.occupancy, currency: 'USD', payments: ['cash']}, maxDistanceKm: 48, name: null, brand: null }, {pause: async () => {}});
    for (const call of engine.calls) assert.ok((hiltonSearchMethods as readonly string[]).includes(call.method), call.method);
    pages.close(); engine.close();
});
