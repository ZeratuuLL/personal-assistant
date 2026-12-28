/** The password route beside the browser extension's: which pairing each reads, what it still
 * requires, and that neither accepts the other's receipt. Made-up keys and secret. */
import {isolatedHome} from '../../flight-harness/test/isolated-home.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import {beginPairing, finishPairing, pairingSignature} from '../../browser-extension/src/hotel/connector/credentials/bootstrap.js';
import type {IdentityStore} from '../../browser-extension/src/hotel/connector/credentials/crypto.js';
import {PreparedCredentialChannel} from '../../browser-extension/src/hotel/connector/credentials/prepared.js';
import type {CredentialFacts} from '../../browser-extension/src/primitives/wire.js';
import {fileIdentityStore, passwordIdentityDirectory, prepareIdentityDirectory, workerIdentityDirectory} from '../src/hotel-credential-channel/store.js';
import {enterPrepared, type PreparedChannelOptions} from '../src/prepared-recovery/channel.js';
import {factsDigest, signInPolicy, validDispatch} from '../src/prepared-recovery/policy.js';
import {recoverPrepared} from '../src/prepared-recovery/recovery.js';
import {pinnedWorker} from '../src/prepared-recovery/store.js';
import {preparedConnect} from '../src/prepared-recovery/transport.js';

const target = {kind: 'joint' as const, extensionId: 'a'.repeat(32)}, installationId = 'ab'.repeat(32), id = (c: string) => c.repeat(32);
const app = path.join(isolatedHome, 'Library', 'Application Support', 'Personal Assistant');
fs.mkdirSync(app, {recursive: true, mode: 0o700});
const profile = (source: string) => { const directory = path.join(app, 'browser-profiles', source, 'main'); fs.mkdirSync(directory, {recursive: true, mode: 0o700}); return directory; };

async function pair(directory: string) {
    let identity: unknown, pin: unknown;
    const theirs: IdentityStore = {readIdentity: async () => identity, readPin: async () => pin, writeIdentity: async v => { identity = v; }, writePin: async v => { pin = v; }};
    const authorization = {mode: 'trusted-deliberate-installation' as const, installationId}, worker = fileIdentityStore(prepareIdentityDirectory(directory));
    const c = await beginPairing(theirs, 'connector', authorization, id('1')), w = await beginPairing(worker, 'signed-worker', authorization, id('1'));
    const signatures = [await pairingSignature(c, w.offer), await pairingSignature(w, c.offer)] as const;
    await finishPairing(worker, w, c.offer, ...signatures, authorization);
    await finishPairing(theirs, c, w.offer, ...signatures, authorization);
    return {channel: new PreparedCredentialChannel(theirs), pinned: await pinnedWorker(worker)};
}
// Both under one installation ID, so only the route can tell them apart.
const joint = await pair(workerIdentityDirectory(target, installationId)), password = await pair(passwordIdentityDirectory(installationId));

const facts = (source: 'hilton' | 'united'): CredentialFacts => {
    const origin = signInPolicy[source].origins[0]!, field = {tag: 'input', autocomplete: '', inForm: true};
    return {origin, top: true, world: 'ISOLATED', mode: 'native-set', submit: 'click', username: {...field, type: 'text'}, password: {...field, type: 'password'}, submitTarget: {tag: 'button', type: 'submit', autocomplete: '', inForm: true, sameForm: true},
        form: {present: true, actionOrigin: origin, method: 'post', target: '', baseOrigin: origin}, destination: origin, check: null};
};
/** One entry on the password route; the accessor's part is the worker's recovery run in place. */
async function enter(source: 'hilton' | 'united', options: Partial<PreparedChannelOptions> = {}) {
    const directory = profile(source), filled: unknown[] = [], signal = new AbortController().signal, f = facts(source);
    const invoke = Object.assign(async () => {
        const net = preparedConnect(directory, target, () => Date.now() + 5000);
        await recoverPrepared({directory, source, profile: 'main', signal, ...net, readSecret: async () => ({username: 'someone', password: 'made-up'})});
        return 'failed' as const;
    }, {target});
    const result = await enterPrepared({invoke, route: 'password', installationId, directory: () => directory,
        relay: frame => password.channel.handle(frame, {source, fill: async r => { filled.push({...r.secret}); return {filled: true, submitted: 'dispatched', stage: 'done'}; }}), ...options},
    {source, profile: 'main', operation: 'recover', attempt: 'attempt', actionId: crypto.randomUUID(), step: 'credentials', grant: id('2'), document: id('3'), prepared: {targets: id('4'), facts: f, factsDigest: await factsDigest(f)}}, signal);
    return {result, filled};
}

test('the route a dispatch names decides which pairing the worker reads', async () => {
    const net = preparedConnect(profile('united'), target, () => 0), ticket = {source: 'united', profile: 'main'};
    const read = async (dispatch: object) => (await pinnedWorker(await net.identity(dispatch as never))).local.keyId;
    assert.equal(await read({ticket, installationId}), joint.pinned.local.keyId);
    assert.equal(await read({ticket, installationId, route: 'password'}), password.pinned.local.keyId);
});

test('a hotel is delivered over the relay, and its receipt counts only for the password pairing', async () => {
    const {result, filled} = await enter('hilton');
    assert.deepEqual(filled, [{username: 'someone', password: 'made-up'}]);
    assert.deepEqual([result.filled, result.submitted, result.stage], [true, 'dispatched', 'done']);
    assert.equal((await enter('hilton', {worker: async () => joint.pinned})).result.stage, 'no-receipt');
});

test('an airline needs the account association of the installation the accessor named, and no installation', async () => {
    const refused = await enter('united');
    assert.deepEqual([refused.filled, refused.result.submitted, refused.result.cause], [[], 'not-dispatched', {step: 'connect', code: 'unauthorized-action'}]);
    const associations = path.join(profile('united'), '.extension-account-bindings'), file = path.join(associations, target.extensionId + '.json');
    fs.mkdirSync(associations, {mode: 0o700});
    fs.writeFileSync(file, JSON.stringify({version: 2, transport: 'extension', source: 'united', profile: 'main', extensionId: target.extensionId, salt: '0'.repeat(64), identityDigest: '0'.repeat(64), establishedAt: 1}), {mode: 0o600});
    assert.equal((await enter('united')).result.submitted, 'dispatched');
});

test('a dispatch may name only this route, complete with its pairing and relay', async () => {
    const f = facts('hilton'), relay = {port: 2000, token: 'c'.repeat(64)};
    const plain = {version: 1, ticket: {version: 1, kind: 'prepared-fill', id: id('5'), source: 'hilton', profile: 'main', operation: 'recover', attempt: 'a', actionId: 'b', step: 'credentials',
        grant: id('2'), document: id('3'), targets: id('4'), factsDigest: await factsDigest(f), expiresAt: 1}, facts: f};
    assert.equal(validDispatch(plain), true);
    assert.equal(validDispatch({...plain, route: 'password', installationId, relay}), true);
    for (const wrong of [{route: 'password', installationId}, {route: 'password', relay}, {route: 'other', installationId, relay}, {route: undefined}]) assert.equal(validDispatch({...plain, ...wrong}), false);
});
