// What the evidence of a sign-in that did not succeed takes from the page's rows.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import type {ReadRow} from '../../browser-extension/src/primitives/wire.js';
import {callId, traceDirectory} from '../../domain_api/request-trace.js';
import {recordSignInPage, signInPageFacts, signInPageSelector, type SignInPageGrant} from '../src/connector/sign-in-page.js';
import {marriottSignInStatus} from '../src/providers/marriott/account-reads.js';

const row = (tag: string, text: string, attributes: Record<string, string> = {}, visible = true): ReadRow =>
    ({tag, text, visible, attributes: Object.entries(attributes).map(([name, value]) => ({name, value}))});
const rows = [
    row('h1', 'Sign In'), row('div', 'Your password is incorrect.', {class: 'gigya-error-msg'}), row('div', 'Hidden error', {class: 'error'}, false),
    row('p', 'Please try again later', {role: 'alert'}), row('button', 'Continue'), row('button', '', {'aria-label': 'Close'}), row('input', '', {value: 'Sign In'}), row('h2', 'Need help?'),
];

test('visible alerts, headings and button labels are told apart', () => {
    assert.deepEqual(signInPageFacts(rows, 'https://www.marriott.com/sign-in.mi'), {url: 'https://www.marriott.com/sign-in.mi',
        alerts: ['Your password is incorrect.', 'Please try again later'], headings: ['Sign In', 'Need help?'], buttons: ['Continue', 'Close', 'Sign In']});
});

test('a member account page gives its alerts only', () => {
    const facts = signInPageFacts([row('h1', 'Points: 950'), ...rows], 'https://www.hilton.com/en/hilton-honors/guest/my-account/');
    assert.deepEqual([facts.alerts?.length, facts.headings, facts.buttons], [2, [], []]);
});

test('the selector fits one read', () => assert.ok(signInPageSelector.length <= 1024));

test('the sign-in status is the latest account-auth answer other than a userDetails read', () => {
    const record = (name: string, status: number) => ({path: `/mi/phoenix-account-auth/${name}`, status}) as never;
    assert.equal(marriottSignInStatus([record('v2/login', 401), record('v2/userDetails', 200)]), 401);
    assert.equal(marriottSignInStatus([record('v2/userDetails', 200)]), undefined);
});

test('a document that moved is read again where the tab stands; a page that cannot be read still leaves a record', async () => {
    const replies = {'tab.state': {href: 'https://www.ihg.com/hotels/us/en/reservation?x=1', page: 'policy', pending: false}, 'document.bind': {document: 'new'}};
    const grant = {call: async (command: string, params: {document?: string}) => {
        if (command !== 'dom.read') return replies[command as keyof typeof replies];
        if (params.document === 'old') throw new Error('document-changed');
        return {rows};
    }} as unknown as SignInPageGrant;
    await recordSignInPage({source: 'ihg', step: 'after-password', reason: 'still-signed-out'}, {grant, tab: 't', document: 'old'});
    await recordSignInPage({source: 'ihg', step: 'sign-in-end', reason: 'login-timeout'}, {grant: {call: async () => { throw new Error('tab-gone'); }}, tab: 't', httpStatus: 401});
    const written = fs.readFileSync(path.join(traceDirectory(), `${callId()}.sign-in.jsonl`), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    assert.deepEqual(written.map(({url, httpStatus, alerts, details}) => ({url, httpStatus, alerts, details})), [
        {url: 'https://www.ihg.com/hotels/us/en/reservation?x=', httpStatus: undefined, alerts: ['Your password is incorrect.', 'Please try again later'], details: undefined},
        {url: undefined, httpStatus: 401, alerts: [], details: ['page unread: tab gone or browser disconnected']},
    ]);
});
