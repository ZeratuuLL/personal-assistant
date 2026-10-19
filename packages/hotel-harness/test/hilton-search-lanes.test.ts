// Opt-in concurrent Hilton pricing (lanes and concurrent strategy chains) over the real
// HotelPrimitives: the outcome equals the one-at-a-time scan, at most three pricing reads are in
// flight across lanes, and the first hotel whose outcome ends the scan drops every later one.
import assert from 'node:assert/strict';
import test from 'node:test';
import type {HiltonProfilePriceRequest as HiltonPriceRequest} from '../../browser-extension/src/hotel/providers/hilton/protocol.js';
import {searchHiltonPrices, type HiltonSearchOptions} from '../src/providers/hilton/connector-search.js';
import type {HotelQuery} from '../src/types.js';
import {FixtureOperation, json, type CatalogRow, type Scenario, type SentRequest} from './fixtures/hilton-connector.js';

const query: HotelQuery = {source: 'hilton', profile: 'synthetic', destination: 'Miami, FL, United States', checkIn: '2026-11-23', checkOut: '2026-11-26', occupancy: [{adults: 1, childAges: []}], currency: 'USD', payments: ['cash', 'points', 'cash_points']};
const request = (payments: HotelQuery['payments']): HiltonPriceRequest => { const {source: _s, profile, ...q} = query; return {source: 'hilton', profile, action: 'search-prices-v2', query: {...q, payments}, maxDistanceKm: 48.28032, name: null, brand: null}; };
const six: CatalogRow[] = Array.from({length: 6}, (_, i) => ({ctyhocn: 'MIA' + String.fromCharCode(65 + i) + 'AHX', miles: 1 + i}));
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const concurrent: HiltonSearchOptions = {lanes: 3, concurrentReads: true};
const sequentialScan: HiltonSearchOptions = {lanes: 1, concurrentReads: false};
async function scan(scenario: Scenario, options: HiltonSearchOptions, payments: HotelQuery['payments'] = ['cash', 'points']) {
    let inFlight = 0, peak = 0;
    const op = new FixtureOperation({rows: six, ...scenario, pricing: (async (r: SentRequest, i: number, page: any) => {
        inFlight++; peak = Math.max(peak, inFlight);
        try { await sleep(15); return await scenario.pricing?.(r, i, page); } finally { inFlight--; }
    }) as Scenario['pricing']});
    try { return {raw: await searchHiltonPrices(op, request(payments), options), op, peak}; } finally { op.close(); }
}
const code = (r: SentRequest) => r.url.searchParams.get('ctyhocn');

test('lanes and concurrent chains price exactly what the sequential scan prices, with three hotels in flight', async () => {
    const sequential = await scan({}, sequentialScan);
    const parallel = await scan({}, concurrent);
    // The production default prices with lanes and concurrent chains on.
    const defaults = await scan({}, {});
    assert.deepEqual(defaults.raw.hotels, sequential.raw.hotels); assert.equal(defaults.peak, 3);
    assert.equal(sequential.raw.status, 'complete');
    assert.equal(parallel.raw.status, 'complete');
    assert.deepEqual(parallel.raw.hotels, sequential.raw.hotels);
    assert.deepEqual(parallel.raw.scan, sequential.raw.scan);
    assert.equal(parallel.raw.requestCount, sequential.raw.requestCount);
    assert.equal(sequential.peak, 1);
    // The fixture keeps one read per tab at a time (the per-tab fence), so the three lanes overlap.
    assert.equal(parallel.peak, 3, 'three lanes price at once');
    assert.equal(parallel.op.closed.length, 3, 'the catalog tab and two lane tabs are closed');
    // Live captures stay one per lane in flight, and every one is released by the end.
    assert.ok(parallel.op.budget.peakCaptures <= 3, 'peak live captures: ' + parallel.op.budget.peakCaptures);
    assert.equal(parallel.op.budget.captures.size, 0, 'every observation released');
    // Each hotel keeps one cache selection on its own document.
    for (const {ctyhocn} of six) assert.equal(new Set(parallel.op.requests.filter(r => code(r) === ctyhocn).map(r => r.variables.cacheId)).size, 1, ctyhocn);
});

test('the first hotel whose outcome ends the scan drops later hotels, even when they finish first', async () => {
    // Hotel 2's mixed payment fails its contract (a coverage reason: the scan stops after it) while
    // hotel 1 is still slow; hotels 3+ may have started but are not part of the result.
    const scenario: Scenario = {pricing: async r => {
        if (code(r) === six[0]!.ctyhocn) await sleep(40);
        if (code(r) === six[1]!.ctyhocn && r.url.searchParams.get('originalOpName') === 'getShopPaymentOptions' && r.variables.selectedRoomRateCodes.some((s: any) => s.pamIncrementIndex !== null)) return json({errors: [{message: 'x'}]});
        return undefined as unknown as Response;
    }};
    const sequential = await scan(scenario, sequentialScan, ['cash', 'cash_points']);
    const parallel = await scan(scenario, concurrent, ['cash', 'cash_points']);
    assert.equal(sequential.raw.status, 'partial');
    assert.equal(sequential.raw.scan.attempts.stopReason, 'provider-failure');
    assert.deepEqual(sequential.raw.hotels.map(h => h.code), [six[0]!.ctyhocn, six[1]!.ctyhocn]);
    assert.deepEqual(parallel.raw.hotels, sequential.raw.hotels);
    assert.deepEqual(parallel.raw.scan, sequential.raw.scan);
});
