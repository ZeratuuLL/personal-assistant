import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {profilePriceResultMatchesRequest as priceResultMatchesRequest, type HiltonProfilePriceRequest as HiltonPriceRequest} from '../../browser-extension/src/hotel/providers/hilton/protocol.js';
import {hiltonPricingStep, searchHiltonConnector, searchHiltonPrices} from '../src/providers/hilton/connector-search.js';
import {hiltonResult} from '../src/providers/hilton/normalize.js';
import {ConnectorError} from '../../browser-extension/src/hotel/connector/transport/wire.js';
import {HotelError} from '../src/errors.js';
import type {HotelQuery} from '../src/types.js';
import {FixtureOperation, json, salt, type CatalogRow, type Scenario} from './fixtures/hilton-connector.js';
import {hiltonReadDocuments} from '../src/providers/hilton/requests.js';

const query: HotelQuery = {source: 'hilton', profile: 'synthetic', destination: 'Miami, FL, United States', checkIn: '2026-11-23', checkOut: '2026-11-26', occupancy: [{adults: 1, childAges: []}], currency: 'USD', payments: ['cash']};
const request = (change: Partial<HiltonPriceRequest> = {}, payments: HotelQuery['payments'] = ['cash']): HiltonPriceRequest => {
    const {source: _s, profile, ...q} = query;
    return {source: 'hilton', profile, action: 'search-prices-v2', query: {...q, payments}, maxDistanceKm: 48.28032, name: null, brand: null, ...change};
};
const rows: CatalogRow[] = [{ctyhocn: 'MIABVHX', miles: 2.5}, {ctyhocn: 'LION-HF', miles: 6, brandCode: 'HI', name: 'Hilton Synthetic Lion'}, {ctyhocn: 'MIAFARX', miles: 90}, {ctyhocn: 'MIAUNKX', miles: 3}];
async function run(scenario: Scenario, req = request(), options = {}) {
    const op = new FixtureOperation({rows, ...scenario});
    try { return {raw: await searchHiltonPrices(op, req, options), op}; } finally { op.close(); }
}
const codeOf = (url: URL) => url.searchParams.get('ctyhocn');

test('catalog, dual-unit distance selection and per-property pricing produce a request-matching result', async () => {
    const {raw, op} = await run({catalog: () => undefined, rows: rows.map(r => r.ctyhocn === 'MIAUNKX' ? r : r)});
    assert.equal(raw.status, 'complete');
    assert.equal(raw.phase, 'completed');
    assert.equal(raw.resolvedDestination, 'Miami, Florida, USA');
    assert.deepEqual(raw.hotels.map(h => [h.code, h.brand, h.distanceKm !== null && Math.round(h.distanceKm * 100) / 100]), [['MIABVHX', 'Hampton Inn & Suites', 4.02], ['MIAUNKX', 'Hampton Inn & Suites', 4.83], ['LION-HF', 'Hilton Hotels & Resorts', 9.66]]);
    assert.deepEqual(raw.scan.catalog, {hotels: 4, matching: 4, withinDistance: 3, distanceUnknown: 0, extent: 'provider-defined', stopReason: 'completed'});
    assert.deepEqual(raw.scan.attempts, {attempted: 3, noVerifiedPrice: 0, failed: 0, stopReason: 'completed'});
    // Per cash hotel: one shared availability and room-rates read, then one payment read per refundability.
    assert.equal(raw.requestCount, 3 * 4);
    assert.equal(priceResultMatchesRequest(raw, request()), true);
    assert.deepEqual(op.catalogRequests[0]!.variables, {address: 'Miami, FL, United States', language: 'en', placeId: null, queryLimit: 150});
    assert.equal(op.catalogRequests[0]!.query, hiltonReadDocuments['hilton.catalog'], 'the catalog read sends the harness-owned document');
    assert.equal(op.closed.length, 3, 'the search tab and the two lane tabs are closed');
    const rendered = hiltonResult(query, raw, {});
    assert.deepEqual(rendered.hotels.map(h => [h.code, h.offers.map(o => o.cash?.amount)]), [['MIABVHX', [660, 594]], ['MIAUNKX', [660, 594]], ['LION-HF', [660, 594]]]);
    assert.equal(rendered.scan.attempts.attempted, 3);
});
test('name and brand filters, unknown distances and the radius shape the scan', async () => {
    const {raw} = await run({rows: [{ctyhocn: 'MIABVHX', miles: 2.5}, {ctyhocn: 'MIADIST', miles: 3, name: 'Hampton Far'}, {ctyhocn: 'MIAHILX', miles: 1, brandCode: 'HI', name: 'Hilton Close'}], catalog: () => undefined}, request({name: 'hampton', maxDistanceKm: 3}));
    assert.deepEqual(raw.hotels.map(h => h.code), []);
    assert.deepEqual(raw.scan.catalog, {hotels: 3, matching: 2, withinDistance: 0, distanceUnknown: 0, extent: 'provider-defined', stopReason: 'completed'});
    const unknown = await run({rows: [{ctyhocn: 'MIABVHX', miles: 2.5}, {ctyhocn: 'MIAUNKX', miles: 3}], catalog: r => catalogWithUnknown(r)}, request({brand: 'hampton'}));
    assert.equal(unknown.raw.scan.catalog.distanceUnknown, 1);
    assert.deepEqual(unknown.raw.hotels.map(h => h.code), ['MIABVHX']);
});
function catalogWithUnknown(_r: unknown): any {
    return {data: {geocode: {match: {name: 'Miami, Florida, USA', type: 'locality', address: {city: 'Miami', country: 'US', state: 'FL'}},
        hotelSummaryOptions: {brands: [{code: 'HX', name: 'Hampton Inn & Suites'}], hotels: [{brandCode: 'HX', ctyhocn: 'MIABVHX', distance: 2.5, name: 'Hampton A', display: {open: true, resEnabled: true}, address: {city: 'Miami'}}, {brandCode: 'HX', ctyhocn: 'MIAUNKX', distance: 3, name: 'Hampton B', display: {open: true, resEnabled: true}, address: {city: 'Miami'}}]},
        kmList: {hotelList: [{ctyhocn: 'MIABVHX', distance: 2.5 * 1.609344}, {ctyhocn: 'MIAUNKX', distance: 3}]}}}};
}
test('catalog statuses map as the page code did and never price', async () => {
    for (const [status, outcome] of [[401, 'signed-out'], [403, 'access-denied'], [429, 'rate-limited'], [500, 'network-error']] as const) {
        const {raw, op} = await run({catalog: () => new Response('', {status})});
        assert.equal(raw.status, outcome);
        assert.equal(raw.phase, 'catalog');
        assert.equal(raw.catalogFailure, 'http-response');
        assert.equal(op.requests.length, 0);
        assert.equal(priceResultMatchesRequest(raw, request()), true);
    }
    const mismatch = await run({catalog: () => json({data: {geocode: {match: {name: 'Miami, Australia', type: 'locality', address: {city: 'Miami', country: 'AU', state: 'QLD'}}, hotelSummaryOptions: {brands: [], hotels: []}, kmList: {hotelList: []}}}})});
    assert.equal(mismatch.raw.status, 'destination-unverified');
    assert.equal(mismatch.raw.resolvedDestination, 'Miami, Australia');
    const ambiguous=new FixtureOperation({catalog: () => json({data: {geocode: {match: {name: 'Miami, Australia', type: 'locality', address: {city: 'Miami', country: 'AU', state: 'QLD'}}, hotelSummaryOptions: {brands: [], hotels: []}, kmList: {hotelList: []}}}})});
    (ambiguous as any).snapshot={connection:{extensionId:'x'.repeat(32)}};
    try{await assert.rejects(searchHiltonConnector(ambiguous as any,query,{}),(error:unknown)=>error instanceof HotelError&&error.code==='DESTINATION_AMBIGUOUS'&&error.step==='hilton-catalog-response-received-destination-mismatch'&&!error.step.includes('Miami')&&/Matched location: Miami, Australia\./.test(error.message));}finally{ambiguous.close();}
    const errors = await run({catalog: () => json({errors: [{message: 'x'}], data: null})});
    assert.equal(errors.raw.status, 'site-changed');
    assert.equal(errors.raw.catalogFailure, 'response-contract');
    const reordered = await run({catalog: () => json(Object.assign(catalogWithUnknown(0), {}))}, request());
    assert.equal(reordered.raw.status, 'complete');
    const bad = catalogWithUnknown(0); bad.data.geocode.kmList.hotelList.reverse();
    const reorder = await run({catalog: () => json(bad)});
    assert.equal(reorder.raw.status, 'site-changed');
    assert.equal(reorder.raw.catalogFailure, 'catalog-contract');
});
test('the mile value needs a kilometre witness within 0.2 km', async () => {
    const {raw} = await run({rows: [{ctyhocn: 'MIAAAHX', miles: 1}, {ctyhocn: 'MIABBHX', miles: 2}], catalog: () => json(((): any => { const body: any = catalogWithUnknown(0); body.data.geocode.hotelSummaryOptions.hotels = [{...body.data.geocode.hotelSummaryOptions.hotels[0], ctyhocn: 'MIAAAHX', distance: 1}, {...body.data.geocode.hotelSummaryOptions.hotels[1], ctyhocn: 'MIABBHX', distance: 2}]; body.data.geocode.kmList.hotelList = [{ctyhocn: 'MIAAAHX', distance: 1.609344}, {ctyhocn: 'MIABBHX', distance: 9}]; return body; })())});
    assert.deepEqual(raw.hotels.map(h => h.code), ['MIAAAHX']);
    assert.equal(raw.scan.catalog.distanceUnknown, 1);
});
test('a refusal while pricing ends the scan with the refusal status and no hotels', async () => {
    for (const [status, outcome] of [[403, 'access-denied'], [429, 'rate-limited'], [401, 'signed-out']] as const) {
        // A session refusal at the first hotel has nothing verified to keep.
        const {raw} = await run({pricing: r => codeOf(r.url) === (status === 401 ? 'MIABVHX' : 'MIAUNKX') ? new Response('', {status}) : undefined});
        assert.equal(raw.status, outcome);
        assert.equal(raw.hotels.length, 0);
        assert.equal(raw.phase, 'pricing');
        assert.equal(raw.nativeFailure?.status, ({403: 'access-denied', 429: 'rate-limited', 401: 'session-required'} as Record<number, string>)[status]);
        assert.equal(priceResultMatchesRequest(raw, request()), true);
    }
});
// Live (7c6e0d4, lanes 3): after 11 priced hotels, hotel 12's payment-totals fetch came back session-required
// (hilton-pricing-session-required-payment-totals-hotel-12-reads-139) and the whole search ended SIGNED_OUT.
test('a session lost mid-search keeps the hotels already priced and stops as partial session-lost', async () => {
    const lost = {pricing: (r: {url: URL}) => codeOf(r.url) === 'MIAUNKX' && original(r) === 'getShopPaymentOptions' ? new Response('', {status: 401}) : undefined};
    const {raw} = await run(lost);
    assert.equal(raw.status, 'partial');
    assert.equal(raw.phase, 'completed');
    assert.deepEqual(raw.hotels.map(h => h.code), ['MIABVHX']);
    assert.deepEqual(raw.scan.attempts, {attempted: 1, noVerifiedPrice: 0, failed: 0, stopReason: 'session-lost'});
    assert.equal(raw.nativeFailure, null);
    assert.equal(priceResultMatchesRequest(raw, request()), true);
    const rendered = hiltonResult(query, raw, {});
    assert.deepEqual(rendered.hotels.map(h => [h.code, h.offers.map(o => o.cash?.amount)]), [['MIABVHX', [660, 594]]]);
    const note = rendered.notes.find(n => n.code === 'hilton-session-lost');
    assert.match(note?.detail ?? '', /session ended mid-search after 1 attempted hotel\b.*no cash, points or member prices are claimed after that point \(2 remaining hotels not attempted\)/);
    assert.match(rendered.paymentCoverage.cash.detail ?? '', /2 distance-selected hotels were not attempted because the scan stopped for session-lost/);
    // The partial result is returned, never cached: the loss was transient live.
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'hilton-session-lost-'));
    const op = new FixtureOperation({rows, ...lost}); (op as any).snapshot = {connection: {extensionId: 'x'.repeat(32)}};
    try {
        const result = await searchHiltonConnector(op as FixtureOperation & {snapshot: {connection: {extensionId: string}}}, query, {}, {cacheDirectory: directory});
        assert.deepEqual(result.hotels.map(h => h.code), ['MIABVHX']);
        assert.equal(result.scan.attempts.stopReason, 'session-lost');
        assert.equal(fs.existsSync(path.join(directory, '.hotel-cache', 'hilton-native')) && fs.readdirSync(path.join(directory, '.hotel-cache', 'hilton-native')).length > 0, false);
    } finally { op.close(); fs.rmSync(directory, {recursive: true, force: true}); }
});
test('a mixed-payment contract failure keeps priced hotels and stops later properties as partial', async () => {
    const req = request({}, ['cash', 'cash_points']);
    const {raw} = await run({pricing: r => original(r) === 'getShopPaymentOptions' && r.variables.selectedRoomRateCodes.some((s: any) => s.pamIncrementIndex !== null) ? json({errors: [{message: 'x'}]}) : undefined}, req);
    assert.equal(raw.status, 'partial');
    assert.equal(raw.hotels.length, 1);
    assert.equal(raw.scan.attempts.stopReason, 'provider-failure');
    assert.equal(raw.scan.attempts.attempted, 1);
    assert.equal(priceResultMatchesRequest(raw, req), true);
});
const original = (r: {url: URL}) => r.url.searchParams.get('originalOpName');
test('a short time budget stops before the first property as a partial time-budget scan', async () => {
    const {raw, op} = await run({}, request(), {budgetMs: 30000});
    assert.equal(raw.status, 'partial');
    assert.equal(raw.scan.attempts.stopReason, 'time-budget');
    assert.equal(raw.hotels.length, 0);
    assert.equal(op.requests.length, 0);
    assert.equal(priceResultMatchesRequest(raw, request()), true);
});
test('a property starts with room for its exact-document check and one page step (35 s)', async () => {
    const {raw} = await run({}, request(), {budgetMs: 40000});
    assert.equal(raw.status, 'complete');
    assert.deepEqual(raw.scan.attempts, {attempted: 3, noVerifiedPrice: 0, failed: 0, stopReason: 'completed'});
});
test('a property with no quotes is counted as no verified price', async () => {
    const {raw} = await run({rows: [{ctyhocn: 'MIABVHX', miles: 2.5}], mutate: (body, r) => { if (original(r) === 'getShopAvail') body.data.hotel.shopAvail.roomTypes = []; }});
    assert.equal(raw.status, 'complete');
    assert.equal(raw.hotels[0]!.prices.status, 'unavailable');
    assert.deepEqual(raw.scan.attempts, {attempted: 1, noVerifiedPrice: 1, failed: 0, stopReason: 'completed'});
});
test('cancellation returns the cancelled status and still closes the tab', async () => {
    const op = new FixtureOperation({rows});
    const controller = new AbortController();
    Object.defineProperty(op, 'signal', {value: controller.signal});
    const real = op.call.bind(op);
    (op as any).call = async (method: string, params: any, options: any) => { if (method === 'fetch.read') { controller.abort(); const { ConnectorError } = await import('../../browser-extension/src/hotel/connector/transport/wire.js'); throw new ConnectorError('cancelled'); } return real(method as any, params, options); };
    const raw = await searchHiltonPrices(op, request());
    assert.equal(raw.status, 'cancelled');
    assert.equal(op.closed.length, 1);
    op.close();
});
test('the 15-minute profile cache serves a repeat without browser work and a refresh bypasses it', async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'hilton-cache-'));
    try {
        // The key is provider/profile, the installed extension and the request: never an account.
        const make = () => { const op = new FixtureOperation({rows}); (op as any).snapshot = {connection: {extensionId: 'x'.repeat(32)}}; return op as FixtureOperation & {snapshot: {connection: {extensionId: string}}}; };
        const first = make();
        const live = await searchHiltonConnector(first, query, {}, {cacheDirectory: directory});
        assert.equal(live.cached, false);
        assert.ok(first.requests.length > 0);
        const files = fs.readdirSync(path.join(directory, '.hotel-cache', 'hilton-native'));
        assert.equal(files.length, 1);
        assert.match(files[0]!, /^[a-f0-9]{64}\.json$/);
        const file = path.join(directory, '.hotel-cache', 'hilton-native', files[0]!);
        assert.equal(fs.statSync(file).mode & 0o777, 0o600);
        const second = make();
        const cached = await searchHiltonConnector(second, query, {}, {cacheDirectory: directory});
        assert.equal(cached.cached, true);
        assert.deepEqual(second.calls, []);
        assert.deepEqual(cached.hotels.map(h => h.offers.map(o => o.cash?.amount)), live.hotels.map(h => h.offers.map(o => o.cash?.amount)));
        const third = make();
        assert.equal((await searchHiltonConnector(third, query, {}, {cacheDirectory: directory, refresh: true})).cached, false);
        assert.ok(third.calls.length > 0);
        // A different request (distance) is a different key; an expired record is read afresh.
        const raw = JSON.parse(fs.readFileSync(file, 'utf8')); raw.observedAt = Date.now() - 900001; fs.writeFileSync(file, JSON.stringify(raw));
        const fourth = make();
        assert.equal((await searchHiltonConnector(fourth, query, {}, {cacheDirectory: directory})).cached, false);
        for (const op of [first, second, third, fourth]) op.close();
    } finally { fs.rmSync(directory, {recursive: true, force: true}); }
});
test('provider refusals become the same errors and steps as the 0.3 path', async () => {
    const snapshot = {connection: {extensionId: 'x'.repeat(32)}};
    const op = new FixtureOperation({catalog: () => new Response('', {status: 429})});
    (op as any).snapshot = snapshot;
    await assert.rejects(searchHiltonConnector(op as any, query, {}), (error: unknown) => error instanceof HotelError && error.code === 'ACCESS_DENIED' && error.step === 'hilton-catalog-response-received-http-response');
    op.close();
    const priced = new FixtureOperation({pricing: () => new Response('', {status: 403})});
    (priced as any).snapshot = snapshot;
    await assert.rejects(searchHiltonConnector(priced as any, query, {}), (error: unknown) => error instanceof HotelError && error.code === 'ACCESS_DENIED' && /^hilton-pricing-access-denied-/.test(error.step ?? ''));
    priced.close();
});
test('a configuration that appears after document readiness is waited for with the registered configuration facts', async () => {
    const {raw, op} = await run({envDelayMs: 50}, request(), {pause: (ms: number) => new Promise(r => setTimeout(r, 20))});
    assert.equal(raw.status, 'complete');
    assert.ok(op.calls.filter(c => c.method === 'sdk.read' && c.params.operation === 'hilton.configuration').length >= 2);
    assert.equal(op.catalogRequests.length, 1);
});
test('a 10-hotel cash and points scan completes within one operation budget', async () => {
    const ten: CatalogRow[] = Array.from({length: 10}, (_, i) => ({ctyhocn: 'MIA' + String.fromCharCode(65 + i) + 'AHX', miles: 1 + i}));
    const req = request({}, ['cash', 'points']);
    const {raw, op} = await run({rows: ten}, req);
    assert.equal(raw.status, 'complete', raw.phase + ' ' + JSON.stringify(raw.nativeFailure));
    assert.equal(raw.hotels.length, 10);
    assert.ok(raw.hotels.every(h => h.prices.quotes.some(q => q.strategy === 'points')));
    assert.deepEqual(raw.scan.attempts, {attempted: 10, noVerifiedPrice: 0, failed: 0, stopReason: 'completed'});
    assert.ok(op.budget.peakCaptures < 64, 'replaced pages release their captures');
    assert.ok(op.budget.publicBytes > 0 && op.budget.publicBytes + op.budget.privateBytes + op.budget.captureBytes <= 8 * 1024 * 1024, 'commands and non-read replies are charged within the operation cap');
    assert.equal(priceResultMatchesRequest(raw, req), true);
});
const failedStep = async (op: FixtureOperation, deps = {}): Promise<string> => {
    (op as any).snapshot = {connection: {extensionId: 'x'.repeat(32)}};
    try { await searchHiltonConnector(op as any, query, {}, deps); } catch (error) { if (error instanceof HotelError) return error.step ?? ''; throw error; } finally { op.close(); }
    assert.fail('the search succeeded');
};
test('a pricing failure step names the property, the reads so far and the connector code, without values', async () => {
    const step = await failedStep(new FixtureOperation({rows, pricing: r => codeOf(r.url) === 'MIAUNKX' ? new Response('x'.repeat(2097153), {headers: {'content-type': 'application/json'}}) : undefined}));
    assert.match(step, /^hilton-pricing-oversized-shop-availability-hotel-2-reads-\d+-at-fetch-availability-code-oversized$/);
    assert.equal(hiltonPricingStep.test(step), true);
    assert.doesNotMatch(step, /MIA|https?:|\d{3,}/);
});
/** Runs with a clock that only the pause advances, so polling time is simulated. */
async function withClock<T>(body: (pause: (ms: number) => Promise<void>) => Promise<T>): Promise<T> {
    const real = Date.now; let skew = 0;
    Date.now = () => real() + skew;
    try { return await body(async ms => { skew += ms }); } finally { Date.now = real; }
}


// Rooms configuration readiness: each newly navigated rooms document publishes its pricing profile before its first pricing fetch.
const quick = (ms: number) => new Promise<void>(r => setTimeout(r, Math.min(ms, 15)));
const configReads = (op: FixtureOperation) => op.calls.filter(c => c.method === 'sdk.read' && c.params.operation === 'hilton.configuration');
const roomsDocuments = (op: FixtureOperation) => new Set(op.calls.filter(c => c.method === 'fetch.read' && c.params.endpoint !== 'hilton.catalog').map(c => c.params.document.id));
test('a rooms configuration published after interactive on the same document is waited for before any pricing fetch', async () => {
    const req = request({}, ['cash', 'points']);
    const {raw, op} = await run({rows: [{ctyhocn: 'MIABVHX', miles: 2.5}], roomsEnvDelayMs: 120}, req, {pause: quick});
    assert.equal(raw.status, 'complete');
    assert.ok(raw.hotels[0]!.prices.quotes.some(q => q.strategy === 'points') && raw.hotels[0]!.prices.quotes.some(q => q.strategy === 'cash-refundable'));
    assert.equal(op.log.published!.length, 1);
    assert.ok(op.requests.length > 0 && op.requests.every(r => r.at! >= op.log.published![0]!), 'no pricing fetch before the configuration');
    assert.ok(configReads(op).length >= 3, 'the catalog and the rooms document poll the registered configuration');
    assert.equal(priceResultMatchesRequest(raw, req), true);
});
test('a second hotel waits on its own document', async () => {
    const two = await run({rows: [{ctyhocn: 'MIABVHX', miles: 2.5}, {ctyhocn: 'MIAUNKX', miles: 3}], roomsEnvDelayMs: 60}, request(), {pause: quick});
    assert.equal(two.raw.status, 'complete');
    assert.equal(two.raw.hotels.length, 2);
    assert.equal(two.op.log.published!.length, 2, 'every rooms document published its own configuration');
    assert.equal(roomsDocuments(two.op).size, 2);
    const documents = new Set(configReads(two.op).map(c => c.params.document.id));
    assert.equal(documents.size, 3, 'catalog document plus one per rooms document');
    for (const r of two.op.requests) assert.ok(r.at! >= Math.min(...two.op.log.published!));
    // B3-H: the retry document's own wait is covered by hilton-search-document-lifetime.test.ts.
});
/** The hotel whose rooms page never published its configuration: unverified, no pricing call. */
const assertUnconfigured = (prices: {status: string; phase: string; requestCount: number; quotes: unknown[]}) => assert.deepEqual([prices.status, prices.phase, prices.requestCount, prices.quotes.length], ['network-error', 'configuration', 0, 0]);
test('an absent or invalid rooms configuration leaves only that hotel unverified, bounded and with no pricing fetch', async () => {
    for (const scenario of [{roomsEnvDelayMs: Infinity}, {roomsEnv: "window.__ENV={DX_GRAPHQL_CLIENT_URI:'/graphql/customer',APP_VER:'not a version!'}"}, {roomsEnv: "window.__ENV={DX_GRAPHQL_CLIENT_URI:'https://evil.example/graphql'}"}]) {
        const started = Date.now();
        const {raw, op} = await run({rows: [{ctyhocn: 'MIABVHX', miles: 2.5}], ...scenario}, request(), {pause: (ms: number) => new Promise<void>(r => setTimeout(r, ms)), roomsConfigurationMs: 150});
        assert.equal(raw.status, 'partial');
        assertUnconfigured(raw.hotels[0]!.prices);
        assert.deepEqual(raw.scan.attempts, {attempted: 1, noVerifiedPrice: 0, failed: 1, stopReason: 'completed'});
        assert.equal(priceResultMatchesRequest(raw, request()), true);
        assert.match(hiltonResult(query, raw, {}).hotels[0]!.roomsError!, /rooms page not ready/);
        assert.ok(Date.now() - started < 5000, 'bounded');
        assert.equal(op.requests.length, 0, 'no pricing fetch');
    }
});
test('live (e364763): a rooms page that never configures fails only its hotel; the scan prices the others', async () => {
    const {raw, op} = await run({rows: [{ctyhocn: 'MIABVHX', miles: 2.5}, {ctyhocn: 'MIAUNKX', miles: 3}, {ctyhocn: 'LION-HF', miles: 6}], roomsEnvDelayMs: (i: number) => i === 2 ? Infinity : 0}, request(), {pause: quick, roomsConfigurationMs: 150});
    assert.equal(raw.status, 'partial');
    assert.deepEqual(raw.hotels.map(h => [h.code, h.prices.status]), [['MIABVHX', 'complete'], ['MIAUNKX', 'network-error'], ['LION-HF', 'complete']]);
    assert.deepEqual(raw.scan.attempts, {attempted: 3, noVerifiedPrice: 0, failed: 1, stopReason: 'completed'});
    assert.equal(op.requests.filter(r => codeOf(r.url) === 'MIAUNKX').length, 0);
});
test('live (e364763): a configuration read that misses its reply bound is retried inside the window', async () => {
    const op = new FixtureOperation({rows: [{ctyhocn: 'MIABVHX', miles: 2.5}]}), real = op.call.bind(op);
    let missed = 0;
    (op as any).call = async (method: string, params: any, options: any) => {
        if (method === 'sdk.read' && params.operation === 'hilton.configuration' && op.calls.some(c => c.method === 'tab.navigate' || c.method === 'tab.create' && c.params.route === 'hilton.rooms') && missed++ === 0) throw new ConnectorError('timeout');
        return real(method as any, params, options);
    };
    try {
        const raw = await searchHiltonPrices(op, request(), {pause: quick});
        assert.equal(missed > 1, true);
        assert.equal(raw.status, 'complete');
        assert.equal(raw.hotels[0]!.prices.quotes.length, 2);
    } finally { op.close(); }
});
test('cancellation, replacement and a late reply during the rooms configuration wait fail without a pricing fetch', async () => {
    // cancellation
    const cancel = new FixtureOperation({rows: [{ctyhocn: 'MIABVHX', miles: 2.5}], roomsEnvDelayMs: Infinity}), controller = new AbortController();
    Object.defineProperty(cancel, 'signal', {value: controller.signal});
    try {
        const raw = await searchHiltonPrices(cancel, request(), {pause: async () => { controller.abort(); throw new ConnectorError('cancelled'); }});
        assert.equal(raw.status, 'cancelled');
        assert.equal(cancel.requests.length, 0);
        assert.equal(cancel.closed.length, 1);
    } finally { cancel.close(); }
    // replacement: the document goes away while the wait polls
    const replaced = new FixtureOperation({rows: [{ctyhocn: 'MIABVHX', miles: 2.5}], roomsEnvDelayMs: Infinity}), real = replaced.call.bind(replaced);
    (replaced as any).call = async (method: string, params: any, options: any) => {
        if (method === 'sdk.read' && params.operation === 'hilton.configuration' && replaced.calls.some(c => c.method === 'tab.navigate')) throw new ConnectorError('document-changed');
        return real(method as any, params, options);
    };
    const step = await failedStep(replaced, {pause: quick});
    assert.match(step, /^hilton-pricing-hotel-1-reads-\d+-at-rooms-configuration-code-document-changed$/);
    assert.equal(hiltonPricingStep.test(step), true);
    assert.equal(replaced.requests.length, 0);
    // late reply: the valid configuration arrives after the window
    const late = new FixtureOperation({rows: [{ctyhocn: 'MIABVHX', miles: 2.5}]}), lateReal = late.call.bind(late);
    let spend: (ms: number) => void = () => {};
    (late as any).call = async (method: string, params: any, options: any) => {
        const value = await lateReal(method as any, params, options);
        if (method === 'sdk.read' && params.operation === 'hilton.configuration' && late.calls.some(c => c.method === 'tab.navigate')) spend(16000);
        return value;
    };
    const lateRaw = await withClock(async pause => { spend = ms => { pause(ms); }; try { return await searchHiltonPrices(late, request(), {pause}); } finally { late.close(); } });
    assertUnconfigured(lateRaw.hotels[0]!.prices);
    assert.equal(late.requests.length, 0);
});
test('every configuration read and pause is clamped to the window and the search deadline', async () => {
    const op = new FixtureOperation({rows: [{ctyhocn: 'MIABVHX', miles: 2.5}], roomsEnvDelayMs: Infinity}), real = op.call.bind(op), timeouts: number[] = [], pauses: number[] = [];
    let spend: (ms: number) => void = () => {};
    (op as any).call = async (method: string, params: any, options: any) => {
        if (method === 'sdk.read' && params.operation === 'hilton.configuration' && op.calls.some(c => c.method === 'tab.navigate')) { timeouts.push(options?.timeoutMs); spend(2000); }
        return real(method as any, params, options);
    };
    const raw = await withClock(async pause => { spend = ms => { pause(ms); }; try { return await searchHiltonPrices(op, request(), {pause: async (ms: number) => { pauses.push(ms); await pause(ms); }}); } finally { op.close(); } });
    assertUnconfigured(raw.hotels[0]!.prices);
    assert.ok(timeouts.every(t => Number.isInteger(t) && t >= 1 && t <= 2500), 'clamped SDK calls: ' + timeouts);
    assert.ok(pauses.every(p => p >= 1 && p <= 750));
    assert.ok(timeouts.length <= 8, 'polling stops at the 15 s window: ' + timeouts.length);
    assert.equal(op.requests.length, 0);
});
test('a configuration that changes after the wait still fails the pricing primitive guard', async () => {
    const op = new FixtureOperation({rows: [{ctyhocn: 'MIABVHX', miles: 2.5}], pricing: () => { (op as any).all.at(-1).win.eval("window.__ENV={DX_GRAPHQL_CLIENT_URI:'/graphql/customer',APP_VER:'dx-res-ui:9.9.9'}"); return undefined; }});
    try {
        const raw = await searchHiltonPrices(op, request(), {pause: quick});
        assert.notEqual(raw.status, 'complete');
        assert.equal(raw.hotels.length, 0);
    } finally { op.close(); }
});
