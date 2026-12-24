// Live so-int2: United's outbound Select refused right after the fare panels were read, and the search
// said the flight was unavailable though step 1 had offered it. Known page facts in, decision out.
import test from 'node:test';
import assert from 'node:assert/strict';
import {unitedSelectReady,unitedSelectClick} from '../src/providers/united/search-page.js';

test('a Select button that is disabled or hidden is not ready; a guarded click stopped before it clicked may be tried again',()=>{
 assert.equal(unitedSelectReady({visible:true,props:{disabled:false}}),'ready');
 assert.equal(unitedSelectReady({visible:true,props:{disabled:true}}),'button-disabled');
 assert.equal(unitedSelectReady({visible:false,props:{}}),'button-hidden');
 assert.equal(unitedSelectClick({acted:true,label:null}),'acted');
 for(const label of ['target','visible','enabled'])assert.equal(unitedSelectClick({acted:false,label}),'click-'+label);
 // Anything else may have clicked: never clicked again.
 assert.equal(unitedSelectClick({acted:false,label:null}),'uncertain');
});
