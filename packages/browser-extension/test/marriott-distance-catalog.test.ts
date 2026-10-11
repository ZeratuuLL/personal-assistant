import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { buildSync } from 'esbuild';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';
import { marriottManagedValues, type MarriottPublicQuery } from '../src/hotel/providers/marriott/query.js';
import { validMarriottPublicPricePage, validMarriottPublicPriceRequest } from '../src/hotel/providers/marriott/protocol.js';

function serialize(name: string) {
  const bundle = buildSync({ entryPoints: [fileURLToPath(new URL('../src/hotel/providers/marriott/results-page.ts', import.meta.url))], bundle: true, write: false, platform: 'browser', format: 'iife', target: 'chrome120', globalName: 'exports', logLevel: 'silent' });
  const context = vm.createContext({});
  vm.runInContext(bundle.outputFiles[0]!.text, context);
  return vm.runInContext(`exports.${name}.toString()`, context) as string;
}

const query: MarriottPublicQuery = { destination: 'Clearwater, Florida, USA', checkIn: '2026-11-04', checkOut: '2026-11-05', adults: 2 };
const href = 'https://www.marriott.com/search/findHotels.mi?' + new URLSearchParams({ ...marriottManagedValues(query), 'destinationAddress.destination': query.destination }).toString();
const header = '<label for="search-destination">Destination</label><input id="search-destination" name="destinationAddress.destination" type="text" value="Clearwater, Florida, USA"><button type="button">CHECK INWed, Nov 4</button><button type="button">CHECK OUTThu, Nov 5</button><button type="button" id="rooms_and_guests_section">1 Room, 2 Guests</button>';
const pageChrome = '<button aria-label="Sort by options: Distance dropdown" type="button">Distance</button><span>1 - 3 of 3 Results</span><nav class="shop-pagination"><a class="shop-pagination-item active t-label-s" aria-label="1">1</a><a aria-label="NextPage" class="disabled">Next</a></nav>';
const property = (code: string, name: string, miles: string | null, amount: number) => {
  const data = { lat: 27.9, long: -82.7, brand: 'CY', marshacode: code, hwsInLanguageMissing: false, currency: 'USD', price: amount, hotelName: name, propMarkerLabel: name, propMarkerBedLabel: '' };
  return `<article class="property-card"><div class="details-container standard" data-marsha="${code}" data-property='${JSON.stringify(data)}'><button>${name}</button><button>Go To Details opens in New window</button>${miles === null ? '' : `<div class="distance-section"><span class="distance-value">${miles} mi from destination</span></div>`}<a href="/search/availabilityCalendar.mi?propertyCode=${code}">${amount}USD / Night</a></div></article>`;
};
function fixture(body: string) {
  const dom = new JSDOM(header + pageChrome + body, { url: href, runScripts: 'outside-only', pretendToBeVisual: true });
  const w = dom.window;
  Object.defineProperty(w.document, 'readyState', { configurable: true, get: () => 'complete' });
  Object.defineProperty(w.Element.prototype, 'getClientRects', { value: () => [{ width: 100, height: 20 }] });
  Object.defineProperty(w, 'TextEncoder', { value: TextEncoder });
  return { dom, w };
}

test('Marriott v37 request is distance-only and has no count limit', () => {
  const request = { source: 'marriott', profile: 'personal', action: 'search-public-prices-v1', query, maxDistanceKm: 48.28032, name: null, brand: null };
  assert.equal(validMarriottPublicPriceRequest(request), true);
  assert.equal(validMarriottPublicPriceRequest({ ...request, scanLimit: 40 }), false);
  assert.equal(validMarriottPublicPriceRequest({ ...request, maxDistanceKm: Infinity }), false);
});

test('strict provider distance/code evidence selects every observed in-boundary property and counts unknown distance', () => {
  const { dom, w } = fixture(property('TPARW', 'Courtyard Clearwater', '12.5', 105) + property('TPAAB', 'Residence Inn Tampa', '35', 95) + property('TPAXX', 'Unknown Distance Hotel', null, 90));
  try {
    const fn = vm.runInContext('(' + serialize('marriottPublicPricePage') + ')', dom.getInternalVMContext());
    const page = JSON.parse(JSON.stringify(fn(href, query, query.destination, 48.28032, null, null, 'snapshot', false)));
    assert.equal(validMarriottPublicPricePage(page), true);
    assert.deepEqual(page.properties.map((row: any) => [row.propertyCode, row.distanceKm, row.sourcePage]), [['TPARW', 12.5 * 1.609344, 1]]);
    assert.deepEqual(page.coverage.catalog, { hotels: 3, matching: 3, withinDistance: 1, distanceUnknown: 1, extent: 'provider-pagination', stopReason: 'completed' });
    assert.deepEqual(page.coverage.catalogPrices, { priced: 1 });
    assert.equal(Object.hasOwn(page.coverage, 'attempts'), false);
    assert.deepEqual(page.pagination, { from: 1, to: 3, total: 3, page: 1, terminal: true, firstDistanceKm: 12.5 * 1.609344, lastDistanceKm: 35 * 1.609344 });
    const empty = JSON.parse(JSON.stringify(fn(href, query, query.destination, 1, null, null, 'snapshot', false)));
    assert.equal(validMarriottPublicPricePage(empty), true);
    assert.equal(empty.status, 'ready');
    assert.equal(empty.coverage.catalog.stopReason, 'completed');
    assert.deepEqual(empty.properties, []);
  } finally { w.close(); }
});

test('property identity disagreement fails closed and pagination issues exactly one native next action', () => {
  const { dom, w } = fixture(property('TPARW', 'Courtyard Clearwater', '12.5', 105).replace('propertyCode=TPARW', 'propertyCode=OTHER'));
  try {
    let clicks = 0;
    const next = w.document.querySelector('[aria-label="NextPage"]')!;
    next.classList.remove('disabled');
    next.addEventListener('click', () => clicks++);
    const reader = vm.runInContext('(' + serialize('marriottPublicPricePage') + ')', dom.getInternalVMContext());
    const page = JSON.parse(JSON.stringify(reader(href, query, query.destination, 48.28032, null, null, 'snapshot', false)));
    assert.equal(page.status, 'site-changed');
    assert.equal(page.properties.length, 0);
    const action = vm.runInContext('(' + serialize('marriottPaginationNext') + ')', dom.getInternalVMContext());
    assert.deepEqual(JSON.parse(JSON.stringify(action(href, 1))), { outcome: 'issued', page: 1 });
    assert.equal(clicks, 1);
  } finally { w.close(); }
});

test('an empty filtered first page remains ready so a matching second page can be reached', () => {
  const first = fixture(property('TPARW', 'Courtyard Clearwater', '12.5', 105));
  const second = fixture(property('TPAJW', 'JW Marriott Clearwater', '14', 205));
  try {
    first.w.document.querySelector('span')!.textContent = '1 - 1 of 2 Results';
    first.w.document.querySelector('[aria-label="NextPage"]')!.classList.remove('disabled');
    const readFirst = vm.runInContext('(' + serialize('marriottPublicPricePage') + ')', first.dom.getInternalVMContext());
    const page1 = JSON.parse(JSON.stringify(readFirst(href, query, query.destination, 48.28032, 'JW', null, 'snapshot', false)));
    assert.equal(validMarriottPublicPricePage(page1), true);
    assert.equal(page1.status, 'ready');
    assert.deepEqual(page1.properties, []);
    assert.equal(page1.coverage.catalog.stopReason, 'time-budget');

    second.w.document.querySelector('span')!.textContent = '2 - 2 of 2 Results';
    second.w.document.querySelector('.shop-pagination')!.innerHTML = '<a aria-label="1">1</a><a class="shop-pagination-item active t-label-s" aria-label="2">2</a><a aria-label="NextPage" class="disabled">Next</a>';
    const readSecond = vm.runInContext('(' + serialize('marriottPublicPricePage') + ')', second.dom.getInternalVMContext());
    const page2 = JSON.parse(JSON.stringify(readSecond(href, query, query.destination, 48.28032, 'JW', null, 'snapshot', false)));
    assert.equal(validMarriottPublicPricePage(page2), true);
    assert.equal(page2.status, 'ready');
    assert.deepEqual(page2.properties.map((row: any) => [row.propertyCode, row.sourcePage]), [['TPAJW', 2]]);
    assert.equal(page2.coverage.catalog.stopReason, 'completed');
  } finally {
    first.w.close();
    second.w.close();
  }
});
