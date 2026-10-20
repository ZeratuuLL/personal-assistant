// Production Hilton pricing lanes over the real HotelPrimitives: three hotels may be in flight,
// and the first hotel whose outcome ends the scan drops every later one.
import assert from 'node:assert/strict';
import test from 'node:test';
import type {HiltonProfilePriceRequest as HiltonPriceRequest} from '../../browser-extension/src/hotel/providers/hilton/protocol.js';
import {hiltonReadsInFlight, searchHiltonPrices} from '../src/providers/hilton/connector-search.js';
import type {HotelQuery} from '../src/types.js';
import {FixtureOperation, json, type CatalogRow, type Scenario, type SentRequest} from './fixtures/hilton-connector.js';
import {ConnectorError} from '../../browser-extension/src/hotel/connector/transport/wire.js';

const query: HotelQuery = {source: 'hilton', profile: 'synthetic', destination: 'Miami, FL, United States', checkIn: '2026-11-23', checkOut: '2026-11-26', occupancy: [{adults: 1, childAges: []}], currency: 'USD', payments: ['cash', 'points', 'cash_points']};
const request = (payments: HotelQuery['payments']): HiltonPriceRequest => { const {source: _s, profile, ...q} = query; return {source: 'hilton', profile, action: 'search-prices-v2', query: {...q, payments}, maxDistanceKm: 48.28032, name: null, brand: null}; };
const six: CatalogRow[] = Array.from({length: 6}, (_, i) => ({ctyhocn: 'MIA' + String.fromCharCode(65 + i) + 'AHX', miles: 1 + i}));
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
async function scan(scenario: Scenario, payments: HotelQuery['payments'] = ['cash', 'points']) {
    let inFlight = 0, peak = 0;
    const op = new FixtureOperation({rows: six, ...scenario, pricing: (async (r: SentRequest, i: number, page: any) => {
        inFlight++; peak = Math.max(peak, inFlight);
        try { await sleep(15); return await scenario.pricing?.(r, i, page); } finally { inFlight--; }
    }) as Scenario['pricing']});
    try { return {raw: await searchHiltonPrices(op, request(payments)), op, peak}; } finally { op.close(); }
}
const code = (r: SentRequest) => r.url.searchParams.get('ctyhocn');

test('three production lanes price every hotel and keep their reads and captures bounded', async () => {
    const parallel = await scan({});
    assert.equal(parallel.raw.status, 'complete');
    assert.equal(parallel.raw.hotels.length, six.length);
    assert.equal(parallel.peak, 3, 'three hotels in flight');
    assert.equal(hiltonReadsInFlight, 5);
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
    const parallel = await scan(scenario, ['cash', 'cash_points']);
    assert.equal(parallel.raw.status, 'partial');
    assert.equal(parallel.raw.scan.attempts.stopReason, 'provider-failure');
    assert.deepEqual(parallel.raw.hotels.map(h => h.code), [six[0]!.ctyhocn, six[1]!.ctyhocn]);
});

// Live (bbb50f2, lanes 3): regressions for the observed failure shapes.
const pricingEndpoints = new Set(['hilton.availability', 'hilton.rooms', 'hilton.payment']);
async function defaultsScan(prepare: (op: FixtureOperation) => void = () => {}, wrap?: (call: FixtureOperation['call']) => FixtureOperation['call']) {
    let inFlight = 0, peak = 0;
    const op = new FixtureOperation({rows: six, pricing: (async () => {
        inFlight++; peak = Math.max(peak, inFlight);
        try { await sleep(15); return undefined as unknown as Response; } finally { inFlight--; }
    }) as Scenario['pricing']});
    prepare(op);
    if (wrap) { const call = op.call.bind(op) as FixtureOperation['call']; (op as any).call = wrap(call); }
    try { return {raw: await searchHiltonPrices(op, request(['cash', 'points'])), op, peak}; } finally { op.close(); }
}

test('three lanes fit the operation budget late in a long run: pricing reads reserve a bounded body', async () => {
    // Live seq426: ~2.3 MB of retained command bytes plus three 2 MiB pricing reservations exceeded 8 MiB.
    const {raw, peak} = await defaultsScan(op => { op.budget.publicBytes = 2_400_000; });
    assert.equal(raw.status, 'complete');
    assert.equal(peak, 3, 'three pricing reads in flight');
    assert.equal(raw.hotels.length, six.length);
});

test('each document\'s first pricing fetch gets the pricing slot lifetime; every pricing fetch bounds its body', async () => {
    // Live seq140/142/153 (and lanes-1 seq546): the slot expired with its opening fetch's ~15 s deadline.
    const sent: {document: string; timeoutMs?: number; maxBodyBytes?: number}[] = [];
    const {raw} = await defaultsScan(undefined, call => ((method: any, params: any, options: any) => {
        if (method === 'fetch.read' && pricingEndpoints.has(params.endpoint)) sent.push({document: params.document.id, timeoutMs: options?.timeoutMs, maxBodyBytes: params.maxBodyBytes});
        return call(method, params, options);
    }) as any);
    assert.equal(raw.status, 'complete');
    assert.ok(sent.length > 0);
    assert.ok(sent.every(s => s.maxBodyBytes === 262144));
    const seen = new Set<string>();
    for (const s of sent) {
        if (!seen.has(s.document)) { seen.add(s.document); assert.ok(s.timeoutMs! > 15000, 'opening fetch: ' + s.timeoutMs); }
        else assert.ok(s.timeoutMs! <= 15000, 'later fetch: ' + s.timeoutMs);
    }
    assert.equal(seen.size, six.length);
});

test('a document probe that misses its reply bound is polled again, not a whole-search failure', async () => {
    // Live seq427: hotel 11's post-pricing probe timed out and the search ended NETWORK_ERROR.
    const baseline = await defaultsScan();
    let payments = 0, missed = 0;
    const {raw} = await defaultsScan(undefined, call => (async (method: any, params: any, options: any) => {
        if (method === 'fetch.read' && params.endpoint === 'hilton.payment') payments++;
        if (method === 'document.probe' && payments > 0 && missed < 2) { missed++; throw new ConnectorError('timeout'); }
        return call(method, params, options);
    }) as any);
    assert.equal(missed, 2);
    assert.equal(raw.status, 'complete');
    assert.deepEqual(raw.hotels, baseline.raw.hotels);
});
