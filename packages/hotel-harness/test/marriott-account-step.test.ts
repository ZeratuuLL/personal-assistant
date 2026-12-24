import assert from 'node:assert/strict';
import test from 'node:test';
import { HotelError } from '../src/errors.js';
import { labelMarriottAccountError, marriottAccountPhases, marriottErrorDisplay, marriottHttpClass, MarriottAccountTrace, marriottHttpClasses, marriottIdentityStatuses, marriottMemberClasses } from '../src/providers/marriott/errors.js';

const prefix = 'marriott-account-';
// The Marriott flows' own method vocabulary (the primitive adapter answers these) and the codes it
// yields: the closed lists the display must accept.
const flowMethods = ['tab.create','tab.navigate','tab.state','tab.close','tab.wait','dom.read','dom.click','dom.scroll','document.probe','url.observe','document.extract','fetch.read','network.observe','network.read','network.stop','private.release','human.wait'];
const flowCodes = ['document-changed','stale-handle','timeout','cancelled','unauthorized-origin','unauthorized-action','network-error','redirect-refused','oversized','effect-unknown','invalid-input','internal-error','epoch-unknown','cleanup-unconfirmed'];
test('the display turns an account step into its printed lines', () => {
 for (const phase of marriottAccountPhases) {
  assert.deepEqual(marriottErrorDisplay(prefix + phase), ['Stage: ' + phase]);
  assert.deepEqual(marriottErrorDisplay(prefix + phase + '-at-tab-wait-code-timeout-http-none-identity-other-member-number'),
   ['Stage: ' + phase, 'Method: tab.wait', 'Error: timeout', 'HTTP: none', 'Identity status: other', 'Member class: number']);
 }
 for (const method of flowMethods) assert.deepEqual(marriottErrorDisplay(prefix + 'identity-1-at-' + method.replace('.', '-')), ['Stage: identity-1', 'Method: ' + method]);
 for (const code of flowCodes) assert.deepEqual(marriottErrorDisplay(prefix + 'consent-code-' + code), ['Stage: consent', 'Error: ' + code]);
 for (const http of marriottHttpClasses) assert.deepEqual(marriottErrorDisplay(prefix + 'session-read-http-' + http), ['Stage: session-read', 'HTTP: ' + http]);
 for (const status of marriottIdentityStatuses) for (const klass of marriottMemberClasses)
  assert.deepEqual(marriottErrorDisplay(prefix + 'identity-2-identity-' + status + '-member-' + klass), ['Stage: identity-2', 'Identity status: ' + status, 'Member class: ' + klass]);
 // Re-proof phases are distinct from first-proof phases.
 assert.deepEqual(marriottErrorDisplay(prefix + 'reproof-identity-1'), ['Stage: reproof-identity-1']);
 assert.equal(marriottHttpClass(204), '2xx'); assert.equal(marriottHttpClass(404), '4xx'); assert.equal(marriottHttpClass(503), '5xx');
 assert.equal(marriottHttpClass(302), 'none'); assert.equal(marriottHttpClass(undefined), 'none');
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

