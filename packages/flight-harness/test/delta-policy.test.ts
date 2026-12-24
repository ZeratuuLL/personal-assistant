// The real Delta policy file loads and validates. No browser, provider, account or credential.
import test from 'node:test';
import assert from 'node:assert/strict';
import {loadSourcePolicy} from '../../browser-policy/load.js';

test('the Delta policy loads, validates and stays within Delta origins', async () => {
    const {policy} = await loadSourcePolicy('delta');
    assert.deepEqual(policy.observe.map(r => r.id), ['offers']);
    assert.deepEqual(policy.request.map(r => [r.id, r.export]), [['dashboard', 'sealed']]);
    assert.deepEqual(policy.request[0]!.digests?.map(f => f.id), ['sm-number']);
    assert.deepEqual(policy.request[0]!.classify, [{id: 'logged-in', path: ['loggedIn'], boolean: true}]);
});
