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
// Live 2026-10-19 room cards (room-view samples, Le Méridien Tampa; amounts scaled to this 3-night stay): RateCardV2 with h3.room-name,
// a collapsed from-price summary and View Rates; the click re-renders the card with li.rate__slide rates.
interface Slide {title: string; popular?: boolean; description?: string; policy?: string; nightly: number; total: number}
const observedSlides: Slide[] = [
    {title: 'Flexible Rate', popular: true, nightly: 232, total: 695},
    {title: 'Prepay Non-refundable', description: 'Changes up to 7 days prior to stay, prepay in full, non-refundable if cancelled more than 1 day after booking', nightly: 193, total: 579},
    {title: 'Stay for Breakfast Rate', description: 'Includes breakfast for 2 adults daily', nightly: 265, total: 795},
    {title: 'Semi-Flexible Rate', nightly: 220, total: 661},
];
const fee = '<div class="taxes-label mb-1">Includes 30 USD Destination Fee</div>';
const slideHtml = (slide: Slide, clone = false) => `<li class="rate__slide${clone ? ' glide__slide--clone' : ''}"><div class="rate-card-content card-container"><div class="pt-3 px-3"><h4 class="rate-title">${slide.title}</h4> ${slide.popular ? '<span>MOST POPULAR</span> ' : ''}${slide.description ? `<p class="rate-description shorten-description">${slide.description}</p> ` : ''}${slide.policy ? `<div class="taxes-fees-label mb-1">${slide.policy}</div> ` : ''}${fee} <div class="taxes-fees-label mb-3 d-none" hidden>Taxes and all fees included</div></div><div class="p-3 rate-details dark-bg"><div data-testid="ratedetails" class="sc-bf960ec3-0"><div class="rate-details-wrapper"><div class="rate-name-wrapper"><span class="rate-name">Member Rate</span></div> <div class="price">${slide.nightly}USD Avg / Night</div> <div>${slide.total} Total Per Room</div></div></div> <button type="button">Select</button></div></div></li>`;
const v2Card = (name: string, nightly: number, total: number, slides: Slide[] | null) => `<div class="sc-8ed08ba5-1 knfsLD mb-4 drop-shadow false" data-testid="RateCardV2"><div class="d-flex flex-column flex-md-row"><div data-testid="RoomImageCarousel"></div><div class="room-desc"><div class="room-inline-name-link"><h3 class="standard room-name">${name}</h3> <a class="room-detail-link">Room Details</a></div> <div data-testid="ratedetails"><div class="rate-details-wrapper"><div class="d-flex rate-card"><div class="rate-details"><span class="rate-from">Rates from</span> <div class="price">${nightly}USD Avg / Night</div> ${fee} <div>${total} Total Per Room</div></div> <button type="button" class="ml-2 p-3 btn-container" data-testid="rate-button">${slides ? 'Hide Rates' : 'View Rates'}</button></div></div></div></div></div><div class="rate-card collapsed">${slides ? `<ul>${slides.map(slide => slideHtml(slide)).join('')}${slides[0] ? slideHtml(slides[0], true) : ''}</ul>` : ''}</div></div>`;
const v2Rooms = [{name: 'Deluxe Guest room, 2 Queen, Corner room', nightly: 193, total: 579}, {name: 'Guest room, 1 King', nightly: 193, total: 579}];
const v2Page = (o: {checked?: boolean} = {}) => liveRoomsPage([], {extra: `<h3 class="hotel-name mb-3">${jw.name}</h3>`}).replace(/<input type="checkbox" id="Showwithtaxesandfees"[^>]*><label[^>]*>Show with taxes and fees<\/label>/, `<fieldset class="full-price-input" data-testid="book-Checkbox"><input type="checkbox" class="custom_click_track" data-testid="showFullPrice"${o.checked ? ' checked' : ''}><label>Show with taxes and fees</label></fieldset>`).replace('<div data-testid="roomdetails"></div>', `<div data-testid="roomdetails"><section data-testid="ratelist">${v2Rooms.map(room => v2Card(room.name, room.nightly, room.total, null)).join('')}</section></div>`);
/** View Rates replaces the whole card (React re-render) with its expanded version after `delayMs`; `slides` null never expands. */
const v2Site = (o: {checked?: boolean; slides?: Slide[] | null; delayMs?: number} = {}) => site([jw], href => href.includes('/search/availabilityCalendar.mi') ? {redirect: bareRooms}
    : href === bareRooms ? {html: v2Page(o), setup: (page: Page) => {
        const wire = () => page.win.document.querySelectorAll('[data-testid="RateCardV2"]').forEach((card, index) => card.querySelector('[data-testid="rate-button"]')!.addEventListener('click', () => setTimeout(() => {
            if (o.slides === null) return;
            const room = v2Rooms[index]!;
            card.outerHTML = v2Card(room.name, room.nightly, room.total, o.slides ?? observedSlides);
        }, o.delayMs ?? 30)));
        wire();
    }} : null);
const cardOffers = (result: Awaited<ReturnType<typeof run>>['result']) => result.hotels[0]!.offers.map(offer => [offer.rooms[0]?.name ?? null, offer.productLabel, offer.rateName, offer.cash?.amount, offer.cash?.taxesIncluded]);
const everyRate = (room: string) => observedSlides.map(slide => [room, 'Room rate (Member Rate)', slide.title, slide.total, 'unverified']);
const nightlyFrom = [null, 'Public nightly-from cash', 'Displayed nightly-from', 401, 'unverified'];
test('user decision 2026-10-20: every room card is read and every rate it lists is its own labelled offer', async t => {
    const {result} = await run(t, v2Site(), cash);
    validateHotelResult(result, cash);
    // Both room types, every rate each lists (prepay / non-refundable and breakfast included), then the nightly headline.
    assert.deepEqual(cardOffers(result), [...everyRate(v2Rooms[0]!.name), ...everyRate(v2Rooms[1]!.name), nightlyFrom]);
    const [flexible, prepay, breakfast] = result.hotels[0]!.offers;
    assert.deepEqual(flexible!.rooms, [{code: marriottRoomCode(v2Rooms[0]!.name), name: v2Rooms[0]!.name, quantity: 1}]);
    assert.deepEqual(flexible!.cancellation, {});
    assert.deepEqual(flexible!.providerEvidence, {kind: 'room-card-total', quote: 'rate', totalLabel: 'Total Per Room', taxes: 'taxes-unverified', feeLabel: 'Includes 30 USD Destination Fee', audienceLabel: 'Member Rate', rateDescription: null, inclusions: []});
    // A prepay title is non-refundable whatever it shows; a breakfast rate states its inclusion.
    assert.deepEqual(prepay!.cancellation, {refundable: false, description: 'Prepay Non-refundable'});
    assert.deepEqual((breakfast!.providerEvidence as {inclusions: string[]}).inclusions, ['breakfast']);
    assert.match(result.hotels[0]!.roomsCoverage!, /2 room type\(s\) read.*8 rate\(s\) with displayed stay totals.*not proven checked, so taxes and fees may be excluded.*Includes 30 USD Destination Fee.*2 shown as non-refundable/);
    const text = renderHotels(authenticatedFixture(result), {roomLimit: 2});
    assert.match(text, /Room type: Deluxe Guest room, 2 Queen, Corner room \(4 rates\)/);
    assert.match(text, /Room type: Guest room, 1 King \(4 rates\)/);
    assert.match(text, /USD 579\.00 as quoted; final total unverified \| non-refundable \| Prepay Non-refundable/);
    assert.match(text, /Includes \(as stated by the rate\): breakfast\./);
});
test('live 2026-10-19: rates that never render fall back to each card\'s own from-price stay total', async t => {
    const {result} = await run(t, v2Site({slides: null}), cash);
    validateHotelResult(result, cash);
    assert.deepEqual(cardOffers(result), [...v2Rooms.map(room => [room.name, 'Room from-price (Total Per Room)', 'Rates from', 579, 'unverified']), nightlyFrom]);
    assert.equal(result.hotels[0]!.offers[0]!.providerEvidence!.kind, 'room-card-total');
    assert.match(result.hotels[0]!.paymentCoverage.cash.detail!, /Room from-price stay totals as displayed/);
});
test('live 2026-10-19: a proven checked "Show with taxes and fees" control marks the card totals as including taxes and fees', async t => {
    const {result} = await run(t, v2Site({checked: true}), cash);
    validateHotelResult(result, cash);
    assert.deepEqual(result.hotels[0]!.offers.slice(0, 2).map(offer => [offer.cash?.total, offer.cash?.taxesIncluded, offer.cash?.feesIncluded]), [[695, 'included', 'included'], [579, 'included', 'included']]);
});

// The room page's own controls (live 2026-10-19 samples; reactions not sampled yet, so the site behaves as React does):
// "Show with taxes and fees" re-renders the cards with taxed totals but never sets the input's `checked` attribute;
// each rate's "Rate Details" link (a[data-testid="rate-modal"]) opens a dialog with its cancellation sentence and a Close
// button; the header's Edit opens the search form (an Update button), the "Use Points/Awards" checkbox toggles, and Update
// reloads the same bare room URL in the site's (session-wide) points mode, its checkbox then rendered checked.
const taxed = (total: number) => Math.round(total * 1.15), nightlyOf = (total: number) => Math.floor(total / 3);
const policies: Record<string, string> = {
    'Flexible Rate': 'You may cancel your reservation for no charge until 11:59 PM hotel time on Saturday, November 21, 2026 (2 days before arrival).',
    'Semi-Flexible Rate': 'Cancel for no charge before 20 November, 2026. A fee of one night applies after that date.',
};
const modalLink = '<a class="ml-1 rate-detail-icon" data-testid="rate-modal" aria-label="Rate Details" role="button"></a>';
const modeSlide = (slide: Slide, taxes: boolean) => slideHtml(taxes ? {...slide, total: taxed(slide.total), nightly: nightlyOf(taxed(slide.total))} : slide).replace('<span class="rate-name">Member Rate</span>', `<span class="rate-name">Member Rate</span>${modalLink}`);
const modeCard = (name: string, total: number, slides: Slide[] | null, taxes: boolean) => {
    const shown = taxes ? taxed(total) : total;
    const html = v2Card(name, nightlyOf(shown), shown, null);
    return slides ? html.replace('>View Rates<', '>Hide Rates<').replace('<div class="rate-card collapsed"></div>', `<div class="rate-card collapsed"><ul>${slides.map(slide => modeSlide(slide, taxes)).join('')}</ul></div>`) : html;
};
interface PointsSlide {title: string; offer: string}
const pointsSlides: PointsSlide[] = [{title: 'Flexible Rate', offer: '<span class="rate-name">Member Rate</span> <div class="price">45,000 Points / Night</div> <div>90,000 Points / Stay</div>'}, {title: 'Points + Cash', offer: '<span class="rate-name">Member Rate</span> <div class="price">30,000 Points + 120 USD / Night</div>'}];
/** Live 2026-10-20 points-mode slides (Le Méridien Tampa): the reward's own cancellation line and a daily destination-fee label. */
const observedPointsSlides = [
    '<li class="rate__slide glide__slide--active"><div class="rate-card-content card-container rate-card-border"><div class="pt-3 px-3"><div class="d-flex align-items-center mb-2"><h4 class="title-name mb-0">Redemption</h4></div><p class="rate-description"></p><div class="taxes-fees-label mb-1"><span class="icon-check mr-1"></span>Free cancellation before or on Nov 20, 2026</div><div class="taxes-label mb-1 mb-3">30 USD daily Destination Fee</div></div><div class="d-flex flex-column-reverse"><div class="p-3 rate-details dark-bg"><div class="rate-details-wrapper"><div class="rate-name-wrapper"><span class="rate-name">Member Rate</span>' + modalLink + '</div> <span class="d-flex flex-wrap"><span class="points d-flex align-items-baseline"><span>109,000</span> <div class="avg-per-night pl-1"><span class="t-capitalize">Points / Stay</span></div></span></span></div></div> <div class="d-flex"><button type="button">Select</button></div></div></div></li>',
    '<li class="rate__slide"><div class="rate-card-content"><div class="pt-3 px-3"><h4 class="title-name mb-0">Flexible Rate</h4> <p class="rate-description shorten-description"></p><div class="taxes-label mb-1 mb-3">Includes 30 USD Destination Fee</div></div><div class="p-3 rate-details dark-bg"><div class="rate-details-wrapper"><span class="rate-name">Member Rate</span>' + modalLink + ' <div class="price">318USD Avg / Night</div> <div class="avg-per-night">636 Total Per Room</div></div> <button type="button">Select</button></div></div></li>',
];
const pointsCard = (name: string, open: boolean, observed = false) => `<div class="mb-4" data-testid="RateCardV2"><div class="room-desc"><h3 class="standard room-name">${name}</h3> <div data-testid="ratedetails"><span class="rate-from">Rates from</span> <div class="price">45,000 Points / Night</div> <button type="button" data-testid="rate-button">${open ? 'Hide Rates' : 'View Rates'}</button></div></div><div class="rate-card collapsed">${open ? `<ul>${observed ? observedPointsSlides.join('') : pointsSlides.map(slide => `<li class="rate__slide"><div class="rate-card-content"><h4 class="title-name">${slide.title}</h4> <div class="rate-details">${slide.offer} ${modalLink}</div> <button type="button">Select</button></div></li>`).join('')}</ul>` : ''}</div></div>`;
interface ModeSite {points: boolean; taxClicks: number; dialogs: number; updates: number}
/** `slides`: the cash card's rates; `observedPoints`: the live points slides; `wrap`: live page chrome — a page-wide
 * wrapper whose class contains "modal" and the "Room selected!" flyout (role=dialog), both open all the time. */
const modeSite = (o: {taxes?: 'react' | 'inert'; points?: boolean; slides?: Slide[]; observedPoints?: boolean; wrap?: boolean} = {}) => {
    const state: ModeSite = {points: o.points ?? false, taxClicks: 0, dialogs: 0, updates: 0};
    const router = site([jw], href => href.includes('/search/availabilityCalendar.mi') ? {redirect: bareRooms}
        : href === bareRooms ? {html: state.points ? v2Page().replace('role="checkbox">', 'role="checkbox" checked>').replace(/<section data-testid="ratelist">.*<\/section>/, `<section data-testid="ratelist">${v2Rooms.map(room => pointsCard(room.name, false)).join('')}</section>`) : v2Page(), setup: (page: Page, s) => {
            const doc = page.win.document, points = state.points;
            let taxes = false;
            if (o.wrap) doc.body.innerHTML = `<div class="brand-css aem-modal-root">${doc.body.innerHTML}<div role="dialog" aria-label="showNRPRlmFlyoutModal" class="flyout-scroll-showNRPRlmFlyoutModal">Room selected! Your Room Image Coming Soon</div></div>`;
            const render = (card: Element, index: number, open: boolean) => { card.outerHTML = points ? pointsCard(v2Rooms[index]!.name, open, o.observedPoints) : modeCard(v2Rooms[index]!.name, v2Rooms[index]!.total, open ? o.slides ?? observedSlides : null, taxes); };
            doc.addEventListener('click', event => {
                const target = event.target as HTMLElement, cards = [...doc.querySelectorAll('[data-testid="RateCardV2"]')];
                const rateButton = target.closest('[data-testid="rate-button"]'), modal = target.closest('[data-testid="rate-modal"]');
                if (rateButton) { const card = rateButton.closest('[data-testid="RateCardV2"]')!; setTimeout(() => render(card, cards.indexOf(card), true), 30); }
                else if (modal) {
                    const title = modal.closest('li')!.querySelector('h4')!.textContent!;
                    state.dialogs++;
                    setTimeout(() => doc.body.insertAdjacentHTML('beforeend', `<div role="dialog" aria-modal="true" class="rate-modal-dialog"><h2>Rate Details</h2><h3>Cancellation Policy</h3><p>${policies[title] ?? 'Please contact the hotel for cancellation details.'}</p><button type="button" aria-label="Close">x</button></div>`), 20);
                } else if (target.closest('.rate-modal-dialog button')) setTimeout(() => doc.querySelector('.rate-modal-dialog')?.remove(), 20);
                else if (target.matches('[data-testid="showFullPrice"]')) {
                    state.taxClicks++;
                    // React keeps `checked` as a property: the attribute never appears.
                    if (o.taxes !== 'inert') setTimeout(() => { taxes = true; [...doc.querySelectorAll('[data-testid="RateCardV2"]')].forEach((card, i) => render(card, i, card.querySelector('[data-testid="rate-button"]')!.textContent === 'Hide Rates')); }, 40);
                } else if (target.matches('button.new-edit-button')) setTimeout(() => doc.querySelector('.search-header')!.insertAdjacentHTML('beforeend', '<button type="button" class="m-button-primary update-search">Update</button>'), 20);
                else if (target.matches('button.update-search')) { state.updates++; state.points = (doc.querySelector('input[name="useRewardsPoints"]') as HTMLInputElement).checked; s.navigate(page.tab, bareRooms, 30); }
            });
        }} : null);
    return {router, state};
};
const flexibleCancellation = {refundable: true, description: policies['Flexible Rate'], deadline: '2026-11-21T23:59'};
test('live room page: "Show with taxes and fees" is clicked once and proven by the re-rendered totals; totals then include taxes and fees', async t => {
    const {router, state} = modeSite({taxes: 'react'});
    const {result} = await run(t, router, cash);
    validateHotelResult(result, cash);
    assert.equal(state.taxClicks, 1);
    const taxedRates = observedSlides.map(slide => [slide.title, taxed(slide.total), 'included', 'included', 'verified']);
    assert.deepEqual(result.hotels[0]!.offers.map(offer => [offer.rateName, offer.cash?.total, offer.cash?.taxesIncluded, offer.cash?.feesIncluded, offer.cash?.mandatoryCharges]),
        [...taxedRates, ...taxedRates, ['Displayed nightly-from', undefined, 'unverified', 'unverified', 'unverified']]);
    assert.match(result.hotels[0]!.roomsCoverage!, /shown with the page's "Show with taxes and fees" control checked/);
});
test('live room page: a taxes click the page never reacts to leaves the totals not proven to include taxes', async t => {
    const {router, state} = modeSite({taxes: 'inert'});
    const {result} = await run(t, router, cash);
    validateHotelResult(result, cash);
    assert.equal(state.taxClicks, 1);
    assert.deepEqual(result.hotels[0]!.offers.slice(0, 2).map(offer => [offer.cash?.amount, offer.cash?.total, offer.cash?.taxesIncluded]), [[695, undefined, 'unverified'], [579, undefined, 'unverified']]);
});
test('live room page: Rate Details dialogs (flexible plans first, two per page) give cancellation terms; the dialog is closed again', async t => {
    const {router, state} = modeSite({taxes: 'react'});
    const {f, result} = await run(t, router, cash);
    validateHotelResult(result, cash);
    // Two dialogs (the flexible plans without a line of their own); none is left open. The prepay rate is non-refundable by its title.
    assert.equal(state.dialogs, 2);
    assert.ok(f.site.open().every(page => !page.win.document.querySelector('.rate-modal-dialog')));
    const offers = result.hotels[0]!.offers, flexible = offers[0], semi = offers[3];
    assert.deepEqual(offers[1]!.cancellation, {refundable: false, description: 'Prepay Non-refundable'});
    assert.deepEqual(offers[2]!.cancellation, {});
    assert.deepEqual(flexible!.cancellation, flexibleCancellation);
    assert.deepEqual(semi!.cancellation, {refundable: true, description: 'Cancel for no charge before 20 November, 2026.', deadline: '2026-11-20'});
    // The second room's identical rates carry the same displayed terms.
    assert.deepEqual(offers[4]!.cancellation, flexibleCancellation);
    assert.match(result.hotels[0]!.roomsCoverage!, /4 with a displayed free-cancellation deadline.*2 shown as non-refundable.*2 with cancellation terms not captured/);
    assert.match(renderHotels(authenticatedFixture(result), {roomLimit: 1}), /USD 799\.00 total with taxes\/fees \| refundable \| Flexible Rate \| cancel before 2026-11-21 23:59 hotel time/);
});
test('live room page: points come from the site\'s own Use Points/Awards switch (Edit, checkbox, Update) after the cash rates', async t => {
    const {router, state} = modeSite({taxes: 'react'});
    const {f, result} = await run(t, router, both);
    validateHotelResult(result, both);
    assert.equal(state.updates, 1); assert.equal(state.points, true);
    const offers = result.hotels[0]!.offers, taxedTotals = observedSlides.map(slide => taxed(slide.total));
    assert.deepEqual(offers.filter(offer => offer.payment === 'cash').map(offer => offer.cash?.total), [...taxedTotals, ...taxedTotals, undefined]);
    // Every reward card: its stay-points rate prices; the points + cash rate is counted, not priced.
    const reward = offers.filter(offer => offer.payment === 'points');
    assert.deepEqual(reward.map(offer => [offer.rateName, offer.points?.amount, offer.rooms[0]!.name]), v2Rooms.map(room => ['Flexible Rate', 90000, room.name]));
    assert.deepEqual(reward[0]!.cancellation, flexibleCancellation);
    assert.deepEqual(reward[0]!.providerEvidence, {kind: 'reward-card-points', totalLabel: 'Points / Stay', roomMatch: 'cash-room', rateDescription: null, inclusions: []});
    assert.equal(result.hotels[0]!.paymentCoverage.points.status, 'available');
    assert.match(result.hotels[0]!.roomsCoverage!, /2 reward room type\(s\).*2 reward rate\(s\) with displayed points.*2 listed reward rate\(s\) \(points \+ cash/);
    // No direct room or points URL: only the card's own rates link opened a tab.
    assert.ok(!f.site.calls.some(call => call.method === 'tab.navigate' || (call.method === 'tab.create' && (call.params as {href: string}).href.includes('/reservation/'))));
});
test('live room page: a session left in points mode is switched back to cash before the cash rates are read', async t => {
    const {router, state} = modeSite({taxes: 'react', points: true});
    const {result} = await run(t, router, cash);
    validateHotelResult(result, cash);
    assert.equal(state.updates, 1); assert.equal(state.points, false);
    const taxedTotals = observedSlides.map(slide => taxed(slide.total));
    assert.deepEqual(result.hotels[0]!.offers.map(offer => offer.cash?.total), [...taxedTotals, ...taxedTotals, undefined]);
});

// Live 2026-10-20 (Tampa): the dialog read took a page wrapper (class containing "modal", the whole room page as text)
// as the "Cancellation policy"; most rates show their cancellation line in the slide itself (div.taxes-fees-label).
test('live 2026-10-20: a rate\'s own cancellation line is its policy; its Rate Details dialog is not opened', async t => {
    const slides: Slide[] = [{...observedSlides[0]!, policy: 'Free cancellation before or on Nov 20, 2026'}, ...observedSlides.slice(1)];
    const {router, state} = modeSite({taxes: 'react', slides, wrap: true});
    const {result} = await run(t, router, cash);
    validateHotelResult(result, cash);
    // Only the semi-flexible rate (no line of its own, the one flexible plan) opened its dialog first.
    assert.ok(state.dialogs >= 1);
    const flexible = result.hotels[0]!.offers[0], semi = result.hotels[0]!.offers[3];
    assert.deepEqual(flexible!.cancellation, {refundable: true, description: 'Free cancellation before or on Nov 20, 2026', deadline: '2026-11-20'});
    assert.deepEqual(semi!.cancellation, {refundable: true, description: 'Cancel for no charge before 20 November, 2026.', deadline: '2026-11-20'});
    assert.doesNotMatch(renderHotels(authenticatedFixture(result), {}), /Cancellation policy:[^\n]*(?:Total Per Room|Show with taxes)/);
});
test('live 2026-10-20: page wrappers and the open "Room selected!" flyout are never read as a rate\'s dialog', async t => {
    const {router, state} = modeSite({taxes: 'react', wrap: true});
    const {f, result} = await run(t, router, cash);
    validateHotelResult(result, cash);
    assert.equal(state.dialogs, 2);
    assert.ok(f.site.open().every(page => !page.win.document.querySelector('.rate-modal-dialog')));
    assert.deepEqual(result.hotels[0]!.offers[0]!.cancellation, flexibleCancellation);
    for (const offer of result.hotels[0]!.offers) assert.doesNotMatch(offer.cancellation.description ?? '', /Total Per Room|Room selected|Show with taxes/);
});
test('live 2026-10-20: a room page landing in points mode reads its points first, then switches to cash once; the live points slide prices', async t => {
    const {router, state} = modeSite({taxes: 'react', points: true, observedPoints: true, wrap: true});
    const {result} = await run(t, router, both);
    validateHotelResult(result, both);
    // One mode switch for the hotel (back to cash after the points read); the session is left in cash.
    assert.equal(state.updates, 1); assert.equal(state.points, false);
    const offers = result.hotels[0]!.offers, taxedTotals = observedSlides.map(slide => taxed(slide.total));
    assert.deepEqual(offers.filter(offer => offer.payment === 'cash').map(offer => offer.cash?.total), [...taxedTotals, ...taxedTotals, undefined]);
    const reward = offers.filter(offer => offer.payment === 'points');
    // The live points slide: its daily destination fee is no cash part; its own line is the cancellation (no dialog for it).
    assert.deepEqual(reward.map(offer => [offer.rateName, offer.points?.amount, offer.rooms[0]!.name]), v2Rooms.map(room => ['Redemption', 109000, room.name]));
    assert.deepEqual(reward[0]!.cancellation, {refundable: true, description: 'Free cancellation before or on Nov 20, 2026', deadline: '2026-11-20'});
    // Matched against the cash cards read after it.
    assert.deepEqual(reward[0]!.providerEvidence, {kind: 'reward-card-points', totalLabel: 'Points / Stay', roomMatch: 'cash-room', rateDescription: null, inclusions: []});
    assert.equal(state.dialogs, 2);
});

// ---- Every room card (user decision 2026-10-20) ----
// Live 2026-10-20 (Aloft Tampa, 7 cards): only the first two cards render; the others are empty RateCardV2 shells
// until scrolled into view. `accordion`: a View Rates click closes every other open card. `reloadOnce`: the room
// document is replaced once, a second after its first load (live hotel 6). `filters`: the bed-type filter
// checkboxes (book-Checkbox) before the tax control.
const manyRooms = (n: number) => Array.from({length: n}, (_, i) => ({name: `Room type ${i + 1}, 1 King`, nightly: 193 + i, total: 579 + 3 * i}));
const shell = '<div class="sc-8ed08ba5-1 knfsLD mb-4 drop-shadow lazy" data-testid="RateCardV2"></div>';
const allSite = (o: {rooms: number; renderedCards?: number; accordion?: boolean; reloadOnce?: boolean; filters?: boolean; checked?: boolean}) => {
    const rooms = manyRooms(o.rooms), state = {scrolls: 0, loads: 0, clicks: 0};
    const filters = o.filters ? ['BED041Sofa bed', 'BED0021 King Bed', 'BED0082 Queen Beds', 'BED0031 Double'].map((label, i) => `<fieldset data-testid="book-Checkbox"><input type="checkbox" id="bed${i}"><label for="bed${i}">${label}</label></fieldset>`).join('') : '';
    const page = () => v2Page({checked: o.checked}).replace(/<section data-testid="ratelist">.*<\/section>/, `<section data-testid="ratelist">${rooms.map((room, i) => i < (o.renderedCards ?? o.rooms) ? v2Card(room.name, room.nightly, room.total, null) : shell).join('')}</section>`).replace('<fieldset class="full-price-input"', `${filters}<fieldset class="full-price-input"`);
    const router = site([jw], href => href.includes('/search/availabilityCalendar.mi') ? {redirect: bareRooms}
        : href === bareRooms ? {html: page(), setup: (p: Page, s) => {
            state.loads++;
            if (o.reloadOnce && state.loads === 1) { s.navigate(p.tab, bareRooms, 40); return; }
            const doc = p.win.document, cards = () => [...doc.querySelectorAll('[data-testid="RateCardV2"]')];
            p.win.Element.prototype.scrollIntoView = function (this: Element) {
                const index = cards().indexOf(this);
                if (index < 0 || this.textContent) return;
                state.scrolls++;
                setTimeout(() => { this.outerHTML = v2Card(rooms[index]!.name, rooms[index]!.nightly, rooms[index]!.total, null); }, 20);
            };
            doc.addEventListener('click', event => {
                const button = (event.target as HTMLElement).closest('[data-testid="rate-button"]');
                if (!button) return;
                state.clicks++;
                const card = button.closest('[data-testid="RateCardV2"]')!, index = cards().indexOf(card), open = button.textContent === 'View Rates';
                setTimeout(() => {
                    if (o.accordion && open) cards().forEach((other, i) => { if (i !== index && other.querySelector('[data-testid="rate-button"]')?.textContent === 'Hide Rates') other.outerHTML = v2Card(rooms[i]!.name, rooms[i]!.nightly, rooms[i]!.total, null); });
                    cards()[index]!.outerHTML = v2Card(rooms[index]!.name, rooms[index]!.nightly, rooms[index]!.total, open ? observedSlides : null);
                }, 30);
            });
        }} : null);
    return {router, state, rooms};
};
const roomsOf = (result: Awaited<ReturnType<typeof run>>['result']) => [...new Set(result.hotels[0]!.offers.flatMap(offer => offer.rooms.map(room => room.name)))];
test('live 2026-10-20: lazy room cards are scrolled into view once each, then every card and rate is read', async t => {
    const {router, state, rooms} = allSite({rooms: 5, renderedCards: 2});
    const {result} = await run(t, router, cash);
    validateHotelResult(result, cash);
    assert.equal(state.scrolls, 3);
    assert.deepEqual(roomsOf(result), rooms.map(room => room.name));
    assert.equal(result.hotels[0]!.offers.filter(offer => offer.providerEvidence?.kind === 'room-card-total').length, 5 * observedSlides.length);
});
test('a page that keeps one card open at a time: each card closed by another\'s click is opened again and read', async t => {
    const {router, rooms} = allSite({rooms: 3, accordion: true});
    const {result} = await run(t, router, cash);
    validateHotelResult(result, cash);
    assert.deepEqual(roomsOf(result), rooms.map(room => room.name));
    assert.ok(result.hotels[0]!.offers.filter(offer => offer.productLabel.startsWith('Room rate')).length === 3 * observedSlides.length);
});
test('expanded cards beyond one 200-row read: the read ones are collapsed and the rest read', async t => {
    const {router, rooms} = allSite({rooms: 9});
    const {result} = await run(t, router, cash);
    validateHotelResult(result, cash);
    assert.deepEqual(roomsOf(result), rooms.map(room => room.name));
    assert.equal(result.hotels[0]!.offers.filter(offer => offer.productLabel.startsWith('Room rate')).length, 9 * observedSlides.length);
});
test('live 2026-10-20: a room document replaced right after its landing is followed to the next room document', async t => {
    const {router, state, rooms} = allSite({rooms: 2, reloadOnce: true});
    const {result} = await run(t, router, cash);
    validateHotelResult(result, cash);
    assert.equal(state.loads, 2);
    assert.deepEqual(roomsOf(result), rooms.map(room => room.name));
});
test('live 2026-10-20: the tax control after the bed-type filter checkboxes is still found', async t => {
    const {router} = allSite({rooms: 1, filters: true, checked: true});
    const {result} = await run(t, router, cash);
    validateHotelResult(result, cash);
    assert.deepEqual(result.hotels[0]!.offers[0]!.cash && [result.hotels[0]!.offers[0]!.cash.total, result.hotels[0]!.offers[0]!.cash.taxesIncluded], [695, 'included']);
});
test('Marriott text output: by default the cheapest offer per payment and the listing size; --all-rates / --room-limit list room types and their rates', async t => {
    const {router} = allSite({rooms: 3});
    const {result} = await run(t, router, cash);
    const brief = renderHotels(authenticatedFixture(result), {});
    assert.match(brief, /\n  Room type 1, 1 King \| cash \| USD 579\.00 as quoted; final total unverified \| non-refundable \| Prepay Non-refundable/);
    assert.match(brief, /Showing the cheapest eligible quote per requested payment \(1 of 13 eligible quotes across 3 room type\(s\)\); --all-rates lists every room type and rate\./);
    assert.doesNotMatch(brief, /Room type: /);
    const full = renderHotels(authenticatedFixture(result), {roomLimit: 10});
    assert.equal(full.match(/\n  Room type: /g)!.length, 3);
    assert.equal(renderHotels(authenticatedFixture(result), {allRates: true}), full);
    assert.match(full, /\n  Room type: Room type 2, 1 King \(4 rates\)\n    Room type 2, 1 King \| cash \| USD 579\.00/);
    assert.match(full, /\n  Public nightly-from cash \| cash \| USD 401\.00 per room\/night/);
});
// Live 2026-10-20 run (Tampa, 20 hotels): after six hotels the rates links of hotels 7 and 8 served Marriott's edge
// "Access Denied" page on availabilityCalendar.mi; the run reported them as an unread page and stopped on a
// repeated failure ("site-changed"). The first such page now stops every further detail request as access-denied.
test('live 2026-10-20: an "Access Denied" rates link stops all further hotel details as access-denied', async t => {
    const second: Hotel = {name: 'Courtyard Miami Downtown', code: 'MIACY', amount: 199, miles: 2};
    const denied = site([jw, second], href => href.includes('/search/availabilityCalendar.mi') ? {html: '<html><head><title>Access Denied</title></head><body><h1>Access Denied</h1><p>Reference #18.abc</p></body></html>'} : null);
    const {f, result} = await run(t, denied, cash);
    validateHotelResult(result, cash);
    assert.equal(result.scan.attempts.stopReason, 'access-denied');
    assert.equal(result.scan.attempts.attempted, 1);
    assert.equal(f.site.calls.filter(call => call.method === 'tab.create' && (call.params as {href?: string}).href?.includes('availabilityCalendar')).length, 1);
    assert.match(result.hotels.find(hotel => hotel.name === jw.name)!.paymentCoverage.cash.detail!, /Access Denied/);
});
test('Access Denied is reported clearly: the hotel it hit, that Marriott blocked further pages, try again later; nothing is retried', async t => {
    const second: Hotel = {name: 'Courtyard Miami Downtown', code: 'MIACY', amount: 199, miles: 2};
    const page = '<html><head><title>Access Denied</title></head><body><h1>Access Denied</h1><p>Reference #18.abc</p></body></html>';
    const denied = site([jw, second], href => href.includes('/search/availabilityCalendar.mi') ? {html: page} : null);
    const f = await marriottEngineFixture(t, denied), op = await f.open(), lines: string[] = [];
    let result;
    try { result = await searchMarriottThroughConnector(op, cash, {}, {timing: fastTiming, notice: line => lines.push(line)}); }
    finally { await op.close(); }
    const note = result.notes.find(value => value.code === 'marriott-access-denied');
    assert.match(note!.detail, /^Marriott blocked further pages \("Access Denied"\) at hotel 1 of 2 \(JW Marriott Miami\); the remaining 1 hotel\(s\) were not opened .*nothing was retried\. Try again later\.$/);
    assert.deepEqual(lines, ['Marriott blocked further pages ("Access Denied") at hotel 1 of 2 (JW Marriott Miami); the remaining hotels were not opened. Try again later.']);
    assert.equal(f.site.calls.filter(call => call.method === 'tab.create' && (call.params as {href?: string}).href?.includes('availabilityCalendar')).length, 1);
    // An Access Denied results page is the search's error, once, with the same advice.
    let direct = 0;
    const blocked = await marriottEngineFixture(t, href => href.startsWith(directHref) ? (direct++, {html: page}) : {html: '<main></main>'}), blockedOp = await blocked.open();
    try { await assert.rejects(searchMarriottThroughConnector(blockedOp, cash, {}, timing), (error: unknown) => error instanceof HotelError && error.code === 'ACCESS_DENIED' && /blocks further pages for a while; no page was retried\. Try again later\./.test(error.message)); }
    finally { await blockedOp.close(); }
    assert.equal(direct, 1);
});
