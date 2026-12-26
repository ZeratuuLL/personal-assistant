// What one look at IHG's page says about the account, and the IHG source policy's own rules. The policy's
// validity and origins are the packaged-policy case (browser-extension primitives-contract.test.ts, acceptPolicy).
import assert from 'node:assert/strict';
import test from 'node:test';
import {loadSourcePolicy} from '../../browser-policy/load.js';
import {ihgPageFacts, ihgPasswordForm, ihgSignInConflict, interpretIhgPage} from '../src/providers/ihg/primitive/account.js';

test('the IHG policy keeps the API key bind-only, reads only IHG_Page values and sends no credentials', async () => {
    const {policy} = await loadSourcePolicy('ihg');
    assert.ok(policy.request.every(r => r.credentials === 'omit'));
    assert.deepEqual(policy.pageValues.bindable, [['APIGEE_APIKEY_VALUE'], ['APIGEE_ENDPOINT']]);
    assert.ok(policy.pageValues.readable.every(path => path[0] === 'IHG_Page'));
});

const control = (kind: string, text: string, visible: boolean) => ({text, visible, attributes: [{name: 'class', value: `login-${kind}`}]});
const look = (signOut: boolean, password: boolean, complete = true, heading?: string) => interpretIhgPage(ihgPageFacts({
    header: [control('signin', signOut ? 'Account Home' : 'Sign In', true), control('signout', 'Sign Out', signOut)],
    password: password ? [{visible: true}] : [], notices: heading ? [{text: heading, visible: true}] : [], challenge: []}, complete));

// Live 2026-12-24 (c-b273fe90980e52ea): the header turned to Sign Out behind the sign-in form our click had opened.
test('a Sign Out header beside an open sign-in form is a conflict, never signed in or signed out', () => {
    assert.equal(look(true, true).state, 'pending');
    assert.equal(ihgSignInConflict(look(true, true)), true);
    assert.equal(look(true, false).state, 'authenticated');
    assert.equal(look(false, true).state, 'signed-out');
    for (const other of [look(true, false), look(false, true), look(true, true, false)]) assert.equal(ihgSignInConflict(other), false);
});

test('a saved password goes only into the signed-out form, whatever else the page shows', () => {
    assert.equal(ihgPasswordForm(look(false, true)), true);
    assert.equal(ihgPasswordForm(look(false, true, true, 'Sign In')), true);
    for (const signOut of [true, false]) for (const other of [look(signOut, true, false), look(signOut, true, true, 'Access Denied'), look(signOut, true, true, 'Verify your identity')])
        assert.equal(ihgPasswordForm(other), false);
    for (const other of [look(true, true), look(true, false), look(false, false)]) assert.equal(ihgPasswordForm(other), false);
});
