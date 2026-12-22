import test from 'node:test';
import assert from 'node:assert/strict';
import {parseObservedUrl, equivalentObservedUrls} from '../src/hotel/connector/url-policy.js';
import {routeAllowed} from '../src/hotel/connector/security-registry.js';
import {marriottManagedValues} from '../src/hotel/providers/marriott/query.js';

const query = {destination: 'Miami', checkIn: '2026-11-23', checkOut: '2026-11-25', adults: 2};
const href = 'https://www.marriott.com/search/findHotels.mi?' + new URLSearchParams({'destinationAddress.destination': query.destination, ...marriottManagedValues(query)});
const opaque = '&opaque=a&opaque=b&encoded=hello+there&empty=&odd.name=some%3Dvalue';

// Reviewed provider source d30a7c4: query.ts and results-page.ts accept the
// numbered presentation. Expectations here are independent of those helpers.
test('R2 observed Marriott numbered fragments are presentation only, never part of a constructed URL', () => {
    for (const [before, after] of [['', '#/1/'], ['#/1/', ''], ['#/1/', '#/1/'], ['#/12/', '#/345/'], ['', '#/2/']]) {
        assert.ok(parseObservedUrl('marriott.search', href + before));
        assert.ok(parseObservedUrl('marriott.search', href + after));
        assert.equal(equivalentObservedUrls(href + before, href + after, 'marriott.search'), true);
    }
    assert.equal(routeAllowed('marriott.search', href + '#/1/'), false);
    for (const fragment of ['#/', '#/1', '#/1/x']) {
        assert.equal(parseObservedUrl('marriott.search', href + fragment), null, fragment);
        assert.equal(equivalentObservedUrls(href + fragment, href + fragment, 'marriott.search'), false, fragment);
    }
    for (const bad of [href.replace('findHotels', 'other'), href + '&fromDate=x', href + '&opaque=changed']) {
        assert.equal(equivalentObservedUrls(href, bad + '#/1/', 'marriott.search'), false);
    }
    for (const [route, url] of [['marriott.rooms', 'https://www.marriott.com/reservation/rateListMenu.mi?propertyCode=MIAAA'], ['ihg.search', 'https://www.ihg.com/hotels/us/en/find-hotels/hotel-search'] ] as const) {
        assert.equal(parseObservedUrl(route, url + '#/1/'), null);
    }
});

test('4a equivalence recipes preserve ordered opaque multivalues and accept only reviewed presentations', () => {
    const original = href + opaque;
    const reversed = original.split('?')[0] + '?' + original.split('?')[1]!.split('&').filter(v => !v.startsWith('opaque=')).reverse().concat(['opaque=a', 'opaque=b']).join('&');
    assert.equal(equivalentObservedUrls(original, reversed + '&deviceType=desktop-web&view=list#/0/', 'marriott.search'), true);
    assert.equal(equivalentObservedUrls(original, original.replace('hello+there', 'hello%20there'), 'marriott.search'), true);
    for (const bad of [original.replace('opaque=a&opaque=b', 'opaque=b&opaque=a'), original.replace('some%3Dvalue', 'changed'), original + '&other=a', original.replace('numAdultsPerRoom=2', 'numAdultsPerRoom=1')]) assert.equal(equivalentObservedUrls(original, bad, 'marriott.search'), false);
    const ihg = 'https://www.ihg.com/hotels/us/en/find-hotels/hotel-search?qDest=Miami&x=a&x=b';
    assert.equal(equivalentObservedUrls(ihg, ihg + '&setPMCookies=true', 'ihg.search'), true);
    assert.equal(equivalentObservedUrls(ihg + '&setPMCookies=true', ihg, 'ihg.search'), false);
    for (const bad of ['false', 'true&setPMCookies=true']) assert.equal(equivalentObservedUrls(ihg, ihg + '&setPMCookies=' + bad, 'ihg.search'), false);
});

test('Hilton dated search: its own stay keys and the keys its in-place rewrite adds are allowed; others stay refused', () => {
    const href = 'https://www.hilton.com/en/search/?query=Miami%2C+FL&arrivalDate=2026-11-23&departureDate=2026-11-26&flexibleDates=false&numRooms=1&numAdults=2&numChildren=0';
    assert.equal(routeAllowed('hilton.search', href), true);
    assert.equal(routeAllowed('hilton.search', href + '&placeId=ChIJEcHIDqKw2YgRZU-t3XHylv8&room1ChildAges=&room1AdultAges=&specialRateTokens=&sortBy=DISTANCE'), true);
    for (const bad of [href + '&ctyhocn=MIAHH', href + '&numAdults=3', href.replace('/en/search/', '/en/book/')]) assert.equal(routeAllowed('hilton.search', bad), false);
});
