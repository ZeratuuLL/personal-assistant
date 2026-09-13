import test from 'node:test';
import assert from 'node:assert/strict';
import {extensionSession} from '../src/providers/extension-session.js';
import {FlightError,IdentityRequiredError,SignedOutError} from '../src/errors.js';
test('one session command owns check/recovery/recheck and retains terminal failures',async()=>{
 for(const source of ['delta','united'] as const){
  for(const initial of [new SignedOutError(),new IdentityRequiredError(),new FlightError('IDENTITY_MISMATCH'),...(source==='delta'?[new FlightError('SESSION_UNCONFIRMED')]:[])]){
   const events:string[]=[];
   const session=extensionSession(source,undefined,{
    check:async p=>{events.push('check:'+p);if(events.length===1)throw initial;},
    recover:async(s,p,options)=>{events.push('recover:'+s+':'+p);assert.equal(options?.allowEnrollment,false);return 'authenticated';},
   });
   await session.login('synthetic');assert.deepEqual(events,['check:synthetic','recover:'+source+':synthetic','check:synthetic']);
  }
  for(const initial of [new FlightError('NETWORK_ERROR'),new FlightError('SOURCE_CONTRACT_UNOBSERVED'),...(source==='united'?[new FlightError('SESSION_UNCONFIRMED')]:[])]){
   let recoveries=0;
   const session=extensionSession(source,undefined,{check:async()=>{throw initial;},recover:async()=>{recoveries++;return 'authenticated';}});
   await assert.rejects(session.login('synthetic'),{code:initial.code});assert.equal(recoveries,0);
  }
  let checks=0,recoveries=0;
  const failure=extensionSession(source,undefined,{check:async()=>{checks++;throw new SignedOutError();},recover:async()=>{recoveries++;return 'authenticated';}});
  await assert.rejects(failure.login('synthetic'),SignedOutError);assert.equal(checks,2);assert.equal(recoveries,1);
  const reuse=extensionSession(source,undefined,{check:async()=>{},recover:async()=>{throw Error('must reuse');}});
  await reuse.login('synthetic');
 }
});

test('bound manual fallback is an exact allowlist and resumes only after independent verification',async()=>{
 for(const source of ['delta','united'] as const){
  for(const mode of ['KEYCHAIN_LOCKED','VERIFICATION_REQUIRED','interactive'] as const){
   const calls:string[]=[];let checks=0;
   const session=extensionSession(source,undefined,{
    check:async()=>{calls.push('check');if(++checks===1&&mode!=='interactive')throw mode==='VERIFICATION_REQUIRED'?new FlightError(mode):new SignedOutError();},
    recover:async()=>{calls.push('recover');throw new FlightError('KEYCHAIN_LOCKED');},
    manual:async(profile,onReady)=>{assert.equal(profile,'synthetic');calls.push('manual');onReady();},
   });
   await session.login('synthetic',{interactive:mode==='interactive',onVerificationReady:()=>calls.push('ready')});
   assert.deepEqual(calls,mode==='interactive'?['manual','ready','check']:mode==='VERIFICATION_REQUIRED'?['check','manual','ready','check']:['check','recover','manual','ready','check']);
  }
  for(const code of ['KEYCHAIN_SETUP_REQUIRED','KEYCHAIN_ACCESS_DENIED','PROFILE_BUSY','ACCOUNT_BINDING_INVALID','IDENTITY_MISMATCH','LOGIN_CANCELLED','NETWORK_ERROR','UNEXPECTED_RESPONSE'] as const){
   let attempts=0;
   const session=extensionSession(source,undefined,{check:async()=>{throw new SignedOutError();},recover:async()=>{attempts++;throw new FlightError(code);},manual:async()=>{throw Error('Forbidden fallback');}});
   await assert.rejects(session.login('synthetic'),{code});assert.equal(attempts,1);
  }
 }
});
