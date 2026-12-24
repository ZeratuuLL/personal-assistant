// The IHG source policy's own rules. Its validity and origins are the packaged-policy case
// (browser-extension primitives-contract.test.ts, acceptPolicy).
import assert from 'node:assert/strict';
import test from 'node:test';
import {loadSourcePolicy} from '../../browser-policy/load.js';

test('the IHG policy keeps the API key bind-only, reads only IHG_Page values and sends no credentials', async () => {
    const {policy} = await loadSourcePolicy('ihg');
    assert.ok(policy.request.every(r => r.credentials === 'omit'));
    assert.deepEqual(policy.pageValues.bindable, [['APIGEE_APIKEY_VALUE'], ['APIGEE_ENDPOINT']]);
    assert.ok(policy.pageValues.readable.every(path => path[0] === 'IHG_Page'));
});
