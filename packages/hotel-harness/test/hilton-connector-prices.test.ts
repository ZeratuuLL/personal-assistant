import assert from 'node:assert/strict';
import test from 'node:test';
import {validHiltonNativePriceInput, validHiltonNativePriceResult, type HiltonNativePriceInput} from '../../browser-extension/src/hotel/providers/hilton/protocol.js';
import {hilton} from '../../browser-extension/src/hotel/connector/registry/hilton.js';
import {hiltonConnectorPrices} from '../src/providers/hilton/connector-pricing.js';
import {hiltonReadDocuments} from '../src/providers/hilton/requests.js';
import {FixtureOperation, guest, json, member, plan, policy, privateValue, salt, type Scenario, type SentRequest} from './fixtures/hilton-connector.js';

// Ports of E/test/hotel-native-prices.test.ts onto the engine: the same source-shaped
// responses, now served to the registered fetch.read primitives.
const input: HiltonNativePriceInput = {ctyhocn: 'MIABVHX', checkIn: '2026-11-23', checkOut: '2026-11-26', occupancy: [{adults: 1, childAges: []}], currency: 'USD', payments: ['cash', 'points', 'cash_points']};
const copy = <T>(v: T): T => JSON.parse(JSON.stringify(v));
type Options = Scenario & {input?: HiltonNativePriceInput};
async function invoke(options: Options = {}) {
    const requested = options.input ?? input;
    const op = new FixtureOperation({currency: requested.currency, ...options});
    try {
        const page = await op.call('tab.create', {route: 'hilton.rooms', href: `https://www.hilton.com/en/book/reservation/rooms/?ctyhocn=${requested.ctyhocn}`, intentId: 'f'.repeat(32)});
        const result = await hiltonConnectorPrices(op, page.document as any, salt, requested);
        assert.equal(validHiltonNativePriceResult(result, validHiltonNativePriceInput(requested) ? requested : undefined), true, JSON.stringify(result));
        assert.doesNotMatch(JSON.stringify(result), new RegExp([guest, member, privateValue].join('|')));
        return {result, requests: op.requests, op};
    } finally { op.close(); }
}
const original = (r: SentRequest) => r.url.searchParams.get('originalOpName');
const isMixed = (r: SentRequest) => original(r) === 'getShopPaymentOptions' && r.variables.selectedRoomRateCodes.some((s: any) => s.pamIncrementIndex !== null);
const payment = (change: (p: any) => void) => (body: any, r: SentRequest) => { if (original(r) === 'getShopPaymentOptions') change(body.data.hotel.shopPaymentOptions); };

test('all native strategies are quoted through the registered fetch.read endpoints', async () => {
    const {result, requests} = await invoke();
    assert.equal(result.status, 'partial');
    assert.equal(result.phase, 'completed');
    assert.equal(requests.length, 8);
    assert.equal(result.quotes.length, 4);
    assert.deepEqual(result.quotes.map(q => [q.strategy, q.cash.totalMinor, q.points]), [['cash-refundable', 66000, 0], ['cash-nonrefundable', 59400, 0], ['points', 0, 30000], ['cash_points', 11000, 15000]]);
    assert.ok(result.quotes.every(q => q.scope === 'all_rooms_stay' && q.cash.mandatoryFees === 'unverified'));
    assert.equal(result.cacheOrigin, 'ephemeral');
});
test('both cash strategies share one availability and room-rates read; each sends its own payment read', async () => {
    const {result, requests} = await invoke({input: {...input, payments: ['cash']}});
    assert.deepEqual(requests.map(r => [original(r), r.variables.selectedRoomRateCodes?.[0]?.ratePlanCode ?? null]), [['getShopAvail', null], ['getRoomRates', null], ['getShopPaymentOptions', 'FLEX'], ['getShopPaymentOptions', 'ADV']]);
    assert.deepEqual(result.quotes.map(q => q.strategy), ['cash-refundable', 'cash-nonrefundable']);
});
test('every pricing read sends the harness-owned document, which the installed registry accepts unchanged', async () => {
    const {requests} = await invoke();
    const documents: Record<string, string> = {getShopAvail: hiltonReadDocuments['hilton.availability'], getRoomRates: hiltonReadDocuments['hilton.rooms'], getShopPaymentOptions: hiltonReadDocuments['hilton.payment']};
    for (const r of requests) assert.equal(r.query, documents[original(r)!]);
    for (const [id, document] of Object.entries(hiltonReadDocuments)) assert.equal(document, hilton.readDocuments[id as keyof typeof hilton.readDocuments], id);
});
test('connector-built requests keep the native shape; guest and cache ids are bound by the connector', async () => {
    const {requests} = await invoke();
    for (const r of requests) {
        assert.equal(r.url.origin + r.url.pathname, 'https://www.hilton.com/graphql/customer');
        assert.deepEqual([...r.url.searchParams.keys()], ['appName', 'appVersion', 'operationName', 'originalOpName', 'bl', 'ctyhocn']);
        assert.equal(r.url.searchParams.get('appName'), 'dx-res-ui');
        assert.equal(r.init.method, 'POST');
        assert.equal(r.init.redirect, 'error');
        assert.equal(r.variables.guestId, guest);
        assert.match(r.variables.cacheId, /^[A-Za-z0-9-]{1,128}$/);
        assert.equal(r.variables.arrivalDate, input.checkIn);
        assert.equal(r.variables.numRooms, 1);
        assert.deepEqual(Object.keys(r.variables.specialRates), ['hhonors']);
        if (original(r) === 'getShopPaymentOptions') { assert.equal(r.variables.isAddOnsQtySelectorEnabled, false); assert.equal(r.variables.displayInCurrencyCode, 'USD'); assert.ok(!Object.hasOwn(r.variables, 'numChildren')); }
    }
    assert.equal(new Set(requests.map(r => r.variables.cacheId)).size, 1);
    const mixed = requests.at(-1)!;
    assert.equal(mixed.variables.selectedRoomRateCodes[0].pamIncrementIndex, 1);
    assert.equal(mixed.variables.selectedRoomRateCodes[0].ratePlanCode, 'AWARD');
});
test('an existing page cache id is reused and reported', async () => {
    const {result, requests} = await invoke({cacheId: 'native-cache-01', input: {...input, payments: ['cash']}});
    assert.equal(result.cacheOrigin, 'existing');
    assert.ok(requests.every(r => r.variables.cacheId === 'native-cache-01'));
});
test('mixed-only and cash-plus-mixed keep the internal pure award quote private', async () => {
    for (const payments of [['cash_points'], ['cash', 'cash_points']] as HiltonNativePriceInput['payments'][]) {
        const {result} = await invoke({input: {...input, payments}});
        assert.ok(result.quotes.every(q => payments.includes(q.payment)));
        assert.ok(!result.coverage.some(c => c.strategy === 'points'));
        assert.equal(result.quotes.at(-1)!.mixed!.splitCoverage, 'one-of-multiple');
    }
});
test('request tuple, currency and full-stay mismatches never yield quotes', async () => {
    const mutations = [(t: any) => { t.roomRates = []; }, (t: any) => { t.roomRates[0].ratePlanCode = 'WRONG'; }, (t: any) => { t.roomRates[0].roomType.roomTypeCode = 'WRONG'; }, (t: any) => { t.roomRates[0].roomType.roomOccupancy = 0; }, (t: any) => { t.currencyCode = 'EUR'; }, (t: any) => { t.totalAmountAfterTax = 44; }, (t: any) => { delete t.totalAmountAfterTaxInMinorUnits; }, (t: any) => { t.totalCostPoints = null; }, (t: any) => { t.totalAddOnsAmount = 1; }];
    for (const mutate of mutations) {
        const {result} = await invoke({input: {...input, payments: ['points']}, mutate: payment(p => mutate(p.totals))});
        assert.equal(result.quotes.length, 0);
        assert.equal(result.coverage[0]!.status, 'unverified');
    }
});
test('service-charge inclusion is exported only from an explicit true rate-plan flag', async () => {
    const run = (flag: unknown) => invoke({input: {...input, payments: ['points']}, mutate: payment(p => { p.totals.totalServiceCharges = 117; if (flag !== undefined) p.totals.roomRates[0].ratePlan.serviceChargesAndTaxesIncluded = flag; })});
    for (const flag of [undefined, null, false, 'true', 1]) {
        const {result} = await run(flag);
        assert.equal(result.quotes[0]!.cash.serviceCharges, 117);
        assert.equal(Object.hasOwn(result.quotes[0]!.cash, 'serviceChargesIncluded'), false);
    }
    const {result} = await run(true);
    assert.equal(result.quotes[0]!.cash.serviceChargesIncluded, 'included');
});
test('missing PAM increments remain separate from a valid pure award', async () => {
    const {result, requests} = await invoke({input: {...input, payments: ['points', 'cash_points']}, mutate: payment(p => { delete p.totals.roomRates[0].pamEligibleRoomRate; })});
    assert.equal(requests.length, 3);
    assert.equal(result.quotes.length, 1);
    assert.equal(result.quotes[0]!.payment, 'points');
    assert.equal(result.coverage[1]!.status, 'unverified');
});
test('Honors child cannot inherit the parent refundable classification', async () => {
    const {result} = await invoke({input: {...input, payments: ['cash']}, mutate(body, r) {
        if (original(r) === 'getRoomRates') body.data.hotel.shopAvail.roomTypes[0].roomOnlyRates = [{roomTypeCode: 'K1', ratePlanCode: 'FLEX', rateAmount: 200, guarantee: {nonRefundable: false, isAfterCxlDeadline: false}, ratePlan: {ratePlanCode: 'FLEX', ratePlanName: 'Room rate', confidentialRates: false, specialRateType: null, serviceChargePeriods: []}, hhonorsDiscountRate: {roomTypeCode: 'K1', ratePlanCode: 'HONORS', rateAmount: 180, guarantee: {cxlPolicyCode: 'SYNTHETIC'}, ratePlan: {ratePlanCode: 'HONORS', ratePlanName: 'Room rate', confidentialRates: false, specialRateType: null, serviceChargePeriods: []}}}];
        if (original(r) === 'getShopPaymentOptions' && r.variables.selectedRoomRateCodes[0].ratePlanCode === 'HONORS') body.data.hotel.shopPaymentOptions.bookGuarantee = {cxlPolicyDesc: 'Policy is supplied without a refund flag.'};
    }});
    assert.equal(result.quotes.length, 1);
    assert.equal(result.quotes[0]!.strategy, 'cash-refundable');
    assert.equal(result.coverage[1]!.status, 'unverified');
});
test('a cheaper Honors child with unknown listing terms gets payment verification before a dearer known-refundable parent', async () => {
    const {result,requests}=await invoke({input:{...input,payments:['cash']},mutate(body,r){
        if(original(r)==='getRoomRates')body.data.hotel.shopAvail.roomTypes[0].roomOnlyRates=[{roomTypeCode:'K1',ratePlanCode:'FLEX',rateAmount:200,guarantee:policy(false),ratePlan:{...plan('FLEX'),serviceChargePeriods:[]},hhonorsDiscountRate:{roomTypeCode:'K1',ratePlanCode:'HONORS',rateAmount:180,guarantee:{cxlPolicyCode:'SYNTHETIC'},ratePlan:{...plan('HONORS'),serviceChargePeriods:[]}}}];
        if(original(r)==='getShopPaymentOptions'&&r.variables.selectedRoomRateCodes[0].ratePlanCode==='HONORS'){
            const payment=body.data.hotel.shopPaymentOptions,totals=payment.totals,row=totals.roomRates[0];
            row.amountBeforeTax=540;totals.totalAmountAfterTax=594;totals.totalAmountAfterTaxInMinorUnits=59400;totals.totalTaxes=54;
        }
    }});
    assert.equal(requests.find(r=>original(r)==='getShopPaymentOptions')!.variables.selectedRoomRateCodes[0].ratePlanCode,'HONORS');
    assert.deepEqual(result.quotes.map(q=>[q.strategy,q.rooms[0]!.ratePlanCode,q.cash.totalMinor]),[['cash-refundable','HONORS',59400]]);
});
test('the Honors child guarantee request includes the same policy and refundability fields as its parent',()=>{
    assert.match(hiltonReadDocuments['hilton.rooms'],/hhonorsDiscountRate \{[^}]*guarantee \{ guarPolicyCode cxlPolicyCode nonRefundable isAfterCxlDeadline \}/);
});
test('unknown final cancellation remains unverified coverage, not unavailable inventory', async () => {
    const {result} = await invoke({input: {...input, payments: ['cash']}, mutate: payment(p => { p.bookGuarantee = {cxlPolicyDesc: 'The rate has a cancellation policy.'}; })});
    assert.equal(result.quotes.length, 0);
    assert.equal(result.status, 'partial');
    assert.ok(result.coverage.every(c => c.status === 'unverified'));
});
test('confidential award inventory can publish only an exactly zero cash total', async () => {
    for (const confidentialRates of [true, null, undefined]) {
        const {result} = await invoke({input: {...input, payments: ['points']}, mutate: payment(p => { p.totals.roomRates[0].ratePlan.confidentialRates = confidentialRates; })});
        assert.equal(result.quotes.length, 1);
        assert.equal(result.quotes[0]!.cash.totalMinor, 0);
        const blocked = await invoke({input: {...input, payments: ['points']}, mutate: payment(p => { p.totals.roomRates[0].ratePlan.confidentialRates = confidentialRates; p.totals.totalAmountAfterTax = 1; p.totals.totalAmountAfterTaxInMinorUnits = 100; })});
        assert.equal(blocked.result.quotes.length, 0);
    }
});
test('non-optional request failures are terminal and discard previous prices', async () => {
    for (const status of [401, 403, 429, 500]) {
        const {result, requests} = await invoke({pricing: (_r, i) => i === 4 ? new Response('', {status}) : undefined});
        assert.equal(requests.length, 4);
        assert.equal(result.quotes.length, 0);
        assert.equal(result.status, ({401: 'session-required', 403: 'access-denied', 429: 'rate-limited', 500: 'network-error'} as Record<number, string>)[status]);
    }
    const failures: [() => Response, string][] = [
        [() => new Response('PRIVATE', {headers: {'content-type': 'text/html'}}), 'response-metadata'],
        [() => new Response('{}', {headers: {'content-type': 'application/json', 'dx-completeness': '0'}}), 'response-metadata'],
        [() => new Response('{bad', {headers: {'content-type': 'application/json'}}), 'response-metadata'],
        [() => json({errors: [{message: privateValue}], data: {}}), 'graphql-errors'],
    ];
    for (const [response, reason] of failures) {
        const {result, requests} = await invoke({pricing: () => response()});
        assert.equal(result.status, 'query-unverified');
        assert.equal(result.reason, reason);
        assert.equal(requests.length, 1);
    }
});
test('graphql denial codes and envelope defects classify as the page code did', async () => {
    for (const [code, status] of [[401, 'session-required'], [403, 'access-denied'], [429, 'rate-limited']] as const) {
        const {result} = await invoke({pricing: () => json({errors: [{extensions: {code}}]})});
        assert.equal(result.status, status);
    }
    for (const body of [null, {errors: {message: privateValue}}]) {
        const {result} = await invoke({pricing: () => json(body)});
        assert.equal(result.status, 'query-unverified');
        assert.equal(result.reason, 'malformed-envelope');
    }
    const echo = await invoke({pricing: () => json({data: {hotel: {ctyhocn: 'OTHERHX'}}})});
    assert.equal(echo.result.reason, 'property-echo');
});
test('optional mixed response contract failures retain requested completed cash and points with a finite reason', async () => {
    const failures: [() => Response, string][] = [
        [() => new Response('not JSON', {headers: {'content-type': 'text/html'}}), 'response-metadata'],
        [() => new Response('{bad', {headers: {'content-type': 'application/json'}}), 'response-metadata'],
        [() => json(null), 'malformed-envelope'],
        [() => json({errors: [{message: privateValue}]}), 'graphql-errors'],
        [() => json({data: {hotel: {ctyhocn: 'OTHERHX'}}}), 'property-echo'],
    ];
    for (const [response, reason] of failures) {
        const {result, requests} = await invoke({pricing: r => isMixed(r) ? response() : undefined});
        assert.equal(result.status, 'partial');
        assert.equal(result.phase, 'completed');
        assert.equal(requests.length, 8);
        assert.deepEqual(result.quotes.map(q => q.strategy), ['cash-refundable', 'cash-nonrefundable', 'points']);
        assert.deepEqual(result.coverage.at(-1), {strategy: 'cash_points', status: 'unverified', reason});
    }
});
test('non-mixed contract failure remains terminal even when an earlier requested cash quote exists', async () => {
    // The fourth request is the non-refundable cash payment read (availability and room rates are shared).
    const {result, requests} = await invoke({pricing: (_r, i) => i === 4 ? json({errors: [{message: privateValue}]}) : undefined});
    assert.equal(requests.length, 4);
    assert.equal(result.status, 'query-unverified');
    assert.equal(result.phase, 'payment-totals');
    assert.equal(result.reason, 'graphql-errors');
    assert.equal(result.quotes.length, 0);
});
test('session change after a request ends the property as account-changed', async () => {
    const {result, requests} = await invoke({pricing: (_r, i, page) => { if (i === 4) page.cookie('webGuestMetadata=' + encodeURIComponent(JSON.stringify({guestId: '222222222222', webGuestTokenType: 'user', userRealm: 'guest'}))); return undefined; }});
    assert.equal(requests.length, 4);
    assert.equal(result.quotes.length, 0);
    assert.equal(result.status, 'account-changed');
});
test('visible refusal and challenge headings do no requests; hidden ones are ignored', async () => {
    for (const [heading, status] of [['Access Denied', 'access-denied'], ['Verify you are human', 'challenge']]) {
        const {result, requests} = await invoke({heading});
        assert.equal(result.status, status);
        assert.equal(requests.length, 0);
    }
});
test('response body bound terminates at two MiB without exporting body or errors', async () => {
    const {result, requests} = await invoke({pricing: () => new Response('x'.repeat(2097153), {headers: {'content-type': 'application/json'}})});
    assert.equal(result.status, 'oversized');
    assert.equal(requests.length, 1);
    assert.equal(result.quotes.length, 0);
});
test('bounds reject invalid caller data before I/O', async () => {
    for (const bad of [{...input, extra: privateValue}, {...input, occupancy: []}, {...input, timeoutMs: 0}, {...input, payments: ['cash', 'cash']}, {...input, checkOut: '2026-11-22'}, {...input, occupancy: [{adults: 2, childAges: [4]}]}]) {
        const {result, requests} = await invoke({input: bad as HiltonNativePriceInput});
        assert.equal(result.status, 'invalid-input');
        assert.equal(result.phase, 'validation');
        assert.equal(requests.length, 0);
    }
});
test('a hyphenated property code and a four-digit currency exponent follow native construction', async () => {
    const {result, requests} = await invoke({input: {...input, ctyhocn: 'LION-HF', currency: 'CLF', payments: ['cash']}});
    assert.equal(result.quotes[0]!.ctyhocn, 'LION-HF');
    assert.equal(result.quotes[0]!.cash.currencyExponent, 4);
    assert.ok(requests.every(r => r.url.searchParams.get('ctyhocn') === 'LION-HF' && r.variables.ctyhocn === 'LION-HF'));
});
test('public text and codes cannot expose long numeric identities', async () => {
    const {result} = await invoke({input: {...input, payments: ['points']}, mutate(body, r) { if (original(r) === 'getRoomRates') body.data.hotel.shopAvail.roomTypes[0].redemptionRoomRates[0].ratePlanCode = guest; }});
    assert.equal(result.quotes.length, 0);
    const text = await invoke({input: {...input, payments: ['points']}, mutate: payment(p => { p.bookGuarantee.cxlPolicyDesc = 'Private account ' + member; })});
    assert.equal(text.result.quotes.length, 0);
});
test('requests never exceed the per-property cap of 60 and are counted', async () => {
    const {result, requests} = await invoke({input: {...input, payments: ['cash']}});
    assert.ok(requests.length <= 60);
    assert.equal(result.requestCount, requests.length);
});
test('accepted difference (P-H-1): a rate-limit heading without a 429 is not detected before the first request', async () => {
    const {result, requests} = await invoke({heading: 'Too Many Requests', input: {...input, payments: ['cash']}});
    assert.ok(requests.length > 0);
    assert.equal(result.status, 'complete');
});
