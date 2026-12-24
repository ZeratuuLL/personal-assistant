// Hilton signed out: a visitor's rates page (hilton-visitor-rates-capture.md, captured 2026-12-23 on
// YOTEL Miami's Premium Queen Room). Rows as the page read returns them for the reader's selectors, in
// document order, each element's rendered text collapsed to one line as the extension sends it. The rate
// table's cells are siblings, so each rate is its description cell and the two price cells after it;
// packages follow, one item each with one price. Public list prices only.
import assert from 'node:assert/strict';
import test from 'node:test';
import {moreRatesNode, parseVisitorPoints, parseVisitorRates, visitorListed, type PageRow} from '../src/providers/hilton/parse.js';

const at = (testid: string, text = ''): PageRow => ({text, attributes: [{name: 'data-testid', value: testid}]});
const fee = 'Price includes $39.00 USD mandatory charge per night, but excludes taxes and fees';
const terms = 'Change or cancel by May 11th, 2027. Room only.';
const rate = (name: string, standard: string, honors: string): PageRow[] => [
    at('rateTableDescriptionCell', `${name} ${terms} ${fee}`), at('rateNameText', name), {text: terms}, at('feeMessageChargePerRate', fee),
    at('rateTableStandardCell', `${standard} Rate details for ${name} Select`), at('ratePrice', `${standard} Rate details for ${name}`),
    at('rateTableHonorsCell', `Honors Discount ${honors} Rate details for Honors Discount Select`), at('honorsDiscountPrice', `${honors} Rate details for Honors Discount`)];
const packageItem = (name: string, price: string): PageRow[] => [at('packageRateItem', `${name} Package ${terms} ${fee} ${price} Select`), at('packageRateName', `${name} Package`),
    at('rateDescription', 'Change or cancel by May 11th, 2027. Earn Double Hilton Honors Points.'), at('feeMessageChargePerRate', fee), at('ratePrice', price)];
// Section 4: Premium Queen, 2027-05-12 to 05-14.
const captured: [string, string, string][] = [['Flexible Rate', '$305', '$300'], ['Breakfast Included', '$355', '$349'], ['Semi-Flex', '$296', '$283'], ['Non-refundable', '$266', '$254'], ['Park and Stay', '$330', '$325']];
const page = [...captured.flatMap(([name, standard, honors]) => rate(name, standard, honors)), at('packageRatesTable'), ...packageItem('2X Points', '$321'), ...packageItem('Stay and Dine', '$325')];

test('a visitor\'s rates pair in document order: every table rate with both prices, then each package with its one price', () => {
    const read = parseVisitorRates(page);
    assert.deepEqual(read.rates.map(r => [r.name, r.standard, r.honors ?? null, r.package ?? false]), [...captured.map(([n, s, h]) => [n, s, h, false]), ['2X Points', '$321', null, true], ['Stay and Dine', '$325', null, true]]);
    assert.deepEqual(read.incomplete, []);
    assert.deepEqual(read.rates[0], {name: 'Flexible Rate', terms, fee, standard: '$305', honors: '$300'});
    assert.deepEqual(read.rates[5], {name: '2X Points', terms: 'Change or cancel by May 11th, 2027. Earn Double Hilton Honors Points.', fee, standard: '$321', package: true});
    const listed = visitorListed([read.rates[0]!, read.rates[5]!], [{name: 'Standard Room Reward', points: '60,000', per: 'first night'}], true);
    const unit = `per night (average); ${fee}`;
    assert.deepEqual(listed.map(r => [r.label, r.qualifier, r.amount.amount, r.amount.unit]), [
        ['Flexible Rate', 'cash; standard price', '$305', unit],
        ['Flexible Rate', 'cash; Honors Discount (a member price Hilton shows to visitors)', '$300', unit],
        ['2X Points', 'cash; package price', '$321', unit],
        ['Standard Room Reward', 'points; first night only', '60,000 points', 'for the first night only, not the stay total']]);
});

test('a rate missing a price, or price cells with no rate before them, is not fully read and never paired with its neighbour', () => {
    const noHonors = rate('Semi-Flex', '$296', '$283').slice(0, 6);
    const read = parseVisitorRates([at('rateTableHonorsCell', '$1'), ...rate('Flexible Rate', '$305', '$300'), ...noHonors, ...rate('Non-refundable', '$266', '$254'), ...packageItem('2X Points', '$321').slice(0, 4)]);
    assert.deepEqual(read.rates.map(r => [r.name, r.standard, r.honors]), [['Flexible Rate', '$305', '$300'], ['Non-refundable', '$266', '$254']]);
    assert.deepEqual(read.incomplete, ['unnamed', 'Semi-Flex', '2X Points']);
});

test('the points block, as one collapsed line: the reward\'s first-night points are kept; any other block is not fully read', () => {
    // Section 4's innerText "Standard Room Reward\n60,000 Points for first night\n60,000\nPoints for first night\nSign in", collapsed.
    const block = (line: string): PageRow[] => [at('pamRatesBlock', line)];
    assert.deepEqual(parseVisitorPoints(block('Standard Room Reward 60,000 Points for first night 60,000 Points for first night Sign in')), {rewards: [{name: 'Standard Room Reward', points: '60,000', per: 'first night'}], incomplete: 0});
    assert.deepEqual(parseVisitorPoints(block('Premium Room Reward 90,000 Points total Sign in')), {rewards: [], incomplete: 1});
    assert.deepEqual(parseVisitorPoints(block('60,000 Points for first night')), {rewards: [], incomplete: 1});
    // Live so-hilton4, YOTEL Miami: the page's own unit is per night, and it is kept.
    const yotel = parseVisitorPoints(block('Standard Room Reward 60,000 Points per night Sign in'));
    assert.deepEqual(yotel, {rewards: [{name: 'Standard Room Reward', points: '60,000', per: 'night'}], incomplete: 0});
    assert.deepEqual(visitorListed([], yotel.rewards, true).map(r => [r.qualifier, r.amount.amount, r.amount.unit]), [['points; per night', '60,000 points', 'per night']]);
});

// Live so-hilton4, Hilton Miami Downtown: its rates show no mandatory charge, so the unit names none.
test('the unit states only what the page shows: a rate with no fee text claims no charge', () => {
    const read = parseVisitorRates(rate('Flexible Rate', '$305', '$300').filter(row => !row.attributes?.some(a => a.value === 'feeMessageChargePerRate')));
    assert.equal(read.rates[0]!.fee, undefined);
    assert.deepEqual(visitorListed(read.rates, [], true).map(r => r.amount.unit), ['per night (average)', 'per night (average)']);
    assert.ok(visitorListed(read.rates, [], true).every(r => !/mandatory|tax/i.test(r.amount.unit)));
});

test('the More Rates button is the one in the requested room\'s card', () => {
    const link = (code: string): PageRow & {node: string} => ({attributes: [{name: 'data-testid', value: 'roomTypeLink'}, {name: 'id', value: `roomCardNameLink${code}`}], node: `link-${code}`});
    const more = (code: string): PageRow & {node: string} => ({attributes: [{name: 'data-testid', value: 'moreRatesButton'}], node: `more-${code}`});
    const rows = [link('PQN'), more('PQN'), link('PTW'), link('PKG'), more('PKG')];
    assert.equal(moreRatesNode(rows, 'PKG'), 'more-PKG');
    assert.equal(moreRatesNode(rows, 'PTW'), undefined);
});
