// r35: an airline session that ends on its login entry is eligible for the saved login.
import test from 'node:test';
import assert from 'node:assert/strict';
import {accountRouteFailure} from '../src/route-errors.js';

test('login-required is eligible for the saved login on every airline (r35)',()=>{
 const account={status:'login-required',stage:'session',lastPageState:'login-entry'} as const;
 for(const source of ['alaska','delta','united'])assert.equal(accountRouteFailure(account,false,source).failure.eligibility,'credentials',source);
});
