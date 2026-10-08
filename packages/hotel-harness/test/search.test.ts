import {test} from 'node:test';
import assert from 'node:assert/strict';
import {expandStays} from '../src/request.js';

test('invalid calendar dates are rejected',()=>{
 for(const checkIn of ['2026-02-30','2026-2-3'])assert.throws(()=>expandStays({checkIn,checkOut:'2026-10-17'}),{code:'INVALID_SEARCH'});
});
