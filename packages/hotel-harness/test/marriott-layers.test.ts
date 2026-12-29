import assert from 'node:assert/strict';
import test from 'node:test';
import {cardsFrom, hotelPageLink, linkCounts, otherSite, parseCard} from '../src/providers/marriott/results-dom.js';
import {listedSlide, marriottDatedLink, marriottSearchPage, accountPoints, settledPoints, modeNotes, overviewLink, overviewOf, roomCoverage, roomDetails, slideRate, stayPoints} from '../src/providers/marriott/layers.js';
import {nightlyOf} from '../src/providers/marriott/connector-rooms.js';
import {cancellationSentence, cardText} from '../src/providers/marriott/connector-room-modes.js';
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
        {name: 'Hotel Beaux Arts, Autograph Collection', distance: '0.7 mi from destination', price: 'sold out', ref: {code: 'MIAAK', hotel: 'https://www.marriott.com/hotels/travel/miaak-hotel-beaux-arts-autograph-collection'}},
    ]);
    assert.equal(result.coverage, '3 hotels shown of 96 Marriott results; every result within 48.3 km read.');
});

test('a card\'s reviews link gives its hotel page whether relative or absolute; a card without one is counted', () => {
    const page = 'https://www.marriott.com/hotels/travel/miajw-jw-marriott-miami';
    for (const href of ['/en-US/hotels/miajw-jw-marriott-miami/reviews/', 'https://www.marriott.com/en-us/hotels/miajw-jw-marriott-miami/reviews/', '/hotels/miajw-jw-marriott-miami/reviews?x=1#top']) assert.equal(hotelPageLink(href), page, href);
    for (const href of ['https://example.com/en-us/hotels/miajw-jw-marriott-miami/reviews/', '/en-us/hotels/miajw-jw-marriott-miami/overview/', '']) assert.equal(hotelPageLink(href), null, href);
    const noReviews = live.slice(0, 5).filter(row => row.attributes.every(a => a.value !== 'reviews')), odd = live.slice(5, 10).map(row => row.attributes.some(a => a.value === 'reviews') ? {...row, attributes: attrs({href: '/en-US/reviews/', 'data-testid': 'reviews'})} : row);
    const cards = cardsFrom([...noReviews, ...odd, ...live.slice(10)] as never);
    assert.deepEqual(cards.map(card => card.hotel), [null, null, 'https://www.marriott.com/hotels/travel/miaak-hotel-beaux-arts-autograph-collection']);
    assert.deepEqual(linkCounts(cards), {cards: 3, reviews: 2, linked: 1, elsewhere: 0, unmatched: 1});
});

// Live 2026-12-22 (Miami, 2027-03-17 to 19): the two Ritz-Carlton cards of the page name their hotel in a
// title link, not the title button, and link www.ritzcarlton.com; both were dropped as name-missing.
const ritz = (name: string, code: string, slug: string) => {
    const [card, , , ...rates] = rows(name, code, slug, `${name} | 3.1 mi from destination View Details 900USD / Night View Rates`, '900USD / Night');
    const href = `https://www.ritzcarlton.com/en/hotels/${slug}/overview/`;
    return [card!, {tag: 'a', text: name, attributes: attrs({'aria-label': name, href, class: 't-subtitle-xl card-title-xl-to-m title-container analytics-click custom_click_track'})},
        {tag: 'a', text: '4.6 (812 reviews)', attributes: attrs({href, 'data-testid': 'reviews'})}, ...rates];
};
test('a card naming its hotel in a title link is listed under its own name, marked as having its hotel page on another website', () => {
    const grove = ritz('The Ritz-Carlton Coconut Grove, Miami', 'MIARZ', 'miarz-the-ritz-carlton-coconut-grove-miami'), south = ritz('The Ritz-Carlton, South Beach', 'MIASB', 'miasb-the-ritz-carlton-south-beach');
    const cards = cardsFrom([...live.slice(0, 5), ...grove, ...live.slice(5, 10), ...south] as never);
    assert.deepEqual(cards.map(card => { const parsed = parseCard(card); return typeof parsed === 'string' ? parsed : [parsed.name, parsed.propertyCode, parsed.amount]; }), [
        ['JW Marriott Miami', 'MIAJW', 237], ['The Ritz-Carlton Coconut Grove, Miami', 'MIARZ', 900],
        ['Brickell Arch, a Luxury Collection Hotel, Miami', 'MIALD', 260], ['The Ritz-Carlton, South Beach', 'MIASB', 900]]);
    assert.deepEqual(linkCounts(cards), {cards: 4, reviews: 4, linked: 2, elsewhere: 2, unmatched: 0});
    // A card without any name element stays unnamed: it never takes a neighbour's name.
    assert.equal(parseCard(cardsFrom([...live.slice(0, 5), ...grove.filter((_, i) => i !== 1), ...south] as never)[1]!), 'name-missing');
    const page = {pagination: {from: 1, to: 1, total: 1}, candidateCount: 1, coverage: {catalog: {hotels: 1, stopReason: 'completed'}, maxDistanceKm: 48},
        properties: [{name: 'The Ritz-Carlton, South Beach', amount: 900, reference: null, propertyCode: 'MIASB', distanceKm: 5, sourcePage: 1}]} as unknown as MarriottPublicPricePage;
    const hotel = marriottSearchPage(page, new Map([['MIASB', cards[3]!]])).hotels[0]!;
    // Its details read only its www.marriott.com room page (marriott-ritz-rooms.test.ts).
    assert.deepEqual(hotel.ref, {code: 'MIASB', hotel: null, elsewhere: true});
});
// Live real-par7 (2027-04-07 to 09): both Ritz-Carlton cards linked their hotel page over http (title and
// reviews links alike); none was marked elsewhere and both details failed for want of a hotel page link.
test('a card linking another website over http is marked elsewhere; a www.marriott.com link never is', () => {
    const http = (slug: string) => `http://www.ritzcarlton.com/en/hotels/${slug}/overview/`;
    const grove = ritz('The Ritz-Carlton Coconut Grove, Miami', 'MIARZ', 'miarz-the-ritz-carlton-coconut-grove-miami'), south = ritz('The Ritz-Carlton, South Beach', 'MIASB', 'miasb-the-ritz-carlton-south-beach');
    const overHttp = (card: typeof grove, slug: string) => card.map(row => row.attributes.some(a => a.name === 'href' && a.value.includes('ritzcarlton.com'))
        ? {...row, attributes: row.attributes.map(a => a.name === 'href' ? {...a, value: http(slug)} : a)} : row);
    const cards = cardsFrom([...live.slice(0, 5), ...overHttp(grove, 'miarz-the-ritz-carlton-coconut-grove-miami'), ...overHttp(south, 'miasb-the-ritz-carlton-south-beach')] as never);
    assert.deepEqual(cards.map(card => [card.hotel, card.elsewhere]), [['https://www.marriott.com/hotels/travel/miajw-jw-marriott-miami', undefined], [null, true], [null, true]]);
    assert.deepEqual(linkCounts(cards), {cards: 3, reviews: 3, linked: 1, elsewhere: 2, unmatched: 0});
    for (const href of [http('miarz-the-ritz-carlton-coconut-grove-miami'), http('miasb-the-ritz-carlton-south-beach'), 'https://www.ritzcarlton.com/en/hotels/miasb-the-ritz-carlton-south-beach/overview/']) assert.equal(otherSite(href), true, href);
    for (const href of ['http://www.marriott.com/en-us/hotels/miajw-jw-marriott-miami/reviews/', 'https://www.marriott.com/en-us/hotels/miajw-jw-marriott-miami/reviews/', '/en-US/hotels/miajw-jw-marriott-miami/reviews/', 'javascript:void(0)', '']) assert.equal(otherSite(href), false, href);
});
test('the room page\'s hotel link: the one travel slug shown, else the one of the hotel\'s code, else none', () => {
    const jw = '/hotels/travel/miajw-jw-marriott-miami', other = 'https://www.marriott.com/hotels/travel/miald-brickell-arch-a-luxury-collection-hotel-miami';
    assert.deepEqual(overviewLink([jw, jw + '/'], 'MIAJW'), {link: 'https://www.marriott.com/hotels/travel/miajw-jw-marriott-miami', found: 1});
    assert.deepEqual(overviewLink([other, 'https://www.marriott.com/en-us/hotels/travel/miajw-jw-marriott-miami'], 'MIAJW'), {link: 'https://www.marriott.com/hotels/travel/miajw-jw-marriott-miami', found: 2});
    assert.deepEqual(overviewLink([other, '/hotels/travel/miaxx-another'], 'MIAJW'), {link: null, found: 2});
    assert.deepEqual(overviewLink(['https://example.com/hotels/travel/miajw-jw-marriott-miami'], 'MIAJW'), {link: null, found: 0});
});

// Live 2026-12-22 (JW Marriott Miami): another source's sign-in tab covered the room page; 12 of its 14 cards
// stayed empty and the note said they could not be read as room types.
test('room types missing from a page read behind another tab are said to be not drawn, otherwise not readable', () => {
    const covered = '2 of the 14 room types on the room page are listed. The page\'s tab was behind another tab while it was read, so the others were not drawn. Ask for the hotel\'s details again with a fresh read for the full list.';
    for (const samples of [['hidden', 'hidden'], ['visible', 'hidden'], ['hidden', 'visible']]) assert.equal(roomCoverage(2, 14, samples), covered, samples.join());
    for (const samples of [['visible', 'visible'], ['unknown', 'unknown']]) assert.equal(roomCoverage(2, 14, samples), '2 of the 14 room types on the room page are listed; the others could not be read as room types, so they are not listed.', samples.join());
    assert.equal(roomCoverage(14, 14, ['hidden', 'hidden']), undefined);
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

// Live 2026-12-28 (Seattle, one night): no average and no total; two nights of the same rate show both.
test('Marriott level 3 one-night cash rates: the nightly price the slide shows, never a total', () => {
    const policy = 'Free cancellation before 05:59 PM hotel time on Sun, 17 Jan, 2027';
    const slide = (price: string) => { const text = `Flexible Rate MOST POPULAR ${policy} Taxes and all fees included Member Rate ${price} Select`; return {clone: false, text, title: 'Flexible Rate', popular: true, description: null, fee: null, audience: 'Member Rate', price: nightlyOf(text), modal: null, policy}; };
    assert.deepEqual(slideRate(slide('264USD / Night'), 'cash', true)?.amount, {amount: '264', unit: 'USD / Night', taxes: 'taxes and fees included ("Show with taxes and fees" on)', label: 'as listed'});
    assert.deepEqual(slideRate(slide('264USD / Night'), 'cash', false)?.amount, {amount: '264', unit: 'USD / Night', taxes: 'taxes and fees not shown', label: 'as listed'});
    assert.deepEqual(slideRate(slide('235USD Avg / Night 471 Total Per Room'), 'cash', true)?.amount, {amount: '471', unit: 'Total Per Room (235USD Avg / Night)', taxes: 'taxes and fees included ("Show with taxes and fees" on)', label: 'complete total verified'});
    // An average without its total stays unread.
    assert.equal(slideRate(slide('235USD Avg / Night'), 'cash', true), null);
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
    assert.deepEqual(accountPoints(['Points Balance Expires Dec 31, 2099 12,345'], ['12,345']), {figure: '12,345', expires: true});
    assert.equal(accountPoints([], []), null);
    assert.equal(accountPoints(['Points Balance 12,345'], ['12,345', '120']), null);
    assert.deepEqual(accountPoints(['Points Balance 0'], ['0']), {figure: '0', expires: false});
});

// Live 2026-12-24: the figure counts up from 0 while drawn; only a figure that has stopped changing is read.
test('Marriott points: a balance only once the agreeing reads span 1.5 s', () => {
    const reads = (figures: string[], expires = true) => figures.map((figure, i) => ({at: i * 500, read: {figure, expires}}));
    const counting = ['0', '700', '1,900', '2,500', '2,500', '2,500'];
    assert.equal(settledPoints(reads(counting)), null);
    assert.equal(settledPoints(reads([...counting, '2,500'])), '2,500');
    assert.equal(settledPoints(reads(['0', '300', '900', '1,400', '2,100', '2,600', '3,000'])), null);
    // A settled 0 beside an expiry date is a count that never ran; a 0 alone is a balance.
    assert.equal(settledPoints(reads(['0', '0', '0', '0'])), null);
    assert.equal(settledPoints(reads(['0', '0', '0', '0'], false)), '0');
    assert.equal(settledPoints([]), null);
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

// Live 2026-10-21 19:29: a requested mode not read must never look like a mode without rates.
test('Marriott level 3 mode notes: a mode not read says why; a mode read without its rates says so', () => {
    const cash = [{payment: 'cash'}] as never[], both = ['cash', 'points'] as const;
    assert.deepEqual(modeNotes([...both], both, new Map(), new Set(both), cash), ['no points rates listed']);
    assert.deepEqual(modeNotes([...both], both, new Map(), new Set(['cash'] as const), cash), ['points not read: the room card did not open its rates in points mode']);
    assert.deepEqual(modeNotes([...both], ['points', 'cash'], new Map([['points', 'the room page did not switch to points (points-mode-unverified)']] as const), new Set(), []),
        ['cash not read: an earlier mode switch on the room page failed', 'points not read: the room page did not switch to points (points-mode-unverified)']);
    assert.deepEqual(modeNotes(['cash'], ['cash'], new Map(), new Set(['cash'] as const), cash), []);
    // Live 2026-12-28: 7 cash slides without a readable price were printed as "no cash rates listed".
    assert.deepEqual(modeNotes(['cash'], ['cash'], new Map(), new Set(['cash'] as const), [], new Set(), 7), ['7 cash rates not read: the room card shows them, but their prices could not be read']);
});
