import test from 'node:test';
import assert from 'node:assert/strict';
import {unregisteredPath} from '../src/hotel/connector/url-policy.js';

const ihgHome = 'https://www.ihg.com/hotels/us/en/reservation';
const ihgLanding = 'https://www.ihg.com/rewardsclub/us/en/account-mgmt/home';
const marriottLanding = 'https://www.marriott.com/loyalty/myAccount/default.mi';

test('unregisteredPath accepts other pages of the provider origin; registered paths and other origins are refused', () => {
    assert.equal(unregisteredPath(marriottLanding, 'marriott'), true);
    assert.equal(unregisteredPath(ihgLanding, 'ihg'), true);
    assert.equal(unregisteredPath(ihgLanding + '?a=1#x', 'ihg'), true);
    for (const [href, provider] of [
        [marriottLanding, 'ihg'], [ihgLanding, 'marriott'], ['http://www.marriott.com/loyalty/x.mi', 'marriott'],
        ['https://www.marriott.com/default.mi#unsupported', 'marriott'], ['https://www.marriott.com/sign-in.mi?extra=1', 'marriott'], 
        ['https://www.marriott.com/', 'marriott'], ['https://www.ihg.com/', 'ihg'], [ihgHome + '?x=1', 'ihg'], ['https://www.hilton.com/en/locations/usa/florida/miami/', 'hilton'],
    ] as const) assert.equal(unregisteredPath(href, provider), false, href);
});
