/** The v1.2 additions that need no page: the frame guard, the refused attributes and the fill's events. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {runCredentialFill} from '../src/primitives/credential.js';
import {admitCommand, type Grant} from '../src/primitives/grant.js';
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
    assert.equal(accepted('credential.clear', {nodes: [id]}, true), true);
    assert.equal(accepted('credential.clear', {nodes: []}, true), false);
    const prepare = (more: object) => accepted('credential.prepare', {targets: {password: id}, mode: 'native-set', submit: 'click', world: 'ISOLATED', ...more});
    assert.equal(prepare({}), true);
    assert.equal(prepare({events: ['input', 'blur']}), true);
    assert.equal(prepare({events: ['submit']}), false);
});
test('clearing is an action: it needs its own action ID and is refused after an unknown outcome', () => {
    assert.equal(accepted('credential.clear', {nodes: [id]}), false);
    const frame = parseCommand({v: 1, id, grant: id, actionId: id, command: 'credential.clear', params: {document: id, nodes: [id]}, timeoutMs: 1000})!;
    const session = {}, admit = (uncertain: boolean) => admitCommand({session, classes: new Set(['credential']), deadline: 1, uncertain} as unknown as Grant, frame, session as Grant['session'], 0);
    assert.equal(admit(false), null);
    assert.equal(admit(true), 'effect-unknown');
});
test('every look at the page during a fill is held to the submit method seen at the preparation', async () => {
    for (const world of ['ISOLATED', 'MAIN'] as const) {
        const phases: string[] = [];
        const isolated = async (request: Record<string, unknown>) => {
            const phase = String(request.phase); phases.push(phase); assert.equal(request.submitMethod, 'post', phase);
            return {tag: 'tagged', verify: 'verified', submit: 'changed', 'fill-submit': 'changed'}[phase];
        };
        const document = {handle: id, origin: '', chromeDocument: '', tab: {handle: id, chromeId: 1, ownWindow: false, state: 'open' as const}};
        const result = await runCredentialFill({isolated, main: async () => 'filled', suppression: {has: async () => false, add: async () => {}}, lane: 'delta', now: () => 0, newId: () => id},
            {handle: id, document, targets: {password: id}, facts: JSON.stringify({submit: 'click', check: null, mode: 'native-set'}), factsDigest: '', submitMethod: 'post', world},
            {grant: id, targets: id, factsDigest: '', actionId: id, expiresAt: 1, secret: {password: 'made-up'}});
        assert.equal(result.submitted, 'not-dispatched');
        assert.deepEqual(phases, world === 'MAIN' ? ['tag', 'verify', 'submit', 'clear'] : ['fill-submit', 'clear']);
    }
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
        {handle: id, document, targets: {password: id}, facts: JSON.stringify({submit: 'click', check: null, mode: 'native-set'}), factsDigest: '', submitMethod: null, world, ...events ? {events} : {}},
        {grant: id, targets: id, factsDigest: '', actionId: id, expiresAt: 1, secret: {password: 'made-up'}});
        assert.equal(result.submitted, 'dispatched');
        return seen[0];
    };
    for (const world of ['ISOLATED', 'MAIN'] as const) {
        assert.equal(await fill(world), 'default');
        assert.deepEqual(await fill(world, ['input', 'blur']), ['input', 'blur']);
    }
});
test('every failed step after a value was written empties the fields, and none before it; a possible submission is left as before', async () => {
    const check = {target: 'password', ownKeyPrefix: '', path: []};
    const lost = (more: object) => () => { throw Object.assign(new Error('injection'), more); };
    /** The clear requests of one fill whose steps answer as given: 'unsent', 'may be sent', or none; `+` where
     * the MAIN world wrote or may have. Otherwise the page empties only what this very fill marked as written. */
    const clears = async (world: 'ISOLATED' | 'MAIN', answers: Record<string, string | (() => never)>, more: object = {}) => {
        const seen: string[] = [];
        const normal: Record<string, string | (() => never)> = {tag: 'tagged', verify: 'verified', submit: 'dispatched', 'fill-submit': 'dispatched', fill: 'filled', ...answers};
        const run = async (request: Record<string, unknown>) => {
            const step = String(request.phase ?? request.op);
            if (step === 'clear') { assert.equal(request.secret, null); assert.equal(request.fill, id); seen.push((request.unsent ? 'unsent' : 'may be sent') + (request.wrote ? '+' : '')); return 'cleared'; }
            if (step === 'probe') return {result: answers.probe};
            const answer = normal[step];
            return typeof answer === 'function' ? answer() : answer;
        };
        const document = {handle: id, origin: '', chromeDocument: '', tab: {handle: id, chromeId: 1, ownWindow: false, state: 'open' as const}};
        const result = await runCredentialFill({isolated: run, main: run, suppression: {has: async () => false, add: async () => {}}, lane: 'delta', now: () => 0, newId: () => id},
            {handle: id, document, targets: {password: id}, facts: JSON.stringify({submit: 'click', check: null, mode: 'native-set', ...more}), factsDigest: '', submitMethod: null, world},
            {grant: id, targets: id, factsDigest: '', actionId: id, expiresAt: 1, secret: {password: 'made-up'}});
        return [result.submitted, result.stage, ...seen];
    };
    const stopped = (stage: string, clear = 'unsent') => ['not-dispatched', stage, clear];
    assert.deepEqual(await clears('MAIN', {}), ['dispatched', 'done']);
    assert.deepEqual(await clears('MAIN', {fill: 'changed'}), ['not-dispatched', 'fill']);
    assert.deepEqual(await clears('MAIN', {fill: lost({dispatched: true, ran: true})}), stopped('fill', 'unsent+'));
    assert.deepEqual(await clears('MAIN', {fill: lost({dispatched: true, ran: false})}), stopped('fill'));
    assert.deepEqual(await clears('MAIN', {fill: lost({dispatched: false, ran: true})}), stopped('fill'));
    assert.deepEqual(await clears('MAIN', {verify: 'changed'}), stopped('changed', 'unsent+'));
    assert.deepEqual(await clears('MAIN', {verify: lost({dispatched: true})}), stopped('fill', 'unsent+'));
    assert.deepEqual(await clears('MAIN', {submit: 'changed'}), stopped('changed', 'unsent+'));
    assert.deepEqual(await clears('MAIN', {submit: lost({dispatched: true, ran: false})}), ['unknown', 'submit', 'unsent+']);
    assert.deepEqual(await clears('MAIN', {submit: lost({dispatched: true, ran: true})}), ['unknown', 'submit', 'may be sent+']);
    assert.deepEqual(await clears('ISOLATED', {}), ['dispatched', 'done']);
    assert.deepEqual(await clears('ISOLATED', {'fill-submit': 'not-filled'}), stopped('fill'));
    assert.deepEqual(await clears('ISOLATED', {'fill-submit': lost({dispatched: true, ran: true})}), ['unknown', 'submit', 'may be sent']);
    assert.deepEqual(await clears('ISOLATED', {fill: 'not-filled'}, {check}), stopped('fill'));
    assert.deepEqual(await clears('ISOLATED', {probe: 'different'}, {check}), stopped('check'));
});
