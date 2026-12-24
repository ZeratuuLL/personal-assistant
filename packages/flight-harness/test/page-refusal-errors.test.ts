import './isolated-home.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import {FlightError,PageRefusalError,pageRefusalDetail} from '../src/errors.js';
import {reportFailure} from '../src/diagnostics.js';

// Live (r34 and the United round): a page the search read and refused as known unsupported content
// (Delta's return details dialog, United's fare products) reached the agent as unknown_error, because
// both became UNEXPECTED_RESPONSE. They are SITE_CHANGED with a closed detail name instead.

test('page refusal: the classified search reasons map to closed detail names; nothing else does', () => {
 assert.equal(pageRefusalDetail('unsupported-products'),'UNSUPPORTED_FARES');
 assert.equal(pageRefusalDetail('details-modal-unsupported'),'UNSUPPORTED_DETAILS');
 for(const reason of ['timed-out','page-unrecognized','fare-currency-tabs-absent','provider-error','constructor','toString'])assert.equal(pageRefusalDetail(reason),undefined,reason);
});

test('page refusal: the report carries SITE_CHANGED and the detail line, without the catch-all', () => {
 const report=reportFailure(new PageRefusalError('UNSUPPORTED_DETAILS'),{source:'delta',profile:'synthetic',operation:'search'});
 assert.match(report.text,/\nError code: SITE_CHANGED\nError detail: UNSUPPORTED_DETAILS\n/);
 assert.doesNotMatch(report.text,/UNEXPECTED_RESPONSE/);
 assert.equal(report.exitCode,8);
 // Any other failure keeps its report: no detail line.
 assert.doesNotMatch(reportFailure(new FlightError('SITE_CHANGED'),{source:'delta',profile:'synthetic',operation:'search'}).text,/Error detail:/);
});
