import test from 'node:test';
import assert from 'node:assert/strict';
import {hyattAccountCheckMatches,validHyattAccountCheckRequest,validHyattAccountAttachRequest,validHyattAccountCheckResult} from '../src/hotel/hyatt-account-protocol.js';

const expected={salt:'a'.repeat(64),identityDigest:'b'.repeat(64)},request={source:'hyatt' as const,profile:'personal',action:'check' as const,expected};
test('Hyatt account check is exact and proof-bound',()=>{
 assert.equal(validHyattAccountCheckRequest(request),true);
 assert.equal(hyattAccountCheckMatches({status:'authenticated',proof:expected},request),true);
 assert.equal(hyattAccountCheckMatches({status:'authenticated',proof:{...expected,identityDigest:'c'.repeat(64)}},request),false);
 assert.equal(validHyattAccountCheckResult({status:'signed-out'}),true);
 assert.equal(validHyattAccountCheckResult({status:'signed-out',extra:true}),false);
});
test('Hyatt attach accepts only a fresh shaped salt and binds returned proof to it',()=>{
 const attach={source:'hyatt' as const,profile:'personal',action:'attach' as const,salt:expected.salt};assert.equal(validHyattAccountAttachRequest(attach),true);
 assert.equal(validHyattAccountAttachRequest({...attach,expected}),false);assert.equal(validHyattAccountAttachRequest({...attach,salt:'x'}),false);
 assert.equal(hyattAccountCheckMatches({status:'authenticated',proof:expected},attach),true);assert.equal(hyattAccountCheckMatches({status:'authenticated',proof:{...expected,salt:'c'.repeat(64)}},attach),false);
});
