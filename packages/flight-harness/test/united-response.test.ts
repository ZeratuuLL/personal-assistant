import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { parseUnitedInitialResponse } from '../src/providers/united-response.js';
import { applyFilters, perPerson } from '../src/filters.js';
import { renderResults } from '../src/render.js';
import type { FlightSearch } from '../src/types.js';

const raw = fs.readFileSync(new URL('./fixtures/united-initial.json', import.meta.url), 'utf8');
const query: FlightSearch = { provider: 'united', profile: 'fixture_account', origin: 'SEA', destination: 'SFO', depart: '2026-11-09', returnDate: '2026-11-11', adults: 1, children: 0, points: false };
// Synthetic capture time, explicitly supplied rather than inferred from today's clock.
const capturedAt = '2026-09-07T00:00:00.000Z';
const parse = (value = raw, q = query) => parseUnitedInitialResponse(value, q, capturedAt);
function mutate(change: (events: any[]) => void): string {
  const events = JSON.parse(raw); change(events); return JSON.stringify(events);
}
const unexpected = (value: string) => assert.throws(() => parse(value), { code: 'UNEXPECTED_RESPONSE' });

test('United initial options retain connections, next-day arrival and all nested families', () => {
  const result = parse();
  assert.equal(result.outbound.length, 13);
  assert.equal(result.outbound.filter(x => x.stops === 0).length, 8);
  assert.equal(result.outbound.filter(x => x.stops === 1).length, 5);
  const connection = result.outbound.find(x => x.durationMinutes === 317)!;
  assert.deepEqual(connection.segments.map(x => x.flightNumber), ['UA 6053', 'UA 1905']);
  assert.equal(connection.segments[0]!.departure, '2026-11-09T06:00:00-08:00');
  assert.equal(connection.segments[1]!.arrival, '2026-11-09T11:17:00-08:00');
  assert.equal(connection.duration, '5h 17m');
  const overnight = result.outbound.find(x => x.durationMinutes === 336)!;
  assert.equal(overnight.segments[1]!.arrival, '2026-11-10T00:06:00-08:00');
  assert.deepEqual(result.outbound[0]!.fares.map(f => f.product), [
    'ECO-BASIC', 'ECONOMY', 'ECONOMY-UNRESTRICTED', 'ECONOMY-MERCH-EPLUS',
    'ECONOMY-UNRESTRICTED-MERCH-EPLUS', 'MIN-BUSINESS-OR-FIRST', 'MIN-BUSINESS-OR-FIRST-UNRESTRICTED',
  ]);
  assert.equal(result.coverage, 'initial-results');
  assert.equal(result.inbound, undefined);
  assert.equal(result.outbound.some(x => x.returnSegments), false);
  assert.equal(result.searchedAt, capturedAt);
});

test('unknown pricing units cannot become displayed, filtered or sortable cash', () => {
  const result = parse();
  const prices = result.unresolvedPrices.filter(p => p.option === 0);
  assert.deepEqual(prices.map(x => x.amount), [137, 217, 287, 372, 442, 437, 737]);
  for (const option of result.outbound) for (const fare of option.fares) {
    assert.equal(fare.tier, undefined);
    assert.equal(fare.cash, undefined);
    assert.equal(fare.priceKind, undefined);
    assert.equal(fare.priceBasis, 'unknown');
    assert.equal(fare.priceScope, 'unknown');
    assert.equal(perPerson(fare), undefined);
    assert.equal(fare.currency, 'USD');
  }
  const rendered = renderResults(result);
  assert.match(rendered, /price not displayed/);
  assert.doesNotMatch(rendered, /\$\d|per person|from \d/);
  assert.equal(applyFilters(result, { maxCash: 10000, currency: 'USD' }).outbound.length, 0);
  assert.equal(applyFilters(result, { product: { op: '>=', value: 'Main' } }).outbound.length, 0);
  assert.equal(applyFilters(result, { stops: { op: '=', value: 0 } }).outbound.length, 8);
});

test('only amount is retained and currency is validated from the response', () => {
  const result = parse(mutate(events => {
    const price = events.find(x => x.type === 'flightOption').flight.products[0].prices[0];
    price.amountAllPax = 9876543; price.amountBase = 1111111; price.amountBySlice = 2222222;
    price.currency = 'CAD';
  }));
  assert.deepEqual(result.unresolvedPrices[0], { option: 0, fare: 0, amount: 137, currency: 'CAD' });
  assert.doesNotMatch(JSON.stringify(result), /9876543|1111111|2222222/);
});

test('multiple currencies retain distinct unresolved amounts and correct fare indexes', () => {
  const result = parse(mutate(e => {
    e[2].flight.products[0].prices.push({ pricingType: 'Fare', currency: 'CAD', amount: 190.25 });
  }));
  assert.deepEqual(result.outbound[0]!.fares.slice(0, 3).map(f => [f.product, f.currency]), [
    ['ECO-BASIC', 'USD'], ['ECO-BASIC', 'CAD'], ['ECONOMY', 'USD'],
  ]);
  assert.deepEqual(result.unresolvedPrices.slice(0, 3), [
    { option: 0, fare: 0, amount: 137, currency: 'USD' },
    { option: 0, fare: 1, amount: 190.25, currency: 'CAD' },
    { option: 0, fare: 2, amount: 217, currency: 'USD' },
  ]);
  assert.equal(result.outbound[0]!.fares.some(f => f.cash !== undefined), false);
});

test('provider errors, missing/duplicate markers and late category events reject the stream', () => {
  unexpected(mutate(e => { e.pop(); }));
  unexpected(mutate(e => { e.splice(e.findIndex(x => x.type === 'progress'), 1); }));
  unexpected(mutate(e => { e.push({ type: 'error', message: 'private sentinel' }); }));
  unexpected(mutate(e => { e.push(e.at(-1)); }));
  unexpected(mutate(e => { e.push(e.find(x => x.type === 'flightOption')); }));
  unexpected(mutate(e => { e.at(-1).status = 'Failed'; }));
  unexpected(mutate(e => { e.unshift({ ...e[0] }); }));
  unexpected(mutate(e => { e[0].status = 'failure'; }));
});

test('route, date and trip metadata must match the query exactly', () => {
  for (const change of [
    (e: any[]) => { e[0].origin = 'LAX'; },
    (e: any[]) => { e[0].departDate = '2026-11-10'; },
    (e: any[]) => { e[0].tripSummary[1].departDate = '2026-11-12'; },
    (e: any[]) => { e[0].tripSummary[0].destination = 'LAX'; },
    (e: any[]) => { e[0].tripSummary.push(e[0].tripSummary[0]); },
    (e: any[]) => { e[0].tripNumber = 2; },
    (e: any[]) => { e[2].flight.destination = 'LAX'; },
    (e: any[]) => { e[2].flight.departDateTime = '2026-11-10 07:00'; },
  ]) unexpected(mutate(change));
});

test('elapsed times, timezone offsets, dates and connected airports are checked', () => {
  for (const change of [
    (f: any) => { f.travelMinutesTotal += 1; },
    (f: any) => { f.travelMinutes += 1; },
    (f: any) => { f.destTimezoneOffset = -7; },
    (f: any) => { f.orgTimezoneOffset = 15; },
    (f: any) => { f.orgTimezoneOffset = 1.001; },
    (f: any) => { f.destinationDateTime = '2026-02-30 09:19'; },
    (f: any) => { f.departDateTime = '2026-11-09 25:00'; },
  ]) unexpected(mutate(e => change(e[2].flight)));
  unexpected(mutate(e => { e.find(x => x.flight?.connections.length).flight.connections[0].origin = 'DEN'; }));
  unexpected(mutate(e => {
    const c = e.find(x => x.flight?.connections.length).flight.connections[0];
    c.departDateTime = '2026-11-09 08:41'; c.travelMinutes += 60;
  }));
  // Same instants with a different valid explicit offset still normalize correctly.
  const shifted = parse(mutate(e => {
    e[2].flight.destinationDateTime = '2026-11-09 10:19'; e[2].flight.destTimezoneOffset = -7;
  }));
  assert.equal(shifted.outbound[0]!.durationMinutes, 139);
});

test('malformed fares are rejected rather than assigned guessed prices or families', () => {
  for (const change of [
    (p: any) => { delete p.prices[0].currency; },
    (p: any) => { p.prices[0].currency = 'usd'; },
    (p: any) => { p.prices[0].amount = -1; },
    (p: any) => { p.prices[0].amount = '137'; },
    (p: any) => { p.prices[0].pricingType = 'Miles'; },
    (p: any) => { p.fareFamily = 'UNKNOWN-FAMILY'; },
    (p: any) => { p.isElf = 'true'; },
    (p: any) => { p.refundableIndicator = true; p.nonRefundableIndicator = true; },
  ]) unexpected(mutate(e => change(e[2].flight.products[0])));
  const noPrice = parse(mutate(e => { e[2].flight.products[0].prices = []; }));
  assert.equal(noPrice.outbound[0]!.fares[0]!.available, false);
  assert.equal(noPrice.unresolvedPrices.some(p => p.option === 0 && p.fare === 0), false);
});

test('unsupported passenger, points, one-way and selected-outbound inputs fail locally', () => {
  for (const changes of [
    { adults: 2 }, { children: 1 }, { points: true }, { returnDate: undefined },
    { outboundFlight: 'UA499' }, { outboundFare: 'Main' as const }, { provider: 'delta' as const },
    { depart: '2026-02-30' }, { returnDate: '2026-11-08' },
  ]) assert.throws(() => parse(raw, { ...query, ...changes }), { code: 'INVALID_INPUT' });
  assert.throws(() => parseUnitedInitialResponse(raw, query, '2026-02-30T00:00:00Z'), { code: 'INVALID_INPUT' });
});

test('malformed, oversized, excessively deep or large event arrays are bounded', () => {
  unexpected(raw.slice(0, -10));
  unexpected('<html>not flight data</html>');
  unexpected(' '.repeat(8 * 1024 * 1024 + 1));
  unexpected(JSON.stringify(Array.from({ length: 2049 }, () => ({ type: 'progress' }))));
  unexpected(mutate(e => { let nested: any = {}; e[0].unknown = nested; for (let i = 0; i < 40; i++) nested = nested.child = {}; }));
  unexpected(mutate(e => { e[0].unknown = Array.from({ length: 200001 }, () => 0); }));
  unexpected(mutate(e => { e[2].flight.products = Array(65).fill(e[2].flight.products[0]); }));
});

test('source-only IDs and unknown private values never escape the projection', () => {
  const result = parse(mutate(events => {
    for (const e of events) {
      e.sessionId = 'PRIVATE_SENTINEL'; e.cart = { id: 'PRIVATE_SENTINEL' }; e.seq = 'PRIVATE_SENTINEL';
      if (e.flight) { e.flight.token = 'PRIVATE_SENTINEL'; e.flight.products[0].private = 'PRIVATE_SENTINEL'; }
    }
  }));
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE_SENTINEL|sessionId|"cart"|"seq"|"token"/);
});
