import test,{type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {connectHyattAccount} from '../src/hyatt-account-connect.js';
import {establishHyattAccountBinding,readHyattAccountBinding,readHyattRecoveryIdentity,hyattAccountBindingName,hasHyattRecoverySuppression,suppressHyattRecovery} from '../src/hyatt-account-state.js';
import {hyattPublicRouteName} from '../src/hyatt-public-route.js';
import {HotelError} from '../src/errors.js';
import {HotelHostError} from '../../browser-extension/src/hotel/host.js';
import type {HyattAccountRequest,HyattAccountCheckResult} from '../../browser-extension/src/hotel/hyatt-account-protocol.js';
import type {AccessorResult} from '../../credential-client/src/client.js';
import {hyattFixture} from './fixtures/hyatt-public.js';

const profile='personal',proof={salt:'b'.repeat(64),identityDigest:'c'.repeat(64)};
async function configured(t:TestContext,bound:boolean){
 const f=hyattFixture(t);
 // This account path uses the current ordinary-extension transport settings.
 fs.writeFileSync(path.join(f.bridge,'hotel.json'),JSON.stringify({version:2,source:'hilton',profile:'transport'}),{mode:0o600});
 await f.route();if(bound)establishHyattAccountBinding(profile,proof,f.sessions);
 return f;
}
function accountProof(request:HyattAccountRequest):HyattAccountCheckResult{return {status:'authenticated',proof:{salt:(request.action==='attach'||request.action==='manual-attach')?request.salt:request.expected.salt,identityDigest:proof.identityDigest}};}
const denied=(promise:Promise<unknown>,code:HotelError['code'])=>assert.rejects(promise,error=>error instanceof HotelError&&error.code===code);

for(const action of ['setup','check'] as const)for(const bound of [false,true])test(`Hyatt ${action} reuses ${bound?'bound':'unbound'} session before any credential operation`,async t=>{
 const f=await configured(t,bound),requests:HyattAccountRequest[]=[];
 f.host.checkHyatt=async request=>{requests.push(request);f.events.push('account');return accountProof(request);};
 const forbidden=async()=>{assert.fail('A valid saved session must not touch credentials');};
 await connectHyattAccount(profile,action,{sessions:f.sessions,hostFactory:f.accountHostFactory,credentials:forbidden,recover:forbidden});
 assert.deepEqual(requests.map(r=>r.action),[bound?'check':'attach']);assert.deepEqual(f.events,['wait','account','close']);
 const binding=readHyattAccountBinding(profile,f.sessions).binding;assert.equal(binding.identityDigest,proof.identityDigest);if(bound)assert.equal(binding.salt,proof.salt);
});

for(const bound of [false,true])for(const enrolled of [false,true])test(`Hyatt setup proves signed-out before ${enrolled?'using':'enrolling'} credentials (${bound?'bound':'bootstrap'})`,async t=>{
 const f=await configured(t,bound),requests:HyattAccountRequest[]=[];let recovered=false;
 f.host.checkHyatt=async request=>{requests.push(request);f.events.push('account');return recovered?accountProof(request):{status:'signed-out'};};
 const credentials=async(operation:'status'|'enroll'):Promise<AccessorResult>=>{assert.equal(f.events.filter(v=>v==='close').length,1);f.events.push(operation);return operation==='status'&&!enrolled?'not-enrolled':'enrolled';};
 const recover=async()=>{
  f.events.push('recover');await f.sessions.locked('hyatt',profile,async()=>{});await f.sessions.locked('hilton','transport',async()=>{});
  if(!bound)establishHyattAccountBinding(profile,proof,f.sessions);recovered=true;
 };
 await connectHyattAccount(profile,'setup',{sessions:f.sessions,hostFactory:f.accountHostFactory,credentials,recover});
 assert.deepEqual(f.events,['wait','account','close','status',...(enrolled?[]:['enroll']),'recover','wait','account','close']);assert.deepEqual(requests.map(r=>r.action),[bound?'check':'attach','check']);
 assert.equal(hasHyattRecoverySuppression(profile,f.sessions),false);
});

for(const bound of [false,true])for(const outcome of ['success','mismatch','cancel','cleanup','route-change','timeout'] as const)test(`Hyatt missing credentials manual ${bound?'bound':'bootstrap'} ${outcome}`,async t=>{
 const f=await configured(t,bound),controller=new AbortController();let credentials=0,recoveries=0,manuals=0,messages=0,closes=0;
 f.host.checkHyatt=async(request,_signal,_timeout,progress)=>{
  f.events.push('account');
  if(request.action!=='manual-check'&&request.action!=='manual-attach')return {status:'signed-out'};
  manuals++;assert.equal(Object.hasOwn(request,'credential'),false);
  assert.equal(request.action,bound?'manual-check':'manual-attach');
  await assert.rejects(f.sessions.locked('hyatt',profile,async()=>{}),{code:'PROFILE_BUSY'});
  await assert.rejects(f.sessions.locked('hilton','transport',async()=>{}),{code:'PROFILE_BUSY'});
  progress?.('login-required');progress?.('login-required');
  if(outcome==='cancel')controller.abort();
  if(outcome==='timeout')return {status:'timeout'};
  if(outcome==='mismatch')return {status:'identity-mismatch'};
  if(outcome==='route-change'){
   const file=path.join(f.sessions.directory('hyatt',profile),hyattPublicRouteName),route=JSON.parse(fs.readFileSync(file,'utf8'));route.transport.profile='changed';fs.writeFileSync(file,JSON.stringify(route),{mode:0o600});
  }
  return accountProof(request);
 };
 f.host.close=async()=>{f.events.push('close');if(++closes===2&&outcome==='cleanup')throw new HotelHostError('cleanup-failed');};
 const run=connectHyattAccount(profile,'check',{sessions:f.sessions,hostFactory:f.accountHostFactory,signal:controller.signal,onHumanLogin:()=>messages++,credentials:async operation=>{credentials++;assert.equal(operation,'status');assert.equal(f.events.at(-1),'close');return 'not-enrolled';},recover:async()=>{recoveries++;}});
 const codes={mismatch:'IDENTITY_MISMATCH',cancel:'LOGIN_CANCELLED',cleanup:'HOTEL_CLEANUP_FAILED','route-change':'PROFILE_MISMATCH',timeout:'LOGIN_TIMEOUT'} as const;
 if(outcome==='success'){await run;assert.equal(readHyattAccountBinding(profile,f.sessions).binding.identityDigest,proof.identityDigest);}
 else{await denied(run,codes[outcome]);if(!bound)assert.equal(fs.existsSync(path.join(f.sessions.directory('hyatt',profile),hyattAccountBindingName)),false);}
 assert.equal(credentials,1);assert.equal(recoveries,0);assert.equal(manuals,1);assert.equal(messages,1);assert.equal(closes,2);assert.equal(hasHyattRecoverySuppression(profile,f.sessions),false);
});

for(const code of ['CREDENTIAL_ACCESS_DENIED','CREDENTIAL_LOCKED','CREDENTIAL_NOT_ENROLLED'] as const)test(`Hyatt generic ${code} does not authorize manual fallback`,async t=>{
 const f=await configured(t,true);let calls=0;
 f.host.checkHyatt=async()=>{calls++;return {status:'signed-out'};};
 await denied(connectHyattAccount(profile,'check',{sessions:f.sessions,hostFactory:f.accountHostFactory,credentials:async()=> 'enrolled',recover:async()=>{throw new HotelError(code);}}),code);
 assert.equal(calls,1);assert.equal(hasHyattRecoverySuppression(profile,f.sessions),false);
});

test('Hyatt bound check can recover once after a positive signed-out result',async t=>{
 const f=await configured(t,true);let recovered=false,status=0,recoveries=0;
 f.host.checkHyatt=async request=>{f.events.push('account');return recovered?accountProof(request):{status:'signed-out'};};
 await connectHyattAccount(profile,'check',{sessions:f.sessions,hostFactory:f.accountHostFactory,credentials:async operation=>{assert.equal(operation,'status');status++;return 'enrolled';},recover:async()=>{recoveries++;recovered=true;}});
 assert.equal(status,1);assert.equal(recoveries,1);assert.equal(f.events.filter(v=>v==='account').length,2);
});

for(const scenario of ['unknown','challenge','denied','network','cleanup','malformed','thrown-signed-out'] as const)test(`Hyatt ${scenario} cannot authorize credentials`,async t=>{
 const f=await configured(t,false);let credentials=0,recoveries=0;
 const answers:Record<string,HyattAccountCheckResult>={unknown:{status:'site-changed',stage:'identity-unavailable'},challenge:{status:'challenge'},denied:{status:'access-denied'},network:{status:'network-error'},cleanup:{status:'cleanup-failed'}};
 f.host.checkHyatt=async()=>{if(scenario==='thrown-signed-out')throw new HotelError('SIGNED_OUT');if(scenario==='malformed')return {status:'signed-out',extra:'bad'} as unknown as HyattAccountCheckResult;return answers[scenario]!;};
 const code={unknown:'SESSION_UNKNOWN',challenge:'SESSION_UNKNOWN',denied:'ACCESS_DENIED',network:'NETWORK_ERROR',cleanup:'HOTEL_CLEANUP_FAILED',malformed:'UNEXPECTED_RESPONSE','thrown-signed-out':'SIGNED_OUT'} as const;
 await denied(connectHyattAccount(profile,'setup',{sessions:f.sessions,hostFactory:f.accountHostFactory,credentials:async()=>{credentials++;return 'enrolled';},recover:async()=>{recoveries++;}}),code[scenario]);
 assert.equal(credentials,0);assert.equal(recoveries,0);assert.equal(f.events.at(-1),'close');assert.equal(fs.existsSync(path.join(f.sessions.directory('hyatt',profile),hyattAccountBindingName)),false);
});

for(const bound of [false,true])test(`Hyatt unresolved ${bound?'bound':'bootstrap'} suppression stops before credential status`,async t=>{
 const f=await configured(t,bound);suppressHyattRecovery(profile,readHyattRecoveryIdentity(profile,f.sessions),f.sessions);f.host.checkHyatt=async()=>({status:'signed-out'});
 const forbidden=async()=>{assert.fail('Suppression must prevent credential access');};
 await denied(connectHyattAccount(profile,'setup',{sessions:f.sessions,hostFactory:f.accountHostFactory,credentials:forbidden,recover:forbidden}),'CREDENTIAL_RECOVERY_SUPPRESSED');assert.equal(hasHyattRecoverySuppression(profile,f.sessions),true);
});

for(const scenario of ['cleanup','route-close','route-status','cancel-close','cancel-status','cancel-enroll'] as const)test(`Hyatt signed-out ${scenario} prevents password recovery`,async t=>{
 const f=await configured(t,false),controller=new AbortController();let statuses=0,enrollments=0,recoveries=0;
 const change=()=>{const file=path.join(f.sessions.directory('hyatt',profile),hyattPublicRouteName),route=JSON.parse(fs.readFileSync(file,'utf8'));route.transport.profile='changed';fs.writeFileSync(file,JSON.stringify(route),{mode:0o600});};
 f.host.checkHyatt=async()=>({status:'signed-out'});
 f.host.close=async()=>{f.events.push('close');if(scenario==='cleanup')throw new HotelHostError('cleanup-failed');if(scenario==='route-close')change();if(scenario==='cancel-close')controller.abort();};
 await denied(connectHyattAccount(profile,'setup',{sessions:f.sessions,hostFactory:f.accountHostFactory,signal:controller.signal,credentials:async operation=>{
  if(operation==='status'){statuses++;if(scenario==='route-status')change();if(scenario==='cancel-status')controller.abort();return 'not-enrolled';}
  enrollments++;if(scenario==='cancel-enroll')controller.abort();return 'enrolled';
 },recover:async()=>{recoveries++;}}),scenario==='cleanup'?'HOTEL_CLEANUP_FAILED':scenario.startsWith('cancel')?'LOGIN_CANCELLED':'PROFILE_MISMATCH');
 assert.equal(recoveries,0);assert.equal(statuses,['route-status','cancel-status','cancel-enroll'].includes(scenario)?1:0);assert.equal(enrollments,scenario==='cancel-enroll'?1:0);assert.equal(hasHyattRecoverySuppression(profile,f.sessions),false);
});

for(const outcome of ['signed-out','identity-mismatch'] as const)test(`Hyatt post-recovery ${outcome} retains suppression and never retries`,async t=>{
 const f=await configured(t,true);let recovered=false,recoveries=0,statuses=0;
 f.host.checkHyatt=async()=>({status:recovered?outcome:'signed-out'});
 await denied(connectHyattAccount(profile,'setup',{sessions:f.sessions,hostFactory:f.accountHostFactory,credentials:async()=>{statuses++;return 'enrolled';},recover:async()=>{recoveries++;recovered=true;}}),'CREDENTIAL_RECOVERY_SUPPRESSED');
 assert.equal(statuses,1);assert.equal(recoveries,1);assert.equal(hasHyattRecoverySuppression(profile,f.sessions),true);
});

test('Hyatt bootstrap recovery cannot resume against a changed transport',async t=>{
 const f=await configured(t,false);f.host.checkHyatt=async()=>({status:'signed-out'});let recoveries=0;
 await denied(connectHyattAccount(profile,'setup',{sessions:f.sessions,hostFactory:f.accountHostFactory,credentials:async()=> 'enrolled',recover:async()=>{
  recoveries++;establishHyattAccountBinding(profile,proof,f.sessions);const file=path.join(f.bridge,'connection.json'),connection=JSON.parse(fs.readFileSync(file,'utf8'));connection.token='f'.repeat(64);fs.writeFileSync(file,JSON.stringify(connection),{mode:0o600});
 }}),'PROFILE_MISMATCH');assert.equal(recoveries,1);assert.equal(f.events.filter(v=>v==='wait').length,1);
});
