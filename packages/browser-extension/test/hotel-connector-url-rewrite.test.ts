// B4: the reviewed URL transformation table (batch1/url-transformations.md) for same-document
// rewrites of the IHG results and Hilton rooms pages.
import test from 'node:test';
import assert from 'node:assert/strict';
import {equivalentObservedUrls, parseObservedUrl, urlRefusalClass} from '../src/hotel/connector/url-policy.js';
import {routeAllowed} from '../src/hotel/connector/security-registry.js';

const rooms = 'https://www.hilton.com/en/book/reservation/rooms/?ctyhocn=TPAHHHX&arrivalDate=2026-11-04&departureDate=2026-11-06&room1NumAdults=2&displayCurrency=USD';
const results = 'https://www.ihg.com/hotels/us/en/find-hotels/hotel-search?qDest=Tampa%2C%20FL&qCiD=4&qCoD=6&qCiMy=102026&qCoMy=102026&qAdlt=2&qRms=1&qChld=0&qRtP=6CBARC';
const reversed = (href: string) => href.split('?')[0] + '?' + href.split('?')[1]!.split('&').reverse().join('&');
const set = (href: string, key: string, value: string) => { const u = new URL(href); u.searchParams.set(key, value); return u.href; };

test('B4 table: Hilton rooms accepts only reorder and encoding of equal values', () => {
    const r = 'hilton.rooms';
    for (const accepted of [reversed(rooms), rooms.replace('ctyhocn=', 'c%74yhocn='), reversed(rooms.replace('USD', '%55SD'))])
        assert.equal(equivalentObservedUrls(rooms, accepted, r), true, accepted);
    const removed = (key: string) => { const u = new URL(rooms); u.searchParams.delete(key); return u.href; };
    const rejected = [
        // No added key is evidenced: flow=rooms (legacy synthetic example) is refused like any other.
        rooms + '&flow=rooms', reversed(rooms) + '&flow=rooms',
        rooms + '&placeId=x', rooms + '&numRooms=1', rooms + '&qSrt=sBR',
        set(rooms, 'ctyhocn', 'TPADTHF'), set(rooms, 'arrivalDate', '2026-11-05'), set(rooms, 'departureDate', '2026-11-07'), set(rooms, 'room1NumAdults', '1'), set(rooms, 'displayCurrency', 'EUR'),
        ...['ctyhocn', 'arrivalDate', 'departureDate', 'room1NumAdults', 'displayCurrency'].map(removed), rooms + '&ctyhocn=TPAHHHX', rooms + '&room2NumAdults=1',
        rooms.replace('/rooms/', '/rooms/x/'), rooms + '#rooms',
    ];
    for (const bad of rejected) assert.equal(equivalentObservedUrls(rooms, bad, r), false, bad);
    // Construction, fetch and observation stay strict: no unregistered key parses on this route.
    for (const extra of ['&flow=rooms', '&placeId=x']) { assert.equal(routeAllowed(r, rooms + extra), false); assert.equal(parseObservedUrl(r, rooms + extra), null); }
});

test('B4 table: IHG results keep the reviewed presentation rule and (2.7.2) accept added unregistered keys only', () => {
    const r = 'ihg.search', opaque = results + '&x=a&x=b';
    for (const [from, to] of [[results, reversed(results)], [results, results.replace('Tampa%2C%20FL', 'Tampa,+FL')], [results, results + '&setPMCookies=true'], [opaque, reversed(results) + '&setPMCookies=true&x=a&x=b'],
        [results, results + '&qSrt=sBR'], [results, reversed(results) + '&setPMCookies=true&qSrt=sBR'], [opaque, opaque + '&y=1&y=2']])
        assert.equal(equivalentObservedUrls(from!, to!, r), true, to);
    // ihg.rooms shares the IHG rule; other providers' routes keep the strict rule.
    const roomrate = results.replace('hotel-search', 'select-roomrate'), marriott = 'https://www.marriott.com/search/findHotels.mi?destinationAddress.destination=Miami&fromDate=2026-11-23';
    assert.equal(equivalentObservedUrls(roomrate, roomrate + '&qSrt=sBR', 'ihg.rooms'), true);
    assert.equal(equivalentObservedUrls(roomrate, set(roomrate, 'qAdlt', '1') + '&qSrt=sBR', 'ihg.rooms'), false);
    assert.equal(equivalentObservedUrls(rooms, rooms + '&qSrt=sBR', 'hilton.rooms'), false);
    assert.equal(equivalentObservedUrls(marriott, marriott + '&qSrt=sBR', 'marriott.search'), false);
    // Explicit (before, after) pairs: each comparison under test must be false on its own.
    const rejected: [string, string][] = [
        [results, set(results, 'qAdlt', '1') + '&qSrt=sBR'], [results, set(results, 'qCiD', '5') + '&qSrt=sBR'], [results, results.replace('&qChld=0', '') + '&qSrt=sBR'], [results + '&qSrt=sBR', results],
        [results, results.replace('hotel-search', 'select-roomrate') + '&qSrt=sBR'], [results, results.replace('www.ihg.com', 'm.ihg.com') + '&qSrt=sBR'],
        [results, results + '&setPMCookies=false'], [results, results + '&setPMCookies=true&setPMCookies=true'],
        [results, set(results, 'qAdlt', '1')], [results, set(results, 'qDest', 'Miami')], [results, results + '&qDest=Tampa'],
        [opaque, opaque.replace('x=a&x=b', 'x=b&x=a')], [opaque, opaque.replace('x=a', 'x=c')], [opaque, opaque.replace('&x=b', '')], [opaque, opaque + '&x=c'],
        [results, results.replace('hotel-search', 'select-roomrate')], [results, results + '#top'], [results + '&setPMCookies=true', results],
    ];
    for (const [before, after] of rejected) assert.equal(equivalentObservedUrls(before, after, r), false, before + ' -> ' + after);
});

test('B4-labels: the refusal classifier returns one class per refused rewrite, or null', () => {
    const opaque = results + '&x=a&x=b', marriott = 'https://www.marriott.com/search/findHotels.mi?destinationAddress.destination=Miami&fromDate=2026-11-23';
    const cases: [string, string, string, string | null][] = [
        // Accepted by the reviewed recipes: no class.
        [results, reversed(results), 'ihg.search', null], [results, results + '&setPMCookies=true', 'ihg.search', null], [rooms, reversed(rooms), 'hilton.rooms', null],
        [marriott, marriott + '#/2/', 'marriott.search', null],
        // One class per refusal.
        [results, results + '&qSrt=sBR', 'ihg.search', null], [results, set(results, 'qAdlt', '1') + '&qSrt=sBR', 'ihg.search', 'added-key'], [rooms, rooms + '&flow=rooms', 'hilton.rooms', 'added-key'], [results, results + '&setPMCookies=false', 'ihg.search', 'added-key'],
        [results + '&setPMCookies=true', results, 'ihg.search', 'removed-key'], [rooms, rooms.replace('&displayCurrency=USD', ''), 'hilton.rooms', 'removed-key'],
        [results, set(results, 'qAdlt', '1'), 'ihg.search', 'changed-value'], [opaque, opaque.replace('x=a', 'x=c'), 'ihg.search', 'changed-value'], [results, results + '&qRms=1', 'ihg.search', 'changed-value'],
        [opaque, opaque.replace('x=a&x=b', 'x=b&x=a'), 'ihg.search', 'reordered-duplicate'],
        [results, results.replace('hotel-search', 'select-roomrate'), 'ihg.search', 'path'], [rooms, rooms.replace('www.hilton.com', 'm.hilton.com'), 'hilton.rooms', 'origin'],
        [results, results + '#top', 'ihg.search', 'fragment'], [marriott + '#/1/', marriott.replace('Miami', 'Boston') + '#/2/', 'marriott.search', 'changed-value'],
        [results, results + '&bad=%FF', 'ihg.search', 'malformed'],
    ];
    for (const [before, after, route, expected] of cases) assert.equal(urlRefusalClass(before, after, route as never), expected, before + ' -> ' + after);
});
