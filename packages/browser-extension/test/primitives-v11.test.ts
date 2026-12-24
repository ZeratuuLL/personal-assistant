/** G0 v1.1 request-only origins (R10): policy acceptance lets each request-only origin serve only its
 * declared uses, on the IHG and Delta policies. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {acceptPolicy, policyDigest, type SourcePolicy} from '../src/primitives/policy.js';
import {loadSourcePolicy} from '../../browser-policy/load.js';
import {connectorSession} from '../src/primitives/handshake.js';
import {hex, hostPermissions} from './fixtures/primitives-lane.js';

test('R10: a request-only origin is accepted only for its declared uses and never as a document', async () => {
    const accept = async (source: 'ihg' | 'delta', policy: SourcePolicy) => {
        const session = connectorSession({installation: 'i', epoch: 'e', session: hex(16), lane: source});
        return (await acceptPolicy({session, envelope: {type: 'policy', source, policy, digest: await policyDigest(policy)}, hostPermissions})).ok;
    };
    const ihg = (patch: Partial<SourcePolicy>): SourcePolicy => ({version: 1, source: 'ihg', documents: ['https://www.ihg.com'], classes: ['tab', 'read', 'request', 'observe'], observe: [], request: [], pageValues: {readable: [], bindable: []}, ...patch});
    const rule = {id: 'r', origin: 'https://apis.ihg.com', path: '/x', methods: ['GET'], headers: [], credentials: 'omit' as const, redirects: [], export: 'body' as const, maxBodyBytes: 1024, bind: []};
    // IHG's API origin is declared for both uses: send rules, observe rules, and both together.
    const observeRule = {id: 'o', origin: 'https://apis.ihg.com', path: '/x', methods: ['GET'], export: 'body' as const, maxBodyBytes: 1024};
    assert.equal(await accept('ihg', ihg({request: [rule]})), true);
    assert.equal(await accept('ihg', ihg({observe: [observeRule]})), true);
    assert.equal(await accept('ihg', ihg({observe: [observeRule], request: [rule]})), true);
    // IHG's reviewed policy (send use only) is still accepted.
    const reviewed = (await loadSourcePolicy('ihg')).policy;
    assert.equal(reviewed.observe.length, 0);
    assert.equal(await accept('ihg', reviewed), true);
    assert.equal(await accept('ihg', ihg({documents: ['https://www.ihg.com', 'https://apis.ihg.com']})), false);
    const delta = (patch: Partial<SourcePolicy>): SourcePolicy => ({version: 1, source: 'delta', documents: ['https://www.delta.com'], classes: ['tab', 'read', 'request', 'observe'], observe: [], request: [], pageValues: {readable: [], bindable: []}, ...patch});
    assert.equal(await accept('delta', delta({request: [{...rule, origin: 'https://offer-api-prd.delta.com'}]})), false);
    assert.equal(await accept('delta', delta({observe: [{id: 'o', origin: 'https://offer-api-prd.delta.com', path: '/x', methods: ['POST'], export: 'body', maxBodyBytes: 1024}]})), true);
});
