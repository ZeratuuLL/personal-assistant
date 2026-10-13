import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {JSDOM} from 'jsdom';
import {serializeHotelPage} from '../../browser-extension/test/fixtures/hotel-page.js';
import {emptyMarriottPublicPrices, type MarriottPublicPricePage, type MarriottPublicPriceRequest} from '../../browser-extension/src/hotel/providers/marriott/protocol.js';
import {MarriottBrowser} from '../src/providers/marriott/connector-browser.js';
import {readMarriottResults} from '../src/providers/marriott/connector-results.js';
import {marriottRoomRates} from '../src/providers/marriott/connector-rooms.js';
import {searchMarriottThroughConnector} from '../src/providers/marriott/connector-search.js';
import {normalizeMarriottPublicPrices} from '../src/providers/marriott/normalize.js';
import {renderHotels} from '../src/search.js';
import type {HotelQuery} from '../src/types.js';
import {attestHotelResult} from '../src/providers/marriott/evidence.js';
import {observedRoomRows} from './marriott-room-rows.fixture.js';
import {directHref, expandable, fastTiming, marriottEngineFixture, paginate, query, resultsPage, roomsPage, type Hotel, type RoomCard} from './fixtures/marriott-connector.js';

// Same provider data through the 0.3 serialized page functions and through the
// connector engine: equal pages, equal card rows, equal rendered output.
const listing = serializeHotelPage(new URL('../../browser-extension/src/hotel/providers/marriott/results-page.ts', import.meta.url), 'marriottPublicPricePage');
const rooms = serializeHotelPage(new URL('../../browser-extension/src/hotel/providers/marriott/room-rates-page.ts', import.meta.url), 'marriottRoomPage');
const hotels: Hotel[] = [{name: 'JW Marriott Miami', code: 'MIAJW', amount: 401, miles: 1.5}, {name: 'Courtyard Miami Downtown', code: 'MIACY', amount: null, miles: 2.25}, {name: 'Aloft Miami', code: 'MIAAL', amount: 150, miles: null}, {name: 'Marriott Stanton South Beach', code: 'MIASB', amount: 350, miles: 40}];
const roomsHref = 'https://www.marriott.com/reservation/rateListMenu.mi?propertyCode=MIAJW';
const split = (rows: readonly string[]): RoomCard => { const hide = rows.indexOf('Hide Rates'), segments: string[][] = []; let current: string[] = []; for (const row of rows.slice(hide + 1)) { current.push(row); if (row === 'Select') { segments.push(current); current = []; } } return {name: rows[0]!, preface: rows.slice(2, hide), segments}; };
const card = split(observedRoomRows), second: RoomCard = {name: 'Two Queens', preface: ['Rates from', '299', 'USD Avg / Night'], segments: [['Flexible Rate', 'Select']]};
function legacy(html: string, href: string) {
    const dom = new JSDOM(html, {url: href, runScripts: 'outside-only', pretendToBeVisual: true}), w = dom.window;
    Object.defineProperty(w.document, 'readyState', {configurable: true, get: () => 'complete'});
    Object.defineProperty(w.Element.prototype, 'getClientRects', {value: () => [{width: 100, height: 20}]});
    Object.defineProperty(w, 'TextEncoder', {value: TextEncoder});
    return {w, run: (source: string, ...args: unknown[]) => vm.runInContext('(' + source + ')', dom.getInternalVMContext())(...args), close: () => w.close()};
}
const without = (page: MarriottPublicPricePage) => { const {observedAt: _o, ...rest} = page; return rest; };

test('one results document yields the same page through the 0.3 reader and the connector engine', async t => {
    const html = resultsPage(hotels), old = legacy(html, directHref);
    t.after(old.close);
    const expected = JSON.parse(JSON.stringify(old.run(listing, directHref, query, query.destination, 48.28032, null, null, 'snapshot', true))) as MarriottPublicPricePage;
    assert.equal(expected.status, 'ready');
    const f = await marriottEngineFixture(t, () => ({html, setup: paginate})), op = await f.open(), b = new MarriottBrowser(op, fastTiming);
    try {
        const opened = await b.open('marriott.search', directHref, Date.now() + 2000);
        const {page} = await readMarriottResults(b, opened.tab, opened.document, query, {label: query.destination, maxDistanceKm: 48.28032, name: null, brand: null, short: true}, Date.now() + 60000);
        assert.deepEqual(without(page), without(expected));
    } finally { await op.close(); }
});
test('one expanded room card yields the same rows through the 0.3 kernel and the connector rows', async t => {
    const html = roomsPage('JW Marriott Miami', [card, second], {taxes: true}), old = legacy(html, roomsHref);
    t.after(old.close);
    for (const [index, button] of [...old.w.document.querySelectorAll('[data-testid="rate-button"]')].entries())
        button.addEventListener('click', () => setTimeout(() => { button.textContent = 'Hide Rates'; button.closest('.room-card')!.querySelector('.rates')!.innerHTML = [card, second][index]!.segments.flat().map(row => row === 'Select' ? '<button type="button">Select</button>' : `<div>${row}</div>`).join(''); }, 10));
    const expected = JSON.parse(JSON.stringify(await old.run(rooms, roomsHref, {checkIn: query.checkIn, checkOut: query.checkOut, adults: 2}, 'JW Marriott Miami', {kind: 'cash', mode: 'expand', deadline: Date.now() + 2000})));
    assert.equal(expected.outcome, 'rows'); assert.deepEqual(expected.rows, [...observedRoomRows]);
    const f = await marriottEngineFixture(t, () => ({html, setup: page => expandable(page, [card, second])})), op = await f.open(), b = new MarriottBrowser(op, fastTiming);
    try {
        const opened = await b.open('marriott.rooms', roomsHref, Date.now() + 2000);
        const step = await marriottRoomRates(b, opened.document, {kind: 'marriott-stay', hotel: 'JW Marriott Miami', checkIn: query.checkIn, checkOut: query.checkOut, adults: 2}, Date.now() + 30000);
        assert.equal(step.reason, 'rates-unparsed');
        assert.deepEqual({name: step.room!.name, rows: step.room!.rows, omitted: step.room!.omitted, change: step.room!.change}, {name: expected.room, rows: expected.rows, omitted: expected.omitted, change: expected.change});
    } finally { await op.close(); }
});
test('equal provider data renders identically through the 0.3 result and the engine', async t => {
    const q: HotelQuery = {source: 'marriott', profile: 'personal', destination: query.destination, checkIn: query.checkIn, checkOut: query.checkOut, occupancy: [{adults: 2, childAges: []}], currency: 'USD', payments: ['cash']};
    const html = resultsPage(hotels), old = legacy(html, directHref);
    t.after(old.close);
    const page = JSON.parse(JSON.stringify(old.run(listing, directHref, query, query.destination, 48.28032, null, null, 'snapshot', true))) as MarriottPublicPricePage;
    const request: MarriottPublicPriceRequest = {source: 'marriott', profile: 'personal', action: 'search-public-prices-direct-v1', query, maxDistanceKm: 48.28032, name: null, brand: null, rates: true};
    const room = {name: 'Guest room, 2 Double', taxes: 'shown' as const, year: 'cash-search' as const, change: 'changed' as const, rows: [...observedRoomRows], omitted: 0, observedAt: page.observedAt};
    const response = {...emptyMarriottPublicPrices(request, 'ready'), page, attempts: {attempted: 2, noVerifiedPrice: 2, failed: 0, stopReason: 'completed' as const},
        details: [{propertyCode: 'MIAJW', rates: {status: 'unverified' as const, reason: 'rates-unparsed' as const, landing: {pathClass: 'reservation' as const}, room}}, {propertyCode: 'MIACY', rates: {status: 'unverified' as const, reason: 'catalog-price-missing' as const, landing: null}}]};
    const evidence = normalizeMarriottPublicPrices(response, q);
    // The 0.3 ordinary path attests the same evidence (searchMarriottOrdinary).
    const expected = renderHotels(attestHotelResult(evidence, {method: 'same-source-identity-proof', source: 'marriott', profile: 'personal', transport: {source: 'hilton', profile: 'transport'}, bindingEstablishedAt: 1, provedBefore: evidence.capturedAt, provedAfter: evidence.capturedAt}), {});
    const f = await marriottEngineFixture(t, href => href.startsWith(directHref) ? {html, setup: paginate} : href.includes('availabilityCalendar') ? {redirect: roomsHref} :
        href === roomsHref ? {html: roomsPage('JW Marriott Miami', [card, second]), setup: p => expandable(p, [card, second])} : {html: '<main></main>'});
    const op = await f.open();
    let actual: string;
    try { actual = renderHotels(await searchMarriottThroughConnector(op, q, {}, {timing: fastTiming}), {}); } finally { await op.close(); }
    const stamp = (text: string) => text.replace(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z/g, '<time>');
    assert.equal(stamp(actual), stamp(expected));
});
