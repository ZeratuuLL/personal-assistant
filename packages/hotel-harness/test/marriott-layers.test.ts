import assert from 'node:assert/strict';
import test from 'node:test';
import {cardsFrom} from '../src/providers/marriott/results-dom.js';
import {marriottDatedLink, marriottSearchPage, overviewOf} from '../src/providers/marriott/layers.js';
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
    const page = {properties: [property('JW Marriott Miami', 'MIAJW', 0.16), property('Brickell Arch, a Luxury Collection Hotel, Miami', 'MIALD', 0.16), property('Hotel Beaux Arts, Autograph Collection', 'MIAAK', 1.1)],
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
