// Named errors for airline searches whose results did not load or whose page was not recognised
// (live so-fl1, so-int1): never the UNEXPECTED_RESPONSE catch-all. Known reason in, code out.
import test from 'node:test';
import assert from 'node:assert/strict';
import {deltaFormUnrecognized,deltaSearchFailure} from '../src/providers/delta-dom-search.js';
import {deltaDomSearchFailures} from '../src/providers/delta/dom-protocol.js';
import type {El} from '../src/providers/delta/dom.js';
import {cabinNotOffered,emptyCellWords} from '../src/providers/delta/results-page.js';
import {labelWord} from '../src/flight-trace.js';
import {deltaOutsideCabins} from '../src/providers/delta/search.js';
import {RouteSearchError,classifyRouteError,pageSearchError} from '../src/route-errors.js';
import {signedOutFailure} from '../src/route-search.js';
import {PageRefusalError} from '../src/errors.js';
import {failedSignInNote,noProfile,savedLoginRefused,signInFailed} from '../src/pricing.js';

test('Delta search forms and pages that are not recognised are SITE_CHANGED; a form that did not load keeps its code',()=>{
 for(const reason of ['execution-form-page-unrecognized','execution-open-search-page-unrecognized','form-origin-absent','form-submit','form-airport-picker-ambiguous'])assert.ok(deltaFormUnrecognized(reason),reason);
 for(const reason of ['execution-form-ready-timeout','execution-form-injection-failed','results-not-loaded','execution-results-gate-page-unrecognized'])assert.equal(deltaFormUnrecognized(reason),false,reason);
});

// Live 2026-12-24: the search after a refused sign-in ended as fare-price-disclaimer, and
// the person got an unknown error that said neither that nor why the sign-in had failed.
test('no Delta search failure is the catch-all; one that refused the page says its results could not be read',()=>{
 for(const reason of deltaDomSearchFailures)assert.notEqual(deltaSearchFailure(reason).code,'UNEXPECTED_RESPONSE',reason);
 for(const reason of ['fare-price-disclaimer','fare-currency-miles','fare-brand-name','query-mismatch','invalid-response'])
  assert.deepEqual(deltaSearchFailure(reason),{code:'SITE_CHANGED',detail:'RESULTS_UNREADABLE'},reason);
 assert.deepEqual(deltaSearchFailure('unsupported-products'),{code:'SITE_CHANGED',detail:'UNSUPPORTED_FARES'});
 assert.deepEqual(deltaSearchFailure('form-origin-absent'),{code:'SITE_CHANGED'});
 for(const reason of ['results-not-loaded','provider-error','execution-form-ready-timeout'])assert.deepEqual(deltaSearchFailure(reason),{code:'RESULTS_NOT_LOADED'},reason);
 assert.deepEqual(deltaSearchFailure('timed-out'),{code:'SEARCH_TIMEOUT'});
});

test('a failed visitor search keeps its detail and the sign-in that failed before it',()=>{
 const refused=savedLoginRefused(signInFailed('not_accepted'),'delta','fixture');
 const failure=signedOutFailure(pageSearchError('SITE_CHANGED','fare-price-disclaimer','RESULTS_UNREADABLE'),refused);
 assert.ok(failure instanceof PageRefusalError);assert.equal(failure.detail,'RESULTS_UNREADABLE');
 const note=failedSignInNote(failure.pricingSession)!;
 assert.match(note,/^Sign-in did not complete because the site did not accept the sign-in, so the search went on as a visitor/);
 assert.ok(note.endsWith('npm run flight -- auth enroll --source delta --profile fixture'));
 assert.doesNotMatch(note,/These prices were read/);
 // Without a detail the route's own error stays; without a failed sign-in there is nothing to add.
 const timeout=pageSearchError('SEARCH_TIMEOUT','timed-out');
 assert.equal(signedOutFailure(timeout,noProfile),timeout);assert.ok(timeout instanceof RouteSearchError);
 assert.equal(failedSignInNote(timeout.pricingSession),undefined);
 assert.equal(classifyRouteError(new PageRefusalError('RESULTS_UNREADABLE'),true).detail,'RESULTS_UNREADABLE');
});

// Live 2026-12-24: First cells of flights without a First cabin say only "Not offered".
test('only a cell that says nothing but "Not offered" is a cabin the flight does not have',()=>{
 for(const text of ['Not offered','NOT OFFERED',' not  offered ','Notoffered'])assert.ok(cabinNotOffered(text),text);
 for(const text of ['','Sold Out','Not available','Not offered $202','$202','Not offered on this flight','Delta First Not offered'])assert.equal(cabinNotOffered(text),false,text);
});

test('an empty fare cell is described by its labels, tags and classes, never by an amount',()=>{
 const el=(tag:string,className:string|null):El=>({node:'',tag,text:'',visible:true,attrs:{class:className},props:{}});
 assert.deepEqual(emptyCellWords('Not Available',[el('div','fare-cell-na text-disabled'),el('idp-skeleton',null)]),
  {text:'not.available',children:['div.fare-cell-na.text-disabled','idp-skeleton']});
 assert.equal(emptyCellWords('$1,234 One Way',[]).text,'-n-nnn.one.way');
 assert.equal(emptyCellWords('',[]).text,'absent');
 const long=emptyCellWords('x '.repeat(90),Array(9).fill(el('div','\u00e9_a '.repeat(40))));
 assert.equal(long.children.length,6);
 for(const cause of [`cfirst.text-${long.text}`,...long.children])assert.match(cause,/^[a-z][a-z0-9.-]{0,63}$/);
 assert.equal(labelWord('Delta One\u00ae'),'delta.one-');
});

test('a one-way search skips only the columns outside the cabins it asked for',()=>{
 assert.deepEqual(deltaOutsideCabins(),[]);
 assert.deepEqual(deltaOutsideCabins({tiers:['Saver','Main']}).sort(),['BFIRST','CD1','CFIRST','EFIRST']);
 assert.ok(!deltaOutsideCabins({tiers:['First']}).includes('CD1'));
});
