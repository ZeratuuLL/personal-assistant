import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import test from 'node:test';
import { errorCodes,methods } from '../../browser-extension/src/hotel/connector/contract.js';
import { ConnectorError } from '../src/connector/client.js';
import { HotelError } from '../src/errors.js';
import { pageStepLines } from '../src/connector/page-budget.js';
import { shortPages } from './fixtures/page-guard.js';
import { MarriottBrowser } from '../src/providers/marriott/connector-browser.js';
import { marriottSignIn } from './fixtures/sign-in.js';
import { labelMarriottAccountError,marriottAccountPhases,marriottErrorDisplay,marriottHttpClass,MarriottAccountTrace,marriottHttpClasses,marriottIdentityStatuses,marriottMemberClasses } from '../src/providers/marriott/errors.js';
import { fastTiming,marriottEngineFixture,userDetails,member } from './fixtures/marriott-connector.js';
import { humanLoginWindowMs } from '../src/connector/operation.js';
import { simulatedWindow } from './fixtures/connector-operation.js';

const prefix = 'marriott-account-';
const home = () => ({ html: '<main><h1>Marriott Bonvoy</h1></main>' });
const signIn = '<main><h1>Sign In</h1><form action="/sign-in.mi" method="post"><input type="text" name="userID"><input type="password" name="password"><button type="submit">Sign In</button></form></main>';
const pages = (href: string) => new URL(href).pathname.startsWith('/sign-in.mi') ? { html: signIn } : home();

test('Marriott display accepts every phase and every closed suffix combination', () => {
 for (const phase of marriottAccountPhases) {
  assert.deepEqual(marriottErrorDisplay(prefix + phase), ['Stage: ' + phase]);
  assert.deepEqual(marriottErrorDisplay(prefix + phase + '-at-tab-wait-code-timeout-http-none-identity-other-member-number'),
   ['Stage: ' + phase, 'Method: tab.wait', 'Error: timeout', 'HTTP: none', 'Identity status: other', 'Member class: number']);
 }
 for (const method of Object.keys(methods)) assert.deepEqual(marriottErrorDisplay(prefix + 'identity-1-at-' + method.replace('.', '-')), ['Stage: identity-1', 'Method: ' + method]);
 for (const code of errorCodes) assert.deepEqual(marriottErrorDisplay(prefix + 'consent-code-' + code), ['Stage: consent', 'Error: ' + code]);
 for (const http of marriottHttpClasses) assert.deepEqual(marriottErrorDisplay(prefix + 'session-read-http-' + http), ['Stage: session-read', 'HTTP: ' + http]);
 for (const status of marriottIdentityStatuses) for (const klass of marriottMemberClasses)
  assert.deepEqual(marriottErrorDisplay(prefix + 'identity-2-identity-' + status + '-member-' + klass), ['Stage: identity-2', 'Identity status: ' + status, 'Member class: ' + klass]);
 // Re-proof phases are distinct from first-proof phases.
 assert.deepEqual(marriottErrorDisplay(prefix + 'reproof-identity-1'), ['Stage: reproof-identity-1']);
 assert.equal(marriottHttpClass(204), '2xx'); assert.equal(marriottHttpClass(404), '4xx'); assert.equal(marriottHttpClass(503), '5xx');
 assert.equal(marriottHttpClass(302), 'none'); assert.equal(marriottHttpClass(undefined), 'none');
});
test('Marriott display rejects arbitrary, out-of-order and value-bearing steps', () => {
 const tampered = [undefined, '', 'marriott-account-', prefix + 'unknown', prefix + 'identity-1-secret', prefix + 'identity-1-member-123456789', prefix + 'identity-1-member-string-extra',
  prefix + 'identity-1-code-timeout-at-tab-wait', prefix + 'identity-1-at-tab-wait\nInjected: x', prefix + 'identity-1\u0000', prefix + 'identity-1-at-secret-method',
  prefix + 'identity-1-code-https://example.test/private', prefix + 'identity-1-http-200', prefix + 'identity-1-identity-success@example.test', 'x' + prefix + 'identity-1',
  prefix + 'identity-1-code-timeout-Tampa', prefix + 'x'.repeat(1000), 'https://example.invalid/PrivateHotel?id=8675309'];
 for (const step of tampered) assert.deepEqual(marriottErrorDisplay(step), [], String(step));
});
test('the trace labels only runs the driver reached and keeps foreign steps', () => {
 const trace = new MarriottAccountTrace();
 const early = new HotelError('PROFILE_MISMATCH');
 assert.equal(labelMarriottAccountError(early, trace), early);
 trace.beginProof(); trace.enter('identity-1'); trace.call('fetch.read'); trace.fetched(503, 'secret-status', 'secret-class');
 const foreign = new HotelError('SITE_CHANGED', 'credential-document');
 assert.equal(labelMarriottAccountError(foreign, trace), foreign);
 const labelled = labelMarriottAccountError(new HotelError('HOTEL_SEARCH_TIMEOUT'), trace) as HotelError;
 assert.equal(labelled.code, 'HOTEL_SEARCH_TIMEOUT');
 assert.equal(labelled.step, prefix + 'identity-1-at-fetch-read-code-timeout-http-5xx', 'unlisted fact values are dropped');
 const foreignError = new Error('x'); assert.equal(labelMarriottAccountError(foreignError, trace), foreignError);
});

test('a malformed account step or a tampered trace collapses to no step', () => {
 const trace = new MarriottAccountTrace();
 trace.beginProof(); trace.enter('identity-1');
 for (const step of [prefix + 'identity-1\n-canary@example.invalid', prefix + 'identity-1-member-123456789', prefix + 'x'.repeat(2000), prefix]) {
  const labelled = labelMarriottAccountError(new HotelError('HOTEL_SEARCH_TIMEOUT', step), trace) as HotelError;
  assert.equal(labelled.code, 'HOTEL_SEARCH_TIMEOUT'); assert.equal(labelled.step, undefined, step);
 }
 const valid = new HotelError('HOTEL_SEARCH_TIMEOUT', prefix + 'identity-1-code-timeout');
 assert.equal(labelMarriottAccountError(valid, trace), valid);
 (trace as unknown as { phase: string }).phase = 'identity-1\n-canary@example.invalid';
 assert.equal(trace.step('timeout'), undefined);
 assert.equal((labelMarriottAccountError(new HotelError('HOTEL_SEARCH_TIMEOUT'), trace) as HotelError).step, undefined);
 (trace as unknown as { phase: string; member: string }).phase = 'identity-1'; (trace as unknown as { member: string }).member = '123456789';
 assert.equal(trace.step(), undefined);
});

async function connect(t: import('node:test').TestContext, options: { timing?: typeof fastTiming; configure?: (f: Awaited<ReturnType<typeof marriottEngineFixture>>) => void } = {}) {
 const f = await marriottEngineFixture(t, pages);
 options.configure?.(f);
 const progress: string[] = [];
 // No enrolled credential: the one saved attempt hands over to the human sign-in.
 const credentials = async () => ({ invoke: async () => 'not-enrolled' as const, receipts: {} as never });
 const error = await marriottSignIn('personal', { sessions: f.sessions, onHumanLogin: () => progress.push('human'),
  connector: { assertWorker: () => undefined, connect: f.siteConnect, marriottTiming: options.timing ?? fastTiming, credentials } }).then(() => undefined, (caught: unknown) => caught);
 return { f, error: error as HotelError, progress };
}
const signedOut = (f: Awaited<ReturnType<typeof marriottEngineFixture>>) => { f.site.identity = () => ({ status: 200, body: { status: 'FAILURE' } }); f.site.session = () => ({ status: 500, body: {} }); };

test('a home tab that never settles is the initial proof page timeout (contract 4b), never a recovery', async t => {
 shortPages(t, 300);
 const { error } = await connect(t, { configure: f => { const state = f.site.state.bind(f.site); f.site.state = ((tab: never, observe?: boolean) => ({ ...state(tab, observe), ready: 'loading', document: null })) as never; } });
 assert.equal(error.code, 'HOTEL_PAGE_TIMEOUT');
 assert.equal(error.step, 'page-initial-proof-load-timeout');
 assert.deepEqual(pageStepLines(error.step), ['Page: initial-proof', 'Page phase: load']);
});
test('a human wait that times out names the wait, the last http class and the identity classes', async t => {
 const { error, progress } = await connect(t, { configure: f => {
  signedOut(f);
  // The window's actual expiry, in simulated time: the wait is still outstanding when its end passes.
  simulatedWindow(t);
  const dispatch = f.site.dispatch.bind(f.site);
  f.site.dispatch = async (method, params) => {
   if (method === 'human.wait') { t.mock.timers.tick(humanLoginWindowMs); throw Object.assign(new Error('timeout'), { code: 'timeout' }); }
   return dispatch(method, params);
  };
 } });
 assert.equal(error.code, 'LOGIN_TIMEOUT');
 assert.match(error.step!, /^marriott-account-human-wait-at-human-wait-code-timeout-http-2xx-identity-other-member-[a-z]+$/);
 assert.ok(marriottErrorDisplay(error.step).includes('Stage: human-wait'));
 assert.deepEqual(progress, ['human']);
});
test('a refused identity read names the proof phase, the method and the 4xx class', async t => {
 const { error } = await connect(t, { configure: f => { f.site.identity = () => ({ status: 403, body: {} }); } });
 assert.equal(error.code, 'ACCESS_DENIED');
 assert.equal(error.step, prefix + 'identity-1-at-fetch-read-http-4xx');
});
test('the second identity read and the re-proof are told apart', async t => {
 let count = 0;
 const { error } = await connect(t, { configure: f => { f.site.identity = () => ++count === 2 ? { status: 429, body: {} } : { status: 200, body: userDetails(member) }; } });
 assert.equal(error.code, 'ACCESS_DENIED');
 assert.equal(error.step, prefix + 'identity-2-at-fetch-read-http-4xx-identity-success-member-string');
 count = 0;
 const reproof = await connect(t, { configure: f => { f.site.identity = () => ++count === 3 ? { status: 403, body: {} } : { status: 200, body: userDetails(member) }; } });
 assert.equal(reproof.error.step, prefix + 'reproof-identity-1-at-fetch-read-http-4xx');
});
test('no binding is required; a failure before the driver runs carries no Marriott step', async t => {
 assert.equal((await connect(t)).error, undefined);
 const { error } = await connect(t, { configure: f => fs.rmSync(path.join(f.bridge, 'hotel.json')) });
 assert.ok(error instanceof HotelError);
 assert.equal(error.step, undefined);
});

test('a throwing observer neither suppresses nor replaces the call, its result or its error', async () => {
 const params = { tab: { kind: 'tab', id: 'a' } } as never;
 const calls: unknown[][] = [];
 const result = { route: 'marriott.home' };
 const ok = new MarriottBrowser({ call: ((method: string, p: unknown) => { calls.push([method, p]); return Promise.resolve(result); }) as never, check: () => undefined },
  fastTiming, { call: () => { throw new Error('OBSERVER_CANARY'); }, fail: () => { throw new Error('OBSERVER_CANARY'); } });
 assert.equal(await ok.call('tab.state', params), result);
 assert.deepEqual(calls, [['tab.state', params]]);
 const failure = new ConnectorError('network-error');
 const bad = new MarriottBrowser({ call: (() => Promise.reject(failure)) as never, check: () => undefined }, fastTiming,
  { call: () => { throw new Error('OBSERVER_CANARY'); }, fail: () => { throw new Error('OBSERVER_CANARY'); } });
 await assert.rejects(bad.call('tab.state', params), error => error === failure);
});

const failing = (f: Awaited<ReturnType<typeof marriottEngineFixture>>, method: string, code: string, when?: (params: any) => boolean) => {
 const dispatch = f.site.dispatch.bind(f.site);
 f.site.dispatch = async (name, params) => { if (name === method && (!when || when(params))) throw Object.assign(new Error(code), { code }); return dispatch(name, params); };
};
test('a network failure of an account read is terminal (contract 4b) and keeps the connector code; it never becomes a completed unknown', async t => {
 const { error, f, progress } = await connect(t, { configure: f => failing(f, 'fetch.read', 'network-error') });
 assert.equal(error.code, 'NETWORK_ERROR');
 assert.equal(error.step, prefix + 'identity-1-at-fetch-read-code-network-error-http-none');
 assert.deepEqual(progress, [], 'no human layer after a terminal failure');
 assert.equal(f.site.calls.some(call => call.method === 'human.wait'), false);
});
test('direct calls carry their method and code: human wait and cleanup', async t => {
 const human = await connect(t, { configure: f => { signedOut(f); failing(f, 'human.wait', 'timeout'); } });
 assert.match(human.error.step!, /^marriott-account-human-wait-at-human-wait-code-timeout-/);
 const cleanup = await connect(t, { configure: f => failing(f, 'tab.close', 'cleanup-unconfirmed') });
 assert.equal(cleanup.error.code, 'HOTEL_CLEANUP_FAILED');
 assert.match(cleanup.error.step!, /^marriott-account-cleanup-at-tab-close-code-cleanup-unconfirmed-/);
 const tab = await connect(t, { configure: f => { signedOut(f); failing(f, 'tab.wait', 'timeout', params => params.ready === 'complete' && f.site.calls.some(call => call.method === 'tab.create' && (call.params as { route: string }).route === 'marriott.login')); } });
 assert.ok(tab.error, 'a failing sign-in tab wait fails the run');
});
