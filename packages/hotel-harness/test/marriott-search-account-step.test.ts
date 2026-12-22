// B1: Marriott search failures acquire the existing validated account step from the search
// operation's own driver trace, including SESSION_UNKNOWN after a proof returns unavailable.
// Synthetic site only (Rule 11).
import assert from 'node:assert/strict';
import test, {type TestContext} from 'node:test';
import {HotelError} from '../src/errors.js';
import {shortPages} from './fixtures/page-guard.js';
import {MarriottAccountTrace, marriottErrorDisplay} from '../src/providers/marriott/errors.js';
import {marriottLayers} from '../src/providers/marriott/layers.js';
import {countingCredentials, noGate} from './fixtures/account-diagnostics.js';
import {fastTiming, marriottEngineFixture} from './fixtures/marriott-connector.js';

const query = {profile: 'personal', query: {destination: 'Miami, FL, USA', checkIn: '2026-11-23', checkOut: '2026-11-26', adults: 2, currency: 'USD', payments: ['cash' as const]}, payments: ['cash' as const]};

async function search(t: TestContext, options: {timing?: typeof fastTiming; configure?: (f: Awaited<ReturnType<typeof marriottEngineFixture>>) => void} = {}) {
    const f = await marriottEngineFixture(t, () => ({html: '<main></main>'}));
    options.configure?.(f);
    const sent = countingCredentials(), notices: string[] = [];
    const outcome = await marriottLayers.search!(query, {onHumanLogin: message => notices.push(message), connector: {assertWorker: noGate, sessions: f.sessions, connect: f.siteConnect, credentials: sent.credentials, marriottTiming: options.timing ?? fastTiming}})
        .then(result => ({result, error: undefined}), (error: unknown) => ({result: undefined, error: error as HotelError}));
    return {...outcome, f, sent, notices};
}
const failing = (f: Awaited<ReturnType<typeof marriottEngineFixture>>, method: string, code: string, when: (params: any, count: number) => boolean = () => true) => {
    const dispatch = f.site.dispatch.bind(f.site);
    let count = 0;
    f.site.dispatch = async (name, params) => { if (name === method && when(params, ++count)) throw Object.assign(new Error(code), {code}); return dispatch(name, params); };
};
const searched = (f: Awaited<ReturnType<typeof marriottEngineFixture>>) => f.site.calls.some(call => call.method === 'tab.create' && (call.params as {route: string}).route === 'marriott.search');

test('a network failure of the initial proof is terminal with the identity step (contract 4b): no human wait, no saved attempt, no search page', async t => {
    const {error, f, sent, notices} = await search(t, {configure: f => failing(f, 'fetch.read', 'network-error')});
    assert.equal(error?.code, 'NETWORK_ERROR');
    assert.equal(error!.step, 'marriott-account-identity-1-at-fetch-read-code-network-error-http-none');
    assert.deepEqual(marriottErrorDisplay(error!.step), ['Stage: identity-1', 'Method: fetch.read', 'Error: network-error', 'HTTP: none']);
    assert.equal(notices.length, 0); assert.equal(f.site.calls.filter(call => call.method === 'human.wait').length, 0);
    assert.equal(searched(f), false); assert.equal(sent.calls.invoked, 0);
});
test('a refused identity read keeps its code and gains the 4xx class', async t => {
    const {error} = await search(t, {configure: f => { f.site.identity = () => ({status: 403, body: {}}); }});
    assert.equal(error?.code, 'ACCESS_DENIED');
    assert.equal(error!.step, 'marriott-account-identity-1-at-fetch-read-http-4xx');
});
test('a home tab that never settles is the initial proof page timeout, not a search timeout or a recovery', async t => {
    shortPages(t, 300);
    const {error, f} = await search(t, {configure: f => { const state = f.site.state.bind(f.site); f.site.state = ((tab: never, observe?: boolean) => ({...state(tab, observe), ready: 'loading', document: null})) as never; }});
    assert.equal(error?.code, 'HOTEL_PAGE_TIMEOUT');
    assert.equal(error!.step, 'page-initial-proof-load-timeout');
    assert.equal(f.site.calls.some(call => call.method === 'human.wait'), false);
});
test('a throwing trace keeps the original error', async t => {
    t.mock.method(MarriottAccountTrace.prototype, 'step', () => { throw new Error('TRACE_CANARY'); });
    const {error} = await search(t, {configure: f => failing(f, 'fetch.read', 'network-error')});
    assert.equal(error?.code, 'NETWORK_ERROR');
    assert.equal(error!.step, undefined);
});
