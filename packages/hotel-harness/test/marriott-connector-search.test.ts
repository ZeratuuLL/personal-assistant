import test, {type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import type {HotelQuery} from '../src/types.js';
import {HotelError} from '../src/errors.js';
import {marriottSearchMethods, marriottTiming} from '../src/providers/marriott/connector-browser.js';
import {pageStepMs} from '../src/connector/page-budget.js';
import {readMarriottConnectorPrices, searchMarriottThroughConnector} from '../src/providers/marriott/connector-search.js';
import {marriottRoomCode} from '../src/providers/marriott/room-offers.js';
import {renderHotels, validateHotelResult} from '../src/search.js';
import {HotelRecoveryPolicy} from '../src/connector/recovery.js';
import {MarriottAccountDriver} from '../src/providers/marriott/connector-account.js';
import {authenticatedFixture} from './fixtures/result.js';
import {observedRewardRoomRows, observedRoomName, observedRoomRows} from './marriott-room-rows.fixture.js';
import {destinationForm, directHref, expandable, fastTiming, homePage, marriottEngineFixture, member, paginate, pointsForm, resultsPage, roomsPage, userDetails, type Hotel, type Page, type RoomCard, type Router, type FakeMarriottSite} from './fixtures/marriott-connector.js';

const q: HotelQuery = {source: 'marriott', profile: 'personal', destination: 'Miami, FL, USA', checkIn: '2026-11-23', checkOut: '2026-11-26', occupancy: [{adults: 2, childAges: []}], currency: 'USD', payments: ['cash']};
const cash = q, both: HotelQuery = {...q, payments: ['cash', 'points']};
const jw: Hotel = {name: 'JW Marriott Miami', code: 'MIAJW', amount: 401, miles: 1.5};
const unknownDistance: Hotel = {name: 'Courtyard Miami Downtown', code: 'MIACY', amount: 199, miles: null};
const far: Hotel = {name: 'Marriott Stanton South Beach', code: 'MIASB', amount: 350, miles: 40};
const roomsHref = 'https://www.marriott.com/reservation/rateListMenu.mi?propertyCode=MIAJW&fromDate=11/23/2026&toDate=11/26/2026&roomCount=1&numAdultsPerRoom=2', pointsHref = roomsHref + '&useRewardsPoints=true';
// The observed cards split into page structure: preface before the rate button, plans after it.
const split = (rows: readonly string[]): RoomCard => {
    const hide = rows.indexOf('Hide Rates'), segments: string[][] = [];
    let current: string[] = [];
    for (const row of rows.slice(hide + 1)) { current.push(row); if (row === 'Select') { segments.push(current); current = []; } }
    return {name: rows[0]!, preface: rows.slice(2, hide), segments};
};
const cashRoom = split(observedRoomRows), rewardRoom = split(observedRewardRoomRows), otherRoom: RoomCard = {name: 'Two Queens', preface: ['Rates from', '299', 'USD Avg / Night'], segments: [['Flexible Rate', 'Select']]};
const timing = {timing: fastTiming};
// The browser's own navigation timing entry (absent in JSDOM): an HTTP-success document.
const httpSuccess = (page: Page) => Object.defineProperty(page.win.performance, 'getEntriesByType', {configurable: true, value: () => [{responseStatus: 200}]});

function site(hotels: Hotel[], extra: (href: string, site: FakeMarriottSite) => ReturnType<Router> | null = () => null): Router {
    return (href, s) => extra(href, s) ?? (href.startsWith(directHref) ? {html: resultsPage(hotels), setup: paginate} :
        href.includes('/search/availabilityCalendar.mi') ? {redirect: roomsHref} :
        href === roomsHref ? {html: roomsPage(jw.name, [cashRoom, otherRoom]), setup: (page: Page, value) => { expandable(page, [cashRoom, otherRoom]); pointsForm(page, value, pointsHref); }} :
        href === pointsHref ? {html: roomsPage(jw.name, [rewardRoom, otherRoom], {form: true, points: true, taxes: true}), setup: (page: Page) => expandable(page, [rewardRoom, otherRoom])} : {html: '<main></main>'});
}
async function run(t: TestContext, router: Router, query: HotelQuery = cash, criteria = {}) {
    const f = await marriottEngineFixture(t, router), op = await f.open();
    try { return {f, result: await searchMarriottThroughConnector(op, query, criteria, timing)}; }
    finally { await op.close(); }
}
const notes = (value: {notes: {detail: string}[]}) => value.notes.map(note => note.detail).join(' ');

test('direct engine search proves the account before and after retrieval and returns distance-ordered nightly offers', async t => {
    const {f, result} = await run(t, site([jw, unknownDistance, far]));
    validateHotelResult(result, cash);
    assert.equal(result.version, 9); assert.equal(result.accountContext, 'session-verified'); assert.equal(result.cached, false);
    assert.equal(result.accountProvenance!.profile, 'personal'); assert.deepEqual((result.accountProvenance as {transport?: unknown}).transport, {source: 'hilton', profile: 'transport'});
    assert.deepEqual(result.scan.catalog, {hotels: 3, matching: 3, withinDistance: 1, distanceUnknown: 1, extent: 'provider-pagination', stopReason: 'completed'});
    assert.equal(result.hotels.length, 1); assert.equal(result.hotels[0]!.name, jw.name); assert.equal(result.hotels[0]!.distanceKm, 1.5 * 1.609344);
    const nightly = result.hotels[0]!.offers.find(offer => offer.productLabel === 'Public nightly-from cash')!;
    assert.equal(nightly.cash!.amount, 401); assert.equal(nightly.cash!.total, undefined); assert.deepEqual(nightly.rooms, []); assert.deepEqual(nightly.cancellation, {});
    assert.match(notes(result), /Provider-reported straight-line distance from the resolved destination/);
    // userDetails twice per proof; one proof before and one after retrieval; a confirming
    // userDetails answer never consults the session endpoint.
    assert.deepEqual(f.site.fetches.filter(path => path.endsWith('/userDetails')).length, 4);
    assert.equal(f.site.fetches.some(path => path.endsWith('/session')), false);
    assert.ok(f.site.calls.every(call => [...marriottSearchMethods, 'human.wait'].includes(call.method as never)));
    assert.equal(f.site.calls.some(call => call.method === 'human.wait'), false);
    // Background-only: every owned tab the run created was closed again.
    assert.ok([...f.site.tabs.values()].every(tab => tab.closed));
});
test('the observed room card becomes two flexible stay totals ahead of the nightly headline', async t => {
    const {result} = await run(t, site([jw]), cash, {budgets: {cash: {max: 900}}});
    validateHotelResult(result, cash);
    const hotel = result.hotels[0]!;
    assert.deepEqual(hotel.offers.map(offer => [offer.productLabel, offer.rateName, offer.cash?.total, offer.cash?.amount]), [
        ['Room rate (Member Rate)', 'Flexible Rate', 948, 948], ['Room rate (Member Rate)', 'Stay Longer and Save', 805, 805], ['Public nightly-from cash', 'Displayed nightly-from', undefined, 401]]);
    assert.deepEqual(hotel.offers[0]!.rooms, [{code: marriottRoomCode(observedRoomName), name: observedRoomName, quantity: 1}]);
    assert.deepEqual(hotel.offers[0]!.cancellation, {refundable: true, description: 'Free cancellation before or on Nov 21, 2026', deadline: '2026-11-21'});
    assert.match(hotel.roomsCoverage!, /^Room Guest room, 2 Double: 2 rate\(s\) with displayed stay totals/);
    assert.match(notes(result), /JW Marriott Miami: 2 verified stay total\(s\)/);
    assert.match(renderHotels(authenticatedFixture(result), {}), /Guest room, 2 Double \| cash \| USD 805\.00 total with taxes\/fees \| refundable \| Stay Longer and Save \| cancel by 2026-11-21/);
});
test('room points stay unverified without a sampled points control; no points URL is requested and cash is unchanged', async t => {
    const {f, result} = await run(t, site([jw]), both);
    validateHotelResult(result, both);
    const offers = result.hotels[0]!.offers;
    assert.deepEqual(offers.filter(offer => offer.payment === 'cash').map(offer => offer.cash?.total), [948, 805, undefined]);
    assert.ok(!offers.some(offer => offer.providerEvidence?.kind === 'reward-room-points'));
    assert.equal(result.hotels[0]!.paymentCoverage.points.status, 'unverified');
    // Only the card's own rates link opened the room page: no direct room or points URL.
    assert.ok(!f.site.calls.some(call => call.method === 'tab.navigate' || (call.method === 'tab.create' && (call.params as {href: string}).href.includes('/reservation/rateListMenu.mi'))));
    assert.ok(f.site.calls.some(call => call.method === 'tab.create' && (call.params as {href: string}).href === 'https://www.marriott.com/search/availabilityCalendar.mi?propertyCode=MIAJW&isSearch=true&currency=&showFullPrice=false'));
});
test('a distance-selected property without a nightly price is an explicit completed attempt', async t => {
    // Readiness needs one priced card on the page: a farther priced hotel beyond the distance limit.
    const {result} = await run(t, site([{...jw, amount: null}, {name: 'Courtyard Fort Lauderdale', code: 'FLLCY', amount: 199, miles: 40}]));
    assert.equal(result.scan.attempts.attempted, 1); assert.equal(result.hotels[0]!.offers.length, 0);
    assert.equal(result.hotels[0]!.paymentCoverage.cash.status, 'unverified');
});
test('provider refusal headings are finite errors before any price', async t => {
    for (const [heading, code] of [['Access Denied', 'ACCESS_DENIED'], ['Verify you are human', 'VERIFICATION_REQUIRED'], ['Too Many Requests', 'ACCESS_DENIED']] as const)
        await assert.rejects(run(t, href => href.startsWith(directHref) ? {html: `<h1>${heading}</h1>`} : {html: '<main></main>'}), (error: unknown) => error instanceof HotelError && error.code === code);
});
test('an exact direct static shell is retried once, then the main-site form selects the destination', async t => {
    const label = 'Miami, FL, USA', resultsFor = (value: string) => directHref.replace('Miami%2C+FL%2C+USA', encodeURIComponent(value).replace(/%20/g, '+'));
    let direct = 0;
    const router: Router = (href, s) => href === 'https://www.marriott.com/' ? {html: homePage([label, 'Miami Beach, FL, USA']), setup: page => destinationForm(page, s, resultsFor)} :
        href.startsWith(directHref) && direct++ < 2 ? {html: '<main><p>Loading</p></main>', setup: httpSuccess} : site([jw])(href, s);
    const {f, result} = await run(t, router);
    validateHotelResult(result, cash);
    // Two shells, then the form's own results URL; the property's room page opens directly (no results reload).
    assert.equal(direct, 3); assert.equal(result.hotels[0]!.name, jw.name);
    assert.ok(f.site.calls.some(call => call.method === 'public.fill') && f.site.calls.some(call => call.method === 'destination.observe'));
});
test('live: a direct shell rendered after the short window, then a results extract slower than the contract default, still prices', async t => {
    // Live e82f0a3: the shell renders real results only after more than 8 s, then the heavy results DOM
    // makes one results read (now dom.read) exceed the 2.5 s contract default. The shell wait now spans the page's
    // 20 s budget and each results call carries the time left in it (capped at the contract maximum).
    assert.equal(marriottTiming.shortShellMs, pageStepMs);
    let rendered = false, slowed = false;
    const router: Router = (href, s) => href.startsWith(directHref) ? {html: '<main><p>Loading</p></main>', setup: page => {
        httpSuccess(page);
        setTimeout(() => { page.win.document.body.innerHTML = resultsPage([jw]); rendered = true; }, 400);
    }} : site([jw])(href, s);
    const f = await marriottEngineFixture(t, router), op = await f.open();
    f.site.latency = async (method, timeoutMs) => {
        if (method !== 'dom.read' || !rendered || slowed) return;
        slowed = true;
        await new Promise(resolve => setTimeout(resolve, 2700));
        if ((timeoutMs ?? 2500) < 2700) throw Object.assign(new Error('slow extract'), {code: 'timeout'});
    };
    try {
        const result = await searchMarriottThroughConnector(op, cash, {}, {timing: {...fastTiming, shortShellMs: 1500, ordinaryShellMs: 3000}});
        validateHotelResult(result, cash);
        assert.ok(slowed); assert.equal(result.hotels[0]!.name, jw.name);
    } finally { await op.close(); }
});
test('several matching suggestions are reported as destination choices', async t => {
    const router: Router = (href, s) => href === 'https://www.marriott.com/' ? {html: homePage(['Miami, FL, USA', 'Miami FL USA']), setup: page => destinationForm(page, s, () => directHref)} :
        href.startsWith(directHref) ? {html: '<main></main>', setup: httpSuccess} : {html: '<main></main>'};
    await assert.rejects(run(t, router), (error: unknown) => error instanceof HotelError && error.code === 'DESTINATION_AMBIGUOUS' && /Offered choices: Miami, FL, USA \| Miami FL USA/.test(error.message));
});
test('unsupported queries are rejected before any browser work', async t => {
    const f = await marriottEngineFixture(t, site([jw])), op = await f.open();
    try {
        await assert.rejects(readMarriottConnectorPrices(op, cash, {maxDistanceKm: 80.5}), (error: unknown) => error instanceof HotelError && error.code === 'INVALID_SEARCH');
        await assert.rejects(readMarriottConnectorPrices(op, {...cash, occupancy: [{adults: 4, childAges: []}]}), (error: unknown) => error instanceof HotelError);
        assert.equal(f.site.calls.length, 0);
    } finally { await op.close(); }
});
test('a different member at the final proof is still a signed-in session; a signed-out final proof releases no prices', async t => {
    const f = await marriottEngineFixture(t, site([jw])), op = await f.open();
    let reads = 0;
    f.site.identity = () => ({status: 200, body: userDetails(++reads > 2 ? '987654321' : member)});
    try { await new HotelRecoveryPolicy(op, new MarriottAccountDriver(fastTiming)).run(o => readMarriottConnectorPrices(o, cash, {}, timing)); }
    finally { await op.close(true); }
    const g = await marriottEngineFixture(t, site([jw])), next = await g.open();
    reads = 0;
    g.site.identity = () => ++reads > 2 ? {status: 401, body: {}} : {status: 200, body: userDetails(member)};
    g.site.session = () => ({status: 401, body: {}});
    try { await assert.rejects(new HotelRecoveryPolicy(next, new MarriottAccountDriver(fastTiming)).run(o => readMarriottConnectorPrices(o, cash, {}, timing)), (error: unknown) => error instanceof HotelError && error.code === 'SIGNED_OUT'); }
    finally { await next.close(true); }
});
test('the legacy card shape with a Go To Details button still reaches the room totals', async t => {
    const legacy = (hotels: Hotel[]) => resultsPage(hotels).replace(`<button>${jw.name}</button>`, `<button>${jw.name}</button><button>Go To Details opens in New window</button>`);
    const {result} = await run(t, site([jw], href => href.startsWith(directHref) ? {html: legacy([jw]), setup: paginate} : null));
    assert.deepEqual(result.hotels[0]!.offers.map(offer => offer.cash?.total), [948, 805, undefined]);
});

// Live 2026-10-19: the card link lands on a bare /reservation/rateListMenu.mi (no query keys); the
// stay is only in the header ("STAY DATES (2 NIGHTS) Wed, Nov 04Fri, Nov 06", no year) and the
// occupancy button ("1 Room, 2 Guests"); rooms are div.room-container with span.room-name.
const bareRooms = 'https://www.marriott.com/reservation/rateListMenu.mi';
const liveRows = (rows: string[]) => rows.map(row => row === 'Select' ? '<button type="button">Select</button>' : `<div>${row}</div>`).join('');
const liveRoomsPage = (rooms: RoomCard[], o: {header?: string; extra?: string} = {}) => `<main><div class="search-header"><button type="button" class="hover-60 new-search-hover-60">${o.header ?? 'STAY DATES (3 NIGHTS) Mon, Nov 23Thu, Nov 26'}</button><button type="button" class="search__rates t-font-s search-button">1 Room, 2 Guests</button><button type="button" class="t-font-s search-button">Lowest Regular Rate</button><input id="b6733e53" name="useRewardsPoints" type="checkbox" class="use-point-new-search" aria-label="useRewardsPoints" role="checkbox"><label for="b6733e53">Use Points/Awards</label><button type="button" class="find-btn new-edit-button" role="link">Edit</button></div>${o.extra ?? ''}<h1 data-testid="book-Title">Select a Room and Rate</h1><input type="checkbox" id="Showwithtaxesandfees" data-testid="showFullPrice"><label for="Showwithtaxesandfees">Show with taxes and fees</label><div data-testid="roomdetails">${rooms.map(room => `<div class="room-container mb-3"><span class="t-font-s room-name">${room.name}</span>${liveRows(room.preface)}<button type="button" data-testid="rate-button">View Rates</button><div class="rates"></div></div>`).join('')}</div></main>`;
const liveExpand = (page: Page, rooms: RoomCard[]) => {
    for (const [index, button] of [...page.win.document.querySelectorAll('[data-testid="rate-button"]')].entries())
        button.addEventListener('click', () => setTimeout(() => { button.textContent = 'Hide Rates'; button.closest('.room-container')!.querySelector('.rates')!.innerHTML = rooms[index]!.segments.map(liveRows).join(''); }, 10));
};
const liveSite = (o: {header?: string; extra?: string} = {}) => site([jw], href => href.includes('/search/availabilityCalendar.mi') ? {redirect: bareRooms}
    : href === bareRooms ? {html: liveRoomsPage([cashRoom, otherRoom], o), setup: (page: Page) => liveExpand(page, [cashRoom, otherRoom])} : null);
test('live 2026-10-19: a bare room URL proves the stay by its yearless header and occupancy, and room-container cards price', async t => {
    const {result} = await run(t, liveSite(), cash);
    validateHotelResult(result, cash);
    assert.deepEqual(result.hotels[0]!.offers.map(offer => offer.cash?.total), [948, 805, undefined]);
    assert.deepEqual(result.hotels[0]!.offers[0]!.rooms, [{code: marriottRoomCode(observedRoomName), name: observedRoomName, quantity: 1}]);
});
test('live 2026-10-19: another header stay, nights count or a different hotel named on the page is a header mismatch', async t => {
    for (const o of [{header: 'STAY DATES (3 NIGHTS) Tue, Nov 24Fri, Nov 27'}, {header: 'STAY DATES (2 NIGHTS) Mon, Nov 23Thu, Nov 26'}, {extra: '<div class="hotel-name">Courtyard Miami Downtown</div>'}]) {
        const {result} = await run(t, liveSite(o), cash);
        assert.deepEqual(result.hotels[0]!.offers.map(offer => offer.productLabel), ['Public nightly-from cash'], JSON.stringify(o));
        assert.match(result.hotels[0]!.paymentCoverage.cash.detail!, /did not show the verified hotel, dates and occupancy/);
    }
    // The page naming this hotel is its identity.
    const {result} = await run(t, liveSite({extra: `<div class="hotel-name">${jw.name}</div>`}), cash);
    assert.deepEqual(result.hotels[0]!.offers.map(offer => offer.cash?.total), [948, 805, undefined]);
});
test('live 2026-10-19: a room list rendered seconds after the header is waited for, then priced', async t => {
    // Live: the header and stay rendered at once, the RateCardV2 room list over 6 s later (past the card read's own window).
    const late = site([jw], href => href.includes('/search/availabilityCalendar.mi') ? {redirect: bareRooms}
        : href === bareRooms ? {html: liveRoomsPage([]), setup: (page: Page) => setTimeout(() => {
            page.win.document.querySelector('[data-testid="roomdetails"]')!.outerHTML = liveRoomsPage([cashRoom, otherRoom]).match(/<div data-testid="roomdetails">.*<\/div><\/main>$/)![0].replace(/<\/main>$/, '');
            liveExpand(page, [cashRoom, otherRoom]);
        }, 6500)} : null);
    const {result} = await run(t, late, cash);
    assert.deepEqual(result.hotels[0]!.offers.map(offer => offer.cash?.total), [948, 805, undefined]);
});
test('live 2026-10-19: RateCardV2 room cards named by h3.room-name price, the page hotel name proving the property', async t => {
    const v2 = (rooms: RoomCard[]) => liveRoomsPage(rooms, {extra: `<h3 class="hotel-name mb-3">${jw.name}</h3>`}).replace(/<div class="room-container mb-3"><span class="t-font-s room-name">([^<]*)<\/span>/g, '<div class="sc-8ed08ba5-1 mb-4 drop-shadow false" data-testid="RateCardV2"><h3 class="standard room-name">$1</h3><a class="room-detail-link">Room Details</a>');
    const router = site([jw], href => href.includes('/search/availabilityCalendar.mi') ? {redirect: bareRooms}
        : href === bareRooms ? {html: v2([cashRoom, otherRoom]), setup: (page: Page) => {
            for (const [index, button] of [...page.win.document.querySelectorAll('[data-testid="rate-button"]')].entries())
                button.addEventListener('click', () => setTimeout(() => { button.textContent = 'Hide Rates'; button.closest('[data-testid="RateCardV2"]')!.querySelector('.rates')!.innerHTML = [cashRoom, otherRoom][index]!.segments.map(liveRows).join(''); }, 10));
        }} : null);
    const {result} = await run(t, router, cash);
    assert.deepEqual(result.hotels[0]!.offers.map(offer => offer.cash?.total), [948, 805, undefined]);
});
