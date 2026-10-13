import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import test from 'node:test';
import {HiltonAccountDriver} from '../src/providers/hilton/connector-account.js';
import {HotelError} from '../src/errors.js';
import {FixtureOperation, guest, member, salt, type Scenario} from './fixtures/hilton-connector.js';

const digest = (value: string) => createHash('sha256').update(salt + '\0' + value).digest('hex');
const quick = {pause: async () => {}};
async function prove(scenario: Scenario, options: ConstructorParameters<typeof HiltonAccountDriver>[0] = quick) {
    const op = new FixtureOperation(scenario), driver = new HiltonAccountDriver(options);
    try { return {evidence: await driver.prove(op, salt), op, driver}; } finally { await driver.settle(op); op.close(); }
}

test('an SDK session proves the member number digest and the captured read is the consent candidate', async () => {
    const {evidence, op} = await prove({});
    assert.equal(evidence.status, 'authenticated');
    if (evidence.status !== 'authenticated') return;
    assert.deepEqual(evidence.proof, {salt, identityDigest: digest(member)});
    assert.equal(evidence.candidate.kind, 'private-result');
    assert.deepEqual(evidence.owner, op.reference.owner);
    assert.deepEqual(op.calls.map(c => c.method).slice(0, 3), ['tab.create', 'tab.wait', 'sdk.read']);
    assert.equal(op.closed.length, 1, 'settle closes the owned tab');
});
test('without the SDK the native guest read proves the same member digest, with the nested guest id cross-checked', async () => {
    const {evidence, op} = await prove({native: true});
    assert.equal(evidence.status, 'authenticated');
    if (evidence.status !== 'authenticated') return;
    assert.equal(evidence.proof.identityDigest, digest(member));
    assert.equal(op.guestRequests.length, 1);
    assert.equal(op.guestRequests[0]!.variables.guestId, guest, 'the connector bound the cookie guest id');
    assert.ok(op.calls.some(c => c.method === 'sdk.read' && c.params.operation === 'hilton.native-metadata'));
});
test('a native response for a different guest id is rejected as an invalid response', async () => {
    await assert.rejects(prove({native: true, onGuest: request => ({data: {guest: {guestId: '999999999999', hhonors: {hhonorsNumber: member}}}})}), (error: unknown) => error instanceof HotelError && error.code === 'SITE_CHANGED' && error.step === 'hilton-account-native-response-invalid');
});
test('native session changed by the request is rejected', async () => {
    const change = (_request: unknown, page: {cookie: (value: string) => void}) => { page.cookie('webGuestMetadata=' + encodeURIComponent(JSON.stringify({guestId: '222222222222', webGuestTokenType: 'user', userRealm: 'guest'}))); return undefined; };
    await assert.rejects(prove({native: true, onGuest: change}), (error: unknown) => error instanceof HotelError && error.code === 'SITE_CHANGED' && error.step === 'hilton-account-native-session-changed');
});
test('an invalid member number is a stage, not an identity', async () => {
    const op = new FixtureOperation({}), driver = new HiltonAccountDriver(quick);
    const created = await op.call('tab.create', {route: 'hilton.home', href: 'https://www.hilton.com/en/hilton-honors/guest/my-account/', intentId: 'e'.repeat(32)});
    (op as any).byDocument.get(created.document!.id).win.eval("window.authClient={getIsLoggedIn:()=>true,guestInfoPromise:Promise.resolve({guest:{hhonors:{hhonorsNumber:'12'}}})}");
    (driver as any).tab = created.tab;
    (driver as any).human = true;
    await assert.rejects(driver.prove(op, salt), (error: unknown) => error instanceof HotelError && error.code === 'SITE_CHANGED' && error.step === 'hilton-account-member-identity-invalid');
    op.close();
});
test('a signed-out SDK with visible sign-in evidence is signed out only after the stability samples', async () => {
    const {evidence, op} = await prove({signedIn: false});
    assert.deepEqual(evidence, {status: 'signed-out'});
    assert.equal(op.calls.filter(c => c.method === 'sdk.read').length, 3, 'one read plus the 1.5 s and 3 s resamples');
});
test('a refused page is a terminal access-denied error with its stage', async () => {
    await assert.rejects(prove({heading: 'Access Denied', native: true}), (error: unknown) => error instanceof HotelError && error.code === 'ACCESS_DENIED');
});
test('the human tab uses the login route and keeps a loaded login form', async () => {
    const op = new FixtureOperation({signedIn: false}), driver = new HiltonAccountDriver(quick);
    const first = await driver.humanTab(op);
    assert.equal(op.calls[0]!.method, 'tab.create');
    assert.equal(op.calls[0]!.params.route, 'hilton.login');
    const again = await driver.humanTab(op);
    assert.deepEqual(again, first);
    assert.equal(op.calls.filter(c => c.method === 'tab.navigate').length, 0);
    await driver.settle(op);
    op.close();
});
