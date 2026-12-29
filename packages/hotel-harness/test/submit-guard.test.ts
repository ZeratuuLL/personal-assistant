// A hotel form the browser itself could send in an address gets no saved password: the person signs in.
import assert from 'node:assert/strict';
import test from 'node:test';
import {inPage} from '../src/connector/page-budget.js';
import {requirePreparedPost, requireSafeSubmit} from '../src/connector/submit-guard.js';

/** A form whose handler is `handler`, on an extension that has the attribute action or not. */
const check = async (method: string | null, options: {handler?: string; offers?: boolean} = {}) => {
    let sets = 0;
    const page = {document: 'd', grant: {call: async (command: string, p: {attributes?: string[]}) => {
        if (command === 'dom.act') { sets++; return {performed: true}; }
        if (command !== 'dom.read') return {result: options.handler ?? 'absent'};
        return {rows: [{node: 'form', attributes: [{name: p.attributes![0], value: p.attributes![0] === 'method' ? method : null}]}]};
    }}} as unknown as Parameters<typeof requireSafeSubmit>[1];
    const operation = {snapshot: {source: 'ihg' as const}, offers: () => options.offers ?? true}, signal = new AbortController().signal;
    // Without a page step no time is left to wait for a handler.
    const step = <T>(work: () => Promise<T>) => options.handler ? inPage({kind: 'credential-preparation', provider: 'ihg', operationEnd: Date.now() + 20_000}, work, true) : work();
    await step(() => requireSafeSubmit(operation, page, {password: 'p', submit: 's'}, signal));
    return sets;
};

test('a POST form goes on; one without POST or a seen handler ends in the code that hands over to the person', async () => {
    assert.equal(await check('post'), 0);
    await assert.rejects(check(null), {code: 'CREDENTIAL_RECOVERY_UNAVAILABLE', step: 'submit-handler-not-ready'});
});
test('a form with a handler is made POST; the action never reaches a connector that does not advertise it', async () => {
    assert.equal(await check(null, {handler: 'function'}), 1);
    assert.equal(await check(null, {handler: 'function', offers: false}), 0);
});
test('a prepared form that is not POST ends in the same code before any password is released', () => {
    const prepared = (submitMethod: 'get' | 'post') => ({facts: {form: {present: true, method: 'post'}, submitTarget: {sameForm: true}}, submitMethod}) as unknown as Parameters<typeof requirePreparedPost>[2];
    requirePreparedPost('ihg', 'post', prepared('post'));
    assert.throws(() => requirePreparedPost('ihg', 'post', prepared('get')), {code: 'CREDENTIAL_RECOVERY_UNAVAILABLE', step: 'form-not-post'});
});
