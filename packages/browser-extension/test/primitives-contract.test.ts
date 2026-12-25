/** G0 node check: source policies are accepted once per authenticated session, for their own lane only. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {createPrimitiveExecutor, type PrimitiveChrome} from '../src/primitives/executor.js';
import {acceptPolicy, policyDigest} from '../src/primitives/policy.js';
import {connectorSession} from '../src/primitives/handshake.js';
import {parseCommand} from '../src/primitives/wire.js';
import {sourceIds} from '../src/primitives/source-origins.js';
import {loadSourcePolicy} from '../../browser-policy/load.js';
import {hex, hiltonPolicy, hostPermissions} from './fixtures/primitives-lane.js';

test('policy substitution is refused: one policy per authenticated session, frozen and branded', async () => {
    const session = connectorSession({installation: 'installation', epoch: 'epoch', session: hex(16), lane: 'hilton'});
    const policy = hiltonPolicy(), wider = {...hiltonPolicy(), observe: [{...hiltonPolicy().observe[0]!, path: '/*'}]};
    const first = await acceptPolicy({session, envelope: {type: 'policy', source: 'hilton', policy, digest: await policyDigest(policy)}, hostPermissions});
    assert.ok(first.ok);
    assert.deepEqual(await acceptPolicy({session, envelope: {type: 'policy', source: 'hilton', policy: wider, digest: await policyDigest(wider)}, hostPermissions}), {ok: false, code: 'policy-invalid'});
    assert.throws(() => { (first.policy.policy.observe as {path: string}[])[0]!.path = '/*'; });
    // A look-alike object that did not pass acceptance never reaches an executor.
    const forged = {...first.policy, policy: wider};
    assert.throws(() => createPrimitiveExecutor({chrome: {} as PrimitiveChrome, session, policy: forged, maxReplyBytes: 1000, suppression: {async has() { return false; }, async add() {}}, emit() {}}), /unauthenticated executor/);
    // A digest that does not match, or an origin beyond the packaged list, is refused.
    const other = connectorSession({installation: 'installation', epoch: 'epoch', session: hex(16), lane: 'hilton'});
    assert.deepEqual(await acceptPolicy({session: other, envelope: {type: 'policy', source: 'hilton', policy: wider, digest: await policyDigest(policy)}, hostPermissions}), {ok: false, code: 'policy-invalid'});
    const foreign = {...hiltonPolicy(), request: [{...hiltonPolicy().request[0]!, origin: 'https://evil.example'}]};
    assert.deepEqual(await acceptPolicy({session: other, envelope: {type: 'policy', source: 'hilton', policy: foreign, digest: await policyDigest(foreign)}, hostPermissions}), {ok: false, code: 'policy-invalid'});
});

test('every packaged source policy loads and is accepted for its own lane only', async () => {
    for (const source of sourceIds) {
        const envelope = await loadSourcePolicy(source);
        const own = connectorSession({installation: 'installation', epoch: 'epoch', session: hex(16), lane: source});
        assert.ok((await acceptPolicy({session: own, envelope, hostPermissions})).ok, source);
    }
});

test('tab.create: focus emulation is accepted only for an inactive tab, and the ordinary frame is as before', () => {
    const parse = (params: object) => parseCommand({v: 1, id: hex(16), grant: hex(16), actionId: hex(16), command: 'tab.create', params, timeoutMs: 1000})?.params;
    const url = 'https://www.hilton.com/';
    for (const params of [{url, placement: 'inactive-tab'}, {url, placement: 'own-window'}, {url, placement: 'inactive-tab', focus: 'emulated'}]) assert.deepEqual(parse(params), params);
    for (const params of [{url, placement: 'own-window', focus: 'emulated'}, {url, placement: 'inactive-tab', focus: 'other'}, {url, focus: 'emulated'}]) assert.equal(parse(params), undefined);
});
