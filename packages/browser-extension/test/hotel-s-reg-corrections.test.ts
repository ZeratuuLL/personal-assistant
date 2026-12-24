import test from 'node:test';
import assert from 'node:assert/strict';
import {resolveLimits, type Command} from '../src/hotel/connector/contract.js';

const id = '1'.repeat(32);
const fetchCommand = (endpoint: string, timeoutMs?: number): Command => ({protocol: 1, requestId: id, owner: {clientId: id, operationId: id, epoch: id}, method: 'fetch.read', deadline: 1000000, ...(timeoutMs === undefined ? {} : {timeoutMs}), params: {document: {kind: 'document', id}, salt: 'a'.repeat(64), endpoint, input: {}}});

test('fetch.read limits: ihg.offers may wait 70000 ms, other endpoints 30000 ms, defaults unchanged', () => {
    assert.equal(resolveLimits(fetchCommand('ihg.offers', 70000)).timeoutMs, 70000);
    assert.equal(resolveLimits(fetchCommand('ihg.offers', 70001)).timeoutMs, 70000);
    assert.equal(resolveLimits(fetchCommand('ihg.offers')).timeoutMs, 20000, 'ihg.offers default unchanged');
    for (const [endpoint, defaultMs] of [['marriott.identity', 20000], ['ihg.destinations', 20000], ['ihg.catalog', 20000], ['hilton.rooms', 15000]] as const) {
        assert.equal(resolveLimits(fetchCommand(endpoint, 70000)).timeoutMs, 30000, endpoint);
        assert.equal(resolveLimits(fetchCommand(endpoint)).timeoutMs, defaultMs, endpoint);
    }
});
