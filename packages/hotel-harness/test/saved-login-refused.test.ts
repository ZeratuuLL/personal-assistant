// A saved login the site refused is not sent again by the next search; an unclear answer holds nothing.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {releaseSavedLogin} from '../../flight-harness/src/account/saved-login.js';
import {loginRefused} from '../src/connector/login-refusal.js';
import {pricingFields, savedLoginRefused, signedIn, sessionLost, signInFailed} from '../src/pricing-session.js';
import {primitiveCredentials} from '../src/providers/connector-run.js';
import {classifyLogin, digestOf} from '../src/providers/hilton/recognition.js';
import {ihgLoginRefused} from '../src/providers/ihg/primitive/account.js';
import {noticeClass, savedLoginRefusals} from '../src/providers/marriott/page-facts.js';

test('a refusal holds the saved login for a later command until the login is saved again', t => {
    const root = path.resolve(import.meta.dirname, '../../../.dev');
    fs.mkdirSync(root, {recursive: true});
    const directory = fs.mkdtempSync(path.join(root, 'saved-login-'));
    t.after(() => fs.rmSync(directory, {recursive: true, force: true}));
    const command = () => primitiveCredentials({} as never, 'personal', {} as never, (async () => undefined) as never, {}, directory);
    assert.equal(command().held!(), false);
    command().refused!();
    assert.equal(command().held!(), true);
    releaseSavedLogin(directory);
    assert.equal(command().held!(), false);
});

test('only the site saying the login is wrong is a refusal', () => {
    const salt = 'a'.repeat(64), hilton = (status: number, code: string | null) => classifyLogin({status, salt, errorStatus: code && digestOf(salt, code), bodyStatus: null, member: 'absent'});
    assert.equal(hilton(401, 'invalid_credentials'), 'credential-rejected');
    assert.equal(hilton(401, null), 'request-observed');
    assert.equal(noticeClass([{text: 'Your email or password is incorrect.', visible: true}], false), 'credential-rejected');
    assert.notEqual(noticeClass([{text: 'Something went wrong. Please try again.', visible: true}], false), 'credential-rejected');
    assert.ok(savedLoginRefusals.includes(noticeClass([{text: 'Your account is locked.', visible: true}], false)));
    const cases: [string, boolean][] = [['Invalid login or password', true], ['The email/member number and password do not match our records.', true], ['We don’t recognize that email address', true],
        ['This field is required', false], ['Please enter your password', false], ['Something went wrong. Enter your password again.', false], ['Sign In', false], ['Your account has been locked.', true]];
    for (const [text, refused] of cases) assert.equal(ihgLoginRefused([{text, visible: true}]), refused, text);
    assert.equal(ihgLoginRefused([{text: 'Invalid password', visible: false}]), false);
});

test('a locked account and a login called wrong are refusals; a site block or an unknown device never is, at every hotel', () => {
    const cases: [string, boolean][] = [['Your account is temporarily locked.', true], ['Your account has been temporarily locked.', true], ['We don’t recognize this username or password.', true],
        ['Access Denied. We do not recognize this device.', false], ['Access Denied — we do not recognize this device.', false], ['We don’t recognize this device.', false],
        ['We don’t recognize the device you used to sign in.', false], ['Invalid request. Please enter your password again.', false], ['Access Denied. Your password is incorrect.', false],
        ['Your password is incorrect. Please try again later.', true], ['Your email or password is incorrect. Try again in 5 minutes.', true], ['Too many attempts. Please try again later.', false]];
    for (const [text, refused] of cases) {
        // Hilton reads its notices through the same function.
        assert.equal(loginRefused([text]), refused, text);
        assert.equal(ihgLoginRefused([{text, visible: true}]), refused, text);
        assert.equal(savedLoginRefusals.includes(noticeClass([{text, visible: true}], false)), refused, text);
    }
    const page = ['Access Denied', 'Your password is incorrect.'];
    assert.equal(loginRefused(page), false);
    assert.equal(noticeClass(page.map(text => ({text, visible: true})), false), 'access-denied');
});

test('the result names the command that saves the login again, however the person\'s turn ended', () => {
    for (const session of [signedIn, signInFailed('timed_out'), sessionLost]) {
        const {pricing_session, pricing_note} = pricingFields(savedLoginRefused(session, 'hilton', 'personal'));
        assert.equal(pricing_session.state, session.state);
        // The refused login is the cause of a failed sign-in, not of one that worked and was lost.
        assert.equal(pricing_session.cause, session.reason === 'sign_in_failed' ? 'not_accepted' : undefined);
        assert.ok(pricing_note!.endsWith('npm run hotel -- auth enroll --source hilton --profile personal'));
    }
});
