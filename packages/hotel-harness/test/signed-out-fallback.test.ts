// The signed-out fallback (orch78 signed-out spec): with no saved profile, or on request, a chain source
// is searched at once, signed out, over the installation's existing browser connection only (no proof, sign-in, credential,
// attempt record or notice); every list, hotel and rates part says so; the cache keeps each state apart.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test, {type TestContext} from 'node:test';
import {randomHex} from '../../browser-extension/src/hotel/connector/transport/wire.js';
import {InvocationAuth, SignInClosedByPerson, signInEndCause} from '../src/connector/recovery.js';
import {HotelError} from '../src/errors.js';
import {LayerCache} from '../src/layers/cache.js';
import {settled} from '../src/layers/dispatch.js';
import {commandLine, layerArgs} from '../src/layers/request.js';
import {pricingFields} from '../src/pricing-session.js';
import {comparisonTargets} from '../src/request.js';
import {Sessions} from '../src/session.js';
import {layerQuery} from './fixtures/layers.js';

const base = 'These prices were read without a confirmed sign-in, so treat them as prices for a visitor who is not signed in.';
const memberLabel = {state: 'signed_in', reason: 'profile_verified'};
const scratch = (t: TestContext, name: string) => {
    const directory = path.resolve(import.meta.dirname, '../../../.dev', `${name}-${randomHex()}`);
    fs.mkdirSync(directory, {recursive: true}); t.after(() => fs.rmSync(directory, {recursive: true, force: true}));
    return directory;
};

test('no --profile, or an empty one in a source\'s place, names no account for that source', () => {
    assert.deepEqual(comparisonTargets(['hilton'], []), [{source: 'hilton'}]);
    assert.deepEqual(comparisonTargets(['hilton', 'ihg'], []), [{source: 'hilton'}, {source: 'ihg'}]);
    assert.deepEqual(comparisonTargets(['hilton', 'ihg'], ['', 'personal']), [{source: 'hilton'}, {source: 'ihg', profile: 'personal'}]);
    assert.deepEqual(comparisonTargets(['hilton', 'ihg'], ['personal']), [{source: 'hilton', profile: 'personal'}, {source: 'ihg', profile: 'personal'}]);
    assert.deepEqual(comparisonTargets(['hilton', 'ihg'], ['@visitor', '']), [{source: 'hilton', visitor: true}, {source: 'ihg'}]);
    assert.throws(() => comparisonTargets(['hilton'], ['@home']), {code: 'INVALID_INPUT'});
    assert.throws(() => comparisonTargets(['hilton', 'ihg'], ['a', 'b', 'c']), {code: 'INVALID_COMPARISON'});
    assert.throws(() => comparisonTargets(['nowhere'], []), {code: 'INVALID_INPUT'});
    assert.deepEqual(layerArgs('search', {source: ['hilton'], destination: 'Synthetic City', 'check-in': '2099-11-23', 'check-out': '2099-11-26', adults: '2', payments: 'cash'}).targets, [{source: 'hilton'}]);
});

test('each source without a profile gets its one connected profile, a visitor with none, a refusal with several', t => {
    const root = scratch(t, 'saved-profiles'), sessions = new Sessions(root);
    const save = (source: string, profile: string, canonicalAlias?: string) => {
        fs.mkdirSync(path.join(root, source, profile), {recursive: true});
        fs.writeFileSync(path.join(root, source, profile, '.harness-profile.json'), JSON.stringify({version: 1, source, profile, canonicalAlias}));
    };
    const connect = (profile: string) => fs.mkdirSync(sessions.bridgeRoot(profile), {recursive: true});
    save('ihg', 'home', 'my.home'); connect('home');
    // Observed on this Mac: a marker-only folder with no Hotels connection. It is not a second account.
    save('ihg', 'leftover');
    assert.deepEqual(settled({source: 'ihg'}, sessions), {source: 'ihg', profile: 'my.home'});
    assert.deepEqual(settled({source: 'hilton'}, sessions), {source: 'hilton'});
    // Named accounts and an asked-for visitor stand as given.
    assert.deepEqual(settled({source: 'ihg', profile: 'leftover'}, sessions), {source: 'ihg', profile: 'leftover'});
    assert.deepEqual(settled({source: 'ihg', visitor: true}, sessions), {source: 'ihg', visitor: true});
    assert.throws(() => settled({source: 'expedia', visitor: true}, sessions), {code: 'EXPEDIA_UNSUPPORTED'});
    connect('leftover');
    assert.throws(() => settled({source: 'ihg'}, sessions), {code: 'PROFILE_CHOICE_REQUIRED', choices: ['leftover', 'my.home']});
});

test('the printed next command keeps each source\'s account, the visitor included', () => {
    const line = commandLine('open', [{source: 'ihg', profile: 'home'}, {source: 'hilton', visitor: true}, {source: 'marriott'}]);
    assert.equal(line, "npm run hotel -- open --source ihg --profile home --source hilton --profile @visitor --source marriott --profile ''");
});

// The sentences themselves are flight pricing.ts's (flight signed-out.test.ts); hotels add the part fields.
test('the part fields: the label always, the note only when the prices are not a verified sign-in\'s', () => {
    assert.deepEqual(pricingFields({state: 'signed_in', reason: 'profile_verified'}), {pricing_session: memberLabel});
    assert.deepEqual(pricingFields({state: 'signed_out', reason: 'no_profile'}),
        {pricing_session: {state: 'signed_out', reason: 'no_profile'}, pricing_note: `${base} No account for this site is set up on this Mac.`});
});

test('the cache never answers across states, and an earlier-format file is not read', t => {
    const directory = scratch(t, 'signed-out-cache');
    const file = path.join(directory, 'requests.json'), now = () => Date.parse('2099-01-01T00:00:00.000Z'), observedAt = '2099-01-01T00:00:00.000Z';
    const request = {command: 'search' as const, source: 'hilton' as const, profile: 'personal', query: layerQuery, payments: layerQuery.payments};
    const {profile: _profile, ...anonymous} = request;
    const signedIn = new LayerCache(file, now), signedOut = new LayerCache(file, now, 'signed_out');
    signedOut.put({request, observedAt, result: 'visitor'});
    assert.equal(signedIn.get(request), undefined);
    // The signed-out state keys without the profile: whichever request read it signed out.
    assert.equal(signedOut.get(anonymous)?.result, 'visitor');
    signedIn.put({request, observedAt, result: 'member'});
    assert.equal(signedIn.get(request)?.result, 'member');
    assert.equal(signedOut.get(anonymous)?.result, 'visitor');
    assert.equal(signedIn.get(anonymous), undefined);
    fs.writeFileSync(file, JSON.stringify({version: 1, entries: [{request, observedAt, result: 'old'}]}));
    assert.equal(signedIn.get(request), undefined);
});

test('sign-in ends on the person\'s or account\'s side map to their causes; blocks, network and cancellation stay errors', () => {
    assert.equal(signInEndCause(new SignInClosedByPerson()), 'tab_closed');
    assert.equal(signInEndCause(new HotelError('LOGIN_TIMEOUT')), 'timed_out');
    for (const code of ['CREDENTIAL_REJECTED', 'VERIFICATION_REQUIRED', 'LOGIN_UNCONFIRMED']) assert.equal(signInEndCause(new HotelError(code as never)), 'not_accepted');
    for (const code of ['CREDENTIAL_SETUP_REQUIRED', 'CREDENTIAL_LOCKED', 'CREDENTIAL_ACCESS_DENIED']) assert.equal(signInEndCause(new HotelError(code as never)), 'not_set_up');
    assert.equal(signInEndCause(new HotelError('SESSION_UNKNOWN')), 'unknown');
    for (const code of ['ACCESS_DENIED', 'NETWORK_ERROR', 'LOGIN_CANCELLED', 'BROWSER_ERROR']) assert.equal(signInEndCause(new HotelError(code as never)), undefined);
    assert.equal(signInEndCause(new Error('anything else')), undefined);
});

test('a session that is no longer confirmed after a sign-in that worked is not a failed sign-in', () => {
    const lost = new InvocationAuth({fallback: true});
    lost.markSignedIn(); lost.markSessionLost();
    assert.equal(lost.signedOut, true);
    assert.deepEqual(pricingFields(lost.session!), {pricing_session: {state: 'signed_out', reason: 'session_lost'},
        pricing_note: `${base} Sign-in worked, but it could no longer be confirmed before the search finished.`});
    const failed = new InvocationAuth({fallback: true});
    failed.markSignInFailed('timed_out'); failed.markSessionLost();
    assert.deepEqual(failed.session, {state: 'signed_out', reason: 'sign_in_failed', cause: 'timed_out'});
});
