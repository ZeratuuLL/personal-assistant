/** The v1.2 additions that need no page: the frame guard, the refused attributes and the fill's events. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {runCredentialFill} from '../src/primitives/credential.js';
import {attributeRefused, parseCommand} from '../src/primitives/wire.js';

const id = 'a'.repeat(32);
const accepted = (command: string, params: object, acts = false) => parseCommand({v: 1, id, grant: id, ...acts ? {actionId: id} : {}, command, params: {document: id, ...params}, timeoutMs: 1000}) !== undefined;

test('script and address attributes are refused; plain ones are the caller\'s choice', () => {
    for (const name of ['onclick', 'ONSUBMIT', 'action', 'formaction', 'href', 'xlink:href', 'src', 'srcset', 'srcdoc', 'data', 'ping', 'poster', 'style']) assert.equal(attributeRefused(name), true, name);
    for (const name of ['method', 'formmethod', 'novalidate', 'autocomplete', 'data-state', 'contenteditable']) assert.equal(attributeRefused(name), false, name);
});
test('the new frames are read exactly; a refused attribute is no unknown frame', () => {
    const attribute = (action: object) => accepted('dom.act', {node: id, action: {kind: 'attribute', ...action}}, true);
    assert.equal(attribute({name: 'method', value: 'post'}), true);
    assert.equal(attribute({name: 'onclick', value: 'x'}), true);
    assert.equal(attribute({name: 'method'}), false);
    assert.equal(accepted('credential.clear', {nodes: [id]}), true);
    assert.equal(accepted('credential.clear', {nodes: []}), false);
    const prepare = (more: object) => accepted('credential.prepare', {targets: {password: id}, mode: 'native-set', submit: 'click', world: 'ISOLATED', ...more});
    assert.equal(prepare({}), true);
    assert.equal(prepare({events: ['input', 'blur']}), true);
    assert.equal(prepare({events: ['submit']}), false);
});
test('the chosen events reach the fill in both worlds; without them the fill is asked exactly as before', async () => {
    const fill = async (world: 'ISOLATED' | 'MAIN', events?: ('input' | 'blur')[]) => {
        const seen: unknown[] = [], run = (answers: Record<string, string>) => async (request: Record<string, unknown>) => {
            if ('secret' in request && request.secret) seen.push('events' in request ? request.events : 'default');
            return answers[String(request.phase ?? request.op)];
        };
        const document = {handle: id, origin: '', chromeDocument: '', tab: {handle: id, chromeId: 1, ownWindow: false, state: 'open' as const}};
        const result = await runCredentialFill({isolated: run({'fill-submit': 'dispatched', tag: 'tagged', verify: 'verified', submit: 'dispatched'}), main: run({fill: 'filled'}),
            suppression: {has: async () => false, add: async () => {}}, lane: 'delta', now: () => 0, newId: () => id},
        {handle: id, document, targets: {password: id}, facts: JSON.stringify({submit: 'click', check: null, mode: 'native-set'}), factsDigest: '', world, ...events ? {events} : {}},
        {grant: id, targets: id, factsDigest: '', actionId: id, expiresAt: 1, secret: {password: 'made-up'}});
        assert.equal(result.submitted, 'dispatched');
        return seen[0];
    };
    for (const world of ['ISOLATED', 'MAIN'] as const) {
        assert.equal(await fill(world), 'default');
        assert.deepEqual(await fill(world, ['input', 'blur']), ['input', 'blur']);
    }
});
