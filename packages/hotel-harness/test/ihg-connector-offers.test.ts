import assert from 'node:assert/strict';
import test from 'node:test';
import type {IhgPriceQuery} from '../../browser-extension/src/hotel/providers/ihg/protocol.js';
import type {IhgPropertyProjection} from '../../browser-extension/src/hotel/providers/ihg/search-page.js';
import {roomUrl} from '../src/providers/ihg/connector-catalog.js';
import {offersPayload, resolvedLabel, rewardSource} from './fixtures/ihg-connector.js';
import {engineOffers, legacyOffers} from './fixtures/ihg-legacy.js';

const stay = {checkIn: '2026-11-23', checkOut: '2026-11-25', adults: 2};
const queryOf = (payments: IhgPriceQuery['payments']): IhgPriceQuery => ({destination: 'Miami', ...stay, currency: 'USD', payments});
const property: IhgPropertyProjection = {code: 'MIABC', name: 'Holiday Inn Miami MIABC', address: '1 Test Street, Miami, FL, 33101, United States', brand: 'Holiday Inn', availability: 'AVAILABLE', distanceKm: 4, rating: null, roomLink: roomUrl(resolvedLabel, queryOf(['cash']), 'MIABC')};
const all: IhgPriceQuery['payments'] = ['cash', 'points', 'cash_points'];

// Each case edits the provider payload; the 0.3 page function and the engine read the same data.
const cases: [string, IhgPriceQuery['payments'], (payload: any) => void, boolean?][] = [
    ['cash offer with fees and taxes', ['cash'], () => {}],
    ['observed Reward Night: pure points and six Points & Cash splits', all, () => {}],
    ['points only', ['points'], () => {}],
    ['mixed only', ['cash_points'], () => {}],
    ['no hotel in the response is unavailable', ['cash'], p => { p.hotels = []; }],
    ['an unavailable offer is skipped', ['cash'], p => { p.hotels[0].rateDetails.offers[0].availableStatus = 'SOLD_OUT'; }],
    ['refundability unknown skips the offer', ['cash'], p => { p.hotels[0].rateDetails.offers[0].policies.isRefundable = 'maybe'; }],
    ['currency absent', ['cash'], p => { delete p.hotels[0].propertyCurrency; }],
    ['currency unsupported', ['cash'], p => { p.hotels[0].propertyCurrency = 'EUR'; }],
    ['product definitions absent', ['cash'], p => { delete p.hotels[0].productDefinitions; }],
    ['rate plan definitions of the wrong type', ['cash'], p => { p.hotels[0].ratePlanDefinitions = {}; }],
    ['offers absent', ['cash'], p => { delete p.hotels[0].rateDetails.offers; }],
    ['wrong period', ['cash'], p => { p.hotels[0].rateDetails.offers[0].productUses[0].period.end = '2026-11-30'; }],
    ['wrong occupancy', ['cash'], p => { p.hotels[0].rateDetails.offers[0].productUses[0].guestCounts[0].count = 1; }],
    ['a child in the occupancy', ['cash'], p => { p.hotels[0].rateDetails.offers[0].productUses[0].guestCounts.push({guestType: 'CHILD', count: 1}); }],
    ['stay total does not reproduce the nightly rate', ['cash'], p => { p.hotels[0].rateDetails.offers[0].totalRate.amountAfterTax = '999'; }],
    ['fee groups that do not sum to the subtotal', ['cash'], p => { p.hotels[0].rateDetails.offers[0].totalRate.feeTaxSubTotals[0].feeTaxGroups[0].amount = '5'; }],
    ['a breakfast package is not a room-only quote', ['cash'], p => { p.hotels[0].ratePlanDefinitions[0].name = 'Best Flexible with breakfast'; }],
    ['a package-flagged plan', ['cash'], p => { p.hotels[0].ratePlanDefinitions[0].isPackage = true; }],
    ['a rate plan with confidential amounts', ['cash'], p => { p.hotels[0].ratePlanDefinitions[0].areAmountsConfidential = true; }],
    ['private-looking room text fails closed', ['cash'], p => { p.hotels[0].productDefinitions[0].description = 'See https://private.example/room'; }],
    ['a second hotel in the response', ['cash'], p => { p.hotels.push({...structuredClone(p.hotels[0]), hotelMnemonic: 'OTHER'}); }],
    ['the response dates do not match the stay', ['cash'], p => { p.endDate = '2026-11-30'; }],
    ['an unrequested hotel echo', ['cash'], p => { p.hotels[0].hotelMnemonic = 'MIAXX'; }],
    ['two rooms, cheapest per room and rate, sorted by total', ['cash'], p => {
        const hotel = p.hotels[0];
        hotel.productDefinitions.push({inventoryTypeCode: 'QUEEN', inventoryTypeName: '2 Queen', description: 'Room only', productCode: 'SR', isAvailable: true, isDisplayable: true});
        const base = hotel.rateDetails.offers[0];
        const queen = structuredClone(base); queen.productUses[0].inventoryTypeCode = 'QUEEN'; queen.totalRate.amountAfterTax = '200'; queen.totalRate.average = {baseAmount: '80', basePlusExcludedFeesAmount: '90', amountAfterTax: '100'}; queen.totalRate.feeTaxSubTotals = [{otaCodeType: 'TAX', isIncludedInRate: true, amount: '20', feeTaxGroups: []}];
        const cheap = structuredClone(base); cheap.totalRate.amountAfterTax = '192'; cheap.totalRate.average.amountAfterTax = '96'; cheap.totalRate.average.baseAmount = '80'; cheap.totalRate.average.basePlusExcludedFeesAmount = '88'; cheap.totalRate.feeTaxSubTotals = [{otaCodeType: 'TAX', isIncludedInRate: true, amount: '20', feeTaxGroups: [{amount: '20', feeTaxDefIds: []}]}];
        hotel.rateDetails.offers.push(queen, cheap);
    }],
    ['identical repeated rate plan definitions are legitimate', ['cash'], p => { p.hotels[0].ratePlanDefinitions.push(structuredClone(p.hotels[0].ratePlanDefinitions[0])); }],
    ['reward arithmetic that does not add up leaves rewards uncorrelated', all, p => { p.hotels[0].rateDetails.offers[1].rewardNights.pointsOnly.totalPoints = 41001; }],
    ['a Points & Cash option with the wrong currency', all, p => { p.hotels[0].rateDetails.offers[1].rewardNights.pointsCash.options[0].currency = 'EUR'; }],
    ['a Points & Cash option without consent text', all, p => { p.hotels[0].rateDetails.offers[1].rewardNights.pointsCash.options[0].consent = ''; }],
    ['a Points & Cash option with a shifted stay date', all, p => { p.hotels[0].rateDetails.offers[1].rewardNights.pointsCash.options[1].daily[0].stayDate = '2026-11-24'; }],
    ['Points & Cash options of the wrong type', all, p => { p.hotels[0].rateDetails.offers[1].rewardNights.pointsCash.options = 'broken'; }],
    ['a reward offer that is not available', all, p => { p.hotels[0].rateDetails.offers[1].availableStatus = 'UNAVAILABLE'; }],
    ['reward fees are kept beside the reward offers', all, p => { p.hotels[0].rateDetails.feeTaxDefinitions.push({id: 9, name: 'Resort fee', formattedDescription: 'USD 25 per night', chargeFrequency: 'PER_NIGHT', currency: 'USD', values: [{value: '25'}], otaCodeType: 'FEE'}); }],
];
for (const [name, payments, edit] of cases) test(`engine and 0.3 offers page agree: ${name}`, async () => {
    const query = queryOf(payments), payload = offersPayload({stay, code: 'MIABC', rewards: payments.some(payment => payment !== 'cash')});
    edit(payload);
    const legacy = await legacyOffers(payload, query, property), engine = await engineOffers(payload, query, property);
    if (process.env.IHG_PARITY_TRACE) console.log(name, '=>', legacy.status, legacy.phase, legacy.hotel ? legacy.hotel.quotes.length + 'q/' + legacy.hotel.rewards.summary.status : '-');
    assert.deepEqual(engine, legacy);
});
test('the observed Reward Night survives the engine with every split', async () => {
    const result = await engineOffers(offersPayload({stay, code: 'MIABC', rewards: true}), queryOf(all), property);
    assert.equal(result.status, 'ready');
    const offer = result.hotel!.rewards.offers[0]!;
    assert.equal(offer.pointsOnly!.totalPoints, rewardSource.rewardNights.pointsOnly.totalPoints);
    assert.deepEqual(offer.pointsCash!.options.map(option => [option.totalPoints, option.totalCash]), rewardSource.rewardNights.pointsCash.options.map((option: any) => [option.totalPoints, option.totalCash]));
    assert.equal(result.hotel!.rewards.summary.status, 'captured');
    assert.doesNotMatch(JSON.stringify(result), /KEY_CANARY|PRIVATE/);
});
test('accepted difference: conflicting repeated rate plan definitions are refused, not first-wins', async () => {
    const payload = offersPayload({stay, code: 'MIABC'});
    payload.hotels[0].ratePlanDefinitions.push({code: 'FLEX', name: 'Another Flexible', isLoyaltyIdRequired: false});
    const legacy = await legacyOffers(payload, queryOf(['cash']), property), engine = await engineOffers(payload, queryOf(['cash']), property);
    assert.equal(legacy.status, 'ready');
    // The registered projection guard drops the confidential amounts of a conflicting plan, so no quote is built.
    assert.notEqual(engine.status, 'ready');
});
