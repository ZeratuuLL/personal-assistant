import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
import {fixtureDeclarations} from './fixtures/hotel-provider-compatibility.js';
import {primitiveFixture, salt} from './fixtures/hotel-primitives.js';
import {serializeHotelPage} from './fixtures/hotel-page.js';
import {ihgOfferInput} from './fixtures/hotel-connector-wire.js';
import {endpoints, routeAllowed} from '../src/hotel/connector/security-registry.js';
import {readDocuments, readDocumentPolicies} from '../src/hotel/connector/graphql-registry.js';
import {validateReadDocument} from '../src/hotel/connector/graphql-policy.js';
import {marriottManagedValues, marriottPublicPriceUrlsEquivalent} from '../src/hotel/providers/marriott/query.js';

const legacy = fixtureDeclarations(new URL('./marriott-distance-catalog.test.ts', import.meta.url), ['query', 'href', 'header', 'pageChrome', 'property'], {marriottManagedValues});
// Curated reviewed e50a232 fixture: same nested public range, no invented class.
const nestedRange = '<div><div><div><span>1 - 3 of 3</span> <span>Results</span></div></div></div>';
const cards = () => legacy.property('TPARW', 'Courtyard Clearwater', '12.5', 105) + legacy.property('TPAAB', 'Residence Inn Tampa', '15', 95) + legacy.property('TPAXX', 'Clearwater Hotel', '18', 90);
const html = (range = '<span>1 - 3 of 3 Results</span>') => legacy.header + legacy.pageChrome.replace('<span>1 - 3 of 3 Results</span>', range) + cards();
const rejectCode = (promise: Promise<unknown>, code: string) => assert.rejects(promise, (e: any) => e.code === code);

// Provider fixtures are replayed through serialized connector primitives.
test('N3b Hilton catalog documents retain old and reviewed dual-unit alias evidence', async t => {
    const source = readFileSync(new URL('../src/hotel/providers/hilton/search-page.ts', import.meta.url), 'utf8');
    const ast = ts.createSourceFile('provider.ts', source, ts.ScriptTarget.Latest, true);
    const native: string[] = [];
    const visit = (node: ts.Node) => { if (ts.isStringLiteral(node) && node.text.startsWith('query geocode_hotelSummaryOptions')) native.push(node.text); ts.forEachChild(node, visit); };
    visit(ast); assert.equal(native.length, 1);
    const reviewed = readDocuments['hilton.catalog'];
    assert.match(reviewed, /hotelSummaryOptions\(distanceUnit: mi, sortBy: distance\)/);
    assert.match(reviewed, /kmList: hotelSummaryOptions\(distanceUnit: km, sortBy: distance\) \{ hotelList: hotels\(first: 150\) \{ ctyhocn distance \}/);
    for (const query of [...native, reviewed]) assert.ok(validateReadDocument(query, readDocumentPolicies('hilton.catalog')));
    const mixed = native[0]!.replace('ctyhocnList: hotelSummaryOptions(distanceUnit: $distanceUnit', 'ctyhocnList: hotelSummaryOptions(distanceUnit: km');
    assert.equal(validateReadDocument(mixed, readDocumentPolicies('hilton.catalog')), null, 'never combine signatures from separate reviewed documents');
    for (const query of [reviewed.replace('distanceUnit: km', 'distanceUnit: meters'), reviewed.replace('first: 150', 'first: 151'), reviewed.replace('ctyhocn distance }', 'ctyhocn private: guestId }'), reviewed.replace('query ', 'mutation '), reviewed.replace('ctyhocn distance }', 'ctyhocn __typename }')]) assert.equal(validateReadDocument(query, readDocumentPolicies('hilton.catalog')), null);
    const f = primitiveFixture({provider: 'hilton', href: 'https://www.hilton.com/en/search/?query=Miami', html: ''}); t.after(f.close); const document = await f.pin();
    f.win.eval(`window.__ENV={APP_NAME:'dx_shop_search_app',BROWSER_DX_GQL_URI:'/graphql/customer',APP_VER:'1',DX_GRAPHQL_CLIENT_URI:'/graphql/customer'};`);
    f.win.document.cookie = 'webGuestMetadata=' + encodeURIComponent(JSON.stringify({guestId: '123456789123', webGuestTokenType: 'user', userRealm: 'guest'}));
    f.win.fetch = async (_url, init) => {
        assert.equal(JSON.parse(String(init?.body)).query, reviewed); assert.equal(init?.redirect, 'error');
        return new Response(JSON.stringify({data: {geocode: {hotelSummaryOptions: {hotels: [{ctyhocn: 'LION-HF', distance: 2.5}]}, kmList: {hotelList: [{ctyhocn: 'LION-HF', distance: 4.02336}]}}, private: 'private-canary'}}), {headers: {'content-type': 'application/json'}});
    };
    const value = await f.execute('fetch.read', {document, endpoint: 'hilton.catalog', input: {address: 'Miami', language: 'en', placeId: null, queryLimit: 150}, query: reviewed, salt});
    assert.equal(value.complete, true);
    const distances = value.public.filter((cell: any) => cell.path.at(-1) === 'distance');
    assert.deepEqual(distances.map((cell: any) => [cell.responsePath.join('.'), cell.value]), [['data.geocode.hotelSummaryOptions.hotels.0.distance', 2.5], ['data.geocode.kmList.hotelList.0.distance', 4.02336]]);
    assert.doesNotMatch(JSON.stringify(value), /123456789123|private-canary/);
});

test('N3b Hilton native code grammar applies only to the three pricing inputs', () => {
    const input = {arrivalDate: '2026-11-23', departureDate: '2026-11-26', language: 'en'};
    for (const id of ['hilton.availability', 'hilton.rooms', 'hilton.payment'] as const) {
        for (const ctyhocn of ['MIABVHX', 'LION-HF', 'CTAC-DT', 'ABCDE', 'A1234567890B']) assert.equal(endpoints[id].input.check({...input, ctyhocn}), true, id + ' ' + ctyhocn);
        for (const ctyhocn of ['lion-hf', '-IONHF', 'LIONH-', 'LI-H', 'A12345678901B', 'LION_HF', 'LION/HF']) assert.equal(endpoints[id].input.check({...input, ctyhocn}), false, id + ' ' + ctyhocn);
    }
    assert.equal(endpoints['ihg.offers'].input.check({...ihgOfferInput, hotelMnemonics: ['LION-HF']}), false);
});

const ihgInputs = {
    'ihg.destinations': {destination: 'Miami, FL, USA', chainCode: '6c'},
    'ihg.redirect': {path: 'hotelsearchresults', destination: 'Miami, Florida, United States', localeCode: 'en', regionCode: 'us', brandCode: '6c', checkInDate: '23', checkInMonthYear: '102026', checkOutDate: '26', checkOutMonthYear: '102026', numberOfAdults: '2', numberOfChildren: '0', numberOfRooms: '1', rateCode: '6CBARC', qRtP: '6CBARC', corporateNumber: '', _pmid: '', radius: '30', brands: '', sortOrder: ''},
    'ihg.catalog': {detailsInput: {rebrandStartDate: '2026-11-23', geoLocationDistance: {distanceType: 'STRAIGHT_LINE', distanceUnit: 'MI'}, size: 120, sortBy: 'DISTANCE'}},
    'ihg.offers': ihgOfferInput,
};
for (const endpoint of Object.keys(ihgInputs) as (keyof typeof ihgInputs)[]) test('N3b IHG native us/en dispatch and credential mode: ' + endpoint, async t => {
    const f = primitiveFixture({provider: 'ihg', href: 'https://www.ihg.com/hotels/us/en/reservation', html: ''}); t.after(f.close); const document = await f.pin();
    f.win.eval(`window.APIGEE_ENDPOINT='https://apis.ihg.com/'; window.APIGEE_APIKEY_VALUE='private-canary'; window.IHG_Page={Data:{brand:'6c',language:'en',country:'us',locale:'us/en'}};`);
    let calls = 0;
    f.win.fetch = async (raw, init) => {
        calls++; const url = new URL(String(raw));
        assert.equal(url.origin, 'https://apis.ihg.com'); assert.equal(url.pathname, endpoints[endpoint].path);
        assert.equal(init?.credentials, endpoint === 'ihg.destinations' || endpoint === 'ihg.redirect' ? 'omit' : 'include'); assert.equal(init?.redirect, 'error');
        if (endpoint === 'ihg.redirect') { assert.equal(url.searchParams.get('localeCode'), 'en'); assert.equal(url.searchParams.get('regionCode'), 'us'); }
        const headers = new Headers(init?.headers); assert.equal(headers.get('x-ihg-api-key'), 'private-canary');
        assert.equal(headers.get('ihg-language'), endpoint === 'ihg.catalog' ? 'en-US' : null);
        return new Response('{}', {headers: {'content-type': 'application/json'}});
    };
    const value = await f.execute('fetch.read', {document, endpoint, input: ihgInputs[endpoint], salt});
    assert.equal(calls, 1); assert.doesNotMatch(JSON.stringify(value), /private-canary/);
    if (endpoint === 'ihg.redirect') await rejectCode(f.execute('fetch.read', {document, endpoint, input: {...ihgInputs[endpoint], localeCode: 'us/en'}, salt}), 'unauthorized-endpoint');
    for (const locale of ['us/en/extra', 'us//en', '../en', 'gb/en']) {
        (f.win as any).IHG_Page.Data.locale = locale;
        await rejectCode(f.execute('fetch.read', {document, endpoint, input: ihgInputs[endpoint], salt}), 'unauthorized-endpoint');
    }
    assert.equal(calls, 1);
    (f.win as any).IHG_Page.Data.locale = 'us/en';
    f.win.fetch = async () => new Response(null, {status: 302, headers: {location: 'https://apis.ihg.com/other'}});
    await rejectCode(f.execute('fetch.read', {document, endpoint, input: ihgInputs[endpoint], salt}), 'redirect-refused');
});

for (const range of ['<span>1 - 3 of 3 Results</span>', nestedRange]) test('N3b Marriott native echo, range and nested metadata fixture: ' + (range === nestedRange ? 'reviewed nested range' : 'legacy span'), async t => {
    const f = primitiveFixture({href: legacy.href + '#/0/', html: html(range)}); t.after(f.close); const document = await f.pin();
    const echoes = await f.execute('document.extract', {document, authority: 'marriott.query-echo', selectors: ['input', 'button'], fields: ['echo']});
    assert.deepEqual(echoes.rows.map((row: any) => row.echo.value), ['Clearwater, Florida, USA', 'CHECK INWed, Nov 4', 'CHECK OUTThu, Nov 5', '1 Room, 2 Guests']);
    const result = await f.execute('document.extract', {document, authority: 'marriott.catalog', selectors: ['.property-card'], fields: ['text', 'node'], structured: 'marriott.property'});
    assert.equal(result.complete, true); assert.equal(result.rows.length, 3);
    assert.deepEqual(result.rows.map((row: any) => row.structured.cells.find((cell: any) => cell.path[0] === 'marshacode').value), ['TPARW', 'TPAAB', 'TPAXX']);
    assert.ok(result.rows.every((row: any) => row.structured.facts.every((fact: any) => ['true', 'equal'].includes(fact.value))));
    const details = await f.execute('document.extract', {document, authority: 'marriott.catalog', selectors: ['.details-container.standard'], fields: ['attributes'], structured: 'marriott.property'});
    assert.equal(details.rows.length, 3); assert.ok(details.rows.every((row: any) => row.structured.cells.length === 5));
    const summary = await f.execute('document.extract', {document, authority: 'marriott.catalog', selectors: ['span', 'div', 'button'], fields: ['text']});
    assert.ok(summary.rows.some((row: any) => row.text === '1 - 3 of 3 Results')); assert.ok(summary.rows.some((row: any) => row.text === 'Distance'));
});

test('N3b Marriott native readonly input-name date and guest echoes', async t => {
    const current = fixtureDeclarations(new URL('./marriott-public-price-page.test.ts', import.meta.url), ['q', 'currentDestination', 'currentHeader']);
    const href = 'https://www.marriott.com/search/findHotels.mi?' + new URLSearchParams({...marriottManagedValues(current.q), 'destinationAddress.destination': current.q.destination});
    const f = primitiveFixture({href, html: current.currentHeader() + legacy.pageChrome + cards()}); t.after(f.close); const document = await f.pin();
    assert.equal((await f.execute('document.extract', {document, authority: 'marriott.query-echo', selectors: ['input'], fields: ['echo']})).rows.length, 3);
    assert.equal((await f.execute('document.extract', {document, authority: 'marriott.catalog', selectors: ['.property-card'], fields: ['text']})).rows.length, 3);
});

test('N3b Marriott new structures retain private exclusions, query disagreement and metadata identity refusal', async t => {
    for (const mutate of [
        (w: any) => { w.document.querySelector('.property-card').classList.add('account'); },
        (w: any) => { w.document.querySelector('.details-container').setAttribute('data-marsha', 'OTHER'); },
        (w: any) => { w.document.querySelector('.property-card').setAttribute('data-marsha', 'OTHER'); },
        (w: any) => { const el = w.document.querySelector('.details-container'); const data = JSON.parse(el.getAttribute('data-property')); data.token = 'private-canary'; el.setAttribute('data-property', JSON.stringify(data)); },
        (w: any) => { w.document.querySelector('.details-container').innerHTML += '<input type="password" value="private-canary">'; },
    ]) {
        const f = primitiveFixture({href: legacy.href, html: html()}); t.after(f.close); const document = await f.pin(); mutate(f.win);
        const rows = await f.execute('document.extract', {document, authority: 'marriott.catalog', selectors: ['.property-card'], fields: ['text'], structured: 'marriott.property'});
        assert.equal(rows.rows.length, 2); assert.doesNotMatch(JSON.stringify(rows), /private-canary/);
    }
    const duplicate = primitiveFixture({href: legacy.href, html: html()}); t.after(duplicate.close); const duplicateDocument = await duplicate.pin();
    const details = duplicate.win.document.querySelector('.details-container')!; details.parentElement!.appendChild(details.cloneNode(true));
    await rejectCode(duplicate.execute('document.extract', {document: duplicateDocument, authority: 'marriott.catalog', selectors: ['.details-container.standard'], fields: ['attributes'], structured: 'marriott.property'}), 'unauthorized-projection');
    for (const bad of [html().replace('CHECK OUTThu, Nov 5', 'CHECK OUTFri, Nov 6'), html(nestedRange + nestedRange), html(nestedRange.replace('<div>', '<div aria-label="1 - 2 of 3 Results">')), html().replace('Sort by options: Distance dropdown', 'unregistered sort')]) {
        const f = primitiveFixture({href: legacy.href, html: bad}); t.after(f.close); const document = await f.pin();
        assert.equal((await f.execute('document.extract', {document, authority: 'marriott.catalog', selectors: ['.property-card'], fields: ['text']})).rows.length, 0);
    }
    for (const suffix of ['#/1/', '#/0', '#fragment', '#/%30/', '#/0/?x=1']) assert.equal(routeAllowed('marriott.search', legacy.href + suffix), false);
    assert.equal(routeAllowed('marriott.rooms', 'https://www.marriott.com/reservation/rateListMenu.mi?propertyCode=MIAAA#/0/'), false);
});

test('N3b clause 4a: valid legacy Marriott opaque multivalue evidence stays browser private', async t => {
    // Exact direct-r10 corpus is valid page evidence, not only a helper URL.
    const href = legacy.href + '&opaque=a&opaque=b&encoded=hello+there';
    const f = primitiveFixture({href, html: html()}); t.after(f.close);
    Object.defineProperty(f.win.document, 'readyState', {value: 'complete'});
    const read = f.win.eval('(' + serializeHotelPage(new URL('../src/hotel/providers/marriott/results-page.ts', import.meta.url), 'marriottPublicPricePage') + ')') as (...args: any[]) => any;
    const result = read(href, legacy.query, legacy.query.destination, 48.28032, null, null, 'snapshot', false);
    assert.equal(result.status, 'ready'); assert.equal(result.properties.length, 3);
    assert.equal(marriottPublicPriceUrlsEquivalent(href, href + '&view=list#/0/'), true);
    assert.equal(routeAllowed('marriott.search', href), false);
    const document = await f.pin();
    const observed = await f.execute('url.observe', {document, source: 'current-document'});
    assert.doesNotMatch(JSON.stringify(observed), /opaque|encoded|hello/);
    assert.equal((await f.execute('document.extract', {document, authority: 'marriott.catalog', selectors: ['.property-card'], fields: ['text']})).rows.length, 3);
});
