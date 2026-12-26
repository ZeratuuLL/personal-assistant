// A hotel form the browser itself could send in an address gets no saved password: the person signs in.
import assert from 'node:assert/strict';
import test from 'node:test';
import {requireSafeSubmit} from '../src/connector/submit-guard.js';

const form = (method: string | null) => ({document: 'd', grant: {call: async (command: string) => command === 'dom.read'
    ? {rows: [{node: 'form', attributes: [{name: 'method', value: method}]}]} : {result: 'absent'}}}) as unknown as Parameters<typeof requireSafeSubmit>[1];
const check = (method: string | null) => requireSafeSubmit('ihg', form(method), {password: 'p', submit: 's'}, new AbortController().signal);

test('a POST form goes on; one without POST or a seen handler ends in the code that hands over to the person', async () => {
    await check('post');
    await assert.rejects(check(null), {code: 'CREDENTIAL_RECOVERY_UNAVAILABLE', step: 'submit-handler-not-ready'});
});
