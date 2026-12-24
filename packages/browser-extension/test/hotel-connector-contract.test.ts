import test from 'node:test';
import assert from 'node:assert/strict';
import {readDocuments} from '../src/hotel/connector/graphql-registry.js';
import {parseReadDocument, validateReadDocument} from '../src/hotel/connector/graphql-policy.js';

test('registered GraphQL validates underlying fields, aliases, fragments, arguments and variable types', () => {
    for (const source of Object.values(readDocuments)) assert.ok(validateReadDocument(source,source));
    const hiltonRoomPaths = new Set(parseReadDocument(readDocuments['hilton.rooms'])!.fields.map(field => field.path));
    for (const path of [
        'hotel.shopAvail.roomTypes.roomOnlyRates.hhonorsDiscountRate.guarantee.nonRefundable',
        'hotel.shopAvail.roomTypes.roomOnlyRates.hhonorsDiscountRate.guarantee.isAfterCxlDeadline',
    ]) assert.equal(hiltonRoomPaths.has(path), true, path);
    const policy=readDocuments['hilton.guest'];
    const supported='query guest($guestId: BigInt!, $language: String!) { alias: guest(guestId: $guestId, language: $language) { ...GuestFields } } fragment GuestFields on Guest { guestId hhonors { member: hhonorsNumber } }';
    const result=validateReadDocument(supported,policy);
    assert.ok(result); assert.ok(result.fields.some(f=>f.path==='guest.hhonors.hhonorsNumber'&&f.responsePath==='alias.hhonors.member'));
    for (const source of [
        policy.replace('query guest','mutation guest'),policy.replace('hhonorsNumber','safe: password'),
        supported.replace('hhonorsNumber','token'),supported.replace('...GuestFields','...Missing'),
        policy.replace('BigInt!','String!'),policy.replace('guestId: $guestId','guestId: 123456789'),
    ]) assert.equal(validateReadDocument(source,policy),null,source);
});

test('the selector check accepts the CSS selectors the providers use and refuses value matching and broken syntax', async () => {
    const {publicSelector}=await import('../src/hotel/connector/policy-schema.js');
    for (const selector of ['*','.property-card','.shop-pagination-item.active.t-label-s','input[name="input-text-Rooms & Guests"]','header > a.login-signin','h1,h2,[role="alert"]']) assert.equal(publicSelector.check(selector),true,selector);
    for (const selector of ['','[value^="secret"]','a >','a,,button','[name="broken]']) assert.equal(publicSelector.check(selector),false,selector);
});
