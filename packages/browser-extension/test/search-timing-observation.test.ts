import test from 'node:test';
import assert from 'node:assert/strict';
import {validUnitedCost,validUnitedTimingPrefix} from '../src/united-search-protocol.js';
import {deltaTimingStages,validDeltaDomTimings} from '../src/delta-dom-search-protocol.js';
import {validReadinessDiagnostic} from '../src/account-protocol.js';

test('measurement scalars preserve long waits without allowing unbounded text or malformed numbers',()=>{
 assert.ok(validUnitedCost({calls:10001,readyMs:400000,runMs:500000,pollMs:600000}));
 assert.ok(validUnitedTimingPrefix([{stage:'account-before',elapsedMs:400000},{stage:'search-navigation',elapsedMs:800000}]));
 const timings=deltaTimingStages.filter(s=>s!=='return-capture').map((stage,i)=>({stage,elapsedMs:i*400000}));
 assert.ok(validDeltaDomTimings(timings,true,'outbound'));
 assert.ok(validDeltaDomTimings(timings.slice(0,3)));
 assert.ok(!validDeltaDomTimings(timings.slice(0,3),true));
 for(const elapsedMs of [-1,Infinity,NaN,0.5,Number.MAX_SAFE_INTEGER+1])assert.equal(validDeltaDomTimings([{stage:'account-before',elapsedMs}]),false);
 assert.equal(validDeltaDomTimings([{stage:'account-before',elapsedMs:1,private:'SECRET'}]),false);
 assert.equal(validDeltaDomTimings([{stage:'search-navigation',elapsedMs:1}]),false);
 assert.ok(validReadinessDiagnostic({status:'complete',frozen:false,discarded:false,autoDiscardable:true,attempts:10001,probeTimeouts:0,loadingResults:10000,readyResults:1,elapsedMs:600000}));
});
