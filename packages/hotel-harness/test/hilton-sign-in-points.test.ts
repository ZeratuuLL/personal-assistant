// Live real-par6 (2026-12-22): Hilton's saved sign-in response looked accepted, yet the next page read
// signed out, and neither the classification nor the page the tab was on was in the trace (the
// classification had to be inferred from digest sizes; `tab.state` was budgeted). These fixed-label
// points carry both, value-free, and are never budgeted.
import assert from 'node:assert/strict';
import test from 'node:test';
import {budgetedStep} from '../../domain_api/request-trace.js';
import {traceSeams} from '../src/connector/trace.js';
import {classifyLogin, digestOf, hiltonRouteClass, signInPoint} from '../src/providers/hilton/recognition.js';
import {hiltonHomeURL, hiltonLoginURL} from '../src/providers/hilton/addresses.js';
import {hiltonSearchURL} from '../src/providers/hilton/requests.js';
import {query} from './fixtures/hilton-stay.js';

test('a known page gives its registered route class; anything else is other', () => {
    assert.deepEqual([hiltonSearchURL(query), hiltonLoginURL, `${hiltonLoginURL}?forwardPageURI=%2Fen%2Fsearch%2F`, hiltonHomeURL].map(hiltonRouteClass),
        ['search', 'login', 'login', 'account']);
    assert.deepEqual(['https://www.hilton.com/en/book/reservation/rooms/?ctyhocn=SYNTHA1', 'https://www.hilton.com/en/hotels/syntha1-synthetic/',
        'https://example.com/en/hilton-honors/login/', 'not a url', null, undefined].map(hiltonRouteClass), ['other', 'other', 'other', 'other', 'other', 'other']);
});

test('a known sign-in classification and route give their fixed labels as the cause of unbudgeted sign-in points', t => {
    const points: unknown[] = [];
    traceSeams.observe = record => { if (record.stage === 'sign-in') points.push(record); };
    t.after(() => { traceSeams.observe = undefined; });
    const salt = 'a'.repeat(64);
    signInPoint('login-classified', classifyLogin({status: 200, salt, errorStatus: null, bodyStatus: digestOf(salt, 'CONTINUE'), member: 'valid'}));
    signInPoint('login-classified', classifyLogin(undefined));
    signInPoint('post-submit-route', hiltonRouteClass(hiltonLoginURL));
    signInPoint('human-route', hiltonRouteClass(hiltonSearchURL(query)));
    const point = (step: string, cause: string) => ({source: 'hilton', operation: 'unknown', stage: 'sign-in', step, phase: 'point', cause});
    assert.deepEqual(points, [point('login-classified', 'accepted'), point('login-classified', 'no-request-observed'), point('post-submit-route', 'login'), point('human-route', 'search')]);
    // The budget counts only read-stage primitive and DOM reads; sign-in points are always written.
    for (const step of ['login-classified', 'post-submit-route', 'human-route']) assert.equal(budgetedStep('sign-in', step), false);
    assert.equal(budgetedStep('read', 'prim.tab.state'), true);
});
