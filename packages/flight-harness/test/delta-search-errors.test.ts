// Named errors for airline searches whose results did not load or whose page was not recognised
// (live so-fl1, so-int1): never the UNEXPECTED_RESPONSE catch-all. Known reason in, code out.
import test from 'node:test';
import assert from 'node:assert/strict';
import {deltaFormUnrecognized} from '../src/providers/delta-dom-search.js';

test('Delta search forms and pages that are not recognised are SITE_CHANGED; a form that did not load keeps its code',()=>{
 for(const reason of ['execution-form-page-unrecognized','execution-open-search-page-unrecognized','form-origin-absent','form-submit','form-airport-picker-ambiguous'])assert.ok(deltaFormUnrecognized(reason),reason);
 for(const reason of ['execution-form-ready-timeout','execution-form-injection-failed','results-not-loaded','execution-results-gate-page-unrecognized'])assert.equal(deltaFormUnrecognized(reason),false,reason);
});
