import assert from 'node:assert/strict';
import test from 'node:test';
import {validHiltonNativePriceResult, type HiltonProfilePriceRequest} from '../../browser-extension/src/hotel/providers/hilton/protocol.js';
import {hiltonConnectorPrices} from '../src/providers/hilton/connector-pricing.js';
import {authenticatedHiltonResult, searchHiltonPrices} from '../src/providers/hilton/connector-search.js';
import {hiltonRateType, validHiltonListing, type HiltonHotelListing, type HiltonListings} from '../src/providers/hilton/listing.js';
import {hotelJSON, renderHotels} from '../src/search.js';
import type {HotelQuery} from '../src/types.js';
import {FixtureOperation, policy, rates, salt, type Scenario, type SentRequest} from './fixtures/hilton-connector.js';

// Hotels 1.0 (2026-10-20): every fit room type's rates are read and listed; only the cheapest
// rate per strategy is payment-verified. Synthetic, source-shaped responses only.
const query: HotelQuery = {source: 'hilton', profile: 'synthetic', destination: 'Miami, FL, United States', checkIn: '2026-11-23', checkOut: '2026-11-26', occupancy: [{adults: 1, childAges: []}], currency: 'USD', payments: ['cash', 'points', 'cash_points']};
const request = (payments: HotelQuery['payments'] = query.payments): HiltonProfilePriceRequest => {
    const {source: _s, profile, ...q} = query;
    return {source: 'hilton', profile, action: 'search-prices-v2', query: {...q, payments}, maxDistanceKm: 48.28032, name: null, brand: null};
};
const original = (r: SentRequest) => r.url.searchParams.get('originalOpName');
const names: Record<string, string> = {K1: 'One King Bed', Q2: 'Two Queen Beds', S0: 'Studio'};
const plan = (ratePlanCode: string, ratePlanName: string, extra: Record<string, unknown> = {}) => ({ratePlanCode, ratePlanName, confidentialRates: false, specialRateType: null, serviceChargePeriods: [], ...extra});
const cashRate = (roomTypeCode: string, ratePlanCode: string, rateAmount: number, nonRefundable: boolean | null, name = 'Room rate', extra: Record<string, unknown> = {}) =>
    ({roomTypeCode, ratePlanCode, rateAmount, guarantee: nonRefundable === null ? {cxlPolicyCode: 'SYNTHETIC'} : policy(nonRefundable), ratePlan: plan(ratePlanCode, name, extra)});
/** Two fit room types (K1, Q2) and one that does not fit one adult (S0). Q2 has the cheaper
 * non-refundable rate, K1 the cheaper refundable rate and the cheaper reward. */
function roomsFor(code: string): any {
    if (code === 'K1') {
        const k = rates();
        (k.roomOnlyRates[0] as any).hhonorsDiscountRate = {roomTypeCode: 'K1', ratePlanCode: 'HHD', rateAmount: 190, guarantee: {cxlPolicyCode: 'SYNTHETIC'}, ratePlan: plan('HHD', 'Honors Discount')};
        return k;
    }
    return {roomTypeCode: 'Q2', roomTypeName: names.Q2, roomOccupancy: 2,
        roomOnlyRates: [cashRate('Q2', 'FLEX', 210, false), cashRate('Q2', 'ADV', 150, true), cashRate('Q2', 'CONF', 100, false, 'Corporate rate', {confidentialRates: true}), cashRate('Q2', 'AAA', 170, false, 'AAA rate', {specialRateType: 'AAA'}), cashRate('Q2', 'PKG', 230, false, 'Breakfast Package'), cashRate('Q2', 'MYSTERY', 240, null, 'Mystery rate')],
        redemptionRoomRates: [{roomTypeCode: 'Q2', ratePlanCode: 'AWARD', totalCostPoints: 35000, ratePlan: {ratePlanName: 'Standard Room Reward', redemptionType: 'standard'}, guarantee: policy(), pamEligibleRoomRate: {roomTypeCode: 'Q2', ratePlan: {ratePlanCode: 'PAM'}}}]};
}
const multiRoom = (fit: string[] = ['K1', 'Q2']): Scenario['mutate'] => (body, r) => {
    const shop = body.data.hotel.shopAvail;
    if (original(r) === 'getShopAvail') shop.roomTypes = [...fit.map(code => ({roomTypeCode: code, roomTypeName: names[code] ?? 'Room ' + code, roomOccupancy: 2})), {roomTypeCode: 'S0', roomTypeName: names.S0, roomOccupancy: 0}];
    if (original(r) === 'getRoomRates') {
        const code = r.variables.selectedRoomTypeCode;
        shop.roomTypes = [code === 'K1' || code === 'Q2' ? roomsFor(code) : {...rates(), roomTypeCode: code, roomTypeName: names[code] ?? 'Room ' + code,
            roomOnlyRates: rates().roomOnlyRates.map(rate => ({...rate, roomTypeCode: code})), redemptionRoomRates: rates().redemptionRoomRates.map(rate => ({...rate, roomTypeCode: code}))}];
    }
    if (original(r) === 'getShopPaymentOptions') {
        const payment=body.data.hotel.shopPaymentOptions,selected=r.variables.selectedRoomRateCodes[0]?.ratePlanCode;
        for (const row of payment.totals.roomRates) row.roomType.roomTypeName = names[row.roomTypeCode] ?? 'Room ' + row.roomTypeCode;
        if(selected==='HHD'){
            const row=payment.totals.roomRates[0];row.amountBeforeTax=570;row.ratePlan=plan('HHD','Honors Discount');
            payment.totals.totalAmountAfterTax=627;payment.totals.totalAmountAfterTaxInMinorUnits=62700;payment.totals.totalTaxes=57;payment.bookGuarantee=policy(false);
        }
    }
};
async function search(scenario: Scenario, payments: HotelQuery['payments'] = query.payments) {
    const op = new FixtureOperation({rows: [{ctyhocn: 'MIABVHX', miles: 2.5}], ...scenario});
    const listings: HiltonListings = {};
    try { return {raw: await searchHiltonPrices(op, request(payments), {listings}), listings, op}; } finally { op.close(); }
}

test('every fit room type is read once per payment kind and the cheapest rate per strategy across them is verified', async () => {
    const {raw, listings, op} = await search({mutate: multiRoom()});
    assert.equal(raw.status, 'partial', 'Points & Money always leaves other allocations unchecked');
    const reads = op.requests.map(r => [original(r), r.variables.selectedRoomTypeCode ?? r.variables.selectedRoomRateCodes?.[0]?.roomTypeCode ?? null, r.variables.specialRates.hhonors]);
    assert.deepEqual(reads, [['getShopAvail', null, false], ['getRoomRates', 'K1', false], ['getRoomRates', 'Q2', false], ['getShopPaymentOptions', 'K1', false], ['getShopPaymentOptions', 'Q2', false],
        ['getShopAvail', null, true], ['getRoomRates', 'K1', true], ['getRoomRates', 'Q2', true], ['getShopPaymentOptions', 'K1', true], ['getShopPaymentOptions', 'K1', true]], 'the unfit room type is never read');
    const quotes = raw.hotels[0]!.prices.quotes;
    assert.deepEqual(quotes.map(q => [q.strategy, q.rooms[0]!.roomTypeCode, q.rooms[0]!.ratePlanCode]), [['cash-refundable', 'K1', 'HHD'], ['cash-nonrefundable', 'Q2', 'ADV'], ['points', 'K1', 'AWARD'], ['cash_points', 'K1', 'AWARD']]);
    const listing = listings.MIABVHX!;
    assert.equal(validHiltonListing(listing), true);
    assert.deepEqual(listing.roomTypes, {cash: {fit: 2, read: 2}, points: {fit: 2, read: 2}});
    assert.equal(listing.cashUnit, 'night', 'the verified HHD rate: listed 190 × 3 nights equals its pre-tax stay amount 570');
    assert.deepEqual(listing.rates.map(r => [r.payment, r.roomTypeCode, r.ratePlanCode, r.rateType, r.amount, r.refundable]), [
        ['cash', 'K1', 'FLEX', 'retail', 200, true], ['cash', 'K1', 'HHD', 'member', 190, null], ['cash', 'K1', 'ADV', 'retail', 180, false],
        ['cash', 'Q2', 'FLEX', 'retail', 210, true], ['cash', 'Q2', 'ADV', 'retail', 150, false], ['cash', 'Q2', 'AAA', 'special', 170, true], ['cash', 'Q2', 'PKG', 'package', 230, true], ['cash', 'Q2', 'MYSTERY', 'retail', 240, null],
        ['points', 'K1', 'AWARD', 'member', 30000, true], ['points', 'Q2', 'AWARD', 'member', 35000, true]], 'confidential rates are never listed');
});

test('normalized offers: verified totals for the selected rates, every other rate as listed and never with a total', async () => {
    const {raw, listings} = await search({mutate: multiRoom()});
    const result = authenticatedHiltonResult(query, raw, {}, false, listings);
    const offers = result.hotels[0]!.offers;
    assert.deepEqual(offers.map(o => [o.payment, o.rooms[0]!.code, o.rateCode, o.rateEvidence?.totals, o.rateEvidence?.rateType, o.cash?.total ?? null, o.scope.unit]), [
        ['cash', 'K1', 'HHD', 'verified', 'member', null, 'all_rooms_stay'], ['cash', 'Q2', 'ADV', 'verified', 'retail', null, 'all_rooms_stay'], ['points', 'K1', 'AWARD', 'verified', 'member', null, 'all_rooms_stay'], ['cash_points', 'K1', 'AWARD', 'verified', 'member', null, 'all_rooms_stay'],
        ['cash', 'K1', 'FLEX', 'as-listed', 'retail', null, 'per_room_night'], ['cash', 'K1', 'ADV', 'as-listed', 'retail', null, 'per_room_night'],
        ['cash', 'Q2', 'FLEX', 'as-listed', 'retail', null, 'per_room_night'], ['cash', 'Q2', 'AAA', 'as-listed', 'special', null, 'per_room_night'], ['cash', 'Q2', 'PKG', 'as-listed', 'package', null, 'per_room_night'], ['cash', 'Q2', 'MYSTERY', 'as-listed', 'retail', null, 'per_room_night'], ['points', 'Q2', 'AWARD', 'as-listed', 'member', null, 'all_rooms_stay']]);
    assert.deepEqual(offers.slice(0, 2).map(o => o.cash?.amount), [627, 594], 'verified cash keeps its payment-read stay amount');
    const listed = offers.find(o => o.rateCode === 'AAA')!;
    assert.deepEqual([listed.cash?.amount, listed.cash?.taxesIncluded, listed.cash?.mandatoryCharges, listed.cancellation.refundable], [170, 'unverified', 'unverified', true]);
    assert.match(result.hotels[0]!.roomsCoverage!, /10 listed rate\(s\); cash: 2 of 2 fit room type\(s\) read; points: 2 of 2 fit room type\(s\) read\./);
});

test('the default summary shows the cheapest rate per payment; --all-rates lists room type → rates with type and totals labels', async () => {
    const {raw, listings} = await search({mutate: multiRoom()});
    const result = authenticatedHiltonResult(query, raw, {}, false, listings);
    const summary = hotelJSON(result).hotels[0]!;
    assert.deepEqual(summary.offers.map(o => [o.payment, o.rooms[0]!.code, o.rateCode]), [['cash', 'Q2', 'ADV'], ['points', 'K1', 'AWARD'], ['cash_points', 'K1', 'AWARD']]);
    assert.equal(summary.totalOffersReturned, 11);
    const text = renderHotels(result, {});
    assert.match(text, /Showing the cheapest eligible quote per requested payment \(3 of 11 eligible quotes across 2 room type\(s\)\); --all-rates lists every room type and rate\./);
    assert.match(text, /Rate type: retail\. Stay amount verified with Hilton's payment-totals read/);
    const all = renderHotels(result, {allRates: true});
    assert.equal(hotelJSON(result, {allRates: true}).hotels[0]!.offers.length, 11);
    assert.match(all, /\n {2}Room type: One King Bed \(5 rates\)\n {4}One King Bed \| cash \| USD 627\.00/);
    assert.match(all, /\n {2}Room type: Two Queen Beds \(6 rates\)\n/);
    assert.match(all, /Two Queen Beds \| cash \| USD 170\.00 per room\/night, from; final stay total unverified \| refundable \| AAA rate\n {6}Rate type: special\. Amount as listed in Hilton's room list \(per room per night, before taxes, as the verified rate's pre-tax stay amount showed\); taxes and fees per listed fields: none listed; total not verified\. Cancellation deadline not listed\./);
    assert.match(all, /Two Queen Beds \| points \| 35,000 Hilton Honors points/);
    assert.match(all, /Mystery rate\n {6}Rate type: retail\..*Cancellation terms not listed\./);
    assert.doesNotMatch(all, /Corporate rate/);
});

async function price(fit: string[], context: {spent?: number; roomReadWindowMs?: number}, mutate = multiRoom(fit)) {
    const op = new FixtureOperation({currency: 'USD', mutate});
    try {
        const page = await op.call('tab.create', {route: 'hilton.rooms', href: 'https://www.hilton.com/en/book/reservation/rooms/?ctyhocn=MIABVHX', intentId: 'f'.repeat(32)});
        const listing: {value?: HiltonHotelListing} = {};
        const {destination: _d, ...q} = request(['cash']).query;
        const result = await hiltonConnectorPrices(op, page.document as any, salt, {...q, ctyhocn: 'MIABVHX'}, undefined, {tab: page.tab as any, pause: async () => {}, listing, ...context});
        assert.equal(validHiltonNativePriceResult(result), true);
        return {result, listing: listing.value!, op};
    } finally { op.close(); }
}
test('room-rate reads stop once the pricing slot leaves only room for the payment reads; the rest stay unread, not empty', async () => {
    const {result, listing, op} = await price(['K1', 'Q2', 'R3', 'R4', 'R5'], {roomReadWindowMs: 0});
    assert.equal(result.status, 'complete');
    assert.equal(op.requests.filter(r => original(r) === 'getRoomRates').length, 1, 'the first room type is always read');
    assert.deepEqual(listing.roomTypes, {cash: {fit: 5, read: 1}});
    assert.deepEqual(result.quotes.map(q => q.rooms[0]!.roomTypeCode), ['K1', 'K1']);
    const raw = {...(await search({mutate: multiRoom()}, ['cash'])).raw};
    raw.hotels = [{...raw.hotels[0]!, prices: result}];
    const rendered = authenticatedHiltonResult({...query, payments: ['cash']}, raw, {}, false, {MIABVHX: listing});
    assert.match(rendered.hotels[0]!.roomsCoverage!, /cash: 1 of 5 fit room type\(s\) read\. Room types not read within the page's pricing window are unverified, not unavailable\./);
});
test('a strategy with no candidate in the read room types is unverified while room types remain unread', async () => {
    // K1 offers no non-refundable rate; only the unread Q2 does.
    const refundableOnly: Scenario['mutate'] = (body, r, i) => { multiRoom()!(body, r, i); if (original(r) === 'getRoomRates' && r.variables.selectedRoomTypeCode === 'K1') body.data.hotel.shopAvail.roomTypes[0].roomOnlyRates.splice(1, 1); };
    const unread = await price(['K1', 'Q2'], {roomReadWindowMs: 0}, refundableOnly);
    assert.deepEqual(unread.result.coverage.map(c => [c.strategy, c.status]), [['cash-refundable', 'quoted'], ['cash-nonrefundable', 'unverified']]);
    const read = await price(['K1', 'Q2'], {}, refundableOnly);
    assert.deepEqual(read.result.coverage.map(c => [c.strategy, c.status]), [['cash-refundable', 'quoted'], ['cash-nonrefundable', 'quoted']]);
    assert.equal(read.result.quotes[1]!.rooms[0]!.roomTypeCode, 'Q2');
});

test('room-rate reads keep the payment reads inside the per-hotel request cap of an earlier attempt', async () => {
    const {result, listing} = await price(Array.from({length: 16}, (_, i) => 'R' + (i + 1)), {spent: 44});
    assert.equal(result.status, 'complete');
    assert.deepEqual(listing.roomTypes, {cash: {fit: 16, read: 9}});
    assert.equal(result.requestCount + 44 <= 60, true);
});

test('rate types come from the rate plan fields', () => {
    assert.equal(hiltonRateType({specialRateType: 'GOV', ratePlanName: 'Government'}), 'special');
    assert.equal(hiltonRateType({ratePlanName: 'Bed and Breakfast'}), 'package');
    assert.equal(hiltonRateType({ratePlanName: 'Advance Purchase'}), 'retail');
    assert.equal(hiltonRateType({ratePlanName: 'Room rate', hhonorsMembershipRequired: true}), 'member');
    assert.equal(hiltonRateType({ratePlanName: 'Honors Discount'}, {honorsChild: true}), 'member');
    assert.equal(hiltonRateType({ratePlanName: 'Standard Room Reward'}, {redemption: true}), 'member');
});

test('live (e364763): reads that start together on one document share one pinned-document probe', async () => {
    const {result, op} = await price(['K1', 'Q2', 'R3'], {});
    assert.equal(result.status, 'complete');
    const fetches = op.calls.filter(c => c.method === 'fetch.read').length, probes = op.calls.filter(c => c.method === 'document.probe').length;
    assert.equal(fetches, 6, 'availability, three room types, two payments');
    assert.equal(probes, fetches - 2, 'the three room reads dispatched together probed the page once');
});

test('live (142a99d): a room type whose rates read returns a non-JSON 200 body is unverified alone; the search goes on', async () => {
    const notJson = () => new Response('<html>busy</html>', {status: 200, headers: {'content-type': 'text/html'}});
    const {raw, listings} = await search({mutate: multiRoom(), pricing: r => original(r) === 'getRoomRates' && r.variables.selectedRoomTypeCode === 'Q2' ? notJson() : undefined});
    assert.equal(raw.status, 'partial');
    assert.deepEqual(raw.hotels[0]!.prices.quotes.map(q => [q.strategy, q.rooms[0]!.roomTypeCode, q.rooms[0]!.ratePlanCode]), [['cash-refundable', 'K1', 'FLEX'], ['cash-nonrefundable', 'K1', 'ADV'], ['points', 'K1', 'AWARD'], ['cash_points', 'K1', 'AWARD']]);
    assert.deepEqual(listings.MIABVHX!.roomTypes, {cash: {fit: 2, read: 1, unusable: 1}, points: {fit: 2, read: 1, unusable: 1}});
    assert.ok(listings.MIABVHX!.rates.every(r => r.roomTypeCode === 'K1'));
    const result = authenticatedHiltonResult(query, raw, {}, false, listings);
    assert.match(result.hotels[0]!.roomsCoverage!, /cash: 1 of 2 fit room type\(s\) read \(1 returned an unusable response; unverified\)/);
});

test('every room type unusable leaves the strategies unverified, never unavailable, and never fails the search', async () => {
    const {raw, listings} = await search({mutate: multiRoom(), pricing: r => original(r) === 'getRoomRates' ? new Response('', {status: 200, headers: {'content-type': 'text/html'}}) : undefined}, ['cash']);
    assert.equal(raw.status, 'partial');
    assert.deepEqual(raw.hotels[0]!.prices.coverage.map(c => c.status), ['unverified', 'unverified']);
    assert.deepEqual(listings.MIABVHX!.roomTypes, {cash: {fit: 2, read: 0, unusable: 2}});
});
