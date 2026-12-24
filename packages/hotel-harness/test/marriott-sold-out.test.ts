// Live real-par9 (Ritz-Carlton Coconut Grove, sold out for the stay): the hotel's dated room link landed
// on a results list under a "no available rooms" banner and the details step timed out. The banner now
// answers the hotel as sold out. Known input -> output with the banner's text.
import assert from 'node:assert/strict';
import test from 'node:test';
import {cardPrice, showsSoldOut, soldOutLine} from '../src/providers/marriott/layers.js';
import type {DomCard} from '../src/providers/marriott/results-dom.js';

const banner = 'Your selected property has no available rooms. Please try searching again with a different property or dates.';

test('the sold-out banner is recognised from its own text, alone or inside a short block', () => {
    assert.equal(showsSoldOut([banner]), true);
    assert.equal(showsSoldOut(['Find Hotels', `Notice ${banner}`]), true);
});

test('a results list without the banner, or a long block that merely contains it, is not sold out', () => {
    assert.equal(showsSoldOut(['The Ritz-Carlton Coconut Grove, Miami Sold Out', 'JW Marriott Miami 300 USD / Night']), false);
    assert.equal(showsSoldOut([`${'x'.repeat(400)} ${banner}`]), false);
    assert.equal(showsSoldOut([]), false);
});

test('the answer for a sold-out hotel says so plainly', () => {
    assert.equal(soldOutLine, 'Marriott shows no available rooms at this hotel for these dates (sold out).');
});

const card = (cash: string[], text: string): DomCard => ({name: 'The Ritz-Carlton Coconut Grove, Miami', nameAmbiguous: false, code: 'MIARZ', codeAmbiguous: false, cash, text, link: null});
test('a results card that shows "Sold Out" and no price is returned as sold out; a priced card keeps its price', () => {
    assert.equal(cardPrice(card([], 'The Ritz-Carlton Coconut Grove, Miami 4.6 miles from destination Sold Out')), 'sold out');
    assert.equal(cardPrice(card([], 'The Ritz-Carlton Coconut Grove, Miami View Rates')), 'no price shown');
    assert.deepEqual(cardPrice(card(['237USD / Night'], 'JW Marriott Miami 237USD / Night')), {amount: '237', unit: 'USD / Night', label: 'as listed'});
});
