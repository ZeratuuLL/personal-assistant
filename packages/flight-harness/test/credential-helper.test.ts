import test from 'node:test';
import assert from 'node:assert/strict';
import {AccessorOutput,parseAccessorResult, recoverCredentials, type AccessorOperation, type AccessorResult} from '../src/credential-accessor.js';
import {FlightError} from '../src/errors.js';
import {parseArgs} from '../src/args.js';

test('helper protocol accepts only a single allowlisted result and successful auth exit',()=>{
  assert.equal(parseAccessorResult('authenticated\n',0),'authenticated');
  assert.equal(parseAccessorResult('not-enrolled\n',1),'not-enrolled');
  for(const output of ['authenticated\nsecret\n','{"password":"fixture"}\n','anything\n','authenticated']) {
    assert.throws(()=>parseAccessorResult(output,0),(error:unknown)=>error instanceof FlightError&&error.code==='UNEXPECTED_RESPONSE');
  }
  assert.throws(()=>parseAccessorResult('authenticated\n',1),{code:'UNEXPECTED_RESPONSE'});
  assert.throws(()=>parseArgs(['auth','enroll','--source','alaska','--profile','fixture','--password','fixture']));
  assert.equal(parseArgs(['auth','enroll','--source','alaska','--profile','fixture']).kind,'auth-enroll');
});

test('recovery requests native enrollment only when missing and never loops rejected credentials',async()=>{
  let calls:AccessorOperation[]=[];
  let enrollmentPrompts=0;
  const invoke=(sequence:AccessorResult[])=>async(operation:AccessorOperation)=>{
    calls.push(operation);return sequence.shift()!;
  };
  assert.equal(await recoverCredentials('alaska','fixture',{onEnrollmentReady:()=>enrollmentPrompts++},invoke(['authenticated'])),'authenticated');
  assert.deepEqual(calls,['recover']);assert.equal(enrollmentPrompts,0);
  calls=[];
  assert.equal(await recoverCredentials('alaska','fixture',{onEnrollmentReady:()=>enrollmentPrompts++},invoke(['not-enrolled','enrolled','authenticated'])),'authenticated');
  assert.deepEqual(calls,['recover','enroll','recover']);assert.equal(enrollmentPrompts,1);
  for(const [result,code] of [
    ['credential-rejected','CREDENTIAL_REJECTED'],['vault-locked','KEYCHAIN_LOCKED'],
    ['access-denied','KEYCHAIN_ACCESS_DENIED'],['accessor-invalid','KEYCHAIN_SETUP_REQUIRED'],
    ['network-error','NETWORK_ERROR'],['unknown-page','SITE_CHANGED'],['unsupported','KEYCHAIN_RECOVERY_UNAVAILABLE'],
  ] as const){
    calls=[];
    await assert.rejects(recoverCredentials('alaska','fixture',{onEnrollmentReady:()=>enrollmentPrompts++},invoke([result])),{code});
    assert.deepEqual(calls,['recover']);assert.equal(enrollmentPrompts,1);
  }
  calls=[];
  assert.equal(await recoverCredentials('alaska','fixture',{onEnrollmentReady:()=>enrollmentPrompts++},invoke(['verification-required'])),'verification-required');
  assert.deepEqual(calls,['recover']);assert.equal(enrollmentPrompts,1);
});

test('helper progress permits one genuine verification prompt followed by one final result',()=>{
  let prompts=0;
  const output=new AccessorOutput(true,()=>prompts++);
  output.push(Buffer.from('verification-'));
  assert.equal(prompts,0);
  output.push(Buffer.from('ready\nauthenticated\n'));
  assert.equal(prompts,1);
  assert.equal(output.finish(0),'authenticated');
  for(const text of ['verification-ready\nverification-ready\n','authenticated\nverification-ready\n','verification-ready\nSECRET\n']){
    const invalid=new AccessorOutput(true);
    assert.throws(()=>invalid.push(Buffer.from(text)),{code:'UNEXPECTED_RESPONSE'});
  }
  assert.throws(()=>new AccessorOutput(false).push(Buffer.from('verification-ready\n')),{code:'UNEXPECTED_RESPONSE'});
  assert.throws(()=>new AccessorOutput().push(Buffer.alloc(257)),(error:unknown)=>error instanceof FlightError&&error.code==='UNEXPECTED_RESPONSE');
  const callbackError=new Error('verification callback failed');
  assert.throws(()=>new AccessorOutput(true,()=>{throw callbackError;}).push(Buffer.from('verification-ready\n')),error=>error===callbackError);
});

// The second recovery is the first credential-bearing attempt after enrollment.
test('verification after first enrollment reaches the caller',async()=>{
  let prompts=0;
  const sequence:AccessorResult[]=['not-enrolled','enrolled','authenticated'];
  const result=await recoverCredentials('alaska','fixture',{onVerificationReady:()=>prompts++},
    async(operation,source,profile,onVerification)=>{
      if(sequence.length===1)onVerification?.();
      return sequence.shift()!;
    });
  assert.equal(result,'authenticated');
  assert.equal(prompts,1);
});

test('a known form-flow timeout is not reported as unreachable source or retried',async()=>{
 let calls=0;
 await assert.rejects(recoverCredentials('delta','fixture',{allowEnrollment:false},async(operation,source,profile,onVerification,onEvidence)=>{
  calls++;onEvidence?.(['worker-started','extension-flow-timeout']);return 'network-error';
 }),{code:'LOGIN_INCOMPLETE'});
 assert.equal(calls,1);
});


test('ordinary recovery always reports human readiness even without a caller callback',async()=>{
 const lines:string[]=[];const log=console.log;console.log=(...v)=>lines.push(v.join(' '));
 try{
  const result=await recoverCredentials('alaska','fixture',{},async(_operation,_source,_profile,onVerification)=>{assert.equal(typeof onVerification,'function');onVerification!();return 'verification-required';});
  assert.equal(result,'verification-required');assert.equal(lines.length,1);assert.match(lines[0]!,/fixture.*alaska.*browser page/);
 }finally{console.log=log;}
});

test('a combined-form identifier refusal remains distinct from rejected credentials and layout failures',async()=>{
 let calls=0;
 await assert.rejects(recoverCredentials('united','fixture',{allowEnrollment:false},async(_operation,_source,_profile,_ready,evidence)=>{
  calls++;evidence?.(['worker-started','extension-page-credentials','extension-credential-field-unusable']);return 'failed';
 }),{code:'CREDENTIAL_FIELD_UNUSABLE'});
 assert.equal(calls,1);
});
