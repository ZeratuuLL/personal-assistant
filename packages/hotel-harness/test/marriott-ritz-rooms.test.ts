// r27, live 2026-12-22 (main, visible signed-in tab, 2027-03-24 to 26): the Ritz-Carlton cards MIARZ and
// MIASB name their hotel page on www.ritzcarlton.com; their dated room link lands on www.marriott.com's own
// /reservation/rateListMenu.mi. The rows below are the texts main read there (innerText; a d-none row reads
// `visible: false`, as dom.read reports it).
import assert from 'node:assert/strict';
import test from 'node:test';
import {singleRateSlides} from '../src/providers/marriott/connector-rooms.js';
import {slideRate} from '../src/providers/marriott/layers.js';

type Row = {tag?: string; text?: string; visible?: boolean; attributes?: {name: string; value: string}[]};
const row = (tag: string, cls: string, text: string, o: {testid?: string; visible?: boolean} = {}): Row =>
    ({tag, text, visible: o.visible ?? true, attributes: [{name: 'class', value: cls}, ...o.testid ? [{name: 'data-testid', value: o.testid}] : []]});
const card = (text: string) => row('div', 'sc-card', text, {testid: 'RateCardV2'});

// MIASB single-rate card (no rates button; "Select" books and is never read or clicked).
const miasbSingle = [
    card('Classic, Guest room, 1 King, No view Member Rate Prepay Non-refundable Non-changeable 903USD Avg / Night Includes 70 USD Resort Fee 1,806 Total Per Room Select'),
    row('h3', 'standard room-name', 'Classic, Guest room, 1 King, No view'),
    row('span', 'rate-name', 'Member Rate Prepay Non-refundable Non-changeable'),
    // Rendered text: the hidden twin in its textContent ("1,029903USD Avg / Night") is not part of it.
    row('div', 'price amount-display', '903USD Avg / Night'),
    row('div', 'avg-per-night d-none', '2,058 Total Per Room', {visible: false}),
    row('div', 'avg-per-night', '1,806 Total Per Room'),
];

test('MIASB single-rate card: the shown rate name, price and total; the hidden total and twin are never the value', () => {
    const slide = singleRateSlides(miasbSingle as never).get('Classic, Guest room, 1 King, No view')!;
    assert.deepEqual([slide.title, slide.price, slide.text], ['Member Rate Prepay Non-refundable Non-changeable', '903USD Avg / Night', '903USD Avg / Night 1,806 Total Per Room']);
    assert.deepEqual(slideRate(slide, 'cash', false), {label: 'Member Rate Prepay Non-refundable Non-changeable', qualifier: 'cash', payment: 'cash',
        amount: {amount: '1,806', unit: 'Total Per Room (903USD Avg / Night)', taxes: 'taxes and fees not shown', label: 'as listed'},
        ref: {mode: 'cash', slide: 0, title: 'Member Rate Prepay Non-refundable Non-changeable', audience: null, description: null}});
});
