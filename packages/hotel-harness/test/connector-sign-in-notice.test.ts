import test from 'node:test';
import assert from 'node:assert/strict';
import {humanSignInLine} from '../src/providers/connector-run.js';
import {hotelSourceCatalog} from '../src/sources.js';

// The human sign-in line names the site and its tab for every chain source (the readiness markers in
// domain_api/definitions/hotel.json are its first sentences; test_hotel.py checks that link).
test('the human sign-in line names each chain source and its Chrome tab', () => {
    assert.deepEqual((['ihg', 'hilton', 'marriott'] as const).map(source => humanSignInLine(hotelSourceCatalog[source].label)), [
        'IHG: the user needs to sign in in the IHG tab in Chrome. The command waits and continues once the sign-in is done.',
        'Hilton: the user needs to sign in in the Hilton tab in Chrome. The command waits and continues once the sign-in is done.',
        'Marriott: the user needs to sign in in the Marriott tab in Chrome. The command waits and continues once the sign-in is done.',
    ]);
});
