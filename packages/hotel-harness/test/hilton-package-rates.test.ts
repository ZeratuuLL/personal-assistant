// Live real-par2 (2026-12-22, signed in, one room type compared with the site): every cash rate the tool
// listed matched the page, but the page also listed three package rates the tool left out, and its
// prices said they include a mandatory charge per night where the tool said only "before taxes". The
// rooms read selected only the room-only rates. Synthetic values only; nothing here is live evidence.
import assert from 'node:assert/strict';
import test from 'node:test';
import {graphRequest, interpretGraph} from '../src/providers/hilton/graphql.js';
import {listedRates} from '../src/providers/hilton/parse.js';
import {hiltonRoomOf, hiltonRoomsInput} from '../src/providers/hilton/rate-reads.js';
import {stay} from './fixtures/hilton-stay.js';

const charge = 'Includes a 10 USD mandatory charge per night';
const plan = (code: string, name: string) => ({confidentialRates: false, ratePlanName: name, ratePlanDesc: null, ratePlanCode: code});
const guarantee = {nonRefundable: false, isAfterCxlDeadline: false};
const roomOnly = {roomTypeCode: 'K1', ratePlanCode: 'LV0', rateAmount: 199, guarantee, ratePlan: plan('LV0', 'Flexible Rate'), serviceChargeDesc: charge,
    hhonorsDiscountRate: {roomTypeCode: 'K1', ratePlanCode: 'HDR', rateAmount: 189, guarantee, ratePlan: plan('HDR', 'Honors Discount')}};
const body = {data: {hotel: {ctyhocn: stay.code, shopAvailOptions: {maxNumChildren: 0}, shopAvail: {statusCode: 0, currencyCode: 'USD', roomTypes: [{roomTypeCode: 'K1', roomTypeName: '1 King Bed', roomOccupancy: 2,
    roomOnlyRates: [roomOnly],
    // Every rate the room lists: the room-only ones again, and the packages.
    roomRates: [{...roomOnly, hhonorsDiscountRate: undefined}, {roomTypeCode: 'K1', ratePlanCode: 'PKG1', rateAmount: 239, guarantee, ratePlan: plan('PKG1', 'Synthetic Experiences Package'), serviceChargeDesc: charge},
        {roomTypeCode: 'K1', ratePlanCode: 'PKG2', rateAmount: 249, guarantee: {nonRefundable: true, isAfterCxlDeadline: false}, ratePlan: plan('PKG2', '2X Points Package'), serviceChargeDesc: charge}]}]}}}};

test('real-par2: the rooms read selects every rate the room lists; packages are listed, labelled, with the page\'s charge wording', () => {
    const sent = JSON.parse(graphRequest('rooms', hiltonRoomsInput(stay, 'K1', false), stay, {endpoint: undefined, version: undefined}, 'synthetic-cache').body);
    assert.match(sent.query, /roomOnlyRates \{/);
    assert.match(sent.query, /roomRates \{ roomTypeCode ratePlanCode rateAmount /);
    const room = hiltonRoomOf(interpretGraph('rooms', {status: 200, chunk: JSON.stringify(body), complete: true, truncated: false}, stay), stay, 'K1', false);
    const rates = listedRates(room, undefined, stay, true);
    assert.deepEqual(rates.map(rate => [rate.label, rate.qualifier]), [
        ['Flexible Rate', 'cash; refundable'], ['Honors Discount', 'cash; refundable'],
        ['Synthetic Experiences Package', 'cash; package; refundable'], ['2X Points Package', 'cash; package; non-refundable']]);
    assert.equal(rates[2]!.amount.amount, 'USD 239.00');
    assert.equal(rates[0]!.amount.unit, `per night (average), before taxes; ${charge}`);
    assert.equal(rates[2]!.amount.unit, `per night (average), before taxes; ${charge}`);
});
