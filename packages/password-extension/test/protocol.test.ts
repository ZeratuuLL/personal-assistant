import assert from 'node:assert/strict';
import test from 'node:test';
import {signInPolicy} from '../../credential-worker/src/prepared-recovery/policy.js';
import {answerHello, connection, hello, newHello, ports, prepareRequest, proveExtension, provenExtension, sites} from '../src/protocol.js';

const token = 'ab'.repeat(32), other = 'cd'.repeat(32), build = '12'.repeat(32);

test('each side is trusted only when it knows the token, for the site and build of this hello', async () => {
    const first = newHello('delta', build), ready = await answerHello(token, first), proof = await proveExtension(token, first, ready);
    assert.equal(hello(first), true);
    assert.equal(JSON.stringify([first, ready, proof]).includes(token), false);
    assert.equal(await provenExtension(token, first, ready, proof), true);
    assert.equal(await proveExtension(token, first, await answerHello(other, first)), undefined);
    assert.equal(await proveExtension(token, {...first, source: 'united'}, ready), undefined);
    assert.equal(await provenExtension(token, {...first, build: other}, ready, proof), false);
    // A listener without the token must not be able to use its own proof as the extension's.
    assert.equal(await provenExtension(token, first, ready, {type: 'proof', proof: ready.proof}), false);
});

test('prepare names one tab and at least one field to fill', () => {
    const request = {type: 'prepare', id: '1'.repeat(32), mark: '2'.repeat(32), mode: 'native-set', submit: 'click', world: 'MAIN'};
    assert.equal(prepareRequest({...request, fields: {password: '[data-pa-field="3"] > :nth-child(2)', submit: '#s'}}), true);
    for (const fields of [{}, {submit: '#s'}, {password: '#p', code: '#c'}, {password: undefined}]) assert.equal(prepareRequest({...request, fields}), false);
});

test('the sites are those the signed worker may fill, and the installed ports fit the folder file', () => {
    assert.deepEqual(sites, Object.fromEntries(Object.entries(signInPolicy).map(([source, policy]) => [source, policy.origins])));
    assert.equal(connection({version: 1, token, ports}), true);
});
