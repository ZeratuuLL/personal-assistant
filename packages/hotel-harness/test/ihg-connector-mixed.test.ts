import assert from 'node:assert/strict';
import test from 'node:test';
import type {IhgProfilePriceRequest as IhgPriceRequest} from '../src/providers/ihg/protocol.js';
import {hotelProvider} from '../src/providers/index.js';
import {renderComparison, type HotelComparisonResult} from '../src/comparison.js';
import {aggregatePaymentCoverage, offerEligibility, renderOffers} from '../src/offers.js';
import {searchIhgPrices} from '../src/providers/ihg/connector-search.js';
import {normalizeIhgHotel} from '../src/providers/ihg/normalize.js';
import {parsePayments} from '../src/request.js';
import {hotelJSON, renderHotels} from '../src/search.js';
import type {HotelOption, HotelQuery, SearchCriteria} from '../src/types.js';
import {IhgFixtureOperation, offersPayload, rewardSource as observed, salt} from './fixtures/ihg-connector.js';
import {resultFixture} from './fixtures/result.js';

// The ihg-mixed expectations, reproduced through the engine: the observed provider response goes
// through the primitives, the engine's projection and the shared normalization, instead of a
// hand-built evidence fixture.
const stay = {checkIn: '2026-11-23', checkOut: '2026-11-25', adults: 2};
const all: HotelQuery['payments'] = ['cash', 'points', 'cash_points'];
const query: HotelQuery = {source: 'ihg', profile: 'synthetic', destination: 'Miami', checkIn: stay.checkIn, checkOut: stay.checkOut, occupancy: [{adults: 2, childAges: []}], currency: 'USD', payments: all};
const norm = (text: string) => text.normalize('NFKC').replace(/\s+/g, ' ').trim();
const reward = (payload: any, index = 0) => payload.hotels[0].rateDetails.offers.filter((offer: any) => offer.ratePlanCode !== 'FLEX')[index];
const requestOf = (q: HotelQuery): IhgPriceRequest => ({source: 'ihg', profile: q.profile, action: 'search-prices-v2', query: {destination: q.destination, checkIn: q.checkIn, checkOut: q.checkOut, adults: 2, currency: 'USD', payments: [...q.payments]}, maxDistanceKm: 48.28032, name: null, brand: null});
/** The engine run for one hotel whose offers response is `payload`, normalized as the CLI does. */
async function property(payload: any, q: HotelQuery = query, criteria: SearchCriteria = {}): Promise<HotelOption> {
    const op = new IhgFixtureOperation({hotels: [{code: 'MIABC', km: 1.2}], offers: () => payload});
    try {
        const raw = await searchIhgPrices(op, requestOf(q), {pause: async () => {}, configWaitMs: 50});
        assert.ok(raw.hotels.length === 1, 'the engine returned the hotel: ' + raw.status + ' ' + raw.phase);
        return normalizeIhgHotel(q, raw, criteria);
    } finally { op.close(); }
}
const fresh = (payments: HotelQuery['payments'] = all) => offersPayload({stay, code: 'MIABC', rewards: payments.some(p => p !== 'cash'), cash: payments.includes('cash')});

test('observed native Points & Cash totals and all six distinct splits survive the engine and normalization', async () => {
    const hotel = await property(fresh()), mixed = hotel.offers.filter(offer => offer.payment === 'cash_points');
    assert.equal(mixed.length, 6);
    assert.equal(hotel.paymentCoverage.cash_points.status, 'available');
    assert.equal(hotel.offers.find(o => o.payment === 'cash')?.cash?.total, 240);
    assert.equal(hotel.offers.find(o => o.payment === 'points')?.points?.amount, 41000);
    assert.deepEqual(mixed.map(offer => [offer.points?.amount, offer.cash?.amount]), [[37000, 38], [33000, 66], [29000, 90], [25000, 110], [21000, 130], [11000, 176]]);
    assert.equal(new Set(mixed.map(offer => offer.id)).size, 6);
    for (const [i, offer] of mixed.entries()) {
        const native = observed.rewardNights.pointsCash.options[i];
        assert.equal(offer.mixed?.depositId, native.depositId);
        assert.equal(offer.mixed?.purchaseConsent, norm(native.consent));
        assert.equal(offer.mixed?.cashRefundRules, norm(observed.rewardNights.pointsCash.nonRefundable));
        // Registered provider text is canonicalized (whitespace collapsed) before it leaves the browser, as 0.3's clean() did.
        assert.equal(offer.mixed?.pointsRefundRules, norm(observed.cancellation.description));
        assert.equal(offer.mixed?.pointsPurchased, native.totalPointsPurchased);
        assert.equal(offer.mixed?.pointsRedeemed, 41000);
        assert.equal(offer.cash?.total, undefined);
        assert.equal(offer.cash?.mandatoryCharges, 'unverified');
        assert.equal(offer.scope.unit, 'all_rooms_stay');
        assert.equal(offer.mixed?.splitCoverage, 'one-of-multiple');
        assert.equal(offer.cancellation.refundable, undefined);
        assert.equal(offer.mixed?.reservationRefundable, true);
        assert.equal(offer.mixed?.cashPurchaseRefundable, false);
    }
});
test('missing or empty mixed blocks stay unverified even when pure points were checked', async () => {
    for (const block of [undefined, null, {}, {options: []}, {nonRefundable: observed.rewardNights.pointsCash.nonRefundable}]) {
        const payload = fresh();
        if (block === undefined) delete reward(payload).rewardNights.pointsCash; else reward(payload).rewardNights.pointsCash = block;
        const hotel = await property(payload);
        assert.equal(hotel.offers.some(o => o.payment === 'cash_points'), false);
        assert.equal(hotel.paymentCoverage.cash_points.status, 'unverified');
        assert.equal(hotel.offers.find(o => o.payment === 'points')?.points?.amount, 41000);
    }
});
test('malformed mixed options discard only invalid splits when the remaining native splits are usable', async () => {
    const options = (payload: any) => reward(payload).rewardNights.pointsCash.options;
    const edits: {edit:(payload:any)=>void;mixed:number;failures?:number}[] = [
        {edit:p => { options(p)[0].daily[0].stayDate = '2026-11-24'; },mixed:5,failures:1},
        {edit:p => { options(p)[0].daily[0].points++; },mixed:5,failures:1},
        {edit:p => { options(p)[0].daily[0].points = -1; },mixed:5,failures:1},
        {edit:p => { options(p)[0].averageDailyPoints = 1; },mixed:5,failures:1},
        {edit:p => { options(p)[0].totalPoints = 37000.5; },mixed:5,failures:1},
        {edit:p => { options(p)[0].currency = 'EUR'; },mixed:5,failures:1},
        {edit:p => { options(p)[0].totalCash = -1; },mixed:5,failures:1},
        {edit:p => { options(p)[0].averageDailyCash = 20; },mixed:5,failures:1},
        {edit:p => { options(p)[0].totalPointsPurchased = 1; },mixed:5,failures:1},
        {edit:p => { options(p)[0].totalPointsRedeemed = 41001; },mixed:5,failures:1},
        {edit:p => { options(p)[0].consent = ''; },mixed:5,failures:1},
        {edit:p => { options(p)[0].consent = 'I authorize a charge. '.repeat(400); },mixed:5,failures:1},
        {edit:p => { delete reward(p).rewardNights.pointsCash.nonRefundable; },mixed:0,failures:1},
        {edit:p => { reward(p).policies.cancellationNoShow.description = ''; },mixed:0,failures:1},
        {edit:p => { options(p)[0].depositId = 'x'.repeat(129); },mixed:5,failures:1},
        {edit:p => { delete options(p)[0].depositId; },mixed:5,failures:1},
        {edit:p => { options(p)[1].depositId = options(p)[0].depositId; },mixed:6},
        {edit:p => { reward(p).rewardNights.pointsCash.options = 'not-an-array'; },mixed:0,failures:1},
    ];
    for (const [index, expectation] of edits.entries()) {
        const payload = fresh(); expectation.edit(payload);
        const hotel = await property(payload);
        assert.equal(hotel.offers.filter(o => o.payment === 'cash_points').length, expectation.mixed, 'edit ' + index);
        assert.equal(hotel.paymentCoverage.cash_points.status, expectation.mixed ? 'available' : 'error', 'edit ' + index);
        assert.equal(hotel.paymentCoverage.cash_points.failureCount, expectation.failures, 'edit ' + index);
        assert.equal(hotel.offers.find(o => o.payment === 'cash')?.cash?.total, 240, 'edit ' + index);
        assert.equal(hotel.offers.find(o => o.payment === 'points')?.points?.amount, 41000, 'edit ' + index);
        if (expectation.mixed === 5) assert.deepEqual(hotel.offers.filter(o=>o.payment==='cash_points').map(o=>JSON.parse(o.id)[3]),[1,2,3,4,5],'source option identities survive edit '+index);
        if (expectation.failures) assert.match(hotel.paymentCoverage.cash_points.detail ?? '', /could not be verified/);
    }
});
test('missing pure-points prerequisite cannot verify mixed amounts and does not erase cash', async () => {
    const payload = fresh(); delete reward(payload).rewardNights.pointsOnly;
    const hotel = await property(payload);
    assert.equal(hotel.paymentCoverage.cash_points.status, 'error');
    assert.equal(hotel.offers.find(o => o.payment === 'cash')?.cash?.total, 240);
    assert.equal(hotel.offers.some(offer => offer.payment === 'cash_points'), false);
});
test('large native option sets and repeated rate rows retain every split with row-scoped identities', async () => {
    const template = (payload: any) => structuredClone(reward(payload).rewardNights.pointsCash.options[0]);
    const withRates = (payload: any, from: number, to: number) => {
        const base = reward(payload), plans = payload.hotels[0].ratePlanDefinitions;
        for (let i = from; i < to; i++) { plans.push({code: 'REWARD' + i, name: 'REWARD NIGHTS', isRewardNight: true}); payload.hotels[0].rateDetails.offers.push({...structuredClone(base), ratePlanCode: 'REWARD' + i}); }
    };
    const payload = fresh(), seed = template(payload);
    reward(payload).rewardNights.pointsCash.options = Array.from({length: 20}, (_, i) => ({...structuredClone(seed), depositId: 'OPTION' + i}));
    assert.equal((await property(payload)).offers.filter(o => o.payment === 'cash_points').length, 20);
    reward(payload).rewardNights.pointsCash.options.push({...structuredClone(seed), depositId: 'EXCESS'});
    assert.equal((await property(payload)).offers.filter(o=>o.payment==='cash_points').length,21);
    withRates(payload, 1, 5);
    const full = await property(payload);
    assert.equal(full.offers.filter(o => o.payment === 'cash_points').length, 105);
    assert.equal(new Set(full.offers.filter(offer => offer.payment === 'cash_points').map(offer => offer.id)).size, 105);
    withRates(payload, 5, 6);
    const overflow = await property(payload);
    assert.equal(overflow.offers.filter(o => o.payment === 'cash_points').length, 126);
    assert.equal(overflow.paymentCoverage.cash_points.status, 'available');
    assert.equal(overflow.offers.find(o => o.payment === 'points')?.points?.amount, 41000);
});
test('cash-only ignores malformed unrequested mixed fields, and mixed-only IHG requests are supported', async () => {
    const payload = fresh(['cash', 'points', 'cash_points']); reward(payload).rewardNights.pointsCash.options = 'broken';
    const cashOnly = {...query, payments: ['cash'] as HotelQuery['payments']}, hotel = await property(payload, cashOnly);
    assert.equal(hotel.offers.some(o => o.payment === 'cash_points'), false);
    assert.equal(hotel.paymentCoverage.cash_points.status, 'not-requested');
    assert.equal(hotel.offers.length, 1);
    const onlyMixed = {...query, payments: ['cash_points'] as HotelQuery['payments']};
    assert.doesNotThrow(() => hotelProvider('ihg').assertQuerySupported(onlyMixed));
    assert.deepEqual(parsePayments(), ['cash', 'points']);
    const mixed = await property(fresh(['cash_points']), onlyMixed);
    assert.equal(mixed.offers.length, 6);
    assert.ok(mixed.offers.every(offer => offer.payment === 'cash_points'));
    assert.throws(() => hotelProvider('ihg').assertQuerySupported({...onlyMixed, occupancy: [...query.occupancy, ...query.occupancy]}), {code: 'OCCUPANCY_UNSUPPORTED'});
});
test('mixed cash budgets remain unverified while exact program points budgets select actual splits', async () => {
    const only = {...query, payments: ['cash_points'] as HotelQuery['payments']};
    const cashCriteria = {budgets: {cash: {max: 1000}}}, cashBound = (await property(fresh(['cash_points']), only, cashCriteria)).offers;
    assert.ok(cashBound.every(offer => offerEligibility(offer, cashCriteria) === 'budget-unverified'));
    const pointsCriteria = {budgets: {points: {program: 'IHG One Rewards', max: 25000}}}, pointsBound = (await property(fresh(['cash_points']), only, pointsCriteria)).offers;
    assert.deepEqual(pointsBound.filter(offer => offerEligibility(offer, pointsCriteria) === 'eligible').map(offer => offer.points?.amount), [25000, 21000, 11000]);
    const wrongCriteria = {budgets: {points: {program: 'Hilton Honors', max: 999999}}}, wrongProgram = (await property(fresh(['cash_points']), only, wrongCriteria)).offers;
    assert.ok(wrongProgram.every(offer => offerEligibility(offer, wrongCriteria) === 'budget-unverified'));
});
test('mixed coverage retains partial room failures at hotel and aggregate levels', async () => {
    const payload = fresh(), bad = structuredClone(reward(payload));
    payload.hotels[0].productDefinitions.push({inventoryTypeCode: 'BAD', inventoryTypeName: 'Second room', description: 'Room only', productCode: 'SR', isAvailable: true, isDisplayable: true});
    bad.productUses[0].inventoryTypeCode = 'BAD'; bad.rewardNights.pointsCash.nonRefundable = '';
    payload.hotels[0].ratePlanDefinitions.push({code: 'BADRATE', name: 'REWARD NIGHTS', isRewardNight: true}); bad.ratePlanCode = 'BADRATE';
    payload.hotels[0].rateDetails.offers.push(bad);
    const hotel = await property(payload);
    assert.equal(hotel.paymentCoverage.cash_points.status, 'available');
    assert.equal(hotel.paymentCoverage.cash_points.failureCount, 1);
    const coverage = aggregatePaymentCoverage(query, [hotel]);
    assert.equal(coverage.cash_points.status, 'available');
    assert.equal(coverage.cash_points.failureCount, 1);
    assert.match(coverage.cash_points.detail ?? '', /Partial failure/);
});
test('single and comparison output preserve all selected splits and separate cancellation from nonrefundable cash purchase', async () => {
    const q = {...query, payments: ['cash_points'] as HotelQuery['payments']}, hotel = await property(fresh(['cash_points']), q);
    const result = resultFixture(q, [hotel], hotel.roomsCapturedAt!), plain = {checkIn: q.checkIn, checkOut: q.checkOut};
    const comparison: HotelComparisonResult = {version: 1, capturedAt: result.capturedAt, request: {targets: [{source: q.source, profile: q.profile}], destination: q.destination, occupancy: q.occupancy, currency: q.currency, payments: q.payments, stays: plain, criteria: {roomLimit: 1}}, plannedStays: [plain], attemptedStays: [plain], outcomes: [{query: q, status: 'success', result}], coverage: 'Synthetic comparison.'};
    assert.equal(hotelJSON(result, {roomLimit: 1}).hotels[0]?.offers?.length, 6);
    for (const text of [renderHotels(result, {roomLimit: 1, allRates: true}), renderComparison(comparison, {allRates: true}), renderOffers(hotel.offers).join('\n')]) {
        assert.match(text, /37,000 IHG One Rewards points \+ USD 38.00 cash purchase/);
        assert.match(text, /cash purchase non-refundable/);
        assert.match(text, /reservation cancellation: refundable subject to terms/);
        assert.match(text, /additional reward-stay cash fees unverified/);
        assert.match(text, /reward applicability unverified/);
        assert.match(text, /This point purchase fee is non-refundable/);
        assert.doesNotMatch(text, /I migrate|199998|USD 38.00 total with taxes/);
        assert.equal((text.match(/This point purchase fee is non-refundable/g) ?? []).length, 1, 'shared native terms are displayed once per room/rate');
    }
});
test('a malformed reward row does not discard valid mixed or pure-points rows', async () => {
    for (const kind of ['pure-points', 'mixed'] as const) for (const failedFirst of [true, false]) {
        const payload = fresh(), bad = reward(payload), good = structuredClone(bad);
        good.ratePlanCode = 'GOOD'; payload.hotels[0].ratePlanDefinitions.push({code: 'GOOD', name: 'REWARD NIGHTS', isRewardNight: true});
        if (kind === 'pure-points') bad.rewardNights.pointsOnly.totalPoints++; else bad.rewardNights.pointsCash.options[0].totalCash++;
        const flex = payload.hotels[0].rateDetails.offers[0];
        payload.hotels[0].rateDetails.offers = failedFirst ? [flex, bad, good] : [flex, good, bad];
        const before = structuredClone(payload), hotel = await property(payload);
        assert.equal(hotel.paymentCoverage.cash_points.status, 'available');
        assert.equal(hotel.paymentCoverage.cash_points.failureCount, 1);
        assert.equal(hotel.offers.filter(offer => offer.payment === 'cash_points').length, kind === 'mixed' ? 11 : 6);
        assert.equal(hotel.offers.find(offer => offer.payment === 'cash')?.cash?.total, 240);
        assert.ok(hotel.offers.some(offer => offer.payment === 'points'&&offer.points?.amount===41000));
        if (kind === 'pure-points') assert.deepEqual(hotel.offers.filter(offer => offer.payment === 'points').map(offer=>offer.rateCode), ['GOOD']);
        assert.deepEqual(payload, before, 'normalization never mutates the provider data');
    }
});
