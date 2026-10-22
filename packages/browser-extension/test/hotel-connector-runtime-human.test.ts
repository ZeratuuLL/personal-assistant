// R-compose human.wait (P-I review disposition 1, item 2): the start route must match
// the intent; during the wait the human's own in-tab navigation on the provider origin
// (IHG home → sign-in page → home) is followed, not refused, and completion requires a
// settled return to a registered provider route after leaving the presented page.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createParams, lifecycleFixture, within} from './fixtures/hotel-lifecycle.js';
import {bounds} from '../src/hotel/connector/contract.js';

const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

test('IHG: the human clicks Sign In on ihg.home; the wait follows the sign-in page and completes back on home', async () => {
    const f = lifecycleFixture(), owner = await f.operation(1, 'ihg');
    const created = await f.lifecycle.create(owner, createParams(1, 'ihg'), within());
    const tabId = [...f.tabs.keys()][0]!, home = f.tabs.get(tabId)!.url!;
    let ended: string | undefined;
    const waiting = f.lifecycle.humanWait(owner, {tab: created.tab, purpose: 'sign-in'}, within(bounds.humanWaitMs)).then(value => { ended = value; return value; });
    await pause(600);
    await f.api.tabs.update(tabId, {url: 'https://www.ihg.com/rewardsclub/us/en/sign-in/?fwdest=https://www.ihg.com/hotels/us/en/reservation'});
    await pause(1500);
    assert.equal(ended, undefined, 'the human sign-in page is followed, neither refused nor taken as completion');
    await f.api.tabs.update(tabId, {url: 'https://accounts.example.net/sso'}); // another origin during sign-in is followed too
    await pause(1000);
    assert.equal(ended, undefined);
    await f.api.tabs.update(tabId, {url: home});
    assert.equal(await waiting, 'completed');
    assert.equal(f.tabs.get(tabId)!.active, true, 'presented to the human');
});

test('the start route must match the intent: a tab not on its sign-in route is refused before presentation', async () => {
    const f = lifecycleFixture(), owner = await f.operation(1, 'ihg');
    const created = await f.lifecycle.create(owner, createParams(1, 'ihg'), within());
    const tabId = [...f.tabs.keys()][0]!;
    await f.api.tabs.update(tabId, {url: 'https://www.ihg.com/rewardsclub/us/en/sign-in/'});
    await assert.rejects(f.lifecycle.humanWait(owner, {tab: created.tab, purpose: 'sign-in'}, within()), {code: 'unauthorized-action'});
    assert.ok(!f.calls.some(c => c.name === 'focus'), 'never presented to the human');
});

test('Hilton: a reload of the login page keeps waiting; settling on the account page completes', async () => {
    const f = lifecycleFixture(), owner = await f.operation(1, 'hilton');
    const created = await f.lifecycle.create(owner, createParams(1, 'hilton'), within());
    const tabId = [...f.tabs.keys()][0]!, login = f.tabs.get(tabId)!.url!;
    let ended: string | undefined;
    const waiting = f.lifecycle.humanWait(owner, {tab: created.tab, purpose: 'sign-in'}, within(bounds.humanWaitMs)).then(value => { ended = value; return value; });
    await f.api.tabs.update(tabId, {url: login});
    await pause(1200);
    assert.equal(ended, undefined);
    await f.api.tabs.update(tabId, {url: 'https://www.hilton.com/en/hilton-honors/guest/my-account/'});
    assert.equal(await waiting, 'completed');
});
