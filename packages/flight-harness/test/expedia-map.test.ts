import test from 'node:test';
import assert from 'node:assert/strict';
import { toRequest, toResult, unsupported, expediaNonexhaustiveNote, type ExpediaQuery } from '../src/providers/expedia-map.js';
import { applyFilters, comparison, productFilter, timeWindow, type Filters } from '../src/filters.js';
import type { SearchResult } from '../src/types.js';
import type { FlightLeg, FlightResult, SearchFlightsResponse } from '../../expedia/src/types.js';

// Hand-built shapes from the documented types. Only the field names and types of one
// live response were observed (the no-carrier case below); every value here is synthetic.
const oneWay: ExpediaQuery = { profile: 'fixture', origin: 'SEA', destination: 'SFO', depart: '2027-02-10', adults: 2, children: 0, points: false };
const roundTrip: ExpediaQuery = { ...oneWay, returnDate: '2027-02-14' };
const leg = (from: string, to: string, day: string, via?: string): FlightLeg => via ? {
  departure: from, arrival: to, duration_minutes: 290, stops: 1, segments: [
    { carrier: 'AS', flight_number: 'AS100', departure_airport: from, arrival_airport: via, departure_time: `${day}T06:00:00-08:00`, arrival_time: `${day}T07:30:00-08:00`, duration_minutes: 90 },
    { carrier: 'AS', flight_number: 'AS200', departure_airport: via, arrival_airport: to, departure_time: `${day}T08:45:00-08:00`, arrival_time: `${day}T10:50:00-08:00`, duration_minutes: 125 },
  ],
} : {
  departure: from, arrival: to, duration_minutes: 125, stops: 0, segments: [
    { carrier: 'UA', flight_number: 'UA555', departure_airport: from, arrival_airport: to, departure_time: `${day}T09:15`, arrival_time: `${day}T11:20`, duration_minutes: 125 },
  ],
};
const offer = (over: Partial<FlightResult> = {}): FlightResult => ({
  offer_id: 'o1', airline: { code: 'UA', name: 'United' }, cabin_class: 'ECONOMY',
  price: { amount_total: 401.2, amount_per_person: 205.6, currency: 'USD', taxes_included: true },
  outbound: leg('SEA', 'SFO', '2027-02-10'), deeplink_url: 'https://www.expedia.com/Flights-Search?offer=o1&x=1',
  baggage_included: false, seat_selection_included: false, ...over,
});
const response = (results: FlightResult[], over: Partial<SearchFlightsResponse> = {}): SearchFlightsResponse => ({
  request_id: 'r', trace_id: 't', cached: false, cache_ttl_seconds: 300,
  origin: { code: 'SEA', label: 'Seattle' }, destination: { code: 'SFO', label: 'San Francisco' }, departure_date: '2027-02-10',
  party: { adults: 2, children: 0, infants_lap: 0, infants_seat: 0 }, currency: 'USD', result_count: results.length, warnings: [], results, ...over,
});
const mapped = (q: ExpediaQuery, results: FlightResult[], filters: Filters = {}, over: Partial<SearchFlightsResponse> = {}): SearchResult => {
  const request = toRequest(q, filters);
  // The test attaches a catalogued provider only because SearchResult requires one; the caller owns this glue.
  return { query: { ...q, provider: 'united' }, ...toResult(response(results, over), request, '2026-12-07T00:00:00Z') };
};

test('unsupported rejects points, children, selected outbounds, non-exact cabins and operating-airline restrictions', () => {
  assert.equal(unsupported({ ...oneWay, points: true }), 'points');
  assert.equal(unsupported(oneWay, { maxPoints: 1000 }), 'points');
  assert.equal(unsupported({ ...oneWay, children: 1 }), 'children');
  assert.equal(unsupported({ ...roundTrip, outboundFlight: 'UA555', outboundFare: 'Economy' }), 'selected-outbound');
  for (const cabin of ['=Saver', '>=Main', '<=First', '>Saver']) assert.equal(unsupported(oneWay, { product: productFilter(cabin) }), 'cabin', cabin);
  assert.equal(unsupported(oneWay, { airlines: ['UA'] }), 'operating-airline');
  const local: Filters = { stops: comparison('>=1'), outboundDeparture: timeWindow('06:00-12:00'), maxCash: 300, currency: 'USD', maxDuration: 400, minLayover: 30, excludeConnections: ['LAX'], sort: 'departure', limit: 5 };
  for (const cabin of ['=Main', '=First']) assert.equal(unsupported(roundTrip, { ...local, product: productFilter(cabin) }), undefined, cabin);
  assert.throws(() => toRequest(oneWay, { airlines: ['UA'] }), { code: 'UNSUPPORTED_SEARCH' });
});

test('toRequest sends only the query and provider-supported meanings', () => {
  assert.deepEqual(toRequest(oneWay), { origin: 'SEA', destination: 'SFO', departure_date: '2027-02-10', adults: 2, limit: 25 });
  assert.deepEqual(toRequest(roundTrip, { product: productFilter('=Main'), stops: comparison('<=1'), sort: 'price', currency: 'EUR', maxCash: 300, limit: 3 }), {
    origin: 'SEA', destination: 'SFO', departure_date: '2027-02-10', return_date: '2027-02-14', adults: 2, limit: 25,
    cabin_class: 'ECONOMY', filters: { max_stops: 1, exclude_basic_economy: true }, sort: 'PRICE', currency: 'EUR',
  });
  assert.deepEqual(toRequest(oneWay, { product: productFilter('=First'), stops: comparison('<2'), sort: 'duration' }), { ...toRequest(oneWay), cabin_class: 'FIRST', filters: { max_stops: 1 }, sort: 'DURATION' });
  // Lower bounds, impossible bounds and the local departure sort have no provider equivalent.
  for (const s of ['>=1', '>0', '<0', '=6']) assert.deepEqual(toRequest(oneWay, { stops: comparison(s), sort: 'departure' }), toRequest(oneWay), s);
});

test('one-way offers keep provider times, airports, carriers, durations and the per-person amount without arithmetic', () => {
  const source = leg('SEA', 'SFO', '2027-02-10', 'PDX');
  const r = mapped(oneWay, [offer({ outbound: source })]);
  const o = r.outbound[0]!;
  assert.equal(r.coverage, 'complete');
  assert.deepEqual(o.segments, [
    { marketingAirline: 'AS', flightNumber: 'AS100', origin: 'SEA', destination: 'PDX', departure: '2027-02-10T06:00:00-08:00', arrival: '2027-02-10T07:30:00-08:00' },
    { marketingAirline: 'AS', flightNumber: 'AS200', origin: 'PDX', destination: 'SFO', departure: '2027-02-10T08:45:00-08:00', arrival: '2027-02-10T10:50:00-08:00' },
  ]);
  assert.deepEqual(o.segments.map(s => [s.departure, s.arrival]), source.segments.map(s => [s.departure_time, s.arrival_time]));
  assert.equal(o.timeBasis, 'airport-local');
  assert.deepEqual([o.durationMinutes, o.duration, o.layoverMinutes, o.stops, o.returnSegments], [290, '4h 50m', [75], 1, undefined]);
  assert.deepEqual(o.fares, [{
    product: 'ECONOMY', priceKind: 'itinerary', priceBasis: 'per-person', priceScope: 'one-way', available: true, cash: 205.6, currency: 'USD',
    indicators: ['reported total for 2 adult(s): $401.20', 'taxes included', 'bags not included; extra fees may apply'],
    link: 'https://www.expedia.com/Flights-Search?offer=o1&x=1',
  }]);
});

test('segments without a carrier take the designator their own flight number leads with', () => {
  // The observed shape: no `carrier` on any segment, `airline: {code, name}` on the offer,
  // flight numbers that already start with the carrier code.
  const withoutCarrier = (l: FlightLeg): FlightLeg => JSON.parse(JSON.stringify(l, (key, value) => key === 'carrier' ? undefined : value));
  const source = withoutCarrier(leg('SEA', 'SFO', '2027-02-10', 'PDX'));
  assert.deepEqual(source.segments.map(s => Object.keys(s).sort()), Array(2).fill(['arrival_airport', 'arrival_time', 'departure_airport', 'departure_time', 'duration_minutes', 'flight_number']));
  const synthetic = { code: 'AS', name: 'Synthetic Air' };
  const o = mapped(oneWay, [offer({ airline: synthetic, outbound: source })]).outbound[0]!;
  assert.deepEqual(o.segments.map(s => [s.marketingAirline, s.operatingAirline, s.operatingCarrier]), [['AS', undefined, undefined], ['AS', undefined, undefined]]);
  assert.deepEqual(o.segments.map(s => s.flightNumber), source.segments.map(s => s.flight_number));
  const back = mapped(roundTrip, [offer({ airline: synthetic, outbound: source, return: withoutCarrier(leg('SFO', 'SEA', '2027-02-14', 'PDX')) })]).outbound[0]!;
  assert.deepEqual(back.returnSegments!.map(s => [s.marketingAirline, s.flightNumber]), [['AS', 'AS100'], ['AS', 'AS200']]);
  // A carrier the segment does supply is still kept as sent, whatever the offer names.
  assert.equal(mapped(oneWay, [offer({ airline: { code: 'ZZ', name: 'Synthetic Air' } })]).outbound[0]!.segments[0]!.marketingAirline, 'UA');
  // With no carrier supplied, a segment's designator is read from its own number: two characters or
  // three letters, then any spaces or hyphens, then a digit. The number itself is never changed.
  const numbered = (number: string, l = withoutCarrier(leg('SEA', 'SFO', '2027-02-10'))): FlightLeg => { l.segments[0]!.flight_number = number; return l; };
  for (const [number, code] of [['AS100', 'AS'], ['AS 7', 'AS'], ['AS-100', 'AS'], ['AS12345', 'AS'], ['AS100A', 'AS'], ['B6123', 'B6'], ['9K45', '9K'], ['ASA100', 'ASA']] as const) {
    const s = mapped(oneWay, [offer({ airline: synthetic, outbound: numbered(number) })]).outbound[0]!.segments[0]!;
    assert.deepEqual([s.marketingAirline, s.flightNumber, s.operatingAirline, s.operatingCarrier], [code, number, undefined, undefined]);
  }
  // A mixed-carrier itinerary keeps each segment's own designator, outbound and return, whatever the offer names.
  const mixed = withoutCarrier(leg('SEA', 'SFO', '2027-02-10', 'PDX')); mixed.segments[1]!.flight_number = 'UA200';
  const mixedBack = withoutCarrier(leg('SFO', 'SEA', '2027-02-14', 'PDX')); mixedBack.segments[0]!.flight_number = 'UA300';
  const m = mapped(roundTrip, [offer({ airline: synthetic, outbound: mixed, return: mixedBack })]).outbound[0]!;
  assert.deepEqual(m.segments.map(s => [s.marketingAirline, s.flightNumber]), [['AS', 'AS100'], ['UA', 'UA200']]);
  assert.deepEqual(m.returnSegments!.map(s => [s.marketingAirline, s.flightNumber]), [['UA', 'UA300'], ['AS', 'AS200']]);
  assert.deepEqual([...m.segments, ...m.returnSegments!].map(s => s.flightNumber), [...mixed.segments, ...mixedBack.segments].map(s => s.flight_number));
  assert.deepEqual([...m.segments, ...m.returnSegments!].map(s => [s.operatingAirline, s.operatingCarrier]), Array(4).fill([undefined, undefined]));
  // The offer's airline is not a segment fact: it is neither used nor required.
  for (const airline of [{ code: 'ZZ', name: 'Synthetic Air' }, undefined, null]) {
    const s = mapped(oneWay, [offer({ airline: airline as unknown as FlightResult['airline'], outbound: numbered('UA100') })]).outbound[0]!.segments[0]!;
    assert.deepEqual([s.marketingAirline, s.flightNumber], ['UA', 'UA100']);
  }
  const request = toRequest(oneWay), rtRequest = toRequest(roundTrip);
  const reject = (resp: SearchFlightsResponse, req = request, label = '') => assert.throws(() => toResult(resp, req), { code: 'UNEXPECTED_RESPONSE', reason: 'carrier' }, label);
  // A bare or unrecognized number with no supplied carrier states no carrier, outbound or return.
  for (const number of ['100', 'AS', 'ASAA100', 'as100', '1A', 'AS.100']) {
    reject(response([offer({ airline: synthetic, outbound: numbered(number) })]), request, number);
    reject(response([offer({ airline: synthetic, outbound: source, return: numbered(number, withoutCarrier(leg('SFO', 'SEA', '2027-02-14'))) })]), rtRequest, number);
  }
  // A blank carrier a segment does send is still malformed, not absent.
  const blank = leg('SEA', 'SFO', '2027-02-10'); blank.segments[0]!.carrier = ' ';
  reject(response([offer({ airline: synthetic, outbound: blank })]));
});

test('offers that do not start and end at the requested airports are omitted before the display limit', () => {
  // Observed live: one valid nearby-airport offer among offers for the requested airport. Every value here is synthetic.
  const cheap = { amount_total: 100, amount_per_person: 50, currency: 'USD', taxes_included: true };
  const mixedLeg = (from: string, to: string, day: string) => { const l = leg(from, to, day, 'PDX'); l.segments[1]!.carrier = 'UA'; l.segments[1]!.flight_number = 'UA200'; return l; };
  const nearby = offer({ offer_id: 'near', price: cheap, outbound: leg('PAE', 'SFO', '2027-02-10'), deeplink_url: 'https://www.expedia.com/near' });
  const elsewhere = offer({ offer_id: 'far', price: cheap, outbound: leg('SEA', 'OAK', '2027-02-10', 'PDX'), deeplink_url: 'https://www.expedia.com/far' });
  const kept = [offer({ offer_id: 'mixed', outbound: mixedLeg('SEA', 'SFO', '2027-02-10') }), offer()];
  const r = mapped(oneWay, [nearby, kept[0]!, elsewhere, kept[1]!]);
  // Matching itineraries keep their order and every mapped field, including mixed carriers.
  assert.deepEqual(r.outbound, mapped(oneWay, kept).outbound);
  assert.deepEqual(r.outbound.map(o => o.segments.map(s => [s.marketingAirline, s.flightNumber, s.origin, s.destination])), [
    [['AS', 'AS100', 'SEA', 'PDX'], ['UA', 'UA200', 'PDX', 'SFO']],
    [['UA', 'UA555', 'SEA', 'SFO']],
  ]);
  assert.deepEqual(r.outbound.map(o => [o.fares[0]!.cash, o.fares[0]!.link]), Array(2).fill([205.6, 'https://www.expedia.com/Flights-Search?offer=o1&x=1']));
  // The omitted offers are cheaper, so they would lead a price-sorted, limited display had they been kept.
  const limited = applyFilters(r, { limit: 1 });
  assert.deepEqual([limited.displayLimit, limited.outbound.map(o => [o.segments[0]!.origin, o.segments.at(-1)!.destination])], [1, [['SEA', 'SFO'], ['SEA', 'SFO']]]);
  // Round trips: the outbound must run origin to destination and the return must run back.
  const back = (from: string, to: string) => leg(from, to, '2027-02-14');
  const rt = mapped(roundTrip, [
    offer({ offer_id: 'a', outbound: leg('PAE', 'SFO', '2027-02-10'), return: back('SFO', 'SEA') }),
    offer({ offer_id: 'b', return: back('SFO', 'PAE') }),
    offer({ offer_id: 'c', return: back('OAK', 'SEA') }),
    offer({ offer_id: 'd', return: back('SEA', 'SFO') }),
    offer({ offer_id: 'e', outbound: mixedLeg('SEA', 'SFO', '2027-02-10'), return: mixedLeg('SFO', 'SEA', '2027-02-14') }),
  ]);
  assert.deepEqual(rt.outbound.map(o => [o.segments, o.returnSegments].map(l => l!.map(s => [s.marketingAirline, s.flightNumber, s.origin, s.destination]))), [[
    [['AS', 'AS100', 'SEA', 'PDX'], ['UA', 'UA200', 'PDX', 'SFO']],
    [['AS', 'AS100', 'SFO', 'PDX'], ['UA', 'UA200', 'PDX', 'SEA']],
  ]]);
  // When nothing matches, no flight is shown and the existing local no-match note applies.
  const none = mapped(oneWay, [nearby, elsewhere]);
  assert.deepEqual([none.outbound, none.warnings], [[], [expediaNonexhaustiveNote]]);
  assert.equal(applyFilters(none).warnings.length, 2);
});

test('segment times are the provider text unchanged in every accepted form', () => {
  const forms = ['2027-02-10T09:15', '2027-02-10T09:15:00', '2027-02-10T09:15:00.000', '2027-02-10T09:15-08:00', '2027-02-10T09:15:00+05:30'];
  for (const form of forms) {
    const l = leg('SEA', 'SFO', '2027-02-10'); l.segments[0]!.departure_time = form; l.segments[0]!.arrival_time = form;
    const s = mapped(oneWay, [offer({ outbound: l })]).outbound[0]!.segments[0]!;
    assert.deepEqual([s.departure, s.arrival], [form, form]);
  }
  // The local-clock window reads the same wall time whether or not an offset follows it.
  const offsetLeg = leg('SEA', 'SFO', '2027-02-10'); offsetLeg.segments[0]!.departure_time = '2027-02-10T09:15:00+05:30';
  const r = mapped(oneWay, [offer({ outbound: offsetLeg })]);
  assert.equal(applyFilters(r, { outboundDeparture: timeWindow('09:00-09:30') }).outbound.length, 1);
  assert.equal(applyFilters(r, { outboundDeparture: timeWindow('03:30-04:00') }).outbound.length, 0);
});

test('a layover is asserted only where the next segment leaves the airport just reached', () => {
  const connecting = (arrive: string, depart: string) => {
    const l = leg('SEA', 'SFO', '2027-02-10', 'JFK'); l.segments[0]!.arrival_airport = arrive; l.segments[1]!.departure_airport = depart;
    l.segments[0]!.arrival_time = '2027-02-10T14:00'; l.segments[1]!.departure_time = '2027-02-10T19:00';
    return l;
  };
  assert.deepEqual(mapped(oneWay, [offer({ outbound: connecting('JFK', 'JFK') })]).outbound[0]!.layoverMinutes, [300]);
  const request = toRequest(oneWay), rtRequest = toRequest(roundTrip);
  // JFK arrival then LAX departure is not a 300-minute layover.
  assert.throws(() => toResult(response([offer({ outbound: connecting('JFK', 'LAX') })]), request), { code: 'UNEXPECTED_RESPONSE' });
  assert.throws(() => toResult(response([offer({ return: connecting('JFK', 'LAX') })]), rtRequest), { code: 'UNEXPECTED_RESPONSE' });
});

test('layovers use offsets when both ends carry them and the local clock otherwise', () => {
  const l = leg('SEA', 'SFO', '2027-03-14', 'PDX');
  // US DST starts 02:00 on 2027-03-14: 01:30-08:00 to 03:10-07:00 is 40 real minutes, 100 on the clock.
  l.segments[0]!.arrival_time = '2027-03-14T01:30:00-08:00'; l.segments[1]!.departure_time = '2027-03-14T03:10:00-07:00';
  assert.deepEqual(mapped(oneWay, [offer({ outbound: l })]).outbound[0]!.layoverMinutes, [40]);
  l.segments[1]!.departure_time = '2027-03-14T03:10';
  assert.deepEqual(mapped(oneWay, [offer({ outbound: l })]).outbound[0]!.layoverMinutes, [100]);
});

test('round-trip offers are complete itineraries with return legs and round-trip scope', () => {
  const r = mapped(roundTrip, [offer({ return: leg('SFO', 'SEA', '2027-02-14', 'PDX') })]);
  const o = r.outbound[0]!;
  assert.equal(r.inbound, undefined);
  assert.deepEqual(o.returnSegments!.map(s => [s.flightNumber, s.origin, s.destination, s.departure]), [['AS100', 'SFO', 'PDX', '2027-02-14T06:00:00-08:00'], ['AS200', 'PDX', 'SEA', '2027-02-14T08:45:00-08:00']]);
  assert.deepEqual([o.returnDurationMinutes, o.returnLayoverMinutes, o.fares[0]!.priceScope], [290, [75], 'round-trip']);
  assert.equal(applyFilters(r, { returnDeparture: timeWindow('05:00-07:00') }).outbound.length, 1);
  assert.equal(applyFilters(r, { returnDeparture: timeWindow('07:00-09:00') }).outbound.length, 0);
  assert.equal(applyFilters(r, { excludeConnections: ['PDX'] }).outbound.length, 0);
});

test('tiers follow the returned cabin and whether basic economy was excluded', () => {
  const cabins = ['ECONOMY', 'Premium Economy', 'BUSINESS', 'FIRST', 'MIXED'];
  const tiers = (filters: Filters) => mapped(oneWay, cabins.map(cabin_class => offer({ cabin_class })), filters).outbound.map(o => [o.fares[0]!.product, o.fares[0]!.tier]);
  assert.deepEqual(tiers({}), [['ECONOMY', undefined], ['Premium Economy', 'Main'], ['BUSINESS', undefined], ['FIRST', 'First'], ['MIXED', undefined]]);
  assert.deepEqual(tiers({ product: productFilter('=Main') }), [['ECONOMY', 'Main'], ['Premium Economy', 'Main'], ['BUSINESS', undefined], ['FIRST', 'First'], ['MIXED', undefined]]);
  // The existing local cabin filter then keeps only fares whose tier is verified.
  const main = mapped(oneWay, cabins.map(cabin_class => offer({ cabin_class })), { product: productFilter('=Main') });
  assert.deepEqual(applyFilters(main, { product: productFilter('=Main') }).outbound.flatMap(o => o.fares.map(f => f.product)), ['ECONOMY', 'Premium Economy']);
  const first = mapped(oneWay, cabins.map(cabin_class => offer({ cabin_class })), { product: productFilter('=First') });
  assert.deepEqual(applyFilters(first, { product: productFilter('=First') }).outbound.flatMap(o => o.fares.map(f => f.product)), ['FIRST']);
});

test('missing or non-positive per-person amounts stay unpriced; only the returned currency is used', () => {
  const r = mapped(oneWay, [
    offer({ price: null, baggage_included: true }),
    offer({ price: { amount_total: 401.2, amount_per_person: 0, currency: 'USD', taxes_included: false } }),
    offer({ price: { amount_per_person: 200.6 } }),
  ], { currency: 'EUR' }, { currency: null });
  const [none, totalOnly, noCurrency] = r.outbound.map(o => o.fares[0]!);
  assert.deepEqual(none, { product: 'ECONOMY', priceKind: 'itinerary', priceBasis: 'unknown', priceScope: 'one-way', available: true, indicators: ['checked bag included'], link: 'https://www.expedia.com/Flights-Search?offer=o1&x=1' });
  assert.deepEqual([totalOnly!.cash, totalOnly!.priceBasis, totalOnly!.indicators], [undefined, 'unknown', ['reported total for 2 adult(s): $401.20', 'taxes not included', 'bags not included; extra fees may apply']]);
  assert.deepEqual([noCurrency!.cash, noCurrency!.currency, noCurrency!.indicators], [200.6, undefined, ['tax inclusion not reported', 'bags not included; extra fees may apply']]);
  // A price cap cannot accept an amount whose currency Expedia did not state.
  assert.equal(applyFilters(r, { maxCash: 1000, currency: 'EUR' }).outbound.length, 0);
  const bags = mapped(oneWay, [offer({ baggage_included: undefined as unknown as boolean })]).outbound[0]!.fares[0]!.indicators;
  assert.equal(bags!.at(-1), 'baggage inclusion not reported');
  // The response-level currency is also a returned fact.
  assert.equal(mapped(oneWay, [offer({ price: { amount_per_person: 180 } })], {}, { currency: 'CAD' }).outbound[0]!.fares[0]!.currency, 'CAD');
});

test('only https booking links without credentials pass through unchanged', () => {
  for (const deeplink_url of ['http://www.expedia.com/x', 'javascript:alert(1)', 'https://user:pw@www.expedia.com/x', 'https://www.expedia.com/a b', '/relative', null, undefined]) {
    assert.equal(mapped(oneWay, [offer({ deeplink_url })]).outbound[0]!.fares[0]!.link, undefined, String(deeplink_url));
  }
});

test('identical itineraries from separate offers keep each fare and link through existing merging', () => {
  const r = applyFilters(mapped(oneWay, [offer(), offer({ offer_id: 'o2', cabin_class: 'BUSINESS', deeplink_url: 'https://www.expedia.com/o2' })]));
  assert.equal(r.outbound.length, 1);
  assert.deepEqual(r.outbound[0]!.fares.map(f => [f.product, f.link]), [['ECONOMY', 'https://www.expedia.com/Flights-Search?offer=o1&x=1'], ['BUSINESS', 'https://www.expedia.com/o2']]);
});

test('existing local stop, duration, layover and price filters work on mapped airport-local data', () => {
  const r = mapped(oneWay, [offer({ outbound: leg('SEA', 'SFO', '2027-02-10', 'PDX') }), offer()]);
  assert.deepEqual(applyFilters(r, { stops: comparison('0') }).outbound.map(o => o.stops), [0]);
  assert.equal(applyFilters(r, { maxDuration: 289, stops: comparison('1') }).outbound.length, 0);
  assert.equal(applyFilters(r, { minLayover: 76 }).outbound.length, 1);
  assert.equal(applyFilters(r, { maxCash: 205.6, currency: 'USD' }).outbound.length, 2);
  assert.equal(applyFilters(r, { maxCash: 205.59, currency: 'USD' }).outbound.length, 0);
});

test('provider warnings, cache observation and the nonexhaustive note are kept', () => {
  const r = mapped(oneWay, [offer()], {}, { warnings: ['Prices shown in USD'], cached: true, cached_at: '2027-01-01T00:00:00Z' });
  assert.deepEqual(r.warnings, ['Prices shown in USD', 'Expedia returned a cached result from 2027-01-01T00:00:00Z.', expediaNonexhaustiveNote]);
  assert.deepEqual(mapped(oneWay, [offer()]).warnings, [expediaNonexhaustiveNote]);
});

test('synthetic data, contradictory trip shapes and malformed offers never yield flights', () => {
  const request = toRequest(oneWay), rtRequest = toRequest(roundTrip);
  const bad = (change: (l: FlightLeg) => void) => { const l = leg('SEA', 'SFO', '2027-02-10', 'PDX'); change(l); return response([offer({ outbound: l })]); };
  const cases: [SearchFlightsResponse, typeof request][] = [
    [response([offer()], { synthetic: true }), request],
    [response([offer({ return: leg('SFO', 'SEA', '2027-02-14') })]), request],
    [response([offer()]), rtRequest],
    [response([offer()], { party: { adults: 1, children: 0, infants_lap: 0, infants_seat: 0 } }), request],
    [response([offer()], { warnings: [1 as unknown as string] }), request],
    [response([offer({ cabin_class: ' ' })]), request],
    [bad(l => { l.stops = 0; }), request],
    [bad(l => { l.segments[0]!.departure_time = '2027-02-10T06:00:00Z'; }), request],
    [bad(l => { l.segments[0]!.departure_time = '2027-02-30T06:00'; }), request],
    [bad(l => { l.segments[1]!.departure_time = '2027-02-10T07:00:00-08:00'; }), request],
    [bad(l => { l.segments[0]!.departure_airport = 'Seattle'; }), request],
    [bad(l => { l.segments = []; }), request],
  ];
  for (const [i, [resp, req]] of cases.entries()) assert.throws(() => toResult(resp, req), { code: 'UNEXPECTED_RESPONSE' }, `case ${i}`);
  assert.throws(() => toResult(response([]), request), { code: 'NO_RESULTS' });
});
