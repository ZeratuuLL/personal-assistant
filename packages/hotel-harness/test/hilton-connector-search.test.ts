import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {priceResultMatchesRequest, type HiltonPriceRequest} from '../../browser-extension/src/hotel/providers/hilton/protocol.js';
import {hiltonPricingStep, searchHiltonConnector, searchHiltonPrices} from '../src/providers/hilton/connector-search.js';
import {hiltonResult} from '../src/providers/hilton/normalize.js';
import {HotelError} from '../src/errors.js';
import type {HotelQuery} from '../src/types.js';
import {FixtureOperation, json, salt, type CatalogRow, type Scenario} from './fixtures/hilton-connector.js';

const query: HotelQuery = {source: 'hilton', profile: 'synthetic', destination: 'Miami, FL, United States', checkIn: '2026-11-23', checkOut: '2026-11-26', occupancy: [{adults: 1, childAges: []}], currency: 'USD', payments: ['cash']};
const request = (change: Partial<HiltonPriceRequest> = {}, payments: HotelQuery['payments'] = ['cash']): HiltonPriceRequest => {
    const {source: _s, profile, ...q} = query;
    return {source: 'hilton', profile, action: 'search-prices-v2', expected: {salt, identityDigest: 'c'.repeat(64)}, query: {...q, payments}, maxDistanceKm: 48.28032, name: null, brand: null, ...change};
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
    assert.equal(raw.requestCount, 3 * 6);
    assert.equal(priceResultMatchesRequest(raw, request()), true);
    assert.deepEqual(op.catalogRequests[0]!.variables, {address: 'Miami, FL, United States', language: 'en', placeId: null, queryLimit: 150});
    assert.equal(op.closed.length, 1, 'the search tab is closed');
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
        const {raw} = await run({pricing: r => codeOf(r.url) === 'MIAUNKX' ? new Response('', {status}) : undefined});
        assert.equal(raw.status, outcome);
        assert.equal(raw.hotels.length, 0);
        assert.equal(raw.phase, 'pricing');
        assert.equal(raw.nativeFailure?.status, ({403: 'access-denied', 429: 'rate-limited', 401: 'session-required'} as Record<number, string>)[status]);
        assert.equal(priceResultMatchesRequest(raw, request()), true);
    }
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
test('the 15-minute binding-keyed cache serves a repeat without browser work and a refresh bypasses it', async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'hilton-cache-'));
    try {
        const binding = {version: 1, source: 'hilton', profile: 'synthetic', extensionId: 'x', establishedAt: 1, salt, identityDigest: 'c'.repeat(64)};
        const make = () => { const op = new FixtureOperation({rows}); (op as any).snapshot = {binding}; return op as FixtureOperation & {snapshot: {binding: unknown}}; };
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
    const binding = {salt, identityDigest: 'c'.repeat(64)};
    const op = new FixtureOperation({catalog: () => new Response('', {status: 429})});
    (op as any).snapshot = {binding};
    await assert.rejects(searchHiltonConnector(op as any, query, {}), (error: unknown) => error instanceof HotelError && error.code === 'ACCESS_DENIED' && error.step === 'hilton-catalog-response-received-http-response');
    op.close();
    const priced = new FixtureOperation({pricing: () => new Response('', {status: 403})});
    (priced as any).snapshot = {binding};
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
    (op as any).snapshot = {binding: {salt, identityDigest: 'c'.repeat(64)}};
    try { await searchHiltonConnector(op as any, query, {}, deps); } catch (error) { if (error instanceof HotelError) return error.step ?? ''; throw error; } finally { op.close(); }
    assert.fail('the search succeeded');
};
test('a pricing failure step names the property, the reads so far and the connector code, without values', async () => {
    const step = await failedStep(new FixtureOperation({rows, pricing: r => codeOf(r.url) === 'MIAUNKX' ? new Response('x'.repeat(2097153), {headers: {'content-type': 'application/json'}}) : undefined}));
    assert.match(step, /^hilton-pricing-oversized-shop-availability-hotel-2-reads-\d+-at-fetch-availability-code-oversized$/);
    assert.equal(hiltonPricingStep.test(step), true);
    assert.doesNotMatch(step, /MIA|https?:|\d{3,}/);
});
test('a missing document after pricing names the tab state without values', async () => {
    const op = new FixtureOperation({rows}), real = op.call.bind(op);
    let prices = 0;
    (op as any).call = async (method: string, params: any, options: any) => {
        const value: any = await real(method as any, params, options);
        if (method === 'fetch.read') prices++;
        return method === 'tab.state' && prices ? {...value, document: null, route: null} : value;
    };
    const step = await failedStep(op);
    assert.match(step, /^hilton-pricing-hotel-1-retry-1-reads-\d+-at-document-absent-after-complete-no-route$/);
    assert.equal(hiltonPricingStep.test(step), true);
});
test('a tab that reads loading once after pricing is read again before the document check', async () => {
    const op = new FixtureOperation({rows: [{ctyhocn: 'MIABVHX', miles: 2.5}]});
    op.loading = 1;
    try {
        const raw = await searchHiltonPrices(op, request(), {pause: async () => {}});
        assert.equal(raw.status, 'complete');
        assert.equal(raw.hotels.length, 1);
        assert.equal(op.loading, 0);
        assert.equal(op.calls.filter(c => c.method === 'tab.state').length, 2);
    } finally { op.close(); }
});
/** Runs with a clock that only the pause advances, so polling time is simulated. */
async function withClock<T>(body: (pause: (ms: number) => Promise<void>) => Promise<T>): Promise<T> {
    const real = Date.now; let skew = 0;
    Date.now = () => real() + skew;
    try { return await body(async ms => { skew += ms }); } finally { Date.now = real; }
}
const one = () => new FixtureOperation({rows: [{ctyhocn: 'MIABVHX', miles: 2.5}]});
test('a tab still loading after the per-hotel cap, and again after the retry, fails closed with the retry step', async () => {
    const op = one();
    op.loading = 1000;
    const step = await withClock(async pause => failedStep(op, {pause}));
    assert.match(step, /^hilton-pricing-hotel-1-retry-1-reads-\d+-at-document-absent-after-loading-route$/);
    assert.equal(hiltonPricingStep.test(step), true);
});
test('a page that stays loading for 8 s and then completes is priced without a retry', async () => {
    const op = one();
    op.loading = 32;
    try {
        const raw = await withClock(pause => searchHiltonPrices(op, request(), {pause}));
        assert.equal(raw.status, 'complete');
        assert.equal(raw.hotels.length, 1);
        assert.equal(op.calls.filter(c => c.method === 'tab.navigate').length, 1);
    } finally { op.close(); }
});
test('a page replaced on the first read is read again in a fresh document and priced from it', async () => {
    const op = one();
    op.replaced = 1;
    try {
        const raw = await searchHiltonPrices(op, request(), {pause: async () => {}});
        assert.equal(raw.status, 'complete');
        assert.equal(raw.hotels.length, 1);
        assert.equal(op.calls.filter(c => c.method === 'tab.navigate').length, 2);
        const docs = op.calls.filter(c => c.method === 'fetch.read' && c.params.endpoint !== 'hilton.catalog').map(c => c.params.document.id);
        const retry = docs.slice(docs.length / 2);
        assert.equal(new Set(retry).size, 1, 'the retry reads one fresh document');
        assert.ok(!docs.slice(0, docs.length / 2).includes(retry[0]!), 'no read reuses the earlier document');
        assert.equal(raw.requestCount, 6, 'only the retry capture counts');
    } finally { op.close(); }
});
test('a page replaced on both reads fails closed with the retry step', async () => {
    const op = one();
    op.replaced = 1000;
    const step = await failedStep(op);
    assert.match(step, /^hilton-pricing-hotel-1-retry-1-reads-\d+-at-document-different$/);
    assert.equal(hiltonPricingStep.test(step), true);
});
test('a retry in a 10-hotel scan stays inside the capture and byte budget', async () => {
    const ten: CatalogRow[] = Array.from({length: 10}, (_, i) => ({ctyhocn: 'MIA' + String.fromCharCode(65 + i) + 'AHX', miles: 1 + i}));
    const op = new FixtureOperation({rows: ten});
    op.replaced = 1;
    try {
        const raw = await searchHiltonPrices(op, request({}, ['cash', 'points']), {pause: async () => {}});
        assert.equal(raw.status, 'complete');
        assert.equal(raw.hotels.length, 10);
        assert.ok(op.budget.peakCaptures < 64);
        assert.ok(op.budget.publicBytes + op.budget.privateBytes + op.budget.captureBytes <= 8 * 1024 * 1024);
    } finally { op.close(); }
});
test('delayed state reads and late readiness stay inside the 15 s window', async () => {
    const op = one(), real = op.call.bind(op), timeouts: number[] = [];
    op.loading = 1000;
    let skew: (ms: number) => void = () => {};
    (op as any).call = async (method: string, params: any, options: any) => {
        if (method === 'tab.state' && op.calls.some(c => c.method === 'fetch.read')) { timeouts.push(options?.timeoutMs); skew(1500); }
        return real(method as any, params, options);
    };
    const step = await withClock(async pause => { skew = ms => { pause(ms); }; return failedStep(op, {pause}); });
    assert.match(step, /retry-1/);
    assert.ok(timeouts.every(t => Number.isInteger(t) && t >= 1 && t <= 2500), 'every state read has a clamped timeout');
    assert.ok(timeouts.length <= 2 * 10, 'reads stop once the window has expired: ' + timeouts.length);
});
test('a late complete reply after the window is not accepted as ready', async () => {
    const op = one(), real = op.call.bind(op);
    let late: (ms: number) => void = () => {};
    (op as any).call = async (method: string, params: any, options: any) => {
        const value = await real(method as any, params, options);
        if (method === 'tab.state' && op.calls.some(c => c.method === 'fetch.read')) late(16000);
        return value;
    };
    const step = await withClock(async pause => { late = ms => { pause(ms); }; return failedStep(op, {pause}); });
    assert.match(step, /^hilton-pricing-hotel-1-retry-1-reads-\d+-at-document-absent-after-complete-route$/);
});
test('a nearly exhausted search budget skips the retry and fails closed with its label', async () => {
    const op = one(), real = op.call.bind(op);
    op.replaced = 1000;
    let spend: (ms: number) => void = () => {}, spent = false;
    (op as any).call = async (method: string, params: any, options: any) => {
        if (method === 'tab.state' && !spent && op.calls.some(c => c.method === 'fetch.read')) { spent = true; spend(20000); }
        return real(method as any, params, options);
    };
    const step = await withClock(async pause => { spend = ms => { pause(ms); }; return failedStep(op, {pause, budgetMs: 60000}); });
    assert.match(step, /^hilton-pricing-hotel-1-retry-1-reads-\d+-at-document-(?:different|absent)/);
    assert.equal(op.calls.filter(c => c.method === 'tab.navigate').length, 1, 'no retry navigation');
});
test('an admitted retry is capped by the search deadline and no price is accepted after it', async () => {
    const op = one(), real = op.call.bind(op), timeouts: number[] = [];
    op.replaced = 1;
    let spend: (ms: number) => void = () => {}, navigations = 0;
    (op as any).call = async (method: string, params: any, options: any) => {
        if (method === 'tab.navigate' && ++navigations === 2) { timeouts.push(options?.timeoutMs); spend(40000); }
        if (method === 'tab.wait' && navigations === 2) { timeouts.push(options?.timeoutMs); spend(20000); }
        return real(method as any, params, options);
    };
    try {
        const raw = await withClock(async pause => { spend = ms => { pause(ms); }; return searchHiltonPrices(op, request(), {pause, budgetMs: 50000}); });
        assert.equal(raw.status, 'timeout');
        assert.equal(raw.hotels.length, 0, 'no price after the deadline');
        assert.equal(timeouts[0], 15000);
        assert.ok(timeouts[1]! <= 10000, 'readiness is capped by the time left: ' + timeouts[1]);
        assert.equal(op.calls.filter(c => c.method === 'fetch.read' && c.params.endpoint !== 'hilton.catalog').length, 6, 'only the first attempt priced');
    } finally { op.close(); }
});
