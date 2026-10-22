import assert from 'node:assert/strict';
import test from 'node:test';
import {cardsFrom} from '../src/providers/marriott/results-dom.js';
import {ConnectorError} from '../src/connector/client.js';
import {HotelError} from '../src/errors.js';
import {listedSlide, marriottDatedLink, marriottSearchPage, accountPoints, modeNotes, overviewOf, roomDetails, slideRate, stayPoints, unlessSlow} from '../src/providers/marriott/layers.js';
import {cancellationSentence, cardText} from '../src/providers/marriott/connector-room-modes.js';
import {timedOutReason} from '../src/connector/page-budget.js';
import {marriottNamedCards} from '../src/providers/marriott/connector-rooms.js';
import type {MarriottBrowser} from '../src/providers/marriott/connector-browser.js';
import type {MarriottPublicPricePage} from '../src/providers/marriott/protocol.js';

// Live 2026-10-21 (M-1): Miami, FL, USA, 2026-11-23 → 11-26, 2 adults. Card rows as dom.read gave them.
const attrs = (o: Record<string, string>) => Object.entries(o).map(([name, value]) => ({name, value}));
const rows = (name: string, code: string, slug: string, text: string, cash: string | null) => [
    {text, attributes: attrs({'data-testid': 'cardContainer-testid'})},
    {tag: 'button', text: name, attributes: attrs({'aria-label': name, class: 't-subtitle-xl card-title-xl-to-m title-container hqv-modal-opener'})},
    {tag: 'a', text: '3.7 (1,717 reviews)', attributes: attrs({href: `/en-US/hotels/${slug}/reviews/`, 'data-testid': 'reviews'})},
    ...cash ? [{tag: 'a', text: cash, attributes: attrs({href: `/search/availabilityCalendar.mi?propertyCode=${code}&isSearch=true&showFullPrice=false`, 'data-testid': 'propertycard-testid-cash'})}] : [],
    {tag: 'a', text: 'View Rates', attributes: attrs({href: `/search/availabilityCalendar.mi?propertyCode=${code}&isSearch=true&currency=&showFullPrice=false`, 'aria-label': 'View Rates'})},
];
const live = [
    ...rows('JW Marriott Miami', 'MIAJW', 'miajw-jw-marriott-miami', "JW Marriott Miami 3.7 (1,717 reviews) | 0.1 mi from destination Business hotel in Brickell, Miami, in the heart of the city's best restaurants, shops and nightlife. View Details 237USD / Night View Rates", '237USD / Night'),
    ...rows('Brickell Arch, a Luxury Collection Hotel, Miami', 'MIALD', 'miald-brickell-arch-a-luxury-collection-hotel-miami', 'Brickell Arch, a Luxury Collection Hotel, Miami 4.2 (49 reviews) | 0.1 mi from destination Refined design. Panoramic views. Brickell, redefined. View Details 260USD / Night Includes 40 USD Destination Fee View Rates', '260USD / Night'),
    ...rows('Hotel Beaux Arts, Autograph Collection', 'MIAAK', 'miaak-hotel-beaux-arts-autograph-collection', 'Hotel Beaux Arts, Autograph Collection 4 (289 reviews) | 0.7 mi from destination A cultural vanguard, this exclusive hotel offers dramatic views and personalized service. View Details Sold Out View Other Dates', null),
];

test('Marriott level 1 prints each card as shown: price with its unit and fee, distance, no address', () => {
    const cards = new Map(cardsFrom(live as never).map(card => [card.code!, card]));
    const property = (name: string, code: string, km: number) => ({name, amount: null, reference: null, propertyCode: code, distanceKm: km, sourcePage: 1});
    const page = {pagination: {from: 1, to: 40, total: 96}, candidateCount: 40, properties: [property('JW Marriott Miami', 'MIAJW', 0.16), property('Brickell Arch, a Luxury Collection Hotel, Miami', 'MIALD', 0.16), property('Hotel Beaux Arts, Autograph Collection', 'MIAAK', 1.1)],
        coverage: {catalog: {hotels: 96, matching: 3, withinDistance: 3, distanceUnknown: 0, extent: 'provider-pagination', stopReason: 'completed'}, catalogPrices: {priced: 2}, maxDistanceKm: 48.28032}} as unknown as MarriottPublicPricePage;
    const result = marriottSearchPage(page, cards);
    assert.deepEqual(result.hotels, [
        {name: 'JW Marriott Miami', distance: '0.1 mi from destination', price: {amount: '237', unit: 'USD / Night', label: 'as listed'}, ref: {code: 'MIAJW', hotel: 'https://www.marriott.com/hotels/travel/miajw-jw-marriott-miami'}},
        {name: 'Brickell Arch, a Luxury Collection Hotel, Miami', distance: '0.1 mi from destination', price: {amount: '260', unit: 'USD / Night', taxes: 'Includes 40 USD Destination Fee', label: 'as listed'}, ref: {code: 'MIALD', hotel: 'https://www.marriott.com/hotels/travel/miald-brickell-arch-a-luxury-collection-hotel-miami'}},
        {name: 'Hotel Beaux Arts, Autograph Collection', distance: '0.7 mi from destination', price: 'no price shown', ref: {code: 'MIAAK', hotel: 'https://www.marriott.com/hotels/travel/miaak-hotel-beaux-arts-autograph-collection'}},
    ]);
    assert.equal(result.coverage, '3 hotels shown of 96 Marriott results; every result within 48.3 km read.');
});

// Live 2026-10-21 (M-2): JW Marriott Miami overview page, the rows dom.read gave for each block.
test('Marriott level 2 reads the overview: address from Getting Here, amenities and the hotel information block', () => {
    const overview = overviewOf(['Restaurant On-Site 3 Restaurants', 'Outdoor Pool Complimentary', 'Fitness Center Complimentary', 'Outdoor Pool Complimentary'],
        ['HOTEL INFORMATION Check-in: 4:00 pm Check-out: 11:00 am Pet Policy Pets Not Allowed Parking Valet Daily: $76.29'],
        ['JW Marriott Miami', '1109 Brickell Avenue, Miami, Florida, USA, 33131', 'Nearby', 'Bus Station'],
        ['WELCOME TO JW MARRIOTT MIAMI The JW Marriott Miami is located in the heart of Brickell', 'OUR LOCATION GETTING HERE JW Marriott Miami 1109 Brickell Avenue, Miami, Florida, USA, 33131']);
    assert.deepEqual(overview, {address: '1109 Brickell Avenue, Miami, Florida, USA, 33131',
        amenities: ['Restaurant On-Site 3 Restaurants', 'Outdoor Pool Complimentary', 'Fitness Center Complimentary', 'Hotel information: Check-in: 4:00 pm Check-out: 11:00 am Pet Policy Pets Not Allowed Parking Valet Daily: $76.29'],
        text: 'WELCOME TO JW MARRIOTT MIAMI The JW Marriott Miami is located in the heart of Brickell\nOUR LOCATION GETTING HERE JW Marriott Miami 1109 Brickell Avenue, Miami, Florida, USA, 33131'});
});

test('Marriott level 2 room page link carries the full stay, one room and the adults (M-2b)', () => {
    assert.equal(marriottDatedLink('MIAJW', {destination: 'Miami, FL, USA', checkIn: '2026-11-23', checkOut: '2026-11-26', adults: 2, currency: 'USD', payments: ['cash']}),
        'https://www.marriott.com/search/availabilityCalendar.mi?propertyCode=MIAJW&fromDate=11%2F23%2F2026&toDate=11%2F26%2F2026&roomCount=1&numAdultsPerRoom=2&childrenCount=0');
});

// Live 2026-10-21 (M-3): the JW Marriott Miami "Guest room, 2 Double" Room Details page, rows in order.
test('Marriott level 3 room details keep the overview line and the room, bed and bath features', () => {
    const rows = [{tag: 'p', text: 'Relax and unwind in spacious comfort in a double guest room.'}, {tag: 'h2', text: 'Room Overview'}, {tag: 'li', text: 'Deluxe Room - 2 Double Beds'},
        {tag: 'h2', text: 'Beds and Bedding'}, {tag: 'li', text: 'Maximum occupancy: 4'}, {tag: 'li', text: '2 Double'}, {tag: 'h2', text: 'Room Features'}, {tag: 'li', text: '400sqft/36sqm'},
        {tag: 'h2', text: 'Entertainment'}, {tag: 'li', text: 'Netflix'}];
    assert.deepEqual(roomDetails(rows), {description: 'Relax and unwind in spacious comfort in a double guest room.', features: ['Deluxe Room - 2 Double Beds', 'Maximum occupancy: 4', '2 Double', '400sqft/36sqm']});
});

// Live 2026-10-21 (M-3): JW Marriott Miami "Guest room, 1 King" rate slides, cash and points mode.
test('Marriott level 3 rates: cash totals with taxes shown; in points mode only the points-priced slides', () => {
    const slide = (title: string, text: string, price: string | null) => ({clone: false, text, title, popular: false, description: null, fee: null, audience: 'Member Rate', price, modal: null, policy: 'Free cancellation before or on Nov 21, 2026'});
    const flexible = slide('Flexible Rate', 'Flexible Rate Member Rate Free cancellation before or on Nov 21, 2026 Taxes and all fees included 316USD Avg / Night 948 Total Per Room Select', '316USD Avg / Night');
    const redemption = slide('Redemption', 'Redemption Member Rate Free cancellation before or on Nov 21, 2026 141,000 Points / Stay Select', null);
    assert.deepEqual(slideRate(flexible, 'cash', true), {label: 'Flexible Rate', qualifier: 'Member Rate; cash', amount: {amount: '948', unit: 'Total Per Room (316USD Avg / Night)', taxes: 'taxes and fees included ("Show with taxes and fees" on)', label: 'complete total verified'},
        cancellation: 'Free cancellation before or on Nov 21, 2026', payment: 'cash', ref: {mode: 'cash', slide: 0, title: 'Flexible Rate', audience: 'Member Rate', description: null}});
    assert.equal(slideRate(flexible, 'points', true), null);
    assert.deepEqual(slideRate(redemption, 'points', true, 1), {label: 'Redemption', qualifier: 'Member Rate; points', amount: {amount: '141,000', unit: 'Points / Stay', label: 'cash taxes/fees unverified'},
        cancellation: 'Free cancellation before or on Nov 21, 2026', payment: 'points', ref: {mode: 'points', slide: 1, title: 'Redemption', audience: 'Member Rate', description: null}});
});

test('Marriott verify finds a rate by its listed slide: two packages with one title stay apart, a changed slide is no longer listed', () => {
    const slide = (description: string, total: number) => ({clone: false, text: `Package Member Rate ${description} ${total} Total Per Room Select`, title: 'Package', popular: false, description, fee: null, audience: 'Member Rate', price: '100USD Avg / Night', modal: null, policy: null});
    const slides = [slide('Includes parking', 300), slide('Includes breakfast', 330)];
    const [parking, breakfast] = slides.map((value, i) => slideRate(value, 'cash', true, i)!.ref as Parameters<typeof listedSlide>[1]);
    assert.equal(listedSlide(slides, breakfast!), slides[1]);
    assert.equal(listedSlide(slides, parking!), slides[0]);
    assert.equal(listedSlide([slides[1]!, slides[0]!], breakfast!), undefined);
});

// Live 2026-10-21 account page rows (figures replaced).
test('Marriott points: the one balance figure of the "Points Balance" wallet block', () => {
    assert.equal(accountPoints(['Points Balance Expires Dec 31, 2099 12,345'], ['12,345']), '12,345');
    assert.equal(accountPoints([], []), null);
    assert.equal(accountPoints(['Points Balance 12,345'], ['12,345', '120']), null);
});

// Kept from the retired room-offers suite (live 2026-10-20 points slides).
test('a points-mode rate prices only one explicit stay figure in points; a daily destination-fee label is no cash part, points + cash is', () => {
    assert.equal(stayPoints('30 USD daily Destination Fee Member Rate 109,000 Points / Stay'), '109,000');
    assert.equal(stayPoints('Includes 30 USD Destination Fee Member Rate 100,000 Points / Stay'), '100,000');
    assert.equal(stayPoints('Member Rate 45,000 Points / Night 90,000 Points / Stay'), '90,000');
    assert.equal(stayPoints('Member Rate 30,000 Points + 120 USD / Night'), null);
    assert.equal(stayPoints('Member Rate 45,000 Points / Night'), null);
    assert.equal(stayPoints('90,000 Points / Stay 85,000 Points / Stay'), null);
});
test('live 2026-10-20: the room page text a dialog read once captured is never a cancellation dialog', () => {
    const captured = 'Show with taxes and fees $ USD ALMOST SOLD OUT Executive King, Guest room, 1 King, Sofa bed Room Details Rates from 235USD Avg / Night 471 Total Per Room Taxes and all fees included Hide Rates Flexible Rate MOST POPULAR Free cancellation before or on Nov 02, 2026';
    assert.equal(cardText(captured), true);
    const dialog = 'Rate Details Cancellation Policy You may cancel your reservation for no charge until 11:59 PM hotel time on Monday, November 2, 2026.';
    assert.equal(cardText(dialog), false);
    assert.equal(cancellationSentence(dialog), dialog);
});

test('a hotel page over the 20 s step leaves that hotel not read and the others continue; a stopped operation or a refusal stops the run', async () => {
    const live = {op: {check: () => {}}} as never, stopped = {op: {check: () => { throw new ConnectorError('timeout'); }}} as never;
    const hotel = (slow: boolean) => () => slow ? Promise.reject(new ConnectorError('timeout')) : Promise.resolve('read');
    const read: unknown[] = [];
    for (const slow of [false, true, false]) read.push(await unlessSlow(live, hotel(slow)));
    assert.deepEqual(read, ['read', {status: 'not read', reason: timedOutReason(), timedOut: true}, 'read']);
    await assert.rejects(unlessSlow(stopped, hotel(true)), (error: unknown) => error instanceof ConnectorError && error.code === 'timeout');
    await assert.rejects(unlessSlow(live, () => Promise.reject(new HotelError('ACCESS_DENIED'))), {code: 'ACCESS_DENIED'});
});

// Live 2026-10-21 19:29: a requested mode not read must never look like a mode without rates.
test('Marriott level 3 mode notes: a mode not read says why; a mode read without its rates says so', () => {
    const cash = [{payment: 'cash'}] as never[], both = ['cash', 'points'] as const;
    assert.deepEqual(modeNotes([...both], both, new Map(), new Set(both), cash), ['no points rates listed']);
    assert.deepEqual(modeNotes([...both], both, new Map(), new Set(['cash'] as const), cash), ['points not read: the room card did not open its rates in points mode']);
    assert.deepEqual(modeNotes([...both], ['points', 'cash'], new Map([['points', 'the room page did not switch to points (points-mode-unverified)']] as const), new Set(), []),
        ['cash not read: an earlier mode switch on the room page failed', 'points not read: the room page did not switch to points (points-mode-unverified)']);
    assert.deepEqual(modeNotes(['cash'], ['cash'], new Map(), new Set(['cash'] as const), cash), []);
});

test('an expired card step on the room page is not renewed: the cards stay unread and no read follows', async t => {
    t.mock.timers.enable({apis: ['Date'], now: 0});
    let reads = 0;
    // Each read takes the whole 20 s page step and then times out.
    const b = {timing: {hintPollMs: 500}, paceLeft: () => 0, pause: async () => {}, call: async () => { reads++; t.mock.timers.tick(20000); throw new ConnectorError('timeout'); }} as unknown as MarriottBrowser;
    const read = await marriottNamedCards(b, {id: 'room-page'} as never, ['King'], 20000, 'cash');
    assert.equal(reads, 1);
    assert.equal(read.cards.size, 0);
});
