import test from 'node:test';
import assert from 'node:assert/strict';
import {validHiltonRecoveryRequest,validHiltonRecoveryResult,recoveryResultMatchesRequest,clearRecoveryCredential} from '../src/hotel/recovery-protocol.js';
const proof={salt:'a'.repeat(64),identityDigest:'b'.repeat(64)};
const request=()=>({source:'hilton',profile:'synthetic',action:'recover',expected:{...proof},credential:{username:'example',password:'example'},automaticTimeoutMs:60000} as const);
test('fixed recovery requires an existing proof, bounded credential and automatic deadline',()=>{
 assert.equal(validHiltonRecoveryRequest(request()),true);
 for(const mutation of [{source:'marriott'},{profile:'../escape'},{action:'login'},{expected:{...proof,member:'private'}},{automaticTimeoutMs:0},{automaticTimeoutMs:72001},{automaticTimeoutMs:NaN},{credential:{username:'x',password:''}},{credential:{username:'x',password:'x'.repeat(4097)}},{credential:{username:'x',password:'y',url:'https://example.test'}},{script:'arbitrary'}])assert.equal(validHiltonRecoveryRequest({...request(),...mutation}),false);
});
test('credential-free scoped result matching rejects unknown or private response data',()=>{
 const input=request();clearRecoveryCredential(input);assert.equal(validHiltonRecoveryRequest(input),false);
 assert.equal(recoveryResultMatchesRequest({status:'authenticated',proof},input),true);
 for(const value of [{status:'authenticated',proof:{...proof,identityDigest:'c'.repeat(64)}},{status:'authenticated',proof,credential:'private'},{status:'unknown-page',raw:'private'},{status:'invalid-password-guess'},{status:'authenticated'}])assert.equal(recoveryResultMatchesRequest(value,input),false);
 assert.equal(validHiltonRecoveryResult({status:'budget-insufficient'}),true);
 assert.deepEqual(input.credential,{username:'',password:''});
});

test('failure diagnostics are finite and account stages cannot leak into other phases or successes',()=>{
 assert.equal(validHiltonRecoveryResult({status:'unknown-page',phase:'form'}),true);
 assert.equal(validHiltonRecoveryResult({status:'site-changed',phase:'initial-account',stage:'native-session-missing'}),true);
 for(const value of [{status:'unknown-page',phase:'private text'},{status:'unknown-page',phase:'form',stage:'native-session-missing'},{status:'site-changed',stage:'native-session-missing'},{status:'site-changed',phase:'initial-account',stage:'private text'},{status:'authenticated',proof,phase:'final-account'},{status:'unknown-page',phase:'form',detail:'private'}])assert.equal(validHiltonRecoveryResult(value),false);
});
