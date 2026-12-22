// Live 2026-10-19: Marriott's rateListMenu.mi redirects to an unregistered www.marriott.com path.
import test from 'node:test';
import assert from 'node:assert/strict';
import {originHref} from '../src/hotel/connector/url-policy.js';

test('originHref accepts any https page on the provider origin and no other origin', () => {
    assert.equal(originHref('https://www.marriott.com/any/path?x=1#y', 'marriott'), true);
    for (const href of ['http://www.marriott.com/', 'https://marriott.com/', 'https://www.example.com/'])
        assert.equal(originHref(href, 'marriott'), false, href);
    assert.equal(originHref('https://www.marriott.com/', 'hilton'), false);
});
