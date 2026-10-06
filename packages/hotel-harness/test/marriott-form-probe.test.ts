import test,{type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {probeMarriottLoginForm} from '../src/marriott-form-probe.js';
import {marriottFixture} from './fixtures/marriott-public.js';
import type {MarriottFormProbeRequest,MarriottFormShape} from '../../browser-extension/src/hotel/recovery-protocol.js';

// Synthetic host only: no browser, provider, Keychain or real device state.
const shape:MarriottFormShape={reason:'username-count',forms:'one',usernameText:'none',usernameEmail:'one',usernameOther:'none',passwords:'one',submits:'one',signInSubmits:'one',usernameDisabled:false,passwordDisabled:false,submitDisabled:false,actionSameOrigin:true,targetOwn:true};
async function setup(t:TestContext){
 const f=marriottFixture(t);await f.route();
 const prior=process.env.HOTEL_DEV_OBSERVATION;t.after(()=>{if(prior===undefined)delete process.env.HOTEL_DEV_OBSERVATION;else process.env.HOTEL_DEV_OBSERVATION=prior;});
 const requests:MarriottFormProbeRequest[]=[];let closed=0;
 const host:any={wait:async()=>{},close:async()=>{closed++;},probeMarriottForm:async(request:MarriottFormProbeRequest)=>{
  requests.push(structuredClone(request));
  await assert.rejects(f.sessions.locked('marriott','personal',async()=>{}),{code:'PROFILE_BUSY'});
  await assert.rejects(f.sessions.locked('hilton','transport',async()=>{}),{code:'PROFILE_BUSY'});
  return {status:'form-shape',shape};
 }};
 return {f,host,requests,closed:()=>closed,entries:()=>fs.readdirSync(f.sessions.directory('marriott','personal')).sort()};
}

test('Marriott form probe is developer-gated and touches nothing without HOTEL_DEV_OBSERVATION=1',async t=>{
 const s=await setup(t);delete process.env.HOTEL_DEV_OBSERVATION;let hosts=0;
 await assert.rejects(probeMarriottLoginForm('personal',{sessions:s.f.sessions,hostFactory:async()=>{hosts++;return s.host;}}),{code:'DEVELOPER_OBSERVATION_DISABLED'});assert.equal(hosts,0);
});

test('Marriott form probe holds both locks, sends no credential and changes no account state',async t=>{
 const s=await setup(t);process.env.HOTEL_DEV_OBSERVATION='1';const before=s.entries();
 assert.deepEqual(await probeMarriottLoginForm('personal',{sessions:s.f.sessions,hostFactory:async()=>s.host}),{status:'form-shape',shape});
 assert.equal(s.requests.length,1);const [request]=s.requests;
 assert.deepEqual(Object.keys(request!).sort(),['action','automaticTimeoutMs','profile','salt','source']);assert.equal(request!.action,'probe-form');assert.match(request!.salt,/^[a-f0-9]{64}$/);
 assert.equal(s.closed(),1);assert.deepEqual(s.entries(),before,'no binding, marker or outcome is written');
});

test('Marriott form probe refuses old hosts and malformed or credential-scope results',async t=>{
 const s=await setup(t);process.env.HOTEL_DEV_OBSERVATION='1';
 await assert.rejects(probeMarriottLoginForm('personal',{sessions:s.f.sessions,hostFactory:async()=>({...s.host,probeMarriottForm:undefined})}),{code:'HOTEL_BROWSER_UPDATE_REQUIRED'});
 for(const result of [{status:'form-shape',shape:{...shape,label:'PRIVATE'}},{status:'authenticated',proof:{salt:'a'.repeat(64),identityDigest:'b'.repeat(64)}},{status:'unknown-page',phase:'form',stage:'marriott-form-submit-disabled'}]){
  s.host.probeMarriottForm=async()=>result;
  await assert.rejects(probeMarriottLoginForm('personal',{sessions:s.f.sessions,hostFactory:async()=>s.host}),(error:unknown)=>(error as {code?:unknown}).code==='UNEXPECTED_RESPONSE'&&!JSON.stringify(error).includes('PRIVATE'),JSON.stringify(result));
 }
});
