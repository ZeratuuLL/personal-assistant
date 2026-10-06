import test from 'node:test';
import assert from 'node:assert/strict';
import {clearHyattRecoveryCredential,hyattRecoveryResultMatches,validHyattRecoveryRequest,validHyattRecoveryResult,type HyattRecoveryRequest} from '../src/hotel/hyatt-recovery-protocol.js';

const proof={salt:'a'.repeat(64),identityDigest:'b'.repeat(64)};
const request=():HyattRecoveryRequest=>({source:'hyatt',profile:'personal',action:'recover',expected:proof,credential:{username:'synthetic-member',lastName:'Fixture',password:'SYNTHETIC_SECRET'},automaticTimeoutMs:70000});

test('Hyatt recovery request requires all three bounded credential fields',()=>{
 const value=request();assert.equal(validHyattRecoveryRequest(value),true);
 for(const credential of [{username:'u',password:'p'},{username:'u',lastName:'n',password:''},{username:'u',lastName:'',password:'p'}])assert.equal(validHyattRecoveryRequest({...value,credential}),false);
 assert.equal(validHyattRecoveryRequest({...value,automaticTimeoutMs:80001}),false);
});

test('Hyatt provisional recovery proof must match the bound proof and is never final authentication',()=>{
 const scope=request();
 assert.equal(hyattRecoveryResultMatches({status:'provisional-authenticated',proof},scope),true);
 assert.equal(hyattRecoveryResultMatches({status:'provisional-authenticated',proof:{...proof,identityDigest:'c'.repeat(64)}},scope),false);
 assert.equal(validHyattRecoveryResult({status:'authenticated',proof}),false);
 assert.equal(validHyattRecoveryResult({status:'credential-rejected',phase:'response'}),true);
 assert.equal(validHyattRecoveryResult({status:'credential-rejected',stage:'login-form'}),false);
});

test('Hyatt recovery credential references are released without returning values',()=>{
 const value=request();clearHyattRecoveryCredential(value);assert.deepEqual(value.credential,{username:'',lastName:'',password:''});
});
