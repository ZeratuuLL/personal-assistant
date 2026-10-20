import assert from 'node:assert/strict';
import {bounds, methods} from '../../browser-extension/src/hotel/connector/contract.js';
import test from 'node:test';
import {ihgDefinitionListLimit, ihgProfilePriceResultMatchesRequest as ihgPriceResultMatchesRequest, type IhgProfilePriceRequest as IhgPriceRequest} from '../src/providers/ihg/protocol.js';
import {HotelError} from '../src/errors.js';
import {ConnectorError} from '../../browser-extension/src/hotel/connector/transport/wire.js';
import {ihgErrorDisplay} from '../src/providers/ihg/errors.js';
import {ihgFetchBodyBytes, searchIhgConnector, searchIhgPrices} from '../src/providers/ihg/connector-search.js';
import {normalizeIhgHotel, projectIhgPriceResult} from '../src/providers/ihg/normalize.js';
import {renderHotels} from '../src/search.js';
import type {HotelQuery} from '../src/types.js';
import {authenticatedFixture} from './fixtures/result.js';
import {IhgFixtureOperation, json, keyCanary, offersPayload, resolvedLabel, salt, type Scenario} from './fixtures/ihg-connector.js';
import {compareHotels, renderComparison} from '../src/comparison.js';
import {hotelJSON} from '../src/search.js';
import {scanBudgetUnverified} from '../src/distance-scan.js';
import {distanceScanIsTruncated, distanceScanPolicies} from '../src/distance-core.js';

const hotelQuery = (payments: HotelQuery['payments'] = ['cash'], change: Partial<HotelQuery> = {}): HotelQuery => ({source: 'ihg', profile: 'synthetic', destination: 'Miami', checkIn: '2026-11-23', checkOut: '2026-11-25', occupancy: [{adults: 2, childAges: []}], currency: 'USD', payments, ...change});
const request = (change: Partial<IhgPriceRequest> = {}, payments: IhgPriceRequest['query']['payments'] = ['cash']): IhgPriceRequest =>
    ({source: 'ihg', profile: 'synthetic', action: 'search-prices-v2', query: {destination: 'Miami', checkIn: '2026-11-23', checkOut: '2026-11-25', adults: 2, currency: 'USD', payments}, maxDistanceKm: 48.28032, name: null, brand: null, ...change});
const fast = {pause: async () => {}, configWaitMs: 50};
async function run(scenario: Scenario, req = request(), options = {}) {
    const op = new IhgFixtureOperation(scenario);
    try { return {raw: await searchIhgPrices(op, req, {...fast, ...options}), op}; } finally { op.close(); }
}
const bodyBytes = (value: string) => new TextEncoder().encode(value).byteLength;
/** A source-shaped JSON response whose unprojected provider fields bring the raw body to
 * exactly `target` bytes. The connector budgets the whole response before projection. */
function sizedJson(body: any, target: number): Response {
    const value = structuredClone(body), owner = Array.isArray(value) ? value[0] : value;
    assert.ok(owner && typeof owner === 'object');
    owner.providerEnvelope = '';
    const empty = JSON.stringify(value), padding = target - bodyBytes(empty);
    assert.ok(padding >= 0, `body already exceeds ${target} bytes`);
    owner.providerEnvelope = 'x'.repeat(padding);
    const text = JSON.stringify(value);
    assert.equal(bodyBytes(text), target);
    return new Response(text, {headers: {'content-type': 'application/json'}});
}
/** Match the largest logged offers shape: 13 products and 35 rate plans. The debug logger
 * truncates before recording a raw byte count, so the target body size remains an estimate. */
function realisticOffers(code: string): any {
    const value = offersPayload({code, rewards: true}), hotel = value.hotels[0];
    const product = hotel.productDefinitions[0], plan = hotel.ratePlanDefinitions[0];
    hotel.productDefinitions = Array.from({length: 13}, (_, index) => ({...product,
        inventoryTypeCode: index === 0 ? 'KING' : `ROOM${String(index).padStart(2, '0')}`,
        productCode: index === 0 ? 'SR' : `P${String(index).padStart(2, '0')}`,
        inventoryTypeName: `IHG room type ${index}`,
        description: `Production-shaped room description ${index}`,
    }));
    hotel.ratePlanDefinitions = [plan, hotel.ratePlanDefinitions[1], ...Array.from({length: 33}, (_, index) => ({
        code: `R${String(index).padStart(3, '0')}`,
        name: `IHG rate plan ${index}`,
        providerDescription: `Production-shaped rate description ${index}`,
        additionalDescriptions: {longRateName: `Long rate name ${index}`},
        isRewardNight: false, areAmountsConfidential: false, isPackage: false, isLoyaltyIdRequired: false,
    }))];
    return value;
}
/** Profile-session search needs no binding: the operation as it is. */
const bound = (op: IhgFixtureOperation) => op;

test('destination, redirect, catalog and offers produce a request-matching, distance-ordered result', async () => {
    const {raw, op} = await run({hotels: [{code: 'MIAFR', km: 90}, {code: 'MIABC', km: 4}, {code: 'MIAM2', miles: 2}, {code: 'MIAUK'}]});
    assert.equal(raw.status, 'complete');
    assert.equal(raw.phase, 'completed');
    assert.equal(raw.resolvedDestination, resolvedLabel);
    assert.deepEqual(raw.hotels.map(h => [h.code, Math.round(h.distanceKm! * 100) / 100]), [['MIAM2', 3.22], ['MIABC', 4]]);
    assert.deepEqual(raw.scanCoverage!.catalog, {hotels: 4, matching: 4, withinDistance: 2, distanceUnknown: 1, extent: 'requested-radius', stopReason: 'completed'});
    assert.deepEqual(raw.scanCoverage!.attempts, {attempted: 2, noVerifiedPrice: 0, failed: 0, stopReason: 'completed'});
    assert.equal(ihgPriceResultMatchesRequest(raw, request()), true);
    assert.equal(op.closed.length, 1, 'the search tab is closed');
    // The wire requests are the 0.3 ones: credentials omitted on the public lookups, included on the account reads.
    const [first, second] = op.log.destinations, [redirect] = op.log.redirects, [catalog] = op.log.catalogs;
    assert.equal(first!.url.searchParams.get('destination'), 'Miami');
    assert.equal(first!.url.searchParams.get('chainCode'), '6c');
    assert.equal(first!.url.searchParams.has('ihg-language'), false, 'the public-home lookup sends no language');
    assert.equal(second!.url.searchParams.get('ihg-language'), 'us/en', 'the results-page lookup repeats it with the locale');
    for (const sent of [...op.log.destinations, ...op.log.redirects]) assert.equal(sent.init.credentials, 'omit');
    for (const sent of [...op.log.catalogs, ...op.log.offers]) assert.equal(sent.init.credentials, 'include');
    assert.equal(redirect!.url.searchParams.get('destination'), resolvedLabel);
    assert.equal(redirect!.url.searchParams.get('rateCode'), '6CBARC');
    assert.equal(redirect!.url.searchParams.get('radius'), '30');
    assert.equal(catalog!.body.operationName, 'GetHotelDetails');
    const details = catalog!.body.variables.detailsInput;
    assert.deepEqual(details.geoLocation, {lat: 25.76, lon: -80.19, radius: 48.28032 / 1.609344});
    assert.deepEqual(details.fallbackSearch, {minHotels: 120, maxRadius: 48.28032 / 1.609344, incrementRadiusBy: 48.28032 / 1.609344});
    assert.equal(details.destinationsSearchContext, undefined, 'coordinates win over the opaque search context');
    assert.equal(details.size, 120);
    assert.equal(op.log.offers.length, 2);
    for (const offer of op.log.offers) { assert.equal(offer.body.hotelMnemonics.length, 1); assert.deepEqual(offer.body.products[0].guestCounts, [{otaCode: 'AQC10', count: 2}, {otaCode: 'AQC8', count: 0}]); }
    assert.doesNotMatch(JSON.stringify(raw), new RegExp(keyCanary + '|public-doc|opaque'));
});
test('a destination row without coordinates sends the private search context and is provider-defined', async () => {
    const {raw, op} = await run({destinationRows: () => [{clarifiedLocation: resolvedLabel, searchContext: {destinationsIndexVersion: 'v2', documentId: 'public-doc'}}]});
    assert.equal(raw.status, 'complete');
    const details = op.log.catalogs[0]!.body.variables.detailsInput;
    assert.deepEqual(details.destinationsSearchContext, {destinationsIndexVersion: 'v2', documentId: 'public-doc'});
    assert.equal(details.geoLocation, undefined);
    assert.equal(raw.scanCoverage!.catalog.extent, 'provider-defined');
    const text = renderHotels(authenticatedFixture(projectIhgPriceResult(hotelQuery(), raw)), {});
    assert.match(text, /other in-boundary properties may be omitted/);
});
test('a row with neither coordinates nor a search context cannot be requested', async () => {
    const {raw, op} = await run({destinationRows: () => [{clarifiedLocation: resolvedLabel}]});
    assert.equal(raw.status, 'site-changed');
    assert.equal(raw.phase, 'destination-proof');
    assert.equal(op.log.catalogs.length, 0);
});
test('name and brand filters, unknown distances and the radius shape the scan', async () => {
    const hotels = [{code: 'MIABC', km: 2}, {code: 'MIAHI', km: 6, brand: 'Crowne Plaza', name: 'Crowne Plaza Miami'}, {code: 'MIAFR', km: 3}, {code: 'MIAUK'}];
    const named = await run({hotels}, request({name: 'crowne'}));
    assert.deepEqual(named.raw.hotels.map(h => h.code), ['MIAHI']);
    assert.deepEqual(named.raw.scanCoverage!.catalog, {hotels: 4, matching: 1, withinDistance: 1, distanceUnknown: 0, extent: 'requested-radius', stopReason: 'completed'});
    const branded = await run({hotels}, request({brand: 'holiday', maxDistanceKm: 2.5}));
    assert.deepEqual(branded.raw.hotels.map(h => h.code), ['MIABC']);
    assert.deepEqual(branded.raw.scanCoverage!.catalog, {hotels: 4, matching: 3, withinDistance: 1, distanceUnknown: 1, extent: 'requested-radius', stopReason: 'completed'});
});
test('destination ambiguity and a different redirect are destination errors, and nothing is priced', async () => {
    const ambiguous = await run({labels: ['Miami, Florida, United States', 'Miami, Ohio, United States']});
    assert.equal(ambiguous.raw.status, 'query-unverified');
    assert.equal(ambiguous.raw.phase, 'destination-selection');
    assert.equal(ambiguous.op.log.redirects.length, 0);
    const airport = await run({labels: ['Miami International Airport (MIA), Miami, Florida, United States', resolvedLabel]});
    assert.equal(airport.raw.status, 'complete', 'a non-airport city label is unique');
    const abbreviated = await run({labels: [resolvedLabel]}, request({query: {...request().query, destination: 'Miami, FL'}}));
    assert.equal(abbreviated.raw.status, 'complete', 'state abbreviations normalize');
    const moved = await run({redirect: () => ({redirectURL: 'https://www.ihg.com/hotels/us/en/find-hotels/hotel-search?qDest=Other+City&qCiD=23&qCoD=25&qCiMy=102026&qCoMy=102026&qAdlt=2&qRms=1&qChld=0&qRtP=6CBARC'})});
    assert.equal(moved.raw.status, 'query-unverified');
    assert.equal(moved.raw.phase, 'redirect-proof');
    assert.equal(moved.op.log.catalogs.length, 0);
    const mismatch = await run({destinationRows: (_r, index) => index === 1 ? [{clarifiedLocation: resolvedLabel}] : [{clarifiedLocation: 'Miami Beach, Florida, United States'}]});
    assert.equal(mismatch.raw.status, 'query-unverified');
    assert.equal(mismatch.raw.phase, 'catalog-destination-match');
});
test('provider refusals map to the status of the page code, per phase', async () => {
    for (const [status, outcome] of [[403, 'access-denied'], [429, 'rate-limited'], [500, 'site-changed']] as const) {
        const destinations = await run({destinationRows: () => new Response('', {status})});
        assert.equal(destinations.raw.status, outcome, 'destinations ' + status);
        assert.match(destinations.raw.phase, /^destination-response-/);
        const catalog = await run({catalog: () => new Response('', {status})});
        assert.equal(catalog.raw.status, outcome, 'catalog ' + status);
        assert.match(catalog.raw.phase, /^results-response-/);
        assert.equal(catalog.op.log.offers.length, 0);
    }
    const network = await run({catalog: () => { throw new TypeError('offline'); }});
    assert.equal(network.raw.status, 'network-error');
});
test('a refusal while pricing ends the scan: nothing priced is terminal, a verified prefix stays partial', async () => {
    const hotels = [{code: 'MIABC', km: 1}, {code: 'MIABD', km: 2}, {code: 'MIABE', km: 3}];
    for (const [status, outcome] of [[403, 'access-denied'], [429, 'rate-limited']] as const) {
        const first = await run({hotels, offers: () => new Response('', {status})});
        assert.equal(first.raw.status, outcome);
        assert.equal(first.raw.phase, 'offers-response-document');
        assert.equal(first.raw.hotels.length, 0);
        assert.equal(first.op.log.offers.length, 1);
        assert.equal(ihgPriceResultMatchesRequest(first.raw, request()), true);
        const later = await run({hotels, offers: (_r, _code, index) => index === 2 ? new Response('', {status}) : undefined});
        assert.equal(later.raw.status, 'partial');
        assert.deepEqual(later.raw.hotels.map(h => h.code), ['MIABC']);
        assert.deepEqual(later.raw.scanCoverage!.attempts, {attempted: 2, noVerifiedPrice: 0, failed: 1, stopReason: outcome});
        assert.equal(later.op.log.offers.length, 2, 'no later hotel is requested');
    }
});
test('a first-hotel 4xx is terminal, a later one is only that hotel failing', async () => {
    const hotels = [{code: 'MIABC', km: 1}, {code: 'MIABD', km: 2}];
    const first = await run({hotels, offers: (_r, _code, index) => index === 1 ? new Response('', {status: 400}) : undefined});
    assert.equal(first.raw.status, 'site-changed');
    assert.equal(first.raw.phase, 'offers-response-4xx');
    const later = await run({hotels, offers: (_r, _code, index) => index === 2 ? new Response('', {status: 400}) : undefined});
    // Every selected hotel was attempted and one was priced: cash-only stays complete, as in 0.3.
    assert.equal(later.raw.status, 'complete');
    assert.deepEqual(later.raw.scanCoverage!.attempts, {attempted: 2, noVerifiedPrice: 0, failed: 1, stopReason: 'completed'});
});
test('a hotel without a verified quote is counted, and defects in one hotel do not stop the next', async () => {
    const hotels = [{code: 'MIABC', km: 1}, {code: 'MIABD', km: 2}, {code: 'MIABE', km: 3}];
    const {raw} = await run({hotels, offers: (_r, code) => code === 'MIABC' ? offersPayload({code, cash: false}) : code === 'MIABD' ? offersPayload({code, extra: h => { h.propertyCurrency = 'EUR'; }}) : undefined});
    assert.equal(raw.status, 'complete');
    assert.deepEqual(raw.hotels.map(h => h.code), ['MIABE']);
    assert.deepEqual(raw.scanCoverage!.attempts, {attempted: 3, noVerifiedPrice: 1, failed: 1, stopReason: 'completed'});
    assert.equal(ihgPriceResultMatchesRequest(raw, request()), true);
});
test('a short time budget stops before the first hotel as a partial time-budget scan', async () => {
    const {raw, op} = await run({hotels: [{code: 'MIABC', km: 1}]}, request(), {budgetMs: 30000});
    assert.equal(raw.status, 'partial');
    assert.equal(raw.scanCoverage!.attempts.stopReason, 'time-budget');
    assert.equal(raw.hotels.length, 0);
    assert.equal(op.log.offers.length, 0);
    assert.equal(ihgPriceResultMatchesRequest(raw, request()), true);
});
test('31 in-range hotels retain rich cash and reward detail without an aggregate-size stop', async () => {
    const hotels = Array.from({length: 31}, (_, i) => ({code: 'H' + String(i).padStart(4, '0'), km: 1 + i / 100}));
    const payments: IhgPriceRequest['query']['payments'] = ['cash', 'points'];
    const {raw, op} = await run({hotels, offers: (_r, code) => offersPayload({code, rewards: true, extra: h => {
        h.productDefinitions[0].description = 'Room only. '.repeat(350);
        for (const offer of h.rateDetails.offers) offer.policies.cancellationNoShow.description = 'Cancel any time. '.repeat(230);
        const [cash, reward] = h.rateDetails.offers, [cashPlan, rewardPlan] = h.ratePlanDefinitions;
        const rates = Array.from({length: 18}, (_, index) => 'FLEX' + index);
        h.rateDetails.offers = [...rates.map(ratePlanCode => ({...structuredClone(cash), ratePlanCode})), reward];
        h.ratePlanDefinitions = [...rates.map(code => ({...cashPlan, code})), rewardPlan];
    }})}, request({}, payments));
    assert.equal(raw.status, 'partial');
    assert.deepEqual(raw.scanCoverage!.attempts, {attempted: 31, noVerifiedPrice: 0, failed: 0, stopReason: 'completed'});
    assert.deepEqual(op.log.offers.map(entry => entry.body.hotelMnemonics[0]), hotels.map(hotel => hotel.code));
    assert.equal(raw.hotels.length, 31);
    assert.ok(raw.hotels.every(hotel => hotel.quotes.length === 18 && hotel.rewards.summary.status === 'captured'));
    assert.ok(new TextEncoder().encode(JSON.stringify(raw)).byteLength > 4 * 1024 * 1024, 'both the former 256 KiB limit and a fixed 4 MiB replacement would stop early');
    assert.equal(ihgPriceResultMatchesRequest(raw, request({}, payments)), true);
    const evidence = projectIhgPriceResult(hotelQuery(payments), raw);
    assert.equal(evidence.hotels.length, 31);
    for (const hotel of evidence.hotels) {
        assert.equal(hotel.offers.find(offer => offer.payment === 'cash')?.cash?.total, 240);
        assert.equal(hotel.paymentCoverage.points.status, 'available');
    }
    const projected = hotelJSON(authenticatedFixture(evidence));
    assert.equal(projected.totalHotelsReturned, 31);
    assert.equal(projected.hotels.length, 3, 'rendering keeps its independent default projection');
});
test('a 31-hotel scan with realistic IHG body sizes stays inside the retained-command operation budget', async () => {
    const hotels = Array.from({length: 31}, (_, i) => ({code: 'H' + String(i).padStart(4, '0'), km: 1 + i / 100}));
    const estimatedBodies = {destinations: 6 * 1024, redirect: 6 * 1024, catalog: 96 * 1024, offers: 384 * 1024} as const;
    const op = new IhgFixtureOperation({
        operationBudget: true,
        hotels,
        destinationRows: () => sizedJson([{clarifiedLocation: resolvedLabel, latitude: 25.76, longitude: -80.19}], estimatedBodies.destinations),
        redirect: () => sizedJson({redirectURL: 'https://www.ihg.com/hotels/us/en/find-hotels/hotel-search?qDest=Miami%2C+Florida%2C+United+States&qCiD=23&qCoD=25&qCiMy=102026&qCoMy=102026&qAdlt=2&qRms=1&qChld=0&qRtP=6CBARC'}, estimatedBodies.redirect),
        catalog: () => sizedJson({data: {getHotels: {hotelInfo: hotels.map(h => ({hotelCode: h.code, address: {street1: '1 Test Street', city: 'Miami', state: {code: 'FL'}, zip: '33101', country: {name: 'United States'}}, distanceFrom: {kilometers: h.km}, brandInfo: {SPBrandName: 'Holiday Inn'}, profile: {name: `Holiday Inn Miami ${h.code}`}}))}}}, estimatedBodies.catalog),
        offers: (_request, code, index) => sizedJson(index === 1 ? realisticOffers(code) : offersPayload({code, rewards: true}), estimatedBodies.offers),
    });
    try {
        const raw = await searchIhgPrices(op, request({}, ['cash', 'points']), {...fast, budgetMs: 500000});
        assert.equal(raw.status, 'partial');
        assert.deepEqual(raw.scanCoverage!.attempts, {attempted: 31, noVerifiedPrice: 0, failed: 0, stopReason: 'completed'});
        assert.equal(raw.hotels.length, 31);
        assert.equal(op.log.offers.length, 31);
        assert.deepEqual([op.log.destinations.length, op.log.redirects.length, op.log.catalogs.length, op.log.offers.length], [2, 1, 1, 31], 'no provider requests were added');
        assert.ok(op.budget.peakBytes <= bounds.operationBufferedBytes);
        const nextOffersReservation = ihgFetchBodyBytes.offers + 32 * 1024;
        assert.ok(2 * op.budget.publicBytes + op.budget.privateBytes + op.budget.captureBytes + nextOffersReservation < bounds.operationBufferedBytes,
            'even a conservative 60-hotel command-byte projection leaves room for another bounded offers read');
        const requested = op.calls.filter(call => call.method === 'fetch.read').map(call => [call.params.endpoint, call.params.maxBodyBytes]);
        assert.deepEqual(requested.slice(0, 4), [
            ['ihg.destinations', ihgFetchBodyBytes.destinations],
            ['ihg.redirect', ihgFetchBodyBytes.redirect],
            ['ihg.destinations', ihgFetchBodyBytes.destinations],
            ['ihg.catalog', ihgFetchBodyBytes.catalog],
        ]);
        assert.ok(requested.slice(4).every(([endpoint, max]) => endpoint === 'ihg.offers' && max === ihgFetchBodyBytes.offers));
    } finally { op.close(); }
});
test('a redirect that never commits ends as a results-navigation site change', async () => {
    const {raw, op} = await run({navigation: 'stuck'}, request(), {navigationWaitMs: 40, pause: (ms: number) => new Promise(resolve => setTimeout(resolve, Math.min(ms, 5)))});
    assert.equal(raw.status, 'site-changed');
    assert.equal(raw.phase, 'results-navigation');
    assert.equal(op.log.catalogs.length, 0);
    assert.equal(op.closed.length, 1);
});
test('missing or malformed page configuration fails before any provider request', async () => {
    const missing = await run({configure: win => { win.eval('delete window.IHG_Page'); }});
    assert.equal(missing.raw.status, 'site-changed');
    assert.equal(missing.raw.phase, 'input-config');
    assert.equal(missing.op.log.destinations.length, 0);
    const invalid = await run({configure: win => { win.eval("window.APIGEE_ENDPOINT='https://other.example/'"); }});
    assert.equal(invalid.raw.phase, 'input-config');
    assert.equal(invalid.op.log.destinations.length, 0);
});
test('cancellation returns the cancelled status and still closes the tab', async () => {
    const op = new IhgFixtureOperation({}), controller = new AbortController();
    Object.defineProperty(op, 'signal', {value: controller.signal});
    const real = op.call.bind(op);
    (op as any).call = async (method: string, params: any, options: any) => {
        if (method === 'fetch.read') { controller.abort(); const {ConnectorError} = await import('../../browser-extension/src/hotel/connector/transport/wire.js'); throw new ConnectorError('cancelled'); }
        return real(method as any, params, options);
    };
    try {
        const raw = await searchIhgPrices(op, request(), fast);
        assert.equal(raw.status, 'cancelled');
        assert.equal(op.closed.length, 1);
    } finally { op.close(); }
});
test('an unconfirmed tab close is a cleanup failure whatever was priced', async () => {
    const op = new IhgFixtureOperation({}), real = op.call.bind(op);
    (op as any).call = async (method: string, params: any, options: any) => { if (method === 'tab.close') throw new Error('unconfirmed'); return real(method as any, params, options); };
    try { assert.equal((await searchIhgPrices(op, request(), fast)).status, 'cleanup-failed'); } finally { op.close(); }
});

// The rewards request over several hotels: the engine's result goes through the shared normalization.
test('cash, points and Points & Cash from one source-shaped response normalize and render', async () => {
    const payments: HotelQuery['payments'] = ['cash', 'points', 'cash_points'];
    const {raw} = await run({hotels: [{code: 'MIABC', km: 2}, {code: 'MIABD', km: 3}], rewards: true}, request({}, payments));
    assert.equal(raw.status, 'partial');
    assert.equal(raw.paymentCoverage.points.status, 'unverified');
    assert.match(raw.paymentCoverage.points.detail ?? '', /IHG Reward Night data was captured/);
    const query = hotelQuery(payments), hotel = normalizeIhgHotel(query, raw);
    assert.equal(hotel.offers.filter(o => o.payment === 'cash_points').length, 6);
    assert.equal(hotel.offers.find(o => o.payment === 'points')?.points?.amount, 41000);
    assert.equal(hotel.offers.find(o => o.payment === 'cash')?.cash?.total, 240);
    const text = renderHotels(authenticatedFixture(projectIhgPriceResult(query, raw)), {});
    for (const phrase of ['selected 2', 'attempted 2', 'priced 2', 'Every observed matching property inside the boundary was selected']) assert.ok(text.includes(phrase), phrase);
});

test('a hotel whose currency is not USD is only that hotel failing, never a priced result', async () => {
    const {raw} = await run({hotels: [{code: 'MIABC', km: 1}], offers: (_r, code) => offersPayload({code, extra: h => { delete h.propertyCurrency; }})});
    assert.equal(raw.status, 'partial');
    assert.equal(raw.hotels.length, 0);
    assert.deepEqual(raw.scanCoverage!.attempts, {attempted: 1, noVerifiedPrice: 0, failed: 1, stopReason: 'completed'});
});
test('malformed or over-limit fee definitions stop with their explicit value-free projection phase',async()=>{
 const cases:[string,(hotel:any)=>void][]=[
  ['offers-projection-fee-definitions-type',hotel=>{hotel.rateDetails.feeTaxDefinitions={};}],
  ['offers-projection-fee-definitions-limit',hotel=>{hotel.rateDetails.feeTaxDefinitions=Array.from({length:ihgDefinitionListLimit+1},(_,id)=>({id}));}],
 ];
 for(const [phase,edit] of cases){
  const payload=offersPayload({stay,code:'MIABC'});edit(payload.hotels[0]);
  const {raw}=await run({offers:()=>payload});
  assert.equal(raw.status,'site-changed',phase);assert.equal(raw.phase,phase);assert.equal(raw.hotels.length,0);
  assert.deepEqual(ihgErrorDisplay('ihg-'+phase),['Stage: '+phase]);
  const op=bound(new IhgFixtureOperation({offers:()=>payload}));
  try{await assert.rejects(searchIhgConnector(op,hotelQuery(),{},fast),(error:unknown)=>error instanceof HotelError&&error.code==='SITE_CHANGED'&&error.step==='ihg-'+phase,phase);}finally{op.close();}
 }
});
test('searchIhgConnector renders a HotelResult and maps failures to the 0.3 errors and steps', async () => {
    const ok = bound(new IhgFixtureOperation({}));
    try {
        const result = await searchIhgConnector(ok, hotelQuery(), {}, fast);
        assert.equal(result.accountContext, 'session-verified');
        assert.equal(result.hotels[0]!.code, 'MIABC');
        assert.equal(result.hotels[0]!.offers[0]!.cash?.total, 240);
        assert.equal(JSON.stringify(result).includes(salt), false);
    } finally { ok.close(); }
    const expectations: [Scenario, string, string][] = [
        [{labels: ['Miami, Florida, United States', 'Miami, Ohio, United States']}, 'DESTINATION_AMBIGUOUS', 'ihg-destination-selection'],
        [{destinationRows: () => new Response('', {status: 429})}, 'ACCESS_DENIED', 'ihg-destination-response-4xx'],
        [{configure: win => { win.eval('delete window.IHG_Page'); }}, 'SITE_CHANGED', 'ihg-input-config'],
        [{catalog: () => json({data: {getHotels: {}}})}, 'SITE_CHANGED', 'ihg-results-shape'],
        [{offers: () => new Response('', {status: 403})}, 'ACCESS_DENIED', 'ihg-offers-response-document'],
    ];
    for (const [scenario, code, step] of expectations) {
        const op = bound(new IhgFixtureOperation(scenario));
        try { await assert.rejects(searchIhgConnector(op, hotelQuery(), {}, fast), (error: unknown) => error instanceof HotelError && error.code === code && error.step === step && (code!=='DESTINATION_AMBIGUOUS'||/Offered choices: Miami, Florida, United States \| Miami, Ohio, United States\./.test(error.message)), step); } finally { op.close(); }
    }
});
test('failure steps carry the connector code and the method in flight, value-free (real-Chrome shapes)', async () => {
    const search = async (scenario: Scenario, waitDefaultMs?: number) => {
        const op = bound(new IhgFixtureOperation(scenario));
        if (waitDefaultMs !== undefined) op.waitDefaultMs = waitDefaultMs;
        try { return await searchIhgConnector(op, hotelQuery(), {}, fast).then(() => assert.fail('expected a failure'), (error: unknown) => { assert.ok(error instanceof HotelError); return {error, op}; }); } finally { op.close(); }
    };
    // Run 1: the public root commits but never reaches Chrome `complete`: tab.create reports it
    // loading with no document handle, and tab.wait polls until its (shortened) default deadline.
    const started = Date.now();
    const slow = await search({rootLoad: 'never-complete'}, 300);
    assert.ok(Date.now() - started >= 300, 'the wait ran to its deadline');
    assert.equal(slow.error.code, 'HOTEL_SEARCH_TIMEOUT');
    assert.equal(slow.error.step, 'ihg-destination-clarify-at-tab-wait-code-timeout');
    assert.deepEqual(slow.op.calls.map(call => call.method), ['tab.create', 'tab.wait', 'tab.close']);
    assert.equal(slow.op.log.destinations.length, 0, 'no provider request without a document');
    assert.equal(slow.op.closed.length, 1, 'the root tab is still closed');
    // The same model returns at once for a completed root.
    const ready = bound(new IhgFixtureOperation({}));
    try {
        const created = await ready.call('tab.create', {route: 'ihg.public-root', href: 'https://www.ihg.com/', intentId: 'e'.repeat(32)});
        assert.equal(created.ready, 'complete'); assert.ok(created.document);
        const loading = bound(new IhgFixtureOperation({rootLoad: 'never-complete'}));
        try {
            const root = await loading.call('tab.create', {route: 'ihg.public-root', href: 'https://www.ihg.com/', intentId: 'e'.repeat(32)});
            assert.equal(root.ready, 'loading'); assert.equal(root.document, null);
            assert.equal((await loading.call('tab.state', {tab: root.tab as never})).document, null);
        } finally { loading.close(); }
    } finally { ready.close(); }
    // Run 2: the results app moves its URL off the registered route, so the real executor's refresh
    // refuses the destinations continuation as a changed document.
    const churn = await search({resultsChurn: href => href.replace('/hotel-search?', '/hotel-search-elsewhere?')});
    assert.equal(churn.error.code, 'SITE_CHANGED');
    // ihg-rewrite-1: the refusal is classified, value-free: the page itself rewrote non-equivalently, same document.
    // 2.7.1: then the worker's own class and pair facts of the rejected pair (another path).
    assert.equal(churn.error.step, 'ihg-catalog-destination-request-code-document-changed-url-different-tab-same-class-path-added-only-no-registered-not-established-channel-origin-same-yes_path-same-no_route-ihg.search>none_fragment-no>no_added-none-n0_removed-none-n0');
    assert.equal(churn.op.log.catalogs.length, 0);
    // An in-place rewrite on the registered route (presentation key, added or changed unregistered keys, even a
    // changed stay key after the stay was verified) keeps the document: the same search completes for the requested stay.
    for (const churned of [(href: string) => href + '&setPMCookies=true', (href: string) => href + '&qSrt=sBR', (href: string) => href + '&setPMCookies=true&qSrt=sBR',
        (href: string) => href + '&qSrt=sDD&qWch=1', (href: string) => href.replace('qAdlt=2', 'qAdlt=1') + '&qSrt=sBR']) {
        const op = bound(new IhgFixtureOperation({resultsChurn: churned}));
        try { assert.equal((await searchIhgConnector(op, hotelQuery(), {}, fast)).hotels[0]!.code, 'MIABC'); } finally { op.close(); }
    }
    // An escaped error names the method; a provider outcome without one keeps its phase-only step.
    const escaped = await search({redirect: () => ({redirectURL: 'https://www.ihg.com/hotels/us/en/find-hotels/hotel-search#private'})});
    assert.match(escaped.error.step!, /^ihg-redirect-proof-at-url-observe-code-[a-z-]+$/);
    const plain = await search({catalog: () => json({data: {getHotels: {}}})});
    assert.equal(plain.error.step, 'ihg-results-shape');
    for (const {error} of [slow, churn, escaped]) assert.doesNotMatch(error.step!, /https?:|Miami|qDest|\d{4}-/);
    // compare prints the step only when it matches the closed grammar.
    const query = hotelQuery();
    const failing = (step: string) => compareHotels({targets: [{source: 'ihg', profile: query.profile}], destination: query.destination, occupancy: query.occupancy, currency: query.currency, payments: query.payments, stays: {checkIn: query.checkIn, checkOut: query.checkOut}}, {}, async () => { throw new HotelError('SITE_CHANGED', step); });
    assert.match(renderComparison(await failing(churn.error.step!)), /Stage: catalog-destination-request\nStep: ihg-catalog-destination-request-code-document-changed-url-different-tab-same-class-path-added-only-no-registered-not-established-channel-origin-same-yes_path-same-no_route-ihg\.search>none_fragment-no>no_added-none-n0_removed-none-n0(?:\n|$)/);
    assert.match(renderComparison(await failing(slow.error.step!)), /Stage: destination-clarify\nStep: ihg-destination-clarify-at-tab-wait-code-timeout/);
    for (const step of ['ihg-catalog-destination-request-code-secret', 'ihg-catalog-destination-request-at-fetch-read', 'ihg-destination-clarify-at-tab-wait-code-timeout-Miami', 'ihg-catalog-destination-request-code-https://x'])
        assert.doesNotMatch(renderComparison(await failing(step)), /Step:/, step);
});
test('a stay, occupancy or distance the provider contract cannot serve is refused before any browser work', async () => {
    const op = bound(new IhgFixtureOperation({}));
    try {
        await assert.rejects(searchIhgConnector(op, hotelQuery(['cash'], {currency: 'EUR'}), {}, fast), {code: 'CURRENCY_UNSUPPORTED'});
        await assert.rejects(searchIhgConnector(op, hotelQuery(), {maxDistanceKm: 1000}, fast), {code: 'INVALID_SEARCH'});
        assert.equal(op.calls.length, 0);
    } finally { op.close(); }
});

// The ihg-ordinary-search expectations, reproduced through the engine over source-shaped responses.
const stay = {checkIn: '2026-11-23', checkOut: '2026-11-25', adults: 2};
const withRewards: HotelQuery['payments'] = ['cash', 'points'];
const one = async (payload: any, payments: HotelQuery['payments'] = ['cash']) => {
    const q = hotelQuery(payments), {raw} = await run({hotels: [{code: 'MIABC', km: 1.2}], offers: () => payload}, request({}, payments as IhgPriceRequest['query']['payments']));
    assert.equal(raw.hotels.length, 1, raw.status + ' ' + raw.phase);
    return {q, raw, hotel: normalizeIhgHotel(q, raw)};
};
test('verified cash totals, fees and refundability survive; rewards stay unverified without Reward Night data', async () => {
    const {q, raw, hotel} = await one(offersPayload({stay, code: 'MIABC'}), withRewards);
    const cash = hotel.offers.find(o => o.payment === 'cash' && o.cancellation.refundable)!;
    assert.equal(cash.cash?.total, 240);
    assert.equal(cash.cash?.charges[0]?.stayAmount, 20);
    assert.equal(cash.cash?.feesIncluded, 'included');
    assert.equal(hotel.paymentCoverage.cash.status, 'available');
    assert.equal(hotel.paymentCoverage.points.status, 'unverified');
    assert.match(hotel.paymentCoverage.points.detail ?? '', /no usable Reward Night data for this search \(absent\)/);
    const evidence = projectIhgPriceResult(q, raw, {budgets: {cash: {max: 400}}});
    assert.equal(evidence.notes.some(note => note.code === 'ihg-cash-totals'), true);
    const rendered = renderHotels(authenticatedFixture(evidence), {});
    assert.match(rendered, /Every observed matching property inside the boundary was selected/);
    assert.match(rendered, /no verified price 0/);
    for (const value of [salt, 'c'.repeat(64)]) assert.equal(JSON.stringify(evidence).includes(value), false);
});
test('pure points retain unknown cash fees beside usable cash', async () => {
    const payload = offersPayload({stay, code: 'MIABC', rewards: true});
    delete payload.hotels[0].rateDetails.offers[1].rewardNights.pointsCash;
    payload.hotels[0].rateDetails.feeTaxDefinitions.push({id: 9, name: 'Resort fee', formattedDescription: 'Reward applicability has not been verified', chargeFrequency: 'PER_NIGHT', currency: 'USD', values: [{value: '25'}], otaCodeType: 'FEE'});
    const {hotel} = await one(payload, withRewards);
    assert.equal(hotel.offers.find(o => o.payment === 'points')?.points?.amount, 41000);
    assert.equal(hotel.offers.find(o => o.payment === 'points')?.cash?.mandatoryCharges, 'unverified');
    assert.ok(hotel.offers.find(o => o.payment === 'points')?.cash?.feeInformation.some(fee => fee.name === 'Resort fee'));
    assert.equal(hotel.offers.find(o => o.payment === 'cash' && o.cancellation.refundable)?.cash?.total, 240);
    assert.equal(hotel.paymentCoverage.points.status, 'available');
});
test('a points-only request projects reward offers without cash, and invalid reward arithmetic is an explicit points error', async () => {
    const payload = offersPayload({stay, code: 'MIABC', rewards: true, cash: false});
    delete payload.hotels[0].rateDetails.offers[0].rewardNights.pointsCash;
    const {hotel} = await one(payload, ['points']);
    assert.deepEqual(hotel.offers.map(offer => [offer.payment, offer.points?.amount]), [['points', 41000]]);
    assert.equal(hotel.paymentCoverage.cash.status, 'not-requested');
    const bad = offersPayload({stay, code: 'MIABC', rewards: true});
    delete bad.hotels[0].rateDetails.offers[1].rewardNights.pointsCash; bad.hotels[0].rateDetails.offers[1].rewardNights.pointsOnly.totalPoints = 41001;
    const mixedFailure = await one(bad, withRewards);
    assert.equal(mixedFailure.hotel.offers.find(o => o.payment === 'cash' && o.cancellation.refundable)?.cash?.total, 240);
    assert.equal(mixedFailure.hotel.offers.some(o => o.payment === 'points'), false);
    assert.equal(mixedFailure.hotel.paymentCoverage.points.status, 'error');
    assert.match(mixedFailure.hotel.paymentCoverage.points.detail ?? '', /failed validation \(reward-points\)/);
    const only = offersPayload({stay, code: 'MIABC', rewards: true, cash: false});
    delete only.hotels[0].rateDetails.offers[0].rewardNights.pointsCash; only.hotels[0].rateDetails.offers[0].rewardNights.pointsOnly.totalPoints = 41001;
    const op = new IhgFixtureOperation({hotels: [{code: 'MIABC', km: 1.2}], offers: () => only});
    try {
        const raw = await searchIhgPrices(op, request({}, ['points']), fast), projected = projectIhgPriceResult(hotelQuery(['points']), raw);
        assert.deepEqual(projected.hotels, []);
        assert.equal(projected.scan.attempts.failed, 1);
    } finally { op.close(); }
});
test('cash fee inclusion is downgraded when base plus not-included charges does not reproduce the stay total', async () => {
    const payload = offersPayload({stay, code: 'MIABC'});
    payload.hotels[0].rateDetails.offers[0].totalRate.feeTaxSubTotals = payload.hotels[0].rateDetails.offers[0].totalRate.feeTaxSubTotals.slice(0, 1);
    const cash = (await one(payload)).hotel.offers.find(o => o.payment === 'cash' && o.cancellation.refundable)!.cash!;
    assert.equal(cash.amount, 240);
    assert.equal(cash.total, undefined);
    assert.equal(cash.taxesIncluded, 'included');
    assert.equal(cash.feesIncluded, 'unverified');
    assert.equal(cash.charges[0]?.includedInStayTotal, 'unverified');
});
test('refundable cash rows with and without observed cancellation terms both survive', async () => {
    const payload = offersPayload({stay, code: 'MIABC'}), bare = structuredClone(payload.hotels[0].rateDetails.offers[0]);
    bare.ratePlanCode = 'BARE'; delete bare.policies.cancellationNoShow; bare.totalRate.amountAfterTax = '160'; bare.totalRate.average = {baseAmount: '70', basePlusExcludedFeesAmount: '80', amountAfterTax: '80'}; bare.totalRate.feeTaxSubTotals = [{otaCodeType: 'TAX', isIncludedInRate: true, amount: '10', feeTaxGroups: []}];
    payload.hotels[0].ratePlanDefinitions.push({code: 'BARE', name: 'Bare', isLoyaltyIdRequired: false}); payload.hotels[0].rateDetails.offers.unshift(bare);
    assert.deepEqual((await one(payload)).hotel.offers.filter(o => o.payment === 'cash' && o.cancellation.refundable).map(o=>o.rateCode), ['BARE','FLEX']);
});
test('all valid pure-points reward rows survive while an invalid row never masks a valid one', async () => {
    const build = (order: string[], invalidRefundable = false) => {
        const payload = offersPayload({stay, code: 'MIABC', rewards: true}), hotel = payload.hotels[0], base = hotel.rateDetails.offers[1];
        delete base.rewardNights.pointsCash;
        const cheaper = structuredClone(base); cheaper.ratePlanCode = 'NRWD'; cheaper.policies.isRefundable = false; cheaper.rewardNights.pointsOnly = {totalPoints: 40000, averageDailyPoints: 20000, daily: base.rewardNights.pointsOnly.daily.map((row: any) => ({...row, points: 20000}))};
        hotel.ratePlanDefinitions.push({code: 'NRWD', name: 'REWARD NIGHTS', isRewardNight: true});
        if (invalidRefundable) base.rewardNights.pointsOnly.totalPoints = 41001;
        hotel.rateDetails.offers = [hotel.rateDetails.offers[0], ...order.map(code => code === 'NRWD' ? cheaper : base)];
        return payload;
    };
    for (const order of [['NRWD', 'IVANI'], ['IVANI', 'NRWD']]) {
        const points = (await one(build(order), withRewards)).hotel.offers.filter(o => o.payment === 'points');
        assert.deepEqual(points.map(offer=>offer.rateCode),order);
        assert.deepEqual(new Set(points.map(offer=>offer.points?.amount)),new Set([40000,41000]));
    }
    const points = (await one(build(['IVANI', 'NRWD'], true), withRewards)).hotel.offers.filter(o => o.payment === 'points');
    assert.deepEqual(points.map(offer=>offer.rateCode),['NRWD']);
    assert.equal(points[0]?.cancellation.refundable,false);
    assert.equal(points[0]?.points?.amount,40000);
});
test('multi-property projection normalizes and ranks every returned hotel and aggregates partial failures', async () => {
    const hotels = Array.from({length: 27}, (_, i) => ({code: 'H' + String(i).padStart(4, '0'), km: 27 - i, name: 'Holiday Inn Synthetic ' + i}));
    const {raw} = await run({hotels});
    assert.equal(raw.hotels.length, 27);
    assert.deepEqual(raw.hotels.map(h => h.code), [...hotels].reverse().map(h => h.code), 'catalog distance order');
    const query = hotelQuery(), projected = projectIhgPriceResult(query, raw);
    assert.equal(projected.hotels.length, 27);
    assert.equal(Object.hasOwn(projected.scan, 'scanLimit'), false);
    assert.equal(distanceScanIsTruncated(projected.scan, distanceScanPolicies.ihg), false);
    const failing = await run({hotels: hotels.slice(0, 3), offers: (_r, code, index) => index === 2 ? offersPayload({code, extra: h => { delete h.propertyCurrency; }}) : undefined});
    const evidence = projectIhgPriceResult(query, failing.raw);
    assert.equal(evidence.hotels.length, 2);
    assert.equal(evidence.scan.attempts.failed, 1);
    assert.equal(evidence.paymentCoverage.cash.failureCount, 1);
    assert.match(evidence.paymentCoverage.cash.detail ?? '', /Partial coverage: 1 hotel pricing attempt/);
    const rendered = renderHotels(authenticatedFixture(evidence), {});
    for (const phrase of ['Catalog 3', 'matching 3', 'within boundary 3', 'distance unknown 0', 'selected 3', 'attempted 3', 'priced 2', 'failed 1', 'provider straight-line distance', 'IHG only', 'Catalog request used the requested radius', 'Provider 120-row catalog cap not reached', 'Every observed matching property inside the boundary was selected']) assert.ok(rendered.includes(phrase), phrase);
    const comparison = await compareHotels({targets: [{source: 'ihg', profile: query.profile}], destination: query.destination, occupancy: query.occupancy, currency: query.currency, payments: query.payments, stays: {checkIn: query.checkIn, checkOut: query.checkOut}, criteria: {maxDistanceKm: 10}}, {}, async () => authenticatedFixture(evidence));
    assert.match(renderComparison(comparison), /Catalog 3; matching 3; within boundary 3/);
});
test('empty projections distinguish no in-boundary property from attempted properties with no verified price', async () => {
    const none = await run({hotels: [{code: 'MIAFR', km: 90}, {code: 'MIAUK'}]});
    assert.equal(none.raw.status, 'complete');
    const boundary = projectIhgPriceResult(hotelQuery(), none.raw);
    assert.deepEqual(boundary.hotels, []);
    assert.equal(boundary.scan.catalog.withinDistance, 0);
    assert.equal(boundary.scan.attempts.noVerifiedPrice, 0);
    const unpriced = await run({hotels: [{code: 'MIABC', km: 1}, {code: 'MIABD', km: 2}], offers: (_r, code) => offersPayload({code, cash: false})});
    const priceEvidence = projectIhgPriceResult(hotelQuery(), unpriced.raw);
    assert.deepEqual(priceEvidence.hotels, []);
    assert.equal(priceEvidence.scan.catalog.withinDistance, 2);
    assert.equal(priceEvidence.scan.attempts.noVerifiedPrice, 2);
    assert.equal(priceEvidence.scan.attempts.failed, 0);
});
test('explicit reward budgets explain exclusions without hiding eligible cash', async () => {
    const q = hotelQuery(withRewards), payload = offersPayload({stay, code: 'MIABC', rewards: true});
    delete payload.hotels[0].rateDetails.offers[1].rewardNights.pointsCash;
    const {raw} = await one(payload, withRewards);
    const result = projectIhgPriceResult(q, raw, {budgets: {cash: {max: 400}, points: {program: 'IHG One Rewards', max: 50000}}});
    assert.equal(scanBudgetUnverified(result.scan, result.hotels, result.criteria), 1);
    const text = renderHotels(authenticatedFixture(result), {});
    const line = '1 offer(s) excluded because their complete cash or points cost could not be verified against the supplied budgets; this is not proof of unavailability.';
    assert.ok(text.includes(line));
    assert.match(text, /Cancellation policy: Cancel before arrival\./);
    const projected = hotelJSON(authenticatedFixture(result));
    assert.equal(scanBudgetUnverified(projected.scan, projected.hotels), 0);
    assert.deepEqual(projected.hotels[0]!.offers!.map(offer => offer.payment), ['cash']);
});

test('the offers read asks for 0.3\'s 70 s, capped at the registered maximum', async () => {
    const op = new IhgFixtureOperation({}), real = op.call.bind(op), asked: (number | undefined)[] = [];
    (op as any).call = async (method: string, params: any, options: any) => { if (method === 'fetch.read' && params.endpoint === 'ihg.offers') asked.push(options?.timeoutMs); return real(method as any, params, options); };
    try { await searchIhgPrices(op, request(), fast); assert.equal(asked.length, 1); assert.equal(asked[0], Math.min(70000, methods['fetch.read'].maxTimeoutMs)); } finally { op.close(); }
});
test('a timeout on one hotel stops the scan as time-budget, as in 0.3, keeping verified hotels', async () => {
    const op = new IhgFixtureOperation({hotels: [{code: 'MIABC', km: 1}, {code: 'MIABD', km: 2}, {code: 'MIABE', km: 3}]}), real = op.call.bind(op);
    let offers = 0;
    (op as any).call = async (method: string, params: any, options: any) => {
        if (method === 'fetch.read' && params.endpoint === 'ihg.offers' && ++offers === 2) { const {ConnectorError} = await import('../../browser-extension/src/hotel/connector/transport/wire.js'); throw new ConnectorError('timeout'); }
        return real(method as any, params, options);
    };
    try {
        const raw = await searchIhgPrices(op, request(), fast);
        assert.equal(raw.status, 'partial');
        assert.deepEqual(raw.hotels.map(h => h.code), ['MIABC']);
        assert.deepEqual(raw.scanCoverage!.attempts, {attempted: 2, noVerifiedPrice: 0, failed: 1, stopReason: 'time-budget'});
        assert.equal(offers, 2, 'the third hotel is not requested');
    } finally { op.close(); }
});
// Pending S-reg: the registered fetch.read maximum is 30 s today, so the connector refuses the engine's 70 s request.
// A genuinely delayed response on a fake clock: it is accepted once the registered maximum allows it.
test('a valid offers response delayed 31 s is accepted', async t => {
    t.mock.timers.enable({apis: ['Date', 'setTimeout'], now: Date.now()});
    const op = new IhgFixtureOperation({hotels: [{code: 'MIABC', km: 1}], offers: (_r, code) => { waiting = true; return new Promise(resolve => setTimeout(() => resolve(json(offersPayload({code}))), 31000)) as never; }});
    let done = false, waiting = false;
    const ticker = (async () => { while (!done) { await new Promise(resolve => setImmediate(resolve)); if (waiting) t.mock.timers.tick(1000); } })();
    try {
        const raw = await searchIhgPrices(op, request(), fast);
        assert.equal(raw.status, 'complete');
        assert.equal(raw.hotels.length, 1);
    } finally { done = true; await ticker; op.close(); }
});

test('B4: the results page rewriting its own URL before the results request follows the reviewed table', async () => {
    // Keys sorted, duplicates kept in their order (a stable sort): the fixture redirect carries opaque=a&opaque=b.
    const reorder = (href: string) => href.split('?')[0] + '?' + href.split('?')[1]!.split('&').sort((a, b) => a.split('=')[0]! < b.split('=')[0]! ? -1 : a.split('=')[0]! > b.split('=')[0]! ? 1 : 0).join('&');
    const atCatalog = (change: (href: string) => string) => (method: string, params: any, href: string) => method === 'fetch.read' && params.endpoint === 'ihg.catalog' ? change(href) : undefined;
    const atOffers = (change: (href: string) => string) => (method: string, params: any, href: string) => method === 'fetch.read' && params.endpoint === 'ihg.offers' ? change(href) : undefined;
    const baseline = await run({});
    // Accepted: any in-place rewrite on the registered route (reorder, encoding, setPMCookies=true, added or changed
    // keys, a changed stay key after the stay was verified); the requested stay is what is priced.
    for (const rewrite of [atCatalog(href => reorder(href) + '&setPMCookies=true'), atCatalog(href => href + '&qSrt=sBR'), atOffers(href => href.includes('qSrt') ? href : href + '&qSrt=sBR'), atCatalog(href => href.replace('qAdlt=2', 'qAdl%74=2')), atOffers(href => href.includes('setPMCookies') ? reorder(href) : href + '&setPMCookies=true'),
        atCatalog(h => h.replace('qAdlt=2', 'qAdlt=1') + '&qSrt=sBR'), atCatalog(h => h.replace('qAdlt=2', 'qAdlt=1'))]) {
        const {raw, op} = await run({rewrite});
        assert.equal(raw.status, 'complete', String(raw.phase));
        assert.deepEqual(raw.hotels, baseline.raw.hotels);
        assert.equal(op.log.catalogs.length, 1); assert.equal(op.log.offers.length, baseline.op.log.offers.length);
    }
    // Query keys and values do not matter for continuity: a duplicated stay key or another presentation value keeps the document.
    for (const rewrite of [atCatalog(h => h + '&qRms=1'), atCatalog(h => h + '&setPMCookies=false')]) assert.equal((await run({rewrite})).raw.status, 'complete');
    // Rejected (another path): a fixed value-free step, and the results request is never sent.
    // 2.7.1: the refusal also names the worker's own class and pair facts, then the channel facts.
    for (const [change, evidence] of [[(h: string) => h.replace('/hotel-search?', '/hotel-search-other?'), 'path-added-only-no-registered-not-established-channel-origin-same-yes_path-same-no_route-ihg.search>none_fragment-no>no_added-none-n0_removed-none-n0']] as const) {
        const op = bound(new IhgFixtureOperation({rewrite: atCatalog(change)}));
        try {
            await assert.rejects(searchIhgConnector(op, hotelQuery(), {}, fast), (error: unknown) => error instanceof HotelError && error.code === 'SITE_CHANGED' && new RegExp('^ihg-results-request-code-document-changed-url-different-tab-(?:same|absent)-class-' + evidence + '$').test(error.step ?? '') && !/canary|https?:/.test(JSON.stringify({step: error.step, message: error.message})), evidence);
            assert.equal(op.log.catalogs.length, 0);
        } finally { op.close(); }
    }
});

test('live: a results page that changes an unregistered value in place keeps its document; the search continues without a reload', async () => {
    // Live aa6b9b5: the page rewrites its own URL in place (qSrt=sBR, then an unregistered value); the connector rebases.
    for (const change of [(h: string) => h.replace('opaque=a', 'opaque=private-canary'), (h: string) => h + '&opaque=private-canary', (h: string) => h.replace('opaque=a&opaque=b', 'opaque=b&opaque=a')]) {
        let rewrites = 0;
        const {raw, op} = await run({rewrite: (method, params: any, href) => method === 'fetch.read' && params.endpoint === 'ihg.catalog' && href.includes('opaque=') && rewrites++ === 0 ? change(href) : undefined});
        assert.equal(raw.status, 'complete', String(raw.phase));
        assert.equal(op.calls.filter(c => c.method === 'tab.navigate').length, 0, 'no reload');
        assert.equal(op.log.catalogs.length, 1);
        assert.equal(op.closed.length, 1);
    }
});

test('2.7.1: an offers refusal without an original class (code-only, or facts without a class) leaves the terminal step unchanged', async () => {
    for (const [label, strip] of [['code only', () => undefined], ['facts without a class', (d: any) => ({addedUnregisteredOnly: d.addedUnregisteredOnly, registeredSame: d.registeredSame})]] as const) {
        let rewritten = false, stripped = 0;
        const op = bound(new IhgFixtureOperation({hotels: [{code: 'MIABC', km: 1}, {code: 'MIABD', km: 2}],
            rewrite: (method, params: any, href) => { if (rewritten || method !== 'fetch.read' || params.endpoint !== 'ihg.offers') return undefined; rewritten = true; return href.replace('/hotel-search?', '/hotel-search-other?'); }}));
        // At the call boundary, deliver the actual refusal as an older connector (code only) or without its class.
        const call = op.call.bind(op);
        op.call = (async (method: any, params: any, options: any) => {
            try { return await call(method, params, options); } catch (error) {
                if (method === 'fetch.read' && params.endpoint === 'ihg.offers' && error instanceof ConnectorError && error.diagnostic) { stripped++; throw new ConnectorError(error.code, strip(error.diagnostic)); }
                throw error;
            }
        }) as never;
        try {
            await assert.rejects(searchIhgConnector(op, hotelQuery(), {}, fast), (error: unknown) => error instanceof HotelError && error.code === 'SITE_CHANGED' && error.step === 'ihg-offers-response-document', label);
            assert.equal(stripped, 1, label);
            assert.equal(op.log.offers.length, 0, label);
            assert.equal(op.closed.length, 1, label);
        } finally { op.close(); }
    }
});

test('2.7.1: an offers read refused document-changed keeps its original class when the next continuity check ends the scan', async () => {
    let rewritten = false;
    const op = bound(new IhgFixtureOperation({hotels: [{code: 'MIABC', km: 1}, {code: 'MIABD', km: 2}],
        rewrite: (method, params: any, href) => { if (rewritten || method !== 'fetch.read' || params.endpoint !== 'ihg.offers') return undefined; rewritten = true; return href.replace('/hotel-search?', '/hotel-search-other?'); }}));
    try {
        await assert.rejects(searchIhgConnector(op, hotelQuery(), {}, fast), (error: unknown) => {
            assert.ok(error instanceof HotelError);
            assert.equal(error.code, 'SITE_CHANGED');
            assert.equal(error.step, 'ihg-offers-response-document-code-document-changed-class-path-added-only-no-registered-not-established-channel-origin-same-yes_path-same-no_route-ihg.search>none_fragment-no>no_added-none-n0_removed-none-n0');
            assert.deepEqual(ihgErrorDisplay(error.step), ['Stage: offers-response-document', 'Step: ' + error.step]);
            assert.doesNotMatch(JSON.stringify({step: error.step, message: error.message}), /https?:|qSrt|sBR|Miami/);
            return true;
        });
        assert.equal(op.log.offers.length, 0, 'no offers fetch was dispatched or retried');
        assert.equal(op.closed.length, 1, 'the tab is closed once');
        assert.equal(op.calls.filter(c => c.method === 'url.compare').length >= 1, true);
    } finally { op.close(); }
});

test('IHG offers requests are minimal: rate details, policies and taxes, alternate payments only for points, 2 MiB', async () => {
    for (const [payments, fieldset] of [[['cash'], 'rateDetails,rateDetails.policies'], [['cash', 'points'], 'rateDetails,rateDetails.policies,alternatePayments']] as const) {
        const {raw, op} = await run({rewards: payments.length > 1}, request({}, [...payments]));
        assert.ok(raw.hotels.length > 0, raw.status);
        assert.ok(op.log.offers.length > 0);
        for (const sent of op.log.offers) {
            assert.equal(sent.url.searchParams.get('fieldset'), fieldset);
            assert.deepEqual(sent.body.options, {disabilityMode: 'ACCESSIBLE_AND_NON_ACCESSIBLE', returnAdditionalRatePlanDescriptions: true, includePackageDetails: false, includeTaxDetails: true});
            assert.equal(Object.hasOwn(sent.body, 'fieldset'), false);
        }
        assert.ok(op.calls.filter(call => call.method === 'fetch.read' && call.params.endpoint === 'ihg.offers').every(call => call.params.maxBodyBytes === 2 * 1024 * 1024));
    }
});

test('IHG cash eligibility is the harness rule now that the connector projects every non-confidential total', async () => {
    // The connector exposes these totals; only an available offer of one consistent, non-Reward,
    // non-confidential plan without a Reward Night block becomes a cash quote. The Reward Night
    // offer stays a points rate.
    const {raw} = await run({rewards: true, offers: (_request, code) => json(offersPayload({code, rewards: true, extra: hotel => {
        const flex = hotel.rateDetails.offers[0], copy = (rateCode: string, change: Record<string, unknown> = {}) => ({...structuredClone(flex), ratePlanCode: rateCode, ...change});
        hotel.ratePlanDefinitions.push({code: 'GONE', name: 'Unavailable rate'}, {code: 'DUP', name: 'Duplicate rate'}, {code: 'DUP', name: 'Conflicting duplicate'}, {code: 'SAME', name: 'Repeated rate'}, {code: 'SAME', name: 'Repeated rate'}, {code: 'SECRET', name: 'Member secret', areAmountsConfidential: true});
        hotel.rateDetails.offers.push(copy('GONE', {availableStatus: 'UNAVAILABLE'}), copy('DUP'), copy('SAME'), copy('SECRET'), copy('MISSING'), copy('IVANI'), copy('FLEX', {rewardNights: structuredClone(hotel.rateDetails.offers[1].rewardNights)}));
    }}))}, request({}, ['cash', 'points']));
    assert.ok(raw.hotels.length > 0, raw.status);
    for (const hotel of raw.hotels) {
        assert.deepEqual(hotel.quotes.map(quote => quote.rateCode).sort(), ['FLEX', 'SAME']);
        assert.equal(hotel.rewards.summary.status, 'captured');
        assert.ok(hotel.rewards.offers.some(offer => offer.rateCode === 'IVANI' && offer.pointsOnly !== null));
    }
});
