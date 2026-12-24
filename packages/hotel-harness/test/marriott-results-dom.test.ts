import assert from 'node:assert/strict';
import test from 'node:test';
import {validMarriottPublicPricePage} from '../src/providers/marriott/protocol.js';
import type {MarriottPublicQuery} from '../../browser-extension/src/hotel/providers/marriott/query.js';
import {MarriottBrowser, type DocumentHandle, type MarriottTiming} from '../src/providers/marriott/connector-browser.js';
import {snapshotMarriottResults} from '../src/providers/marriott/connector-results.js';
import {cardSelector} from '../src/providers/marriott/results-dom.js';

// Live 2026-10-19 (debug log marriott-20261019T170154.303Z, page-view-2026-10-19.json): Tampa, FL,
// 11/04–11/06/2026, 2 adults. The built-in catalog/echo authorities returned nothing on this loaded
// page; these are its real dom.read rows (card texts, name buttons, cash and View Rates links).
const query: MarriottPublicQuery = {destination: 'Tampa, FL', checkIn: '2026-11-04', checkOut: '2026-11-06', adults: 2};
const timing: MarriottTiming = {pollMs: 5, settleMs: 2000, accountGapMs: 5, hintPollMs: 20, shortShellMs: 120, ordinaryShellMs: 400, navigationMs: 2000, cashBudgetMs: 60000};
const document: DocumentHandle = {kind: 'document', id: 'document#6'};
const attrs = (o: Record<string, string>) => Object.entries(o).map(([name, value]) => ({name, value}));
const cardRow = (text: string) => ({text, attributes: attrs({'data-testid': 'cardContainer-testid', class: 'px-0 property-card-container container'})});
const nameRow = (name: string) => ({tag: 'button', visible: true, text: name, attributes: attrs({'aria-label': name, class: 't-subtitle-xl card-title-xl-to-m title-container hqv-modal-opener analytics-click custom_click_track'})});
const cashRow = (code: string, text: string) => ({tag: 'a', visible: true, text, attributes: attrs({href: `/search/availabilityCalendar.mi?propertyCode=${code}&isSearch=true&showFullPrice=false`, 'data-testid': 'propertycard-testid-cash', class: 'analytics-click custom_click_track'})});
const ratesRow = (code: string) => ({tag: 'a', visible: true, text: 'View Rates', attributes: attrs({href: `/search/availabilityCalendar.mi?propertyCode=${code}&isSearch=true&currency=&showFullPrice=false`, 'aria-label': 'View Rates', class: 'view-rates-button-container analytics-click custom_click_track'})});
const cards = [
    {name: 'Le Méridien Tampa, The Courthouse', code: 'TPAMD', cash: '289USD / Night', text: 'Le Méridien Tampa, The Courthouse 4.1 (1,012 reviews) | 0 mi from destination A four diamond luxury boutique hotel located in the heart of downtown Tampa. View Details 289USD / Night Includes 30 USD Destination Fee View Rates'},
    {name: 'SpringHill Suites by Marriott Tampa Downtown', code: 'TPADS', cash: '288USD / Night', text: 'SpringHill Suites by Marriott Tampa Downtown 4.3 (214 reviews) | 0.1 mi from destination New pet-friendly all-suite hotel in Downtown Tampa featuring a Rooftop Pool, Restaurant, & Bar. View Details 288USD / Night View Rates'},
    {name: 'Courtyard by Marriott Tampa Downtown', code: 'TPADT', cash: '207USD / Night', text: 'Courtyard by Marriott Tampa Downtown 3.8 (1,342 reviews) | 0.2 mi from destination Prime downtown location & refreshing outdoor pool. Enjoy our Bistro and lounge. View Details 207USD / Night View Rates'},
];
const cardRows = cards.flatMap(c => [cardRow(c.text), nameRow(c.name), cashRow(c.code, c.cash), ratesRow(c.code)]);
const summaryRows = [{text: ''}, {text: 'All Filters Price Amenities Brands Free Breakfast (44)Pool (93)Pet Friendly (64) List Map'}, {text: '1 - 40 of 96 Results Sort by: Distance'}, {text: '1 - 40 of 96 Results'}, {text: cards[0]!.text.slice(0, 160)}, {text: 'Includes 30 USD Destination Fee'}];
const urlCells = [['destinationAddress.destination', 'Tampa, FL'], ['fromDate', '11/04/2026'], ['fromDateDefaultFormat', '11/04/2026'], ['t-start', '11/04/2026'], ['toDate', '11/06/2026'], ['toDateDefaultFormat', '11/06/2026'], ['fromToDate_submit', '11/06/2026'], ['t-end', '11/06/2026'], ['lengthOfStay', '2'], ['roomCount', '1'], ['numAdultsPerRoom', '2'], ['childrenCount', '0'], ['useRewardsPoints', 'false']].map(([key, value]) => ({key, value}));

function liveBrowser(): {b: MarriottBrowser; calls: string[]} {
    const calls: string[] = [];
    const evidence = {complete: true, limit: null, visitedNodes: 3321};
    const call = async (method: string, params: any): Promise<any> => {
        calls.push(method);
        if (method === 'document.probe') return {document, ...evidence, facts: params.facts.map((id: string) => ({id, value: id === 'navigation.response-status' ? 200 : 'none'}))};
        // The old authorities (query echo) read nothing on this layout.
        if (method === 'document.extract') return {document, ...evidence, rows: []};
        if (method === 'url.observe') return {document, url: {kind: 'private-url', id: 'u'}, route: 'marriott.search', public: urlCells, complete: true, limit: null};
        if (method === 'dom.read') {
            const selector: string = params.selector;
            const rows = selector.startsWith('[class*="result"') ? summaryRows : selector.includes('title-container') ? cardRows : selector === cardSelector ? cards.map(c => cardRow(c.text)) : cards.map(c => cashRow(c.code, c.cash));
            return {document, ...evidence, total: rows.length, rows: params.fields.includes('count') && params.fields.length === 1 ? [] : rows};
        }
        throw new Error('unexpected ' + method);
    };
    return {b: new MarriottBrowser({call, check: () => {}} as never, timing), calls};
}

test('live 2026-10-19: the dom.read card layout is a ready page with name, property code, nightly USD and distance', async () => {
    const {b, calls} = liveBrowser();
    const page = await snapshotMarriottResults(b, document, query, {label: query.destination, maxDistanceKm: 48.28032, name: null, brand: null, responseStatus: true, page: 1});
    assert.equal(page.status, 'ready');
    assert.equal(page.destinationProof, 'verified');
    assert.ok(validMarriottPublicPricePage(page));
    assert.deepEqual(page.properties.map(p => [p.name, p.propertyCode, p.amount, Number(p.distanceKm.toFixed(4)), p.sourcePage]), [
        ['Le Méridien Tampa, The Courthouse', 'TPAMD', 289, 0, 1],
        ['SpringHill Suites by Marriott Tampa Downtown', 'TPADS', 288, 0.1609, 1],
        ['Courtyard by Marriott Tampa Downtown', 'TPADT', 207, 0.3219, 1],
    ]);
    assert.ok(page.properties.every(p => p.reference === 'https://www.marriott.com/search/availabilityCalendar.mi'));
    assert.deepEqual(page.pagination, {from: 1, to: 40, total: 96, page: 1, terminal: false, firstDistanceKm: 0, lastDistanceKm: 0.2 * 1.609344});
    // Three of the 40 cards rendered: not complete, more pages follow.
    assert.equal(page.candidateCount, 3);
    assert.equal(page.coverage.catalog.stopReason, 'time-budget');
    assert.deepEqual(page.failures, []);
    // The stay was verified from the page's own URL, the echo read having returned nothing.
    assert.ok(calls.includes('url.observe'));
});
