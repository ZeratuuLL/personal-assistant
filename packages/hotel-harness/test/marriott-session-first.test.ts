import test,{type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {connectMarriottAccount,retainMarriottRecoverySuppression} from '../src/marriott-account-connect.js';
import {establishMarriottAccountBinding,readMarriottAccountBinding,hasMarriottRecoverySuppression,marriottAccountBindingName} from '../src/marriott-account-state.js';
import {HotelError} from '../src/errors.js';
import type {HotelHost} from '../../browser-extension/src/hotel/host.js';
import {emptyMarriottAccountProof,type MarriottAccountProofRequest,type MarriottAccountProofResult} from '../../browser-extension/src/hotel/marriott-account-protocol.js';
import {marriottWorkerStateAccess} from '../../credential-worker/src/marriott-state.js';
import {marriottFixture} from './fixtures/marriott-public.js';
const profile='personal',proof={salt:'b'.repeat(64),identityDigest:'c'.repeat(64)};
const denied=(promise:Promise<unknown>,code:HotelError['code'])=>assert.rejects(promise,error=>error instanceof HotelError&&error.code===code);
function ready(request:MarriottAccountProofRequest):MarriottAccountProofResult{return {...emptyMarriottAccountProof(request,'signed-out'),outcome:'authenticated',stage:'complete',settleObservation:'exact-ready',proof:{salt:request.salt,identityDigest:proof.identityDigest}};}
async function configured(t:TestContext,bound:boolean){
 const f=marriottFixture(t);await f.route();if(bound)establishMarriottAccountBinding(profile,proof,f.sessions);
 const events:string[]=[],requests:MarriottAccountProofRequest[]=[];const forbidden=async()=>{assert.fail('Unrelated operation');};
 const host:HotelHost={marriottPublicPrices:forbidden,marriottNativeSearch:forbidden,marriottDestination:forbidden,cacheAssets:forbidden,run:forbidden,observe:forbidden,discover:forbidden,search:forbidden,recover:forbidden,wait:async()=>{events.push('wait');},close:async()=>{events.push('close');},marriottAccountProof:async request=>{events.push('proof');requests.push(request);return ready(request);}};
 return {...f,events,requests,host,hostFactory:async()=>host};
}
for(const action of ['setup','check'] as const)for(const bound of [false,true])test(`Marriott ${action} reuses ${bound?'bound':'unbound'} session before credentials`,async t=>{
 const f=await configured(t,bound),forbidden=async()=>{assert.fail('Warm session must skip credentials');};
 await connectMarriottAccount(profile,action,{sessions:f.sessions,hostFactory:f.hostFactory,credentials:forbidden,recover:forbidden});
 assert.deepEqual(f.events,['wait','proof',...(bound?[]:['proof']),'close']);assert.equal(readMarriottAccountBinding(profile,f.sessions).binding.identityDigest,proof.identityDigest);
});
for(const action of ['setup','check'] as const)for(const bound of [false,true])test(`Marriott ${action} recovers once after validated signed-out (${bound?'bound':'bootstrap'})`,async t=>{
 const f=await configured(t,bound);let recovered=false;
 f.host.marriottAccountProof=async request=>{f.events.push('proof');return recovered?ready(request):emptyMarriottAccountProof(request,'signed-out');};
 await connectMarriottAccount(profile,action,{sessions:f.sessions,hostFactory:f.hostFactory,credentials:async()=>{f.events.push('status');return 'enrolled';},recover:async()=>{
  f.events.push('recover');await f.sessions.locked('marriott',profile,async()=>{});await f.sessions.locked('hilton','transport',async()=>{});if(!bound)establishMarriottAccountBinding(profile,proof,f.sessions);recovered=true;
 }});
 assert.deepEqual(f.events,['wait','proof','close','status','recover','wait','proof','close']);assert.equal(hasMarriottRecoverySuppression(profile,f.sessions),false);
});
for(const action of ['setup'] as const)test(`Marriott ${action} enrollment is limited to explicit setup`,async t=>{
 const f=await configured(t,true);let recovered=false;
 f.host.marriottAccountProof=async request=>recovered?ready(request):emptyMarriottAccountProof(request,'signed-out');
 await connectMarriottAccount(profile,action,{sessions:f.sessions,hostFactory:f.hostFactory,credentials:async operation=>{f.events.push(operation);return operation==='status'?'not-enrolled':'enrolled';},recover:async()=>{f.events.push('recover');recovered=true;}});
 assert.deepEqual(f.events.filter(v=>['status','enroll','recover'].includes(v)),['status',...(action==='setup'?['enroll']:[]),'recover']);
});
for(const scenario of ['unavailable','access-denied','network-error','cleanup-failed','malformed','thrown-signed-out'] as const)test(`Marriott ${scenario} cannot authorize credential use`,async t=>{
 const f=await configured(t,false),forbidden=async()=>{assert.fail('No positive signed-out evidence');};
 f.host.marriottAccountProof=async request=>{if(scenario==='thrown-signed-out')throw new HotelError('SIGNED_OUT');if(scenario==='malformed')return {...emptyMarriottAccountProof(request,'signed-out'),extra:true} as MarriottAccountProofResult;return emptyMarriottAccountProof(request,scenario,scenario!=='cleanup-failed');};
 const code={'unavailable':'SESSION_UNKNOWN','access-denied':'ACCESS_DENIED','network-error':'NETWORK_ERROR','cleanup-failed':'HOTEL_CLEANUP_FAILED',malformed:'UNEXPECTED_RESPONSE','thrown-signed-out':'SIGNED_OUT'} as const;
 await denied(connectMarriottAccount(profile,'setup',{sessions:f.sessions,hostFactory:f.hostFactory,credentials:forbidden,recover:forbidden}),code[scenario]);assert.equal(f.events.at(-1),'close');
});
for(const bound of [false,true])test(`Marriott ${bound?'bound':'bootstrap'} suppression prevents credential access`,async t=>{
 const f=await configured(t,bound),directory=f.sessions.directory('marriott',profile),state=marriottWorkerStateAccess.read(directory,profile);marriottWorkerStateAccess.suppress(directory,state,proof.salt);
 f.host.marriottAccountProof=async request=>emptyMarriottAccountProof(request,'signed-out');const forbidden=async()=>{assert.fail('Suppression must stop credentials');};
 await denied(connectMarriottAccount(profile,'setup',{sessions:f.sessions,hostFactory:f.hostFactory,credentials:forbidden,recover:forbidden}),'CREDENTIAL_RECOVERY_SUPPRESSED');assert.equal(marriottWorkerStateAccess.suppressed(directory,state),true);
});
for(const scenario of ['cancel-close','cancel-status','cancel-enroll','connection-close','connection-status','connection-recover','binding-recover'] as const)test(`Marriott ${scenario} prevents unsafe continuation`,async t=>{
 const f=await configured(t,true),controller=new AbortController();let recoveries=0,proofs=0;
 const change=()=>{const file=path.join(f.bridge,'connection.json'),value=JSON.parse(fs.readFileSync(file,'utf8'));value.token='e'.repeat(64);fs.writeFileSync(file,JSON.stringify(value),{mode:0o600});};
 f.host.marriottAccountProof=async request=>{proofs++;return emptyMarriottAccountProof(request,'signed-out');};
 f.host.close=async()=>{if(scenario==='cancel-close')controller.abort();if(scenario==='connection-close')change();};
 await denied(connectMarriottAccount(profile,'setup',{sessions:f.sessions,hostFactory:f.hostFactory,signal:controller.signal,credentials:async operation=>{if(operation==='status'){if(scenario==='cancel-status')controller.abort();if(scenario==='connection-status')change();return 'not-enrolled';}if(scenario==='cancel-enroll')controller.abort();return 'enrolled';},recover:async()=>{recoveries++;if(scenario==='connection-recover')change();if(scenario==='binding-recover'){const file=path.join(f.sessions.directory('marriott',profile),marriottAccountBindingName),value=JSON.parse(fs.readFileSync(file,'utf8'));value.identityDigest='e'.repeat(64);fs.writeFileSync(file,JSON.stringify(value),{mode:0o600});}}}),scenario.startsWith('cancel')?'LOGIN_CANCELLED':'PROFILE_MISMATCH');
 assert.equal(recoveries,scenario.endsWith('recover')?1:0);assert.equal(proofs,1);assert.equal(hasMarriottRecoverySuppression(profile,f.sessions),false);
});
for(const mismatch of [false,true])test(`Marriott successful credential recovery followed by ${mismatch?'wrong identity':'signed-out'} retains suppression`,async t=>{
 const f=await configured(t,true);let recovered=false,recoveries=0;
 f.host.marriottAccountProof=async request=>recovered&&mismatch?{...ready(request),proof:{salt:request.salt,identityDigest:'d'.repeat(64)}}:emptyMarriottAccountProof(request,'signed-out');
 await denied(connectMarriottAccount(profile,'check',{sessions:f.sessions,hostFactory:f.hostFactory,credentials:async()=> 'enrolled',recover:async()=>{recoveries++;recovered=true;}}),'CREDENTIAL_RECOVERY_SUPPRESSED');assert.equal(recoveries,1);assert.equal(hasMarriottRecoverySuppression(profile,f.sessions),true);
});
for(const bound of [false,true])for(const code of ['CREDENTIAL_RECOVERY_UNAVAILABLE','LOGIN_UNCONFIRMED','LOGIN_FORM_UNRECOGNIZED','NETWORK_ERROR','CREDENTIAL_SETUP_REQUIRED'] as const)test(`Marriott ${bound?'bound':'bootstrap'} generic ${code} does not impersonate trusted unavailable`,async t=>{
 const f=await configured(t,bound);f.host.marriottAccountProof=async request=>emptyMarriottAccountProof(request,'signed-out');f.host.recoverMarriott=async()=>{assert.fail('Generic error must not permit manual fallback');};
 await denied(connectMarriottAccount(profile,'check',{sessions:f.sessions,hostFactory:f.hostFactory,credentials:async()=> 'enrolled',recover:async()=>{throw new HotelError(code);}}),code);assert.equal(hasMarriottRecoverySuppression(profile,f.sessions),false);
});

for(const bound of [false,true])for(const code of ['CREDENTIAL_ACCESS_DENIED','CREDENTIAL_LOCKED','CREDENTIAL_SETUP_REQUIRED','PROFILE_BUSY'] as const)test(`Marriott generic status ${code} cannot authorize manual (${bound})`,async t=>{
 const f=await configured(t,bound);f.host.marriottAccountProof=async request=>emptyMarriottAccountProof(request,'signed-out');
 f.host.recoverMarriott=async()=>{assert.fail('Generic status cannot authorize manual');};
 await denied(connectMarriottAccount(profile,'check',{sessions:f.sessions,hostFactory:f.hostFactory,credentials:async()=>{throw new HotelError(code);},recover:async()=>{assert.fail('Failed status cannot authorize recovery');}}),code);
});
for(const scenario of ['cancel','connection','binding'] as const)test(`Marriott missing status ${scenario} cannot open manual`,async t=>{
 const f=await configured(t,true),controller=new AbortController();f.host.marriottAccountProof=async request=>emptyMarriottAccountProof(request,'signed-out');
 f.host.recoverMarriott=async()=>{assert.fail('Changed context cannot authorize manual');};
 await denied(connectMarriottAccount(profile,'check',{sessions:f.sessions,hostFactory:f.hostFactory,signal:controller.signal,credentials:async()=>{
  if(scenario==='cancel')controller.abort();
  else {const file=scenario==='connection'?path.join(f.bridge,'connection.json'):path.join(f.sessions.directory('marriott',profile),marriottAccountBindingName),value=JSON.parse(fs.readFileSync(file,'utf8'));value[scenario==='connection'?'token':'identityDigest']='e'.repeat(64);fs.writeFileSync(file,JSON.stringify(value),{mode:0o600});}
  return 'not-enrolled';
 },recover:async()=>{assert.fail('Missing credentials must skip worker');}}),scenario==='cancel'?'LOGIN_CANCELLED':'PROFILE_MISMATCH');
});
test('Marriott setup requires confirmed enrollment before recovery',async t=>{
 const f=await configured(t,true);f.host.marriottAccountProof=async request=>emptyMarriottAccountProof(request,'signed-out');
 await denied(connectMarriottAccount(profile,'setup',{sessions:f.sessions,hostFactory:f.hostFactory,credentials:async()=> 'not-enrolled',recover:async()=>{assert.fail('Unconfirmed enrollment must skip recovery');}}),'UNEXPECTED_RESPONSE');
});

for(const bound of [false,true])test(`Marriott retains suppression under both locks (${bound})`,async t=>{
 const f=await configured(t,bound),directory=f.sessions.directory('marriott',profile);
 await f.sessions.locked('hilton','transport',async()=>{await denied(retainMarriottRecoverySuppression(profile,f.sessions),'PROFILE_BUSY');});
 assert.equal(hasMarriottRecoverySuppression(profile,f.sessions),false);
 await retainMarriottRecoverySuppression(profile,f.sessions);
 const state=marriottWorkerStateAccess.read(directory,profile);
 assert.ok(marriottWorkerStateAccess.suppressed(directory,state)||marriottWorkerStateAccess.accountSuppressed(directory,state));
 await retainMarriottRecoverySuppression(profile,f.sessions);
});
