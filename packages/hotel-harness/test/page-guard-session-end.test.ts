import assert from 'node:assert/strict';
import test from 'node:test';
import {ConnectorError} from '../src/connector/client.js';
import {PageGuard, type PageCallTarget} from '../src/connector/page-budget.js';

test('in an initial proof only the marked read refused with a redirect leaves the saved layer open', async () => {
    for (const marked of [true, false]) {
        const vetoes: string[] = [];
        const page = new PageGuard({kind: 'initial-proof', provider: 'marriott', operationEnd: Number.MAX_SAFE_INTEGER, onRestrict: cause => { vetoes.push(cause); }});
        const op = {call: async () => { throw new ConnectorError('redirect-refused'); }} as unknown as PageCallTarget;
        await assert.rejects(page.call(op, 'fetch.read', {} as never, {sessionEndProbe: marked}));
        assert.equal(page.sessionEnded, marked);
        assert.equal(page.restricted, !marked);
        assert.deepEqual(vetoes, marked ? [] : ['evidence-read-refused']);
    }
});
