import test from 'node:test';
import assert from 'node:assert/strict';
import {validHiltonRecoveryRequest,validMarriottRecoveryRequest,validMarriottRecoveryOperation,validMarriottFormProbeRequest,validMarriottFormShape,marriottFormStages,validHiltonRecoveryResult,recoveryResultMatchesRequest,clearRecoveryCredential} from '../src/hotel/recovery-protocol.js';
const proof={salt:'a'.repeat(64),identityDigest:'b'.repeat(64)};
const request=()=>({source:'hilton',profile:'synthetic',action:'recover',expected:{...proof},credential:{username:'example',password:'example'},automaticTimeoutMs:60000} as const);
test('fixed recovery requires an existing proof, bounded credential and automatic deadline',()=>{
 assert.equal(validHiltonRecoveryRequest(request()),true);
 assert.equal(validHiltonRecoveryRequest({...request(),automaticTimeoutMs:80000}),true);
 for(const mutation of [{source:'marriott'},{profile:'../escape'},{action:'login'},{expected:{...proof,member:'private'}},{automaticTimeoutMs:0},{automaticTimeoutMs:80001},{automaticTimeoutMs:NaN},{credential:{username:'x',password:''}},{credential:{username:'x',password:'x'.repeat(4097)}},{credential:{username:'x',password:'y',url:'https://example.test'}},{script:'arbitrary'}])assert.equal(validHiltonRecoveryRequest({...request(),...mutation}),false);
});
test('Marriott bootstrap recovery carries only a fresh salt and accepts a credential-free manual fallback shape',()=>{
 const automatic={source:'marriott',profile:'personal',action:'recover',salt:'c'.repeat(64),credential:{username:'member',password:'synthetic'},automaticTimeoutMs:60000} as const;
 assert.equal(validMarriottRecoveryRequest(automatic),true);assert.equal(recoveryResultMatchesRequest({status:'password-effect-unknown',phase:'response'},automatic),true);
 assert.equal(recoveryResultMatchesRequest({status:'authenticated',proof:{salt:automatic.salt,identityDigest:'d'.repeat(64)}},automatic),true);
 assert.equal(recoveryResultMatchesRequest({status:'authenticated',proof:{salt:'e'.repeat(64),identityDigest:'d'.repeat(64)}},automatic),false);
 const manual={source:'marriott',profile:'personal',action:'manual',salt:'c'.repeat(64),automaticTimeoutMs:60000} as const;
 assert.equal(validMarriottRecoveryOperation(manual),true);assert.equal(validMarriottRecoveryRequest(manual),false);
 for(const value of [{...automatic,expected:proof},{...automatic,salt:'bad'},{...automatic,credential:{username:'',password:'x'}},{...manual,credential:{username:'x',password:'x'}}])assert.equal(validMarriottRecoveryOperation(value),false);
});
// The probe type carries no credential, its results are bound to a probe scope,
// and fixed form stages are allowed only on the form phase.
test('Marriott form probe is credential-free, scope-bound and its stages are fixed',()=>{
 const probe={source:'marriott',profile:'personal',action:'probe-form',salt:'c'.repeat(64),automaticTimeoutMs:60000} as const;
 assert.equal(validMarriottFormProbeRequest(probe),true);assert.equal(validMarriottRecoveryOperation(probe),true);assert.equal(validMarriottRecoveryRequest(probe),false);
 for(const value of [{...probe,credential:{username:'x',password:'x'}},{...probe,password:'x'},{...probe,salt:'bad'},{...probe,automaticTimeoutMs:80001},{...probe,url:'https://example.test'}])assert.equal(validMarriottRecoveryOperation(value),false,JSON.stringify(value));
 const shape={reason:'submit-disabled',forms:'one',usernameText:'one',usernameEmail:'none',usernameOther:'none',passwords:'one',submits:'one',signInSubmits:'one',usernameDisabled:false,passwordDisabled:false,submitDisabled:true,actionSameOrigin:true,targetOwn:true};
 const scope={source:'marriott' as const,profile:'personal',salt:probe.salt},probeScope={...scope,probe:true as const};
 assert.equal(recoveryResultMatchesRequest({status:'form-shape',shape},probeScope),true);
 assert.equal(recoveryResultMatchesRequest({status:'unknown-page',phase:'login-document'},probeScope),true);
 assert.equal(recoveryResultMatchesRequest({status:'form-shape',shape},scope),false,'never for a credential operation');
 for(const value of [{status:'authenticated',proof:{salt:probe.salt,identityDigest:'d'.repeat(64)}},{status:'form-shape',shape:{...shape,value:'PRIVATE'}},{status:'form-shape',shape:{...shape,reason:'guess'}},{status:'form-shape',shape:{...shape,forms:'two'}},{status:'unknown-page',phase:'form',stage:'marriott-form-submit-disabled'}])
  assert.equal(recoveryResultMatchesRequest(value,probeScope),false,JSON.stringify(value));
 assert.equal(validMarriottFormShape(shape),true);
 // Attempt-time results: a fixed form stage only on the form phase.
 assert.equal(validHiltonRecoveryResult({status:'unknown-page',phase:'form',stage:'marriott-form-submit-disabled'}),true);
 for(const value of [{status:'unknown-page',phase:'form',stage:'marriott-form-ready'},{status:'unknown-page',phase:'form',stage:'marriott-form-PRIVATE'},{status:'unknown-page',phase:'submission',stage:'marriott-form-submit-disabled'},{status:'unknown-page',stage:'marriott-form-submit-disabled'},{status:'unknown-page',phase:'form',stage:'sdk-pending'}])
  assert.equal(validHiltonRecoveryResult(value),false,JSON.stringify(value));
 assert.ok(marriottFormStages.every(stage=>/^marriott-form-[a-z-]+$/.test(stage))&&!marriottFormStages.includes('marriott-form-ready' as never));
});

test('credential-free scoped result matching rejects unknown or private response data',()=>{
 const input=request();clearRecoveryCredential(input);assert.equal(validHiltonRecoveryRequest(input),false);
 assert.equal(recoveryResultMatchesRequest({status:'authenticated',proof,passwordSubmission:true,human:'none'},input),true);
 for(const value of [{status:'authenticated',proof:{...proof,identityDigest:'c'.repeat(64)},passwordSubmission:true,human:'none'},{status:'authenticated',proof,passwordSubmission:true,human:'none',credential:'private'},{status:'authenticated',proof},{status:'unknown-page',raw:'private'},{status:'invalid-password-guess'},{status:'authenticated'}])assert.equal(recoveryResultMatchesRequest(value,input),false);
 assert.equal(validHiltonRecoveryResult({status:'budget-insufficient'}),true);
 assert.deepEqual(input.credential,{username:'',password:''});
});

test('IHG and Hilton authenticated recovery require their finite evidence; Marriott and unscoped checks refuse it',()=>{
 const ihg={source:'ihg' as const,profile:'synthetic',expected:proof},hilton={source:'hilton' as const,profile:'synthetic',expected:proof};
 const marriott={source:'marriott' as const,profile:'synthetic',salt:proof.salt};
 for(const passwordSubmission of [false,true,'unknown'] as const)for(const human of ['none','completed'] as const){
  const value={status:'authenticated',proof,passwordSubmission,human};
  assert.equal(recoveryResultMatchesRequest(value,ihg),true,JSON.stringify(value));assert.equal(recoveryResultMatchesRequest(value,hilton),true,JSON.stringify(value));
  assert.equal(recoveryResultMatchesRequest(value,marriott),false,JSON.stringify(value));
  assert.equal(validHiltonRecoveryResult(value),false,'an unscoped check keeps the plain shape');
 }
 // Marriott keeps the plain shape; the v16 Hilton and v10 IHG shapes are refused.
 assert.equal(recoveryResultMatchesRequest({status:'authenticated',proof},marriott),true);
 assert.equal(recoveryResultMatchesRequest({status:'authenticated',proof},hilton),false);
 for(const scope of [ihg,hilton])for(const value of [{status:'authenticated',proof},{status:'authenticated',proof,passwordSubmission:true},{status:'authenticated',proof,human:'none'},{status:'authenticated',proof,passwordSubmission:'maybe',human:'none'},{status:'authenticated',proof,passwordSubmission:1,human:'none'},
  {status:'authenticated',proof,passwordSubmission:true,human:'partial'},{status:'authenticated',proof,passwordSubmission:true,human:'none',extra:1},{status:'authenticated',proof:{...proof,identityDigest:'c'.repeat(64)},passwordSubmission:true,human:'none'},
  {status:'password-effect-unknown',phase:'response',passwordSubmission:'unknown'},{status:'unknown-page',human:'completed'}])
  assert.equal(recoveryResultMatchesRequest(value,scope),false,scope.source+JSON.stringify(value));
});

test('failure diagnostics are finite and account stages cannot leak into other phases or successes',()=>{
 assert.equal(validHiltonRecoveryResult({status:'unknown-page',phase:'form'}),true);
 assert.equal(validHiltonRecoveryResult({status:'site-changed',phase:'initial-account',stage:'native-session-missing'}),true);
 for(const value of [{status:'unknown-page',phase:'private text'},{status:'unknown-page',phase:'form',stage:'native-session-missing'},{status:'site-changed',stage:'native-session-missing'},{status:'site-changed',phase:'initial-account',stage:'private text'},{status:'authenticated',proof,phase:'final-account'},{status:'unknown-page',phase:'form',detail:'private'}])assert.equal(validHiltonRecoveryResult(value),false);
});
