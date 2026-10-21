import assert from 'node:assert/strict';
import test from 'node:test';
import {hilton} from '../../browser-extension/src/hotel/connector/registry/hilton.js';
import {hiltonPrepare, hiltonQuote, type HiltonSelection} from '../src/providers/hilton/rate-reads.js';
import {hiltonReadDocuments} from '../src/providers/hilton/requests.js';

// Shapes as the live payment reads of 2026-10-21 returned them (synthetic values).
const stay = {code: 'SYNTH01', checkIn: '2099-11-23', checkOut: '2099-11-26', adults: 2, currency: 'USD'};
const guarantee = {cxlPolicyDesc: 'Free cancellation before 11:59 PM local hotel time on 22 Nov 2099.', guarPolicyDesc: 'There is a credit card required for this reservation.'};
function payment(row: Record<string, unknown>, totals: {after: number; points: number; taxes: number}) {
    return {ctyhocn: stay.code, shopPaymentOptions: {bookGuarantee: {...guarantee, nonRefundable: false, isAfterCxlDeadline: false}, totals: {currencyCode: 'USD', totalAddOnsAmount: 0, totalAmountAfterTax: totals.after, totalAmountAfterTaxInMinorUnits: Math.round(totals.after * 100), totalCostPoints: totals.points, totalServiceCharges: 0, totalTaxes: totals.taxes,
        roomRates: [{roomTypeCode: 'K1', roomType: {roomTypeCode: 'K1', roomOccupancy: 2}, guarantee, ...row}]}}};
}
const cash: HiltonSelection = {payment: 'cash', roomTypeCode: 'K1', ratePlanCode: 'LV0', rateAmount: 199, candidateRefundable: true, redemptionType: null, awardPoints: null, retailCodes: [], retailOverflow: false};
const reward: HiltonSelection = {payment: 'points', roomTypeCode: 'K1', ratePlanCode: 'HHNSRR', rateAmount: null, candidateRefundable: true, redemptionType: 'standard', awardPoints: 156000, retailCodes: ['HPPRP1', 'LV0'], retailOverflow: false};
const awardRow = (points: number, increments: {amountBeforeTax: number; totalCostPoints: number}[]) => ({ratePlanCode: 'HHNSRR', totalCostPoints: points, ratePlan: {ratePlanCode: 'HHNSRR', confidentialRates: false, redemptionType: 'standard'},
    pamEligibleRoomRate: {ratePlanCode: 'HHNSRR', ratePlan: {redemptionType: 'standard'}, pamIncrements: increments}});

test('a verified cash selection reports the stay total, taxes and the actual cancellation terms', () => {
    const quote = hiltonQuote(payment({ratePlanCode: 'LV0', totalCostPoints: null, ratePlan: {ratePlanCode: 'LV0', confidentialRates: false, redemptionType: null}}, {after: 674.61, points: 0, taxes: 77.61}), cash, 'cash', stay);
    assert.deepEqual(quote, {strategy: 'cash', totalMinor: 67461, exponent: 2, currency: 'USD', points: 0, taxes: 77.61, serviceCharges: 0, cancellation: [guarantee.cxlPolicyDesc, guarantee.guarPolicyDesc], refundable: true});
    // Identity: a payment row for another rate plan is never this rate.
    assert.deepEqual(hiltonQuote(payment({ratePlanCode: 'QO', totalCostPoints: null, ratePlan: {ratePlanCode: 'QO', confidentialRates: false}}, {after: 500, points: 0, taxes: 50}), cash, 'cash', stay), {rejected: 'room-selection'});
});

test('a verified reward selection: prepared from this invocation\'s payment response when the first read does not confirm it', () => {
    const increments = [{amountBeforeTax: 0, totalCostPoints: 156000}, {amountBeforeTax: 120, totalCostPoints: 104000}];
    assert.equal('rejected' in hiltonQuote(payment(awardRow(156000, increments), {after: 0, points: 156000, taxes: 0}), reward, 'points', stay), false);
    // The first response answered with the linked cash row (the redemption is its counterpart): prepare
    // orients the selection to the redemption plan and derives the full-points increment from it.
    const first = payment({ratePlanCode: 'HPPRP1', totalCostPoints: 0, ratePlan: {ratePlanCode: 'HPPRP1', confidentialRates: false, redemptionType: null},
        pamEligibleRoomRate: {ratePlanCode: 'HHNSRR', ratePlan: {redemptionType: 'standard'}, pamIncrements: increments}}, {after: 674.61, points: 0, taxes: 77.61});
    assert.deepEqual(hiltonQuote(first, reward, 'points', stay), {rejected: 'room-selection'});
    const corrected = hiltonPrepare(first, reward, 'points', stay)!;
    assert.equal(corrected.pamIncrementIndex, 0);
    assert.equal(corrected.expectedPoints, 156000);
    const quote = hiltonQuote(payment(awardRow(156000, increments), {after: 0, points: 156000, taxes: 0}), corrected, 'points', stay);
    assert.ok(!('rejected' in quote) && quote.points === 156000 && quote.totalMinor === 0);
    // Points & Money: the first increment with both points and cash.
    assert.equal(hiltonPrepare(first, reward, 'cash_points', stay)!.pamIncrementIndex, 1);
});

test('a results card: name, distance and the price block as shown; no price for a sold-out or coming-soon card', async () => {
    const {hiltonCard} = await import('../src/providers/hilton/layers.js');
    const card = (price: string) => hiltonCard([{testid: 'hotel-card-SYNTH01', text: 'card'}, {testid: 'listViewPropertyName', text: 'Synthetic Hotel'}, {href: 'https://www.hilton.com/en/hotels/synth01-synthetic/', text: 'Synthetic Hotel , Opens new tab'}, {testid: 'distanceMarker', text: '1.19 miles'}, {testid: 'priceInfo', text: price}]);
    assert.deepEqual(card('From $153 Includes fees Honors Discount Advance Purchase View Rates'), {name: 'Synthetic Hotel', distance: '1.19 miles', price: {amount: 'From $153', unit: 'no unit shown on the card', taxes: 'Includes fees Honors Discount Advance Purchase', label: 'as listed'}, ref: {code: 'SYNTH01', url: 'https://www.hilton.com/en/hotels/synth01-synthetic/', name: 'Synthetic Hotel'}});
    assert.equal(card('Sold Out Check Available Dates Select Dates')!.price, 'no price shown');
});

test('every pricing read sends the harness-owned document, which the installed registry accepts unchanged', () => {
    for (const [id, document] of Object.entries(hiltonReadDocuments)) assert.equal(document, hilton.readDocuments[id as keyof typeof hilton.readDocuments], id);
});
